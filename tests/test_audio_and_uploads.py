from __future__ import annotations

import asyncio
import json
import sqlite3

from fastapi.testclient import TestClient
import pytest

from server.audio import MAX_AUDIO_BYTES
from tests.conftest import (
    MP3_ID3_BYTES,
    MP3_RAW_BYTES,
    MP4_BYTES,
    OGG_BYTES,
    WAV_BYTES,
    WEBM_BYTES,
    auth_headers,
    create_family,
    create_station,
)


@pytest.mark.parametrize(
    ("payload", "expected_type"),
    [
        (WEBM_BYTES, "audio/webm"),
        (OGG_BYTES, "audio/ogg"),
        (MP4_BYTES, "audio/mp4"),
        (WAV_BYTES, "audio/wav"),
        (MP3_ID3_BYTES, "audio/mpeg"),
        (MP3_RAW_BYTES, "audio/mpeg"),
    ],
    ids=["webm", "ogg", "mp4", "wav", "mp3-id3", "mp3-raw"],
)
def test_audio_sniffing_ignores_client_content_type(
    client: TestClient,
    payload: bytes,
    expected_type: str,
) -> None:
    radio_key, studio_key = create_family(client)
    station = create_station(client, studio_key)

    resp = client.post(
        f"/api/stations/{station['id']}/messages",
        params={"duration_ms": 2000},
        headers={**auth_headers(studio_key), "Content-Type": "text/html"},
        content=payload,
    )
    assert resp.status_code == 201, resp.text
    msg_id = resp.json()["id"]

    audio_resp = client.get(
        f"/api/audio/{msg_id}",
        headers=auth_headers(radio_key),
    )
    assert audio_resp.status_code == 200
    assert audio_resp.headers["content-type"].split(";")[0] == expected_type
    assert audio_resp.headers["cache-control"] == "private"
    assert audio_resp.content == payload


@pytest.mark.parametrize(
    "bad_payload",
    [
        b"",
        b"<html>not audio</html>",
        b"\x89PNG\r\n\x1a\n" + b"\x00" * 32,
        b"\xff\xd8\xff\xe0" + b"\x00" * 32,
        b"RIFF\x20\x00\x00\x00WEBP" + b"\x00" * 32,
        b"\x00\x00\x00\x18ftypavif" + b"\x00" * 32,
        b"\xff\xff\xff\xff" + b"\x00" * 32,
    ],
    ids=["empty", "html", "png", "jpeg", "webp", "avif", "bad-mp3"],
)
def test_non_audio_rejected_with_415_and_no_file_saved(
    app_ctx,
    bad_payload: bytes,
) -> None:
    application, data_dir, _ = app_ctx
    with TestClient(application) as client:
        _, studio_key = create_family(client)
        station = create_station(client, studio_key)

        resp = client.post(
            f"/api/stations/{station['id']}/messages",
            params={"duration_ms": 2000},
            headers={**auth_headers(studio_key), "Content-Type": "audio/wav"},
            content=bad_payload,
        )
        assert resp.status_code == 415
        assert resp.json()["error"] == "unsupported_media_type"
        assert list((data_dir / "audio").iterdir()) == []


def test_duration_limits_enforced(client: TestClient) -> None:
    radio_key, studio_key = create_family(client)
    station = create_station(client, studio_key)

    for bad_duration in (None, "abc", -1, 0, 499, 90_001):
        params = {} if bad_duration is None else {"duration_ms": bad_duration}
        resp = client.post(
            f"/api/stations/{station['id']}/messages",
            params=params,
            headers=auth_headers(studio_key),
            content=WAV_BYTES,
        )
        assert resp.status_code == 400, (bad_duration, resp.text)

    # Exact boundaries 500 ms and 90000 ms succeed
    ok_min = client.post(
        f"/api/stations/{station['id']}/messages",
        params={"duration_ms": 500},
        headers=auth_headers(studio_key),
        content=WAV_BYTES,
    )
    assert ok_min.status_code == 201
    ok_max = client.post(
        "/api/replies",
        params={"duration_ms": 90_000},
        headers=auth_headers(radio_key),
        content=OGG_BYTES,
    )
    assert ok_max.status_code == 201


def test_size_and_duration_limits_enforced_while_streaming(app_ctx) -> None:
    application, data_dir, _ = app_ctx
    with TestClient(application) as client:
        _, studio_key = create_family(client)
        station = create_station(client, studio_key)

    async def send_streamed(
        *,
        query_string: bytes,
        chunks: list[bytes],
    ) -> tuple[int, dict, int]:
        pulled = 0
        status_code = 0
        body_parts: list[bytes] = []

        async def receive() -> dict:
            nonlocal pulled
            if pulled < len(chunks):
                chunk = chunks[pulled]
                pulled += 1
                return {
                    "type": "http.request",
                    "body": chunk,
                    "more_body": pulled < len(chunks),
                }
            return {"type": "http.request", "body": b"", "more_body": False}

        async def send(message: dict) -> None:
            nonlocal status_code
            if message["type"] == "http.response.start":
                status_code = message["status"]
            elif message["type"] == "http.response.body":
                body_parts.append(message.get("body", b""))

        path = f"/api/stations/{station['id']}/messages"
        scope = {
            "type": "http",
            "asgi": {"version": "3.0"},
            "http_version": "1.1",
            "method": "POST",
            "scheme": "http",
            "path": path,
            "raw_path": path.encode(),
            "query_string": query_string,
            "root_path": "",
            "headers": [(b"x-ghar-key", studio_key.encode())],
            "client": ("127.0.0.1", 12345),
            "server": ("testserver", 80),
        }
        await application(scope, receive, send)
        return status_code, json.loads(b"".join(body_parts)), pulled

    # Oversized stream (20 x 512 KB = 10 MB): stops on chunk 9 (> 4 MB) without reading the rest
    chunk_size = 512 * 1024
    first_chunk = WAV_BYTES + b"\x00" * (chunk_size - len(WAV_BYTES))
    oversized_chunks = [first_chunk] + [b"\x00" * chunk_size] * 19
    status, payload, pulled = asyncio.run(
        send_streamed(query_string=b"duration_ms=5000", chunks=oversized_chunks)
    )
    assert status == 413
    assert payload["error"] == "audio_too_large"
    assert pulled == 9
    assert list((data_dir / "audio").iterdir()) == []

    # Invalid duration rejects before reading a single chunk from the stream
    status_dur, payload_dur, pulled_dur = asyncio.run(
        send_streamed(query_string=b"duration_ms=90001", chunks=oversized_chunks)
    )
    assert status_dur == 400
    assert payload_dur["error"] == "invalid_duration"
    assert pulled_dur == 0
    assert list((data_dir / "audio").iterdir()) == []

    # Non-audio stream stops on chunk 1 without reading remaining chunks
    bad_chunks = [b"NOT_AUDIO_DATA_HERE" + b"\x00" * 1024] * 10
    status_bad, payload_bad, pulled_bad = asyncio.run(
        send_streamed(query_string=b"duration_ms=5000", chunks=bad_chunks)
    )
    assert status_bad == 415
    assert payload_bad["error"] == "unsupported_media_type"
    assert pulled_bad == 1
    assert list((data_dir / "audio").iterdir()) == []

    # Exact 4 MB audio upload succeeds
    exact_limit_body = OGG_BYTES + b"\x00" * (MAX_AUDIO_BYTES - len(OGG_BYTES))
    with TestClient(application) as client:
        ok = client.post(
            f"/api/stations/{station['id']}/messages",
            params={"duration_ms": 5000},
            headers=auth_headers(studio_key),
            content=exact_limit_body,
        )
        assert ok.status_code == 201


def test_file_cleaned_up_when_db_write_fails(app_ctx) -> None:
    application, data_dir, _ = app_ctx
    with TestClient(application, raise_server_exceptions=False) as client:
        radio_key, studio_key = create_family(client)
        station = create_station(client, studio_key)

        conn = sqlite3.connect(data_dir / "ghar.db")
        try:
            conn.execute(
                """
                CREATE TRIGGER fail_msg_insert
                BEFORE INSERT ON messages
                BEGIN
                    SELECT RAISE(ABORT, 'simulated db failure');
                END
                """
            )
            conn.commit()
        finally:
            conn.close()

        resp_msg = client.post(
            f"/api/stations/{station['id']}/messages",
            params={"duration_ms": 3000},
            headers=auth_headers(studio_key),
            content=WAV_BYTES,
        )
        assert resp_msg.status_code == 500
        assert resp_msg.json()["error"] == "internal_error"
        assert list((data_dir / "audio").iterdir()) == []

        resp_reply = client.post(
            "/api/replies",
            params={"duration_ms": 3000},
            headers=auth_headers(radio_key),
            content=OGG_BYTES,
        )
        assert resp_reply.status_code == 500
        assert list((data_dir / "audio").iterdir()) == []


def test_message_limit_200_per_family(app_ctx) -> None:
    application, data_dir, _ = app_ctx
    with TestClient(application) as client:
        radio_key, studio_key = create_family(client)
        station = create_station(client, studio_key)

        conn = sqlite3.connect(data_dir / "ghar.db")
        try:
            family_id = conn.execute("SELECT id FROM families").fetchone()[0]
            conn.executemany(
                """
                INSERT INTO messages (
                    id, family_id, station_id, duration_ms,
                    content_type, size_bytes, created_at_ms
                ) VALUES (?, ?, ?, 1000, 'audio/ogg', 68, 1000)
                """,
                [(f"seedmsg{i:04d}", family_id, station["id"]) for i in range(199)],
            )
            conn.commit()
        finally:
            conn.close()

        # 200th message succeeds
        ok = client.post(
            f"/api/stations/{station['id']}/messages",
            params={"duration_ms": 2000},
            headers=auth_headers(studio_key),
            content=OGG_BYTES,
        )
        assert ok.status_code == 201

        # 201st message (station or reply) fails with 409 and leaves no extra file
        files_before = set((data_dir / "audio").iterdir())
        over_station = client.post(
            f"/api/stations/{station['id']}/messages",
            params={"duration_ms": 2000},
            headers=auth_headers(studio_key),
            content=OGG_BYTES,
        )
        assert over_station.status_code == 409
        assert over_station.json()["error"] == "message_limit"

        over_reply = client.post(
            "/api/replies",
            params={"duration_ms": 2000},
            headers=auth_headers(radio_key),
            content=OGG_BYTES,
        )
        assert over_reply.status_code == 409
        assert set((data_dir / "audio").iterdir()) == files_before


def test_text_validation_lengths_trimming_and_control_chars(
    client: TestClient,
) -> None:
    # Reject empty, whitespace-only, > 40 chars, and control chars in family name
    for bad_name in ("", "   ", "a" * 41, "Sharma\n", "Sha\x00rma", "Sha\trma"):
        resp = client.post("/api/families", json={"name": bad_name})
        assert resp.status_code == 400, (bad_name, resp.text)

    # Trims surrounding spaces and accepts Hindi with ZWJ/ZWNJ
    _, studio_key = create_family(client, "  शर्मा परिवार  ")
    fam = client.get("/api/family", headers=auth_headers(studio_key)).json()
    assert fam["name"] == "शर्मा परिवार"

    # Relation allows empty string (0 chars), up to 60 chars, rejects 61 chars & control chars
    ok_empty = client.post(
        "/api/stations",
        headers=auth_headers(studio_key),
        json={"name": "  Aarav  ", "relation": "   "},
    )
    assert ok_empty.status_code == 201
    assert ok_empty.json()["name"] == "Aarav"
    assert ok_empty.json()["relation"] == ""

    ok_60 = client.post(
        "/api/stations",
        headers=auth_headers(studio_key),
        json={"name": "क\u200dष", "relation": "r" * 60},
    )
    assert ok_60.status_code == 201

    bad_61 = client.post(
        "/api/stations",
        headers=auth_headers(studio_key),
        json={"name": "Meera", "relation": "r" * 61},
    )
    assert bad_61.status_code == 400

    bad_ctrl = client.post(
        "/api/stations",
        headers=auth_headers(studio_key),
        json={"name": "Meera", "relation": "Pune\r\nIndia"},
    )
    assert bad_ctrl.status_code == 400

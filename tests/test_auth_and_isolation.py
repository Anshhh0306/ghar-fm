from __future__ import annotations

import sqlite3

from fastapi.testclient import TestClient

from tests.conftest import (
    WAV_BYTES,
    auth_headers,
    create_family,
    create_station,
    upload_message,
    upload_reply,
)


def _assert_error_shape(resp, expected_status: int) -> None:
    assert resp.status_code == expected_status, resp.text
    body = resp.json()
    assert isinstance(body.get("error"), str) and body["error"]
    assert isinstance(body.get("message"), str) and body["message"]


def test_keys_are_stored_only_as_sha256_hashes(app_ctx) -> None:
    application, data_dir, _ = app_ctx
    with TestClient(application) as client:
        radio_key, studio_key = create_family(client, "Sharma")

    conn = sqlite3.connect(data_dir / "ghar.db")
    try:
        rows = conn.execute(
            "SELECT radio_key_hash, studio_key_hash FROM families"
        ).fetchall()
    finally:
        conn.close()

    assert len(rows) == 1
    radio_hash, studio_hash = rows[0]
    assert len(radio_hash) == 64
    assert len(studio_hash) == 64
    assert radio_key not in (radio_hash, studio_hash)
    assert studio_key not in (radio_hash, studio_hash)
    assert radio_key != studio_key


def test_missing_and_invalid_keys_return_401_on_every_protected_route(
    client: TestClient,
) -> None:
    radio_key, studio_key = create_family(client, "Sharma")
    station = create_station(client, studio_key)
    msg = upload_message(client, studio_key, station["id"])
    reply = upload_reply(client, radio_key)

    protected_calls = [
        ("GET", "/api/family", {}),
        ("POST", "/api/stations", {"json": {"name": "Meera", "relation": ""}}),
        ("DELETE", f"/api/stations/{station['id']}", {}),
        (
            "POST",
            f"/api/stations/{station['id']}/messages?duration_ms=2000",
            {"content": WAV_BYTES},
        ),
        ("POST", "/api/replies?duration_ms=2000", {"content": WAV_BYTES}),
        ("DELETE", f"/api/messages/{msg['id']}", {}),
        ("GET", f"/api/audio/{msg['id']}", {}),
        ("GET", f"/api/audio/{reply['id']}", {}),
        ("PUT", "/api/broadcast", {"json": {"starts_at_ms": 0, "title": "NYE"}}),
        ("DELETE", "/api/broadcast", {}),
    ]

    for method, url, kwargs in protected_calls:
        resp_missing = client.request(method, url, **kwargs)
        _assert_error_shape(resp_missing, 401)

        resp_wrong = client.request(
            method,
            url,
            headers=auth_headers("wrong-key-value"),
            **kwargs,
        )
        _assert_error_shape(resp_wrong, 401)


def test_role_checks_return_403_on_wrong_role(client: TestClient) -> None:
    radio_key, studio_key = create_family(client, "Sharma")
    station = create_station(client, studio_key)
    msg = upload_message(client, studio_key, station["id"])
    reply = upload_reply(client, radio_key)

    planned = client.put(
        "/api/broadcast",
        headers=auth_headers(studio_key),
        json={"starts_at_ms": 4_000_000_000_000, "title": "NYE"},
    )
    assert planned.status_code == 200

    # The radio key can add a voice, but not touch one that is there or a planned show.
    studio_only_calls = [
        ("DELETE", f"/api/stations/{station['id']}", {}),
        (
            "POST",
            f"/api/stations/{station['id']}/messages?duration_ms=2000",
            {"content": WAV_BYTES},
        ),
        ("DELETE", f"/api/messages/{msg['id']}", {}),
        ("DELETE", f"/api/messages/{reply['id']}", {}),
        ("PUT", "/api/broadcast", {"json": {"starts_at_ms": 0, "title": "NYE"}}),
        ("DELETE", "/api/broadcast", {}),
    ]
    for method, url, kwargs in studio_only_calls:
        resp = client.request(
            method,
            url,
            headers=auth_headers(radio_key),
            **kwargs,
        )
        _assert_error_shape(resp, 403)

    # Radio-only route rejects studio key with 403
    resp_reply_as_studio = client.post(
        "/api/replies",
        params={"duration_ms": 2000},
        headers=auth_headers(studio_key),
        content=WAV_BYTES,
    )
    _assert_error_shape(resp_reply_as_studio, 403)

    # Radio key CAN read family, station audio and replies
    fam_radio = client.get("/api/family", headers=auth_headers(radio_key))
    assert fam_radio.status_code == 200
    assert fam_radio.json()["role"] == "radio"
    assert [r["id"] for r in fam_radio.json()["replies"]] == [reply["id"]]

    for heard in (msg, reply):
        audio_radio = client.get(
            f"/api/audio/{heard['id']}",
            headers=auth_headers(radio_key),
        )
        assert audio_radio.status_code == 200
        assert audio_radio.content == WAV_BYTES

    # Studio key CAN read family (with replies) and both station + reply audio
    fam_studio = client.get("/api/family", headers=auth_headers(studio_key))
    assert fam_studio.status_code == 200
    assert fam_studio.json()["role"] == "studio"
    assert [r["id"] for r in fam_studio.json()["replies"]] == [reply["id"]]

    reply_audio = client.get(
        f"/api/audio/{reply['id']}",
        headers=auth_headers(studio_key),
    )
    assert reply_audio.status_code == 200
    assert reply_audio.content == WAV_BYTES


def test_radio_key_adds_a_voice_and_starts_a_show(client: TestClient) -> None:
    radio_key, studio_key = create_family(client)
    headers = auth_headers(radio_key)

    spare = create_station(client, radio_key, name="Spare")
    assert client.delete(f"/api/stations/{spare['id']}", headers=headers).status_code == 204
    station = create_station(client, radio_key, name="Meera")
    upload_message(client, radio_key, station["id"])

    show = {"starts_at_ms": 0, "title": "Family time"}
    for _ in range(2):  # It may stop the show it started, then start another.
        assert client.put("/api/broadcast", headers=headers, json=show).status_code == 200
        assert client.delete("/api/broadcast", headers=headers).status_code == 204
    assert client.get("/api/family", headers=headers).json()["broadcast"] is None
    stations = client.get("/api/family", headers=headers).json()["stations"]
    assert [(s["name"], len(s["messages"])) for s in stations] == [("Meera", 1)]


def test_new_links_kill_the_old_ones_and_keep_the_family(client: TestClient) -> None:
    radio_key, studio_key = create_family(client, "Sharma")
    other_radio, _ = create_family(client, "Verma")
    upload_message(client, studio_key, create_station(client, studio_key)["id"])

    def swap(role: str, new_key: object, using: str) -> int:
        return client.put(
            f"/api/links/{role}", headers=auth_headers(using), json={"key": new_key}
        ).status_code

    def role_of(key: str) -> str | None:
        seen = client.get("/api/family", headers=auth_headers(key))
        return seen.json()["role"] if seen.status_code == 200 else None

    new_radio, new_studio = "r" * 32, "s" * 32
    assert swap("radio", new_radio, radio_key) == 403
    assert swap("owner", new_radio, studio_key) == 400
    for bad in ("short", "x" * 31 + "/", None):
        assert swap("radio", bad, studio_key) == 400
    for taken in (other_radio, radio_key, studio_key):
        assert swap("radio", taken, studio_key) == 409
    assert role_of(radio_key) == "radio"

    assert swap("radio", new_radio, studio_key) == 204
    assert [role_of(k) for k in (radio_key, new_radio, studio_key)] == [None, "radio", "studio"]
    assert swap("studio", new_studio, studio_key) == 204
    assert [role_of(k) for k in (studio_key, new_studio, new_radio)] == [None, "studio", "radio"]
    assert swap("radio", radio_key, studio_key) == 401
    assert role_of(other_radio) == "radio"

    fam = client.get("/api/family", headers=auth_headers(new_radio)).json()
    assert fam["name"] == "Sharma" and len(fam["stations"][0]["messages"]) == 1


def test_cross_family_isolation_returns_404_never_403(
    client: TestClient,
) -> None:
    radio_a, studio_a = create_family(client, "Sharma")
    radio_b, studio_b = create_family(client, "Verma")

    station_a = create_station(client, studio_a, "Aarav", "Grandson")
    msg_a = upload_message(client, studio_a, station_a["id"])
    reply_a = upload_reply(client, radio_a)

    # Family B cannot see Family A's stations or replies
    fam_b = client.get("/api/family", headers=auth_headers(studio_b)).json()
    assert fam_b["name"] == "Verma"
    assert fam_b["stations"] == []
    assert fam_b["replies"] == []

    # Family B studio cannot post to, delete, or fetch Family A's resources
    _assert_error_shape(
        client.post(
            f"/api/stations/{station_a['id']}/messages",
            params={"duration_ms": 2000},
            headers=auth_headers(studio_b),
            content=WAV_BYTES,
        ),
        404,
    )
    _assert_error_shape(
        client.delete(
            f"/api/stations/{station_a['id']}",
            headers=auth_headers(studio_b),
        ),
        404,
    )
    _assert_error_shape(
        client.delete(
            f"/api/messages/{msg_a['id']}",
            headers=auth_headers(studio_b),
        ),
        404,
    )
    _assert_error_shape(
        client.delete(
            f"/api/messages/{reply_a['id']}",
            headers=auth_headers(studio_b),
        ),
        404,
    )

    # Both studio and radio keys of Family B get 404 (never 403!) on Family A's audio and reply
    for key_b in (studio_b, radio_b):
        _assert_error_shape(
            client.get(f"/api/audio/{msg_a['id']}", headers=auth_headers(key_b)),
            404,
        )
        _assert_error_shape(
            client.get(f"/api/audio/{reply_a['id']}", headers=auth_headers(key_b)),
            404,
        )

    # Family A's data is completely untouched
    fam_a = client.get("/api/family", headers=auth_headers(studio_a)).json()
    assert len(fam_a["stations"]) == 1
    assert len(fam_a["stations"][0]["messages"]) == 1
    assert len(fam_a["replies"]) == 1

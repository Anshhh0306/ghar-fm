from __future__ import annotations

from urllib.parse import quote

from fastapi.testclient import TestClient

from server.db import open_connection
from tests.conftest import (
    OGG_BYTES,
    WAV_BYTES,
    auth_headers,
    create_family,
    create_station,
    upload_message,
    upload_reply,
)


def _assert_valid_freqs(freqs: list[float]) -> None:
    ordered = sorted(freqs)
    for freq in ordered:
        assert 88.0 <= freq <= 108.0
        assert round(freq, 1) == freq
    for left, right in zip(ordered, ordered[1:]):
        assert round(right - left, 1) >= 1.2


def test_frequency_spacing_and_station_cap_with_churn(
    client: TestClient,
) -> None:
    _, studio_key = create_family(client)

    stations = [
        create_station(client, studio_key, f"Member {i}", f"City {i}")
        for i in range(12)
    ]
    _assert_valid_freqs([s["freq"] for s in stations])

    # 13th station rejected with 409
    extra = client.post(
        "/api/stations",
        headers=auth_headers(studio_key),
        json={"name": "Thirteenth", "relation": "Cousin"},
    )
    assert extra.status_code == 409
    assert extra.json()["error"] == "station_limit"

    # Delete 5 stations across the band and add 5 new ones: all 12 still fit with >= 1.2 MHz spacing
    for victim in stations[1:11:2]:
        resp = client.delete(
            f"/api/stations/{victim['id']}",
            headers=auth_headers(studio_key),
        )
        assert resp.status_code == 204

    for i in range(5):
        create_station(client, studio_key, f"New {i}", "")

    fam = client.get("/api/family", headers=auth_headers(studio_key)).json()
    assert len(fam["stations"]) == 12
    freqs = [s["freq"] for s in fam["stations"]]
    assert freqs == sorted(freqs)
    _assert_valid_freqs(freqs)


def test_station_delete_removes_messages_and_audio_files(app_ctx) -> None:
    application, data_dir, _ = app_ctx
    with TestClient(application) as client:
        _, studio_key = create_family(client)
        station = create_station(client, studio_key)
        m1 = upload_message(client, studio_key, station["id"], WAV_BYTES)
        m2 = upload_message(client, studio_key, station["id"], OGG_BYTES)

        assert (data_dir / "audio" / m1["id"]).is_file()
        assert (data_dir / "audio" / m2["id"]).is_file()

        del_resp = client.delete(
            f"/api/stations/{station['id']}",
            headers=auth_headers(studio_key),
        )
        assert del_resp.status_code == 204

        assert not (data_dir / "audio" / m1["id"]).exists()
        assert not (data_dir / "audio" / m2["id"]).exists()

        fam = client.get("/api/family", headers=auth_headers(studio_key)).json()
        assert fam["stations"] == []


def test_messages_and_replies_newest_first(app_ctx) -> None:
    application, _, clock = app_ctx
    with TestClient(application) as client:
        radio_key, studio_key = create_family(client)
        station = create_station(client, studio_key)

        m1 = upload_message(client, studio_key, station["id"], duration_ms=1000)
        # Same millisecond tie-breaker still orders newest first
        m2 = upload_message(client, studio_key, station["id"], duration_ms=2000)
        clock.advance_ms(500)
        m3 = upload_message(client, studio_key, station["id"], duration_ms=3000)

        r1 = upload_reply(client, radio_key, duration_ms=1100)
        r2 = upload_reply(client, radio_key, duration_ms=2200)

        fam = client.get("/api/family", headers=auth_headers(studio_key)).json()
        assert [m["id"] for m in fam["stations"][0]["messages"]] == [
            m3["id"],
            m2["id"],
            m1["id"],
        ]
        assert [r["id"] for r in fam["replies"]] == [r2["id"], r1["id"]]


def test_reply_says_who_spoke_and_what_it_answers(client: TestClient) -> None:
    radio_key, studio_key = create_family(client)
    meera = create_station(client, studio_key, name="Meera")
    kabir = create_station(client, studio_key, name="Kabir")
    message = upload_message(client, studio_key, meera["id"])

    def reply(by: str, to: str, about: str) -> int:
        return client.post(
            "/api/replies",
            params={"duration_ms": 1000, "to": to, "about": about},
            headers={**auth_headers(radio_key), "X-Ghar-By": by},
            content=WAV_BYTES,
        ).status_code

    assert reply(quote("दादी"), meera["id"], message["id"]) == 201
    # A message from another station is not what this reply answers.
    assert reply("Rajesh", kabir["id"], message["id"]) == 201
    assert reply("x" * 41, meera["id"], message["id"]) == 400

    fam = client.get("/api/family", headers=auth_headers(radio_key)).json()
    assert [(r["by"], r["to"], r["about_ms"]) for r in fam["replies"]] == [
        ("Rajesh", "Kabir", None),
        ("दादी", "Meera", message["created_at_ms"]),
    ]


def test_reply_keeps_the_name_it_was_for(client: TestClient) -> None:
    radio_key, studio_key = create_family(client)
    station = create_station(client, studio_key, name="Aarav")
    _, other_studio = create_family(client)
    stranger = create_station(client, other_studio, name="Stranger")

    def reply(**to: str) -> None:
        sent = client.post(
            "/api/replies",
            params={"duration_ms": 1000, **to},
            headers=auth_headers(radio_key),
            content=WAV_BYTES,
        )
        assert sent.status_code == 201

    reply(to=station["id"])
    reply(to="")
    reply()
    reply(to=stranger["id"])
    deleted = client.delete(f"/api/stations/{station['id']}", headers=auth_headers(studio_key))
    assert deleted.status_code == 204

    fam = client.get("/api/family", headers=auth_headers(studio_key)).json()
    assert [r["to"] for r in fam["replies"]] == [None, None, "", "Aarav"]


def test_version_increments_and_etag_304(client: TestClient) -> None:
    radio_key, studio_key = create_family(client)

    r1 = client.get("/api/family", headers=auth_headers(studio_key))
    assert r1.status_code == 200
    v1 = r1.json()["version"]
    etag1 = r1.headers["etag"]
    assert etag1 == f'"{v1}"'

    # Exact, weak, comma-separated, and wildcard If-None-Match return 304
    for inm in (etag1, f"W/{etag1}", f'"0", {etag1}', "*"):
        r304 = client.get(
            "/api/family",
            headers={**auth_headers(studio_key), "If-None-Match": inm},
        )
        assert r304.status_code == 304
        assert r304.content == b""
        assert r304.headers["etag"] == etag1

    # Every mutation bumps version and invalidates old ETag
    station = create_station(client, studio_key)
    r2 = client.get(
        "/api/family",
        headers={**auth_headers(studio_key), "If-None-Match": etag1},
    )
    assert r2.status_code == 200
    v2 = r2.json()["version"]
    assert v2 > v1
    assert r2.headers["etag"] == f'"{v2}"'

    msg = upload_message(client, studio_key, station["id"])
    v3 = client.get("/api/family", headers=auth_headers(studio_key)).json()["version"]
    assert v3 > v2

    reply = upload_reply(client, radio_key)
    v4 = client.get("/api/family", headers=auth_headers(radio_key)).json()["version"]
    assert v4 > v3

    client.put(
        "/api/broadcast",
        headers=auth_headers(studio_key),
        json={"starts_at_ms": 1000, "title": "NYE"},
    )
    v5 = client.get("/api/family", headers=auth_headers(studio_key)).json()["version"]
    assert v5 > v4

    client.delete("/api/broadcast", headers=auth_headers(studio_key))
    v6 = client.get("/api/family", headers=auth_headers(studio_key)).json()["version"]
    assert v6 > v5

    client.delete(f"/api/messages/{reply['id']}", headers=auth_headers(studio_key))
    v7 = client.get("/api/family", headers=auth_headers(studio_key)).json()["version"]
    assert v7 > v6

    client.delete(f"/api/messages/{msg['id']}", headers=auth_headers(studio_key))
    v8 = client.get("/api/family", headers=auth_headers(studio_key)).json()["version"]
    assert v8 > v7

    client.delete(f"/api/stations/{station['id']}", headers=auth_headers(studio_key))
    v9 = client.get("/api/family", headers=auth_headers(studio_key)).json()["version"]
    assert v9 > v8


def test_sqlite_is_network_drive_safe_with_foreign_keys(app_ctx) -> None:
    application, data_dir, _ = app_ctx
    with TestClient(application) as client:
        create_family(client)

    conn = open_connection(data_dir / "ghar.db")
    try:
        journal = conn.execute("PRAGMA journal_mode").fetchone()[0]
        fkeys = conn.execute("PRAGMA foreign_keys").fetchone()[0]
    finally:
        conn.close()

    assert journal.lower() == "delete"
    assert fkeys == 1

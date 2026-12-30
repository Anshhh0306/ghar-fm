from __future__ import annotations

import json
from pathlib import Path
import sqlite3

from fastapi.testclient import TestClient

from server.app import create_app
from server.audio import sniff_audio, wav_duration_ms
from tests.conftest import (
    auth_headers,
    create_family,
    create_station,
    upload_message,
    upload_reply,
)
from tests.placeholder_seed import generate_seed


def test_broadcast_playlist_ordering_gaps_freeze_and_removal(app_ctx) -> None:
    application, _, clock = app_ctx
    with TestClient(application) as client:
        radio_key, studio_key = create_family(client)

        # No messages yet -> 409 even if a station and a reply exist
        s1 = create_station(client, studio_key, "Aarav", "Grandson")
        s2 = create_station(client, studio_key, "Meera", "Daughter")
        s3 = create_station(client, studio_key, "Rohan", "Son")
        upload_reply(client, radio_key, duration_ms=2000)

        no_msg = client.put(
            "/api/broadcast",
            headers=auth_headers(studio_key),
            json={"starts_at_ms": 10_000, "title": "New Year"},
        )
        assert no_msg.status_code == 409
        assert no_msg.json()["error"] == "no_messages"

        # Sort stations by assigned frequency so we know exact dial order
        ordered = sorted([s1, s2, s3], key=lambda s: s["freq"])
        first_station, middle_empty_station, last_station = ordered

        m1_old = upload_message(
            client, studio_key, first_station["id"], duration_ms=4000
        )
        clock.advance_ms(100)
        m1_new = upload_message(
            client, studio_key, first_station["id"], duration_ms=9500
        )
        m3 = upload_message(
            client, studio_key, last_station["id"], duration_ms=5000
        )

        put_resp = client.put(
            "/api/broadcast",
            headers=auth_headers(studio_key),
            json={"starts_at_ms": 10_000, "title": "  New Year  "},
        )
        assert put_resp.status_code == 200, put_resp.text
        bc = put_resp.json()
        assert bc == {
            "title": "New Year",
            "starts_at_ms": 10_000,
            "ends_at_ms": 10_000 + 2500 + 9500 + 1200 + 5000,
            "items": [
                {
                    "message_id": m1_new["id"],
                    "station_id": first_station["id"],
                    "offset_ms": 2500,
                    "duration_ms": 9500,
                },
                {
                    "message_id": m3["id"],
                    "station_id": last_station["id"],
                    "offset_ms": 2500 + 9500 + 1200,
                    "duration_ms": 5000,
                },
            ],
        }

        # Both radio and studio see the exact same broadcast
        for key in (radio_key, studio_key):
            fam = client.get("/api/family", headers=auth_headers(key)).json()
            assert fam["broadcast"] == bc

        # Playlist is frozen: adding a newer message or another station does not change it
        clock.advance_ms(100)
        m1_newer = upload_message(
            client, studio_key, first_station["id"], duration_ms=6000
        )
        fam_after_add = client.get(
            "/api/family", headers=auth_headers(studio_key)
        ).json()
        assert fam_after_add["broadcast"] == bc

        # Deleting a message NOT in the playlist keeps the broadcast intact
        assert (
            client.delete(
                f"/api/messages/{m1_old['id']}",
                headers=auth_headers(studio_key),
            ).status_code
            == 204
        )
        assert (
            client.get("/api/family", headers=auth_headers(studio_key)).json()[
                "broadcast"
            ]
            == bc
        )

        # Deleting a station NOT in the playlist keeps the broadcast intact
        assert (
            client.delete(
                f"/api/stations/{middle_empty_station['id']}",
                headers=auth_headers(studio_key),
            ).status_code
            == 204
        )
        assert (
            client.get("/api/family", headers=auth_headers(studio_key)).json()[
                "broadcast"
            ]
            == bc
        )

        # Deleting a message IN the playlist removes the broadcast
        assert (
            client.delete(
                f"/api/messages/{m1_new['id']}",
                headers=auth_headers(studio_key),
            ).status_code
            == 204
        )
        assert (
            client.get("/api/family", headers=auth_headers(studio_key)).json()[
                "broadcast"
            ]
            is None
        )

        # Reschedule (now picks m1_newer and m3), then delete a station IN the playlist -> removes broadcast
        rescheduled = client.put(
            "/api/broadcast",
            headers=auth_headers(studio_key),
            json={"starts_at_ms": 0, "title": "Encore"},
        )
        assert rescheduled.status_code == 200
        assert [i["message_id"] for i in rescheduled.json()["items"]] == [
            m1_newer["id"],
            m3["id"],
        ]

        assert (
            client.delete(
                f"/api/stations/{last_station['id']}",
                headers=auth_headers(studio_key),
            ).status_code
            == 204
        )
        assert (
            client.get("/api/family", headers=auth_headers(studio_key)).json()[
                "broadcast"
            ]
            is None
        )

        # Explicit DELETE /api/broadcast removes broadcast and is idempotent
        assert (
            client.put(
                "/api/broadcast",
                headers=auth_headers(studio_key),
                json={"starts_at_ms": 0, "title": "Final"},
            ).status_code
            == 200
        )
        assert (
            client.delete(
                "/api/broadcast", headers=auth_headers(studio_key)
            ).status_code
            == 204
        )
        assert (
            client.get("/api/family", headers=auth_headers(studio_key)).json()[
                "broadcast"
            ]
            is None
        )
        assert (
            client.delete(
                "/api/broadcast", headers=auth_headers(studio_key)
            ).status_code
            == 204
        )


def test_make_placeholder_generates_five_valid_seed_wavs(tmp_path: Path) -> None:
    out_dir = tmp_path / "seed"
    manifest = generate_seed(out_dir)

    assert len(manifest) == 5
    disk_manifest = json.loads((out_dir / "seed.json").read_text(encoding="utf-8"))
    assert disk_manifest == manifest

    for item in disk_manifest:
        assert set(item.keys()) == {"name", "relation", "file"}
        wav_path = out_dir / item["file"]
        assert wav_path.is_file()
        raw = wav_path.read_bytes()
        assert sniff_audio(raw[:12]) == "audio/wav"
        dur = wav_duration_ms(wav_path)
        assert dur is not None and 500 <= dur <= 90_000


def test_demo_creation_and_72h_expiry_cleanup(app_ctx) -> None:
    application, data_dir, clock = app_ctx
    with TestClient(application) as client:
        # Also create a permanent family to ensure demo expiry never touches it
        _, perm_studio = create_family(client, "Permanent")

        demo1_resp = client.post("/api/demo")
        assert demo1_resp.status_code == 201, demo1_resp.text
        demo1_keys = demo1_resp.json()
        # The page needs the prefix once the demo has ended.
        for key in demo1_keys.values():
            assert key.startswith("demo") and len(key) == 32

        fam1 = client.get(
            "/api/family", headers=auth_headers(demo1_keys["radio_key"])
        ).json()
        assert fam1["demo"] is True
        assert len(fam1["stations"]) == 5
        demo1_msg_ids = [s["messages"][0]["id"] for s in fam1["stations"]]
        assert len(demo1_msg_ids) == 5

        for mid in demo1_msg_ids:
            assert (data_dir / "audio" / mid).is_file()
            audio = client.get(
                f"/api/audio/{mid}",
                headers=auth_headers(demo1_keys["radio_key"]),
            )
            assert audio.status_code == 200
            assert audio.headers["content-type"].split(";")[0] == "audio/wav"

        # Just before 72 h: demo1 is still active
        clock.advance_ms(72 * 60 * 60 * 1000 - 60_000)
        still_ok = client.get(
            "/api/family", headers=auth_headers(demo1_keys["radio_key"])
        )
        assert still_ok.status_code == 200

        # Past 72 h: demo1 keys are rejected with 401
        clock.advance_ms(120_000)
        expired_get = client.get(
            "/api/family", headers=auth_headers(demo1_keys["radio_key"])
        )
        assert expired_get.status_code == 401

        # Creating a new demo purges demo1 rows and deletes demo1 audio files
        demo2_resp = client.post("/api/demo")
        assert demo2_resp.status_code == 201
        demo2_keys = demo2_resp.json()

        for mid in demo1_msg_ids:
            assert not (data_dir / "audio" / mid).exists()

        conn = sqlite3.connect(data_dir / "ghar.db")
        try:
            demo_count = conn.execute(
                "SELECT COUNT(*) FROM families WHERE demo = 1"
            ).fetchone()[0]
        finally:
            conn.close()
        assert demo_count == 1

        # Demo2 and the permanent family both work
        assert (
            client.get(
                "/api/family", headers=auth_headers(demo2_keys["studio_key"])
            ).status_code
            == 200
        )
        assert (
            client.get(
                "/api/family", headers=auth_headers(perm_studio)
            ).status_code
            == 200
        )


def test_shipped_demo_family_opens_on_aarav_and_ends_with_kabir(tmp_path: Path) -> None:
    application = create_app(data_dir=tmp_path / "data")
    with TestClient(application) as client:
        keys = client.post("/api/demo").json()
        radio = client.get("/api/family", headers=auth_headers(keys["radio_key"])).json()
        studio = client.get("/api/family", headers=auth_headers(keys["studio_key"])).json()
        show = client.put(
            "/api/broadcast",
            headers=auth_headers(keys["studio_key"]),
            json={"title": "New Year", "starts_at_ms": 1},
        ).json()
        reply = client.get(
            f"/api/audio/{studio['replies'][0]['id']}",
            headers=auth_headers(keys["studio_key"]),
        )
    names = [s["name"] for s in radio["stations"]]
    assert names == ["Meera", "Rajesh", "Aarav", "Sunita", "Kabir"]
    assert min(radio["stations"], key=lambda s: abs(s["freq"] - 98))["name"] == "Aarav"
    assert len(show["items"]) == 5
    assert [(r["by"], r["to"]) for r in studio["replies"]] == [("Dadi", "")]
    assert radio["replies"] == studio["replies"]
    assert reply.headers["content-type"] == "audio/wav"

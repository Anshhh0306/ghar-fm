from __future__ import annotations

from pathlib import Path
import sqlite3

from fastapi import FastAPI
from fastapi.testclient import TestClient
import pytest

from server import families
from server.app import create_app
from server.audio import MAX_PHOTO_BYTES
from server.db import init_db
from server.errors import ApiError
from server.families import DEMO_TTL_MS, hash_key
from server.limits import UPLOAD_LIMIT
from tests.conftest import FakeClock, auth_headers, create_family

JPEG_BYTES = b"\xff\xd8\xff\xe0" + b"\x00\x10JFIF\x00" + b"\x11" * 32 + b"\xff\xd9"
JPEG_BYTES_2 = b"\xff\xd8\xff\xe1" + b"\x22" * 48 + b"\xff\xd9"
PNG_BYTES = b"\x89PNG\r\n\x1a\n" + b"\x00" * 32


def test_choose_each_wallpaper_and_version_rises(client: TestClient) -> None:
    radio_key, studio_key = create_family(client)

    initial = client.get("/api/family", headers=auth_headers(radio_key))
    assert initial.status_code == 200
    assert "img-src 'self' blob:" in initial.headers["content-security-policy"]
    assert initial.json()["wallpaper"] == "plain"
    assert initial.json()["photo"] is None
    version = initial.json()["version"]

    for wallpaper in ("marigold", "cracker", "wood", "plain"):
        resp = client.put(
            "/api/wallpaper",
            headers=auth_headers(studio_key),
            json={"wallpaper": wallpaper},
        )
        assert resp.status_code == 200
        assert resp.json() == {"wallpaper": wallpaper, "photo": None}

        fam = client.get("/api/family", headers=auth_headers(radio_key))
        assert fam.status_code == 200
        data = fam.json()
        assert data["wallpaper"] == wallpaper
        assert data["photo"] is None
        assert data["version"] > version
        version = data["version"]


def test_unknown_wallpaper_returns_400(client: TestClient) -> None:
    _, studio_key = create_family(client)

    for payload in (
        {"wallpaper": "neon"},
        {"wallpaper": ""},
        {"wallpaper": 123},
        {},
    ):
        resp = client.put(
            "/api/wallpaper",
            headers=auth_headers(studio_key),
            json=payload,
        )
        assert resp.status_code == 400
        assert "error" in resp.json()
        assert "message" in resp.json()


def test_photo_wallpaper_before_upload_returns_409(client: TestClient) -> None:
    _, studio_key = create_family(client)
    before = client.get("/api/family", headers=auth_headers(studio_key)).json()

    resp = client.put(
        "/api/wallpaper",
        headers=auth_headers(studio_key),
        json={"wallpaper": "photo"},
    )
    assert resp.status_code == 409
    assert resp.json()["error"] == "no_photo"

    after = client.get("/api/family", headers=auth_headers(studio_key)).json()
    assert after["wallpaper"] == "plain"
    assert after["version"] == before["version"]


def test_upload_and_read_photo_with_both_keys(client: TestClient) -> None:
    radio_key, studio_key = create_family(client)
    before_version = client.get(
        "/api/family", headers=auth_headers(studio_key)
    ).json()["version"]

    upload = client.post(
        "/api/wallpaper/photo",
        headers={**auth_headers(studio_key), "Content-Type": "application/octet-stream"},
        content=JPEG_BYTES,
    )
    assert upload.status_code == 201
    body = upload.json()
    photo_id = body["photo"]
    assert body == {"wallpaper": "photo", "photo": photo_id}
    assert isinstance(photo_id, str) and photo_id

    for key in (studio_key, radio_key):
        fam = client.get("/api/family", headers=auth_headers(key)).json()
        assert fam["wallpaper"] == "photo"
        assert fam["photo"] == photo_id
        assert fam["version"] > before_version

        img = client.get(
            f"/api/wallpaper/photo/{photo_id}",
            headers=auth_headers(key),
        )
        assert img.status_code == 200
        assert img.content == JPEG_BYTES
        assert img.headers["content-type"] == "image/jpeg"
        assert img.headers["cache-control"] == "private"

    switch = client.put(
        "/api/wallpaper",
        headers=auth_headers(studio_key),
        json={"wallpaper": "wood"},
    )
    assert switch.status_code == 200
    assert switch.json() == {"wallpaper": "wood", "photo": photo_id}

    back = client.put(
        "/api/wallpaper",
        headers=auth_headers(studio_key),
        json={"wallpaper": "photo"},
    )
    assert back.status_code == 200
    assert back.json() == {"wallpaper": "photo", "photo": photo_id}


def test_replace_photo_deletes_old_file(
    client: TestClient,
    app_ctx: tuple[FastAPI, Path, FakeClock],
) -> None:
    _, data_dir, _ = app_ctx
    _, studio_key = create_family(client)
    audio_dir = data_dir / "audio"

    first = client.post(
        "/api/wallpaper/photo",
        headers=auth_headers(studio_key),
        content=JPEG_BYTES,
    )
    assert first.status_code == 201
    first_id = first.json()["photo"]
    assert (audio_dir / first_id).is_file()
    v1 = client.get("/api/family", headers=auth_headers(studio_key)).json()["version"]

    second = client.post(
        "/api/wallpaper/photo",
        headers=auth_headers(studio_key),
        content=JPEG_BYTES_2,
    )
    assert second.status_code == 201
    second_id = second.json()["photo"]
    assert second_id != first_id
    assert not (audio_dir / first_id).exists()
    assert (audio_dir / second_id).is_file()

    v2 = client.get("/api/family", headers=auth_headers(studio_key)).json()["version"]
    assert v2 > v1

    old_resp = client.get(
        f"/api/wallpaper/photo/{first_id}",
        headers=auth_headers(studio_key),
    )
    assert old_resp.status_code == 404

    new_resp = client.get(
        f"/api/wallpaper/photo/{second_id}",
        headers=auth_headers(studio_key),
    )
    assert new_resp.status_code == 200
    assert new_resp.content == JPEG_BYTES_2


def test_delete_photo_returns_to_plain_and_preserves_other_wallpaper(
    client: TestClient,
    app_ctx: tuple[FastAPI, Path, FakeClock],
) -> None:
    _, data_dir, _ = app_ctx
    _, studio_key = create_family(client)
    audio_dir = data_dir / "audio"

    upload = client.post(
        "/api/wallpaper/photo",
        headers=auth_headers(studio_key),
        content=JPEG_BYTES,
    )
    assert upload.status_code == 201
    photo_id = upload.json()["photo"]
    v1 = client.get("/api/family", headers=auth_headers(studio_key)).json()["version"]

    delete = client.delete(
        "/api/wallpaper/photo",
        headers=auth_headers(studio_key),
    )
    assert delete.status_code == 204
    assert not (audio_dir / photo_id).exists()

    fam = client.get("/api/family", headers=auth_headers(studio_key)).json()
    assert fam["wallpaper"] == "plain"
    assert fam["photo"] is None
    assert fam["version"] > v1

    gone = client.get(
        f"/api/wallpaper/photo/{photo_id}",
        headers=auth_headers(studio_key),
    )
    assert gone.status_code == 404

    upload2 = client.post(
        "/api/wallpaper/photo",
        headers=auth_headers(studio_key),
        content=JPEG_BYTES,
    )
    assert upload2.status_code == 201
    photo_id_2 = upload2.json()["photo"]
    assert (
        client.put(
            "/api/wallpaper",
            headers=auth_headers(studio_key),
            json={"wallpaper": "marigold"},
        ).status_code
        == 200
    )
    v2 = client.get("/api/family", headers=auth_headers(studio_key)).json()["version"]

    delete2 = client.delete(
        "/api/wallpaper/photo",
        headers=auth_headers(studio_key),
    )
    assert delete2.status_code == 204
    assert not (audio_dir / photo_id_2).exists()
    fam2 = client.get("/api/family", headers=auth_headers(studio_key)).json()
    assert fam2["wallpaper"] == "marigold"
    assert fam2["photo"] is None
    assert fam2["version"] > v2


def test_radio_key_cannot_change_wallpaper_or_photo(client: TestClient) -> None:
    radio_key, _ = create_family(client)

    put_resp = client.put(
        "/api/wallpaper",
        headers=auth_headers(radio_key),
        json={"wallpaper": "marigold"},
    )
    assert put_resp.status_code == 403

    post_resp = client.post(
        "/api/wallpaper/photo",
        headers=auth_headers(radio_key),
        content=JPEG_BYTES,
    )
    assert post_resp.status_code == 403

    del_resp = client.delete(
        "/api/wallpaper/photo",
        headers=auth_headers(radio_key),
    )
    assert del_resp.status_code == 403


def test_other_family_gets_404_for_photo(client: TestClient) -> None:
    _, studio_a = create_family(client, name="Sharma")
    radio_b, studio_b = create_family(client, name="Verma")

    upload = client.post(
        "/api/wallpaper/photo",
        headers=auth_headers(studio_a),
        content=JPEG_BYTES,
    )
    assert upload.status_code == 201
    photo_id = upload.json()["photo"]

    for key in (studio_b, radio_b):
        resp = client.get(
            f"/api/wallpaper/photo/{photo_id}",
            headers=auth_headers(key),
        )
        assert resp.status_code == 404

    no_auth = client.get(f"/api/wallpaper/photo/{photo_id}")
    assert no_auth.status_code == 401


def test_not_a_jpeg_returns_415_and_leaves_no_file(
    client: TestClient,
    app_ctx: tuple[FastAPI, Path, FakeClock],
) -> None:
    _, data_dir, _ = app_ctx
    _, studio_key = create_family(client)
    audio_dir = data_dir / "audio"

    invalid_payloads = (
        PNG_BYTES,
        b"",
        b"\xff\xd8\xff",
        b"\xff\xd8\xff\xe0" + b"\x00" * 32,
        b"\x00\x00\x00\x00\xff\xd9",
        b"\xff\xd8\x00\x00\xff\xd9",
    )
    for payload in invalid_payloads:
        resp = client.post(
            "/api/wallpaper/photo",
            headers=auth_headers(studio_key),
            content=payload,
        )
        assert resp.status_code == 415

    assert list(audio_dir.iterdir()) == []


def test_photo_too_large_returns_413_and_exact_limit_succeeds(
    client: TestClient,
    app_ctx: tuple[FastAPI, Path, FakeClock],
) -> None:
    _, data_dir, _ = app_ctx
    _, studio_key = create_family(client)
    audio_dir = data_dir / "audio"

    too_large = (
        b"\xff\xd8\xff" + b"\x00" * (MAX_PHOTO_BYTES - 4) + b"\xff\xd9"
    )
    assert len(too_large) == MAX_PHOTO_BYTES + 1
    resp = client.post(
        "/api/wallpaper/photo",
        headers=auth_headers(studio_key),
        content=too_large,
    )
    assert resp.status_code == 413
    assert list(audio_dir.iterdir()) == []

    exact_limit = (
        b"\xff\xd8\xff" + b"\x00" * (MAX_PHOTO_BYTES - 5) + b"\xff\xd9"
    )
    assert len(exact_limit) == MAX_PHOTO_BYTES
    ok = client.post(
        "/api/wallpaper/photo",
        headers=auth_headers(studio_key),
        content=exact_limit,
    )
    assert ok.status_code == 201


def test_db_write_failure_deletes_new_photo_file(
    client: TestClient,
    app_ctx: tuple[FastAPI, Path, FakeClock],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    _, data_dir, _ = app_ctx
    _, studio_key = create_family(client)
    audio_dir = data_dir / "audio"

    def fail_set_photo(*_args: object, **kwargs: object) -> dict[str, object]:
        photo_id = str(kwargs["photo_id"])
        assert (audio_dir / photo_id).is_file()
        raise ApiError(500, "db_failed", "Simulated database failure.")

    monkeypatch.setattr(families, "set_wallpaper_photo", fail_set_photo)
    resp = client.post(
        "/api/wallpaper/photo",
        headers=auth_headers(studio_key),
        content=JPEG_BYTES,
    )
    assert resp.status_code == 500
    assert list(audio_dir.iterdir()) == []


def test_photo_upload_uses_upload_rate_limiter(
    client: TestClient,
    app_ctx: tuple[FastAPI, Path, FakeClock],
) -> None:
    _, _, clock = app_ctx
    _, studio_key = create_family(client)

    for _ in range(UPLOAD_LIMIT):
        resp = client.post(
            "/api/wallpaper/photo",
            headers=auth_headers(studio_key),
            content=JPEG_BYTES,
        )
        assert resp.status_code == 201

    limited = client.post(
        "/api/wallpaper/photo",
        headers=auth_headers(studio_key),
        content=JPEG_BYTES,
    )
    assert limited.status_code == 429
    assert limited.json()["error"] == "rate_limited"

    clock.advance_s(61)
    recovered = client.post(
        "/api/wallpaper/photo",
        headers=auth_headers(studio_key),
        content=JPEG_BYTES,
    )
    assert recovered.status_code == 201


def test_expired_demo_removes_photo_file(
    client: TestClient,
    app_ctx: tuple[FastAPI, Path, FakeClock],
) -> None:
    _, data_dir, clock = app_ctx
    demo = client.post("/api/demo")
    assert demo.status_code == 201
    studio_key = demo.json()["studio_key"]

    upload = client.post(
        "/api/wallpaper/photo",
        headers=auth_headers(studio_key),
        content=JPEG_BYTES,
    )
    assert upload.status_code == 201
    photo_id = upload.json()["photo"]
    photo_path = data_dir / "audio" / photo_id
    assert photo_path.is_file()

    clock.advance_ms(DEMO_TTL_MS + 1)

    fresh_demo = client.post("/api/demo")
    assert fresh_demo.status_code == 201
    assert not photo_path.exists()


def test_old_database_without_wallpaper_columns_migrates_safely(
    tmp_path: Path,
    clock: FakeClock,
    seed_dir: Path,
) -> None:
    data_dir = tmp_path / "legacy_data"
    db_path = data_dir / "ghar.db"
    audio_dir = data_dir / "audio"
    data_dir.mkdir(parents=True, exist_ok=True)

    radio_key = "legacy-radio-key"
    studio_key = "legacy-studio-key"
    conn = sqlite3.connect(db_path)
    try:
        conn.executescript(
            """
            CREATE TABLE families (
                id TEXT PRIMARY KEY,
                name TEXT NOT NULL,
                radio_key_hash TEXT NOT NULL UNIQUE,
                studio_key_hash TEXT NOT NULL UNIQUE,
                version INTEGER NOT NULL DEFAULT 1,
                demo INTEGER NOT NULL DEFAULT 0 CHECK (demo IN (0, 1)),
                created_at_ms INTEGER NOT NULL,
                expires_at_ms INTEGER
            );
            CREATE TABLE messages (
                seq INTEGER PRIMARY KEY AUTOINCREMENT,
                id TEXT NOT NULL UNIQUE,
                family_id TEXT NOT NULL,
                station_id TEXT,
                duration_ms INTEGER NOT NULL,
                content_type TEXT NOT NULL,
                size_bytes INTEGER NOT NULL,
                created_at_ms INTEGER NOT NULL
            );
            INSERT INTO messages VALUES (1, 'old', 'legacyfamilyid', NULL, 900, 'audio/wav', 9, 5);
            """
        )
        conn.execute(
            """
            INSERT INTO families (
                id, name, radio_key_hash, studio_key_hash,
                version, demo, created_at_ms, expires_at_ms
            ) VALUES (?, ?, ?, ?, 1, 0, ?, NULL)
            """,
            (
                "legacyfamilyid",
                "Verma",
                hash_key(radio_key),
                hash_key(studio_key),
                clock(),
            ),
        )
        conn.commit()
    finally:
        conn.close()

    init_db(db_path, audio_dir)
    init_db(db_path, audio_dir)

    application = create_app(
        data_dir=data_dir,
        seed_dir=seed_dir,
        web_dir=tmp_path / "web",
        clock_ms=clock,
    )
    with TestClient(application) as legacy_client:
        fam = legacy_client.get("/api/family", headers=auth_headers(radio_key))
        assert fam.status_code == 200
        data = fam.json()
        assert data["name"] == "Verma"
        assert data["wallpaper"] == "plain"
        assert data["photo"] is None
        studio = legacy_client.get("/api/family", headers=auth_headers(studio_key)).json()
        assert studio["replies"] == [
            {
                "id": "old",
                "duration_ms": 900,
                "created_at_ms": 5,
                "to": None,
                "by": None,
                "about_ms": None,
            }
        ]

        upd = legacy_client.put(
            "/api/wallpaper",
            headers=auth_headers(studio_key),
            json={"wallpaper": "cracker"},
        )
        assert upd.status_code == 200
        assert upd.json() == {"wallpaper": "cracker", "photo": None}

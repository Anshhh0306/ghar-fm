from __future__ import annotations

from pathlib import Path

from fastapi.testclient import TestClient

from server.app import create_app
from tests.conftest import (
    OGG_BYTES,
    WAV_BYTES,
    FakeClock,
    auth_headers,
    create_family,
    create_station,
    upload_message,
)


def _assert_security_headers(resp, *, expect_noindex: bool = False) -> None:
    csp = resp.headers.get("content-security-policy", "")
    assert "default-src 'self'" in csp
    assert "media-src 'self' blob:" in csp
    assert "unsafe-inline" not in csp
    assert "unsafe-eval" not in csp
    assert resp.headers.get("referrer-policy") == "no-referrer"
    assert resp.headers.get("x-content-type-options") == "nosniff"
    assert resp.headers.get("permissions-policy") == "microphone=(self)"
    if expect_noindex:
        assert resp.headers.get("x-robots-tag") == "noindex"
    else:
        assert "x-robots-tag" not in resp.headers


def test_healthz_and_time_endpoints(app_ctx) -> None:
    application, _, clock = app_ctx
    with TestClient(application) as client:
        health = client.get("/healthz")
        assert health.status_code == 200
        assert health.json() == {"ok": True}

        t1 = client.get("/api/time")
        assert t1.status_code == 200
        assert t1.json() == {"now_ms": clock.now_ms}

        clock.advance_ms(4321)
        t2 = client.get("/api/time")
        assert t2.json() == {"now_ms": clock.now_ms}


def test_rate_limits_family_creation_and_uploads_per_ip(app_ctx) -> None:
    application, _, clock = app_ctx
    with (
        TestClient(application, client=("10.0.0.1", 50000)) as client_a,
        TestClient(application, client=("10.0.0.2", 50000)) as client_b,
    ):
        # 40 family/demo creations per hour per IP (shared bucket)
        for i in range(20):
            assert (
                client_a.post("/api/families", json={"name": f"Fam {i}"}).status_code
                == 201
            )
        for _ in range(20):
            assert client_a.post("/api/demo").status_code == 201

        limited_fam = client_a.post("/api/families", json={"name": "Over"})
        assert limited_fam.status_code == 429
        assert limited_fam.json()["error"] == "rate_limited"
        assert int(limited_fam.headers["retry-after"]) >= 1

        limited_demo = client_a.post("/api/demo")
        assert limited_demo.status_code == 429

        # Different IP is unaffected
        radio_b, studio_b = create_family(client_b, "Other IP")
        station_b = create_station(client_b, studio_b)

        # After 1 hour, client_a can create again
        clock.advance_s(3601)
        assert (
            client_a.post("/api/families", json={"name": "After Hour"}).status_code
            == 201
        )

        # 20 uploads per minute per IP (shared across station messages and replies)
        for _ in range(10):
            resp = client_b.post(
                f"/api/stations/{station_b['id']}/messages",
                params={"duration_ms": 1000},
                headers=auth_headers(studio_b),
                content=WAV_BYTES,
            )
            assert resp.status_code == 201
        for _ in range(10):
            resp = client_b.post(
                "/api/replies",
                params={"duration_ms": 1000},
                headers=auth_headers(radio_b),
                content=OGG_BYTES,
            )
            assert resp.status_code == 201

        over_msg = client_b.post(
            f"/api/stations/{station_b['id']}/messages",
            params={"duration_ms": 1000},
            headers=auth_headers(studio_b),
            content=WAV_BYTES,
        )
        assert over_msg.status_code == 429
        assert int(over_msg.headers["retry-after"]) >= 1

        over_reply = client_b.post(
            "/api/replies",
            params={"duration_ms": 1000},
            headers=auth_headers(radio_b),
            content=OGG_BYTES,
        )
        assert over_reply.status_code == 429

        # After 1 minute, uploads work again
        clock.advance_s(61)
        ok_after = client_b.post(
            "/api/replies",
            params={"duration_ms": 1000},
            headers=auth_headers(radio_b),
            content=OGG_BYTES,
        )
        assert ok_after.status_code == 201


def test_security_headers_on_every_response_and_missing_web(
    tmp_path: Path,
    seed_dir: Path,
) -> None:
    clock = FakeClock()
    missing_web = tmp_path / "no_web_here"
    application = create_app(
        data_dir=tmp_path / "data",
        seed_dir=seed_dir,
        web_dir=missing_web,
        clock_ms=clock,
    )

    with TestClient(application) as client:
        # App starts and serves API even when web/ does not exist
        _assert_security_headers(client.get("/healthz"))
        _assert_security_headers(client.get("/api/time"))

        r_idx = client.get("/")
        assert r_idx.status_code == 404
        _assert_security_headers(r_idx, expect_noindex=False)

        r_radio = client.get("/radio")
        assert r_radio.status_code == 404
        _assert_security_headers(r_radio, expect_noindex=True)

        r_studio = client.get("/studio")
        assert r_studio.status_code == 404
        _assert_security_headers(r_studio, expect_noindex=True)

        r_static = client.get("/static/missing.js")
        assert r_static.status_code == 404
        _assert_security_headers(r_static, expect_noindex=False)

        # Auth errors, 201, 200, 304, 204, and audio responses all carry security headers
        _assert_security_headers(client.get("/api/family"))  # 401
        radio_key, studio_key = create_family(client)
        _assert_security_headers(
            client.post(
                "/api/stations",
                headers=auth_headers(radio_key),
                json={"name": "Nope"},
            )
        )  # 403

        station = create_station(client, studio_key)
        msg = upload_message(client, studio_key, station["id"])

        fam_resp = client.get("/api/family", headers=auth_headers(radio_key))
        _assert_security_headers(fam_resp)

        not_mod = client.get(
            "/api/family",
            headers={
                **auth_headers(radio_key),
                "If-None-Match": fam_resp.headers["etag"],
            },
        )
        assert not_mod.status_code == 304
        _assert_security_headers(not_mod)

        audio_resp = client.get(
            f"/api/audio/{msg['id']}", headers=auth_headers(radio_key)
        )
        assert audio_resp.status_code == 200
        _assert_security_headers(audio_resp)

        del_resp = client.delete(
            f"/api/stations/{station['id']}",
            headers=auth_headers(studio_key),
        )
        assert del_resp.status_code == 204
        _assert_security_headers(del_resp)


def test_web_pages_and_static_files_served_when_present(
    tmp_path: Path,
    seed_dir: Path,
) -> None:
    web_dir = tmp_path / "web"
    static_dir = web_dir / "static"
    static_dir.mkdir(parents=True)
    (web_dir / "index.html").write_text("<h1>Ghar FM</h1>", encoding="utf-8")
    (web_dir / "radio.html").write_text("<h1>Radio</h1>", encoding="utf-8")
    (web_dir / "studio.html").write_text("<h1>Studio</h1>", encoding="utf-8")
    (static_dir / "app.js").write_text("export const ok = true;\n", encoding="utf-8")

    application = create_app(
        data_dir=tmp_path / "data",
        seed_dir=seed_dir,
        web_dir=web_dir,
        clock_ms=FakeClock(),
    )

    with TestClient(application) as client:
        r_index = client.get("/")
        assert r_index.status_code == 200
        assert "Ghar FM" in r_index.text
        assert "text/html" in r_index.headers["content-type"]
        _assert_security_headers(r_index, expect_noindex=False)

        assert client.get("/favicon.ico").status_code == 404
        (static_dir / "favicon.ico").write_bytes(b"icon")
        r_icon = client.get("/favicon.ico")
        assert (r_icon.status_code, r_icon.content) == (200, b"icon")
        assert r_icon.headers["content-type"] == "image/x-icon"

        r_radio = client.get("/radio")
        assert r_radio.status_code == 200
        assert "Radio" in r_radio.text
        _assert_security_headers(r_radio, expect_noindex=True)

        r_studio = client.get("/studio")
        assert r_studio.status_code == 200
        assert "Studio" in r_studio.text
        _assert_security_headers(r_studio, expect_noindex=True)

        r_js = client.get("/static/app.js")
        assert r_js.status_code == 200
        assert "export const ok = true;" in r_js.text
        assert "javascript" in r_js.headers["content-type"]
        _assert_security_headers(r_js, expect_noindex=False)


def test_forged_forwarded_address_does_not_reset_the_rate_limit(
    tmp_path: Path,
    seed_dir: Path,
    monkeypatch,
) -> None:
    monkeypatch.setenv("GHAR_TRUST_PROXY", "1")
    application = create_app(data_dir=tmp_path / "data", seed_dir=seed_dir)
    with TestClient(application) as client:
        codes = [
            client.post(
                "/api/demo",
                headers={"X-Forwarded-For": f"10.0.0.{i}, 203.0.113.7:{4000 + i}"},
            ).status_code
            for i in range(41)
        ]
    assert codes == [201] * 40 + [429]


def test_oversized_json_is_refused(tmp_path: Path, seed_dir: Path) -> None:
    application = create_app(data_dir=tmp_path / "data", seed_dir=seed_dir)
    with TestClient(application) as client:
        response = client.post("/api/families", json={"name": "x" * 20_000})
    assert response.status_code == 413


def test_pages_and_scripts_are_rechecked_after_an_update(tmp_path: Path) -> None:
    with TestClient(create_app(data_dir=tmp_path)) as client:
        for path in ("/radio", "/static/radio.js"):
            assert client.get(path).headers["cache-control"] == "no-cache"
        assert client.get("/api/time").headers["cache-control"] == "no-store"

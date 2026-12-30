from __future__ import annotations

from collections.abc import Iterator
import io
from pathlib import Path
import struct
import wave

from fastapi import FastAPI
from fastapi.testclient import TestClient
import pytest

from server.app import create_app
from server.seed.make_placeholder import generate_seed

WEBM_BYTES = b"\x1a\x45\xdf\xa3" + b"\x00" * 64
OGG_BYTES = b"OggS" + b"\x00" * 64
MP4_BYTES = b"\x00\x00\x00\x18ftypisom\x00\x00\x02\x00isommp41" + b"\x00" * 32
MP3_ID3_BYTES = b"ID3\x03\x00\x00\x00\x00\x00\x00" + b"\x00" * 64
MP3_RAW_BYTES = b"\xff\xfb\x90\x00" + b"\x00" * 64


def make_wav_bytes(duration_ms: int = 1000, sample_rate: int = 8000) -> bytes:
    frames_count = max(1, int(sample_rate * duration_ms / 1000))
    buf = io.BytesIO()
    with wave.open(buf, "wb") as wav_file:
        wav_file.setnchannels(1)
        wav_file.setsampwidth(2)
        wav_file.setframerate(sample_rate)
        wav_file.writeframes(struct.pack("<h", 0) * frames_count)
    return buf.getvalue()


WAV_BYTES = make_wav_bytes(1000)


class FakeClock:
    def __init__(self, start_ms: int = 1_767_090_000_000) -> None:
        self.now_ms = start_ms

    def __call__(self) -> int:
        return self.now_ms

    def advance_ms(self, delta_ms: int) -> None:
        self.now_ms += delta_ms

    def advance_s(self, delta_s: float) -> None:
        self.now_ms += int(delta_s * 1000)


@pytest.fixture()
def clock() -> FakeClock:
    return FakeClock()


@pytest.fixture()
def seed_dir(tmp_path: Path) -> Path:
    path = tmp_path / "seed"
    generate_seed(path)
    return path


@pytest.fixture()
def app_ctx(
    tmp_path: Path,
    clock: FakeClock,
    seed_dir: Path,
) -> tuple[FastAPI, Path, FakeClock]:
    data_dir = tmp_path / "data"
    web_dir = tmp_path / "web"
    application = create_app(
        data_dir=data_dir,
        seed_dir=seed_dir,
        web_dir=web_dir,
        clock_ms=clock,
    )
    return application, data_dir, clock


@pytest.fixture()
def client(app_ctx: tuple[FastAPI, Path, FakeClock]) -> Iterator[TestClient]:
    application, _, _ = app_ctx
    with TestClient(application) as test_client:
        yield test_client


def auth_headers(key: str) -> dict[str, str]:
    return {"X-Ghar-Key": key}


def create_family(client: TestClient, name: str = "Sharma") -> tuple[str, str]:
    resp = client.post("/api/families", json={"name": name})
    assert resp.status_code == 201, resp.text
    data = resp.json()
    return data["radio_key"], data["studio_key"]


def create_station(
    client: TestClient,
    studio_key: str,
    name: str = "Aarav",
    relation: str = "Grandson, Pune",
) -> dict:
    resp = client.post(
        "/api/stations",
        headers=auth_headers(studio_key),
        json={"name": name, "relation": relation},
    )
    assert resp.status_code == 201, resp.text
    return resp.json()


def upload_message(
    client: TestClient,
    studio_key: str,
    station_id: str,
    data: bytes = WAV_BYTES,
    duration_ms: int = 5000,
    content_type: str = "application/octet-stream",
) -> dict:
    resp = client.post(
        f"/api/stations/{station_id}/messages",
        params={"duration_ms": duration_ms},
        headers={**auth_headers(studio_key), "Content-Type": content_type},
        content=data,
    )
    assert resp.status_code == 201, resp.text
    return resp.json()


def upload_reply(
    client: TestClient,
    radio_key: str,
    data: bytes = WAV_BYTES,
    duration_ms: int = 3000,
    content_type: str = "application/octet-stream",
) -> dict:
    resp = client.post(
        "/api/replies",
        params={"duration_ms": duration_ms},
        headers={**auth_headers(radio_key), "Content-Type": content_type},
        content=data,
    )
    assert resp.status_code == 201, resp.text
    return resp.json()

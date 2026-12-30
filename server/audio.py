from __future__ import annotations

from collections.abc import AsyncIterator, Iterable
from pathlib import Path
import wave

from server.errors import ApiError

MAX_AUDIO_BYTES = 4 * 1024 * 1024
MAX_PHOTO_BYTES = 2 * 1024 * 1024
_SNIFF_BYTES = 12
_JPEG_START = b"\xff\xd8\xff"
_JPEG_END = b"\xff\xd9"
_IMAGE_FTYP_BRANDS = frozenset({
    b"avif",
    b"avis",
    b"heic",
    b"heix",
    b"hevc",
    b"hevx",
    b"mif1",
    b"msf1",
})


def sniff_audio(header: bytes) -> str | None:
    if len(header) < 4:
        return None
    if header.startswith(b"\x1a\x45\xdf\xa3"):
        return "audio/webm"
    if header.startswith(b"OggS"):
        return "audio/ogg"
    if len(header) >= 12 and header[:4] == b"RIFF" and header[8:12] == b"WAVE":
        return "audio/wav"
    if (
        len(header) >= 12
        and header[4:8] == b"ftyp"
        and header[8:12] not in _IMAGE_FTYP_BRANDS
    ):
        return "audio/mp4"
    if (
        len(header) >= 10
        and header[:3] == b"ID3"
        and header[3] < 0xFF
        and header[4] < 0xFF
        and all((byte & 0x80) == 0 for byte in header[6:10])
    ):
        return "audio/mpeg"
    if (
        header[0] == 0xFF
        and (header[1] & 0xE0) == 0xE0
        and ((header[1] >> 3) & 0x03) != 0x01
        and ((header[1] >> 1) & 0x03) != 0x00
        and ((header[2] >> 4) & 0x0F) != 0x0F
        and ((header[2] >> 2) & 0x03) != 0x03
    ):
        return "audio/mpeg"
    return None


async def save_audio_stream(
    stream: AsyncIterator[bytes],
    dest: Path,
    *,
    max_bytes: int = MAX_AUDIO_BYTES,
) -> tuple[str, int]:
    total = 0
    header = bytearray()
    content_type: str | None = None
    try:
        with dest.open("wb") as handle:
            async for chunk in stream:
                if not chunk:
                    continue
                if total + len(chunk) > max_bytes:
                    raise ApiError(
                        413,
                        "audio_too_large",
                        "Audio must be at most 4 MB.",
                    )
                if len(header) < _SNIFF_BYTES:
                    need = _SNIFF_BYTES - len(header)
                    header.extend(chunk[:need])
                    if len(header) >= _SNIFF_BYTES and content_type is None:
                        content_type = sniff_audio(bytes(header))
                        if content_type is None:
                            raise ApiError(
                                415,
                                "unsupported_media_type",
                                "Unsupported audio format.",
                            )
                handle.write(chunk)
                total += len(chunk)
        if content_type is None:
            content_type = sniff_audio(bytes(header))
            if content_type is None:
                raise ApiError(
                    415,
                    "unsupported_media_type",
                    "Unsupported audio format.",
                )
        return content_type, total
    except BaseException:
        dest.unlink(missing_ok=True)
        raise


async def save_photo_stream(
    stream: AsyncIterator[bytes],
    dest: Path,
    *,
    max_bytes: int = MAX_PHOTO_BYTES,
) -> int:
    total = 0
    header = bytearray()
    tail = b""
    try:
        with dest.open("wb") as handle:
            async for chunk in stream:
                if not chunk:
                    continue
                if total + len(chunk) > max_bytes:
                    raise ApiError(
                        413,
                        "photo_too_large",
                        "Photo must be at most 2 MB.",
                    )
                if len(header) < len(_JPEG_START):
                    need = len(_JPEG_START) - len(header)
                    header.extend(chunk[:need])
                    if (
                        len(header) == len(_JPEG_START)
                        and bytes(header) != _JPEG_START
                    ):
                        raise ApiError(
                            415,
                            "unsupported_media_type",
                            "Photo must be a JPEG image.",
                        )
                if len(chunk) >= len(_JPEG_END):
                    tail = chunk[-len(_JPEG_END) :]
                else:
                    tail = (tail + chunk)[-len(_JPEG_END) :]
                handle.write(chunk)
                total += len(chunk)
        if bytes(header) != _JPEG_START or tail != _JPEG_END:
            raise ApiError(
                415,
                "unsupported_media_type",
                "Photo must be a JPEG image.",
            )
        return total
    except BaseException:
        dest.unlink(missing_ok=True)
        raise


def wav_duration_ms(path: Path) -> int | None:
    try:
        with wave.open(str(path), "rb") as wav_file:
            rate = wav_file.getframerate()
            if rate <= 0:
                return None
            return round(wav_file.getnframes() * 1000 / rate)
    except (wave.Error, EOFError, OSError):
        return None


def remove_audio_files(audio_dir: Path, message_ids: Iterable[str]) -> None:
    for message_id in message_ids:
        try:
            (audio_dir / message_id).unlink(missing_ok=True)
        except OSError:
            pass

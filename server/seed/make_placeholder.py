from __future__ import annotations

import json
import math
from pathlib import Path
import struct
import wave

SAMPLE_RATE = 16_000
AMPLITUDE = 10_000

PLACEHOLDER_MEMBERS: list[dict[str, object]] = [
    {
        "name": "Aarav",
        "relation": "Grandson, Pune",
        "file": "aarav.wav",
        "notes_hz": (261.63, 329.63, 392.00),
        "duration_s": 1.5,
    },
    {
        "name": "Meera",
        "relation": "Granddaughter, Bengaluru",
        "file": "meera.wav",
        "notes_hz": (293.66, 369.99, 440.00),
        "duration_s": 1.6,
    },
    {
        "name": "Rajesh",
        "relation": "Son, Dubai",
        "file": "rajesh.wav",
        "notes_hz": (329.63, 415.30, 493.88),
        "duration_s": 1.4,
    },
    {
        "name": "Sunita",
        "relation": "Daughter, Jaipur",
        "file": "sunita.wav",
        "notes_hz": (349.23, 440.00, 523.25),
        "duration_s": 1.5,
    },
    {
        "name": "Kabir",
        "relation": "Grandson, Toronto",
        "file": "kabir.wav",
        "notes_hz": (392.00, 493.88, 587.33),
        "duration_s": 1.3,
    },
]


def _write_tone_wav(
    dest: Path,
    notes_hz: tuple[float, ...],
    duration_s: float,
) -> None:
    total_frames = int(SAMPLE_RATE * duration_s)
    fade_frames = max(1, int(SAMPLE_RATE * 0.04))
    segment_frames = max(1, total_frames // len(notes_hz))
    frames = bytearray()
    for i in range(total_frames):
        note_idx = min(len(notes_hz) - 1, i // segment_frames)
        freq = notes_hz[note_idx]
        env = 1.0
        if i < fade_frames:
            env = i / fade_frames
        elif i >= total_frames - fade_frames:
            env = (total_frames - 1 - i) / fade_frames
        sample = int(
            AMPLITUDE * env * math.sin(2.0 * math.pi * freq * i / SAMPLE_RATE)
        )
        frames.extend(struct.pack("<h", sample))
    with wave.open(str(dest), "wb") as wav_file:
        wav_file.setnchannels(1)
        wav_file.setsampwidth(2)
        wav_file.setframerate(SAMPLE_RATE)
        wav_file.writeframes(bytes(frames))


def generate_seed(seed_dir: Path | None = None) -> list[dict[str, str]]:
    target_dir = seed_dir or Path(__file__).resolve().parent
    target_dir.mkdir(parents=True, exist_ok=True)
    manifest: list[dict[str, str]] = []
    for member in PLACEHOLDER_MEMBERS:
        filename = str(member["file"])
        notes_hz = tuple(float(n) for n in member["notes_hz"])  # type: ignore[union-attr]
        duration_s = float(member["duration_s"])  # type: ignore[arg-type]
        _write_tone_wav(target_dir / filename, notes_hz, duration_s)
        manifest.append(
            {
                "name": str(member["name"]),
                "relation": str(member["relation"]),
                "file": filename,
            }
        )
    (target_dir / "seed.json").write_text(
        json.dumps(manifest, indent=2) + "\n",
        encoding="utf-8",
    )
    return manifest


if __name__ == "__main__":
    generate_seed()

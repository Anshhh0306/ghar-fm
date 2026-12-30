from __future__ import annotations

from dataclasses import dataclass
import hashlib
import json
from pathlib import Path
import secrets
import shutil
import sqlite3
from typing import Any, Literal

from server.audio import (
    MAX_AUDIO_BYTES,
    remove_audio_files,
    sniff_audio,
    wav_duration_ms,
)
from server.db import transaction
from server.errors import ApiError
from server.limits import (
    MAX_DURATION_MS,
    MAX_MESSAGES_PER_FAMILY,
    MAX_STATIONS_PER_FAMILY,
    MIN_DURATION_MS,
    validate_name,
    validate_relation,
)

Role = Literal["radio", "studio"]

DEMO_TTL_MS = 72 * 60 * 60 * 1000
BROADCAST_GAP_MS = 1200
BROADCAST_LEAD_MS = 2500  # Room for the New Year bell before the first voice.
MIN_FREQ_TENTHS = 880
MAX_FREQ_TENTHS = 1080
MIN_FREQ_GAP_TENTHS = 12
SLOT_STEP_TENTHS = 17
DEFAULT_SEED_DURATION_MS = 5000
DEMO_FAMILY_NAME = "Sharma"


@dataclass(frozen=True)
class AuthContext:
    family_id: str
    role: Role
    version: int


def hash_key(key: str) -> str:
    return hashlib.sha256(key.encode("utf-8")).hexdigest()


def generate_id() -> str:
    return secrets.token_hex(16)


def generate_key(prefix: str = "") -> str:
    return prefix + secrets.token_urlsafe(24)[len(prefix) :]


def authenticate(
    conn: sqlite3.Connection,
    raw_key: str | None,
    now_ms: int,
) -> AuthContext:
    if not raw_key:
        raise ApiError(401, "unauthorized", "Missing access key.")
    key_hash = hash_key(raw_key)
    row = conn.execute(
        """
        SELECT id, version, expires_at_ms,
               CASE WHEN studio_key_hash = ? THEN 'studio' ELSE 'radio' END AS role
        FROM families
        WHERE studio_key_hash = ? OR radio_key_hash = ?
        """,
        (key_hash, key_hash, key_hash),
    ).fetchone()
    if row is None:
        raise ApiError(401, "unauthorized", "Invalid access key.")
    if row["expires_at_ms"] is not None and row["expires_at_ms"] <= now_ms:
        raise ApiError(401, "unauthorized", "This demo family has expired.")
    return AuthContext(
        family_id=row["id"],
        role=row["role"],
        version=row["version"],
    )


def require_role(auth: AuthContext, required: Role) -> None:
    if auth.role != required:
        raise ApiError(
            403,
            "forbidden",
            f"This action requires the {required} key.",
        )


def replace_key(conn: sqlite3.Connection, *, family_id: str, role: Role, key: str) -> None:
    key_hash = hash_key(key)
    with transaction(conn):
        taken = conn.execute(
            "SELECT 1 FROM families WHERE radio_key_hash = ? OR studio_key_hash = ?",
            (key_hash, key_hash),
        ).fetchone()
        if taken is not None:
            raise ApiError(409, "key_taken", "Choose another key.")
        column = "radio_key_hash" if role == "radio" else "studio_key_hash"
        conn.execute(
            f"UPDATE families SET {column} = ?, version = version + 1 WHERE id = ?",
            (key_hash, family_id),
        )


def allocate_frequency_tenths(
    family_id: str,
    existing_tenths: list[int],
) -> int:
    # A 12-slot grid with 1.7 MHz step guarantees all 12 stations fit across any add/delete order.
    base = MIN_FREQ_TENTHS + (int(family_id[:4], 16) % 14)
    grid = [base + i * SLOT_STEP_TENTHS for i in range(MAX_STATIONS_PER_FAMILY)]
    candidates = [
        slot
        for slot in grid
        if all(abs(slot - cur) >= MIN_FREQ_GAP_TENTHS for cur in existing_tenths)
    ]
    if not candidates:
        candidates = [
            freq
            for freq in range(MIN_FREQ_TENTHS, MAX_FREQ_TENTHS + 1)
            if all(abs(freq - cur) >= MIN_FREQ_GAP_TENTHS for cur in existing_tenths)
        ]
    if not candidates:
        raise ApiError(409, "station_limit", "No frequency slot is available.")
    if not existing_tenths:
        return candidates[len(candidates) // 3]
    return max(
        candidates,
        key=lambda slot: (
            min(abs(slot - cur) for cur in existing_tenths),
            -abs(slot - 980),
        ),
    )


def create_family(
    conn: sqlite3.Connection,
    *,
    name: str,
    now_ms: int,
) -> dict[str, str]:
    family_id = generate_id()
    radio_key = generate_key()
    studio_key = generate_key()
    with transaction(conn):
        conn.execute(
            """
            INSERT INTO families (
                id, name, radio_key_hash, studio_key_hash,
                version, demo, created_at_ms, expires_at_ms
            ) VALUES (?, ?, ?, ?, 1, 0, ?, NULL)
            """,
            (
                family_id,
                name,
                hash_key(radio_key),
                hash_key(studio_key),
                now_ms,
            ),
        )
    return {"radio_key": radio_key, "studio_key": studio_key}


def purge_expired_demos(
    conn: sqlite3.Connection,
    audio_dir: Path,
    now_ms: int,
) -> int:
    message_ids: list[str] = []
    photo_ids: list[str] = []
    with transaction(conn):
        expired_rows = conn.execute(
            """
            SELECT id, photo_id FROM families
            WHERE demo = 1 AND expires_at_ms IS NOT NULL AND expires_at_ms <= ?
            """,
            (now_ms,),
        ).fetchall()
        if not expired_rows:
            return 0
        family_ids = [row["id"] for row in expired_rows]
        photo_ids = [
            row["photo_id"] for row in expired_rows if row["photo_id"] is not None
        ]
        placeholders = ",".join("?" for _ in family_ids)
        msg_rows = conn.execute(
            f"SELECT id FROM messages WHERE family_id IN ({placeholders})",
            family_ids,
        ).fetchall()
        message_ids = [row["id"] for row in msg_rows]
        conn.execute(
            f"DELETE FROM families WHERE id IN ({placeholders})",
            family_ids,
        )
    remove_audio_files(audio_dir, [*message_ids, *photo_ids])
    return len(family_ids)


def _load_seed_entries(seed_dir: Path) -> list[dict[str, Any]]:
    manifest_path = seed_dir / "seed.json"
    if not manifest_path.is_file():
        raise ApiError(
            503,
            "demo_unavailable",
            "Demo seed data is not available.",
        )
    try:
        raw_manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    except (OSError, ValueError) as exc:
        raise ApiError(
            503,
            "demo_unavailable",
            "Demo seed data could not be loaded.",
        ) from exc
    if not isinstance(raw_manifest, list) or not raw_manifest:
        raise ApiError(
            503,
            "demo_unavailable",
            "Demo seed data is empty.",
        )

    seed_root = seed_dir.resolve()
    prepared: list[dict[str, Any]] = []
    for item in raw_manifest:
        if not isinstance(item, dict):
            raise ApiError(503, "demo_unavailable", "Demo seed entry is invalid.")
        is_reply = item.get("reply") is True
        name = "" if is_reply else validate_name(item.get("name"))
        relation = validate_relation(item.get("relation", ""))
        rel_file = item.get("file")
        if not isinstance(rel_file, str) or not rel_file:
            raise ApiError(503, "demo_unavailable", "Demo seed audio file is missing.")
        src_path = (seed_root / rel_file).resolve()
        if not src_path.is_relative_to(seed_root) or not src_path.is_file():
            raise ApiError(503, "demo_unavailable", "Demo seed audio file is missing.")
        size_bytes = src_path.stat().st_size
        if size_bytes <= 0 or size_bytes > MAX_AUDIO_BYTES:
            raise ApiError(503, "demo_unavailable", "Demo seed audio file is invalid.")
        with src_path.open("rb") as handle:
            header = handle.read(12)
        content_type = sniff_audio(header)
        if content_type is None:
            raise ApiError(503, "demo_unavailable", "Demo seed audio format is invalid.")

        raw_dur = item.get("duration_ms")
        if (
            isinstance(raw_dur, int)
            and not isinstance(raw_dur, bool)
            and MIN_DURATION_MS <= raw_dur <= MAX_DURATION_MS
        ):
            duration_ms = raw_dur
        elif content_type == "audio/wav":
            measured = wav_duration_ms(src_path)
            if measured is None:
                duration_ms = DEFAULT_SEED_DURATION_MS
            else:
                duration_ms = max(MIN_DURATION_MS, min(MAX_DURATION_MS, measured))
        else:
            duration_ms = DEFAULT_SEED_DURATION_MS

        prepared.append(
            {
                "reply": is_reply,
                "name": name,
                "relation": relation,
                "freq_tenths": item.get("freq_tenths"),
                "src_path": src_path,
                "content_type": content_type,
                "size_bytes": size_bytes,
                "duration_ms": duration_ms,
            }
        )
    return prepared


def create_demo_family(
    conn: sqlite3.Connection,
    *,
    seed_dir: Path,
    audio_dir: Path,
    now_ms: int,
) -> dict[str, str]:
    purge_expired_demos(conn, audio_dir, now_ms)
    entries = _load_seed_entries(seed_dir)

    family_id = generate_id()
    # The page reads the prefix to tell an ended demo from a radio that does not exist.
    radio_key = generate_key("demo")
    studio_key = generate_key("demo")
    audio_dir.mkdir(parents=True, exist_ok=True)

    written_ids: list[str] = []
    try:
        staged: list[dict[str, Any]] = []
        existing_freqs: list[int] = []
        for entry in entries:
            station_id = None if entry["reply"] else generate_id()
            message_id = generate_id()
            freq_tenths = entry["freq_tenths"]
            if station_id:
                freq_tenths = freq_tenths or allocate_frequency_tenths(family_id, existing_freqs)
                existing_freqs.append(freq_tenths)
            shutil.copyfile(entry["src_path"], audio_dir / message_id)
            written_ids.append(message_id)
            staged.append(
                {
                    **entry,
                    "station_id": station_id,
                    "message_id": message_id,
                    "freq_tenths": freq_tenths,
                }
            )

        with transaction(conn):
            conn.execute(
                """
                INSERT INTO families (
                    id, name, radio_key_hash, studio_key_hash,
                    version, demo, created_at_ms, expires_at_ms
                ) VALUES (?, ?, ?, ?, 1, 1, ?, ?)
                """,
                (
                    family_id,
                    DEMO_FAMILY_NAME,
                    hash_key(radio_key),
                    hash_key(studio_key),
                    now_ms,
                    now_ms + DEMO_TTL_MS,
                ),
            )
            for item in staged:
                if item["station_id"]:
                    conn.execute(
                        """
                        INSERT INTO stations (
                            id, family_id, name, relation, freq_tenths, created_at_ms
                        ) VALUES (?, ?, ?, ?, ?, ?)
                        """,
                        (
                            item["station_id"],
                            family_id,
                            item["name"],
                            item["relation"],
                            item["freq_tenths"],
                            now_ms,
                        ),
                    )
                conn.execute(
                    """
                    INSERT INTO messages (
                        id, family_id, station_id, duration_ms,
                        content_type, size_bytes, created_at_ms, reply_to, reply_by
                    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
                    """,
                    (
                        item["message_id"],
                        family_id,
                        item["station_id"],
                        item["duration_ms"],
                        item["content_type"],
                        item["size_bytes"],
                        now_ms,
                        "" if item["reply"] else None,
                        "Dadi" if item["reply"] else None,
                    ),
                )
    except BaseException:
        remove_audio_files(audio_dir, written_ids)
        raise

    return {"radio_key": radio_key, "studio_key": studio_key}


def get_family(conn: sqlite3.Connection, auth: AuthContext) -> dict[str, Any]:
    fam = conn.execute(
        "SELECT name, version, demo, wallpaper, photo_id FROM families WHERE id = ?",
        (auth.family_id,),
    ).fetchone()
    if fam is None:
        raise ApiError(401, "unauthorized", "Invalid access key.")

    station_rows = conn.execute(
        """
        SELECT id, name, relation, freq_tenths
        FROM stations
        WHERE family_id = ?
        ORDER BY freq_tenths ASC
        """,
        (auth.family_id,),
    ).fetchall()

    msg_rows = conn.execute(
        """
        SELECT id, station_id, duration_ms, created_at_ms
        FROM messages
        WHERE family_id = ? AND station_id IS NOT NULL
        ORDER BY created_at_ms DESC, seq DESC
        """,
        (auth.family_id,),
    ).fetchall()
    messages_by_station: dict[str, list[dict[str, Any]]] = {}
    for row in msg_rows:
        messages_by_station.setdefault(row["station_id"], []).append(
            {
                "id": row["id"],
                "duration_ms": row["duration_ms"],
                "created_at_ms": row["created_at_ms"],
            }
        )

    stations = [
        {
            "id": row["id"],
            "name": row["name"],
            "relation": row["relation"],
            "freq": round(row["freq_tenths"] / 10, 1),
            "messages": messages_by_station.get(row["id"], []),
        }
        for row in station_rows
    ]

    reply_rows = conn.execute(
        """
        SELECT id, duration_ms, created_at_ms, reply_to, reply_by, reply_about_ms
        FROM messages
        WHERE family_id = ? AND station_id IS NULL
        ORDER BY created_at_ms DESC, seq DESC
        """,
        (auth.family_id,),
    ).fetchall()
    replies = [
        {
            "id": row["id"],
            "duration_ms": row["duration_ms"],
            "created_at_ms": row["created_at_ms"],
            "to": row["reply_to"],
            "by": row["reply_by"],
            "about_ms": row["reply_about_ms"],
        }
        for row in reply_rows
    ]

    broadcast_row = conn.execute(
        """
        SELECT title, starts_at_ms, ends_at_ms
        FROM broadcasts
        WHERE family_id = ?
        """,
        (auth.family_id,),
    ).fetchone()
    broadcast: dict[str, Any] | None = None
    if broadcast_row is not None:
        item_rows = conn.execute(
            """
            SELECT message_id, station_id, offset_ms, duration_ms
            FROM broadcast_items
            WHERE family_id = ?
            ORDER BY position ASC
            """,
            (auth.family_id,),
        ).fetchall()
        broadcast = {
            "title": broadcast_row["title"],
            "starts_at_ms": broadcast_row["starts_at_ms"],
            "ends_at_ms": broadcast_row["ends_at_ms"],
            "items": [
                {
                    "message_id": item["message_id"],
                    "station_id": item["station_id"],
                    "offset_ms": item["offset_ms"],
                    "duration_ms": item["duration_ms"],
                }
                for item in item_rows
            ],
        }

    return {
        "name": fam["name"],
        "role": auth.role,
        "version": fam["version"],
        "demo": bool(fam["demo"]),
        "stations": stations,
        "replies": replies,
        "wallpaper": fam["wallpaper"],
        "photo": fam["photo_id"],
        "broadcast": broadcast,
    }


def create_station(
    conn: sqlite3.Connection,
    *,
    family_id: str,
    name: str,
    relation: str,
    now_ms: int,
) -> dict[str, Any]:
    station_id = generate_id()
    with transaction(conn):
        existing_rows = conn.execute(
            "SELECT freq_tenths FROM stations WHERE family_id = ?",
            (family_id,),
        ).fetchall()
        if len(existing_rows) >= MAX_STATIONS_PER_FAMILY:
            raise ApiError(
                409,
                "station_limit",
                f"A family can have at most {MAX_STATIONS_PER_FAMILY} stations.",
            )
        existing_freqs = [row["freq_tenths"] for row in existing_rows]
        freq_tenths = allocate_frequency_tenths(family_id, existing_freqs)
        conn.execute(
            """
            INSERT INTO stations (
                id, family_id, name, relation, freq_tenths, created_at_ms
            ) VALUES (?, ?, ?, ?, ?, ?)
            """,
            (station_id, family_id, name, relation, freq_tenths, now_ms),
        )
        conn.execute(
            "UPDATE families SET version = version + 1 WHERE id = ?",
            (family_id,),
        )
    return {
        "id": station_id,
        "name": name,
        "relation": relation,
        "freq": round(freq_tenths / 10, 1),
        "messages": [],
    }


def delete_station(
    conn: sqlite3.Connection,
    *,
    family_id: str,
    station_id: str,
    audio_dir: Path,
    only_empty: bool = False,
) -> None:
    message_ids: list[str] = []
    with transaction(conn):
        exists = conn.execute(
            "SELECT 1 FROM stations WHERE id = ? AND family_id = ?",
            (station_id, family_id),
        ).fetchone()
        if exists is None:
            raise ApiError(404, "not_found", "Station not found.")
        if only_empty:
            ensure_station_empty(conn, station_id=station_id)

        msg_rows = conn.execute(
            "SELECT id FROM messages WHERE family_id = ? AND station_id = ?",
            (family_id, station_id),
        ).fetchall()
        message_ids = [row["id"] for row in msg_rows]

        in_broadcast = conn.execute(
            "SELECT 1 FROM broadcast_items WHERE family_id = ? AND station_id = ? LIMIT 1",
            (family_id, station_id),
        ).fetchone()
        if in_broadcast is not None:
            conn.execute(
                "DELETE FROM broadcasts WHERE family_id = ?",
                (family_id,),
            )

        conn.execute(
            "DELETE FROM stations WHERE id = ? AND family_id = ?",
            (station_id, family_id),
        )
        conn.execute(
            "UPDATE families SET version = version + 1 WHERE id = ?",
            (family_id,),
        )
    remove_audio_files(audio_dir, message_ids)


def ensure_station_exists(
    conn: sqlite3.Connection,
    *,
    family_id: str,
    station_id: str,
) -> None:
    row = conn.execute(
        "SELECT 1 FROM stations WHERE id = ? AND family_id = ?",
        (station_id, family_id),
    ).fetchone()
    if row is None:
        raise ApiError(404, "not_found", "Station not found.")


def ensure_station_empty(conn: sqlite3.Connection, *, station_id: str) -> None:
    """The radio key may add a new voice, but never touch one that is already there."""
    row = conn.execute(
        "SELECT 1 FROM messages WHERE station_id = ? LIMIT 1", (station_id,)
    ).fetchone()
    if row is not None:
        raise ApiError(403, "forbidden", "This action requires the studio key.")


def ensure_message_capacity(conn: sqlite3.Connection, *, family_id: str) -> None:
    row = conn.execute(
        "SELECT COUNT(*) AS cnt FROM messages WHERE family_id = ?",
        (family_id,),
    ).fetchone()
    if row is not None and row["cnt"] >= MAX_MESSAGES_PER_FAMILY:
        raise ApiError(
            409,
            "message_limit",
            f"A family can have at most {MAX_MESSAGES_PER_FAMILY} messages.",
        )


def insert_message(
    conn: sqlite3.Connection,
    *,
    message_id: str,
    family_id: str,
    station_id: str | None,
    duration_ms: int,
    content_type: str,
    size_bytes: int,
    now_ms: int,
    reply_to: str | None = None,
    reply_by: str | None = None,
    reply_about: str | None = None,
    only_empty: bool = False,
) -> dict[str, Any]:
    with transaction(conn):
        if station_id is not None:
            ensure_station_exists(conn, family_id=family_id, station_id=station_id)
            if only_empty:
                ensure_station_empty(conn, station_id=station_id)
        about_ms = None
        if reply_to:
            row = conn.execute(
                "SELECT created_at_ms FROM messages"
                " WHERE id = ? AND station_id = ? AND family_id = ?",
                (reply_about, reply_to, family_id),
            ).fetchone()
            about_ms = row["created_at_ms"] if row else None
            # Keep the name, so the reply still makes sense if the station goes.
            row = conn.execute(
                "SELECT name FROM stations WHERE id = ? AND family_id = ?",
                (reply_to, family_id),
            ).fetchone()
            reply_to = row["name"] if row else None
        ensure_message_capacity(conn, family_id=family_id)
        conn.execute(
            """
            INSERT INTO messages (
                id, family_id, station_id, duration_ms,
                content_type, size_bytes, created_at_ms, reply_to, reply_by, reply_about_ms
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                message_id,
                family_id,
                station_id,
                duration_ms,
                content_type,
                size_bytes,
                now_ms,
                reply_to,
                reply_by,
                about_ms,
            ),
        )
        conn.execute(
            "UPDATE families SET version = version + 1 WHERE id = ?",
            (family_id,),
        )
    return {
        "id": message_id,
        "duration_ms": duration_ms,
        "created_at_ms": now_ms,
    }


def delete_message(
    conn: sqlite3.Connection,
    *,
    family_id: str,
    message_id: str,
    audio_dir: Path,
) -> None:
    with transaction(conn):
        row = conn.execute(
            "SELECT id FROM messages WHERE id = ? AND family_id = ?",
            (message_id, family_id),
        ).fetchone()
        if row is None:
            raise ApiError(404, "not_found", "Message not found.")

        in_broadcast = conn.execute(
            "SELECT 1 FROM broadcast_items WHERE family_id = ? AND message_id = ? LIMIT 1",
            (family_id, message_id),
        ).fetchone()
        if in_broadcast is not None:
            conn.execute(
                "DELETE FROM broadcasts WHERE family_id = ?",
                (family_id,),
            )

        conn.execute(
            "DELETE FROM messages WHERE id = ? AND family_id = ?",
            (message_id, family_id),
        )
        conn.execute(
            "UPDATE families SET version = version + 1 WHERE id = ?",
            (family_id,),
        )
    remove_audio_files(audio_dir, [message_id])


def get_audio_meta(
    conn: sqlite3.Connection,
    *,
    auth: AuthContext,
    message_id: str,
) -> tuple[str, str]:
    row = conn.execute(
        "SELECT id, station_id, content_type FROM messages WHERE id = ? AND family_id = ?",
        (message_id, auth.family_id),
    ).fetchone()
    if row is None:
        raise ApiError(404, "not_found", "Audio not found.")
    return row["id"], row["content_type"]


def put_broadcast(
    conn: sqlite3.Connection,
    *,
    family_id: str,
    title: str,
    starts_at_ms: int,
    now_ms: int,
    from_radio: bool = False,
) -> dict[str, Any]:
    with transaction(conn):
        planned = conn.execute(
            "SELECT 1 FROM broadcasts WHERE family_id = ? AND ends_at_ms > ?",
            (family_id, now_ms),
        ).fetchone()
        if planned is not None and from_radio:
            raise ApiError(403, "forbidden", "Replacing a planned show requires the studio key.")
        station_rows = conn.execute(
            """
            SELECT id FROM stations
            WHERE family_id = ?
            ORDER BY freq_tenths ASC
            """,
            (family_id,),
        ).fetchall()

        items: list[dict[str, Any]] = []
        offset_ms = BROADCAST_LEAD_MS
        for station in station_rows:
            msg = conn.execute(
                """
                SELECT id, duration_ms
                FROM messages
                WHERE family_id = ? AND station_id = ?
                ORDER BY created_at_ms DESC, seq DESC
                LIMIT 1
                """,
                (family_id, station["id"]),
            ).fetchone()
            if msg is None:
                continue
            if items:
                offset_ms += BROADCAST_GAP_MS
            items.append(
                {
                    "message_id": msg["id"],
                    "station_id": station["id"],
                    "offset_ms": offset_ms,
                    "duration_ms": msg["duration_ms"],
                }
            )
            offset_ms += msg["duration_ms"]

        if not items:
            raise ApiError(
                409,
                "no_messages",
                "Add at least one station message before scheduling a broadcast.",
            )

        ends_at_ms = starts_at_ms + offset_ms
        conn.execute("DELETE FROM broadcasts WHERE family_id = ?", (family_id,))
        conn.execute(
            """
            INSERT INTO broadcasts (
                family_id, title, starts_at_ms, ends_at_ms, created_at_ms, from_radio
            ) VALUES (?, ?, ?, ?, ?, ?)
            """,
            (family_id, title, starts_at_ms, ends_at_ms, now_ms, from_radio),
        )
        conn.executemany(
            """
            INSERT INTO broadcast_items (
                family_id, position, message_id, station_id, offset_ms, duration_ms
            ) VALUES (?, ?, ?, ?, ?, ?)
            """,
            [
                (
                    family_id,
                    pos,
                    item["message_id"],
                    item["station_id"],
                    item["offset_ms"],
                    item["duration_ms"],
                )
                for pos, item in enumerate(items)
            ],
        )
        conn.execute(
            "UPDATE families SET version = version + 1 WHERE id = ?",
            (family_id,),
        )

    return {
        "title": title,
        "starts_at_ms": starts_at_ms,
        "ends_at_ms": ends_at_ms,
        "items": items,
    }


def delete_broadcast(
    conn: sqlite3.Connection, *, family_id: str, from_radio: bool = False
) -> None:
    with transaction(conn):
        planned = conn.execute(
            "SELECT from_radio FROM broadcasts WHERE family_id = ?", (family_id,)
        ).fetchone()
        if from_radio and planned is not None and not planned["from_radio"]:
            raise ApiError(403, "forbidden", "Cancelling a planned show requires the studio key.")
        cur = conn.execute(
            "DELETE FROM broadcasts WHERE family_id = ?",
            (family_id,),
        )
        if cur.rowcount > 0:
            conn.execute(
                "UPDATE families SET version = version + 1 WHERE id = ?",
                (family_id,),
            )


def set_wallpaper(
    conn: sqlite3.Connection,
    *,
    family_id: str,
    wallpaper: str,
) -> dict[str, Any]:
    with transaction(conn):
        row = conn.execute(
            "SELECT photo_id FROM families WHERE id = ?",
            (family_id,),
        ).fetchone()
        if row is None:
            raise ApiError(401, "unauthorized", "Invalid access key.")
        photo_id = row["photo_id"]
        if wallpaper == "photo" and photo_id is None:
            raise ApiError(
                409,
                "no_photo",
                "Upload a family photo before choosing the photo wallpaper.",
            )
        conn.execute(
            "UPDATE families SET wallpaper = ?, version = version + 1 WHERE id = ?",
            (wallpaper, family_id),
        )
    return {"wallpaper": wallpaper, "photo": photo_id}


def set_wallpaper_photo(
    conn: sqlite3.Connection,
    *,
    family_id: str,
    photo_id: str,
    audio_dir: Path,
) -> dict[str, Any]:
    old_photo_id: str | None = None
    with transaction(conn):
        row = conn.execute(
            "SELECT photo_id FROM families WHERE id = ?",
            (family_id,),
        ).fetchone()
        if row is None:
            raise ApiError(401, "unauthorized", "Invalid access key.")
        old_photo_id = row["photo_id"]
        conn.execute(
            """
            UPDATE families
            SET wallpaper = 'photo', photo_id = ?, version = version + 1
            WHERE id = ?
            """,
            (photo_id, family_id),
        )
    if old_photo_id is not None and old_photo_id != photo_id:
        remove_audio_files(audio_dir, [old_photo_id])
    return {"wallpaper": "photo", "photo": photo_id}


def delete_wallpaper_photo(
    conn: sqlite3.Connection,
    *,
    family_id: str,
    audio_dir: Path,
) -> None:
    old_photo_id: str | None = None
    with transaction(conn):
        row = conn.execute(
            "SELECT wallpaper, photo_id FROM families WHERE id = ?",
            (family_id,),
        ).fetchone()
        if row is None:
            raise ApiError(401, "unauthorized", "Invalid access key.")
        old_photo_id = row["photo_id"]
        new_wallpaper = "plain" if row["wallpaper"] == "photo" else row["wallpaper"]
        if old_photo_id is not None or new_wallpaper != row["wallpaper"]:
            conn.execute(
                """
                UPDATE families
                SET wallpaper = ?, photo_id = NULL, version = version + 1
                WHERE id = ?
                """,
                (new_wallpaper, family_id),
            )
    if old_photo_id is not None:
        remove_audio_files(audio_dir, [old_photo_id])


def get_wallpaper_photo_id(
    conn: sqlite3.Connection,
    *,
    family_id: str,
    photo_id: str,
) -> str:
    row = conn.execute(
        "SELECT photo_id FROM families WHERE id = ? AND photo_id = ?",
        (family_id, photo_id),
    ).fetchone()
    if row is None or row["photo_id"] is None:
        raise ApiError(404, "not_found", "Photo not found.")
    return row["photo_id"]

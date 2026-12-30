from __future__ import annotations

from collections.abc import Iterator
from contextlib import contextmanager
from pathlib import Path
import sqlite3

SCHEMA_SQL = """
CREATE TABLE IF NOT EXISTS families (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    radio_key_hash TEXT NOT NULL UNIQUE,
    studio_key_hash TEXT NOT NULL UNIQUE,
    version INTEGER NOT NULL DEFAULT 1,
    demo INTEGER NOT NULL DEFAULT 0 CHECK (demo IN (0, 1)),
    wallpaper TEXT NOT NULL DEFAULT 'plain',
    photo_id TEXT,
    created_at_ms INTEGER NOT NULL,
    expires_at_ms INTEGER
);

CREATE TABLE IF NOT EXISTS stations (
    id TEXT PRIMARY KEY,
    family_id TEXT NOT NULL REFERENCES families(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    relation TEXT NOT NULL DEFAULT '',
    freq_tenths INTEGER NOT NULL CHECK (freq_tenths BETWEEN 880 AND 1080),
    created_at_ms INTEGER NOT NULL,
    UNIQUE (family_id, freq_tenths)
);

CREATE TABLE IF NOT EXISTS messages (
    seq INTEGER PRIMARY KEY AUTOINCREMENT,
    id TEXT NOT NULL UNIQUE,
    family_id TEXT NOT NULL REFERENCES families(id) ON DELETE CASCADE,
    station_id TEXT REFERENCES stations(id) ON DELETE CASCADE,
    duration_ms INTEGER NOT NULL CHECK (duration_ms BETWEEN 500 AND 90000),
    content_type TEXT NOT NULL,
    size_bytes INTEGER NOT NULL CHECK (size_bytes > 0),
    created_at_ms INTEGER NOT NULL,
    reply_to TEXT,  -- station name, empty for everyone, NULL when unknown
    reply_by TEXT,  -- who spoke, when they said so
    reply_about_ms INTEGER  -- when the message being answered was made
);

CREATE TABLE IF NOT EXISTS broadcasts (
    family_id TEXT PRIMARY KEY REFERENCES families(id) ON DELETE CASCADE,
    title TEXT NOT NULL,
    starts_at_ms INTEGER NOT NULL,
    ends_at_ms INTEGER NOT NULL,
    created_at_ms INTEGER NOT NULL,
    from_radio INTEGER NOT NULL DEFAULT 0  -- started with the radio key, which may then stop it
);

CREATE TABLE IF NOT EXISTS broadcast_items (
    family_id TEXT NOT NULL REFERENCES broadcasts(family_id) ON DELETE CASCADE,
    position INTEGER NOT NULL,
    message_id TEXT NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
    station_id TEXT NOT NULL REFERENCES stations(id) ON DELETE CASCADE,
    offset_ms INTEGER NOT NULL,
    duration_ms INTEGER NOT NULL,
    PRIMARY KEY (family_id, position)
);

CREATE INDEX IF NOT EXISTS idx_stations_family_freq
    ON stations(family_id, freq_tenths);
CREATE INDEX IF NOT EXISTS idx_messages_family_station_seq
    ON messages(family_id, station_id, created_at_ms DESC, seq DESC);
CREATE INDEX IF NOT EXISTS idx_messages_family_id
    ON messages(family_id, id);
CREATE INDEX IF NOT EXISTS idx_broadcast_items_message
    ON broadcast_items(family_id, message_id);
CREATE INDEX IF NOT EXISTS idx_broadcast_items_station
    ON broadcast_items(family_id, station_id);
CREATE INDEX IF NOT EXISTS idx_families_demo_expires
    ON families(demo, expires_at_ms);
"""


def init_db(db_path: Path, audio_dir: Path) -> None:
    db_path.parent.mkdir(parents=True, exist_ok=True)
    audio_dir.mkdir(parents=True, exist_ok=True)
    conn = sqlite3.connect(db_path, timeout=5.0, isolation_level=None)
    try:
        # WAL needs shared memory, which network drives such as Azure's /home do not provide.
        conn.execute("PRAGMA journal_mode = DELETE")
        conn.execute("PRAGMA foreign_keys = ON")
        conn.execute("PRAGMA busy_timeout = 5000")
        conn.executescript(SCHEMA_SQL)
        columns = {
            row[1] for row in conn.execute("PRAGMA table_info(families)").fetchall()
        }
        if "wallpaper" not in columns:
            conn.execute(
                "ALTER TABLE families ADD COLUMN wallpaper TEXT NOT NULL DEFAULT 'plain'"
            )
        if "photo_id" not in columns:
            conn.execute("ALTER TABLE families ADD COLUMN photo_id TEXT")
        columns = {
            row[1] for row in conn.execute("PRAGMA table_info(messages)").fetchall()
        }
        if "reply_to" not in columns:
            conn.execute("ALTER TABLE messages ADD COLUMN reply_to TEXT")
        if "reply_by" not in columns:
            conn.execute("ALTER TABLE messages ADD COLUMN reply_by TEXT")
        if "reply_about_ms" not in columns:
            conn.execute("ALTER TABLE messages ADD COLUMN reply_about_ms INTEGER")
        columns = {
            row[1] for row in conn.execute("PRAGMA table_info(broadcasts)").fetchall()
        }
        if "from_radio" not in columns:
            conn.execute(
                "ALTER TABLE broadcasts ADD COLUMN from_radio INTEGER NOT NULL DEFAULT 0"
            )
    finally:
        conn.close()


def open_connection(db_path: Path) -> sqlite3.Connection:
    conn = sqlite3.connect(
        db_path,
        timeout=5.0,
        isolation_level=None,
        check_same_thread=False,
    )
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA foreign_keys = ON")
    conn.execute("PRAGMA busy_timeout = 5000")
    return conn


@contextmanager
def transaction(conn: sqlite3.Connection) -> Iterator[sqlite3.Connection]:
    conn.execute("BEGIN IMMEDIATE")
    try:
        yield conn
    except BaseException:
        if conn.in_transaction:
            conn.execute("ROLLBACK")
        raise
    else:
        conn.execute("COMMIT")

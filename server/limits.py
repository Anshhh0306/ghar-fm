from __future__ import annotations

from collections import deque
from collections.abc import Callable
import math
import os
import re
import threading
import time
import unicodedata

from fastapi import Request

from server.errors import ApiError

CREATE_FAMILY_LIMIT = 40
CREATE_FAMILY_WINDOW_S = 3600.0
UPLOAD_LIMIT = 20
UPLOAD_WINDOW_S = 60.0

MIN_DURATION_MS = 500
MAX_DURATION_MS = 90_000

MAX_NAME_LEN = 40
MAX_RELATION_LEN = 60
MAX_TITLE_LEN = 60

MAX_STATIONS_PER_FAMILY = 12
MAX_MESSAGES_PER_FAMILY = 200

WALLPAPERS = frozenset({"plain", "marigold", "cracker", "wood", "photo"})


class RateLimiter:
    def __init__(self, clock_s: Callable[[], float] | None = None) -> None:
        self._clock_s = clock_s or time.monotonic
        self._buckets: dict[tuple[str, str], deque[float]] = {}
        self._lock = threading.Lock()

    def check(self, bucket: str, ip: str, limit: int, window_s: float) -> None:
        now = self._clock_s()
        cutoff = now - window_s
        key = (bucket, ip)
        with self._lock:
            if len(self._buckets) > 1024:
                self._prune(now)
            entries = self._buckets.get(key)
            if entries is None:
                entries = deque()
                self._buckets[key] = entries
            while entries and entries[0] <= cutoff:
                entries.popleft()
            if len(entries) >= limit:
                retry_after = max(1, math.ceil(entries[0] + window_s - now))
                raise ApiError(
                    429,
                    "rate_limited",
                    "Too many requests. Please try again later.",
                    headers={"Retry-After": str(retry_after)},
                )
            entries.append(now)

    def _prune(self, now: float) -> None:
        max_window = max(CREATE_FAMILY_WINDOW_S, UPLOAD_WINDOW_S)
        cutoff = now - max_window
        stale = [k for k, dq in self._buckets.items() if not dq or dq[-1] <= cutoff]
        for k in stale:
            del self._buckets[k]


def client_ip(request: Request) -> str:
    if os.environ.get("GHAR_TRUST_PROXY") == "1":
        forwarded = request.headers.get("x-forwarded-for")
        if forwarded:
            # The host's proxy appends the real address last; earlier entries can be forged.
            last = forwarded.rsplit(",", 1)[-1].strip()
            if last.count(":") == 1:
                last = last.split(":", 1)[0]
            if last:
                return last
    if request.client and request.client.host:
        return request.client.host
    return "unknown"


def _has_control_chars(value: str) -> bool:
    # Check Cc only so Devanagari ZWJ/ZWNJ (category Cf) remain valid.
    return any(unicodedata.category(ch) == "Cc" for ch in value)


def validate_text(
    value: object,
    *,
    field: str,
    min_len: int,
    max_len: int,
) -> str:
    if not isinstance(value, str):
        raise ApiError(400, "invalid_input", f"{field} must be a string.")
    if _has_control_chars(value):
        raise ApiError(
            400,
            "invalid_input",
            f"{field} must not contain control characters.",
        )
    trimmed = value.strip()
    if len(trimmed) < min_len or len(trimmed) > max_len:
        raise ApiError(
            400,
            "invalid_input",
            f"{field} must be between {min_len} and {max_len} characters.",
        )
    return trimmed


def validate_name(value: object, field: str = "name") -> str:
    return validate_text(value, field=field, min_len=1, max_len=MAX_NAME_LEN)


def validate_key(value: object) -> str:
    # The same shape as secrets.token_urlsafe(24): 192 random bits.
    if not isinstance(value, str) or not re.fullmatch(r"[A-Za-z0-9_-]{32}", value):
        raise ApiError(400, "bad_request", "key must be 32 URL-safe characters.")
    return value


def validate_relation(value: object) -> str:
    return validate_text(
        value,
        field="relation",
        min_len=0,
        max_len=MAX_RELATION_LEN,
    )


def validate_title(value: object) -> str:
    return validate_text(value, field="title", min_len=1, max_len=MAX_TITLE_LEN)


def validate_duration_ms(raw: object) -> int:
    if isinstance(raw, bool) or raw is None:
        raise ApiError(400, "invalid_duration", "duration_ms must be an integer.")
    if isinstance(raw, int):
        val = raw
    elif isinstance(raw, str):
        try:
            val = int(raw.strip())
        except ValueError as exc:
            raise ApiError(
                400,
                "invalid_duration",
                "duration_ms must be an integer.",
            ) from exc
    else:
        raise ApiError(400, "invalid_duration", "duration_ms must be an integer.")
    if val < MIN_DURATION_MS or val > MAX_DURATION_MS:
        raise ApiError(
            400,
            "invalid_duration",
            f"Audio duration must be between {MIN_DURATION_MS} ms and {MAX_DURATION_MS} ms.",
        )
    return val


def validate_starts_at_ms(raw: object) -> int:
    if isinstance(raw, bool) or not isinstance(raw, int):
        raise ApiError(400, "invalid_input", "starts_at_ms must be an integer.")
    if raw < 0:
        raise ApiError(400, "invalid_input", "starts_at_ms must not be negative.")
    return raw


def validate_wallpaper(value: object) -> str:
    if not isinstance(value, str) or value not in WALLPAPERS:
        raise ApiError(400, "invalid_wallpaper", "Unknown wallpaper.")
    return value

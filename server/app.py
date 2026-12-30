from __future__ import annotations

from collections.abc import Callable, Iterator
from contextlib import asynccontextmanager
import json
import mimetypes
import os
from pathlib import Path
import sqlite3
import threading
import time
from typing import Any, Literal
from urllib.parse import unquote

from fastapi import Depends, FastAPI, Header, Query, Request, Response
from fastapi.exceptions import RequestValidationError
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles
from starlette.datastructures import MutableHeaders
from starlette.exceptions import HTTPException as StarletteHTTPException
from starlette.types import ASGIApp, Message, Receive, Scope, Send

from server import families
from server.audio import save_audio_stream, save_photo_stream
from server.db import init_db, open_connection
from server.errors import ApiError
from server.limits import (
    CREATE_FAMILY_LIMIT,
    CREATE_FAMILY_WINDOW_S,
    UPLOAD_LIMIT,
    UPLOAD_WINDOW_S,
    RateLimiter,
    client_ip,
    validate_duration_ms,
    validate_key,
    validate_name,
    validate_relation,
    validate_starts_at_ms,
    validate_title,
    validate_wallpaper,
)

mimetypes.add_type("text/javascript", ".js")
mimetypes.add_type("text/javascript", ".mjs")
mimetypes.add_type("text/css", ".css")
mimetypes.add_type("font/woff2", ".woff2")
mimetypes.add_type("image/svg+xml", ".svg")

CSP_VALUE = (
    "default-src 'self'; "
    "media-src 'self' blob:; "
    "img-src 'self' blob:; "
    "base-uri 'self'; "
    "object-src 'none'; "
    "frame-ancestors 'none'"
)
MAX_JSON_BYTES = 8 * 1024
_NOINDEX_PATHS = frozenset({"/radio", "/radio/", "/studio", "/studio/"})


def _security_headers_for_path(path: str) -> dict[str, str]:
    headers = {
        "Content-Security-Policy": CSP_VALUE,
        "Referrer-Policy": "no-referrer",
        "X-Content-Type-Options": "nosniff",
        "Permissions-Policy": "microphone=(self)",
    }
    if path in _NOINDEX_PATHS:
        headers["X-Robots-Tag"] = "noindex"
    return headers


class SecurityHeadersMiddleware:
    def __init__(self, app: ASGIApp) -> None:
        self.app = app

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return
        extra = _security_headers_for_path(scope.get("path", ""))

        async def send_with_headers(message: Message) -> None:
            if message["type"] == "http.response.start":
                headers = MutableHeaders(scope=message)
                for key, value in extra.items():
                    headers[key] = value
                # Browsers must check for updates, or an old script can meet a new one.
                headers.setdefault("Cache-Control", "no-cache")
            await send(message)

        await self.app(scope, receive, send_with_headers)


def _etag_matches(if_none_match: str | None, etag: str) -> bool:
    if not if_none_match:
        return False
    for raw_tag in if_none_match.split(","):
        tag = raw_tag.strip()
        if tag == "*":
            return True
        if tag.startswith("W/"):
            tag = tag[2:].strip()
        if tag == etag:
            return True
    return False


async def _read_json_object(request: Request) -> dict[str, Any]:
    raw = bytearray()
    async for chunk in request.stream():
        raw.extend(chunk)
        if len(raw) > MAX_JSON_BYTES:
            raise ApiError(413, "too_large", "Request body is too large.")
    try:
        body = json.loads(raw)
    except ValueError as exc:
        raise ApiError(
            400,
            "invalid_json",
            "Request body must be valid JSON.",
        ) from exc
    if not isinstance(body, dict):
        raise ApiError(
            400,
            "invalid_json",
            "Request body must be a JSON object.",
        )
    return body


def _ensure_db_initialized(app: FastAPI) -> None:
    if app.state.db_initialized:
        return
    with app.state.db_init_lock:
        if not app.state.db_initialized:
            init_db(app.state.db_path, app.state.audio_dir)
            app.state.db_initialized = True


def _get_db(request: Request) -> Iterator[sqlite3.Connection]:
    _ensure_db_initialized(request.app)
    conn = open_connection(request.app.state.db_path)
    try:
        yield conn
    finally:
        conn.close()


def _serve_page(
    web_dir: Path, filename: str, media_type: str = "text/html; charset=utf-8"
) -> Response:
    page_path = web_dir / filename
    if not page_path.is_file():
        raise ApiError(404, "not_found", "Page not found.")
    return FileResponse(page_path, media_type=media_type)


def create_app(
    *,
    data_dir: Path | None = None,
    seed_dir: Path | None = None,
    web_dir: Path | None = None,
    clock_ms: Callable[[], int] | None = None,
) -> FastAPI:
    resolved_data = (
        Path(data_dir)
        if data_dir is not None
        else Path(os.environ.get("GHAR_DATA_DIR", "./data"))
    )
    resolved_seed = (
        Path(seed_dir)
        if seed_dir is not None
        else Path(
            os.environ.get(
                "GHAR_SEED_DIR",
                str(Path(__file__).resolve().parent / "seed"),
            )
        )
    )
    resolved_web = (
        Path(web_dir)
        if web_dir is not None
        else Path(
            os.environ.get(
                "GHAR_WEB_DIR",
                str(Path(__file__).resolve().parent.parent / "web"),
            )
        )
    )
    now_ms_fn = clock_ms or (lambda: int(time.time() * 1000))

    @asynccontextmanager
    async def lifespan(application: FastAPI):
        _ensure_db_initialized(application)
        yield

    application = FastAPI(
        title="Ghar FM",
        docs_url=None,
        redoc_url=None,
        openapi_url=None,
        lifespan=lifespan,
    )
    application.state.data_dir = resolved_data
    application.state.db_path = resolved_data / "ghar.db"
    application.state.audio_dir = resolved_data / "audio"
    application.state.seed_dir = resolved_seed
    application.state.web_dir = resolved_web
    application.state.now_ms = now_ms_fn
    application.state.limiter = RateLimiter(clock_s=lambda: now_ms_fn() / 1000.0)
    application.state.db_initialized = False
    application.state.db_init_lock = threading.Lock()

    application.add_middleware(SecurityHeadersMiddleware)

    @application.exception_handler(ApiError)
    async def handle_api_error(_request: Request, exc: ApiError) -> JSONResponse:
        return JSONResponse(
            status_code=exc.status_code,
            content={"error": exc.code, "message": exc.message},
            headers=exc.headers,
        )

    @application.exception_handler(RequestValidationError)
    async def handle_validation_error(
        _request: Request,
        _exc: RequestValidationError,
    ) -> JSONResponse:
        return JSONResponse(
            status_code=400,
            content={
                "error": "invalid_request",
                "message": "Invalid request parameters.",
            },
        )

    @application.exception_handler(StarletteHTTPException)
    async def handle_http_exception(
        _request: Request,
        exc: StarletteHTTPException,
    ) -> JSONResponse:
        code_map = {
            404: "not_found",
            405: "method_not_allowed",
        }
        code = code_map.get(exc.status_code, "http_error")
        detail = exc.detail if isinstance(exc.detail, str) else "Request failed."
        return JSONResponse(
            status_code=exc.status_code,
            content={"error": code, "message": detail},
        )

    @application.exception_handler(Exception)
    async def handle_unexpected_error(
        request: Request,
        _exc: Exception,
    ) -> JSONResponse:
        return JSONResponse(
            status_code=500,
            content={
                "error": "internal_error",
                "message": "An unexpected error occurred.",
            },
            headers=_security_headers_for_path(request.url.path),
        )

    @application.get("/healthz")
    def healthz() -> dict[str, bool]:
        return {"ok": True}

    @application.get("/api/time")
    def api_time(request: Request) -> JSONResponse:
        return JSONResponse(
            content={"now_ms": request.app.state.now_ms()},
            headers={"Cache-Control": "no-store"},
        )

    @application.post("/api/families", status_code=201)
    async def api_create_family(
        request: Request,
        conn: sqlite3.Connection = Depends(_get_db),
    ) -> JSONResponse:
        request.app.state.limiter.check(
            "create_family",
            client_ip(request),
            CREATE_FAMILY_LIMIT,
            CREATE_FAMILY_WINDOW_S,
        )
        body = await _read_json_object(request)
        name = validate_name(body.get("name"))
        keys = families.create_family(
            conn,
            name=name,
            now_ms=request.app.state.now_ms(),
        )
        return JSONResponse(status_code=201, content=keys)

    @application.post("/api/demo", status_code=201)
    def api_create_demo(
        request: Request,
        conn: sqlite3.Connection = Depends(_get_db),
    ) -> JSONResponse:
        request.app.state.limiter.check(
            "create_family",
            client_ip(request),
            CREATE_FAMILY_LIMIT,
            CREATE_FAMILY_WINDOW_S,
        )
        keys = families.create_demo_family(
            conn,
            seed_dir=request.app.state.seed_dir,
            audio_dir=request.app.state.audio_dir,
            now_ms=request.app.state.now_ms(),
        )
        return JSONResponse(status_code=201, content=keys)

    @application.get("/api/family")
    def api_get_family(
        request: Request,
        x_ghar_key: str | None = Header(default=None),
        if_none_match: str | None = Header(default=None),
        conn: sqlite3.Connection = Depends(_get_db),
    ) -> Response:
        auth = families.authenticate(conn, x_ghar_key, request.app.state.now_ms())
        etag = f'"{auth.version}"'
        headers = {
            "ETag": etag,
            "Cache-Control": "private, no-cache",
            "Vary": "X-Ghar-Key",
        }
        if _etag_matches(if_none_match, etag):
            return Response(status_code=304, headers=headers)
        payload = families.get_family(conn, auth)
        return JSONResponse(content=payload, headers=headers)

    @application.put("/api/links/{role}", status_code=204)
    async def api_replace_link(
        role: Literal["radio", "studio"],
        request: Request,
        x_ghar_key: str | None = Header(default=None),
        conn: sqlite3.Connection = Depends(_get_db),
    ) -> Response:
        auth = families.authenticate(conn, x_ghar_key, request.app.state.now_ms())
        families.require_role(auth, "studio")
        body = await _read_json_object(request)
        # The browser picks the key, so a lost answer never locks a family out.
        families.replace_key(
            conn, family_id=auth.family_id, role=role, key=validate_key(body.get("key"))
        )
        return Response(status_code=204)

    @application.post("/api/stations", status_code=201)
    async def api_create_station(
        request: Request,
        x_ghar_key: str | None = Header(default=None),
        conn: sqlite3.Connection = Depends(_get_db),
    ) -> JSONResponse:
        now_ms = request.app.state.now_ms()
        auth = families.authenticate(conn, x_ghar_key, now_ms)
        body = await _read_json_object(request)
        name = validate_name(body.get("name"))
        relation = validate_relation(body.get("relation", ""))
        station = families.create_station(
            conn,
            family_id=auth.family_id,
            name=name,
            relation=relation,
            now_ms=now_ms,
        )
        return JSONResponse(status_code=201, content=station)

    @application.delete("/api/stations/{station_id}", status_code=204)
    def api_delete_station(
        station_id: str,
        request: Request,
        x_ghar_key: str | None = Header(default=None),
        conn: sqlite3.Connection = Depends(_get_db),
    ) -> Response:
        auth = families.authenticate(conn, x_ghar_key, request.app.state.now_ms())
        families.delete_station(
            conn,
            family_id=auth.family_id,
            station_id=station_id,
            audio_dir=request.app.state.audio_dir,
            only_empty=auth.role == "radio",
        )
        return Response(status_code=204)

    @application.post("/api/stations/{station_id}/messages", status_code=201)
    async def api_upload_station_message(
        station_id: str,
        request: Request,
        duration_ms: str | None = Query(default=None),
        x_ghar_key: str | None = Header(default=None),
        conn: sqlite3.Connection = Depends(_get_db),
    ) -> JSONResponse:
        now_ms = request.app.state.now_ms()
        auth = families.authenticate(conn, x_ghar_key, now_ms)
        request.app.state.limiter.check(
            "upload",
            client_ip(request),
            UPLOAD_LIMIT,
            UPLOAD_WINDOW_S,
        )
        duration = validate_duration_ms(duration_ms)
        families.ensure_station_exists(
            conn,
            family_id=auth.family_id,
            station_id=station_id,
        )
        if auth.role == "radio":
            families.ensure_station_empty(conn, station_id=station_id)
        families.ensure_message_capacity(conn, family_id=auth.family_id)

        message_id = families.generate_id()
        audio_path = request.app.state.audio_dir / message_id
        content_type, size_bytes = await save_audio_stream(
            request.stream(),
            audio_path,
        )
        try:
            message = families.insert_message(
                conn,
                message_id=message_id,
                family_id=auth.family_id,
                station_id=station_id,
                duration_ms=duration,
                content_type=content_type,
                size_bytes=size_bytes,
                now_ms=now_ms,
                only_empty=auth.role == "radio",
            )
        except BaseException:
            audio_path.unlink(missing_ok=True)
            raise
        return JSONResponse(status_code=201, content=message)

    @application.post("/api/replies", status_code=201)
    async def api_upload_reply(
        request: Request,
        duration_ms: str | None = Query(default=None),
        to: str | None = Query(default=None),
        about: str | None = Query(default=None),
        x_ghar_by: str | None = Header(default=None),
        x_ghar_key: str | None = Header(default=None),
        conn: sqlite3.Connection = Depends(_get_db),
    ) -> JSONResponse:
        now_ms = request.app.state.now_ms()
        auth = families.authenticate(conn, x_ghar_key, now_ms)
        families.require_role(auth, "radio")
        request.app.state.limiter.check(
            "upload",
            client_ip(request),
            UPLOAD_LIMIT,
            UPLOAD_WINDOW_S,
        )
        duration = validate_duration_ms(duration_ms)
        # Percent-encoded in a header, so Hindi names fit and no name lands in a server log.
        by = validate_name(unquote(x_ghar_by), "by") if x_ghar_by else None
        families.ensure_message_capacity(conn, family_id=auth.family_id)

        message_id = families.generate_id()
        audio_path = request.app.state.audio_dir / message_id
        content_type, size_bytes = await save_audio_stream(
            request.stream(),
            audio_path,
        )
        try:
            message = families.insert_message(
                conn,
                message_id=message_id,
                family_id=auth.family_id,
                station_id=None,
                duration_ms=duration,
                content_type=content_type,
                size_bytes=size_bytes,
                now_ms=now_ms,
                reply_to=to,
                reply_by=by,
                reply_about=about,
            )
        except BaseException:
            audio_path.unlink(missing_ok=True)
            raise
        return JSONResponse(status_code=201, content=message)

    @application.delete("/api/messages/{message_id}", status_code=204)
    def api_delete_message(
        message_id: str,
        request: Request,
        x_ghar_key: str | None = Header(default=None),
        conn: sqlite3.Connection = Depends(_get_db),
    ) -> Response:
        auth = families.authenticate(conn, x_ghar_key, request.app.state.now_ms())
        families.require_role(auth, "studio")
        families.delete_message(
            conn,
            family_id=auth.family_id,
            message_id=message_id,
            audio_dir=request.app.state.audio_dir,
        )
        return Response(status_code=204)

    @application.get("/api/audio/{message_id}")
    def api_get_audio(
        message_id: str,
        request: Request,
        x_ghar_key: str | None = Header(default=None),
        conn: sqlite3.Connection = Depends(_get_db),
    ) -> FileResponse:
        auth = families.authenticate(conn, x_ghar_key, request.app.state.now_ms())
        stored_id, content_type = families.get_audio_meta(
            conn,
            auth=auth,
            message_id=message_id,
        )
        audio_path = request.app.state.audio_dir / stored_id
        if not audio_path.is_file():
            raise ApiError(404, "not_found", "Audio file not found.")
        return FileResponse(
            path=audio_path,
            media_type=content_type,
            headers={"Cache-Control": "private"},
        )

    @application.put("/api/broadcast")
    async def api_put_broadcast(
        request: Request,
        x_ghar_key: str | None = Header(default=None),
        conn: sqlite3.Connection = Depends(_get_db),
    ) -> JSONResponse:
        now_ms = request.app.state.now_ms()
        auth = families.authenticate(conn, x_ghar_key, now_ms)
        body = await _read_json_object(request)
        starts_at_ms = validate_starts_at_ms(body.get("starts_at_ms"))
        title = validate_title(body.get("title"))
        broadcast = families.put_broadcast(
            conn,
            family_id=auth.family_id,
            title=title,
            starts_at_ms=starts_at_ms,
            now_ms=now_ms,
            from_radio=auth.role == "radio",
        )
        return JSONResponse(status_code=200, content=broadcast)

    @application.delete("/api/broadcast", status_code=204)
    def api_delete_broadcast(
        request: Request,
        x_ghar_key: str | None = Header(default=None),
        conn: sqlite3.Connection = Depends(_get_db),
    ) -> Response:
        auth = families.authenticate(conn, x_ghar_key, request.app.state.now_ms())
        families.delete_broadcast(
            conn, family_id=auth.family_id, from_radio=auth.role == "radio"
        )
        return Response(status_code=204)

    @application.put("/api/wallpaper")
    async def api_put_wallpaper(
        request: Request,
        x_ghar_key: str | None = Header(default=None),
        conn: sqlite3.Connection = Depends(_get_db),
    ) -> JSONResponse:
        auth = families.authenticate(conn, x_ghar_key, request.app.state.now_ms())
        families.require_role(auth, "studio")
        body = await _read_json_object(request)
        wallpaper = validate_wallpaper(body.get("wallpaper"))
        result = families.set_wallpaper(
            conn,
            family_id=auth.family_id,
            wallpaper=wallpaper,
        )
        return JSONResponse(status_code=200, content=result)

    @application.post("/api/wallpaper/photo", status_code=201)
    async def api_upload_wallpaper_photo(
        request: Request,
        x_ghar_key: str | None = Header(default=None),
        conn: sqlite3.Connection = Depends(_get_db),
    ) -> JSONResponse:
        auth = families.authenticate(conn, x_ghar_key, request.app.state.now_ms())
        families.require_role(auth, "studio")
        request.app.state.limiter.check(
            "upload",
            client_ip(request),
            UPLOAD_LIMIT,
            UPLOAD_WINDOW_S,
        )
        photo_id = families.generate_id()
        photo_path = request.app.state.audio_dir / photo_id
        await save_photo_stream(request.stream(), photo_path)
        try:
            result = families.set_wallpaper_photo(
                conn,
                family_id=auth.family_id,
                photo_id=photo_id,
                audio_dir=request.app.state.audio_dir,
            )
        except BaseException:
            photo_path.unlink(missing_ok=True)
            raise
        return JSONResponse(status_code=201, content=result)

    @application.delete("/api/wallpaper/photo", status_code=204)
    def api_delete_wallpaper_photo(
        request: Request,
        x_ghar_key: str | None = Header(default=None),
        conn: sqlite3.Connection = Depends(_get_db),
    ) -> Response:
        auth = families.authenticate(conn, x_ghar_key, request.app.state.now_ms())
        families.require_role(auth, "studio")
        families.delete_wallpaper_photo(
            conn,
            family_id=auth.family_id,
            audio_dir=request.app.state.audio_dir,
        )
        return Response(status_code=204)

    @application.get("/api/wallpaper/photo/{photo_id}")
    def api_get_wallpaper_photo(
        photo_id: str,
        request: Request,
        x_ghar_key: str | None = Header(default=None),
        conn: sqlite3.Connection = Depends(_get_db),
    ) -> FileResponse:
        auth = families.authenticate(conn, x_ghar_key, request.app.state.now_ms())
        stored_id = families.get_wallpaper_photo_id(
            conn,
            family_id=auth.family_id,
            photo_id=photo_id,
        )
        photo_path = request.app.state.audio_dir / stored_id
        if not photo_path.is_file():
            raise ApiError(404, "not_found", "Photo file not found.")
        return FileResponse(
            path=photo_path,
            media_type="image/jpeg",
            headers={"Cache-Control": "private"},
        )

    @application.get("/")
    def page_index(request: Request) -> Response:
        return _serve_page(request.app.state.web_dir, "index.html")

    # Sites that list the link look here for its icon, without reading the page.
    @application.get("/favicon.ico")
    def favicon(request: Request) -> Response:
        return _serve_page(request.app.state.web_dir, "static/favicon.ico", "image/x-icon")

    @application.get("/radio")
    def page_radio(request: Request) -> Response:
        return _serve_page(request.app.state.web_dir, "radio.html")

    @application.get("/studio")
    def page_studio(request: Request) -> Response:
        return _serve_page(request.app.state.web_dir, "studio.html")

    static_dir = resolved_web / "static"
    if static_dir.is_dir():
        application.mount("/static", StaticFiles(directory=static_dir), name="static")

    return application


app = create_app()

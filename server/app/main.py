"""The Hisaab API: python -m uvicorn app.main:app (from server/)."""
from __future__ import annotations

import logging
import secrets
from contextlib import asynccontextmanager
from logging.handlers import RotatingFileHandler
from pathlib import Path

import psycopg
import redis
from fastapi import FastAPI, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import FileResponse, JSONResponse

from .api import router
from .auth import AuthService, ConsoleSms, RateLimiter, SmsSender, TestSms
from .backup import BackupScheduler
from .clock import HybridClock
from .config import Settings
from .core import Core
from .db import Database
from .errors import AppError, NotFound
from .invites import Invites
from .mail import Mailer, SmtpMailer
from .passkeys import PasskeyService
from .reminders import PushSender, Scheduler, WebPush

MAX_BODY = 2 * 1024 * 1024
log = logging.getLogger("hisaab")


def log_to(folder: Path) -> None:
    """hisaab.log in folder: 1 MB a file, 5 old files kept. Errors carry the reference the app showed."""
    folder.mkdir(parents=True, exist_ok=True)
    path = str((folder / "hisaab.log").resolve())
    if any(getattr(h, "baseFilename", None) == path for h in log.handlers):
        return
    handler = RotatingFileHandler(path, maxBytes=1_000_000, backupCount=5, encoding="utf-8")
    handler.setFormatter(logging.Formatter("%(asctime)s %(levelname)s %(name)s: %(message)s"))
    log.addHandler(handler)
    log.setLevel(logging.INFO)


def create_app(settings: Settings | None = None, sms: SmsSender | None = None, push: PushSender | None = None,
               mailer: Mailer | None = None) -> FastAPI:
    settings = settings or Settings.from_env()

    @asynccontextmanager
    async def lifespan(app: FastAPI):
        app.state.settings = settings
        app.state.core = Core(settings.core_lib)
        app.state.clock = HybridClock("server")
        app.state.db = Database(settings.database_url)
        app.state.db.open()
        app.state.redis = redis.Redis.from_url(settings.redis_url, socket_timeout=2)
        app.state.sms = sms or (TestSms() if settings.sms == "test" else ConsoleSms())
        app.state.auth = AuthService(app.state.db, RateLimiter(app.state.redis), app.state.sms, settings.secret,
                                     settings.session_days, allow_new=not settings.invite_only)
        app.state.mailer = mailer or (SmtpMailer(settings.smtp_host, settings.smtp_port, settings.smtp_user,
                                                 settings.smtp_password, settings.mail_from)
                                      if settings.mail == "smtp" else None)
        app.state.invites = (Invites(app.state.redis, app.state.auth.limiter, app.state.mailer, settings.owner_email,
                                     settings.site) if settings.invite_only else None)
        app.state.passkeys = PasskeyService(app.state.db, app.state.redis, app.state.auth.limiter, settings.rp_id,
                                            settings.origins, settings.session_days, app.state.invites)
        app.state.push = push or (WebPush(app.state.db) if settings.push == "web" else None)
        scheduler = None
        if app.state.push and settings.reminders:
            scheduler = Scheduler(app.state.db, app.state.push, app.state.redis)
            scheduler.start()
        backups = None
        if settings.backup_dir:
            backups = BackupScheduler(settings.database_url, settings.backup_dir, app.state.redis,
                                      upload_url=settings.backup_upload_url)
            backups.start()
        try:
            yield
        finally:
            if scheduler:
                scheduler.stop()
            if backups:
                backups.stop()
            app.state.db.close()
            app.state.redis.close()

    if settings.log_dir:
        log_to(settings.log_dir)
    app = FastAPI(title="Fold", lifespan=lifespan, docs_url="/api/docs", openapi_url="/api/openapi.json")
    app.include_router(router)

    @app.exception_handler(AppError)
    async def app_error(_: Request, e: AppError) -> JSONResponse:
        headers = {"Retry-After": str(e.retry_after)} if e.retry_after else None
        return JSONResponse({"error": e.code, "message": e.message}, status_code=e.status, headers=headers)

    @app.exception_handler(RequestValidationError)
    async def invalid(_: Request, e: RequestValidationError) -> JSONResponse:
        first = e.errors()[0] if e.errors() else {}
        where = ".".join(str(p) for p in first.get("loc", ())[1:])
        return JSONResponse({"error": "invalid", "message": f"{where}: {first.get('msg', 'invalid')}"}, status_code=422)

    @app.exception_handler(psycopg.errors.CheckViolation)
    async def check_violation(_: Request, e: psycopg.errors.CheckViolation) -> JSONResponse:
        return JSONResponse({"error": "invalid", "message": "That breaks a rule of the books"}, status_code=422)

    @app.exception_handler(Exception)
    async def crashed(request: Request, e: Exception) -> JSONResponse:
        """A bug, not the user's fault: a short reference on screen, the details (never the body) in the log."""
        ref = secrets.token_hex(3)
        log.error("server error %s on %s %s", ref, request.method, request.url.path, exc_info=e)
        return JSONResponse({"error": "server_error", "message": f"Something went wrong on the server (ref {ref})"},
                            status_code=500)

    @app.get("/health")
    def health() -> dict:
        return {"ok": True, "core": app.state.core.version}

    @app.middleware("http")
    async def security_headers(request: Request, call_next):
        size = request.headers.get("content-length")
        if size and (not size.isdigit() or int(size) > MAX_BODY):
            return JSONResponse({"error": "too_large", "message": "Request too large"}, status_code=413)
        response = await call_next(request)
        response.headers.setdefault("X-Content-Type-Options", "nosniff")
        response.headers.setdefault("Referrer-Policy", "same-origin")
        if request.url.path.startswith("/api/"):
            response.headers.setdefault("Cache-Control", "no-store")
        return response

    mount_web_app(app, settings)
    return app


def mount_web_app(app: FastAPI, settings: Settings) -> None:
    """Serves the built app (app/dist) on the same origin as the API, so the session cookie is first-party.
    Hashed assets are cached for a year; index.html and sw.js are always revalidated so updates arrive."""
    root = settings.web_dist.resolve()
    if not (root / "index.html").exists():
        return

    @app.get("/{path:path}", include_in_schema=False)
    def web(path: str) -> FileResponse:
        if path.startswith("api/"):
            raise NotFound("No such endpoint")
        file = (root / path).resolve()  # looked up per request, so a rebuilt app is served without a restart
        if not file.is_relative_to(root) or not file.is_file():
            if path.startswith("assets/") or "." in path.rsplit("/", 1)[-1]:
                raise NotFound("No such file")  # never index.html for a missing script: it would be cached for a year
            file = root / "index.html"  # every other path is the one-page app
        immutable = path.startswith("assets/")
        headers = {"Cache-Control": "public, max-age=31536000, immutable" if immutable else "no-cache"}
        if path == "sw.js":
            headers["Service-Worker-Allowed"] = "/"
        media = "application/manifest+json" if file.suffix == ".webmanifest" else None
        return FileResponse(file, headers=headers, media_type=media)


app = create_app()

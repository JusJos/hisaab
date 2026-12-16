"""Settings from environment variables, with defaults for this machine's development setup."""
from __future__ import annotations

import os
import secrets
import sys
from dataclasses import dataclass, field
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]  # the hisaab folder
_LIB = "hisaab.dll" if sys.platform == "win32" else "libhisaab.so"


@dataclass(frozen=True)
class Settings:
    database_url: str = "postgresql://postgres:dopp_dev@localhost:5432/hisaab"
    redis_url: str = "redis://127.0.0.1:6379/0"
    # Keys the OTP hashes. Without HISAAB_SECRET a random one is made per start: pending codes then die with a
    # restart, which is harmless (ask for a new code); sessions live in the database and survive.
    secret: bytes = field(default_factory=lambda: secrets.token_bytes(32))
    # Phone sign-in needs an SMS provider, which costs money per code, so it's off unless asked for. test: the code
    # is shown in the app (development and tests only, never on a real server); console: printed in the server log.
    sms: str = "off"
    # Passkeys: the site's domain (its "relying party id") and the exact origins pages may sign in from. A passkey
    # made for one domain can't be used on any other, which is what makes it phishing-proof. Browsers allow passkeys
    # on https:// and on http://localhost only.
    rp_id: str = "localhost"
    origins: tuple[str, ...] = ("http://localhost:8000", "http://localhost:5173")
    secure_cookies: bool = False  # True behind HTTPS
    core_lib: Path = ROOT / "core" / "build" / _LIB
    web_dist: Path = ROOT / "app" / "dist"
    session_days: int = 180
    push: str = "web"  # web: real web push (VAPID); off: no reminders
    reminders: bool = True  # run the reminder scheduler in this process
    backup_dir: Path | None = None  # daily pg_dump backups go here (see backup.py); None: no backups
    log_dir: Path | None = None  # hisaab.log (errors with their reference, backups) goes here; None: stderr only
    # Each backup is also uploaded with a PUT to this URL + its file name (an Oracle Object Storage pre-authenticated
    # write-only link, or any server that takes PUT), so the books survive losing the server. None: kept locally only.
    backup_upload_url: str | None = None
    # Sign-up by invite only (invites.py): a code is emailed to owner_email, and nowhere else, when someone asks.
    invite_only: bool = False
    owner_email: str | None = None
    site: str = "http://localhost:8000"  # named in the invite email
    mail: str = "off"  # smtp: send with the smtp_* settings below; off: no email (then no invites can be sent)
    smtp_host: str = ""
    smtp_port: int = 587
    smtp_user: str = ""
    smtp_password: str = ""
    mail_from: str = ""  # an approved sender, e.g. invite@fold.jusjos.com

    @classmethod
    def from_env(cls) -> "Settings":
        env = os.environ.get
        secret = env("HISAAB_SECRET")
        return cls(
            database_url=env("HISAAB_DATABASE_URL", cls.database_url),
            redis_url=env("HISAAB_REDIS_URL", cls.redis_url),
            secret=secret.encode() if secret else secrets.token_bytes(32),
            sms=env("HISAAB_SMS", cls.sms),
            rp_id=env("HISAAB_RP_ID", cls.rp_id),
            origins=tuple(o.strip() for o in env("HISAAB_ORIGINS", ",".join(cls.origins)).split(",") if o.strip()),
            secure_cookies=env("HISAAB_SECURE_COOKIES", "0") == "1",
            core_lib=Path(env("HISAAB_CORE_LIB", str(cls.core_lib))),
            web_dist=Path(env("HISAAB_WEB_DIST", str(cls.web_dist))),
            push=env("HISAAB_PUSH", "web"),
            reminders=env("HISAAB_REMINDERS", "1") == "1",
            backup_dir=Path(env("HISAAB_BACKUP_DIR")) if env("HISAAB_BACKUP_DIR") else None,
            log_dir=Path(env("HISAAB_LOG_DIR")) if env("HISAAB_LOG_DIR") else None,
            backup_upload_url=env("HISAAB_BACKUP_UPLOAD_URL") or None,
            invite_only=env("HISAAB_INVITE_ONLY", "0") == "1",
            owner_email=env("HISAAB_OWNER_EMAIL") or None,
            site=env("HISAAB_SITE", cls.site),
            mail=env("HISAAB_MAIL", cls.mail),
            smtp_host=env("HISAAB_SMTP_HOST", ""),
            smtp_port=int(env("HISAAB_SMTP_PORT", "587")),
            smtp_user=env("HISAAB_SMTP_USER", ""),
            smtp_password=env("HISAAB_SMTP_PASSWORD", ""),
            mail_from=env("HISAAB_MAIL_FROM", ""),
        )

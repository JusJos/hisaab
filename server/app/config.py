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
    sms: str = "test"  # test: the code is shown in the app (development only); console: printed in the server log
    secure_cookies: bool = False  # True behind HTTPS
    core_lib: Path = ROOT / "core" / "build" / _LIB
    web_dist: Path = ROOT / "app" / "dist"
    session_days: int = 180
    push: str = "web"  # web: real web push (VAPID); off: no reminders
    reminders: bool = True  # run the reminder scheduler in this process

    @classmethod
    def from_env(cls) -> "Settings":
        env = os.environ.get
        secret = env("HISAAB_SECRET")
        return cls(
            database_url=env("HISAAB_DATABASE_URL", cls.database_url),
            redis_url=env("HISAAB_REDIS_URL", cls.redis_url),
            secret=secret.encode() if secret else secrets.token_bytes(32),
            sms=env("HISAAB_SMS", "test"),
            secure_cookies=env("HISAAB_SECURE_COOKIES", "0") == "1",
            core_lib=Path(env("HISAAB_CORE_LIB", str(cls.core_lib))),
            web_dist=Path(env("HISAAB_WEB_DIST", str(cls.web_dist))),
            push=env("HISAAB_PUSH", "web"),
            reminders=env("HISAAB_REMINDERS", "1") == "1",
        )

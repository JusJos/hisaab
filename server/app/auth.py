"""Sessions, and sign in with a phone number and a one-time code (passkeys are in passkeys.py).

* The code is 6 random digits (secrets, not random), valid 5 minutes, 5 tries. Only an HMAC of it is stored.
* Asking for a code is rate-limited per number and per IP (Redis), so nobody can flood a phone with SMS or
  run up the SMS bill; the answer is the same whether or not the number has an account.
* A wrong guess is counted in its own transaction that commits even though the request fails: otherwise the
  rollback would undo the count and the 5-try limit would be decoration.
* A session is a random token in an httpOnly cookie; the database keeps only its SHA-256. Signing a device
  out deletes its row, which takes effect immediately (unlike a JWT, which stays valid until it expires).
"""
from __future__ import annotations

import hashlib
import hmac
import re
import secrets
from abc import ABC, abstractmethod
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
from uuid import UUID

import psycopg
import redis as redis_lib

from .db import Database
from .errors import BadRequest, TooMany, Unauthorized

CODE_TTL = timedelta(minutes=5)
MAX_TRIES = 5
MAX_KEYS = 5  # Siri shortcut keys per user
KEY_DAYS = 365


def normalise_phone(raw: str) -> str:
    """'98765 43210', '098765-43210', '+91 98765 43210', '919876543210' → '+919876543210'. Other countries need +."""
    digits = re.sub(r"[\s\-().]", "", raw or "")
    if digits.startswith("+"):
        if re.fullmatch(r"\+[1-9]\d{7,14}", digits):
            return "+91" + digits[3:] if digits.startswith("+91") and len(digits) == 13 else digits
        raise BadRequest("That doesn't look like a phone number", code="bad_phone")
    if re.fullmatch(r"[6-9]\d{9}", digits):
        return "+91" + digits
    if re.fullmatch(r"0[6-9]\d{9}", digits):
        return "+91" + digits[1:]
    if re.fullmatch(r"91[6-9]\d{9}", digits):
        return "+" + digits
    raise BadRequest("That doesn't look like a phone number", code="bad_phone")


# ---- SMS (Strategy: how the code reaches the phone)


class SmsSender(ABC):
    @abstractmethod
    def send(self, phone: str, text: str) -> None: ...


class TestSms(SmsSender):
    """Development: nothing is sent; the app shows the code. Keeps an outbox for tests."""

    def __init__(self) -> None:
        self.outbox: list[tuple[str, str]] = []

    def send(self, phone: str, text: str) -> None:
        self.outbox.append((phone, text))


class ConsoleSms(SmsSender):
    def send(self, phone: str, text: str) -> None:
        print(f"[sms] to {phone[:-4]}****: {text}", flush=True)


# ---- rate limits


class RateLimiter:
    """Fixed windows in Redis: INCR the window's key and set its expiry in one MULTI/EXEC, so concurrent requests
    on several API processes share one count."""

    def __init__(self, client: redis_lib.Redis):
        self.redis = client

    def hit(self, key: str, limit: int, window_s: int) -> int | None:
        """Counts one hit. Returns None if allowed, else the seconds until the window resets."""
        pipe = self.redis.pipeline(transaction=True)
        pipe.incr(f"rl:{key}")
        pipe.expire(f"rl:{key}", window_s, nx=True)
        pipe.ttl(f"rl:{key}")
        count, _, ttl = pipe.execute()
        return None if count <= limit else max(int(ttl), 1)


# ---- sessions


@dataclass(frozen=True)
class Session:
    user_id: UUID
    device_id: UUID
    scope: str  # 'full', or 'add' for the quick-add key


def token_hash(token: str) -> bytes:
    return hashlib.sha256(token.encode()).digest()


def open_session(conn: psycopg.Connection, user_id: UUID, device_name: str, days: int) -> tuple[str, Session]:
    """Signs a new device in: a device row and a session on it. Returns the token, which is shown only to the client."""
    token = secrets.token_urlsafe(32)
    device = conn.execute("INSERT INTO devices (user_id, name) VALUES (%s, %s) RETURNING id",
                          (user_id, (device_name or "")[:60])).fetchone()
    conn.execute("INSERT INTO sessions (token_hash, user_id, device_id, expires_at) VALUES (%s, %s, %s, %s)",
                 (token_hash(token), user_id, device["id"], datetime.now(timezone.utc) + timedelta(days=days)))
    return token, Session(user_id, device["id"], "full")


def find_session(conn: psycopg.Connection, token: str) -> Session:
    row = conn.execute(
        "SELECT user_id, device_id, scope FROM sessions WHERE token_hash = %s AND expires_at > now()",
        (token_hash(token),)).fetchone()
    if not row:
        raise Unauthorized("Please sign in again", code="signed_out")
    return Session(row["user_id"], row["device_id"], row["scope"])


class AuthService:
    def __init__(self, db: Database, limiter: RateLimiter, sms: SmsSender, secret: bytes, session_days: int = 180,
                 allow_new: bool = True):
        self.db, self.limiter, self.sms, self.secret = db, limiter, sms, secret
        self.session_days = session_days
        self.allow_new = allow_new  # False when sign-up is by invite only: a phone code then only signs in

    def _hash(self, phone: str, code: str) -> bytes:
        return hmac.new(self.secret, f"{phone}:{code}".encode(), hashlib.sha256).digest()

    def request_code(self, raw_phone: str, ip: str) -> tuple[str, str]:
        """Sends a code. Returns (phone, code); the caller shows the code only in test mode."""
        phone = normalise_phone(raw_phone)
        for key, limit, window in ((f"otp:gap:{phone}", 1, 30), (f"otp:phone:{phone}", 5, 3600),
                                   (f"otp:ip:{ip}", 20, 3600)):
            if (wait := self.limiter.hit(key, limit, window)) is not None:
                raise TooMany(f"Too many codes. Try again in {wait} seconds.", retry_after=wait)
        code = f"{secrets.randbelow(1_000_000):06d}"
        with self.db.tx() as conn:
            conn.execute(
                """INSERT INTO otp_codes (phone, code_hash, expires_at) VALUES (%s, %s, %s)
                   ON CONFLICT (phone) DO UPDATE SET code_hash = EXCLUDED.code_hash, expires_at = EXCLUDED.expires_at,
                                                     attempts = 0, created_at = now()""",
                (phone, self._hash(phone, code), datetime.now(timezone.utc) + CODE_TTL))
        self.sms.send(phone, f"{code} is your Fold code. It expires in 5 minutes. Don't share it.")
        return phone, code

    def verify(self, raw_phone: str, code: str, device_name: str, ip: str) -> tuple[str, Session, bool]:
        """Checks the code. Returns (session token, session, is new user)."""
        phone = normalise_phone(raw_phone)
        if (wait := self.limiter.hit(f"verify:ip:{ip}", 60, 3600)) is not None:
            raise TooMany(f"Too many tries. Try again in {wait} seconds.", retry_after=wait)
        code = re.sub(r"\D", "", code or "")
        # Transaction 1 decides and records the attempt; it commits whatever the outcome.
        with self.db.tx() as conn:
            row = conn.execute("SELECT code_hash, expires_at, attempts FROM otp_codes WHERE phone = %s FOR UPDATE",
                               (phone,)).fetchone()
            if not row or row["expires_at"] <= datetime.now(timezone.utc):
                outcome = "expired"
            elif row["attempts"] >= MAX_TRIES:
                outcome = "locked"
            elif len(code) == 6 and hmac.compare_digest(row["code_hash"], self._hash(phone, code)):
                outcome = "ok"
                conn.execute("DELETE FROM otp_codes WHERE phone = %s", (phone,))  # one use only
            else:
                outcome = "wrong"
                conn.execute("UPDATE otp_codes SET attempts = attempts + 1 WHERE phone = %s", (phone,))
        if outcome == "expired":
            raise BadRequest("That code has expired. Ask for a new one.", code="code_expired")
        if outcome == "locked":
            raise TooMany("Too many wrong codes. Ask for a new one.", code="code_locked")
        if outcome == "wrong":
            left = MAX_TRIES - 1 - row["attempts"]
            raise BadRequest(f"Wrong code. {left} {'try' if left == 1 else 'tries'} left.", code="code_wrong")

        with self.db.tx() as conn:
            if not self.allow_new and not conn.execute("SELECT 1 FROM users WHERE phone = %s", (phone,)).fetchone():
                raise BadRequest("New accounts need an invite code: use Create account.", code="invite_needed")
            user = conn.execute(
                """INSERT INTO users (phone) VALUES (%s) ON CONFLICT (phone) DO UPDATE SET phone = EXCLUDED.phone
                   RETURNING id, (xmax = 0) AS created""", (phone,)).fetchone()
            token, session = open_session(conn, user["id"], device_name, self.session_days)
        return token, session, bool(user["created"])

    @staticmethod
    def create_key(conn: psycopg.Connection, user_id: UUID, name: str) -> dict:
        """A key for the Siri shortcut: a session that can only add entries and ask questions (scope 'add'),
        on its own device row, so removing it signs out only the shortcut. Shown once; only its hash is kept."""
        count = conn.execute(
            "SELECT count(*) AS n FROM sessions WHERE user_id = %s AND scope = 'add' AND expires_at > now()",
            (user_id,)).fetchone()["n"]
        if count >= MAX_KEYS:
            raise BadRequest(f"You already have {MAX_KEYS} keys. Remove one first.", code="too_many_keys")
        token = "hsk_" + secrets.token_urlsafe(32)
        device = conn.execute("INSERT INTO devices (user_id, name) VALUES (%s, %s) RETURNING id, created_at",
                              (user_id, name[:60])).fetchone()
        expires = datetime.now(timezone.utc) + timedelta(days=KEY_DAYS)
        conn.execute("INSERT INTO sessions (token_hash, user_id, device_id, scope, expires_at) VALUES (%s, %s, %s, 'add', %s)",
                     (token_hash(token), user_id, device["id"], expires))
        return {"id": str(device["id"]), "key": token, "name": name[:60], "created_at": device["created_at"].isoformat(),
                "expires_at": expires.isoformat()}

    @staticmethod
    def list_keys(conn: psycopg.Connection, user_id: UUID) -> list[dict]:
        rows = conn.execute(
            """SELECT d.id, d.name, d.created_at, d.last_seen, s.expires_at FROM devices d
               JOIN sessions s ON s.device_id = d.id AND s.scope = 'add'
               WHERE d.user_id = %s ORDER BY d.created_at""", (user_id,)).fetchall()
        return [{"id": str(r["id"]), "name": r["name"], "created_at": r["created_at"].isoformat(),
                 "last_used": r["last_seen"].isoformat() if r["last_seen"] > r["created_at"] else None,
                 "expires_at": r["expires_at"].isoformat()} for r in rows]

    @staticmethod
    def delete_key(conn: psycopg.Connection, user_id: UUID, key_id: UUID) -> None:
        conn.execute("""DELETE FROM devices d WHERE d.id = %s AND d.user_id = %s
                        AND EXISTS (SELECT 1 FROM sessions s WHERE s.device_id = d.id AND s.scope = 'add')""",
                     (key_id, user_id))

    @staticmethod
    def sign_out(conn: psycopg.Connection, token: str) -> None:
        conn.execute("DELETE FROM sessions WHERE token_hash = %s", (token_hash(token),))

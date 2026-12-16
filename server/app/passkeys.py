"""Sign in with a passkey (WebAuthn): free, with no SMS, no password and nothing to phish.

A passkey is a key pair the phone makes for this site. The private key never leaves the phone's secure hardware
(or the user's iCloud / Google keychain, which syncs it to their other devices), and using it takes Face ID, a
fingerprint or the screen lock. The server keeps only the public key and checks a signature over a fresh random
challenge, so there's no SMS bill, and nothing stored here would let anyone sign in.

* Challenges live in Redis for 5 minutes under a random ticket and are taken out with GETDEL: each works once, and
  a captured answer can't be replayed.
* The browser puts the page's origin into what gets signed, and the server checks it against settings.origins: a
  look-alike site gets a signature that is useless here.
* User verification (Face ID, fingerprint, screen lock) is required, not just "a key was present".
* Passkeys are discoverable: signing in needs no username, because the phone offers the passkeys it holds for this
  site.
* A lost phone: a recovery code is shown once, at sign-up. It works once and is replaced as it's used.
"""
from __future__ import annotations

import hashlib
import json
import re
import secrets
from dataclasses import dataclass
from typing import Any
from uuid import UUID, uuid4

import psycopg
import redis as redis_lib
from webauthn import (generate_authentication_options, generate_registration_options, verify_authentication_response,
                      verify_registration_response)
from webauthn.helpers import base64url_to_bytes, bytes_to_base64url, options_to_json_dict
from webauthn.helpers.exceptions import WebAuthnException
from webauthn.helpers.structs import (AuthenticatorSelectionCriteria, AuthenticatorTransport,
                                      PublicKeyCredentialDescriptor, ResidentKeyRequirement,
                                      UserVerificationRequirement)
from webauthn.registration.verify_registration_response import VerifiedRegistration

from .auth import RateLimiter, Session, open_session
from .db import Database
from .errors import BadRequest, NotFound, TooMany
from .invites import Invites

RP_NAME = "Fold"
CHALLENGE_TTL = 300  # seconds a ticket lives in Redis
TIMEOUT_MS = 180_000  # how long the phone's prompt waits
MAX_PASSKEYS = 10
RECOVERY_ALPHABET = "23456789ABCDEFGHJKLMNPQRSTUVWXYZ"  # 32 symbols: no 0/O or 1/I to mix up
RECOVERY_LENGTH = 16  # 80 random bits
TRANSPORTS = {t.value for t in AuthenticatorTransport}
_BAD_INPUT = (WebAuthnException, ValueError, KeyError, TypeError, AttributeError)


def make_recovery_code() -> str:
    raw = "".join(secrets.choice(RECOVERY_ALPHABET) for _ in range(RECOVERY_LENGTH))
    return "-".join(raw[i:i + 4] for i in range(0, RECOVERY_LENGTH, 4))


def recovery_hash(code: str) -> bytes:
    """'abcd efgh-jkmn pqrs' and 'ABCD-EFGH-JKMN-PQRS' are the same code."""
    clean = re.sub(r"[^0-9A-Z]", "", (code or "").upper())
    return hashlib.sha256(b"hisaab-recovery:" + clean.encode()).digest()


def _failed() -> BadRequest:
    return BadRequest("Couldn't check that passkey. Please try again.", code="passkey_failed")


@dataclass(frozen=True)
class SignedIn:
    token: str
    session: Session
    recovery_code: str | None = None  # shown once: at sign-up, and after a recovery code was used


class PasskeyService:
    def __init__(self, db: Database, client: redis_lib.Redis, limiter: RateLimiter, rp_id: str,
                 origins: tuple[str, ...], session_days: int, invites: Invites | None = None):
        self.db, self.redis, self.limiter = db, client, limiter
        self.rp_id, self.origins, self.session_days = rp_id, list(origins), session_days
        self.invites = invites  # set: new accounts need an invite code (invites.py)

    # ---- challenges: one ticket per ceremony, used once

    def _start(self, kind: str, challenge: bytes, **extra: str) -> str:
        ticket = secrets.token_urlsafe(24)
        state = {"kind": kind, "challenge": bytes_to_base64url(challenge), **extra}
        self.redis.set(f"wa:{ticket}", json.dumps(state), ex=CHALLENGE_TTL)
        return ticket

    def _take(self, ticket: str, kind: str) -> dict[str, Any]:
        raw = self.redis.getdel(f"wa:{ticket}") if ticket else None
        state = json.loads(raw) if raw else None
        if not state or state["kind"] != kind:
            raise BadRequest("That took too long. Please try again.", code="passkey_expired")
        state["challenge"] = base64url_to_bytes(state["challenge"])
        return state

    def _limit(self, key: str, limit: int) -> None:
        if (wait := self.limiter.hit(key, limit, 3600)) is not None:
            raise TooMany(f"Too many tries. Try again in {wait} seconds.", retry_after=wait)

    # ---- making a passkey

    def _creation(self, kind: str, user_id: UUID, label: str, exclude: list[bytes], **extra: str) -> dict:
        options = generate_registration_options(
            rp_id=self.rp_id, rp_name=RP_NAME, user_id=user_id.bytes, user_name=label, user_display_name=label,
            timeout=TIMEOUT_MS,
            authenticator_selection=AuthenticatorSelectionCriteria(
                resident_key=ResidentKeyRequirement.REQUIRED, user_verification=UserVerificationRequirement.REQUIRED),
            exclude_credentials=[PublicKeyCredentialDescriptor(id=c) for c in exclude])
        ticket = self._start(kind, options.challenge, user=str(user_id), **extra)
        return {"ticket": ticket, "options": options_to_json_dict(options)}

    def _verify_new(self, state: dict[str, Any], credential: dict[str, Any]) -> VerifiedRegistration:
        try:
            return verify_registration_response(
                credential=credential, expected_challenge=state["challenge"], expected_rp_id=self.rp_id,
                expected_origin=self.origins, require_user_verification=True)
        except _BAD_INPUT as e:
            raise _failed() from e

    @staticmethod
    def _save(conn: psycopg.Connection, user_id: UUID, v: VerifiedRegistration, credential: dict[str, Any],
              name: str) -> None:
        response = credential.get("response") or {}
        transports = [t for t in (response.get("transports") or [])[:8] if isinstance(t, str) and t in TRANSPORTS]
        row = conn.execute(
            """INSERT INTO passkeys (id, user_id, public_key, sign_count, transports, synced, name)
               VALUES (%s, %s, %s, %s, %s, %s, %s) ON CONFLICT (id) DO NOTHING RETURNING id""",
            (v.credential_id, user_id, v.credential_public_key, v.sign_count, transports, v.credential_backed_up,
             (name or "Passkey")[:60])).fetchone()
        if not row:
            raise BadRequest("This passkey is already saved", code="passkey_exists")

    def new_account_options(self, name: str, ip: str, invite: str | None = None) -> dict:
        """Step 1 of sign-up. The account isn't made until the passkey comes back (step 2)."""
        name = (name or "").strip()[:60]
        if not name:
            raise BadRequest("Please enter your name", code="name_needed")
        self._limit(f"pk:new:{ip}", 10)
        extra = {"invite": self.invites.check(invite)} if self.invites else {}
        return self._creation("new", uuid4(), name, [], name=name, **extra)

    def create_account(self, ticket: str, credential: dict[str, Any], device: str) -> SignedIn:
        state = self._take(ticket, "new")
        v = self._verify_new(state, credential)
        if self.invites:
            self.invites.use(state.get("invite", ""))
        user_id, code = UUID(state["user"]), make_recovery_code()
        with self.db.tx() as conn:
            conn.execute("INSERT INTO users (id, name) VALUES (%s, %s)", (user_id, state["name"]))
            self._save(conn, user_id, v, credential, device)
            conn.execute("INSERT INTO recovery_codes (user_id, code_hash) VALUES (%s, %s)",
                         (user_id, recovery_hash(code)))
            token, session = open_session(conn, user_id, device, self.session_days)
        return SignedIn(token, session, code)

    def add_options(self, conn: psycopg.Connection, user_id: UUID) -> dict:
        """Another passkey for a signed-in user: on a second phone, or after a recovery code."""
        user = conn.execute("SELECT name, phone FROM users WHERE id = %s", (user_id,)).fetchone()
        existing = [r["id"] for r in conn.execute("SELECT id FROM passkeys WHERE user_id = %s", (user_id,))]
        if len(existing) >= MAX_PASSKEYS:
            raise BadRequest(f"You already have {MAX_PASSKEYS} passkeys. Remove one first.", code="too_many_passkeys")
        label = user["name"] or user["phone"] or RP_NAME
        # exclude_credentials: a phone that already holds one of this user's passkeys says so instead of making a twin
        return self._creation("add", user_id, label, existing)

    def add(self, conn: psycopg.Connection, user_id: UUID, ticket: str, credential: dict[str, Any], name: str) -> None:
        state = self._take(ticket, "add")
        if state["user"] != str(user_id):  # a ticket is good only for the user who asked for it
            raise BadRequest("That took too long. Please try again.", code="passkey_expired")
        self._save(conn, user_id, self._verify_new(state, credential), credential, name)

    # ---- signing in with one

    def sign_in_options(self, ip: str) -> dict:
        self._limit(f"pk:ip:{ip}", 60)
        options = generate_authentication_options(rp_id=self.rp_id, timeout=TIMEOUT_MS,
                                                  user_verification=UserVerificationRequirement.REQUIRED)
        return {"ticket": self._start("in", options.challenge), "options": options_to_json_dict(options)}

    def sign_in(self, ticket: str, credential: dict[str, Any], device: str) -> SignedIn:
        state = self._take(ticket, "in")
        try:
            credential_id = base64url_to_bytes(credential["rawId"])
            handle = (credential.get("response") or {}).get("userHandle")
            handle = base64url_to_bytes(handle) if handle else None
        except _BAD_INPUT as e:
            raise _failed() from e
        with self.db.tx() as conn:
            row = conn.execute("SELECT user_id, public_key, sign_count FROM passkeys WHERE id = %s FOR UPDATE",
                               (credential_id,)).fetchone()
            if not row:
                raise BadRequest("This passkey isn't on any Hisaab account any more. Use your recovery code.",
                                 code="passkey_unknown")
            if handle is not None and handle != row["user_id"].bytes:
                raise _failed()
            try:
                v = verify_authentication_response(
                    credential=credential, expected_challenge=state["challenge"], expected_rp_id=self.rp_id,
                    expected_origin=self.origins, credential_public_key=row["public_key"],
                    credential_current_sign_count=row["sign_count"], require_user_verification=True)
            except _BAD_INPUT as e:  # includes a counter that went backwards: a cloned key
                raise _failed() from e
            conn.execute("UPDATE passkeys SET sign_count = %s, last_used = now() WHERE id = %s",
                         (v.new_sign_count, credential_id))
            token, session = open_session(conn, row["user_id"], device, self.session_days)
        return SignedIn(token, session)

    # ---- the user's passkeys

    @staticmethod
    def listing(conn: psycopg.Connection, user_id: UUID) -> list[dict]:
        rows = conn.execute("SELECT id, name, synced, created_at, last_used FROM passkeys WHERE user_id = %s "
                            "ORDER BY created_at", (user_id,)).fetchall()
        return [{"id": bytes_to_base64url(r["id"]), "name": r["name"], "synced": r["synced"],
                 "created_at": r["created_at"].isoformat(),
                 "last_used": r["last_used"].isoformat() if r["last_used"] else None} for r in rows]

    @staticmethod
    def remove(conn: psycopg.Connection, user_id: UUID, passkey_id: str) -> None:
        try:
            credential_id = base64url_to_bytes(passkey_id)
        except _BAD_INPUT as e:
            raise NotFound("No such passkey") from e
        user = conn.execute("SELECT phone FROM users WHERE id = %s FOR UPDATE", (user_id,)).fetchone()  # one at a time
        ids = [r["id"] for r in conn.execute("SELECT id FROM passkeys WHERE user_id = %s", (user_id,))]
        if credential_id not in ids:
            raise NotFound("No such passkey")
        if len(ids) == 1 and not user["phone"]:
            raise BadRequest("This is your only passkey. Add one on another phone first.", code="last_passkey")
        conn.execute("DELETE FROM passkeys WHERE id = %s AND user_id = %s", (credential_id, user_id))

    # ---- recovery codes

    def recover(self, code: str, device: str, ip: str) -> SignedIn:
        """Signs in with the recovery code and swaps it for a new one in the same statement: it works once."""
        self._limit(f"recover:ip:{ip}", 10)
        fresh = make_recovery_code()
        with self.db.tx() as conn:
            row = conn.execute("UPDATE recovery_codes SET code_hash = %s, created_at = now() WHERE code_hash = %s "
                               "RETURNING user_id", (recovery_hash(fresh), recovery_hash(code))).fetchone()
            if not row:
                raise BadRequest("That recovery code isn't right", code="recovery_wrong")
            token, session = open_session(conn, row["user_id"], device, self.session_days)
        return SignedIn(token, session, fresh)

    @staticmethod
    def replace_recovery_code(conn: psycopg.Connection, user_id: UUID) -> str:
        code = make_recovery_code()
        conn.execute("""INSERT INTO recovery_codes (user_id, code_hash) VALUES (%s, %s)
                        ON CONFLICT (user_id) DO UPDATE SET code_hash = EXCLUDED.code_hash, created_at = now()""",
                     (user_id, recovery_hash(code)))
        return code

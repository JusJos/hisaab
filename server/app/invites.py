"""Sign-up by invite (HISAAB_INVITE_ONLY=1). Anyone may ask for a code, but the code goes by email to the owner
only: never into the answer, the page or the log. So nobody gets an account unless the owner hands them a code.

A code works once, for 48 hours. Only its hash is stored (in Redis, with the expiry). Asking is rate-limited per
address and in total, so nobody can flood the owner's inbox. Sign-up checks the code at its first step and uses it
up at the last, when the passkey is saved, so a cancelled Face ID prompt doesn't waste it."""
from __future__ import annotations

import hashlib
import logging
import secrets

import redis as redis_lib

from .auth import RateLimiter
from .errors import BadRequest, TooMany
from .mail import Mailer

log = logging.getLogger("hisaab.invites")
ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"  # no 0/O or 1/I: easy to read out
TTL_S = 48 * 3600
PER_ADDRESS_PER_HOUR = 3
PER_DAY = 10


def make_code() -> str:
    raw = "".join(secrets.choice(ALPHABET) for _ in range(8))
    return f"{raw[:4]}-{raw[4:]}"


def _key(code: str) -> str:
    clean = "".join(ch for ch in (code or "").upper() if ch.isalnum())
    return "inv:" + hashlib.sha256(b"fold-invite:" + clean.encode()).hexdigest()


class Invites:
    def __init__(self, client: redis_lib.Redis, limiter: RateLimiter, mailer: Mailer | None, owner: str | None,
                 site: str):
        self.redis, self.limiter, self.mailer, self.owner, self.site = client, limiter, mailer, owner, site

    def ask(self, ip: str) -> None:
        """Makes a code and emails it to the owner. The asker only learns that it was sent."""
        if not self.mailer or not self.owner:
            raise BadRequest("Invites can't be sent right now.", code="invites_off")
        for key, limit, window in ((f"inv:ask:{ip}", PER_ADDRESS_PER_HOUR, 3600), ("inv:ask:all", PER_DAY, 86400)):
            if (wait := self.limiter.hit(key, limit, window)) is not None:
                raise TooMany(f"Too many requests. Try again in {wait} seconds.", retry_after=wait)
        code = make_code()
        self.redis.set(_key(code), "1", ex=TTL_S)
        text = (f"Someone asked to join your Fold ({self.site}).\n\n"
                f"Invite code: {code}\n\n"
                "It works once, for 48 hours. Give it only to someone you know. "
                "If you didn't expect this, ignore it: without the code nobody can make an account.\n")
        try:
            self.mailer.send(self.owner, "Someone asked to join your Fold", text)
        except Exception as e:
            self.redis.delete(_key(code))
            log.error("invite email failed: %s", e)
            raise BadRequest("Couldn't send the invite. Please try again later.", code="invite_not_sent") from e

    def check(self, code: str | None) -> str:
        """Sign-up step 1: the code must be live. Returns its key, kept with the sign-up until step 2."""
        key = _key(code or "")
        if not code or not self.redis.exists(key):
            raise BadRequest("That invite code doesn't work. Ask for a new one.", code="invite_bad")
        return key

    def use(self, key: str) -> None:
        """Sign-up step 2: uses the code up. Deleting is atomic, so two sign-ups can't share one code."""
        if not key or not self.redis.delete(key):
            raise BadRequest("That invite code was just used or has expired. Ask for a new one.", code="invite_bad")

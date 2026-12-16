"""HTTP layer: validate input, call a service, shape the output. No business rules here."""
from __future__ import annotations

from datetime import date
from typing import Any, AsyncIterator, Literal
from uuid import UUID

import anyio
import psycopg
from fastapi import APIRouter, Depends, Header, Path, Query, Request, Response
from pydantic import BaseModel, Field

from .auth import AuthService, Session, find_session
from .errors import BadRequest, Forbidden, NotFound, TooMany, Unauthorized
from .money import CATEGORIES, Ledger
from .passkeys import PasskeyService, SignedIn
from .quick import quick
from .reminders import Gone, Subscription
from .sync import SyncIn, sync as run_sync

router = APIRouter(prefix="/api")
COOKIE = "hisaab_session"
CSRF_HEADER = "x-hisaab-client"  # any value; its presence is the proof (see session)
SAFE = {"GET", "HEAD", "OPTIONS"}
QUICK_PER_HOUR = 120


# ---- dependencies


async def db(request: Request) -> AsyncIterator[psycopg.Connection]:
    """One transaction per request, committed on success and rolled back on any error. Requests queue for a
    connection in the event loop (Database.slots), and the transaction is begun and finished on dedicated threads,
    shielded from cancellation, so a client hanging up can never leak a connection."""
    database, ticket = request.app.state.db, object()
    await database.slots.acquire_on_behalf_of(ticket)
    try:
        with anyio.CancelScope(shield=True):
            conn, finish = await anyio.to_thread.run_sync(database.begin, limiter=database.threads)
        try:
            yield conn
        except BaseException as e:
            with anyio.CancelScope(shield=True):
                await anyio.to_thread.run_sync(finish.__exit__, type(e), e, e.__traceback__, limiter=database.threads)
            raise
        with anyio.CancelScope(shield=True):
            await anyio.to_thread.run_sync(finish.__exit__, None, None, None, limiter=database.threads)
    finally:
        database.slots.release_on_behalf_of(ticket)


def _session(request: Request, conn: psycopg.Connection, authorization: str | None) -> Session:
    """Bearer token (scripts, the Siri shortcut) or the httpOnly cookie (the app). Browsers attach cookies to
    cross-site requests too, so a cookie request that changes something must also carry X-Hisaab-Client: another
    site can't add a custom header without a CORS preflight, which this API never approves."""
    if authorization and authorization.startswith("Bearer "):
        s = find_session(conn, authorization.removeprefix("Bearer "))
    else:
        token = request.cookies.get(COOKIE)
        if not token:
            raise Unauthorized("Please sign in", code="signed_out")
        if request.method not in SAFE and CSRF_HEADER not in request.headers:
            raise Forbidden("Missing X-Hisaab-Client header", code="csrf")
        s = find_session(conn, token)
    # a phone's "last seen" is kept to the hour (one write an hour at most); a Siri key's "last used" exactly
    conn.execute("UPDATE devices SET last_seen = now() WHERE id = %s AND (%s OR last_seen < now() - interval '1 hour')",
                 (s.device_id, s.scope == "add"))
    return s


def session(request: Request, conn: psycopg.Connection = Depends(db), authorization: str | None = Header(None)) -> Session:
    """A signed-in app (scope 'full'): everything."""
    s = _session(request, conn, authorization)
    if s.scope != "full":
        raise Forbidden("This key can only add entries and ask questions", code="scope")
    return s


def key_session(request: Request, conn: psycopg.Connection = Depends(db), authorization: str | None = Header(None)) -> Session:
    """The Siri shortcut's key (scope 'add') or the app: only quick add."""
    return _session(request, conn, authorization)


def ledger(request: Request, conn: psycopg.Connection = Depends(db)) -> Ledger:
    return Ledger(conn, request.app.state.core, request.app.state.clock)


def client_ip(request: Request) -> str:
    return request.client.host if request.client else "?"


def client_header(request: Request) -> None:
    """Sign-in requests carry X-Hisaab-Client too: another site can't sign a visitor into an account of its own."""
    if CSRF_HEADER not in request.headers:
        raise Forbidden("Missing X-Hisaab-Client header", code="csrf")


def _signed_in(request: Request, response: Response, token: str, s: Session, new: bool, **extra: Any) -> dict:
    settings = request.app.state.settings
    response.set_cookie(COOKIE, token, httponly=True, samesite="lax", secure=settings.secure_cookies,
                        max_age=settings.session_days * 86400, path="/")
    return {"user_id": str(s.user_id), "device_id": str(s.device_id), "new": new, **extra}


def _phone_on(request: Request) -> None:
    if request.app.state.settings.sms == "off":
        raise NotFound("Phone sign-in isn't set up on this server", code="phone_off")


# ---- sign in


@router.get("/auth/methods")
def methods(request: Request) -> dict:
    """What the sign-in screen offers. Passkeys always (they're free); phone codes only with an SMS sender."""
    settings = request.app.state.settings
    return {"passkey": True, "phone": settings.sms != "off", "phone_test": settings.sms == "test",
            "invite": settings.invite_only}


@router.post("/auth/invite", dependencies=[Depends(client_header)])
def ask_for_invite(request: Request) -> dict:
    """Emails a new invite code to the owner. The answer never carries the code."""
    invites = request.app.state.invites
    if not invites:
        raise BadRequest("Anyone can make an account here: no invite needed.", code="invites_off")
    invites.ask(client_ip(request))
    return {"sent": True}


class PhoneIn(BaseModel):
    phone: str = Field(max_length=32)


class VerifyIn(BaseModel):
    phone: str = Field(max_length=32)
    code: str = Field(max_length=12)
    device: str = Field("", max_length=60)


@router.post("/auth/code", status_code=202)
def request_code(body: PhoneIn, request: Request) -> dict:
    _phone_on(request)
    auth: AuthService = request.app.state.auth
    phone, code = auth.request_code(body.phone, client_ip(request))
    out: dict[str, Any] = {"phone": phone, "expires_in": 300}
    if request.app.state.settings.sms == "test":
        out["test_code"] = code  # development only: there is no SMS provider yet
    return out


@router.post("/auth/verify")
def verify(body: VerifyIn, request: Request, response: Response) -> dict:
    _phone_on(request)
    auth: AuthService = request.app.state.auth
    token, s, new = auth.verify(body.phone, body.code, body.device, client_ip(request))
    return _signed_in(request, response, token, s, new)


# ---- passkeys: free sign-in with Face ID, a fingerprint or the screen lock (see passkeys.py)


class NewAccountIn(BaseModel):
    name: str = Field(min_length=1, max_length=60)
    invite: str | None = Field(default=None, max_length=40)  # needed when sign-up is by invite only


class PasskeyIn(BaseModel):
    ticket: str = Field(min_length=1, max_length=64)
    credential: dict[str, Any]  # the browser's PublicKeyCredential, as JSON
    device: str = Field("", max_length=60)


class RecoverIn(BaseModel):
    code: str = Field(min_length=1, max_length=40)
    device: str = Field("", max_length=60)


def _passkeys(request: Request) -> PasskeyService:
    return request.app.state.passkeys


def _with_code(request: Request, response: Response, done: SignedIn, new: bool) -> dict:
    extra = {"recovery_code": done.recovery_code} if done.recovery_code else {}
    return _signed_in(request, response, done.token, done.session, new, **extra)


@router.post("/auth/passkey/new-options", dependencies=[Depends(client_header)])
def new_account_options(body: NewAccountIn, request: Request) -> dict:
    return _passkeys(request).new_account_options(body.name, client_ip(request), body.invite)


@router.post("/auth/passkey/new", dependencies=[Depends(client_header)])
def new_account(body: PasskeyIn, request: Request, response: Response) -> dict:
    """Makes the account. The answer carries the recovery code: the only time the server ever shows it."""
    return _with_code(request, response, _passkeys(request).create_account(body.ticket, body.credential, body.device),
                      True)


@router.post("/auth/passkey/options", dependencies=[Depends(client_header)])
def sign_in_options(request: Request) -> dict:
    return _passkeys(request).sign_in_options(client_ip(request))


@router.post("/auth/passkey", dependencies=[Depends(client_header)])
def passkey_sign_in(body: PasskeyIn, request: Request, response: Response) -> dict:
    return _with_code(request, response, _passkeys(request).sign_in(body.ticket, body.credential, body.device), False)


@router.post("/auth/recover", dependencies=[Depends(client_header)])
def recover(body: RecoverIn, request: Request, response: Response) -> dict:
    """A lost phone: the recovery code signs in once, and the answer carries its replacement."""
    return _with_code(request, response, _passkeys(request).recover(body.code, body.device, client_ip(request)), False)


@router.get("/passkeys")
def list_passkeys(conn: psycopg.Connection = Depends(db), s: Session = Depends(session)) -> list[dict]:
    return PasskeyService.listing(conn, s.user_id)


@router.post("/passkeys/options")
def add_passkey_options(request: Request, conn: psycopg.Connection = Depends(db),
                        s: Session = Depends(session)) -> dict:
    return _passkeys(request).add_options(conn, s.user_id)


@router.post("/passkeys", status_code=201)
def add_passkey(body: PasskeyIn, request: Request, conn: psycopg.Connection = Depends(db),
                s: Session = Depends(session)) -> list[dict]:
    _passkeys(request).add(conn, s.user_id, body.ticket, body.credential, body.device)
    return PasskeyService.listing(conn, s.user_id)


@router.delete("/passkeys/{passkey_id}", status_code=204)
def remove_passkey(passkey_id: str = Path(max_length=1400), conn: psycopg.Connection = Depends(db),
                   s: Session = Depends(session)) -> Response:
    PasskeyService.remove(conn, s.user_id, passkey_id)
    return Response(status_code=204)


@router.post("/recovery-code")
def new_recovery_code(conn: psycopg.Connection = Depends(db), s: Session = Depends(session)) -> dict:
    """A new recovery code; the old one stops working."""
    return {"recovery_code": PasskeyService.replace_recovery_code(conn, s.user_id)}


@router.post("/auth/sign-out", status_code=204)
def sign_out(request: Request, conn: psycopg.Connection = Depends(db), s: Session = Depends(session)) -> Response:
    token = request.cookies.get(COOKIE) or (request.headers.get("authorization") or "").removeprefix("Bearer ")
    AuthService.sign_out(conn, token)
    response = Response(status_code=204)
    response.delete_cookie(COOKIE, path="/")
    return response


@router.get("/me")
def me(conn: psycopg.Connection = Depends(db), s: Session = Depends(session)) -> dict:
    user = conn.execute(
        """SELECT id, phone, name, lang, tz_minutes, seq,
                  EXISTS (SELECT 1 FROM recovery_codes r WHERE r.user_id = users.id) AS has_recovery_code,
                  (SELECT count(*) FROM passkeys p WHERE p.user_id = users.id) AS passkeys
           FROM users WHERE id = %s""", (s.user_id,)).fetchone()
    devices = conn.execute(
        """SELECT id, name, created_at, last_seen FROM devices d WHERE user_id = %s
           AND NOT EXISTS (SELECT 1 FROM sessions s WHERE s.device_id = d.id AND s.scope = 'add') ORDER BY created_at""",
        (s.user_id,)).fetchall()
    return {"id": str(user["id"]), "phone": user["phone"], "name": user["name"], "lang": user["lang"],
            "passkeys": user["passkeys"], "has_recovery_code": user["has_recovery_code"],
            "device_id": str(s.device_id), "categories": CATEGORIES,
            "devices": [{"id": str(d["id"]), "name": d["name"], "this": d["id"] == s.device_id,
                         "last_seen": d["last_seen"].isoformat()} for d in devices]}


class ProfileIn(BaseModel):
    name: str | None = Field(None, max_length=60)
    lang: Literal["en", "hi"] | None = None


@router.patch("/me")
def update_me(body: ProfileIn, conn: psycopg.Connection = Depends(db), s: Session = Depends(session)) -> dict:
    if body.name is not None:
        conn.execute("UPDATE users SET name = %s WHERE id = %s", (body.name.strip(), s.user_id))
    if body.lang is not None:
        conn.execute("UPDATE users SET lang = %s WHERE id = %s", (body.lang, s.user_id))
    return {"ok": True}


@router.delete("/devices/{device_id}", status_code=204)
def remove_device(device_id: UUID, conn: psycopg.Connection = Depends(db), s: Session = Depends(session)) -> Response:
    """Signs a lost phone out at once: its sessions go with it."""
    conn.execute("DELETE FROM devices WHERE id = %s AND user_id = %s", (device_id, s.user_id))
    return Response(status_code=204)


# ---- reading text


class TextIn(BaseModel):
    text: str = Field(min_length=1, max_length=2000)


@router.post("/parse")
def parse(body: TextIn, s: Session = Depends(session), money: Ledger = Depends(ledger)) -> dict:
    return {"entries": money.parse(s.user_id, body.text)}


class AskIn(BaseModel):
    text: str = Field(min_length=1, max_length=500)
    lang: Literal["en", "hi"] | None = None


@router.post("/ask")
def ask(body: AskIn, s: Session = Depends(session), money: Ledger = Depends(ledger)) -> dict:
    """Ask the books a question ("food pe kitna gaya is mahine"): for Siri and other clients without the app."""
    return money.ask(s.user_id, body.text, body.lang)


# ---- Siri: keys for the iPhone Shortcut, and quick add


class KeyIn(BaseModel):
    name: str = Field("Siri shortcut", min_length=1, max_length=60)


@router.post("/keys", status_code=201)
def create_key(body: KeyIn, conn: psycopg.Connection = Depends(db), s: Session = Depends(session)) -> dict:
    return AuthService.create_key(conn, s.user_id, body.name)


@router.get("/keys")
def list_keys(conn: psycopg.Connection = Depends(db), s: Session = Depends(session)) -> dict:
    return {"keys": AuthService.list_keys(conn, s.user_id)}


@router.delete("/keys/{key_id}", status_code=204)
def delete_key(key_id: UUID, conn: psycopg.Connection = Depends(db), s: Session = Depends(session)) -> Response:
    AuthService.delete_key(conn, s.user_id, key_id)
    return Response(status_code=204)


class QuickIn(BaseModel):
    text: str = Field(min_length=1, max_length=500)
    lang: Literal["en", "hi"] | None = None


@router.post("/quick")
def quick_add(body: QuickIn, request: Request, s: Session = Depends(key_session), money: Ledger = Depends(ledger),
              idempotency_key: str | None = Header(None, max_length=100)) -> dict:
    """One spoken sentence: added if complete, answered if a question; always a sentence back for Siri to say."""
    if (wait := request.app.state.auth.limiter.hit(f"quick:{s.device_id}", QUICK_PER_HOUR, 3600)) is not None:
        raise TooMany(f"Too many in an hour. Try again in {wait} seconds.", retry_after=wait)
    return quick(money, s.user_id, s.device_id, body.text, idempotency_key, body.lang)


# ---- entries

Kind = Literal["expense", "income", "transfer", "lend", "borrow", "repay", "collect"]


class EntryIn(BaseModel):
    id: UUID | None = None
    kind: Kind
    amount_paise: int = Field(gt=0, le=1_000_000_000_000)
    occurred_on: date
    category: str | None = Field(None, max_length=30)
    note: str = Field("", max_length=200)
    person: str | None = Field(None, max_length=60)
    from_account: str | None = Field(None, max_length=60)
    to_account: str | None = Field(None, max_length=60)
    said: str = Field("", max_length=2000)


class EntryChange(BaseModel):
    kind: Kind | None = None
    amount_paise: int | None = Field(None, gt=0, le=1_000_000_000_000)
    occurred_on: date | None = None
    category: str | None = Field(None, max_length=30)
    note: str | None = Field(None, max_length=200)
    person: str | None = Field(None, max_length=60)
    from_account: str | None = Field(None, max_length=60)
    to_account: str | None = Field(None, max_length=60)


@router.post("/entries")
def add_entry(body: EntryIn, response: Response, s: Session = Depends(session), money: Ledger = Depends(ledger)) -> dict:
    values = body.model_dump(exclude={"id"})
    entry, created = money.add_entry(s.user_id, values, body.id)
    response.status_code = 201 if created else 200
    return entry


@router.get("/entries")
def list_entries(limit: int = Query(50, ge=1, le=200), before: str | None = Query(None, max_length=200),
                 s: Session = Depends(session), money: Ledger = Depends(ledger)) -> dict:
    return money.list_entries(s.user_id, limit, before)


@router.patch("/entries/{entry_id}")
def change_entry(entry_id: UUID, body: EntryChange, s: Session = Depends(session), money: Ledger = Depends(ledger)) -> dict:
    return money.change_entry(s.user_id, entry_id, body.model_dump(exclude_unset=True))


@router.delete("/entries/{entry_id}", status_code=204)
def delete_entry(entry_id: UUID, s: Session = Depends(session), money: Ledger = Depends(ledger)) -> Response:
    money.delete_entry(s.user_id, entry_id)
    return Response(status_code=204)


@router.get("/balances")
def balances(s: Session = Depends(session), money: Ledger = Depends(ledger)) -> dict:
    return money.balances(s.user_id)


# ---- cards and words


class CardIn(BaseModel):
    id: UUID | None = None
    name: str = Field(min_length=1, max_length=60)
    aliases: list[str] = Field(default_factory=list, max_length=10)
    bill_day: int | None = Field(None, ge=1, le=31)
    due_day: int | None = Field(None, ge=1, le=31)
    limit_paise: int | None = Field(None, gt=0)


@router.post("/cards", status_code=201)
def add_card(body: CardIn, s: Session = Depends(session), money: Ledger = Depends(ledger)) -> dict:
    return money.save_card(s.user_id, body.model_dump(exclude={"id"}), body.id)


@router.get("/cards")
def list_cards(s: Session = Depends(session), money: Ledger = Depends(ledger)) -> dict:
    return {"cards": money.list_cards(s.user_id)}


@router.delete("/cards/{card_id}", status_code=204)
def delete_card(card_id: UUID, s: Session = Depends(session), money: Ledger = Depends(ledger)) -> Response:
    money.delete_card(s.user_id, card_id)
    return Response(status_code=204)


class WordIn(BaseModel):
    word: str = Field(min_length=1, max_length=60)
    category: str = Field(max_length=30)


@router.put("/words")
def teach_word(body: WordIn, s: Session = Depends(session), money: Ledger = Depends(ledger)) -> dict:
    return money.teach_word(s.user_id, body.word, body.category)


# ---- offline sync


@router.post("/sync")
def sync(body: SyncIn, s: Session = Depends(session), money: Ledger = Depends(ledger)) -> dict:
    """The phone's pending changes in, everything changed since its cursor out (see sync.py)."""
    return run_sync(money, s.user_id, body)


# ---- reminders (web push)


class PushKeys(BaseModel):
    p256dh: str = Field(max_length=200)
    auth: str = Field(max_length=100)


class PushIn(BaseModel):
    endpoint: str = Field(max_length=1000, pattern=r"^https://")
    keys: PushKeys


class EndpointIn(BaseModel):
    endpoint: str = Field(max_length=1000)


@router.get("/push/key")
def push_key(request: Request, s: Session = Depends(session)) -> dict:
    push = request.app.state.push
    if not push:
        raise NotFound("Reminders are off on this server", code="push_off")
    return {"key": push.public_key}


@router.post("/push/subscribe", status_code=204)
def push_subscribe(body: PushIn, conn: psycopg.Connection = Depends(db), s: Session = Depends(session)) -> Response:
    conn.execute(
        """INSERT INTO push_subscriptions (endpoint, user_id, device_id, p256dh, auth) VALUES (%s, %s, %s, %s, %s)
           ON CONFLICT (endpoint) DO UPDATE SET user_id = EXCLUDED.user_id, device_id = EXCLUDED.device_id,
               p256dh = EXCLUDED.p256dh, auth = EXCLUDED.auth""",
        (body.endpoint, s.user_id, s.device_id, body.keys.p256dh, body.keys.auth))
    return Response(status_code=204)


@router.post("/push/unsubscribe", status_code=204)
def push_unsubscribe(body: EndpointIn, conn: psycopg.Connection = Depends(db), s: Session = Depends(session)) -> Response:
    conn.execute("DELETE FROM push_subscriptions WHERE endpoint = %s AND user_id = %s", (body.endpoint, s.user_id))
    return Response(status_code=204)


@router.post("/push/test", status_code=202)
def push_test(request: Request, conn: psycopg.Connection = Depends(db), s: Session = Depends(session)) -> dict:
    """Sends a test reminder to this device, so you know reminders will arrive."""
    push = request.app.state.push
    if not push:
        raise NotFound("Reminders are off on this server", code="push_off")
    rows = conn.execute("SELECT endpoint, p256dh, auth FROM push_subscriptions WHERE device_id = %s", (s.device_id,)).fetchall()
    sent = 0
    for r in rows:
        try:
            push.send(Subscription(r["endpoint"], r["p256dh"], r["auth"]),
                      {"title": "Fold", "body": "Reminders are on ✓", "tag": "test", "url": "/#/me"})
            sent += 1
        except Gone:
            conn.execute("DELETE FROM push_subscriptions WHERE endpoint = %s", (r["endpoint"],))
    return {"sent": sent}

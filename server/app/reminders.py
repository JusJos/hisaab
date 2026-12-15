"""Reminders: at 9 am in each person's time zone, a web push for what is due today or tomorrow (plans) and for
card bills due within two days (what the card owes, from its postings).

* Exactly once per item per day: a reminder is claimed by inserting (user, item, day) into reminders_sent
  first; only the inserting transaction sends it. Several API processes can all run the scheduler.
* A Redis lock (SET NX EX) keeps them from doing the same scan at the same moment anyway, to save work.
* Push services answer 404/410 for a subscription that is gone (app removed, permission revoked): it is deleted.
* Sending is behind an interface (Strategy), so tests record pushes instead of sending them.
"""
from __future__ import annotations

import base64
import json
import logging
import threading
from abc import ABC, abstractmethod
from dataclasses import dataclass
from datetime import date, datetime, timedelta, timezone
from typing import Any
from uuid import UUID

import psycopg

from .db import Database

log = logging.getLogger("hisaab.reminders")
SEND_HOUR = 9


@dataclass(frozen=True)
class Reminder:
    user_id: UUID
    key: str
    day: date
    title: str
    body: str


@dataclass(frozen=True)
class Subscription:
    endpoint: str
    p256dh: str
    auth: str


class Gone(Exception):
    """The push service says this subscription no longer exists."""


class PushSender(ABC):
    @abstractmethod
    def send(self, sub: Subscription, payload: dict[str, Any]) -> None: ...

    @property
    @abstractmethod
    def public_key(self) -> str: ...


class TestPush(PushSender):
    def __init__(self) -> None:
        self.sent: list[tuple[str, dict[str, Any]]] = []
        self.gone: set[str] = set()

    def send(self, sub: Subscription, payload: dict[str, Any]) -> None:
        if sub.endpoint in self.gone:
            raise Gone(sub.endpoint)
        self.sent.append((sub.endpoint, payload))

    @property
    def public_key(self) -> str:
        return "test-key"


class WebPush(PushSender):
    """Real web push (RFC 8030 + VAPID). The key pair is made once and kept in the database, so every process
    and every restart signs with the same key (subscriptions are bound to it)."""

    def __init__(self, db: Database, contact: str = "mailto:admin@hisaab.example"):
        from cryptography.hazmat.primitives.serialization import Encoding, PublicFormat
        from py_vapid import Vapid02

        with db.tx() as conn:
            row = conn.execute("SELECT value FROM server_keys WHERE name = 'vapid'").fetchone()
            if not row:
                v = Vapid02()
                v.generate_keys()
                conn.execute("INSERT INTO server_keys (name, value) VALUES ('vapid', %s) ON CONFLICT (name) DO NOTHING",
                             (v.private_pem().decode(),))
                row = conn.execute("SELECT value FROM server_keys WHERE name = 'vapid'").fetchone()
        self.vapid = Vapid02.from_pem(row["value"].encode())
        raw = self.vapid.public_key.public_bytes(Encoding.X962, PublicFormat.UncompressedPoint)
        self._public = base64.urlsafe_b64encode(raw).rstrip(b"=").decode()
        self.contact = contact

    @property
    def public_key(self) -> str:
        return self._public

    def send(self, sub: Subscription, payload: dict[str, Any]) -> None:
        from pywebpush import WebPushException, webpush

        try:
            webpush({"endpoint": sub.endpoint, "keys": {"p256dh": sub.p256dh, "auth": sub.auth}},
                    json.dumps(payload), vapid_private_key=self.vapid, vapid_claims={"sub": self.contact}, ttl=12 * 3600,
                    timeout=10)
        except WebPushException as e:
            if e.response is not None and e.response.status_code in (404, 410):
                raise Gone(sub.endpoint) from e
            raise


def _rupees(paise: int | None) -> str:
    if not paise:
        return ""
    r, p = divmod(paise, 100)
    s = str(r)
    if len(s) > 3:  # Indian grouping: 1,20,000
        head, tail = s[:-3], s[-3:]
        groups = []
        while len(head) > 2:
            groups.insert(0, head[-2:])
            head = head[:-2]
        s = ",".join([head, *groups, tail]) if head else ",".join([*groups, tail])
    return f"₹{s}" + (f".{p:02d}" if p else "")


TEXT = {
    "en": {"today": "Due today", "tomorrow": "Due tomorrow", "pay": "Pay", "get": "Collect from", "card": "card bill",
           "card_due": "due {when}"},
    "hi": {"today": "आज देना है", "tomorrow": "कल देना है", "pay": "देना है:", "get": "लेना है:", "card": "कार्ड बिल",
           "card_due": "{when} तक"},
}


def due(conn: psycopg.Connection, now: datetime) -> list[Reminder]:
    """Everything that should be reminded now: one query per kind, over every user whose local time is past 9."""
    out: list[Reminder] = []
    plans = conn.execute(
        """WITH local AS (
               SELECT id, lang, (%(now)s AT TIME ZONE 'UTC' + make_interval(mins => tz_minutes)) AS t FROM users)
           SELECT p.user_id, p.id, p.kind, p.title, p.person, p.amount_paise, p.due_on, l.lang, l.t::date AS today
           FROM plans p JOIN local l ON l.id = p.user_id
           WHERE NOT p.deleted AND p.done_on IS NULL AND extract(hour FROM l.t) >= %(hour)s
             AND p.due_on BETWEEN l.t::date AND l.t::date + 1""",
        {"now": now, "hour": SEND_HOUR}).fetchall()
    for p in plans:
        t = TEXT[p["lang"]]
        when = t["today"] if p["due_on"] == p["today"] else t["tomorrow"]
        what = p["title"] or p["person"] or ""
        if p["person"]:
            what = f"{t['pay'] if p['kind'] == 'pay' else t['get']} {p['person']}"
        if p["kind"] == "receive" and not p["person"]:
            when = when.replace("देना", "लेना")
        body = " · ".join(x for x in (what, _rupees(p["amount_paise"])) if x)
        out.append(Reminder(p["user_id"], f"plan:{p['id']}:{p['due_on']}", p["today"], when, body))

    cards = conn.execute(
        """WITH local AS (
               SELECT id, lang, (%(now)s AT TIME ZONE 'UTC' + make_interval(mins => tz_minutes)) AS t FROM users),
           owed AS (
               SELECT user_id, substr(account, 16)::uuid AS card_id, -sum(paise) AS paise
               FROM postings WHERE account ~ '^liability:card:[0-9a-f-]{36}$' GROUP BY user_id, account HAVING sum(paise) < 0)
           SELECT c.user_id, c.id, c.name, c.due_day, o.paise, l.lang, l.t::date AS today
           FROM cards c JOIN owed o ON o.user_id = c.user_id AND o.card_id = c.id JOIN local l ON l.id = c.user_id
           WHERE NOT c.deleted AND c.due_day IS NOT NULL AND extract(hour FROM l.t) >= %(hour)s
             AND NOT EXISTS (SELECT 1 FROM plans p WHERE p.user_id = c.user_id AND p.card_id = c.id
                             AND NOT p.deleted AND p.done_on IS NULL)""",
        {"now": now, "hour": SEND_HOUR}).fetchall()
    for c in cards:
        nxt = next_day_of_month(c["today"], c["due_day"])
        if (nxt - c["today"]).days > 2:
            continue
        t = TEXT[c["lang"]]
        when = t["today"] if nxt == c["today"] else t["tomorrow"] if (nxt - c["today"]).days == 1 else nxt.strftime("%d %b")
        out.append(Reminder(c["user_id"], f"card:{c['id']}:{nxt}", c["today"], f"{c['name']} {t['card']}",
                            f"{_rupees(c['paise'])} · {t['card_due'].format(when=when)}"))
    return out


def next_day_of_month(today: date, day: int) -> date:
    """This month's `day` (clamped to its length) if not past, else next month's."""
    def clamp(y: int, m: int) -> date:
        last = (date(y + (m == 12), m % 12 + 1, 1) - timedelta(days=1)).day
        return date(y, m, min(day, last))

    here = clamp(today.year, today.month)
    if here >= today:
        return here
    y, m = (today.year + 1, 1) if today.month == 12 else (today.year, today.month + 1)
    return clamp(y, m)


def run_once(db: Database, sender: PushSender, now: datetime | None = None) -> int:
    """Claims and sends every reminder due now. Returns how many pushes went out."""
    now = now or datetime.now(timezone.utc)
    sent = 0
    with db.tx() as conn:
        candidates = due(conn, now)
    for r in candidates:
        with db.tx() as conn:
            claimed = conn.execute(
                "INSERT INTO reminders_sent (user_id, key, day) VALUES (%s, %s, %s) ON CONFLICT DO NOTHING RETURNING 1",
                (r.user_id, r.key, r.day)).fetchone()
            if not claimed:
                continue
            subs = conn.execute("SELECT endpoint, p256dh, auth FROM push_subscriptions WHERE user_id = %s",
                                (r.user_id,)).fetchall()
        for s in subs:
            sub = Subscription(s["endpoint"], s["p256dh"], s["auth"])
            try:
                sender.send(sub, {"title": r.title, "body": r.body, "tag": r.key, "url": "/#/timeline"})
                sent += 1
            except Gone:
                with db.tx() as conn:
                    conn.execute("DELETE FROM push_subscriptions WHERE endpoint = %s", (sub.endpoint,))
            except Exception:  # one bad endpoint must not stop the others
                log.exception("push failed")
    return sent


class Scheduler:
    """Runs run_once every minute in a background thread, while holding a short Redis lock."""

    def __init__(self, db: Database, sender: PushSender, redis_client, every_s: int = 60):
        self.db, self.sender, self.redis, self.every = db, sender, redis_client, every_s
        self._stop = threading.Event()
        self._thread = threading.Thread(target=self._loop, name="reminders", daemon=True)

    def start(self) -> None:
        self._thread.start()

    def stop(self) -> None:
        self._stop.set()
        self._thread.join(timeout=5)

    def _loop(self) -> None:
        while not self._stop.wait(self.every):
            try:
                if self.redis.set("lock:reminders", "1", nx=True, ex=self.every - 5):
                    run_once(self.db, self.sender)
            except Exception:
                log.exception("reminder scan failed")

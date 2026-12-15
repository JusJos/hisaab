"""Entries, cards and words as the app sees them, on top of Store. Writes made here (REST, quick add) are
stamped with the server's own clock, so they merge with phone edits by the same rules as everything else."""
from __future__ import annotations

import base64
from datetime import date, datetime, timedelta, timezone
from typing import Any
from uuid import UUID, uuid4, uuid5, NAMESPACE_URL

import psycopg

from . import ask as answers
from .clock import HybridClock
from .core import Core
from .errors import BadRequest, Conflict, NotFound
from .store import EXPENSE_FROM, INCOME_TO, Cards, Categories, Entries, Entity, Plans, Store, Words

CATEGORIES = {
    "expense": ["food", "groceries", "travel", "fuel", "shopping", "bills", "rent", "health", "entertainment",
                "education", "personal_care", "gifts", "emi", "insurance", "investment", "other"],
    "income": ["salary", "refund", "cashback", "interest", "income_other"],
}
WORDS_NS = uuid5(NAMESPACE_URL, "https://hisaab.app/words")


def word_id(word: str) -> UUID:
    """The same on every device: two phones teaching "bhaiya ki dukaan" write one row."""
    return uuid5(WORDS_NS, " ".join(word.lower().split()))


def user_today(conn: psycopg.Connection, user_id: UUID) -> date:
    tz = conn.execute("SELECT tz_minutes FROM users WHERE id = %s", (user_id,)).fetchone()["tz_minutes"]
    return (datetime.now(timezone.utc) + timedelta(minutes=tz)).date()


def fill_defaults(values: dict[str, Any]) -> dict[str, Any]:
    """An entry's "what" group, completed: money leaves / arrives at the bank unless said otherwise (UPI and cards
    are how most people pay), and an expense with no category is "other"."""
    v = dict(values)
    kind = v.get("kind")
    if kind in EXPENSE_FROM and not v.get("from_account"):
        v["from_account"] = "bank"
    if kind in INCOME_TO and not v.get("to_account"):
        v["to_account"] = "bank"
    if kind == "expense" and not v.get("category"):
        v["category"] = "other"
    if kind == "income" and not v.get("category"):
        v["category"] = "income_other"
    for k in ("category", "person", "from_account", "to_account"):
        v.setdefault(k, None)
    return v


class Ledger:
    def __init__(self, conn: psycopg.Connection, core: Core, clock: HybridClock):
        self.conn, self.core, self.clock = conn, core, clock
        self.entries, self.cards = Entries(core), Cards()
        self.words, self.plans, self.categories = Words(), Plans(), Categories()
        self.entities: dict[str, Entity] = {"entries": self.entries, "cards": self.cards, "words": self.words,
                                            "plans": self.plans, "categories": self.categories}
        self.store = Store(conn, self.entities)

    def _stamps(self, entity: Entity, values: dict[str, Any]) -> dict[str, str]:
        stamp = self.clock.tick()
        return {entity.group_of(c): stamp for c in values}

    # ---- entries

    def add_entry(self, user_id: UUID, values: dict[str, Any], entry_id: UUID | None = None) -> tuple[dict, bool]:
        """Creates an entry. Idempotent: sending the same id again with the same content returns the stored entry
        (a retried request after a dropped connection is not a second expense); different content is a conflict."""
        entry_id = entry_id or uuid4()
        values = fill_defaults(values)
        existing = self.store.get(self.entries, user_id, entry_id)
        if existing:
            same = all(_same(existing.get(k), v) for k, v in values.items())
            if not same:
                raise Conflict("An entry with this id already exists with different details", code="id_taken")
            return self.entries.public(existing), False
        applied = self.store.apply(self.entries, user_id, entry_id, values, self._stamps(self.entries, values))
        return self.entries.public(applied.row), True

    def add_plan(self, user_id: UUID, values: dict[str, Any], plan_id: UUID | None = None) -> tuple[dict, bool]:
        """Creates a plan (a bill or money owed, for the timeline). Idempotent by id, like add_entry."""
        plan_id = plan_id or uuid4()
        existing = self.store.get(self.plans, user_id, plan_id)
        if existing:
            if not all(_same(existing.get(k), v) for k, v in values.items()):
                raise Conflict("A plan with this id already exists with different details", code="id_taken")
            return self.plans.public(existing), False
        applied = self.store.apply(self.plans, user_id, plan_id, values, self._stamps(self.plans, values))
        return self.plans.public(applied.row), True

    def change_entry(self, user_id: UUID, entry_id: UUID, changes: dict[str, Any]) -> dict:
        current = self.store.get(self.entries, user_id, entry_id)
        if not current or current["deleted"]:
            raise NotFound("No such entry")
        # a group is written whole, so fill in the rest of a touched group from what is stored
        values: dict[str, Any] = {}
        for c in changes:
            for col in self.entries.groups[self.entries.group_of(c)]:
                values[col] = changes[col] if col in changes else current[col]
        if "kind" in changes or any(k in changes for k in ("from_account", "to_account", "category")):
            values = {**values, **{k: v for k, v in fill_defaults(values).items() if k in values}}
        return self.entries.public(self.store.apply(self.entries, user_id, entry_id, values,
                                                    self._stamps(self.entries, values)).row)

    def delete_entry(self, user_id: UUID, entry_id: UUID) -> None:
        current = self.store.get(self.entries, user_id, entry_id)
        if not current or current["deleted"]:
            raise NotFound("No such entry")
        self.store.apply(self.entries, user_id, entry_id, {"deleted": True}, self._stamps(self.entries, {"deleted": 1}))

    def list_entries(self, user_id: UUID, limit: int = 50, before: str | None = None) -> dict:
        """Newest first, keyset-paginated on (day, created_at, id): stable while entries are being added, and
        every page is one index range scan (no OFFSET re-reading skipped rows)."""
        limit = max(1, min(limit, 200))
        args: list[Any] = [user_id]
        where = ""
        if before:
            try:
                day, created, last = base64.urlsafe_b64decode(before.encode()).decode().split("|")
                args += [date.fromisoformat(day), datetime.fromisoformat(created), UUID(last)]
            except (ValueError, UnicodeDecodeError) as e:
                raise BadRequest("Bad page cursor") from e
            where = "AND (occurred_on, created_at, id) < (%s, %s, %s)"
        rows = self.conn.execute(
            f"""SELECT * FROM entries WHERE user_id = %s AND NOT deleted {where}
                ORDER BY occurred_on DESC, created_at DESC, id DESC LIMIT %s""", (*args, limit + 1)).fetchall()
        more = len(rows) > limit
        rows = rows[:limit]
        cursor = None
        if more:
            r = rows[-1]
            cursor = base64.urlsafe_b64encode(
                f"{r['occurred_on'].isoformat()}|{r['created_at'].isoformat()}|{r['id']}".encode()).decode()
        return {"entries": [self.entries.public(r) for r in rows], "next": cursor}

    def balances(self, user_id: UUID) -> dict:
        rows = self.conn.execute(
            "SELECT account, sum(paise)::bigint AS paise FROM postings WHERE user_id = %s GROUP BY account HAVING sum(paise) <> 0"
            " ORDER BY account", (user_id,)).fetchall()
        accounts = {r["account"]: r["paise"] for r in rows}
        assets = sum(p for a, p in accounts.items() if a.startswith("asset:"))
        owed = sum(p for a, p in accounts.items() if a.startswith("liability:"))
        return {"accounts": accounts, "assets_paise": assets, "liabilities_paise": -owed,
                "net_worth_paise": assets + owed, "balanced": sum(accounts.values()) == 0}

    # ---- the parser, with what the server knows about you

    def parse_context(self, user_id: UUID) -> dict[str, Any]:
        cards = self.conn.execute("SELECT id, name, aliases FROM cards WHERE user_id = %s AND NOT deleted",
                                  (user_id,)).fetchall()
        people = self.conn.execute(
            """SELECT person FROM entries WHERE user_id = %s AND person IS NOT NULL AND NOT deleted
               GROUP BY person ORDER BY max(occurred_on) DESC LIMIT 100""", (user_id,)).fetchall()
        words = self.conn.execute("SELECT word, category FROM words WHERE user_id = %s AND NOT deleted",
                                  (user_id,)).fetchall()
        known = {w["word"]: w["category"] for w in words}
        for c in self.conn.execute("SELECT id, kind, builtin, words FROM categories WHERE user_id = %s AND NOT deleted "
                                   "AND NOT hidden", (user_id,)).fetchall():
            for w in c["words"]:  # a word you gave a category beats one learned from a correction
                known[w] = Categories.category_id(c)
        return {"today": user_today(self.conn, user_id).isoformat(),
                "cards": [{"id": str(c["id"]), "name": c["name"], "aliases": c["aliases"]} for c in cards],
                "people": [p["person"] for p in people],
                "words": known}

    def parse(self, user_id: UUID, text: str) -> list[dict[str, Any]]:
        return self.core.parse(text, self.parse_context(user_id))

    def ask(self, user_id: UUID, text: str, lang: str | None = None) -> dict[str, Any]:
        """A question about the books: what the core read it as, the computed result, and one sentence to speak."""
        context = self.parse_context(user_id)
        query = self.core.ask(text, context)
        result = answers.run(self.conn, self.core, user_id, query, date.fromisoformat(context["today"]))
        if lang is None:
            lang = self.conn.execute("SELECT lang FROM users WHERE id = %s", (user_id,)).fetchone()["lang"]
        names = answers.category_names(self.conn, user_id)
        return {"query": query, "result": result, "say": answers.say(query, result, lang, names)}

    # ---- cards and words

    def save_card(self, user_id: UUID, values: dict[str, Any], card_id: UUID | None = None) -> dict:
        card_id = card_id or uuid4()
        current = self.store.get(self.cards, user_id, card_id)
        if current:  # complete touched groups from what is stored
            values = {col: values.get(col, current[col]) for c in values for col in self.cards.groups[self.cards.group_of(c)]}
        else:
            values = {"name": values.get("name"), "aliases": values.get("aliases") or [],
                      "bill_day": values.get("bill_day"), "due_day": values.get("due_day"),
                      "limit_paise": values.get("limit_paise")}
        return self.cards.public(self.store.apply(self.cards, user_id, card_id, values, self._stamps(self.cards, values)).row)

    def list_cards(self, user_id: UUID) -> list[dict]:
        rows = self.conn.execute("SELECT * FROM cards WHERE user_id = %s AND NOT deleted ORDER BY name", (user_id,)).fetchall()
        return [self.cards.public(r) for r in rows]

    def delete_card(self, user_id: UUID, card_id: UUID) -> None:
        if not self.store.get(self.cards, user_id, card_id):
            raise NotFound("No such card")
        self.store.apply(self.cards, user_id, card_id, {"deleted": True}, self._stamps(self.cards, {"deleted": 1}))

    def teach_word(self, user_id: UUID, word: str, category: str) -> dict:
        word = " ".join((word or "").split())
        values = {"word": word, "category": category, "deleted": False}
        return self.words.public(self.store.apply(self.words, user_id, word_id(word), values,
                                                  self._stamps(self.words, values)).row)


def _same(a: Any, b: Any) -> bool:
    if isinstance(a, date) and isinstance(b, str):
        return a.isoformat() == b
    if isinstance(a, UUID):
        return str(a) == str(b)
    return a == b

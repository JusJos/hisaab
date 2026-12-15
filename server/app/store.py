"""Every write to synced data goes through one place: Store.apply. The REST API, the quick-add key and offline
sync all use it, so the rules below hold no matter where a change comes from.

Conflicts are settled per field group, last writer wins by hybrid logical clock (see clock.py). Fields that
only make sense together form one group with one clock: an entry's kind, category, person and accounts are
always written together, so merging two devices' edits can never produce "income in the food category" or
"a loan to nobody". Amount, date and note are separate groups: one phone fixing the amount and another
fixing the date both survive.

Each change bumps the user's change counter (users.seq) with an UPDATE that row-locks the user until commit.
That makes one user's writes commit in counter order, so a device that has seen change N has seen everything
before N. A global sequence would not: transaction 11 can commit before transaction 10, and a device reading
in between would skip 10 forever.
"""
from __future__ import annotations

from abc import ABC, abstractmethod
from dataclasses import dataclass
from datetime import date
import re
from typing import Any
from uuid import UUID

import psycopg
from psycopg.types.json import Jsonb

from . import clock as hlc
from .core import Core
from .errors import BadRequest, NotFound

N = (str, type(None))
BUILTIN_INCOME = {"food": False, "groceries": False, "travel": False, "fuel": False, "shopping": False,
                  "bills": False, "rent": False, "health": False, "entertainment": False, "education": False,
                  "personal_care": False, "gifts": False, "emi": False, "insurance": False, "investment": False,
                  "other": False, "salary": True, "refund": True, "cashback": True, "interest": True,
                  "income_other": True}  # the C++ core's kCategories
def builtin_row_id(builtin: str) -> str:
    """The one row that changes a built-in (app/src/lib/categories.ts has the same): its place in the list."""
    return f"b0000000-0000-4000-8000-{list(BUILTIN_INCOME).index(builtin) + 1:012d}"


_OWN = re.compile(r"[ei]:[A-Za-z0-9_-]{1,64}")


def category_income(cid: Any) -> bool | None:
    """Is this a category id, and does it earn? The core's rule (lexicon.cpp): a built-in id, or \"e:<key>\" /
    \"i:<key>\" for the user's own. None: not a category."""
    if not isinstance(cid, str):
        return None
    if cid in BUILTIN_INCOME:
        return BUILTIN_INCOME[cid]
    return cid[0] == "i" if _OWN.fullmatch(cid) else None

EXPENSE_FROM = {"expense", "lend", "repay"}  # kinds where money leaves one of your accounts
INCOME_TO = {"income", "borrow", "collect"}


class Entity(ABC):
    """A kind of synced row (Template Method: Store.apply is the algorithm, entities fill in the rules)."""

    table: str
    groups: dict[str, tuple[str, ...]]
    defaults: dict[str, Any] = {}  # a new row's value for a NOT NULL column whose group wasn't sent
    types: dict[str, tuple[type, ...]] = {}  # what each column accepts (None allowed if type(None) listed)

    def check_types(self, values: dict[str, Any]) -> None:
        for c, v in values.items():
            allowed = self.types.get(c)
            if allowed is None:
                self.group_of(c)  # raises for an unknown column
                continue
            if not isinstance(v, allowed) or (isinstance(v, bool) and bool not in allowed):
                raise BadRequest(f"'{c}' has the wrong type", code="bad_field")

    @property
    def columns(self) -> tuple[str, ...]:
        return tuple(c for cols in self.groups.values() for c in cols)

    def group_of(self, column: str) -> str:
        for g, cols in self.groups.items():
            if column in cols:
                return g
        raise BadRequest(f"unknown field '{column}'", code="bad_field")

    @abstractmethod
    def validate(self, row: dict[str, Any]) -> None:
        """Raise BadRequest if the merged row is not valid as a whole."""

    def after_write(self, conn: psycopg.Connection, user_id: UUID, row: dict[str, Any]) -> None:
        """Keep derived data in step (entries rebuild their postings)."""

    def public(self, row: dict[str, Any]) -> dict[str, Any]:
        out = {"id": str(row["id"]), **{c: row.get(c) for c in self.columns}, "seq": row["seq"]}
        for k, v in out.items():
            if isinstance(v, date):
                out[k] = v.isoformat()
            elif isinstance(v, UUID):
                out[k] = str(v)
        return out

    def wire(self, row: dict[str, Any]) -> dict[str, Any]:
        """A row as sync sends it: with its clocks, so the phone can merge it."""
        return {**self.public(row), "clock": row["clock"]}


class Entries(Entity):
    table = "entries"
    groups = {
        "what": ("kind", "category", "person", "from_account", "to_account"),
        "amount": ("amount_paise",),
        "date": ("occurred_on",),
        "note": ("note",),
        "said": ("said",),
        "deleted": ("deleted",),
    }
    defaults = {"note": "", "said": ""}
    types = {"kind": (str,), "category": N, "person": N, "from_account": N, "to_account": N, "amount_paise": (int,),
             "occurred_on": (str, date), "note": (str,), "said": (str,), "deleted": (bool,)}

    def __init__(self, core: Core):
        self.core = core

    @staticmethod
    def core_entry(row: dict[str, Any]) -> dict[str, Any]:
        when = row.get("occurred_on")
        return {"kind": row.get("kind"), "amount_paise": row.get("amount_paise"),
                "date": when.isoformat() if isinstance(when, date) else when, "category": row.get("category"),
                "person": row.get("person") or "", "from": row.get("from_account"), "to": row.get("to_account")}

    def validate(self, row: dict[str, Any]) -> None:
        if row.get("amount_paise") is None or row.get("occurred_on") is None or not row.get("kind"):
            raise BadRequest("An entry needs a kind, an amount and a date", code="incomplete")
        self.core.postings(self.core_entry(row))  # the C++ factory is the single definition of a valid entry
        for acc in (row.get("from_account"), row.get("to_account")):
            if acc and acc.startswith(("card:", "bank:")) and not _uuid_or_none(acc[5:]):
                raise BadRequest("A card or bank account is named by its id", code="invalid_entry")
        if len(row.get("note") or "") > 200 or len(row.get("said") or "") > 2000:
            raise BadRequest("Too long", code="too_long")

    def after_write(self, conn: psycopg.Connection, user_id: UUID, row: dict[str, Any]) -> None:
        conn.execute("DELETE FROM postings WHERE user_id = %s AND entry_id = %s", (user_id, row["id"]))
        if row.get("deleted"):
            return
        with conn.cursor() as cur:
            cur.executemany(
                "INSERT INTO postings (user_id, entry_id, account, paise, occurred_on) VALUES (%s, %s, %s, %s, %s)",
                [(user_id, row["id"], p["account"], p["paise"], row["occurred_on"])
                 for p in self.core.postings(self.core_entry(row))])

    def public(self, row: dict[str, Any]) -> dict[str, Any]:
        out = super().public(row)
        out["deleted"] = bool(row.get("deleted"))
        return out

    def wire(self, row: dict[str, Any]) -> dict[str, Any]:
        return {**super().wire(row), "created_at": row["created_at"].isoformat()}


class Cards(Entity):
    table = "cards"
    groups = {"name": ("name",), "aliases": ("aliases",), "days": ("bill_day", "due_day"),
              "limit": ("limit_paise",), "deleted": ("deleted",)}
    defaults = {"aliases": []}
    types = {"name": (str,), "aliases": (list,), "bill_day": (int, type(None)), "due_day": (int, type(None)),
             "limit_paise": (int, type(None)), "deleted": (bool,)}

    def validate(self, row: dict[str, Any]) -> None:
        name = row.get("name")
        if not isinstance(name, str) or not 1 <= len(name.strip()) <= 60:
            raise BadRequest("A card needs a name (up to 60 letters)", code="bad_card")
        aliases = row.get("aliases") or []
        if not isinstance(aliases, list) or len(aliases) > 10 or any(not isinstance(a, str) or len(a) > 40 for a in aliases):
            raise BadRequest("Up to 10 short nicknames", code="bad_card")
        for key in ("bill_day", "due_day"):
            if row.get(key) is not None and not (isinstance(row[key], int) and 1 <= row[key] <= 31):
                raise BadRequest(f"{key} is a day of the month (1-31)", code="bad_card")
        if row.get("limit_paise") is not None and not (isinstance(row["limit_paise"], int) and row["limit_paise"] > 0):
            raise BadRequest("The limit must be a positive amount", code="bad_card")


class Words(Entity):
    table = "words"
    groups = {"word": ("word",), "category": ("category",), "deleted": ("deleted",)}

    types = {"word": (str,), "category": (str,), "deleted": (bool,)}

    def validate(self, row: dict[str, Any]) -> None:
        if not isinstance(row.get("word"), str) or not 1 <= len(row["word"].strip()) <= 60:
            raise BadRequest("A word is 1-60 letters", code="bad_word")
        if category_income(row.get("category")) is None:
            raise BadRequest("Unknown category", code="bad_word")


class Categories(Entity):
    """Your categories (see schema.sql). Two levels: a top category (built-in or yours) and its sub-categories."""
    table = "categories"
    groups = {"what": ("kind", "builtin"), "name": ("name",), "icon": ("icon",), "parent": ("parent",),
              "words": ("words",), "hidden": ("hidden",), "deleted": ("deleted",)}
    defaults = {"name": "", "icon": "", "words": [], "hidden": False}
    types = {"kind": (str,), "builtin": N, "name": (str,), "icon": (str,), "parent": N, "words": (list,),
             "hidden": (bool,), "deleted": (bool,)}

    @staticmethod
    def category_id(row: dict[str, Any]) -> str:
        """What entries call it: the built-in's id, or e:/i: and the row id."""
        return row["builtin"] or f"{'i' if row['kind'] == 'income' else 'e'}:{row['id']}"

    def validate(self, row: dict[str, Any]) -> None:
        kind, builtin = row.get("kind"), row.get("builtin")
        if kind not in ("expense", "income"):
            raise BadRequest("A category spends or earns", code="bad_category")
        if builtin is not None and BUILTIN_INCOME.get(builtin) != (kind == "income"):
            raise BadRequest("Unknown built-in category", code="bad_category")
        if builtin is not None and str(row["id"]) != builtin_row_id(builtin):
            raise BadRequest("A built-in category has one row, with its own id", code="bad_category")
        name = row.get("name") or ""
        if len(name) > 40 or (builtin is None and not name.strip()):
            raise BadRequest("A category needs a name (up to 40 letters)", code="bad_category")
        if len(row.get("icon") or "") > 16:
            raise BadRequest("One emoji is enough", code="bad_category")
        parent = row.get("parent")
        if parent is not None:
            if builtin is not None:
                raise BadRequest("A built-in category stays at the top", code="bad_category")
            if category_income(parent) != (kind == "income") or parent == self.category_id(row):
                raise BadRequest("A sub-category goes under a category of the same kind", code="bad_category")
        words = row.get("words") or []
        if not isinstance(words, list) or len(words) > 30 or any(
                not isinstance(w, str) or not 1 <= len(w.strip()) <= 40 for w in words):
            raise BadRequest("Up to 30 words, each up to 40 letters", code="bad_category")


def merge(entity: Entity, current: dict[str, Any] | None, values: dict[str, Any],
          stamps: dict[str, str]) -> tuple[dict[str, Any], dict[str, str], bool]:
    """The merge rule, as a pure function (the phone runs the same one; shared/merge-cases.json tests both):
    a group is taken whole if its stamp is newer than the stored one, else ignored."""
    row = dict(current) if current else {"deleted": False, **entity.defaults}
    clocks: dict[str, str] = dict(current["clock"]) if current else {}
    changed = False
    for g, cols in entity.groups.items():
        if not any(c in values for c in cols) or stamps[g] <= clocks.get(g, hlc.ZERO):
            continue
        for c in cols:  # a group is written whole: columns not sent are cleared
            row[c] = values.get(c, entity.defaults.get(c))
        row["deleted"] = bool(row.get("deleted"))
        clocks[g] = stamps[g]
        changed = True
    row.pop("clock", None)
    return row, clocks, changed


def _uuid_or_none(v: Any) -> bool:
    if v is None:
        return True
    try:
        UUID(str(v))
        return True
    except ValueError:
        return False


def _date_or_none(v: Any) -> bool:
    if v is None or isinstance(v, date):
        return True
    try:
        date.fromisoformat(v)
        return len(v) == 10
    except (TypeError, ValueError):
        return False


class Plans(Entity):
    """Something to pay or receive on a day: a bill, a card's due date, money owed either way."""

    table = "plans"
    groups = {
        "what": ("kind", "title", "category", "person", "card_id"),
        "amount": ("amount_paise",),
        "due": ("due_on", "repeat"),
        "done": ("done_on", "entry_id"),
        "deleted": ("deleted",),
    }
    defaults = {"title": "", "repeat": "none"}
    types = {"kind": (str,), "title": (str,), "category": N, "person": N, "card_id": N, "amount_paise": (int, type(None)),
             "due_on": (str, date), "repeat": (str,), "done_on": (str, date, type(None)), "entry_id": N, "deleted": (bool,)}

    def validate(self, row: dict[str, Any]) -> None:
        if row.get("kind") not in ("pay", "receive"):
            raise BadRequest("A plan is something to pay or to receive", code="bad_plan")
        if not row.get("due_on") or not _date_or_none(row["due_on"]) or not _date_or_none(row.get("done_on")):
            raise BadRequest("A plan needs a date (YYYY-MM-DD)", code="bad_plan")
        if row.get("repeat") not in ("none", "monthly"):
            raise BadRequest("repeat is 'none' or 'monthly'", code="bad_plan")
        amount = row.get("amount_paise")
        if amount is not None and not 0 < amount <= 10**12:
            raise BadRequest("The amount must be positive", code="bad_plan")
        if len(row.get("title") or "") > 80 or len(row.get("person") or "") > 60:
            raise BadRequest("Too long", code="too_long")
        if row.get("category") is not None and category_income(row["category"]) is None:
            raise BadRequest("Unknown category", code="bad_plan")
        if not _uuid_or_none(row.get("card_id")) or not _uuid_or_none(row.get("entry_id")):
            raise BadRequest("Bad id", code="bad_plan")
        if not (row.get("title") or row.get("person") or row.get("card_id")):
            raise BadRequest("Say what it is for", code="bad_plan")


@dataclass
class Applied:
    row: dict[str, Any]
    changed: bool


class Store:
    def __init__(self, conn: psycopg.Connection, entities: dict[str, Entity]):
        self.conn, self.entities = conn, entities

    def get(self, entity: Entity, user_id: UUID, row_id: UUID, lock: bool = False) -> dict[str, Any] | None:
        return self.conn.execute(
            f"SELECT * FROM {entity.table} WHERE user_id = %s AND id = %s{' FOR UPDATE' if lock else ''}",
            (user_id, row_id)).fetchone()

    def apply(self, entity: Entity, user_id: UUID, row_id: UUID, values: dict[str, Any],
              stamps: dict[str, str]) -> Applied:
        """Merges values into the row: a group is taken only if its stamp is newer than the stored one.

        Applying the same change twice is a no-op (same stamps are not newer), which is what makes retried
        uploads safe. Raises BadRequest if the merged row would be invalid; nothing is written then.
        """
        entity.check_types(values)
        for column in values:
            g = entity.group_of(column)
            if g not in stamps or not hlc.valid(stamps[g]):
                raise BadRequest(f"'{column}' needs a valid clock for group '{g}'", code="bad_clock")
        current = self.get(entity, user_id, row_id, lock=True)
        row, clocks, changed = merge(entity, current, values, stamps)
        row["id"] = row_id
        if current is None and (not changed or row.get("deleted")):
            raise NotFound("Nothing to change", code="no_row")
        if not changed:
            return Applied(current, False)
        if not row.get("deleted"):
            entity.validate(row)
        seq = self.conn.execute("UPDATE users SET seq = seq + 1 WHERE id = %s RETURNING seq", (user_id,)).fetchone()["seq"]
        cols = entity.columns
        values_sql = [row.get(c) for c in cols]
        self.conn.execute(
            f"""INSERT INTO {entity.table} (user_id, id, {', '.join(cols)}, clock, seq)
                VALUES (%s, %s, {', '.join(['%s'] * len(cols))}, %s, %s)
                ON CONFLICT (user_id, id) DO UPDATE SET {', '.join(f'{c} = EXCLUDED.{c}' for c in cols)},
                    clock = EXCLUDED.clock, seq = EXCLUDED.seq""",
            (user_id, row_id, *values_sql, Jsonb(clocks), seq))
        row = self.get(entity, user_id, row_id)
        entity.after_write(self.conn, user_id, row)
        return Applied(row, True)

    def changed_since(self, entity: Entity, user_id: UUID, after: int, limit: int) -> list[dict[str, Any]]:
        return self.conn.execute(
            f"SELECT * FROM {entity.table} WHERE user_id = %s AND seq > %s ORDER BY seq LIMIT %s",
            (user_id, after, limit)).fetchall()

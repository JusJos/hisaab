"""Offline sync: one request sends the phone's pending changes and receives everything that changed since its
cursor.

* Push: each change is (entity, row id, values, a clock stamp per field group). It goes through Store.apply,
  the same path as every other write, inside its own savepoint: one bad change is refused without losing the
  rest. A refused change is answered with the server's current row, so the phone can put it back.
* Idempotent by construction: re-sending a change carries the same stamps, which are not newer than the stored
  ones, so it changes nothing. A phone that lost the reply just sends again.
* Pull: rows of every synced table with seq > cursor, in seq order. seq is the user's own change counter,
  bumped under a row lock, so changes commit in counter order and a cursor never skips one.
"""
from __future__ import annotations

from typing import Any, Literal
from uuid import UUID

import psycopg
from pydantic import BaseModel, Field

from . import clock as hlc
from .errors import AppError
from .money import Ledger

MAX_OPS = 500
PAGE = 500


class Op(BaseModel):
    op: UUID
    entity: Literal["entries", "cards", "words", "plans", "categories"]
    id: UUID
    values: dict[str, Any] = Field(max_length=20)
    stamps: dict[str, str] = Field(max_length=10)


class SyncIn(BaseModel):
    cursor: int = Field(0, ge=0)
    ops: list[Op] = Field(default_factory=list, max_length=MAX_OPS)


def push(ledger: Ledger, user_id: UUID, ops: list[Op]) -> list[dict[str, Any]]:
    results = []
    for op in ops:
        entity = ledger.entities[op.entity]
        out: dict[str, Any] = {"op": str(op.op), "entity": op.entity, "id": str(op.id)}
        try:
            with ledger.conn.transaction():  # a savepoint: a refused change rolls back alone
                for stamp in op.stamps.values():
                    if hlc.valid(stamp):
                        ledger.clock.observe(stamp)
                ledger.store.apply(entity, user_id, op.id, op.values, op.stamps)
            out["ok"] = True
        except (AppError, psycopg.errors.DataError, psycopg.errors.IntegrityError) as e:
            row = ledger.store.get(entity, user_id, op.id)
            out.update(ok=False, error=getattr(e, "code", "invalid"), message=getattr(e, "message", "Not valid"),
                       row=entity.wire(row) if row else None)
        results.append(out)
    return results


def pull(ledger: Ledger, user_id: UUID, after: int, limit: int | None = None) -> dict[str, Any]:
    limit = limit or PAGE
    top = ledger.conn.execute("SELECT seq FROM users WHERE id = %s", (user_id,)).fetchone()["seq"]
    if after > top:  # the phone has a cursor from a database that no longer exists: start over
        after = 0
    found: list[tuple[int, str, dict[str, Any]]] = []
    for name, entity in ledger.entities.items():
        found += [(r["seq"], name, r) for r in ledger.store.changed_since(entity, user_id, after, limit + 1)]
    found.sort(key=lambda t: t[0])
    more = len(found) > limit
    found = found[:limit]
    changes: dict[str, list[dict[str, Any]]] = {}
    for _, name, row in found:
        changes.setdefault(name, []).append(ledger.entities[name].wire(row))
    return {"changes": changes, "cursor": found[-1][0] if found else after, "more": more}


def sync(ledger: Ledger, user_id: UUID, body: SyncIn) -> dict[str, Any]:
    results = push(ledger, user_id, body.ops)
    return {"results": results, **pull(ledger, user_id, body.cursor)}

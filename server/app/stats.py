"""Usage stats for whoever runs the server: counts only, never anyone's entries, names or numbers.

python -m app.stats            (from server/, with the same HISAAB_* environment as the server)

The ones that say whether Hisaab works:
* active users (a device seen in the last 7 / 30 days) and entries per active user per week: is it used?
* corrections per 100 entries (categories changed by hand, which teach a word): how often the parser was wrong.
* share added through Siri or the API (written with the server's clock) vs typed on the phone.
"""
from __future__ import annotations

import json
from typing import Any

import psycopg


def usage(conn: psycopg.Connection) -> dict[str, Any]:
    one = lambda sql: conn.execute(sql).fetchone()  # noqa: E731
    users = one("""SELECT count(*) AS users,
                          count(*) FILTER (WHERE id IN (SELECT user_id FROM devices WHERE last_seen > now() - interval '7 days')) AS active_7d,
                          count(*) FILTER (WHERE id IN (SELECT user_id FROM devices WHERE last_seen > now() - interval '30 days')) AS active_30d
                   FROM users""")
    entries = one("""SELECT count(*) AS entries,
                            count(*) FILTER (WHERE created_at > now() - interval '7 days') AS entries_7d,
                            count(*) FILTER (WHERE clock->>'amount' LIKE '%%-server') AS from_server
                     FROM entries WHERE NOT deleted""")
    words = one("SELECT count(*) AS n FROM words WHERE NOT deleted")["n"]
    kinds = conn.execute("""SELECT kind, count(*) AS n FROM entries WHERE NOT deleted GROUP BY kind ORDER BY n DESC""").fetchall()
    other = one("SELECT count(*) AS n FROM entries WHERE NOT deleted AND category IN ('other', 'income_other')")["n"]
    plans = one("SELECT count(*) FILTER (WHERE done_on IS NULL) AS open, count(*) FILTER (WHERE done_on IS NOT NULL) AS done "
                "FROM plans WHERE NOT deleted")
    keys = one("SELECT count(*) AS n FROM sessions WHERE scope = 'add' AND expires_at > now()")["n"]
    push = one("SELECT count(DISTINCT user_id) AS n FROM push_subscriptions")["n"]

    def per(a: int, b: int, scale: int = 100) -> float | None:
        return round(a * scale / b, 1) if b else None

    return {
        "users": users["users"], "active_7d": users["active_7d"], "active_30d": users["active_30d"],
        "entries": entries["entries"], "entries_7d": entries["entries_7d"],
        "entries_per_active_user_week": per(entries["entries_7d"], users["active_7d"], 1),
        "by_kind": {r["kind"]: r["n"] for r in kinds},
        "corrections_per_100_entries": per(words, entries["entries"]),
        "uncategorised_per_100_entries": per(other, entries["entries"]),
        "from_siri_or_api_percent": per(entries["from_server"], entries["entries"]),
        "plans_open": plans["open"], "plans_done": plans["done"],
        "siri_keys": keys, "users_with_reminders": push,
    }


if __name__ == "__main__":
    from .config import Settings
    from .db import Database

    db = Database(Settings.from_env().database_url)
    db.open(apply_schema=False)
    try:
        with db.tx() as conn:
            print(json.dumps(usage(conn), indent=2))
    finally:
        db.close()

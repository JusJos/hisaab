"""Answers to questions on the server, for Siri and anything else without the phone's database. The C++ core
reads the question into a query (the same code the phone runs as WebAssembly); this runs it as SQL over the
user's entries and postings in PostgreSQL. app/src/lib/ask.ts does the same on the phone over SQLite, and
shared/ask-cases.json checks that both give the same numbers for the same books."""
from __future__ import annotations

from datetime import date, timedelta
from typing import Any
from uuid import UUID

import psycopg

from .core import Core
from .store import Categories
from .reminders import next_day_of_month


def _month_end(d: date) -> date:
    return (date(d.year + (d.month == 12), d.month % 12 + 1, 1)) - timedelta(days=1)


def _account_where(q: dict[str, Any], params: list[Any]) -> str:
    a = q.get("account")
    if not a:
        return ""
    if a["kind"] == "cash":
        return " AND e.from_account = 'cash'"
    if a["kind"] == "card":
        if a.get("card_id"):
            params.append(f"card:{a['card_id']}")
            return " AND e.from_account = %s"
        return " AND e.from_account LIKE 'card%%'"
    return " AND (e.from_account = 'bank' OR e.from_account LIKE 'bank:%%')"


CATEGORY = {  # the built-in names, English and Hindi
    "food": ("Food", "खाना"), "groceries": ("Groceries", "राशन"), "travel": ("Travel", "सफ़र"), "fuel": ("Fuel", "पेट्रोल"),
    "shopping": ("Shopping", "ख़रीदारी"), "bills": ("Bills", "बिल"), "rent": ("Rent", "किराया"), "health": ("Health", "सेहत"),
    "entertainment": ("Fun", "मनोरंजन"), "education": ("Education", "पढ़ाई"), "personal_care": ("Personal care", "देखभाल"),
    "gifts": ("Gifts", "तोहफ़े"), "emi": ("EMI", "EMI"), "insurance": ("Insurance", "बीमा"), "investment": ("Investment", "निवेश"),
    "other": ("Other", "अन्य"), "salary": ("Salary", "तनख़्वाह"), "refund": ("Refund", "रिफ़ंड"), "cashback": ("Cashback", "कैशबैक"),
    "interest": ("Interest", "ब्याज"), "income_other": ("Other income", "अन्य आमदनी"),
}

def category_names(conn: psycopg.Connection, user_id: UUID) -> dict[str, tuple[str, str]]:
    """What to call each category: the built-in names, then your own (and your renames of built-ins)."""
    names = dict(CATEGORY)
    for r in conn.execute("SELECT id, kind, builtin, name FROM categories WHERE user_id = %s AND name <> ''",
                          (user_id,)).fetchall():
        names[Categories.category_id(r)] = (r["name"], r["name"])
    return names


def hidden_categories(conn: psycopg.Connection, user_id: UUID) -> set[str]:
    """Categories you hid, and the ones under them: the parser's pick of one is dropped."""
    rows = conn.execute("SELECT id, kind, builtin, parent, hidden FROM categories WHERE user_id = %s AND NOT deleted",
                        (user_id,)).fetchall()
    hidden = {Categories.category_id(r) for r in rows if r["hidden"]}
    return hidden | {Categories.category_id(r) for r in rows if r["parent"] in hidden}


def category_tree(conn: psycopg.Connection, user_id: UUID) -> dict[str, str]:
    """Each of your sub-categories → its parent (deleted ones too: their old entries still roll up)."""
    rows = conn.execute("SELECT id, kind, builtin, parent FROM categories WHERE user_id = %s AND parent IS NOT NULL",
                        (user_id,)).fetchall()
    return {Categories.category_id(r): r["parent"] for r in rows}


def family(category: str, tree: dict[str, str]) -> list[str]:
    """A category and everything under it: Food is food, Zomato and Swiggy."""
    out, todo = [category], [category]
    while todo:
        parent = todo.pop()
        for child, p in tree.items():
            if p == parent and child not in out:
                out.append(child)
                todo.append(child)
    return sorted(out)


def roll_up(top: list[list[Any]], tree: dict[str, str]) -> list[list[Any]]:
    """Totals per top category: Zomato's money counts under Food."""
    sums: dict[str, int] = {}
    for category, paise in top:
        root, hops = category, 0
        while root in tree and hops < 4:
            root, hops = tree[root], hops + 1
        sums[root] = sums.get(root, 0) + paise
    return [[c, p] for c, p in sorted(sums.items(), key=lambda cp: (-cp[1], cp[0]))]


def _flow(conn: psycopg.Connection, user_id: UUID, q: dict[str, Any], start: str, end: str, side: str,
          tree: dict[str, str]) -> dict:
    """Money out (or in) over the days, with the query's filters."""
    if q.get("person"):
        kinds = ("expense", "lend", "repay") if side == "expense" else ("income", "borrow", "collect")
        r = conn.execute(
            """SELECT coalesce(sum(amount_paise), 0)::bigint AS paise, count(*) AS n FROM entries e
               WHERE e.user_id = %s AND NOT e.deleted AND e.occurred_on BETWEEN %s AND %s
                 AND lower(e.person) = lower(%s) AND e.kind = ANY(%s)""",
            (user_id, start, end, q["person"], list(kinds))).fetchone()
        return {"paise": r["paise"], "count": r["n"], "top": []}
    params: list[Any] = [user_id, f"{side}:%", start, end]
    where = ""
    if q.get("category"):
        where += " AND e.category = ANY(%s)"
        params.append(family(q["category"], tree))
    where += _account_where(q, params)
    sign = "p.paise" if side == "expense" else "-p.paise"
    rows = conn.execute(
        f"""SELECT p.account, sum({sign})::bigint AS paise, count(DISTINCT e.id) AS n
            FROM postings p JOIN entries e ON e.user_id = p.user_id AND e.id = p.entry_id
            WHERE p.user_id = %s AND p.account LIKE %s AND NOT e.deleted AND e.occurred_on BETWEEN %s AND %s {where}
            GROUP BY p.account ORDER BY paise DESC, p.account""", params).fetchall()
    return {"paise": sum(r["paise"] for r in rows), "count": sum(r["n"] for r in rows),
            "top": [[r["account"][len(side) + 1:], r["paise"]] for r in rows]}


def _balances(conn: psycopg.Connection, user_id: UUID) -> dict[str, int]:
    rows = conn.execute("""SELECT account, sum(paise)::bigint AS paise FROM postings WHERE user_id = %s
                           GROUP BY account HAVING sum(paise) <> 0""", (user_id,)).fetchall()
    return {r["account"]: r["paise"] for r in rows}


def upcoming(conn: psycopg.Connection, user_id: UUID, balances: dict[str, int], today: date,
             horizon_days: int = 60) -> list[dict[str, Any]]:
    """Open plans and card dues, soonest first (the same rules as the phone's timeline, app/src/lib/plans.ts)."""
    until = today + timedelta(days=horizon_days)
    plans = conn.execute(
        """SELECT p.id, p.kind, p.title, p.person, p.card_id, p.amount_paise, p.due_on, c.name AS card_name
           FROM plans p LEFT JOIN cards c ON c.user_id = p.user_id AND c.id = p.card_id AND NOT c.deleted
           WHERE p.user_id = %s AND NOT p.deleted AND p.done_on IS NULL AND p.due_on IS NOT NULL""",
        (user_id,)).fetchall()
    items, planned = [], set()
    for p in plans:
        if p["due_on"] > until:
            continue
        if p["card_id"]:
            planned.add(p["card_id"])
        items.append({"kind": p["kind"], "title": p["title"] or p["card_name"] or p["person"] or "",
                      "amount_paise": p["amount_paise"], "due_on": p["due_on"], "overdue": p["due_on"] < today})
    cards = conn.execute("SELECT id, name, due_day FROM cards WHERE user_id = %s AND NOT deleted", (user_id,)).fetchall()
    for c in cards:
        owed = max(0, -balances.get(f"liability:card:{c['id']}", 0))
        if not c["due_day"] or owed <= 0 or c["id"] in planned:
            continue
        items.append({"kind": "pay", "title": c["name"], "amount_paise": owed,
                      "due_on": next_day_of_month(today, c["due_day"]), "overdue": False})
    return sorted(items, key=lambda i: (i["due_on"], i["title"]))


def safe_to_spend(balances: dict[str, int], items: list[dict[str, Any]], today: date) -> int:
    """Bank and cash, minus what is due to be paid before the month ends (expected income is not counted)."""
    until = _month_end(today)
    liquid = sum(p for a, p in balances.items() if a in ("asset:bank", "asset:cash") or a.startswith("asset:bank:"))
    committed = sum(i["amount_paise"] for i in items if i["kind"] == "pay" and i["due_on"] <= until and i["amount_paise"])
    return liquid - committed


def run(conn: psycopg.Connection, core: Core, user_id: UUID, q: dict[str, Any], today: date) -> dict[str, Any]:
    kind = q["kind"]
    tree = category_tree(conn, user_id)
    if kind in ("spent", "list"):
        return {"kind": kind, **_flow(conn, user_id, q, q["from"], q["to"], "expense", tree)}
    if kind == "earned":
        return {"kind": kind, **_flow(conn, user_id, q, q["from"], q["to"], "income", tree)}
    if kind == "average":
        f = _flow(conn, user_id, q, q["from"], q["to"], "expense", tree)
        days = (date.fromisoformat(q["to"]) - date.fromisoformat(q["from"])).days + 1
        return {"kind": kind, "paise": f["paise"], "per_day": round(f["paise"] / days), "days": days}
    if kind == "top":
        f = _flow(conn, user_id, q, q["from"], q["to"], "expense", tree)
        top = f["top"] if q.get("category") else roll_up(f["top"], tree)  # within Food: Zomato vs Swiggy
        return {"kind": kind, "top": top, "paise": f["paise"]}
    if kind == "compare":
        now = _flow(conn, user_id, q, q["from"], q["to"], "expense", tree)
        before = _flow(conn, user_id, q, q["compare_from"], q["compare_to"], "expense", tree)
        return {"kind": kind, "paise": now["paise"], "previous_paise": before["paise"]}

    balances = _balances(conn, user_id)
    if kind == "balance":
        def pick(test) -> int:
            return sum(p for a, p in balances.items() if test(a))
        a = q.get("account")
        if not a:
            paise = pick(lambda x: x.startswith(("asset:", "liability:")))
        elif a["kind"] == "cash":
            paise = pick(lambda x: x == "asset:cash")
        elif a["kind"] == "card":
            paise = (balances.get(f"liability:card:{a['card_id']}", 0) if a.get("card_id")
                     else pick(lambda x: x.startswith("liability:card")))
        else:
            paise = pick(lambda x: x == "asset:bank" or x.startswith("asset:bank:"))
        return {"kind": kind, "paise": paise, "accounts": balances}
    if kind == "due":
        start, end = date.fromisoformat(q["from"]), date.fromisoformat(q["to"])
        items = [i for i in upcoming(conn, user_id, balances, today, 400)
                 if i["kind"] == "pay" and start <= i["due_on"] <= end]
        return {"kind": kind, "paise": sum(i["amount_paise"] or 0 for i in items), "count": len(items),
                "items": [{**i, "due_on": i["due_on"].isoformat()} for i in items]}
    if kind == "owed":
        net: dict[str, int] = {}  # one line per person: lent 2000 and borrowed 3000 is "you owe 1000"
        for a, p in balances.items():
            if a.startswith(("asset:receivable:", "liability:payable:")):
                name = a.split(":", 2)[2]
                net[name] = net.get(name, 0) + p
        people = sorted([[n, p] for n, p in net.items() if p], key=lambda np: (-abs(np[1]), np[0]))
        out: dict[str, Any] = {"kind": kind, "to_get": sum(p for _, p in people if p > 0),
                               "to_give": -sum(p for _, p in people if p < 0), "people": people}
        if q.get("person"):
            # the core decides how a name is written in an account, so ask it
            lend = core.postings({"kind": "lend", "amount_paise": 1, "date": today.isoformat(), "person": q["person"], "from": "bank"})
            borrow = core.postings({"kind": "borrow", "amount_paise": 1, "date": today.isoformat(), "person": q["person"], "to": "bank"})
            accounts = [p["account"] for p in lend + borrow if p["account"].startswith(("asset:receivable:", "liability:payable:"))]
            out["paise"] = sum(balances.get(a, 0) for a in accounts)
        return out
    if kind == "afford":
        safe = safe_to_spend(balances, upcoming(conn, user_id, balances, today), today)
        amount = q.get("amount_paise") or 0
        return {"kind": kind, "ok": amount <= safe, "safe_paise": safe, "amount": amount}
    raise ValueError(f"unknown question kind {kind}")


def say(q: dict[str, Any], r: dict[str, Any], lang: str = "en", names: dict[str, tuple[str, str]] | None = None) -> str:
    """One short sentence for Siri to speak. The numbers are the result's; only the wording is chosen here."""
    def rs(paise: int) -> str:
        whole, part = divmod(abs(paise), 100)
        s = _indian(whole)
        return ("minus " if paise < 0 else "") + f"₹{s}" + (f".{part:02d}" if part else "")

    hi = lang == "hi"
    k = r["kind"]
    if k in ("spent", "list"):
        return f"{rs(r['paise'])} ख़र्च, {r['count']} एंट्री" if hi else f"You spent {rs(r['paise'])} ({r['count']} {'entry' if r['count'] == 1 else 'entries'})"
    if k == "earned":
        return f"{rs(r['paise'])} आए" if hi else f"You received {rs(r['paise'])}"
    if k == "average":
        return f"रोज़ औसत {rs(r['per_day'])}" if hi else f"{rs(r['per_day'])} a day on average over {r['days']} days"
    if k == "top":
        if not r["top"]:
            return "कुछ ख़र्च नहीं" if hi else "Nothing spent"
        cat, paise = r["top"][0]
        name = (names or CATEGORY).get(cat, (cat.replace('_', ' '), cat))[hi]
        return f"सबसे ज़्यादा {name}: {rs(paise)}" if hi else f"Most on {name}: {rs(paise)}"
    if k == "compare":
        diff = r["paise"] - r["previous_paise"]
        if hi:
            return f"{rs(r['paise'])}, पहले {rs(r['previous_paise'])}"
        word = "more" if diff > 0 else "less"
        return f"{rs(r['paise'])}, {rs(abs(diff))} {word} than before ({rs(r['previous_paise'])})" if diff else f"{rs(r['paise'])}, the same as before"
    if k == "balance":
        return f"बैलेंस {rs(r['paise'])}" if hi else f"Balance: {rs(r['paise'])}"
    if k == "due":
        return f"{r['count']} भुगतान, कुल {rs(r['paise'])}" if hi else f"{r['count']} to pay, {rs(r['paise'])} in all"
    if k == "owed":
        if "paise" in r:
            p, who = r["paise"], q.get("person")
            if hi:
                return f"{who} से {rs(p)} लेने हैं" if p > 0 else f"{who} को {rs(-p)} देने हैं" if p < 0 else f"{who} के साथ हिसाब बराबर"
            return f"{who} owes you {rs(p)}" if p > 0 else f"You owe {who} {rs(-p)}" if p < 0 else f"All square with {who}"
        return (f"लेने हैं {rs(r['to_get'])}, देने हैं {rs(r['to_give'])}" if hi
                else f"People owe you {rs(r['to_get'])}; you owe {rs(r['to_give'])}")
    if k == "afford":
        if hi:
            return f"{'हाँ' if r['ok'] else 'अभी नहीं'}: ख़र्च कर सकते हैं {rs(r['safe_paise'])}"
        return f"{'Yes' if r['ok'] else 'Not safely'}: {rs(r['safe_paise'])} is safe to spend after the bills coming up"
    return ""


def _indian(n: int) -> str:
    """1234567 -> 12,34,567"""
    s = str(n)
    head, tail = s[:-3], s[-3:]
    parts = []
    while len(head) > 2:
        parts.insert(0, head[-2:])
        head = head[:-2]
    if head:
        parts.insert(0, head)
    return ",".join(parts + [tail])

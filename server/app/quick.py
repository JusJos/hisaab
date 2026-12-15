"""Quick add, for the iPhone Shortcut ("Hey Siri, Hisaab"): one sentence in, one sentence back to speak.

* A question is answered (the same queries as the app, app/ask.py).
* Entries and plans are saved only when nothing important is missing. Siri can't show the preview, so instead of
  guessing it says what it needs ("How much?") and saves nothing. The one default is the category: an expense
  without one is saved as Other, and the reply says so.
* Retries are safe. The Shortcut may send the same request twice (a dropped reply); each item's id is derived
  from the key, the request's Idempotency-Key (or the text and the minute), and its position, so a repeat finds
  the rows it already made.
"""
from __future__ import annotations

from datetime import date, datetime, timezone
from typing import Any
from uuid import NAMESPACE_URL, UUID, uuid5

from . import drafts
from .ask import _indian
from .money import Ledger

QUICK_NS = uuid5(NAMESPACE_URL, "https://hisaab.app/quick")

CATEGORY = {
    "food": ("Food", "खाना"), "groceries": ("Groceries", "राशन"), "travel": ("Travel", "सफ़र"), "fuel": ("Fuel", "पेट्रोल"),
    "shopping": ("Shopping", "ख़रीदारी"), "bills": ("Bills", "बिल"), "rent": ("Rent", "किराया"), "health": ("Health", "सेहत"),
    "entertainment": ("Fun", "मनोरंजन"), "education": ("Education", "पढ़ाई"), "personal_care": ("Personal care", "देखभाल"),
    "gifts": ("Gifts", "तोहफ़े"), "emi": ("EMI", "EMI"), "insurance": ("Insurance", "बीमा"), "investment": ("Investment", "निवेश"),
    "other": ("Other", "अन्य"), "salary": ("Salary", "तनख़्वाह"), "refund": ("Refund", "रिफ़ंड"), "cashback": ("Cashback", "कैशबैक"),
    "interest": ("Interest", "ब्याज"), "income_other": ("Other income", "अन्य आमदनी"),
}
MONTHS = ("Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec")


def label(category: str | None, lang: str) -> str:
    return CATEGORY.get(category or "", (category or "", category or ""))[lang == "hi"]


def rupees(paise: int) -> str:
    whole, part = divmod(abs(paise), 100)
    return f"₹{_indian(whole)}" + (f".{part:02d}" if part else "")


def _day(iso: str) -> str:
    d = date.fromisoformat(iso)
    return f"{d.day} {MONTHS[d.month - 1]}"


def describe(d: dict[str, Any], lang: str) -> str:
    """One item, as it will be read out: "₹250 Rapido (Travel)", "₹2,000 lent to Rohan"."""
    hi, amount, who = lang == "hi", rupees(d["amount_paise"]), d.get("person") or ""
    if d["mode"] == "plan":
        name = d["title"] or who
        if hi:
            return f"याद रहेगा: {_day(d['due_on'])} को {name} {'को' if d['kind'] == 'pay' else 'से'} {amount} {'देने' if d['kind'] == 'pay' else 'लेने'} हैं"
        if d["kind"] == "pay":
            return f"reminder to pay {name} {amount} on {_day(d['due_on'])}"
        return f"reminder to get {amount} from {name} on {_day(d['due_on'])}"
    k = d["kind"]
    if k in ("expense", "income"):
        what = d["note"] or who
        return f"{amount}{' ' + what if what else ''} ({label(d['category'], lang)})"
    if hi:
        return {"transfer": f"{amount} ट्रांसफ़र", "lend": f"{who} को {amount} उधार", "borrow": f"{who} से {amount} उधार",
                "repay": f"{who} को {amount} लौटाए", "collect": f"{who} से {amount} वापस"}[k]
    return {"transfer": f"{amount} moved", "lend": f"{amount} lent to {who}", "borrow": f"{amount} borrowed from {who}",
            "repay": f"{amount} paid back to {who}", "collect": f"{amount} got back from {who}"}[k]


NEED = {
    "amount": ("How much? Say it again with the amount.", "कितने? रक़म के साथ फिर से बोलें।"),
    "person": ("Who? Say it again with the name.", "किसे? नाम के साथ फिर से बोलें।"),
    "date": ("Which day? Say it again with the date.", "किस दिन? तारीख़ के साथ फिर से बोलें।"),
    "ambiguous": ("I heard two amounts. Say it again with one.", "दो रक़में सुनीं। एक रक़म के साथ फिर से बोलें।"),
    "unknown": ("Sorry, I didn't get that. Try: chai 20, or: how much did I spend this month?",
                "समझ नहीं आया। ऐसे बोलें: chai 20, या: is mahine kitna kharcha hua?"),
}


def quick(money: Ledger, user_id: UUID, device_id: UUID, text: str, key: str | None,
          lang: str | None = None, now: datetime | None = None) -> dict[str, Any]:
    if lang is None:
        lang = money.conn.execute("SELECT lang FROM users WHERE id = %s", (user_id,)).fetchone()["lang"]
    hi = lang == "hi"
    parsed = money.core.parse(text, money.parse_context(user_id))
    items = [drafts.to_draft(p, text) for p in parsed]

    if any(d["mode"] == "question" for d in items):
        answer = money.ask(user_id, text, lang)
        return {"kind": "answer", "say": answer["say"], "query": answer["query"], "result": answer["result"]}

    todo = [d for d in items if d["mode"] in ("entry", "plan")]
    if not todo:
        return {"kind": "unclear", "say": NEED["unknown"][hi]}
    for d in todo:
        if d.get("amount_ambiguous"):
            return {"kind": "unclear", "say": NEED["ambiguous"][hi]}
        gaps = [g for g in drafts.missing(d) if g != "category"]
        if gaps:
            return {"kind": "unclear", "missing": gaps, "say": NEED[gaps[0]][hi]}

    # the same request again (a retry) makes the same ids
    minute = (now or datetime.now(timezone.utc)).strftime("%Y-%m-%dT%H:%M")
    seed = f"{device_id}|key:{key}" if key else f"{device_id}|text:{' '.join(text.lower().split())}|{minute}"
    defaulted, saved, created = False, [], False
    for i, d in enumerate(todo):
        item_id = uuid5(QUICK_NS, f"{seed}|{i}")
        if d["mode"] == "entry":
            if d["kind"] in ("expense", "income") and not d["category"]:
                d["category"] = "other" if d["kind"] == "expense" else "income_other"
                defaulted = True
            row, new = money.add_entry(user_id, drafts.entry_values(d), item_id)
            saved.append({"entity": "entries", **row})
        else:
            row, new = money.add_plan(user_id, drafts.plan_values(d), item_id)
            saved.append({"entity": "plans", **row})
        created = created or new

    said = "; ".join(describe(d, lang) for d in todo)
    if hi:
        say = f"{'जोड़ दिया' if created else 'पहले ही जुड़ा है'}: {said}" + ("। श्रेणी: अन्य, ऐप में बदल सकते हैं" if defaulted else "")
    else:
        say = f"{'Added' if created else 'Already added'}: {said}" + (". Category Other: change it in the app" if defaulted else "")
    return {"kind": "added", "say": say, "saved": saved, "again": not created}

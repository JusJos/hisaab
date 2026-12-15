"""What the parser's output becomes before it is saved: an entry, a plan, a question, or nothing. The phone does
this in app/src/lib/drafts.ts; this is the same rules in Python for the Siri quick add, and
shared/draft-cases.json checks that both turn the same sentence into the same thing."""
from __future__ import annotations

from typing import Any

EXPENSE_KINDS = ("expense", "lend", "repay")


def account_of(p: dict[str, Any]) -> str | None:
    """Where the money came from or went, as the ledger names it. UPI is paid from the bank."""
    a = p.get("account")
    if not a:
        return None
    if a["kind"] == "cash":
        return "cash"
    if a["kind"] == "card":
        return f"card:{a['card_id']}" if a.get("card_id") else "card"
    return "bank"


def to_draft(p: dict[str, Any], said: str) -> dict[str, Any]:
    base = {"amount_paise": p["amount_paise"], "amount_ambiguous": p["amount_ambiguous"], "category": p["category"],
            "occurred_on": p["date"], "person": p["person"], "note": p["note"], "said": said}
    acc = account_of(p)

    def entry(kind: str, **over: Any) -> dict[str, Any]:
        return {"mode": "entry", "kind": kind, **base, "from_account": None, "to_account": None, "alternatives": [], **over}

    def plan(kind: str, **over: Any) -> dict[str, Any]:
        return {"mode": "plan", "kind": kind, "amount_paise": p["amount_paise"], "amount_ambiguous": p["amount_ambiguous"],
                "title": p["note"], "category": None, "person": p["person"],
                "card_id": (p.get("account") or {}).get("card_id"), "due_on": p["date"], "date_said": p["date_said"], **over}

    intent, future = p["intent"], p["future"]
    if intent == "question":
        return {"mode": "question", "said": said}
    if intent == "expense":
        return plan("pay", category=p["category"]) if future else entry("expense", from_account=acc or "bank")
    if intent == "income":
        if future:
            return plan("receive", category=p["category"])
        return entry("income", category=p["category"] or "income_other",
                     to_account="bank" if acc and acc != "cash" else acc or "bank")
    if intent == "withdraw":
        return entry("transfer", category=None, from_account="bank", to_account="cash")
    if intent == "bill_paid":
        return entry("transfer", category=None, from_account="bank", to_account=acc if acc and acc.startswith("card") else "card")
    if intent == "bill_due":
        a = p.get("account") or {}
        card = a.get("kind") == "card"
        hint = a.get("hint") or ""
        hint = hint[:1].upper() + hint[1:]
        title = p["note"] or ((f"{hint} card" if hint else "Card bill") if card and not a.get("card_id")
                              else "" if card else "Bill")
        return plan("pay", category=None if card else "bills", title=title)
    if intent == "owe":
        return plan("pay", category=None, title="")
    if intent == "owed":
        return plan("receive", category=None, title="")
    if intent in ("lend", "repay"):
        return entry(intent, category=None, from_account=acc or "bank")
    if intent in ("borrow", "collect"):
        return entry(intent, category=None, to_account="cash" if acc == "cash" else "bank")
    if intent == "pay_to":
        if future:
            return plan("pay", category=None, title="")
        return entry("expense", category=p["category"] or "other", from_account=acc or "bank", alternatives=["lend", "repay"])
    if intent == "receive_from":
        if future:
            return plan("receive", category=None, title="")
        return entry("income", category=p["category"] or "income_other", to_account="cash" if acc == "cash" else "bank",
                     alternatives=["borrow", "collect"])
    return {"mode": "none"}


def missing(d: dict[str, Any]) -> list[str]:
    """What is still needed before it can be saved."""
    out = []
    if d["mode"] == "entry":
        if not d["amount_paise"]:
            out.append("amount")
        if d["kind"] in ("expense", "income") and not d["category"]:
            out.append("category")
        if d["kind"] in ("lend", "borrow", "repay", "collect") and not d["person"]:
            out.append("person")
    elif d["mode"] == "plan":
        if not d["date_said"]:
            out.append("date")
        if not d["title"] and not d["person"] and not d["card_id"]:
            out.append("person")
    return out


def entry_values(d: dict[str, Any]) -> dict[str, Any]:
    return {"kind": d["kind"], "amount_paise": d["amount_paise"], "occurred_on": d["occurred_on"], "category": d["category"],
            "person": d["person"], "from_account": d["from_account"], "to_account": d["to_account"],
            "note": d["note"][:200], "said": d["said"][:2000]}


def plan_values(d: dict[str, Any]) -> dict[str, Any]:
    return {"kind": d["kind"], "title": d["title"][:80], "category": d["category"], "person": d["person"],
            "card_id": d["card_id"], "amount_paise": d["amount_paise"], "due_on": d["due_on"], "repeat": "none"}

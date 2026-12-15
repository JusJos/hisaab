"""Questions answered on the server: the same 27 cases the phone answers (shared/ask-cases.json), so the phone
(SQLite) and the server (PostgreSQL) must give the same numbers for the same books."""
import json
import uuid
from datetime import date
from pathlib import Path
from uuid import UUID

import pytest

from app.ask import _indian, run
from app.clock import encode
from app.money import Ledger

SHARED = json.loads((Path(__file__).resolve().parents[2] / "shared" / "ask-cases.json").read_text(encoding="utf-8"))
TODAY = date.fromisoformat(SHARED["today"])


def op(entity, row_id, values, groups):
    stamp = encode(5, 0, "p")
    return {"op": str(uuid.uuid4()), "entity": entity, "id": row_id, "values": values, "stamps": {g: stamp for g in groups}}


def load_books(user) -> None:
    ops = [op("cards", c["id"], {k: c[k] for k in ("name", "aliases", "bill_day", "due_day", "limit_paise")},
              ["name", "aliases", "days", "limit"]) for c in SHARED["cards"]]
    for c in SHARED["categories"]:
        ops.append(op("categories", c["id"], {"builtin": None, "icon": "", "hidden": False, **{k: v for k, v in c.items() if k != "id"}},
                      ["what", "name", "icon", "parent", "words", "hidden"]))
    for e in SHARED["entries"]:
        values = {"category": None, "person": None, "from_account": None, "to_account": None, "note": "", "said": "", **e}
        ops.append(op("entries", str(uuid.uuid4()), values, ["what", "amount", "date", "note", "said"]))
    for p in SHARED["plans"]:
        ops.append(op("plans", str(uuid.uuid4()), {"category": None, "person": None, "card_id": None, **p}, ["what", "amount", "due"]))
    r = user.post("/api/sync", {"cursor": 0, "ops": ops}).json()
    assert all(x["ok"] for x in r["results"]), r["results"]


@pytest.mark.parametrize("case", SHARED["cases"], ids=[c["text"] for c in SHARED["cases"]])
def test_the_server_gives_the_phones_answers(app, user, conn, case):
    load_books(user)
    money = Ledger(conn, app.state.core, app.state.clock)
    user_id = UUID(user.id)
    context = {**money.parse_context(user_id), "today": SHARED["today"]}
    q = app.state.core.ask(case["text"], context)
    for k, v in case["query"].items():
        got = (q.get("account") or {}).get("kind") if k == "account" else q.get(k)
        assert got == v, k
    r = run(conn, app.state.core, user_id, q, TODAY)
    for k, v in case["result"].items():
        assert r[k] == v, k


def test_ask_over_http_answers_and_says_it_in_the_users_language(user):
    load_books(user)
    r = user.post("/api/ask", {"text": "bank me kitna hai"})
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["query"]["kind"] == "balance" and body["result"]["paise"] == 7_730_000
    assert body["say"] == "Balance: ₹77,300"
    assert user.patch("/api/me", {"lang": "hi"}).status_code == 200
    assert user.post("/api/ask", {"text": "Rohan se kitna lena hai"}).json()["say"] == "Rohan से ₹4,000 लेने हैं"
    assert user.post("/api/ask", {"text": "who owes me", "lang": "en"}).json()["say"] == "People owe you ₹4,000; you owe ₹1,000"


def test_ask_needs_a_session_and_text(client, user):
    assert client.post("/api/ask", json={"text": "bank me kitna hai"}).status_code == 401
    assert user.post("/api/ask", {"text": ""}).status_code == 422
    assert user.post("/api/ask", {"text": "x" * 501}).status_code == 422


def test_indian_grouping():
    assert [_indian(n) for n in (5, 999, 1000, 77300, 1234567, 120000000)] == ["5", "999", "1,000", "77,300", "12,34,567", "12,00,00,000"]


def test_who_owes_me_nets_each_person(user):
    ops = [op("entries", str(uuid.uuid4()), {"kind": k, "amount_paise": a, "occurred_on": "2026-12-01", "category": None,
                                             "person": "Rohan", "from_account": f, "to_account": t, "note": "", "said": ""},
              ["what", "amount", "date", "note", "said"])
           for k, a, f, t in [("lend", 200000, "bank", None), ("borrow", 300000, None, "bank")]]
    assert all(x["ok"] for x in user.post("/api/sync", {"cursor": 0, "ops": ops}).json()["results"])
    r = user.post("/api/ask", {"text": "who owes me money", "lang": "en"}).json()
    assert r["result"]["people"] == [["rohan", -100000]]
    assert (r["result"]["to_get"], r["result"]["to_give"]) == (0, 100000)
    assert r["say"] == "People owe you ₹0; you owe ₹1,000"

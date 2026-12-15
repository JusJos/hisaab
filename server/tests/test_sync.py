import uuid

from app.clock import encode


def stamp(ms, node="phone1"):
    return encode(ms, 0, node)


def entry_op(row_id=None, op=None, ms=1_000, **over):
    values = {"kind": "expense", "category": "food", "person": None, "from_account": "bank", "to_account": None,
              "amount_paise": 2000, "occurred_on": "2026-12-15", "note": "chai", "said": "chai 20", **over}
    groups = {"what", "amount", "date", "note", "said"}
    return {"op": op or str(uuid.uuid4()), "entity": "entries", "id": row_id or str(uuid.uuid4()), "values": values,
            "stamps": {g: stamp(ms) for g in groups}}


def test_pending_changes_go_up_and_the_cursor_comes_back(user):
    ops = [entry_op(), entry_op(amount_paise=5000)]
    r = user.post("/api/sync", {"cursor": 0, "ops": ops}).json()
    assert [x["ok"] for x in r["results"]] == [True, True]
    assert r["cursor"] == 2 and not r["more"]
    assert [e["amount_paise"] for e in r["changes"]["entries"]] == [2000, 5000]
    assert all("clock" in e and "created_at" in e for e in r["changes"]["entries"])
    assert user.get("/api/balances").json()["accounts"]["expense:food"] == 7000
    again = user.post("/api/sync", {"cursor": 2, "ops": []}).json()
    assert again["changes"] == {} and again["cursor"] == 2


def test_sending_the_same_changes_twice_changes_nothing(user):
    ops = [entry_op()]
    first = user.post("/api/sync", {"cursor": 0, "ops": ops}).json()
    second = user.post("/api/sync", {"cursor": first["cursor"], "ops": ops}).json()  # the reply was lost
    assert second["results"][0]["ok"] and second["changes"] == {}
    assert len(user.get("/api/entries").json()["entries"]) == 1


def test_a_bad_change_is_refused_alone_with_the_servers_row(user):
    good = entry_op()
    r = user.post("/api/sync", {"cursor": 0, "ops": [good]}).json()
    bad = entry_op(row_id=good["id"], ms=2_000, kind="income")  # income in the food category
    new_bad = entry_op(amount_paise="lots")
    fine = entry_op(amount_paise=300)
    r = user.post("/api/sync", {"cursor": r["cursor"], "ops": [bad, new_bad, fine]}).json()
    ok = {x["op"]: x for x in r["results"]}
    assert not ok[bad["op"]]["ok"] and ok[bad["op"]]["row"]["kind"] == "expense"
    assert not ok[new_bad["op"]]["ok"] and ok[new_bad["op"]]["row"] is None
    assert ok[fine["op"]]["ok"]
    assert user.get("/api/balances").json()["balanced"]


def test_older_edits_lose_to_newer_ones_whatever_order_they_arrive_in(user):
    row = str(uuid.uuid4())
    create = entry_op(row_id=row, ms=1_000)
    laptop = {"op": str(uuid.uuid4()), "entity": "entries", "id": row, "values": {"amount_paise": 3000},
              "stamps": {"amount": stamp(3_000, "laptop")}}
    phone = {"op": str(uuid.uuid4()), "entity": "entries", "id": row, "values": {"amount_paise": 2500, "note": "masala"},
             "stamps": {"amount": stamp(2_000), "note": stamp(2_000)}}
    user.post("/api/sync", {"cursor": 0, "ops": [create, laptop]})
    user.post("/api/sync", {"cursor": 0, "ops": [phone]})
    e = user.get("/api/entries").json()["entries"][0]
    assert (e["amount_paise"], e["note"]) == (3000, "masala")


def test_changes_from_rest_reach_the_phone(user):
    user.post("/api/entries", {"kind": "income", "amount_paise": 100, "occurred_on": "2026-12-15", "category": "salary"})
    r = user.post("/api/sync", {"cursor": 0}).json()
    [e] = r["changes"]["entries"]
    assert e["kind"] == "income" and e["clock"]["amount"].endswith("-server")


def test_pages_of_changes_in_order(user):
    for i in range(7):
        user.post("/api/sync", {"cursor": 0, "ops": [entry_op(amount_paise=100 + i)]})
    user.post("/api/cards", {"name": "Nimbus"})
    import app.sync as sync_module
    old, sync_module.PAGE = sync_module.PAGE, 3
    try:
        seen, cursor, more, pages = [], 0, True, 0
        while more:
            r = user.post("/api/sync", {"cursor": cursor}).json()
            seen += [(k, x["seq"]) for k, rows in r["changes"].items() for x in rows]
            cursor, more, pages = r["cursor"], r["more"], pages + 1
    finally:
        sync_module.PAGE = old
    assert sorted(s for _, s in seen) == list(range(1, 9)) and pages == 3
    assert ("cards", 8) in seen


def test_plans_sync_and_are_checked(user):
    plan = {"op": str(uuid.uuid4()), "entity": "plans", "id": str(uuid.uuid4()),
            "values": {"kind": "pay", "title": "Rent", "category": "rent", "person": None, "card_id": None,
                       "amount_paise": 2_500_000, "due_on": "2027-01-01", "repeat": "monthly"},
            "stamps": {"what": stamp(5), "amount": stamp(5), "due": stamp(5)}}
    bad = {**plan, "op": str(uuid.uuid4()), "id": str(uuid.uuid4()), "values": {**plan["values"], "due_on": "soon"}}
    r = user.post("/api/sync", {"cursor": 0, "ops": [plan, bad]}).json()
    assert [x["ok"] for x in r["results"]] == [True, False]
    [p] = r["changes"]["plans"]
    assert p["due_on"] == "2027-01-01" and p["repeat"] == "monthly" and p["done_on"] is None


def test_a_cursor_from_a_lost_database_starts_over(user):
    user.post("/api/sync", {"cursor": 0, "ops": [entry_op()]})
    r = user.post("/api/sync", {"cursor": 999}).json()
    assert r["cursor"] == 1 and len(r["changes"]["entries"]) == 1


def test_too_many_ops_or_bytes_are_refused(user):
    assert user.post("/api/sync", {"cursor": 0, "ops": [entry_op() for _ in range(501)]}).status_code == 422
    big = user.client.post("/api/sync", content=b"x" * (3 * 1024 * 1024), headers={**user.headers, "content-type": "application/json"})
    assert big.status_code == 413

import uuid

import psycopg
import pytest


def chai(**over):
    return {"kind": "expense", "amount_paise": 2000, "occurred_on": "2026-12-15", "category": "food", "note": "chai",
            "said": "chai 20", **over}


def test_an_expense_moves_money_out_of_the_bank(user):
    r = user.post("/api/entries", chai())
    assert r.status_code == 201, r.text
    e = r.json()
    assert e["from_account"] == "bank" and e["category"] == "food" and e["seq"] == 1
    b = user.get("/api/balances").json()
    assert b["accounts"] == {"asset:bank": -2000, "expense:food": 2000}
    assert b["balanced"] and b["net_worth_paise"] == -2000


def test_salary_card_bill_and_a_loan_all_balance(user):
    card = user.post("/api/cards", {"name": "Nimbus Card", "aliases": ["nimbus"], "due_day": 5}).json()
    for body in (
        {"kind": "income", "amount_paise": 5_000_000, "occurred_on": "2026-12-01", "category": "salary"},
        {"kind": "expense", "amount_paise": 120_000, "occurred_on": "2026-12-03", "category": "shopping",
         "from_account": f"card:{card['id']}"},
        {"kind": "transfer", "amount_paise": 120_000, "occurred_on": "2026-12-05", "from_account": "bank",
         "to_account": f"card:{card['id']}"},
        {"kind": "lend", "amount_paise": 400_000, "occurred_on": "2026-12-06", "person": "Rohan"},
        {"kind": "expense", "amount_paise": 25_000, "occurred_on": "2026-12-07", "category": "travel",
         "from_account": "cash"},
    ):
        assert user.post("/api/entries", body).status_code == 201, body
    b = user.get("/api/balances").json()
    assert b["balanced"]
    assert b["accounts"]["asset:bank"] == 5_000_000 - 120_000 - 400_000
    assert f"liability:card:{card['id']}" not in b["accounts"]  # the bill was paid in full
    assert b["net_worth_paise"] == 5_000_000 - 120_000 - 25_000  # lending isn't spending


def test_sending_the_same_entry_twice_saves_it_once(user):
    body = chai(id=str(uuid.uuid4()))
    first = user.post("/api/entries", body)
    again = user.post("/api/entries", body)  # a retry after the connection dropped
    assert (first.status_code, again.status_code) == (201, 200)
    assert first.json() == again.json()
    assert len(user.get("/api/entries").json()["entries"]) == 1


def test_reusing_an_id_for_different_content_is_a_conflict(user):
    body = chai(id=str(uuid.uuid4()))
    user.post("/api/entries", body)
    r = user.post("/api/entries", {**body, "amount_paise": 3000})
    assert r.status_code == 409 and r.json()["error"] == "id_taken"


@pytest.mark.parametrize("body, code", [
    (chai(kind="income", category="food"), "invalid_entry"),  # income in an expense category
    (chai(kind="lend", category=None), "invalid_entry"),  # a loan to nobody
    (chai(from_account="mattress"), "invalid_entry"),
])
def test_entries_that_make_no_sense_are_refused(user, body, code):
    r = user.post("/api/entries", body)
    assert r.status_code == 400 and r.json()["error"] == code
    assert user.get("/api/balances").json()["accounts"] == {}


@pytest.mark.parametrize("over", [{"amount_paise": 0}, {"amount_paise": -5}, {"occurred_on": "2026-02-30"},
                                  {"kind": "gift"}, {"note": "x" * 201}])
def test_malformed_input_is_422(user, over):
    assert user.post("/api/entries", chai(**over)).status_code == 422


def test_changing_the_amount_rewrites_the_postings(user):
    e = user.post("/api/entries", chai()).json()
    r = user.patch(f"/api/entries/{e['id']}", {"amount_paise": 3000})
    assert r.status_code == 200 and r.json()["amount_paise"] == 3000 and r.json()["note"] == "chai"
    assert user.get("/api/balances").json()["accounts"] == {"asset:bank": -3000, "expense:food": 3000}


def test_changing_the_kind_keeps_the_rest_of_its_group(user):
    e = user.post("/api/entries", chai(from_account="cash")).json()
    r = user.patch(f"/api/entries/{e['id']}", {"category": "groceries"})
    assert r.json()["from_account"] == "cash" and r.json()["category"] == "groceries"
    r = user.patch(f"/api/entries/{e['id']}", {"kind": "income"})  # food is not an income category
    assert r.status_code == 400
    r = user.patch(f"/api/entries/{e['id']}", {"kind": "income", "category": "refund", "to_account": "bank"})
    assert r.status_code == 200
    assert user.get("/api/balances").json()["accounts"] == {"asset:bank": 2000, "income:refund": -2000}


def test_a_deleted_entry_leaves_the_books(user):
    e = user.post("/api/entries", chai()).json()
    assert user.delete(f"/api/entries/{e['id']}").status_code == 204
    assert user.get("/api/entries").json()["entries"] == []
    assert user.get("/api/balances").json()["accounts"] == {}
    assert user.delete(f"/api/entries/{e['id']}").status_code == 404
    assert user.patch(f"/api/entries/{e['id']}", {"amount_paise": 1}).status_code == 404


def test_pages_cover_every_entry_once_newest_first(user):
    made = [user.post("/api/entries", chai(occurred_on=f"2026-12-{d:02d}", note=f"#{d}-{i}")).json()
            for d in (3, 1, 9, 9, 5, 2, 9) for i in range(2)]
    seen, cursor = [], None
    while True:
        page = user.get("/api/entries", params={"limit": 3, **({"before": cursor} if cursor else {})}).json()
        seen += page["entries"]
        cursor = page["next"]
        if not cursor:
            break
    assert sorted(e["id"] for e in seen) == sorted(e["id"] for e in made)
    days = [e["occurred_on"] for e in seen]
    assert days == sorted(days, reverse=True)


def test_a_bad_cursor_is_a_400(user):
    assert user.get("/api/entries", params={"before": "bm90LWEtY3Vyc29y"}).status_code == 400


def test_users_cannot_touch_each_others_entries(user, other):
    e = user.post("/api/entries", chai()).json()
    assert other.get("/api/entries").json()["entries"] == []
    assert other.patch(f"/api/entries/{e['id']}", {"amount_paise": 1}).status_code == 404
    assert other.delete(f"/api/entries/{e['id']}").status_code == 404
    # the same id from another user is another row, not a conflict
    assert other.post("/api/entries", chai(id=e["id"], amount_paise=99)).status_code == 201
    assert user.get("/api/balances").json()["accounts"]["expense:food"] == 2000


def test_every_change_gets_the_next_number(user):
    seqs = [user.post("/api/entries", chai()).json()["seq"] for _ in range(3)]
    e = user.get("/api/entries").json()["entries"][0]
    seqs.append(user.patch(f"/api/entries/{e['id']}", {"note": "masala chai"}).json()["seq"])
    assert seqs == [1, 2, 3, 4]


def test_the_database_itself_refuses_unbalanced_books(user, conn):
    e = user.post("/api/entries", chai()).json()
    with pytest.raises(psycopg.errors.CheckViolation, match="sum to 500 paise"):
        with conn.transaction():
            conn.execute("INSERT INTO postings (user_id, entry_id, account, paise, occurred_on) "
                         "VALUES (%s, %s, 'expense:food', 500, '2026-12-15')", (user.id, e["id"]))
    with pytest.raises(psycopg.errors.CheckViolation):
        with conn.transaction():
            conn.execute("DELETE FROM postings WHERE user_id = %s AND paise > 0", (user.id,))
    assert user.get("/api/balances").json()["balanced"]


def test_cards_are_saved_listed_and_deleted(user):
    r = user.post("/api/cards", {"name": "Nimbus Card", "aliases": ["nimbus", "blue card"], "bill_day": 20,
                                 "due_day": 5, "limit_paise": 20_000_000})
    assert r.status_code == 201
    card = r.json()
    assert user.get("/api/cards").json()["cards"] == [card]
    assert user.post("/api/cards", {"name": "x", "due_day": 32}).status_code == 422
    assert user.delete(f"/api/cards/{card['id']}").status_code == 204
    assert user.get("/api/cards").json()["cards"] == []

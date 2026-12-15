import uuid
from datetime import date, datetime, timezone

from app.clock import encode
from app.reminders import _rupees, next_day_of_month, run_once

# 2026-12-15 03:30 UTC is 09:00 in India (+5:30); 03:29 UTC is 08:59
NINE_AM = datetime(2026, 12, 15, 3, 30, tzinfo=timezone.utc)
EARLY = datetime(2026, 12, 15, 3, 29, tzinfo=timezone.utc)


def plan(user, due_on, **over):
    values = {"kind": "pay", "title": "Rent", "category": "rent", "person": None, "card_id": None,
              "amount_paise": 2_500_000, "due_on": due_on, "repeat": "none", **over}
    stamps = {"what": encode(5, 0, "p"), "amount": encode(5, 0, "p"), "due": encode(5, 0, "p")}
    if "done_on" in values:
        stamps["done"] = encode(5, 0, "p")
    r = user.post("/api/sync", {"cursor": 0, "ops": [{"op": str(uuid.uuid4()), "entity": "plans", "id": str(uuid.uuid4()),
                                                     "values": values, "stamps": stamps}]})
    assert r.json()["results"][0]["ok"], r.text


def subscribe(user, endpoint="https://push.example/abc"):
    r = user.post("/api/push/subscribe", {"endpoint": endpoint, "keys": {"p256dh": "k", "auth": "a"}})
    assert r.status_code == 204


def test_due_tomorrow_and_today_are_reminded_at_9_am_local_once(app, user, push):
    subscribe(user)
    plan(user, "2026-12-16")
    plan(user, "2026-12-15", title="", person="Meher", amount_paise=400_000)
    plan(user, "2026-12-18")  # too far ahead
    assert run_once(app.state.db, push, EARLY) == 0
    assert run_once(app.state.db, push, NINE_AM) == 2
    bodies = sorted((p["title"], p["body"]) for _, p in push.sent)
    assert bodies == [("Due today", "Pay Meher · ₹4,000"), ("Due tomorrow", "Rent · ₹25,000")]
    assert run_once(app.state.db, push, NINE_AM) == 0  # never twice the same day


def test_done_or_deleted_plans_are_not_reminded(app, user, push):
    subscribe(user)
    plan(user, "2026-12-16", done_on="2026-12-14")
    assert run_once(app.state.db, push, NINE_AM) == 0


def test_card_bills_are_reminded_from_what_the_card_owes(app, user, push):
    subscribe(user)
    card = user.post("/api/cards", {"name": "Nimbus Card", "due_day": 17}).json()
    user.post("/api/entries", {"kind": "expense", "amount_paise": 1_234_500, "occurred_on": "2026-12-10",
                               "category": "shopping", "from_account": f"card:{card['id']}"})
    assert run_once(app.state.db, push, NINE_AM) == 1
    [(_, p)] = push.sent
    assert p["title"] == "Nimbus Card card bill" and p["body"].startswith("₹12,345")


def test_a_paid_off_card_is_not_reminded(app, user, push):
    subscribe(user)
    card = user.post("/api/cards", {"name": "Nimbus", "due_day": 16}).json()
    for kind, extra in (("expense", {"category": "food", "from_account": f"card:{card['id']}"}),
                        ("transfer", {"from_account": "bank", "to_account": f"card:{card['id']}"})):
        user.post("/api/entries", {"kind": kind, "amount_paise": 5000, "occurred_on": "2026-12-10", **extra})
    assert run_once(app.state.db, push, NINE_AM) == 0


def test_hindi_users_get_hindi(app, user, push):
    user.patch("/api/me", {"lang": "hi"})
    subscribe(user)
    plan(user, "2026-12-15")
    run_once(app.state.db, push, NINE_AM)
    assert push.sent[0][1]["title"] == "आज देना है"


def test_a_gone_subscription_is_removed(app, user, push, conn):
    subscribe(user, "https://push.example/old")
    subscribe(user, "https://push.example/new")
    push.gone.add("https://push.example/old")
    plan(user, "2026-12-16")
    assert run_once(app.state.db, push, NINE_AM) == 1
    left = [r["endpoint"] for r in conn.execute("SELECT endpoint FROM push_subscriptions").fetchall()]
    assert left == ["https://push.example/new"]


def test_push_endpoints(user, push):
    assert user.get("/api/push/key").json() == {"key": "test-key"}
    assert user.post("/api/push/subscribe", {"endpoint": "http://insecure", "keys": {"p256dh": "k", "auth": "a"}}).status_code == 422
    subscribe(user)
    assert user.post("/api/push/test").json() == {"sent": 1}
    assert user.post("/api/push/unsubscribe", {"endpoint": "https://push.example/abc"}).status_code == 204
    assert user.post("/api/push/test").json() == {"sent": 0}


def test_card_accounts_must_name_a_card_id(user):
    r = user.post("/api/entries", {"kind": "expense", "amount_paise": 100, "occurred_on": "2026-12-10",
                                   "category": "food", "from_account": "card:not-an-id"})
    assert r.status_code == 400


def test_helpers():
    assert _rupees(1_20_000_00) == "₹1,20,000" and _rupees(50) == "₹0.50" and _rupees(99_900) == "₹999"
    assert next_day_of_month(date(2026, 1, 31), 30) == date(2026, 2, 28)
    assert next_day_of_month(date(2026, 12, 20), 5) == date(2027, 1, 5)
    assert next_day_of_month(date(2026, 12, 5), 5) == date(2026, 12, 5)

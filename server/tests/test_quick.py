"""Siri quick add: scoped keys, one sentence in and one sentence out, nothing guessed, retries safe."""
import json
from pathlib import Path

import pytest

from app import api
from app.drafts import missing, to_draft

SHARED = json.loads((Path(__file__).resolve().parents[2] / "shared" / "draft-cases.json").read_text(encoding="utf-8"))


@pytest.mark.parametrize("case", SHARED["cases"], ids=[c["text"] for c in SHARED["cases"]])
def test_the_server_makes_the_phones_drafts(app, case):
    drafts = [to_draft(p, case["text"]) for p in app.state.core.parse(case["text"], SHARED["context"])]
    assert len(drafts) == len(case["drafts"])
    for got, want in zip(drafts, case["drafts"]):
        want = dict(want)
        assert missing(got) == want.pop("missing")
        for k, v in want.items():
            assert got.get(k) == v, k


def make_key(user):
    r = user.post("/api/keys", {"name": "Siri shortcut"})
    assert r.status_code == 201, r.text
    return r.json()


def say(client, key, text, **kw):
    headers = {"Authorization": f"Bearer {key}", **kw.pop("headers", {})}
    return client.post("/api/quick", json={"text": text, **kw}, headers=headers)


def test_a_key_can_only_add_and_ask_and_can_be_removed(client, user):
    k = make_key(user)
    assert k["key"].startswith("hsk_")
    assert say(client, k["key"], "chai 20").status_code == 200
    bearer = {"Authorization": f"Bearer {k['key']}"}
    assert client.get("/api/entries", headers=bearer).status_code == 403  # can't read the books
    assert client.post("/api/keys", json={}, headers=bearer).status_code == 403  # can't make more keys
    assert client.post("/api/sync", json={"cursor": 0, "ops": []}, headers=bearer).status_code == 403
    keys = user.get("/api/keys").json()["keys"]
    assert [x["id"] for x in keys] == [k["id"]] and keys[0]["last_used"] is not None
    assert all(d["name"] != "Siri shortcut" for d in user.get("/api/me").json()["devices"])  # not a signed-in phone
    assert user.delete(f"/api/keys/{k['id']}").status_code == 204
    assert say(client, k["key"], "chai 20").status_code == 401
    assert user.get("/api/keys").json()["keys"] == []


def test_at_most_five_keys(user):
    for _ in range(5):
        make_key(user)
    r = user.post("/api/keys", {})
    assert r.status_code == 400 and r.json()["error"] == "too_many_keys"


def test_a_complete_sentence_is_added_and_said_back(client, user):
    k = make_key(user)["key"]
    r = say(client, k, "250 spent on rapido").json()
    assert r["kind"] == "added" and r["say"] == "Added: ₹250 Rapido (Travel)"
    r = say(client, k, "kal petrol 500 aur chai 20").json()
    assert r["say"] == "Added: ₹500 Petrol (Fuel); ₹20 Chai (Food)"
    entries = user.get("/api/entries").json()["entries"]
    assert sorted(e["amount_paise"] for e in entries) == [2000, 25000, 50000]
    assert user.get("/api/balances").json()["accounts"]["expense:travel"] == 25000


def test_a_retry_adds_nothing_twice(client, user):
    k = make_key(user)["key"]
    first = say(client, k, "chai 20", headers={"Idempotency-Key": "2026-12-15T09:30:01"}).json()
    again = say(client, k, "chai 20", headers={"Idempotency-Key": "2026-12-15T09:30:01"}).json()
    assert not first["again"] and again["again"] and again["say"] == "Already added: ₹20 Chai (Food)"
    assert [x["id"] for x in first["saved"]] == [x["id"] for x in again["saved"]]
    say(client, k, "chai 20", headers={"Idempotency-Key": "2026-12-15T11:02:40"})  # a second chai, later
    assert len(user.get("/api/entries").json()["entries"]) == 2
    # without a key, the same words in the same minute are taken as a retry
    say(client, k, "lunch 300")
    assert say(client, k, "lunch 300").json()["again"]
    assert len(user.get("/api/entries").json()["entries"]) == 3


def test_nothing_important_is_guessed(client, user):
    k = make_key(user)["key"]
    r = say(client, k, "petrol bharwaya").json()
    assert r["kind"] == "unclear" and r["say"].startswith("How much?")
    assert say(client, k, "x card ka 30k bill").json()["say"].startswith("Which day?")
    assert say(client, k, "hello there").json()["kind"] == "unclear"
    assert user.get("/api/entries").json()["entries"] == []
    # the one default, said out loud: no category is Other
    r = say(client, k, "250").json()
    assert r["say"] == "Added: ₹250 (Other). Category Other: change it in the app"


def test_plans_go_on_the_timeline_and_reach_the_phone(client, user):
    k = make_key(user)["key"]
    r = say(client, k, "Rohan ko 4000 dene hain 20 dec ko").json()
    assert r["kind"] == "added" and r["say"] == "Added: reminder to pay Rohan ₹4,000 on 20 Dec"
    plans = user.post("/api/sync", {"cursor": 0, "ops": []}).json()["changes"]["plans"]
    assert [(p["kind"], p["person"], p["amount_paise"], p["due_on"][5:]) for p in plans] == [("pay", "Rohan", 400000, "12-20")]


def test_questions_are_answered(client, user):
    k = make_key(user)["key"]
    say(client, k, "received 50 k salary")
    r = say(client, k, "bank me kitna hai").json()
    assert r["kind"] == "answer" and r["say"] == "Balance: ₹50,000"


def test_replies_in_the_users_language(client, user):
    k = make_key(user)["key"]
    assert user.patch("/api/me", {"lang": "hi"}).status_code == 200
    assert say(client, k, "Rohan ko 2000 udhaar diye").json()["say"] == "जोड़ दिया: Rohan को ₹2,000 उधार"
    assert say(client, k, "chai 30", lang="en").json()["say"] == "Added: ₹30 Chai (Food)"
    assert say(client, k, "petrol").json()["say"].startswith("कितने?")


def test_quick_add_is_rate_limited_per_key(client, user, monkeypatch):
    monkeypatch.setattr(api, "QUICK_PER_HOUR", 2)
    k = make_key(user)["key"]
    assert say(client, k, "chai 20").status_code == 200
    assert say(client, k, "chai 21").status_code == 200
    r = say(client, k, "chai 22")
    assert r.status_code == 429 and int(r.headers["retry-after"]) > 0

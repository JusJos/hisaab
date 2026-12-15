"""Your own categories: Food › Zomato and Swiggy, Cigarettes at the top. They sync like everything else, their words
pick them when you type, questions about Food count Zomato and Swiggy, and answers use your names."""
import uuid

from app.clock import encode
from app.store import builtin_row_id

GROUPS = ("what", "name", "icon", "parent", "words", "hidden")


def category(name="", kind="expense", parent=None, words=(), builtin=None, icon="", hidden=False, row_id=None, ms=1_000):
    values = {"kind": kind, "builtin": builtin, "name": name, "icon": icon, "parent": parent, "words": list(words),
              "hidden": hidden}
    return {"op": str(uuid.uuid4()), "entity": "categories", "id": row_id or str(uuid.uuid4()), "values": values,
            "stamps": {g: encode(ms, 0, "phone1") for g in GROUPS}}


def send(user, *ops):
    r = user.post("/api/sync", {"cursor": 0, "ops": list(ops)})
    assert r.status_code == 200, r.text
    return {x["op"]: x for x in r.json()["results"]}


def make_food_tree(user):
    zomato = category("Zomato", parent="food", words=["zomato"], icon="🛵")
    swiggy = category("Swiggy", parent="food", words=["swiggy", "instamart"])
    cigs = category("Cigarettes", words=["cigarette", "cigarettes", "sutta"])
    assert all(x["ok"] for x in send(user, zomato, swiggy, cigs).values())
    return {"zomato": f"e:{zomato['id']}", "swiggy": f"e:{swiggy['id']}", "cigs": f"e:{cigs['id']}"}


def quick(client, user, text):
    key = user.post("/api/keys", {"name": "Siri shortcut"}).json()["key"]
    r = client.post("/api/quick", json={"text": text, "lang": "en"}, headers={"Authorization": f"Bearer {key}"})
    assert r.status_code == 200, r.text
    return r.json()


def test_your_words_pick_your_categories(user):
    ids = make_food_tree(user)
    got = user.post("/api/parse", {"text": "zomato 450 aur swiggy 300 aur sutta 50"}).json()["entries"]
    assert [(e["category"], e["amount_paise"]) for e in got] == [(ids["zomato"], 45000), (ids["swiggy"], 30000),
                                                                 (ids["cigs"], 5000)]
    plain = user.post("/api/parse", {"text": "chai 20"}).json()["entries"]
    assert plain[0]["category"] == "food"  # the built-in words still work


def test_food_counts_zomato_and_swiggy_and_tops_roll_up(client, user):
    ids = make_food_tree(user)
    r = quick(client, user, "chai 20 aur zomato 450 aur swiggy 300 aur sutta 50")
    assert r["kind"] == "added" and "(Zomato)" in r["say"] and "(Cigarettes)" in r["say"]
    accounts = user.get("/api/balances").json()["accounts"]
    assert accounts[f"expense:{ids['zomato']}"] == 45000

    food = user.post("/api/ask", {"text": "is mahine food pe kitna gaya", "lang": "en"}).json()
    assert food["result"]["paise"] == 77000
    only = user.post("/api/ask", {"text": "is mahine zomato pe kitna gaya", "lang": "en"}).json()
    assert only["query"]["category"] == ids["zomato"] and only["result"]["paise"] == 45000
    top = user.post("/api/ask", {"text": "is mahine sabse zyada kahan kharcha hua", "lang": "en"}).json()
    assert top["result"]["top"] == [["food", 77000], [ids["cigs"], 5000]]
    assert top["say"] == "Most on Food: ₹770"


def test_a_renamed_builtin_is_called_by_your_name(client, user):
    assert all(x["ok"] for x in send(user, category("Khana", builtin="food", row_id=builtin_row_id("food"))).values())
    quick(client, user, "chai 20")
    assert user.post("/api/ask", {"text": "is mahine sabse zyada kahan kharcha hua", "lang": "en"}).json()["say"] \
        == "Most on Khana: ₹20"


def test_hidden_and_deleted_categories_stop_catching_words(user):
    hidden = category("Cigarettes", words=["sutta"], hidden=True)
    gone = category("Zomato", parent="food", words=["zomato"])
    send(user, hidden, gone)
    send(user, {"op": str(uuid.uuid4()), "entity": "categories", "id": gone["id"], "values": {"deleted": True},
                "stamps": {"deleted": encode(2_000, 0, "phone1")}})
    got = user.post("/api/parse", {"text": "zomato 450 aur sutta 50"}).json()["entries"]
    assert all(not (e["category"] or "").startswith("e:") for e in got)


def test_old_entries_of_a_deleted_sub_category_still_count_under_its_parent(client, user):
    ids = make_food_tree(user)
    quick(client, user, "zomato 450")
    zomato_id = ids["zomato"][2:]
    send(user, {"op": str(uuid.uuid4()), "entity": "categories", "id": zomato_id, "values": {"deleted": True},
                "stamps": {"deleted": encode(2_000, 0, "phone1")}})
    assert user.post("/api/ask", {"text": "is mahine food pe kitna gaya"}).json()["result"]["paise"] == 45000


def test_bad_categories_are_refused(user):
    bad = [category(""),                                            # no name
           category("Zomato", parent="salary"),                     # an expense under an income
           category("Food", builtin="food", parent="travel", row_id=builtin_row_id("food")),  # built-ins stay at the top
           category("Pay", builtin="salary", kind="expense", row_id=builtin_row_id("salary")),  # salary earns
           category("Food", builtin="food"),                        # a second row for food
           category("Lots", words=[f"w{i}" for i in range(31)]),    # too many words
           category("x" * 41),                                      # too long
           category("Odd", kind="gift")]                            # spends or earns
    results = send(user, *bad)
    assert [results[b["op"]]["ok"] for b in bad] == [False] * len(bad)
    self_parent = category("Loop")
    self_parent["values"]["parent"] = f"e:{self_parent['id']}"
    assert not send(user, self_parent)[self_parent["op"]]["ok"]


def test_categories_sync_to_your_other_phone(client, user):
    ids = make_food_tree(user)
    r = user.post("/api/sync", {"cursor": 0, "ops": []}).json()
    names = sorted(c["name"] for c in r["changes"]["categories"])
    assert names == ["Cigarettes", "Swiggy", "Zomato"]
    zomato = next(c for c in r["changes"]["categories"] if c["name"] == "Zomato")
    assert zomato["parent"] == "food" and zomato["words"] == ["zomato"] and f"e:{zomato['id']}" == ids["zomato"]


def test_someone_elses_categories_are_not_yours(user, other):
    make_food_tree(user)
    got = other.post("/api/parse", {"text": "zomato 450"}).json()["entries"]
    assert not (got[0]["category"] or "").startswith("e:")


def test_built_in_rows_have_fixed_ids():
    assert builtin_row_id("food") == "b0000000-0000-4000-8000-000000000001"
    assert builtin_row_id("income_other") == "b0000000-0000-4000-8000-000000000021"


def test_a_hidden_built_in_is_not_picked_by_siri(client, user):
    send(user, category(builtin="entertainment", hidden=True, row_id=builtin_row_id("entertainment")))
    r = quick(client, user, "movie 300")
    assert r["kind"] == "added" and "(Other)" in r["say"]

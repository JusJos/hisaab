def parse(user, text):
    r = user.post("/api/parse", {"text": text})
    assert r.status_code == 200, r.text
    return r.json()["entries"]


def test_the_server_reads_text_with_the_cpp_core(user):
    [e] = parse(user, "250 spent on rapido")
    assert (e["intent"], e["amount_paise"], e["category"]) == ("expense", 25000, "travel")
    [e] = parse(user, "received 50 k salary")
    assert (e["intent"], e["amount_paise"], e["category"]) == ("income", 5_000_000, "salary")


def test_your_cards_are_recognised(user):
    card = user.post("/api/cards", {"name": "Nimbus Card", "aliases": ["nimbus"]}).json()
    [e] = parse(user, "nimbus card ka 30k bill")
    assert e["intent"] == "bill_due" and e["amount_paise"] == 3_000_000
    assert e["account"]["kind"] == "card" and e["account"]["card_id"] == card["id"]


def test_words_you_teach_win(user):
    [e] = parse(user, "bhaiya ki dukaan 300")
    assert e["category"] != "groceries"
    r = user.put("/api/words", {"word": "Bhaiya  ki dukaan", "category": "groceries"})
    assert r.status_code == 200
    again = user.put("/api/words", {"word": "bhaiya ki dukaan", "category": "groceries"})
    assert again.json()["id"] == r.json()["id"]  # the id comes from the word: one row, whichever device taught it
    [e] = parse(user, "bhaiya ki dukaan 300")
    assert (e["category"], e["category_source"]) == ("groceries", "yours")


def test_unknown_categories_cannot_be_taught(user):
    r = user.put("/api/words", {"word": "chai", "category": "snacks"})
    assert r.status_code == 400 and r.json()["error"] == "bad_word"


def test_people_you_have_named_are_recognised(user):
    user.post("/api/entries", {"kind": "lend", "amount_paise": 50000, "occurred_on": "2026-12-01", "person": "Meher"})
    [e] = parse(user, "Meher ko 4000 dene hain 20 ko")
    assert (e["intent"], e["person"], e["amount_paise"]) == ("owe", "Meher", 400000)


def test_text_is_limited(user):
    assert user.post("/api/parse", {"text": "x" * 2001}).status_code == 422
    assert user.post("/api/parse", {"text": ""}).status_code == 422


def test_health(client):
    r = client.get("/health")
    assert r.status_code == 200 and r.json()["core"]

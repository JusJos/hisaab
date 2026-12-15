"""Usage stats: counts only, and the numbers add up."""
from app.stats import usage
from tests.conftest import sign_in


def test_usage_counts_without_personal_data(app, client, user, conn):
    other = sign_in(client, "9876500000")
    for note in ("rapido", "chai", "lunch"):
        r = user.post("/api/entries", {"kind": "expense", "amount_paise": 1000, "occurred_on": "2026-12-15",
                                       "category": "food", "note": note})
        assert r.status_code in (200, 201), r.text
    k = user.post("/api/keys", {}).json()["key"]
    client.post("/api/quick", json={"text": "petrol 500"}, headers={"Authorization": f"Bearer {k}"})
    user.put("/api/words", {"word": "bhaiya ki dukaan", "category": "groceries"})
    other.post("/api/entries", {"kind": "income", "amount_paise": 5000, "occurred_on": "2026-12-15", "category": "salary"})

    s = usage(conn)
    assert (s["users"], s["active_7d"], s["active_30d"]) == (2, 2, 2)
    assert (s["entries"], s["entries_7d"]) == (5, 5)
    assert s["by_kind"] == {"expense": 4, "income": 1}
    assert s["entries_per_active_user_week"] == 2.5
    assert s["from_siri_or_api_percent"] == 100.0  # everything here went through the server, none through sync
    assert s["corrections_per_100_entries"] == 20.0
    assert s["siri_keys"] == 1
    assert "9876" not in str(s) and "rapido" not in str(s)

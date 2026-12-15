"""A bug on the server: the app gets a short reference to quote, the log gets the details, never the request."""
import logging

from fastapi.testclient import TestClient

from app.money import Ledger


def test_a_server_error_gives_a_reference_and_logs_the_details(app, user, monkeypatch, caplog):
    def broken(self, user_id, text):
        raise RuntimeError("the parser fell over")

    monkeypatch.setattr(Ledger, "parse", broken)
    quiet = TestClient(app, raise_server_exceptions=False)  # the same app; lets the 500 come back as a response
    with caplog.at_level(logging.ERROR, logger="hisaab"):
        r = quiet.post("/api/parse", json={"text": "my secret note 500"}, headers=user.headers)
    assert r.status_code == 500 and r.json()["error"] == "server_error"
    ref = r.json()["message"].rsplit("ref ", 1)[1].rstrip(")")
    assert len(ref) == 6
    record = next(rec for rec in caplog.records if ref in rec.getMessage())
    assert "/api/parse" in record.getMessage() and "the parser fell over" in caplog.text
    assert "my secret note" not in caplog.text

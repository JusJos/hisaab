from datetime import datetime, timedelta, timezone

import pytest

from app.auth import normalise_phone, token_hash
from app.errors import BadRequest

from .conftest import sign_in


@pytest.mark.parametrize("raw", ["9876543210", "98765 43210", "098765-43210", "+91 98765 43210", "919876543210",
                                 "(+91) 98765-43210"])
def test_indian_numbers_normalise_to_e164(raw):
    assert normalise_phone(raw) == "+919876543210"


@pytest.mark.parametrize("raw", ["", "12345", "5876543210", "abcdefghij", "+0123456789", "98765432101234567"])
def test_bad_numbers_are_refused(raw):
    with pytest.raises(BadRequest):
        normalise_phone(raw)


def test_other_countries_need_a_plus():
    assert normalise_phone("+44 7700 900123") == "+447700900123"


def test_sign_in_with_a_code(client, sms):
    r = client.post("/api/auth/code", json={"phone": "98765 43210"})
    assert r.status_code == 202
    code = r.json()["test_code"]
    assert sms.outbox == [("+919876543210", f"{code} is your Hisaab code. It expires in 5 minutes. Don't share it.")]

    r = client.post("/api/auth/verify", json={"phone": "+919876543210", "code": code, "device": "iPhone"})
    assert r.status_code == 200 and r.json()["new"] is True
    cookie = r.headers["set-cookie"].lower()
    assert "httponly" in cookie and "samesite=lax" in cookie
    me = client.get("/api/me")  # the cookie alone signs in a GET
    assert me.status_code == 200
    assert me.json()["phone"] == "+919876543210"
    assert [d["name"] for d in me.json()["devices"]] == ["iPhone"]


def test_second_sign_in_is_the_same_user_on_a_new_device(client):
    a = sign_in(client, "9876543210", "phone")
    client.app.state.redis.flushdb()  # skip the 30 s gap between codes
    b = sign_in(client, "9876543210", "laptop")
    assert a.id == b.id and a.device_id != b.device_id
    assert len(b.get("/api/me").json()["devices"]) == 2


def test_a_code_works_once(client):
    code = client.post("/api/auth/code", json={"phone": "9876543210"}).json()["test_code"]
    assert client.post("/api/auth/verify", json={"phone": "9876543210", "code": code}).status_code == 200
    r = client.post("/api/auth/verify", json={"phone": "9876543210", "code": code})
    assert r.status_code == 400 and r.json()["error"] == "code_expired"


def test_wrong_codes_are_counted_even_though_the_request_fails(client):
    code = client.post("/api/auth/code", json={"phone": "9876543210"}).json()["test_code"]
    wrong = f"{(int(code) + 1) % 1_000_000:06d}"
    for left in (4, 3, 2, 1, 0):
        r = client.post("/api/auth/verify", json={"phone": "9876543210", "code": wrong})
        assert r.status_code == 400 and f"{left} tr" in r.json()["message"]
    r = client.post("/api/auth/verify", json={"phone": "9876543210", "code": code})  # the right code, too late
    assert r.status_code == 429 and r.json()["error"] == "code_locked"


def test_codes_expire(client, conn):
    code = client.post("/api/auth/code", json={"phone": "9876543210"}).json()["test_code"]
    conn.execute("UPDATE otp_codes SET expires_at = %s", (datetime.now(timezone.utc) - timedelta(seconds=1),))
    r = client.post("/api/auth/verify", json={"phone": "9876543210", "code": code})
    assert r.json()["error"] == "code_expired"


def test_only_a_hash_of_the_code_is_stored(client, conn):
    code = client.post("/api/auth/code", json={"phone": "9876543210"}).json()["test_code"]
    stored = conn.execute("SELECT code_hash FROM otp_codes").fetchone()["code_hash"]
    assert code.encode() not in bytes(stored) and len(stored) == 32


def test_asking_again_within_30_seconds_is_refused(client):
    assert client.post("/api/auth/code", json={"phone": "9876543210"}).status_code == 202
    r = client.post("/api/auth/code", json={"phone": "9876543210"})
    assert r.status_code == 429 and 1 <= int(r.headers["retry-after"]) <= 30


def test_one_address_cannot_flood_many_numbers(client):
    for i in range(20):
        assert client.post("/api/auth/code", json={"phone": f"98765{i:05d}"}).status_code == 202
    assert client.post("/api/auth/code", json={"phone": "9999999999"}).status_code == 429


def test_one_number_gets_at_most_5_codes_an_hour(client):
    redis = client.app.state.redis
    for _ in range(5):
        redis.delete("rl:otp:gap:+919876543210")
        assert client.post("/api/auth/code", json={"phone": "9876543210"}).status_code == 202
    redis.delete("rl:otp:gap:+919876543210")
    assert client.post("/api/auth/code", json={"phone": "9876543210"}).status_code == 429


def test_signed_out_requests_get_401(client):
    assert client.get("/api/me").status_code == 401
    assert client.get("/api/me", headers={"Authorization": "Bearer nope"}).status_code == 401


def test_cookie_writes_need_the_app_header(client):
    code = client.post("/api/auth/code", json={"phone": "9876543210"}).json()["test_code"]
    client.post("/api/auth/verify", json={"phone": "9876543210", "code": code})
    r = client.patch("/api/me", json={"name": "Asha"})  # what a forged cross-site form would look like
    assert r.status_code == 403 and r.json()["error"] == "csrf"
    assert client.patch("/api/me", json={"name": "Asha"}, headers={"X-Hisaab-Client": "web"}).status_code == 200
    assert client.get("/api/me").json()["name"] == "Asha"


def test_sign_out_ends_the_session_at_once(client, user):
    assert user.post("/api/auth/sign-out").status_code == 204
    assert user.get("/api/me").status_code == 401


def test_removing_a_lost_phone_signs_it_out(client):
    phone = sign_in(client, "9876543210", "lost phone")
    client.app.state.redis.flushdb()
    laptop = sign_in(client, "9876543210", "laptop")
    assert laptop.delete(f"/api/devices/{phone.device_id}").status_code == 204
    assert phone.get("/api/me").status_code == 401
    assert laptop.get("/api/me").status_code == 200


def test_a_quick_add_key_cannot_read_the_wallet(client, user, conn):
    conn.execute("INSERT INTO sessions (token_hash, user_id, device_id, scope, expires_at) "
                 "VALUES (%s, %s, %s, 'add', now() + interval '1 day')", (token_hash("add-key"), user.id, user.device_id))
    r = client.get("/api/me", headers={"Authorization": "Bearer add-key"})
    assert r.status_code == 403 and r.json()["error"] == "scope"


def test_errors_have_one_shape(client):
    r = client.post("/api/auth/code", json={"phone": "123"})
    assert r.status_code == 400 and r.json() == {"error": "bad_phone", "message": "That doesn't look like a phone number"}
    r = client.post("/api/auth/code", json={})
    assert r.status_code == 422 and r.json()["error"] == "invalid"

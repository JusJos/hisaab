"""Free sign-in with passkeys, and recovery codes for a lost phone. The passkey is a software one (authenticator.py)
that builds the browser's messages by hand, so these tests also pin the wire format."""
import re
from dataclasses import replace

from .authenticator import Passkey, unb64

H = {"X-Hisaab-Client": "test"}
CODE = re.compile(r"^[2-9A-HJ-NP-Z]{4}(-[2-9A-HJ-NP-Z]{4}){3}$")


def start_sign_up(client, name="Meher"):
    r = client.post("/api/auth/passkey/new-options", json={"name": name}, headers=H)
    assert r.status_code == 200, r.text
    return r.json()


def sign_up(client, key=None, name="Meher", device="iPhone"):
    key = key or Passkey()
    start = start_sign_up(client, name)
    r = client.post("/api/auth/passkey/new", headers=H,
                    json={"ticket": start["ticket"], "credential": key.create(start["options"]), "device": device})
    assert r.status_code == 200, r.text
    return key, r.json(), r.cookies["hisaab_session"]


def start_sign_in(client):
    r = client.post("/api/auth/passkey/options", headers=H)
    assert r.status_code == 200, r.text
    return r.json()


def sign_in(client, key, **kw):
    start = start_sign_in(client)
    return client.post("/api/auth/passkey", headers=H,
                       json={"ticket": start["ticket"], "credential": key.get(start["options"], **kw), "device": "laptop"})


def bearer(token):
    return {**H, "Authorization": f"Bearer {token}"}


def test_the_sign_in_screen_offers_phone_codes_only_with_an_sms_sender(client, app, monkeypatch):
    assert client.get("/api/auth/methods").json() == {"passkey": True, "phone": True, "phone_test": True,
                                                      "invite": False}
    monkeypatch.setattr(app.state, "settings", replace(app.state.settings, sms="off"))
    assert client.get("/api/auth/methods").json() == {"passkey": True, "phone": False, "phone_test": False,
                                                      "invite": False}
    r = client.post("/api/auth/code", json={"phone": "9876543210"})
    assert r.status_code == 404 and r.json()["error"] == "phone_off"


def test_sign_up_with_a_passkey_needs_no_phone(client, conn):
    start = start_sign_up(client)
    options = start["options"]
    assert options["rp"] == {"id": "localhost", "name": "Fold"}
    assert options["authenticatorSelection"]["residentKey"] == "required"  # sign in later without a username
    assert options["authenticatorSelection"]["userVerification"] == "required"  # Face ID / fingerprint / lock
    assert options["user"]["name"] == "Meher"

    key, body, _ = sign_up(client)
    assert body["new"] is True and CODE.match(body["recovery_code"])
    me = client.get("/api/me").json()  # the cookie came with the answer
    assert me["phone"] is None and me["name"] == "Meher"
    assert me["passkeys"] == 1 and me["has_recovery_code"] is True
    row = conn.execute("SELECT * FROM passkeys").fetchone()
    assert bytes(row["id"]) == key.id and row["name"] == "iPhone" and row["transports"] == ["internal", "hybrid"]
    stored = conn.execute("SELECT code_hash FROM recovery_codes").fetchone()["code_hash"]
    assert body["recovery_code"].encode() not in bytes(stored)


def test_a_passkey_signs_in_to_the_same_account_on_a_new_device(client, conn):
    key, made, _ = sign_up(client)
    client.cookies.clear()
    r = sign_in(client, key)
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["user_id"] == made["user_id"] and body["device_id"] != made["device_id"]
    assert body["new"] is False and "recovery_code" not in body
    assert client.get("/api/me").json()["id"] == made["user_id"]
    row = conn.execute("SELECT sign_count, last_used FROM passkeys").fetchone()
    assert row["sign_count"] == 1 and row["last_used"] is not None


def test_signing_in_needs_no_username(client):
    sign_up(client)
    options = start_sign_in(client)["options"]
    assert options.get("allowCredentials", []) == [] and options["userVerification"] == "required"


def test_a_ticket_works_once(client):
    start = start_sign_up(client)
    first = client.post("/api/auth/passkey/new", headers=H,
                        json={"ticket": start["ticket"], "credential": Passkey().create(start["options"])})
    assert first.status_code == 200
    again = client.post("/api/auth/passkey/new", headers=H,
                        json={"ticket": start["ticket"], "credential": Passkey().create(start["options"])})
    assert again.status_code == 400 and again.json()["error"] == "passkey_expired"

    key, _, _ = sign_up(client, name="Rohan")
    start = start_sign_in(client)
    answer = key.get(start["options"])
    assert client.post("/api/auth/passkey", headers=H, json={"ticket": start["ticket"], "credential": answer}).status_code == 200
    replay = client.post("/api/auth/passkey", headers=H, json={"ticket": start["ticket"], "credential": answer})
    assert replay.json()["error"] == "passkey_expired"


def test_a_sign_up_ticket_cannot_sign_in(client):
    key, _, _ = sign_up(client)
    start = start_sign_up(client, "Rohan")
    r = client.post("/api/auth/passkey", headers=H, json={"ticket": start["ticket"], "credential": key.get(start["options"])})
    assert r.json()["error"] == "passkey_expired"


def test_a_look_alike_site_cannot_use_the_answer(client):
    start = start_sign_up(client)
    r = client.post("/api/auth/passkey/new", headers=H, json={
        "ticket": start["ticket"], "credential": Passkey().create(start["options"], origin="https://hisaab-login.example")})
    assert r.status_code == 400 and r.json()["error"] == "passkey_failed"

    start = start_sign_up(client)
    r = client.post("/api/auth/passkey/new", headers=H, json={
        "ticket": start["ticket"], "credential": Passkey().create(start["options"], rp_id="hisaab-login.example")})
    assert r.json()["error"] == "passkey_failed"

    key, _, _ = sign_up(client)
    assert sign_in(client, key, origin="https://hisaab-login.example").json()["error"] == "passkey_failed"


def test_face_id_or_the_screen_lock_is_required(client):
    start = start_sign_up(client)
    r = client.post("/api/auth/passkey/new", headers=H,
                    json={"ticket": start["ticket"], "credential": Passkey().create(start["options"], uv=False)})
    assert r.json()["error"] == "passkey_failed"
    key, _, _ = sign_up(client)
    assert sign_in(client, key, uv=False).json()["error"] == "passkey_failed"


def test_a_forged_signature_is_refused(client):
    key, _, _ = sign_up(client)
    forger = Passkey()  # knows the credential id and user handle, not the private key
    forger.id, forger.user_handle, forger.rp_id = key.id, key.user_handle, key.rp_id
    assert sign_in(client, forger).json()["error"] == "passkey_failed"


def test_a_cloned_key_is_caught_by_its_counter(client):
    key, _, _ = sign_up(client)
    assert sign_in(client, key).status_code == 200  # counter 1
    assert sign_in(client, key).status_code == 200  # counter 2
    assert sign_in(client, key, counter=1).json()["error"] == "passkey_failed"


def test_synced_passkeys_count_nothing_and_still_work(client, conn):
    key = Passkey(counts=False, synced=True)
    sign_up(client, key)
    assert sign_in(client, key).status_code == 200
    assert sign_in(client, key).status_code == 200
    assert conn.execute("SELECT synced, sign_count FROM passkeys").fetchone() == {"synced": True, "sign_count": 0}


def test_an_unknown_passkey_says_so(client):
    stranger = Passkey()
    stranger.rp_id, stranger.user_handle = "localhost", b"0123456789abcdef"
    assert sign_in(client, stranger).json()["error"] == "passkey_unknown"


def test_the_user_handle_must_match_the_passkey(client):
    key, _, _ = sign_up(client)
    _, other, _ = sign_up(client, name="Rohan")
    from uuid import UUID
    key.user_handle = UUID(other["user_id"]).bytes
    assert sign_in(client, key).json()["error"] == "passkey_failed"


def test_broken_messages_are_a_400_not_a_crash(client):
    start = start_sign_up(client)
    r = client.post("/api/auth/passkey/new", headers=H, json={"ticket": start["ticket"], "credential": {"id": "x"}})
    assert r.status_code == 400 and r.json()["error"] == "passkey_failed"
    start = start_sign_in(client)
    r = client.post("/api/auth/passkey", headers=H, json={"ticket": start["ticket"], "credential": {}})
    assert r.status_code == 400 and r.json()["error"] == "passkey_failed"
    r = client.post("/api/auth/passkey", headers=H, json={"ticket": "made-up", "credential": {}})
    assert r.json()["error"] == "passkey_expired"


def test_adding_and_removing_passkeys(client):
    first, _, _ = sign_up(client)
    start = client.post("/api/passkeys/options", headers=H).json()
    assert [unb64(c["id"]) for c in start["options"]["excludeCredentials"]] == [first.id]  # no twin on one phone
    second = Passkey()
    r = client.post("/api/passkeys", headers=H,
                    json={"ticket": start["ticket"], "credential": second.create(start["options"]), "device": "iPad"})
    assert r.status_code == 201 and [p["name"] for p in r.json()] == ["iPhone", "iPad"]

    start = client.post("/api/passkeys/options", headers=H).json()
    again = client.post("/api/passkeys", headers=H, json={"ticket": start["ticket"], "credential": second.create(start["options"])})
    assert again.json()["error"] == "passkey_exists"

    ids = [p["id"] for p in client.get("/api/passkeys").json()]
    assert client.delete(f"/api/passkeys/{ids[0]}", headers=H).status_code == 204
    assert client.delete(f"/api/passkeys/{ids[0]}", headers=H).status_code == 404
    last = client.delete(f"/api/passkeys/{ids[1]}", headers=H)
    assert last.status_code == 400 and last.json()["error"] == "last_passkey"
    assert sign_in(client, first).json()["error"] == "passkey_unknown"  # a removed passkey signs nobody in
    assert sign_in(client, second).status_code == 200


def test_one_users_ticket_is_useless_to_another(client):
    _, _, meher = sign_up(client)
    _, _, rohan = sign_up(client, name="Rohan")
    client.cookies.clear()
    start = client.post("/api/passkeys/options", headers=bearer(meher)).json()
    r = client.post("/api/passkeys", headers=bearer(rohan),
                    json={"ticket": start["ticket"], "credential": Passkey().create(start["options"])})
    assert r.json()["error"] == "passkey_expired"


def test_a_phone_account_can_add_a_passkey(client, user):
    start = user.post("/api/passkeys/options").json()
    assert start["options"]["user"]["name"] == "+919876543210"
    key = Passkey()
    assert user.post("/api/passkeys", json={"ticket": start["ticket"], "credential": key.create(start["options"])}).status_code == 201
    assert user.get("/api/me").json()["has_recovery_code"] is False
    assert sign_in(client, key).json()["user_id"] == user.id
    only = user.get("/api/passkeys").json()[0]["id"]
    assert user.delete(f"/api/passkeys/{only}").status_code == 204  # the phone number still signs in


def test_a_recovery_code_signs_in_once_and_is_replaced(client):
    _, made, _ = sign_up(client)
    code = made["recovery_code"]
    client.cookies.clear()
    r = client.post("/api/auth/recover", headers=H, json={"code": code.lower().replace("-", " "), "device": "new phone"})
    assert r.status_code == 200, r.text
    assert r.json()["user_id"] == made["user_id"]
    fresh = r.json()["recovery_code"]
    assert CODE.match(fresh) and fresh != code
    assert client.get("/api/me").status_code == 200
    old = client.post("/api/auth/recover", headers=H, json={"code": code})
    assert old.status_code == 400 and old.json()["error"] == "recovery_wrong"
    assert client.post("/api/auth/recover", headers=H, json={"code": fresh}).status_code == 200


def test_recovery_guesses_are_limited(client):
    for _ in range(10):
        assert client.post("/api/auth/recover", headers=H, json={"code": "AAAA-BBBB-CCCC-DDDD"}).status_code == 400
    r = client.post("/api/auth/recover", headers=H, json={"code": "AAAA-BBBB-CCCC-DDDD"})
    assert r.status_code == 429 and int(r.headers["Retry-After"]) > 0


def test_a_new_recovery_code_retires_the_old_one(client):
    _, made, _ = sign_up(client)
    fresh = client.post("/api/recovery-code", headers=H).json()["recovery_code"]
    client.cookies.clear()
    assert client.post("/api/auth/recover", headers=H, json={"code": made["recovery_code"]}).status_code == 400
    assert client.post("/api/auth/recover", headers=H, json={"code": fresh}).status_code == 200


def test_making_accounts_is_rate_limited(client):
    for i in range(10):
        start_sign_up(client, f"Person {i}")
    r = client.post("/api/auth/passkey/new-options", json={"name": "One more"}, headers=H)
    assert r.status_code == 429


def test_a_name_is_needed(client):
    r = client.post("/api/auth/passkey/new-options", json={"name": "   "}, headers=H)
    assert r.status_code == 400 and r.json()["error"] == "name_needed"


def test_sign_in_requests_need_the_app_header(client):
    r = client.post("/api/auth/passkey/options")
    assert r.status_code == 403 and r.json()["error"] == "csrf"

"""Sign-up by invite only: the code goes by email to the owner and nowhere else; it works once; asking is limited;
existing accounts sign in as before; phone codes can't make new accounts behind the invite's back."""
import re

import pytest
from fastapi.testclient import TestClient

from app import auth, reminders
from app.config import Settings
from app.mail import TestMailer
from app.main import create_app

from .authenticator import Passkey
from .conftest import DB_URL
from .test_passkeys import H, sign_in

INVITE = re.compile(r"Invite code: ([2-9A-HJ-NP-Z]{4}-[2-9A-HJ-NP-Z]{4})")


@pytest.fixture(scope="module")
def mailer() -> TestMailer:
    return TestMailer()


@pytest.fixture(scope="module")
def phone() -> auth.TestSms:
    return auth.TestSms()


@pytest.fixture(scope="module")
def closed(redis_url, mailer, phone, app):  # app: the shared app's per-test cleanup runs too
    settings = Settings(database_url=DB_URL, redis_url=redis_url, secret=b"test-secret", sms="test", reminders=False,
                        invite_only=True, owner_email="owner@example.com", site="https://fold.example")
    with TestClient(create_app(settings, sms=phone, push=reminders.TestPush(), mailer=mailer)) as c:
        yield c


@pytest.fixture(autouse=True)
def empty_outbox(mailer: TestMailer):
    mailer.outbox.clear()
    mailer.fail = False


def ask(c) -> str:
    """Asks for an invite and reads it from the owner's email."""
    r = c.post("/api/auth/invite", headers=H)
    assert r.status_code == 200, r.text
    return INVITE.search(c.app.state.mailer.outbox[-1][2]).group(1)


def start(c, invite=None, name="Rohan"):
    return c.post("/api/auth/passkey/new-options", json={"name": name, "invite": invite}, headers=H)


def finish(c, started, key=None):
    key = key or Passkey()
    return c.post("/api/auth/passkey/new", headers=H,
                  json={"ticket": started["ticket"], "credential": key.create(started["options"]), "device": "iPhone"})


def test_the_sign_in_screen_knows_sign_up_needs_an_invite(closed, client):
    assert closed.get("/api/auth/methods").json()["invite"] is True
    assert client.get("/api/auth/methods").json()["invite"] is False


def test_no_account_without_an_invite(closed, conn):
    for invite in (None, "", "ABCD-EFGH"):
        r = start(closed, invite)
        assert r.status_code == 400 and r.json()["error"] == "invite_bad"
    assert conn.execute("SELECT count(*) AS n FROM users").fetchone()["n"] == 0


def test_the_code_goes_only_to_the_owners_email(closed, mailer):
    r = closed.post("/api/auth/invite", headers=H)
    assert r.json() == {"sent": True}
    [(to, subject, text)] = mailer.outbox
    code = INVITE.search(text).group(1)
    assert to == "owner@example.com" and "https://fold.example" in text and "48 hours" in text
    assert code not in r.text and code not in subject


def test_an_invite_makes_one_account(closed, conn):
    code = ask(closed)
    r = finish(closed, start(closed, code).json())
    assert r.status_code == 200 and r.json()["new"] is True
    again = start(closed, code, name="Meher")
    assert again.status_code == 400 and again.json()["error"] == "invite_bad"
    assert conn.execute("SELECT count(*) AS n FROM users").fetchone()["n"] == 1


def test_the_code_is_used_up_only_when_the_passkey_is_saved(closed):
    code = ask(closed)
    start(closed, code)  # Face ID cancelled: nothing saved, the code still works
    first, second = start(closed, code).json(), start(closed, code).json()
    assert finish(closed, first).status_code == 200
    r = finish(closed, second)  # two sign-ups can't share one code
    assert r.status_code == 400 and r.json()["error"] == "invite_bad"


def test_a_code_can_be_typed_loosely(closed):
    code = ask(closed)
    assert start(closed, f" {code.lower().replace('-', ' ')} ").status_code == 200


def test_asking_is_limited(closed):
    for _ in range(3):
        assert closed.post("/api/auth/invite", headers=H).status_code == 200
    r = closed.post("/api/auth/invite", headers=H)
    assert r.status_code == 429 and r.headers["Retry-After"]


def test_asking_needs_the_app_header(closed, mailer):
    assert closed.post("/api/auth/invite").status_code == 403
    assert mailer.outbox == []


def test_a_failed_email_leaves_no_working_code(closed, mailer):
    mailer.fail = True
    r = closed.post("/api/auth/invite", headers=H)
    assert r.status_code == 400 and r.json()["error"] == "invite_not_sent"
    assert not [k for k in closed.app.state.redis.scan_iter("inv:*") if not k.startswith(b"inv:ask")]


def test_people_with_an_account_sign_in_as_before(closed):
    key = Passkey()
    assert finish(closed, start(closed, ask(closed)).json(), key).status_code == 200
    closed.cookies.clear()
    assert sign_in(closed, key).status_code == 200


def test_phone_codes_cannot_make_new_accounts(closed, conn):
    code = closed.post("/api/auth/code", json={"phone": "9876543210"}).json()["test_code"]
    r = closed.post("/api/auth/verify", json={"phone": "9876543210", "code": code})
    assert r.status_code == 400 and r.json()["error"] == "invite_needed"
    assert conn.execute("SELECT count(*) AS n FROM users").fetchone()["n"] == 0
    conn.execute("INSERT INTO users (phone, name) VALUES ('+919123456780', 'Asha')")  # autocommit
    code = closed.post("/api/auth/code", json={"phone": "9123456780"}).json()["test_code"]
    assert closed.post("/api/auth/verify", json={"phone": "9123456780", "code": code}).status_code == 200


def test_open_sign_up_has_no_invites(client):
    r = client.post("/api/auth/invite", headers=H)
    assert r.status_code == 400 and r.json()["error"] == "invites_off"

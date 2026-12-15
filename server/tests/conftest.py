"""Tests run against real PostgreSQL and Redis: the double-entry trigger, row locks and rate-limit windows are
database behaviour, and a mock would only test the mock.

HISAAB_TEST_DATABASE_URL picks the database (default: hisaab_test on localhost). Redis: HISAAB_TEST_REDIS_URL,
or a redis-server is started on a free port for the session (REDIS_SERVER names the binary)."""
from __future__ import annotations

import os
import shutil
import socket
import subprocess
import time
from pathlib import Path
from typing import Iterator

import psycopg
import pytest
import redis
from fastapi.testclient import TestClient

from app.auth import TestSms
from app.config import Settings
from app.main import create_app
from app.reminders import TestPush

DB_URL = os.environ.get("HISAAB_TEST_DATABASE_URL", "postgresql://postgres:dopp_dev@localhost:5432/hisaab_test")
WINDOWS_REDIS = Path(r"C:\Users\Public\fold\redis\Redis-8.12.2-Windows-x64-msys2\redis-server.exe")


def _free_port() -> int:
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


@pytest.fixture(scope="session")
def redis_url() -> Iterator[str]:
    if url := os.environ.get("HISAAB_TEST_REDIS_URL"):
        yield url
        return
    binary = os.environ.get("REDIS_SERVER") or shutil.which("redis-server") or str(WINDOWS_REDIS)
    port = _free_port()
    proc = subprocess.Popen([binary, "--port", str(port), "--save", "", "--appendonly", "no"],
                            stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    url = f"redis://127.0.0.1:{port}/0"
    client = redis.Redis.from_url(url)
    for _ in range(100):
        try:
            client.ping()
            break
        except redis.ConnectionError:
            time.sleep(0.05)
    else:
        proc.kill()
        raise RuntimeError("redis-server did not start")
    yield url
    proc.terminate()
    proc.wait(10)


@pytest.fixture(scope="session")
def sms() -> TestSms:
    return TestSms()


@pytest.fixture(scope="session")
def push() -> TestPush:
    return TestPush()


@pytest.fixture(scope="session")
def app(redis_url: str, sms: TestSms, push: TestPush):
    settings = Settings(database_url=DB_URL, redis_url=redis_url, secret=b"test-secret", sms="test", reminders=False)
    application = create_app(settings, sms=sms, push=push)
    with TestClient(application) as client:  # runs the lifespan once: schema, pool, Redis, the C++ core
        application.state.test_client = client
        yield application


@pytest.fixture(autouse=True)
def clean(app) -> None:
    with app.state.db.tx() as conn:
        conn.execute("TRUNCATE users, otp_codes CASCADE")
    app.state.redis.flushdb()
    app.state.sms.outbox.clear()
    app.state.push.sent.clear()
    app.state.push.gone.clear()


@pytest.fixture
def client(app) -> TestClient:
    c = app.state.test_client
    c.cookies.clear()
    return c


@pytest.fixture
def conn(app) -> Iterator[psycopg.Connection]:
    """A connection outside the API, in autocommit: what a test writes is visible to the API at once."""
    with app.state.db.pool.connection() as c:
        c.autocommit = True
        try:
            yield c
        finally:
            c.autocommit = False


class User:
    """A signed-in user, talking to the API with a Bearer token."""

    def __init__(self, client: TestClient, token: str, user_id: str, device_id: str):
        self.client, self.token, self.id, self.device_id = client, token, user_id, device_id
        self.headers = {"Authorization": f"Bearer {token}"}

    def get(self, path: str, **kw):
        return self.client.get(path, headers=self.headers, **kw)

    def post(self, path: str, json=None, **kw):
        return self.client.post(path, json=json, headers=self.headers, **kw)

    def patch(self, path: str, json=None, **kw):
        return self.client.patch(path, json=json, headers=self.headers, **kw)

    def put(self, path: str, json=None, **kw):
        return self.client.put(path, json=json, headers=self.headers, **kw)

    def delete(self, path: str, **kw):
        return self.client.delete(path, headers=self.headers, **kw)


def sign_in(client: TestClient, phone: str, device: str = "test phone") -> User:
    r = client.post("/api/auth/code", json={"phone": phone})
    assert r.status_code == 202, r.text
    r = client.post("/api/auth/verify", json={"phone": phone, "code": r.json()["test_code"], "device": device})
    assert r.status_code == 200, r.text
    token = r.cookies["hisaab_session"]
    client.cookies.clear()  # each User speaks with its own Bearer token
    return User(client, token, r.json()["user_id"], r.json()["device_id"])


@pytest.fixture
def user(client) -> User:
    return sign_in(client, "9876543210")


@pytest.fixture
def other(client) -> User:
    return sign_in(client, "9123456780")

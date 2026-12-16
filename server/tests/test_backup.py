"""Backups: a dump of the test database restores into an empty one with the same books; old dumps are pruned;
the password never reaches the command line."""
import os
import subprocess
import threading
import time
from datetime import datetime, timedelta
from http.server import BaseHTTPRequestHandler, HTTPServer

import psycopg
import pytest
from psycopg.conninfo import conninfo_to_dict, make_conninfo

from app.backup import BackupScheduler, _connection, backups, find_tool, make_backup, upload

from .conftest import DB_URL
from .test_entries import chai

TABLES = ("users", "passkeys", "devices", "entries", "postings", "cards")


def counts(url):
    with psycopg.connect(url) as c:
        return {t: c.execute(f"SELECT count(*) FROM {t}").fetchone()[0] for t in TABLES}


def tools_match_server():
    """pg_dump refuses to dump a newer server; CI runners carry an older client, so this test runs where they match."""
    pg_dump = find_tool("pg_dump")
    if not pg_dump or not find_tool("pg_restore"):
        return False
    client = subprocess.run([pg_dump, "--version"], capture_output=True, text=True).stdout.split()[-1].split(".")[0]
    with psycopg.connect(DB_URL) as c:
        server = str(c.execute("SHOW server_version_num").fetchone()[0])[:2]
    return client == server


@pytest.mark.skipif(not tools_match_server(), reason="needs pg_dump/pg_restore of the server's major version")
def test_a_backup_restores_into_an_empty_database(user, tmp_path):
    card = user.post("/api/cards", {"name": "Nimbus Card"}).json()
    for i in range(3):
        assert user.post("/api/entries", chai(note=f"chai {i}")).status_code == 201
    assert user.post("/api/entries", chai(account=card["id"], note="lunch", amount_paise=25000)).status_code == 201
    before = counts(DB_URL)

    path = make_backup(DB_URL, tmp_path)
    assert path.exists() and path.stat().st_size > 0 and not list(tmp_path.glob("*.part"))

    parts = conninfo_to_dict(DB_URL)
    scratch = make_conninfo(**{**parts, "dbname": "hisaab_restore_check"})
    with psycopg.connect(make_conninfo(**{**parts, "dbname": "postgres"}), autocommit=True) as admin:
        admin.execute("DROP DATABASE IF EXISTS hisaab_restore_check")
        admin.execute("CREATE DATABASE hisaab_restore_check")
    try:
        dsn, env = _connection(scratch)
        subprocess.run([find_tool("pg_restore"), "--no-owner", "--dbname", dsn, str(path)], env=env, check=True,
                       capture_output=True)
        assert counts(scratch) == before
        with psycopg.connect(scratch) as c:  # the restored books still balance
            assert c.execute("SELECT coalesce(sum(paise), 0) FROM postings").fetchone()[0] == 0
    finally:
        with psycopg.connect(make_conninfo(**{**parts, "dbname": "postgres"}), autocommit=True) as admin:
            admin.execute("DROP DATABASE IF EXISTS hisaab_restore_check")


def test_only_the_newest_14_are_kept(tmp_path, monkeypatch):
    for day in range(1, 17):
        (tmp_path / f"hisaab_2026-11-{day:02d}_030000.dump").write_bytes(b"old")

    def fake_dump(args, **kw):
        open(args[args.index("--file") + 1], "wb").write(b"new")

    monkeypatch.setattr("app.backup.find_tool", lambda name: name)
    monkeypatch.setattr("app.backup.subprocess.run", fake_dump)
    newest = make_backup(DB_URL, tmp_path, now=datetime(2026, 12, 15, 3, 0))
    kept = backups(tmp_path)
    assert len(kept) == 14 and kept[-1] == newest
    assert kept[0].name == "hisaab_2026-11-04_030000.dump"  # the three oldest went


def test_a_failed_dump_leaves_no_file(tmp_path, monkeypatch):
    def failing(args, **kw):
        open(args[args.index("--file") + 1], "wb").write(b"half")
        raise subprocess.CalledProcessError(1, args, stderr=b"connection refused")

    monkeypatch.setattr("app.backup.find_tool", lambda name: name)
    monkeypatch.setattr("app.backup.subprocess.run", failing)
    with pytest.raises(RuntimeError, match="connection refused"):
        make_backup(DB_URL, tmp_path)
    assert list(tmp_path.iterdir()) == []


def test_the_password_goes_in_the_environment_not_the_command_line():
    dsn, env = _connection("postgresql://postgres:s3cret@db.example:5432/hisaab")
    assert "s3cret" not in dsn and conninfo_to_dict(dsn)["dbname"] == "hisaab"
    assert env["PGPASSWORD"] == "s3cret"


def test_a_backup_is_due_once_a_day(tmp_path):
    scheduler = BackupScheduler(DB_URL, tmp_path / "none-yet", redis_client=None)
    assert scheduler.due()
    scheduler.folder = tmp_path
    fresh = tmp_path / "hisaab_2026-12-15_030000.dump"
    fresh.write_bytes(b"x")
    assert not scheduler.due()
    day_old = time.time() - timedelta(days=1, minutes=1).total_seconds()
    os.utime(fresh, (day_old, day_old))
    assert scheduler.due()


def put_server(status: int):
    """A local stand-in for Object Storage: keeps what is PUT to it, answers with the given status."""
    got: dict[str, bytes] = {}

    class Handler(BaseHTTPRequestHandler):
        def do_PUT(self):
            got[self.path] = self.rfile.read(int(self.headers["Content-Length"]))
            self.send_response(status)
            self.end_headers()

        def log_message(self, *args):
            pass

    server = HTTPServer(("127.0.0.1", 0), Handler)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    return server, got


def test_a_backup_is_uploaded_under_its_own_name(tmp_path):
    server, got = put_server(200)
    dump = tmp_path / "hisaab_2026-12-16_010000.dump"
    dump.write_bytes(b"the whole database")
    try:
        upload(dump, f"http://127.0.0.1:{server.server_port}/p/secret-token/n/ns/b/fold-backups/o/")
    finally:
        server.shutdown()
    assert got == {"/p/secret-token/n/ns/b/fold-backups/o/hisaab_2026-12-16_010000.dump": b"the whole database"}


def test_a_refused_upload_is_logged_without_the_secret_link(tmp_path, caplog):
    server, _ = put_server(403)
    dump = tmp_path / "hisaab_2026-12-16_010000.dump"
    dump.write_bytes(b"x")
    url = f"http://127.0.0.1:{server.server_port}/p/secret-token/o/"
    try:
        sent = BackupScheduler(DB_URL, tmp_path, None, upload_url=url).send(dump)
    finally:
        server.shutdown()
    assert sent is False and dump.exists()  # the local copy stays
    assert "upload failed" in caplog.text and "secret-token" not in caplog.text

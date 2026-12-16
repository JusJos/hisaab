"""Backups of the whole database with pg_dump: one a day while the server runs, the newest 14 kept.

Turned on by HISAAB_BACKUP_DIR. With HISAAB_BACKUP_UPLOAD_URL each new backup is also uploaded (an HTTP PUT to
that URL + the file name: an Oracle Object Storage write-only pre-authenticated link), so losing the server
doesn't lose the books; a failed upload is logged and the local copy stays. A backup is pg_dump's custom format (compressed; pg_restore can bring back the
whole database or one table). It's written under a temporary name and renamed only when complete, so a crash
mid-dump never leaves a file that looks like a backup but isn't. The password goes to pg_dump in its
environment, not on the command line, where other programs on the machine could read it.

    python -m app.backup             make one now (uses HISAAB_DATABASE_URL and HISAAB_BACKUP_DIR)
    python -m app.backup --list      list the backups
    python -m app.backup --upload    upload the newest one now (uses HISAAB_BACKUP_UPLOAD_URL)

Restore into an empty database: pg_restore --no-owner -d <database url> <file>
"""
from __future__ import annotations

import logging
import os
import shutil
import subprocess
import sys
import threading
import urllib.request
from datetime import datetime, timedelta
from pathlib import Path

from psycopg.conninfo import conninfo_to_dict, make_conninfo

log = logging.getLogger("hisaab.backup")
KEEP = 14
EVERY = timedelta(days=1)
WINDOWS_PG = Path(r"C:\Users\Public\dopp\pgbin\pgsql\bin")  # this project's development machine


def find_tool(name: str) -> str | None:
    """pg_dump / pg_restore: HISAAB_PG_BIN, else PATH, else the development machine's copy."""
    exe = name + (".exe" if sys.platform == "win32" else "")
    if folder := os.environ.get("HISAAB_PG_BIN"):
        return str(Path(folder) / exe)
    return shutil.which(name) or (str(WINDOWS_PG / exe) if (WINDOWS_PG / exe).exists() else None)


def _connection(database_url: str) -> tuple[str, dict[str, str]]:
    """The URL without its password, and an environment that carries the password instead."""
    parts = conninfo_to_dict(database_url)
    password = parts.pop("password", None)
    env = {**os.environ, **({"PGPASSWORD": str(password)} if password else {})}
    return make_conninfo(**{k: str(v) for k, v in parts.items()}), env


def backups(folder: Path) -> list[Path]:
    return sorted(folder.glob("hisaab_*.dump"))  # names sort by time


def make_backup(database_url: str, folder: Path, keep: int = KEEP, now: datetime | None = None) -> Path:
    pg_dump = find_tool("pg_dump")
    if not pg_dump:
        raise RuntimeError("pg_dump not found: install the PostgreSQL client or set HISAAB_PG_BIN")
    folder.mkdir(parents=True, exist_ok=True)
    final = folder / f"hisaab_{(now or datetime.now()).strftime('%Y-%m-%d_%H%M%S')}.dump"
    partial = final.with_name(final.name + ".part")
    dsn, env = _connection(database_url)
    try:
        subprocess.run([pg_dump, "--format=custom", "--no-owner", "--file", str(partial), "--dbname", dsn],
                       env=env, check=True, capture_output=True, timeout=900)
    except subprocess.CalledProcessError as e:
        partial.unlink(missing_ok=True)
        raise RuntimeError(f"pg_dump failed: {e.stderr.decode(errors='replace').strip()}") from e
    partial.replace(final)
    for old in backups(folder)[:-keep]:
        old.unlink()
    return final


def upload(path: Path, url: str, timeout_s: int = 300) -> None:
    """PUTs one backup to url + its file name. Raises on any answer other than 2xx."""
    request = urllib.request.Request(url + path.name, data=path.read_bytes(), method="PUT",
                                     headers={"Content-Type": "application/octet-stream"})
    with urllib.request.urlopen(request, timeout=timeout_s) as answer:
        if not 200 <= answer.status < 300:
            raise RuntimeError(f"upload answered {answer.status}")


class BackupScheduler:
    """Checks every hour; makes a backup when the newest is a day old. A Redis lock keeps two server processes
    from both making one."""

    def __init__(self, database_url: str, folder: Path, redis_client, check_s: int = 3600,
                 upload_url: str | None = None):
        self.url, self.folder, self.redis, self.check_s = database_url, folder, redis_client, check_s
        self.upload_url = upload_url
        self._stop = threading.Event()
        self._thread = threading.Thread(target=self._loop, name="backups", daemon=True)

    def start(self) -> None:
        self._thread.start()

    def stop(self) -> None:
        self._stop.set()
        self._thread.join(timeout=5)

    def due(self, now: datetime | None = None) -> bool:
        newest = backups(self.folder)[-1:] if self.folder.exists() else []
        return not newest or (now or datetime.now()) - datetime.fromtimestamp(newest[0].stat().st_mtime) >= EVERY

    def _loop(self) -> None:
        while True:
            try:
                if self.due() and self.redis.set("lock:backup", "1", nx=True, ex=1800):
                    written = make_backup(self.url, self.folder)
                    log.info("backup written: %s", written)
                    if self.upload_url:
                        self.send(written)
            except Exception:
                log.exception("backup failed")
            if self._stop.wait(self.check_s):
                return

    def send(self, path: Path) -> bool:
        try:
            upload(path, self.upload_url or "")
            log.info("backup uploaded: %s", path.name)
            return True
        except Exception as e:  # the URL holds a secret token: log the reason, never the URL
            log.error("backup upload failed for %s: %s", path.name, getattr(e, "reason", None) or type(e).__name__)
            return False


def main(argv: list[str]) -> int:
    from .config import Settings

    settings = Settings.from_env()
    folder = Path(os.environ.get("HISAAB_BACKUP_DIR") or "backups")
    if "--list" in argv:
        for f in backups(folder):
            print(f"{f.name}  {f.stat().st_size / 1024:,.0f} KB")
        return 0
    if "--upload" in argv:
        if not settings.backup_upload_url or not backups(folder):
            print("nothing to upload: set HISAAB_BACKUP_UPLOAD_URL and make a backup first")
            return 1
        newest = backups(folder)[-1]
        upload(newest, settings.backup_upload_url)
        print(f"uploaded {newest.name}")
        return 0
    print(make_backup(settings.database_url, folder))
    return 0


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))

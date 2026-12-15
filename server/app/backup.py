"""Backups of the whole database with pg_dump: one a day while the server runs, the newest 14 kept.

Turned on by HISAAB_BACKUP_DIR. A backup is pg_dump's custom format (compressed; pg_restore can bring back the
whole database or one table). It's written under a temporary name and renamed only when complete, so a crash
mid-dump never leaves a file that looks like a backup but isn't. The password goes to pg_dump in its
environment, not on the command line, where other programs on the machine could read it.

    python -m app.backup             make one now (uses HISAAB_DATABASE_URL and HISAAB_BACKUP_DIR)
    python -m app.backup --list      list the backups

Restore into an empty database: pg_restore --no-owner -d <database url> <file>
"""
from __future__ import annotations

import logging
import os
import shutil
import subprocess
import sys
import threading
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


class BackupScheduler:
    """Checks every hour; makes a backup when the newest is a day old. A Redis lock keeps two server processes
    from both making one."""

    def __init__(self, database_url: str, folder: Path, redis_client, check_s: int = 3600):
        self.url, self.folder, self.redis, self.check_s = database_url, folder, redis_client, check_s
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
                    log.info("backup written: %s", make_backup(self.url, self.folder))
            except Exception:
                log.exception("backup failed")
            if self._stop.wait(self.check_s):
                return


def main(argv: list[str]) -> int:
    from .config import Settings

    settings = Settings.from_env()
    folder = Path(os.environ.get("HISAAB_BACKUP_DIR") or "backups")
    if "--list" in argv:
        for f in backups(folder):
            print(f"{f.name}  {f.stat().st_size / 1024:,.0f} KB")
        return 0
    print(make_backup(settings.database_url, folder))
    return 0


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))

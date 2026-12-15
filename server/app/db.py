"""Connection pool. Every API request runs in exactly one transaction."""
from __future__ import annotations

from contextlib import ExitStack, contextmanager
from typing import Iterator

import anyio
import psycopg
from psycopg.rows import dict_row
from psycopg_pool import ConnectionPool

from .config import ROOT

SCHEMA = ROOT / "server" / "schema.sql"


class Database:
    def __init__(self, url: str, max_size: int = 10):
        self.pool = ConnectionPool(url, min_size=1, max_size=max_size, open=False, kwargs={"row_factory": dict_row})
        # Requests queue for a connection in the event loop, one slot per pooled connection, never inside a
        # worker thread: a design carried over from load-testing the previous project, where requests holding
        # threads while waiting for connections deadlocked against requests holding connections while waiting
        # for threads.
        self.slots = anyio.CapacityLimiter(max_size)
        self.threads = anyio.CapacityLimiter(max_size)

    def open(self, apply_schema: bool = True) -> None:
        self.pool.open(wait=True)
        if apply_schema:
            with self.pool.connection() as conn:
                conn.execute(SCHEMA.read_text(encoding="utf-8"))

    def close(self) -> None:
        self.pool.close()

    @contextmanager
    def tx(self) -> Iterator[psycopg.Connection]:
        with self.pool.connection() as conn:
            with conn.transaction():
                yield conn

    def begin(self) -> tuple[psycopg.Connection, ExitStack]:
        """tx() split in two, to start and finish it in different threads: finish with stack.__exit__(None, None,
        None) to commit, or with the exception's (type, value, traceback) to roll back."""
        stack = ExitStack()
        return stack.enter_context(self.tx()), stack

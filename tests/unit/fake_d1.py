"""An in-memory stand-in for the D1 binding, backed by sqlite3.

It mirrors the calls src/ makes: prepare().bind().first()/all()/run() and
batch(). Each call yields to the event loop first, so asyncio.gather can
interleave two requests between their statements the way two Worker
invocations can. batch() runs in one transaction, as D1 does.
"""

import asyncio
import sqlite3
from pathlib import Path
from types import SimpleNamespace

ROOT = Path(__file__).resolve().parents[2]


class FakeD1:
    def __init__(self) -> None:
        self.conn = sqlite3.connect(":memory:", isolation_level=None)
        self.conn.row_factory = lambda cur, row: {
            col[0]: value for col, value in zip(cur.description, row, strict=True)
        }
        for path in sorted((ROOT / "migrations").glob("*.sql")):
            self.conn.executescript(path.read_text())

    def prepare(self, sql: str) -> "Statement":
        return Statement(self, sql, ())

    async def batch(self, statements: list["Statement"]) -> list[SimpleNamespace]:
        await asyncio.sleep(0)
        self.conn.execute("BEGIN")
        try:
            results = [SimpleNamespace(results=s.execute()) for s in statements]
        except BaseException:
            self.conn.execute("ROLLBACK")
            raise
        self.conn.execute("COMMIT")
        return results

    def rows(self, sql: str, *args: object) -> list[dict]:
        """Synchronous read for assertions."""
        return self.conn.execute(sql, args).fetchall()


class Statement:
    def __init__(self, db: FakeD1, sql: str, args: tuple) -> None:
        self.db, self.sql, self.args = db, sql, args

    def bind(self, *args: object) -> "Statement":
        # Python None reaches D1 as JS undefined, not NULL (AGENTS.md gotcha).
        assert None not in args, f"None bound to: {self.sql}"
        return Statement(self.db, self.sql, args)

    def execute(self) -> list[dict]:
        return self.db.conn.execute(self.sql, self.args).fetchall()

    async def first(self) -> dict | None:
        await asyncio.sleep(0)
        rows = self.execute()
        return rows[0] if rows else None

    async def all(self) -> SimpleNamespace:
        await asyncio.sleep(0)
        return SimpleNamespace(results=self.execute())

    async def run(self) -> SimpleNamespace:
        return await self.all()

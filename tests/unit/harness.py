"""Run src/ under CPython: stand-ins for the Worker-only `js` and `workers`
modules, and an in-memory D1 that can fail one kind of statement on demand.

The js.URL stand-in only handles the plain https links these tests send; the
real WHATWG behaviour is covered by tests/fixtures/validation.json against a
running Worker.
"""

from __future__ import annotations

import asyncio
import hashlib
import sqlite3
import sys
import types
from pathlib import Path
from types import SimpleNamespace
from urllib.parse import urlsplit

DEFAULT_PORTS = {"http": 80, "https": 443}


class FakeURL:
    @staticmethod
    def new(url: str) -> SimpleNamespace:
        p = urlsplit(url)
        if not p.hostname:
            raise ValueError(url)
        port = "" if p.port in (None, DEFAULT_PORTS.get(p.scheme)) else str(p.port)
        return SimpleNamespace(hostname=p.hostname, port=port,
                               pathname=p.path or "/", protocol=f"{p.scheme}:")


class Response:
    def __init__(self, body: str = "", status: int = 200, headers=None):
        self.body, self.status, self.headers = body, status, dict(headers or {})


class _Subtle:
    """WebCrypto PBKDF2 via CPython's hashlib, which Pyodide lacks."""

    async def importKey(self, fmt, key, algorithm, extractable, usages):
        assert (fmt, algorithm, extractable, usages) == ("raw", "PBKDF2", False, ["deriveBits"])
        return bytes(key)

    async def deriveBits(self, params, key, length):
        assert (params["name"], params["hash"]) == ("PBKDF2", "SHA-256")
        return hashlib.pbkdf2_hmac("sha256", key, bytes(params["salt"]), params["iterations"],
                                   length // 8)


class FakeUint8Array:
    @staticmethod
    def new(buffer: bytes) -> SimpleNamespace:
        return SimpleNamespace(to_py=lambda: memoryview(buffer))


def to_js(value, dict_converter=None):
    return value


sys.modules["js"] = types.SimpleNamespace(
    URL=FakeURL, crypto=SimpleNamespace(subtle=_Subtle()),
    Object=SimpleNamespace(fromEntries=dict), Uint8Array=FakeUint8Array,
)
sys.modules["pyodide"] = types.ModuleType("pyodide")
sys.modules["pyodide.ffi"] = types.SimpleNamespace(to_js=to_js)
sys.modules["workers"] = types.SimpleNamespace(Response=Response, WorkerEntrypoint=object)
ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "src"))


class DBError(RuntimeError):
    pass


class FakeDB:
    """Statements are named by kind: insert, list, redirect, lookup.

    `fail` kinds raise `error` (a DBError by default); `slow` kinds wait that
    many seconds first.
    """

    def __init__(self, fail: set[str] | None = None, slow: dict[str, float] | None = None,
                 error: Exception | None = None):
        self.rows: list[dict] = []
        self.fail = set(fail or ())
        self.slow = dict(slow or {})
        self.error = error
        self.ran: list[str] = []

    def prepare(self, sql: str) -> _Statement:
        kind = ("insert" if sql.startswith("INSERT") else "list" if sql.startswith("SELECT id")
                else "redirect" if sql.startswith("UPDATE") else "lookup")
        return _Statement(self, kind)

    def run(self, kind: str, args: tuple) -> object:
        self.ran.append(kind)
        if kind in self.fail:
            raise self.error or DBError(f"D1_ERROR: {kind} failed")
        if kind == "insert":
            code, url, is_alias = args
            if any(r["code"] == code for r in self.rows):
                return None
            row = {"id": len(self.rows) + 1, "code": code, "url": url, "clicks": 0,
                   "kind": "link"}
            self.rows.append(row)
            return {"id": row["id"]}
        if kind == "list":
            return [dict(r) for r in reversed(self.rows)]
        found = [r for r in self.rows if r["code"] == args[0]]
        return {"url": found[0]["url"]} if found else None


class _Statement:
    def __init__(self, db: FakeDB, kind: str):
        self.db, self.kind, self.args = db, kind, ()

    def bind(self, *args: object) -> _Statement:
        self.args = args
        return self

    async def first(self) -> object:
        await asyncio.sleep(self.db.slow.get(self.kind, 0))
        return self.db.run(self.kind, self.args)

    async def all(self) -> SimpleNamespace:
        await asyncio.sleep(self.db.slow.get(self.kind, 0))
        return SimpleNamespace(results=self.db.run(self.kind, self.args))


class Request:
    def __init__(self, method: str, url: str, body: str = "", headers=None):
        self.method, self.url, self._body = method, url, body
        self.headers = {k.lower(): v for k, v in (headers or {}).items()}

    async def text(self) -> str:
        return self._body


class SqliteDB:
    """Real SQLite with every migration applied, behind D1's async interface.

    A statement whose SQL starts with one of `fail` raises a DBError.
    """

    def __init__(self, fail: tuple[str, ...] = ()):
        self.conn = sqlite3.connect(":memory:")
        self.conn.row_factory = sqlite3.Row
        for migration in sorted((ROOT / "migrations").glob("*.sql")):
            self.conn.executescript(migration.read_text())
        self.fail = fail

    def __del__(self):
        self.conn.close()

    def prepare(self, sql: str) -> _SqlStatement:
        return _SqlStatement(self, sql)

    def query(self, sql: str, *args: object) -> list[dict]:
        rows = [dict(r) for r in self.conn.execute(sql, args).fetchall()]
        self.conn.commit()
        return rows

    def execute(self, sql: str, args: tuple) -> list[dict]:
        # D1 turns Python None into JS undefined, not NULL (AGENTS.md gotchas).
        assert None not in args, f"None bound in {sql}"
        if self.fail and sql.startswith(self.fail):
            raise DBError("D1_ERROR: failed")
        return self.query(sql, *args)


class _SqlStatement:
    def __init__(self, db: SqliteDB, sql: str):
        self.db, self.sql, self.args = db, sql, ()

    def bind(self, *args: object) -> _SqlStatement:
        self.args = args
        return self

    async def first(self) -> dict | None:
        rows = self.db.execute(self.sql, self.args)
        return rows[0] if rows else None

    async def all(self) -> SimpleNamespace:
        return SimpleNamespace(results=self.db.execute(self.sql, self.args))

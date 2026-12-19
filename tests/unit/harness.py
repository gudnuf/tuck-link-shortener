"""Run src/ under CPython: stand-ins for the Worker-only `js` and `workers`
modules, and an in-memory D1 that can fail one kind of statement on demand.

The js.URL stand-in only handles the plain https links these tests send; the
real WHATWG behaviour is covered by tests/fixtures/validation.json against a
running Worker.
"""

from __future__ import annotations

import asyncio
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


async def no_fetch(*_args, **_kwargs):
    raise AssertionError("a unit test reached the wallet; inject a fake instead")


# AbortSignal and fetch are imported by wallet_client (paid mode); unit tests
# inject a fake wallet, so they are never called.
sys.modules["js"] = types.SimpleNamespace(URL=FakeURL, AbortSignal=object)
sys.modules["workers"] = types.SimpleNamespace(
    Response=Response, WorkerEntrypoint=object, fetch=no_fetch
)
sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "src"))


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
            row = {"id": len(self.rows) + 1, "code": code, "url": url, "clicks": 0}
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

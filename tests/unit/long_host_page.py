"""Print the home page as the Worker renders it on the deployed preview host.

Playwright cannot change the Host header of the local server, so
tests/e2e/long-host.spec.ts lays out this output instead.
"""

import asyncio

from harness import FakeDB, Request

import entry

ORIGIN = "https://tuck-preview.damiangoodenough1.workers.dev"


def page() -> str:
    db = FakeDB()
    db.rows = [
        {"id": 1, "code": "k3m9q2", "url": "https://example.com/first", "clicks": 3},
        {"id": 2, "code": "w" * 32, "url": "https://example.com/longest-alias", "clicks": 0},
    ]
    return asyncio.run(entry.route(Request("GET", f"{ORIGIN}/"), db)).body


if __name__ == "__main__":
    print(page())

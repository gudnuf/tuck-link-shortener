"""Coarse click details: what kind of visitor followed a link, never who.

A visit is reduced to its bucket key before anything is stored: UTC hour,
country, device class, browser family, a bot flag and the referrer's host.
The IP, the User-Agent, the full referrer and finer location never leave this
module. docs/clicks/PLAN.md says why.
"""

from __future__ import annotations

import re
import sys
import traceback
from collections import Counter
from datetime import UTC, date, datetime, timedelta
from typing import Protocol, TypedDict
from urllib.parse import urlsplit

from links import HOST, D1Database

DAYS = 14
TOP = 5

# Substrings of automated clients. A false match only moves a click into the
# bot share, so this stays short.
BOT = re.compile(r"bot|crawl|spider|slurp|facebookexternalhit|headless|preview|curl|"
                 r"wget|python|http-?client|okhttp|axios|node-fetch|go-http", re.I)
TABLET = re.compile(r"iPad|Tablet|Kindle|Silk|Android(?!.*Mobile)")
MOBILE = re.compile(r"Mobi|iPhone|iPod|Android|Windows Phone")
# Checked in order: Chromium-based browsers also say Chrome and Safari.
BROWSERS = [
    ("edge", re.compile(r"Edg(?:e|A|iOS)?/")),
    ("opera", re.compile(r"OPR/|Opera")),
    ("samsung", re.compile(r"SamsungBrowser/")),
    ("firefox", re.compile(r"Firefox/|FxiOS/")),
    ("chrome", re.compile(r"Chrome/|CriOS/")),
    ("safari", re.compile(r"Safari/")),
]
# Cloudflare sends XX for an unknown country; T1 (Tor) is kept.
COUNTRY = re.compile(r"[A-Z][A-Z0-9]\Z")

UPSERT = (
    "INSERT INTO visits (code, hour, country, device, browser, bot, referrer_host) "
    "VALUES (?, ?, ?, ?, ?, ?, ?) "
    "ON CONFLICT (code, hour, country, device, browser, bot, referrer_host) "
    "DO UPDATE SET count = count + 1"
)
RECENT = ("SELECT hour, country, device, browser, bot, referrer_host, count "
          "FROM visits WHERE code = ? AND hour >= ?")

Visit = tuple[str, str, str, str, int, str]


class Headers(Protocol):
    def get(self, name: str, /) -> str | None: ...


class Visitor(Protocol):
    @property
    def headers(self) -> Headers: ...
    @property
    def cf(self) -> object: ...


class Summary(TypedDict):
    total: int
    bots: int
    days: list[tuple[str, int]]
    countries: list[tuple[str, int]]
    devices: list[tuple[str, int]]
    browsers: list[tuple[str, int]]
    referrers: list[tuple[str, int]]


def utc_now() -> datetime:
    return datetime.now(UTC)


def classify(ua: str) -> tuple[str, str, bool]:
    """Device class, browser family and bot flag from a User-Agent."""
    device = ("tablet" if TABLET.search(ua) else "mobile" if MOBILE.search(ua)
              else "desktop")
    browser = next((name for name, pattern in BROWSERS if pattern.search(ua)), "other")
    return device, browser, not ua or bool(BOT.search(ua))


def hour_bucket(now: datetime) -> str:
    return now.astimezone(UTC).strftime("%Y-%m-%dT%H")


def country(cf: object) -> str:
    value = getattr(cf, "country", None)
    known = isinstance(value, str) and COUNTRY.match(value) and value != "XX"
    return value if known and isinstance(value, str) else ""


def referrer_host(referrer: str | None) -> str:
    try:
        parts = urlsplit(referrer or "")
        host = parts.hostname or ""
    except ValueError:
        return ""
    ok = parts.scheme in ("http", "https") and HOST.fullmatch(host) and len(host) <= 253
    return host if ok else ""


def verified_bot(cf: object) -> bool:
    """Cloudflare's known-crawler flag, where the zone sends it. The bot score
    is not used: wrangler dev's stored cf data scores every request 1."""
    return getattr(getattr(cf, "botManagement", None), "verifiedBot", None) is True


def visit(request: Visitor, now: datetime) -> Visit:
    device, browser, bot = classify(request.headers.get("user-agent") or "")
    cf = request.cf
    bot = bot or verified_bot(cf)
    return (hour_bucket(now), country(cf), device, browser, int(bot),
            referrer_host(request.headers.get("referer")))


def log_failure(error: BaseException) -> None:
    """Same shape as entry.log_failure: type and frames, never the message."""
    frames = "".join(traceback.format_tb(error.__traceback__))
    print(f"tuck: click details failed: {type(error).__name__}\n"
          f"Traceback (most recent call last):\n{frames}", end="", file=sys.stderr)


async def record(db: D1Database, code: str, request: Visitor, now: datetime) -> None:
    """Count one visit. Runs after the redirect is sent, so it never raises."""
    try:
        await db.prepare(UPSERT).bind(code, *visit(request, now)).run()
    except Exception as error:
        log_failure(error)


def top(counter: Counter[str]) -> list[tuple[str, int]]:
    # Most first; ties by name, with the unknown ('') value last.
    return sorted(counter.items(), key=lambda kv: (-kv[1], kv[0] == "", kv[0]))[:TOP]


async def summary(db: D1Database, code: str, today: date) -> Summary:
    first = today - timedelta(days=DAYS - 1)
    rows = (await db.prepare(RECENT).bind(code, first.isoformat()).all()).results
    days = {(first + timedelta(days=i)).isoformat(): 0 for i in range(DAYS)}
    keys = ("country", "device", "browser", "referrer_host")
    groups: dict[str, Counter[str]] = {k: Counter() for k in keys}
    bots = 0
    for row in rows:
        n, day = int(row["count"]), str(row["hour"])[:10]
        if day in days:
            days[day] += n
        bots += n if row["bot"] else 0
        for key, counter in groups.items():
            counter[str(row[key])] += n
    return {
        "total": sum(days.values()),
        "bots": bots,
        "days": list(days.items()),
        "countries": top(groups["country"]),
        "devices": top(groups["device"]),
        "browsers": top(groups["browser"]),
        "referrers": top(groups["referrer_host"]),
    }

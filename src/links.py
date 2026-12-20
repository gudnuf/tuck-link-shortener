"""Link rules and storage: URL normalization, code format, reserved names, SQL.

`CODE_RE` and `RESERVED` are defined only here; everything else imports them.
"""

from __future__ import annotations

import ipaddress
import re
import secrets
from typing import Any, Protocol, TypedDict, cast
from urllib.parse import urlsplit

from js import URL

# Random codes and aliases share one namespace and one format. \Z, not $:
# $ also matches before a trailing newline.
CODE_RE = re.compile(r"^[a-z0-9](?:[a-z0-9-]{1,30}[a-z0-9])\Z")

# Paths routed before any code lookup, so a code there could never be reached.
RESERVED = frozenset({"links", "assets"})

# a-z without the look-alikes l and o, plus 2-9: 32 symbols.
ALPHABET = "abcdefghijkmnpqrstuvwxyz23456789"
CODE_LENGTH = 6
ATTEMPTS = 5
MAX_URL = 2048
PORTS = {"http": 80, "https": 443}

ALIAS_RULE = "Use 3–32 letters, digits or hyphens."
SAVE_FAILED = "Something went wrong saving your link. Try again."

# "localhost:3000/x" parses with scheme "localhost"; a dot before the colon or
# a digit after it marks a host, which "javascript:" and "mailto:" never have.
HOSTLIKE = re.compile(r"^[^/:]*(?:\.[^/:]*:|:\d)")
HOST = re.compile(r"[a-z0-9_-]+(?:\.[a-z0-9_-]+)*")


class LinkRow(TypedDict):
    """A row as LIST selects it."""

    id: int
    code: str
    url: str
    clicks: int


class Ticket(TypedDict):
    """A link as TICKET selects it."""

    code: str
    url: str
    clicks: int
    created_at: str


# The parts of a D1 binding Tuck calls. workers-runtime-sdk converts results
# to Python values; a row's columns depend on the SQL, so rows are Any-valued.
class D1Result(Protocol):
    @property
    def results(self) -> list[dict[str, Any]]: ...


class D1Statement(Protocol):
    def bind(self, *values: object) -> D1Statement: ...
    async def first(self) -> dict[str, Any] | None: ...
    async def all(self) -> D1Result: ...


class D1Database(Protocol):
    def prepare(self, query: str) -> D1Statement: ...


class Rejected(ValueError):
    """A refusal shown in the form: `str(self)` is the message."""

    def __init__(self, message: str, status: int = 422, *, field: str | None = "url"):
        super().__init__(message)
        self.status = status
        self.field = field


def _is_loopback(host: str) -> bool:
    """`host` is in browser form without its trailing dot or brackets."""
    if host == "localhost" or host.endswith(".localhost"):
        return True
    try:
        ip = ipaddress.ip_address(host)
    except ValueError:
        return False
    # Unwrap ::ffff:127.0.0.1 explicitly: whether is_loopback covers IPv4-mapped
    # addresses depends on the Python patch release.
    ip = getattr(ip, "ipv4_mapped", None) or ip
    return ip.is_loopback or ip.is_unspecified


def _parse(url: str) -> URL | None:
    try:
        return URL.new(url)
    except Exception:  # a JsException: the WHATWG parser refused it
        return None


def normalize_url(raw: str, *, own_origin: str) -> str:
    """Return the destination to store and emit verbatim as `Location`.

    Follows the fixed order in PLAN.md §4 Validation and raises `Rejected`
    with the user-facing message. The host goes through the runtime's WHATWG
    URL parser, so it is the host a browser would visit (UTS-46 IDNA, numeric
    IPv4 forms, IPv6 literals); the path, query and fragment are kept as typed.
    Destinations are never fetched.
    """
    s = raw.strip()
    if not s:
        raise Rejected("Paste a link that starts with https://.")
    if any(c.isspace() or ord(c) < 0x20 or 0x7F <= ord(c) < 0xA0 for c in s):
        raise Rejected("Remove spaces and control characters from the link.")
    try:
        parts = urlsplit(s)
        if not parts.scheme or (HOSTLIKE.match(s) and "://" not in s):
            s = f"https://{s}"
            parts = urlsplit(s)
        # Reading .port raises on a malformed port; port 0 reaches no server.
        if parts.port == 0:
            raise ValueError("port 0")
    except ValueError:
        raise Rejected("Use a link like https://example.com/page.") from None
    if parts.scheme not in PORTS:
        raise Rejected("Use an http or https link.")
    if not s[len(parts.scheme) + 1 :].startswith("//"):
        raise Rejected(f"Add // after {parts.scheme}: in the link.")
    if "@" in parts.netloc:
        raise Rejected("Remove the username and password from the link.")

    # Parse the authority alone. A path other than "/" means the browser ends
    # the host earlier than urlsplit does (a backslash, for one).
    dest = _parse(f"{parts.scheme}://{parts.netloc}/")
    if dest is None or dest.pathname != "/":
        raise Rejected("Use a full domain name, like example.com.")
    hostname = dest.hostname
    # A trailing dot names the same DNS host, so comparisons ignore it. The
    # stored URL keeps it: browsers treat example.com. as a separate origin.
    host = hostname.removesuffix(".")
    if not (host.startswith("[") or (
        HOST.fullmatch(host) and ("." in host or host == "localhost")
    )):
        raise Rejected("Use a full domain name, like example.com.")
    # RFC 1035 limits that the WHATWG parser does not enforce. A valid IP
    # literal is always well under both.
    if len(host) > 253 or max(map(len, host.split("."))) > 63:
        raise Rejected(
            "Use a domain name of up to 253 characters, 63 between dots."
        )

    # Tuck's own hostname loops on any scheme or port. A loopback host loops
    # only on Tuck's port, so a local fixture on another port stays allowed.
    own = URL.new(own_origin)
    own_host = own.hostname.removesuffix(".")
    port = int(dest.port or PORTS[parts.scheme])
    own_port = int(own.port or PORTS[own.protocol.removesuffix(":")])
    if (host == own_host and not _is_loopback(own_host.strip("[]"))) or (
        _is_loopback(host.strip("[]")) and port == own_port
    ):
        raise Rejected("That link points back to Tuck. Use a link to another site.")

    # Rebuild only the host: the rest keeps its `%XX`, lone `%`, dot segments
    # and bare trailing `?` or `#` exactly as typed.
    netloc = f"{hostname}:{dest.port}" if dest.port else hostname
    rest = s[len(parts.scheme) + 3 + len(parts.netloc) :]
    rest = "".join(
        c if c.isascii() else "".join(f"%{b:02X}" for b in c.encode()) for c in rest
    )
    url = f"{parts.scheme}://{netloc}{rest}"
    if len(url) > MAX_URL:
        raise Rejected(f"Use a link of {MAX_URL:,} characters or fewer.")
    # Location is a byte string: it must be ASCII, and a browser must accept it.
    if not url.isascii() or _parse(url) is None:
        raise Rejected("Use a link like https://example.com/page.")
    return url


def parse_alias(raw: str) -> str | None:
    """Return the lowercased alias, None when blank, or raise `Rejected`."""
    alias = raw.strip().lower()
    if not alias:
        return None
    # lower() maps the Kelvin sign to "k", so ASCII is checked as typed.
    if not raw.strip().isascii() or not CODE_RE.match(alias):
        raise Rejected(f"{_alias_problem(raw.strip())} {ALIAS_RULE}", field="alias")
    if alias in RESERVED:
        raise Rejected("That alias is reserved. Try another.", 409, field="alias")
    return alias


def _alias_problem(alias: str) -> str:
    """Name what is wrong with an alias CODE_RE refused, so the rule that
    follows reads as the fix. At most two characters are named, so the
    message fits the form's error slot at 360px."""
    bad = list(dict.fromkeys(
        "a space" if c.isspace() else f"“{c}”"
        for c in alias if not (c.isascii() and (c.isalnum() or c == "-"))
    ))
    if bad:
        rest = "more" if len(bad) > 2 else bad[1] if len(bad) == 2 else ""
        return f"That alias has {bad[0]}{' and ' + rest if rest else ''}."
    if len(alias) < 3:
        return "That alias is too short."
    if len(alias) > 32:
        return "That alias is too long."
    return f"That alias {'starts' if alias.startswith('-') else 'ends'} with “-”."


def new_code() -> str:
    # Drawn per call: randomness at import time is frozen in the snapshot.
    return "".join(secrets.choice(ALPHABET) for _ in range(CODE_LENGTH))


# ON CONFLICT DO NOTHING turns a taken code into "no row returned", so a
# collision needs no parsing of D1 error messages.
INSERT = (
    "INSERT INTO links (code, url) VALUES (?, ?) "
    "ON CONFLICT(code) DO NOTHING RETURNING id"
)
# The only statement that changes `clicks`: read and increment in one step.
REDIRECT = "UPDATE links SET clicks = clicks + 1 WHERE code = ? RETURNING url"
LOOKUP = "SELECT url FROM links WHERE code = ?"
LIST = "SELECT id, code, url, clicks FROM links ORDER BY created_at DESC, id DESC"
TICKET = "SELECT code, url, clicks, created_at FROM links WHERE code = ?"


async def _first(db: D1Database, sql: str, *args: object) -> dict[str, Any] | None:
    return await db.prepare(sql).bind(*args).first()


async def create(db: D1Database, url: str, alias: str | None) -> str:
    """Insert a link and return its code, or raise `Rejected` (409 or 503)."""
    if alias is not None:
        if await _first(db, INSERT, alias, url) is None:
            raise Rejected("That alias is taken. Try another.", 409, field="alias")
        return alias
    for _ in range(ATTEMPTS):
        code = new_code()
        if code not in RESERVED and await _first(db, INSERT, code, url):
            return code
    # Nothing the user typed is wrong, so no field is marked invalid.
    raise Rejected(SAVE_FAILED, 503, field=None)


async def destination(db: D1Database, code: str, *, count: bool) -> str | None:
    """Return the stored URL or None, counting a click when `count` is set."""
    row = await _first(db, REDIRECT if count else LOOKUP, code)
    return row["url"] if row else None


async def all_links(db: D1Database, limit: int | None = None) -> list[LinkRow]:
    """Every link newest first, or only the `limit` newest."""
    # LIST selects exactly LinkRow's columns.
    if limit is None:
        query = db.prepare(LIST)
    else:
        query = db.prepare(f"{LIST} LIMIT ?").bind(limit)
    return cast(list[LinkRow], (await query.all()).results)


async def ticket(db: D1Database, code: str) -> Ticket | None:
    # TICKET selects exactly Ticket's columns, and never counts a click.
    return cast(Ticket | None, await _first(db, TICKET, code))

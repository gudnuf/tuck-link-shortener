"""Link rules and storage: URL normalization, code format, reserved names, SQL.

`CODE_RE` and `RESERVED` are defined only here; everything else imports them.
"""

from __future__ import annotations

import ipaddress
import re
import secrets
from typing import Any
from urllib.parse import urlsplit

# Random codes and aliases share one namespace and one format.
CODE_RE = re.compile(r"^[a-z0-9](?:[a-z0-9-]{1,30}[a-z0-9])$")

# Path segments that can never be a code or alias (includes Phase 2 names).
RESERVED: frozenset[str] = frozenset(
    "links assets static api admin health new checkout pay order orders "
    "claim wallet nostr bot".split()
)

# a-z without the look-alikes l and o, plus 2-9: 32 symbols.
ALPHABET = "abcdefghijkmnpqrstuvwxyz23456789"
CODE_LENGTH = 6
ATTEMPTS = 5
MAX_URL = 2048
PORTS = {"http": 80, "https": 443}

ALIAS_RULE = (
    "Use 3–32 lowercase letters, digits or hyphens for the alias, "
    "starting and ending with a letter or digit."
)
SAVE_FAILED = "Something went wrong saving your link. Try again."

# "localhost:3000/x" parses with scheme "localhost"; a dot before the colon or
# a digit after it marks a host, which "javascript:" and "mailto:" never have.
HOSTLIKE = re.compile(r"^[^/:]*(?:\.[^/:]*:|:\d)")
HOST = re.compile(r"[a-z0-9_-]+(?:\.[a-z0-9_-]+)*")


class Rejected(ValueError):
    """A refusal shown in the form: `str(self)` is the message."""

    def __init__(self, message: str, status: int = 422, *, field: str = "url"):
        super().__init__(message)
        self.status = status
        self.field = field


def _is_loopback(host: str) -> bool:
    if host == "localhost":
        return True
    try:
        ip = ipaddress.ip_address(host)
    except ValueError:
        return False
    # Unwrap ::ffff:127.0.0.1 explicitly: whether is_loopback covers IPv4-mapped
    # addresses depends on the Python patch release.
    ip = getattr(ip, "ipv4_mapped", None) or ip
    return ip.is_loopback or ip.is_unspecified


def normalize_url(raw: str, *, own_origin: str) -> str:
    """Return the destination to store and emit verbatim as `Location`.

    Follows the fixed order in PLAN.md §4 Validation and raises `Rejected`
    with the user-facing message. Destinations are never fetched.
    """
    s = raw.strip()
    if not s:
        raise Rejected("Paste a link that starts with https://.")
    if any(c.isspace() or ord(c) < 0x20 or 0x7F <= ord(c) < 0xA0 for c in s):
        raise Rejected("Remove spaces and control characters from the link.")
    try:
        parts = urlsplit(s)
        port = parts.port
    except ValueError:
        raise Rejected("Use a link like https://example.com/page.") from None
    if not parts.scheme or (HOSTLIKE.match(s) and "://" not in s):
        raise Rejected("Add https:// to the start of the link.")
    if parts.scheme not in PORTS:
        raise Rejected("Use an http or https link.")
    if "@" in parts.netloc:
        raise Rejected("Remove the username and password from the link.")

    # A trailing dot is the fully-qualified spelling of the same host.
    host = (parts.hostname or "").removesuffix(".")
    is_ip6 = parts.netloc.startswith("[")
    try:
        ascii_host = host if is_ip6 else host.encode("idna").decode("ascii")
    except UnicodeError:
        ascii_host = ""
    if not is_ip6 and not (
        HOST.fullmatch(ascii_host) and ("." in ascii_host or ascii_host == "localhost")
    ):
        raise Rejected("Use a full domain name, like example.com.")

    own = urlsplit(own_origin)
    same_port = (PORTS[parts.scheme] if port is None else port) == (
        PORTS.get(own.scheme, 80) if own.port is None else own.port
    )
    if same_port and (_is_loopback(ascii_host) or ascii_host == own.hostname):
        raise Rejected("That link points back to Tuck. Use a link to another site.")

    # Rebuild only the host: urlunsplit would drop a bare trailing `?` or `#`,
    # and the rest must keep its `%XX` and lone `%` exactly as typed.
    netloc = f"[{ascii_host}]" if is_ip6 else ascii_host
    if port is not None:
        netloc += parts.netloc[parts.netloc.rindex(":") :]
    rest = s[len(parts.scheme) + 3 + len(parts.netloc) :]
    rest = "".join(
        c if c.isascii() else "".join(f"%{b:02X}" for b in c.encode()) for c in rest
    )
    url = f"{parts.scheme}://{netloc}{rest}"
    if len(url) > MAX_URL:
        raise Rejected(f"Use a link of {MAX_URL:,} characters or fewer.")
    return url


def parse_alias(raw: str) -> str | None:
    """Return the lowercased alias, None when blank, or raise `Rejected`."""
    alias = raw.strip().lower()
    if not alias:
        return None
    if not CODE_RE.match(alias):
        raise Rejected(ALIAS_RULE, field="alias")
    if alias in RESERVED:
        raise Rejected("That alias is reserved. Try another.", 409, field="alias")
    return alias


def new_code() -> str:
    # Drawn per call: randomness at import time is frozen in the snapshot.
    return "".join(secrets.choice(ALPHABET) for _ in range(CODE_LENGTH))


# ON CONFLICT DO NOTHING turns a taken code into "no row returned", so a
# collision needs no parsing of D1 error messages.
INSERT = (
    "INSERT INTO links (code, url, is_alias) VALUES (?, ?, ?) "
    "ON CONFLICT(code) DO NOTHING RETURNING id"
)
# The only statement that changes `clicks`: read and increment in one step.
# A reserved alias (Phase 2 checkout) neither redirects nor lists.
REDIRECT = (
    "UPDATE links SET clicks = clicks + 1 WHERE code = ? AND status = 'active' "
    "RETURNING url"
)
LOOKUP = "SELECT url FROM links WHERE code = ? AND status = 'active'"
LIST = (
    "SELECT id, code, url, clicks FROM links WHERE status = 'active' "
    "ORDER BY created_at DESC, id DESC"
)


async def _first(db: Any, sql: str, *args: object) -> dict[str, Any] | None:
    return await db.prepare(sql).bind(*args).first()


async def create(db: Any, url: str, alias: str | None) -> str:
    """Insert a link and return its code, or raise `Rejected` (409 or 503)."""
    if alias is not None:
        if await _first(db, INSERT, alias, url, 1) is None:
            raise Rejected("That alias is taken. Try another.", 409, field="alias")
        return alias
    for _ in range(ATTEMPTS):
        code = new_code()
        if code not in RESERVED and await _first(db, INSERT, code, url, 0):
            return code
    raise Rejected(SAVE_FAILED, 503)


async def destination(db: Any, code: str, *, count: bool) -> str | None:
    """Return the stored URL or None, counting a click when `count` is set."""
    row = await _first(db, REDIRECT if count else LOOKUP, code)
    return row["url"] if row else None


async def all_links(db: Any) -> list[dict[str, Any]]:
    return (await db.prepare(LIST).all()).results

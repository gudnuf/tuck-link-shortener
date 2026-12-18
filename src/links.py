"""Link rules: URL normalization, code format, reserved names and codes.

`CODE_RE` and `RESERVED` are defined only here. Dispatch, views and tests
import them; nothing restates them.
"""

from __future__ import annotations

import re

# Random codes and aliases share one namespace and one format: 3-32 chars of
# lowercase letters, digits and hyphens, starting and ending alphanumeric.
CODE_RE = re.compile(r"^[a-z0-9](?:[a-z0-9-]{1,30}[a-z0-9])$")

# Path segments that can never be a code or alias (includes Phase 2 names).
RESERVED: frozenset[str] = frozenset(
    "links assets static api admin health new checkout pay order orders "
    "claim wallet nostr bot".split()
)

# 32 symbols: a-z without the look-alikes l and o, plus 2-9.
ALPHABET = "abcdefghijkmnpqrstuvwxyz23456789"
CODE_LENGTH = 6


def normalize_url(raw: str, *, own_origin: str) -> str:
    """Return the normalized destination for `raw`, or raise ValueError.

    Contract (PLAN.md §4 Validation, fixed order): trim; reject inner
    whitespace or control characters; parse with `.port` read inside the same
    try; require http/https (a missing scheme gets "Add https:// to the
    start"); require non-empty host labels with a dot or `localhost`; reject
    userinfo; IDNA-encode the host and percent-encode other non-ASCII without
    double-encoding `%XX`; reject loops back to `own_origin` or any loopback
    host on the app's port; require <= 2048 characters. The ValueError message
    is the user-facing text. The returned string is stored and emitted
    verbatim as `Location`. Destinations are never fetched.
    """
    raise NotImplementedError


def new_code() -> str:
    """Return a random `CODE_LENGTH`-character code drawn from `ALPHABET`.

    Uses `secrets.choice` at call time (never at import time). The result
    always matches `CODE_RE`. Callers retry on a UNIQUE conflict or a
    `RESERVED` hit, up to 5 attempts, then answer 503.
    """
    raise NotImplementedError

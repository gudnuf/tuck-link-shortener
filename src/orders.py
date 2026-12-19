"""Paid aliases (PLAN.md §9): the order state machine, owned by D1.

reserved -> paying -> paid -> active; paying -> reserved (refused) or
uncertain (no clear answer); uncertain -> paid or reserved (reconcile only);
reserved -> expired. Every transition is one UPDATE conditional on the order's
current state. When it changes no row, another request won and the caller
does nothing further; it only reads the state back.
"""

from __future__ import annotations

import hashlib
import secrets
from typing import Any, Protocol, TypedDict, cast

from links import D1Database, Rejected
from wallet_contract.wallet_validate import ContractError, validate

PRICE_SAT = 10
TTL_S = 600
RATE_WINDOW_S = 3600
RATE_LIMIT = 5
WALLET_TIMEOUT_S = 15
# The wallet writes its order record at most this long after a settle arrives,
# or fails it unsent (settle_budget in wallet/src/service.rs).
WALLET_SETTLE_BUDGET_S = 10
# A settle sent when the order moved to paying may still reach the wallet
# until twice its timeout has passed, so "unknown_order" is trusted only after
# that plus the wallet's budget.
UNKNOWN_GRACE_S = 2 * WALLET_TIMEOUT_S + WALLET_SETTLE_BUDGET_S
# RFC 4648 base32, lowercased: the contract's order id is ord_[0-9a-z]{26}.
BASE32 = "abcdefghijklmnopqrstuvwxyz234567"


class OrderRow(TypedDict):
    """An order as BY_ID and BY_CAP select it."""

    id: str
    alias: str
    state: str
    expires_at: int
    price_sat: int
    failure: str | None
    change_sat: int | None


class Wallet(Protocol):
    """The wallet client: a validated OrderResult or ErrorResponse, or None
    when the answer is unclear (timeout, network error, contract violation)."""

    async def settle(self, request: dict[str, Any]) -> dict[str, Any] | None: ...
    async def order(self, order_id: str) -> dict[str, Any] | None: ...
    async def change(self, order_id: str) -> dict[str, Any] | None: ...


def new_order_id() -> str:
    # Drawn per call: randomness at import time is frozen in the snapshot.
    return "ord_" + "".join(secrets.choice(BASE32) for _ in range(26))


def digest(value: str) -> str:
    return hashlib.sha256(value.encode()).hexdigest()


# One statement checks the alias, the requester's open orders and the rate
# limit, so two concurrent requests cannot both pass. The batch then holds
# the alias row only if the order row exists.
RESERVE = """INSERT INTO orders
  (id, alias, requester, state, created_at, expires_at, price_sat, cap_hash, source)
SELECT ?1, ?2, ?3, 'reserved', ?4, ?5, ?6, ?7, ?10
WHERE NOT EXISTS (SELECT 1 FROM links WHERE code = ?2)
  AND NOT EXISTS (SELECT 1 FROM orders WHERE requester = ?3
                  AND state IN ('reserved', 'paying', 'uncertain'))
  AND (SELECT count(*) FROM orders WHERE source = ?10 AND created_at > ?8) < ?9"""
OPEN = """SELECT 1 FROM orders WHERE requester = ?
  AND state IN ('reserved', 'paying', 'uncertain')"""
HOLD = """INSERT INTO links (code, url, is_alias, status)
SELECT alias, ?2, 1, 'reserved' FROM orders WHERE id = ?1"""
EXPIRE = """UPDATE orders SET state = 'expired'
WHERE state = 'reserved' AND expires_at <= ?"""
# A reserved alias row lives exactly as long as an unfinished order names it.
RELEASE = """DELETE FROM links WHERE status = 'reserved' AND NOT EXISTS
  (SELECT 1 FROM orders WHERE alias = links.code
   AND state IN ('reserved', 'paying', 'uncertain', 'paid'))"""

START = """UPDATE orders SET state = 'paying', failure = NULL, paying_at = ?2
WHERE id = ?1 AND state = 'reserved' AND expires_at > ?2 RETURNING id"""
REFUSE = """UPDATE orders SET state = 'reserved', failure = ?3
WHERE id = ?1 AND state = ?2 RETURNING id"""
FORGOTTEN = """UPDATE orders SET state = 'reserved', failure = 'unknown_order'
WHERE id = ? AND state = 'uncertain' AND paying_at < ? RETURNING id"""
UNCERTAIN = """UPDATE orders SET state = 'uncertain'
WHERE id = ? AND state = 'paying' RETURNING id"""
SETTLE = """UPDATE orders SET state = 'paid', received_sat = ?3, fee_sat = ?4,
  change_sat = ?5, settled_at = ?6 WHERE id = ?1 AND state = ?2 RETURNING id"""
ACTIVATE = """UPDATE orders SET state = 'active'
WHERE id = ? AND state = 'paid' RETURNING id"""
PUBLISH = """UPDATE links SET status = 'active' WHERE status = 'reserved'
  AND code = (SELECT alias FROM orders WHERE id = ? AND state = 'active')"""
COLUMNS = "id, alias, state, expires_at, price_sat, failure, change_sat"
BY_ID = f"SELECT {COLUMNS} FROM orders WHERE id = ?"
BY_CAP = f"SELECT {COLUMNS} FROM orders WHERE cap_hash = ?"


async def _first(db: D1Database, sql: str, *args: object) -> dict[str, Any] | None:
    return await db.prepare(sql).bind(*args).first()


async def by_id(db: D1Database, order_id: str) -> OrderRow | None:
    # BY_ID and BY_CAP select exactly OrderRow's columns.
    return cast(OrderRow | None, await _first(db, BY_ID, order_id))


async def by_capability(db: D1Database, capability: str) -> OrderRow | None:
    return cast(OrderRow | None, await _first(db, BY_CAP, digest(capability)))


async def _state(db: D1Database, order_id: str) -> str:
    row = await _first(db, "SELECT state FROM orders WHERE id = ?", order_id)
    if row is None:  # no statement deletes an order
        raise LookupError(order_id)
    return row["state"]


async def sweep(db: D1Database, now: int) -> None:
    """Expire reserved orders past their TTL and free their aliases."""
    await db.batch([db.prepare(EXPIRE).bind(now), db.prepare(RELEASE)])


async def reserve(db: D1Database, alias: str, url: str, requester: str, now: int,
                  source: str | None = None) -> tuple[str, str]:
    """Hold `alias` for a new order. Returns (order id, checkout capability).

    `requester` may hold one open order: the web cookie id, or "npub:<hex>"
    from the bot. `source` (default: the requester) is rate limited: the
    client IP on the web. Only hashes of the three are stored. Raises
    `Rejected` (409 or 429)."""
    await sweep(db, now)
    order_id, capability = new_order_id(), secrets.token_urlsafe(32)
    who, where = digest(requester), digest(source or requester)
    await db.batch([
        db.prepare(RESERVE).bind(order_id, alias, who, now, now + TTL_S, PRICE_SAT,
                                 digest(capability), now - RATE_WINDOW_S, RATE_LIMIT,
                                 where),
        db.prepare(HOLD).bind(order_id, url),
    ])  # fmt: skip
    if await by_id(db, order_id):
        return order_id, capability
    # Only the message depends on these reads; the insert already decided.
    if await _first(db, "SELECT 1 FROM links WHERE code = ?", alias):
        raise Rejected("That alias is taken. Try another.", 409, field="alias")
    if await _first(db, OPEN, who):
        raise Rejected("You already have an open checkout. Pay for it or let it "
                       "expire, within 10 minutes.", 429, field="alias")  # fmt: skip
    raise Rejected("Too many checkouts from this network in the last hour. Try "
                   "again later.", 429, field="alias")  # fmt: skip


async def start_paying(db: D1Database, order_id: str, now: int) -> bool:
    return await _first(db, START, order_id, now) is not None


async def activate(db: D1Database, order_id: str) -> bool:
    """paid -> active, flipping the alias row in the same D1 transaction."""
    changed, _ = await db.batch(
        [db.prepare(ACTIVATE).bind(order_id), db.prepare(PUBLISH).bind(order_id)]
    )
    return bool(changed.results)


async def _apply(db: D1Database, order: OrderRow, current: str,
                 result: dict[str, Any] | None, now: int) -> str:
    """Move `order` out of `current` (paying or uncertain) per the wallet."""
    order_id = order["id"]
    result = result or {}
    ours = result.get("order_id") == order_id
    if result.get("status") == "settled" and ours and (
        result["price_sat"] == order["price_sat"]
    ):
        r = result
        if await _first(db, SETTLE, order_id, current, r["received_sat"], r["fee_sat"],
                        r["change_sat"], r["settled_at"]):  # fmt: skip
            await activate(db, order_id)
    elif result.get("status") == "failed" and ours:
        # The wallet guarantees the payer's token was not spent.
        await _first(db, REFUSE, order_id, current, result["code"])
    elif current == "uncertain" and result.get("code") == "unknown_order":
        # The wallet records an order before it sends the swap, within its
        # settle budget, so after the grace period no record means no swap.
        await _first(db, FORGOTTEN, order_id, now - UNKNOWN_GRACE_S)
    elif current == "paying":
        await _first(db, UNCERTAIN, order_id)
    return await _state(db, order_id)


async def pay(db: D1Database, wallet: Wallet, order: OrderRow, token: str,
              now: int) -> str:
    """Try to settle a reserved order with `token`; return the new state.

    A token that fails the contract is refused (422) before any state change
    or network call. Only the request that moves the order to `paying` calls
    the wallet, so simultaneous submits settle at most once."""
    request = {"order_id": order["id"], "token": token, "price_sat": order["price_sat"]}
    try:
        validate("SettleRequest", request)
    except ContractError:
        raise Rejected("That is not a Cashu token.", 422,
                       field="token") from None  # fmt: skip
    await sweep(db, now)
    if not await start_paying(db, order["id"], now):
        return await _state(db, order["id"])
    return await _apply(db, order, "paying", await wallet.settle(request), now)


async def reconcile(db: D1Database, wallet: Wallet, order: OrderRow, now: int) -> str:
    """Finish a `paid` order, or ask the wallet about an `uncertain` one."""
    state = await _state(db, order["id"])
    if state == "paid":
        await activate(db, order["id"])
    elif state == "uncertain":
        result = await wallet.order(order["id"])
        return await _apply(db, order, "uncertain", result, now)
    return await _state(db, order["id"])

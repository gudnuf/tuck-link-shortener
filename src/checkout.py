"""Paid-mode checkout routes (PLAN.md §9), reachable only when paid mode is on.

GET /checkout/<capability> shows the order and reconciles an uncertain one;
POST takes a Cashu token. The capability is the only key to the order, and
D1 stores only its hash. The markup is deliberately bare and adds no names to
the UI contract: web checkout is designed in P3.
"""

from __future__ import annotations

import re
import secrets
import time
from typing import Any
from urllib.parse import parse_qs

import orders
import views
from links import Rejected
from markup import Markup, h

PREFIX = "/checkout/"
# The capability is a bearer value in the path (never a query string): keep it
# out of Referer headers, shared caches and search indexes. html() adds no-store.
HEADERS = {"referrer-policy": "no-referrer", "x-robots-tag": "noindex"}
REQUESTER = re.compile(r"(?:^|;)\s*tuck_requester=([A-Za-z0-9_-]{22})\s*(?:;|$)")

PAGE = """<main>
<h1>Pay for {short}</h1>
<p>Order state: <strong>{state}</strong></p>
<p role="status">{message}</p>
{form}<p>Keep this page's address. It is the only way back to this checkout.</p>
</main>
"""
FORM = """<form method="post" action="{action}">
<label>Cashu token for {price} sat <textarea name="token" required>\
</textarea></label>
<button type="submit">Pay</button>
</form>
"""
FAILURES = {
    "underpaid": "The token is worth less than the price and fees.",
    "wrong_mint": "Tuck accepts tokens from the Testnut mint only.",
    "wrong_unit": "Tuck accepts tokens in the sat unit only.",
    "already_spent": "That token was already spent.",
    "invalid_token": "That token could not be read.",
    "mint_unavailable": "The mint did not answer.",
    "unknown_order": "The wallet has no record of the payment.",
}
MESSAGES = {
    "reserved": "Pay {price} sat to make the alias live. It is held until {until} UTC.",
    "paying": "The payment is in progress. Reload this page for the result.",
    "uncertain": "The payment could not be confirmed yet. Reload this page to "
                 "check again; the token is settled at most once.",
    "active": "Paid. {short} now redirects.",
    "expired": "This checkout expired and the alias is free again.",
}  # fmt: skip


def now() -> int:
    return int(time.time())


def requester(cookie: str | None, origin: str) -> tuple[str, dict[str, str]]:
    """The web requester id from its cookie, or a new one and its Set-Cookie.

    It keys "one open reservation" and the rate limit; D1 stores its hash.
    A random id instead of the IP keeps addresses out of storage."""
    found = REQUESTER.search(cookie or "")
    if found:
        return found[1], {}
    value = secrets.token_urlsafe(16)
    secure = "; Secure" if origin.startswith("https:") else ""
    return value, {"set-cookie": f"tuck_requester={value}; Path=/; Max-Age=86400; "
                                 f"HttpOnly; SameSite=Lax{secure}"}  # fmt: skip


def page(origin: str, capability: str, order: dict[str, Any], state: str,
         cookie: str | None, refusal: Rejected | None = None) -> Markup:
    short = f"{origin}/{order['alias']}"
    until = time.strftime("%H:%M", time.gmtime(order["expires_at"]))
    message = MESSAGES[state].format(price=order["price_sat"], until=until, short=short)
    failure = str(refusal) if refusal else FAILURES.get(order["failure"] or "")
    if state == "reserved" and failure:
        message = f"{failure} Nothing was spent. {message}"
    if state == "active" and order["change_sat"]:
        message += f" Your change of {order['change_sat']} sat is held for you."
    form = ""
    if state == "reserved":
        form = h(FORM, action=PREFIX + capability, price=order["price_sat"])
    main = h(PAGE, short=short, state=state, message=message, form=form)
    return views.page(main, cookie)


async def handle(request: Any, db: Any, wallet: orders.Wallet, origin: str,
                 capability: str, cookie: str | None) -> tuple[Markup, int]:
    """Return the checkout page and its status for GET or POST."""
    await orders.sweep(db, now())
    order = await orders.by_capability(db, capability)
    if order is None:
        return views.page(views.NOT_FOUND, cookie), 404
    if request.method.upper() != "POST":
        state = await orders.reconcile(db, wallet, order)
        return page(origin, capability, await orders.by_id(db, order["id"]), state,
                    cookie), 200  # fmt: skip
    token = parse_qs(await request.text()).get("token", [""])[0].strip()
    try:
        state = await orders.pay(db, wallet, order, token, now())
    except Rejected as refusal:
        return page(origin, capability, order, order["state"], cookie, refusal), 422
    return page(origin, capability, await orders.by_id(db, order["id"]), state,
                cookie), 200  # fmt: skip

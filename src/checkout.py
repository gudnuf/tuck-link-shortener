"""Paid mode (PLAN.md §9): alias checkout routes and the wallet configuration.

With PAID_MODE=on, POST /links with an alias reserves an order and redirects
to /checkout/<capability>; GET there shows the order and reconciles an
uncertain one, POST takes a Cashu token. The capability is the only key to
the order and D1 stores only its hash. The markup is deliberately bare and
adds no names to the UI contract: web checkout is designed in P3.
"""

from __future__ import annotations

import hmac
import re
import time
from typing import Any
from urllib.parse import parse_qs, urlsplit

from workers import Response

import orders
import views
from links import Rejected
from markup import Markup, h
from wallet_client import WalletClient

PREFIX = "/checkout/"
CAPABILITY = re.compile(r"[A-Za-z0-9_-]{43}")  # secrets.token_urlsafe(32)
NPUB = re.compile(r"npub:[0-9a-f]{64}")
# The capability is a bearer value in the path (never a query string): keep it
# out of shared caches, Referer headers and search indexes.
HEADERS = {"cache-control": "no-store", "referrer-policy": "no-referrer",
           "x-robots-tag": "noindex"}  # fmt: skip
HTML = {"content-type": "text/html; charset=utf-8", **HEADERS}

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
CLAIM_LINK = """<p><a href="{href}">Claim your change</a></p>
"""
CHANGE_PAGE = """<main>
<h1>Change for {short}</h1>
<p role="status">{message}</p>
{token}</main>
"""
CHANGE_TOKEN = """<label>Cashu token for {amount} sat
<textarea readonly>{token}</textarea></label>
"""
CHANGE = {
    "available": "Redeem this token in a Cashu wallet. Tuck holds it for you, "
                 "custodially, until it is redeemed or until {until} UTC.",
    "none": "This payment was exact, so there is no change.",
    "spent": "This change was already redeemed.",
    "expired": "The 7-day window to claim this change has ended.",
}  # fmt: skip
MESSAGES = {
    "reserved": "Pay {price} sat to make the alias live. It is held until {until} UTC.",
    "paying": "The payment is in progress. Reload this page for the result.",
    "uncertain": "The payment could not be confirmed yet. Reload this page to "
                 "check again; the token is settled at most once.",
    "active": "Paid. {short} now redirects.",
    "expired": "This checkout expired and the alias is free again.",
}  # fmt: skip


def wallet(env: Any) -> WalletClient | None:
    """The wallet client when PAID_MODE is "on"; None keeps Phase 1 behavior."""
    if getattr(env, "PAID_MODE", "off") != "on":
        return None
    url, secret = getattr(env, "WALLET_URL", ""), getattr(env, "WALLET_SECRET", "")
    return WalletClient(url, secret, getattr(env, "BOT_SECRET", ""))


def now() -> int:
    return int(time.time())


def requester(request: Any, claimed: str, bot_secret: str) -> str:
    """The key for the per-requester limits.

    The web requester is the client IP that Cloudflare's edge sets in
    cf-connecting-ip ("local" without one). The bot speaks for a Nostr user:
    its `requester` field ("npub:<hex>") counts only with the bot's bearer
    secret, so a browser cannot pick its own key."""
    sent = (request.headers.get("authorization") or "").encode()
    if bot_secret and NPUB.fullmatch(claimed) and hmac.compare_digest(
        sent, f"Bearer {bot_secret}".encode()
    ):
        return claimed
    return request.headers.get("cf-connecting-ip") or "local"


async def start(request: Any, db: Any, wallet: WalletClient, alias: str, url: str,
                claimed: str, is_htmx: bool) -> Response:
    """Reserve `alias` and send the browser to its checkout; raises `Rejected`."""
    who = requester(request, claimed, wallet.bot_secret)
    _, capability = await orders.reserve(db, alias, url, who, now())
    if is_htmx:
        return Response("", status=200, headers={"hx-redirect": PREFIX + capability,
                                                 **HEADERS})  # fmt: skip
    return Response("", status=303, headers={"location": PREFIX + capability,
                                             **HEADERS})  # fmt: skip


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
    if state == "active" and order["change_sat"]:
        form = h(CLAIM_LINK, href=f"{PREFIX}{capability}/change")
    main = h(PAGE, short=short, state=state, message=message, form=form)
    return views.page(main, cookie)


async def route(request: Any, db: Any, wallet: orders.Wallet, origin: str,
                cookie: str | None, cross_site: bool) -> Response:
    """Answer any request under /checkout/."""
    method = request.method.upper()
    plain = {"content-type": "text/plain; charset=utf-8", **HEADERS}
    if method not in ("GET", "POST"):
        return Response("Method not allowed\n", status=405,
                        headers={"allow": "GET, POST", **plain})  # fmt: skip
    if method == "POST" and cross_site:
        return Response("Cross-site request refused\n", status=403, headers=plain)
    capability = urlsplit(request.url).path.removeprefix(PREFIX)
    if capability.endswith("/change"):
        if method == "POST":
            return Response("Method not allowed\n", status=405,
                            headers={"allow": "GET", **plain})  # fmt: skip
        capability = capability.removesuffix("/change")
        body, status = await _change(db, wallet, origin, capability, cookie)
        return Response(body, status=status, headers=HTML)
    body, status = await _answer(request, db, wallet, origin, capability, cookie)
    return Response(body, status=status, headers=HTML)


async def _answer(request: Any, db: Any, wallet: orders.Wallet, origin: str,
                  capability: str, cookie: str | None) -> tuple[Markup, int]:
    order = None
    if CAPABILITY.fullmatch(capability):
        await orders.sweep(db, now())
        order = await orders.by_capability(db, capability)
    if order is None:
        return views.page(views.NOT_FOUND, cookie), 404
    if request.method.upper() != "POST":
        state = await orders.reconcile(db, wallet, order, now())
        return page(origin, capability, await orders.by_id(db, order["id"]), state,
                    cookie), 200  # fmt: skip
    token = parse_qs(await request.text()).get("token", [""])[0].strip()
    try:
        state = await orders.pay(db, wallet, order, token, now())
    except Rejected as refusal:
        return page(origin, capability, order, order["state"], cookie, refusal), 422
    return page(origin, capability, await orders.by_id(db, order["id"]), state,
                cookie), 200  # fmt: skip


async def _change(db: Any, wallet: Any, origin: str, capability: str,
                  cookie: str | None) -> tuple[Markup, int]:
    """The change claim: the wallet returns the same token until it is spent."""
    order = None
    if CAPABILITY.fullmatch(capability):
        order = await orders.by_capability(db, capability)
    if order is None or order["state"] != "active":
        return views.page(views.NOT_FOUND, cookie), 404
    short = f"{origin}/{order['alias']}"
    claim = await wallet.change(order["id"])
    if claim is None or "state" not in claim:
        message = "Tuck could not reach its wallet. Reload this page to try again."
        return views.page(h(CHANGE_PAGE, short=short, message=message, token=""),
                          cookie), 503  # fmt: skip
    until = time.strftime("%Y-%m-%d %H:%M", time.gmtime(claim["expires_at"] or 0))
    token = ""
    if claim["state"] == "available":
        token = h(CHANGE_TOKEN, amount=claim["change_sat"], token=claim["token"])
    message = CHANGE[claim["state"]].format(until=until)
    return views.page(h(CHANGE_PAGE, short=short, message=message, token=token),
                      cookie), 200  # fmt: skip

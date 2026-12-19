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
import secrets
import time
from collections.abc import Callable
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
NO_CHANGE_YET = "No change is available yet: the payment has not settled."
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


def requester(request: Any) -> tuple[str, dict[str, str]]:
    """The browser's requester id from its cookie, or a new one and its
    Set-Cookie. A random id, so people behind one shared IP stay apart."""
    found = REQUESTER.search(request.headers.get("cookie") or "")
    if found:
        return found[1], {}
    value = secrets.token_urlsafe(16)
    secure = "; Secure" if request.url.startswith("https:") else ""
    return value, {"set-cookie": f"tuck_requester={value}; Path=/; Max-Age=86400; "
                                 f"HttpOnly; SameSite=Lax{secure}"}  # fmt: skip


def bot_requester(request: Any, claimed: str, bot_secret: str) -> str | None:
    """The Nostr user the bot speaks for, or None for a browser.

    A `requester` field or a bearer counts only with the bot's secret
    (BOT_SECRET). Anything else is refused with 403 rather than ignored, so
    a misconfigured bot fails visibly instead of sharing one web limit."""
    auth = request.headers.get("authorization")
    if not claimed and auth is None:
        return None
    if not (bot_secret and auth and hmac.compare_digest(
            auth.encode(), f"Bearer {bot_secret}".encode())):  # fmt: skip
        raise Rejected("This request is not from the Tuck bot.", 403, field="alias")
    if not NPUB.fullmatch(claimed):
        raise Rejected("The requester must be npub:<64 hex>.", 403, field="alias")
    return claimed


async def start(request: Any, db: Any, wallet: WalletClient, alias: str, url: str,
                claimed: str, is_htmx: bool) -> Response:
    """Reserve `alias` and send the browser to its checkout; raises `Rejected`.

    On the web the rate limit counts by client IP, which Cloudflare's edge
    sets in cf-connecting-ip ("local" without one), so clearing the cookie
    that names the requester does not reset it. The bot's npub is both the
    requester and the rate-limit source."""
    npub = bot_requester(request, claimed, wallet.bot_secret)
    if npub:
        who, set_cookie, source = npub, {}, None
    else:
        who, set_cookie = requester(request)
        source = request.headers.get("cf-connecting-ip") or "local"
    _, capability = await orders.reserve(db, alias, url, who, now(), source)
    target = {"hx-redirect" if is_htmx else "location": PREFIX + capability}
    return Response("", status=200 if is_htmx else 303,
                    headers={**target, **HEADERS, **set_cookie})  # fmt: skip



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


async def route(request: Any, db: Any, wallet: orders.Wallet,
                cross_site: Callable[[Any, str], bool]) -> Response:
    """Answer any request under /checkout/; `cross_site` is entry's check."""
    method = request.method.upper()
    parts = urlsplit(request.url)
    origin, cookie = f"{parts.scheme}://{parts.netloc}", request.headers.get("cookie")
    plain = {"content-type": "text/plain; charset=utf-8", **HEADERS}
    if method not in ("GET", "POST"):
        return Response("Method not allowed\n", status=405,
                        headers={"allow": "GET, POST", **plain})  # fmt: skip
    if method == "POST" and cross_site(request, origin):
        return Response("Cross-site request refused\n", status=403, headers=plain)
    capability = parts.path.removeprefix(PREFIX)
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
    """The change claim, the only place the change token is shown. The wallet
    returns the same token until it is spent."""
    order = None
    if CAPABILITY.fullmatch(capability):
        order = await orders.by_capability(db, capability)
    if order is None:
        return views.page(views.NOT_FOUND, cookie), 404
    short = f"{origin}/{order['alias']}"

    def answer(message: str, status: int,
               token: Markup | str = "") -> tuple[Markup, int]:
        main = h(CHANGE_PAGE, short=short, message=message, token=token)
        return views.page(main, cookie), status

    if order["state"] != "active":
        return answer(NO_CHANGE_YET, 409)
    # Validated against ChangeClaim, or an ErrorResponse, or None.
    claim = await wallet.change(order["id"])
    if claim is None:
        return answer("Tuck could not reach its wallet. Reload this page to try "
                      "again.", 503)  # fmt: skip
    if "state" not in claim:  # an ErrorResponse, e.g. order_conflict
        return answer(NO_CHANGE_YET, 409)
    until = time.strftime("%Y-%m-%d %H:%M", time.gmtime(claim["expires_at"] or 0))
    token = ""
    if claim["state"] == "available":
        token = h(CHANGE_TOKEN, amount=claim["change_sat"], token=claim["token"])
    return answer(CHANGE[claim["state"]].format(until=until), 200, token)

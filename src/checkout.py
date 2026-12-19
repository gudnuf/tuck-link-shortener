"""Paid mode (PLAN.md §9): alias checkout routes and the wallet configuration.

With PAID_MODE=on, POST /links with an alias reserves an order and redirects
to /checkout/<capability>; GET there shows the order and reconciles an
uncertain one, POST takes a Cashu token. The capability is the only key to
the order and D1 stores only its hash. The markup is deliberately bare and
adds no names to the UI contract: web checkout is designed in P3.
"""

from __future__ import annotations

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
    return WalletClient(url, secret)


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


async def start(request: Any, db: Any, alias: str, url: str,
                is_htmx: bool) -> Response:
    """Reserve `alias` and send the browser to its checkout; raises `Rejected`.

    The rate limit counts by client IP, which Cloudflare's edge sets in
    cf-connecting-ip ("local" without one), so clearing the cookie that
    names the requester does not reset it."""
    who, set_cookie = requester(request)
    ip = request.headers.get("cf-connecting-ip") or "local"
    _, capability = await orders.reserve(db, alias, url, who, now(), ip)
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

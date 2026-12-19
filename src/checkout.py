"""Paid mode (PLAN.md §9): alias checkout routes and the wallet configuration.

With PAID_MODE=on, POST /links with an alias reserves an order and redirects
to /checkout/<capability>; GET there shows the order and reconciles an
uncertain one, POST takes a Cashu token. The capability is the only key to
the order and D1 stores only its hash. Every page here is rendered from the
templates below, with the names in tests/fixtures/contract.html.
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
from markup import Markup, h, join
from wallet_client import WalletClient

PREFIX = "/checkout/"
CAPABILITY = re.compile(r"[A-Za-z0-9_-]{43}")  # secrets.token_urlsafe(32)
NPUB = re.compile(r"npub:[0-9a-f]{64}")
# The capability is a bearer value in the path (never a query string): keep it
# out of shared caches, Referer headers and search indexes. The site's CSP and
# nosniff apply too; no-referrer replaces its Referrer-Policy.
HEADERS = {**views.SECURITY, "cache-control": "no-store",
           "referrer-policy": "no-referrer", "x-robots-tag": "noindex"}  # fmt: skip
# app.ts swaps a 503 only when it names its target (any other 503 is plain text).
RETARGET = {"hx-retarget": "#checkout"}
HTML = {"content-type": "text/html; charset=utf-8", **HEADERS}
REQUESTER = re.compile(r"(?:^|;)\s*tuck_requester=([A-Za-z0-9_-]{22})\s*(?:;|$)")

# Each page is one <main>; its data-state names what it shows. hx-history keeps
# htmx from ever writing a page that may hold a token to localStorage.
MAIN = """<main id="{id}" class="checkout" data-state="{state}" \
hx-history="false"{poll}>
<h1 class="lede"{focus}>{title}</h1>
{body}</main>
<div id="announce" class="visually-hidden" role="status" aria-live="polite"></div>
"""
# The page asks for itself and swaps <main> when the state has moved on; the
# answer then carries no trigger, which ends the polling.
POLL = ' hx-get="{path}" hx-trigger="every 3s" hx-target="this" hx-select="main" \
hx-swap="outerHTML"'
# A state reached by a swap moves focus to its heading, so it is read out.
FOCUS = Markup(' tabindex="-1" autofocus')
ORDER = """<div class="order">
<p class="link-short"><code{mark}>{short}</code>{badge}</p>
{rest}</div>
"""
BADGE = ' <span class="badge{live}">{badge}</span>'
DEST = '<p class="link-dest"><span class="link-url" title="{url}">{url}</span></p>\n'
SHORT_URL = Markup(" data-short-url")
# no-referrer is already the page's policy; rel repeats it on the one link
# that opens another tab.
ACTIONS = """<div class="link-actions">
<button class="button copy" type="button" data-copy="{short}" \
aria-label="Copy {short}" autofocus>Copy</button>
<a class="button open" href="{short}" target="_blank" rel="noopener noreferrer" \
aria-label="Open {short}">Open</a>
</div>
"""
# The mint can take the wallet's whole 15 s, past htmx's 10 s default.
FORM = """<form id="pay-form" class="pay" action="{action}" method="post"
{state}hx-post="{action}" hx-target="#checkout" hx-select="main" hx-swap="outerHTML"
hx-sync="this:drop" hx-disabled-elt="find button[type=submit]"
hx-request="&quot;timeout&quot;:30000">
<div class="composer token-field">
<label class="field-label" for="token">Cashu token</label>
<textarea id="token" name="token" rows="4" autocomplete="off" autocapitalize="none"
autocorrect="off" spellcheck="false" placeholder="cashuB…"{invalid}></textarea>
<button class="button button-primary" type="submit" \
data-pending-label="Paying…">Pay {price} sat</button>
</div>
<p id="pay-error" class="form-error" data-network-error="Could not reach Tuck. \
Reload this page to see whether the payment went through.">{message}</p>
<p class="field-hint">Paste a token from the Testnut mint, in sat. If it is worth \
more than {price} sat, Tuck holds the change for you to claim on this page.</p>
</form>
<p class="field-hint">Save this page's address. It is the only way back to this \
checkout and to any change.</p>
"""
INVALID = Markup(' aria-invalid="true" aria-describedby="pay-error" autofocus')
TEXT = '<p class="checkout-text">{text}</p>\n'
LINKS = '<div class="checkout-actions">\n{links}</div>\n'
LINK = '<a class="button{kind}" href="{href}">{label}</a>\n'
PRIMARY = " button-primary home-link"
FAILURES = {
    "underpaid": "The token is worth less than the price and fees. Nothing was "
                 "spent. Paste a larger one.",
    "wrong_mint": "Tuck accepts tokens from the Testnut mint only. Nothing was spent.",
    "wrong_unit": "Tuck accepts tokens in the sat unit only. Nothing was spent.",
    "already_spent": "That token was already spent. Paste an unspent one.",
    "invalid_token": "That token could not be read. Nothing was spent. Paste the "
                     "whole token, from cashu to its last character.",
    "mint_unavailable": "The mint did not answer. Nothing was spent. Try again in "
                        "a moment.",
    "unknown_order": "The wallet has no record of the payment. Nothing was spent. "
                     "Paste the token again.",
}  # fmt: skip
PENDING = ("paying", "uncertain", "paid")
TITLES = {
    "reserved": "Pay {price} sat for this alias.",
    "active": "Paid. Your alias is live.",
    "expired": "This checkout expired.",
    "unavailable": "Tuck could not reach its database.",
}
CHECKING = (
    "Tuck sent your token to the mint and is waiting for a clear answer. A token "
    "is settled at most once. This page checks every 3 seconds and updates itself."
)
LIVE = "It redirects to your destination and counts every click."
CHANGE_HELD = (
    "Your change of {change} sat is held for you. Claim it within 7 days; this "
    "page's address is the only way back to it."
)
EXPIRED = (
    "Nobody paid for {short} within 10 minutes, so the alias is free again. "
    "Nothing was charged."
)
UNAVAILABLE = (
    "A token is settled at most once, and this page picks up where it left off. "
    "Reload it to see where the payment stands."
)
CHANGE_TOKEN = """<div class="composer token-field">
<label class="field-label" for="change-token">Cashu token, {amount} sat</label>
<textarea id="change-token" rows="4" data-short-url readonly>{token}</textarea>
<button class="button copy" type="button" data-copy="{token}" autofocus>Copy</button>
</div>
"""
# state: (heading, message)
CHANGE = {
    "available": ("Your change is {amount} sat.",
                  "Redeem this token in a Cashu wallet soon. Tuck holds it for you, "
                  "custodially, until it is redeemed or until {until}. Anyone who "
                  "has the token can spend it."),
    "none": ("No change to claim.", "This payment was exact, so there is no change."),
    "spent": ("This change is redeemed.",
              "This change was already redeemed in a wallet. Nothing is left to "
              "claim."),
    "expired": ("The claim window has closed.",
                "The 7-day window to claim this change has ended."),
    "pending": ("No change yet.",
                "No change is available yet: the payment has not settled."),
    "unreachable": ("Tuck could not reach its wallet.",
                    "Nothing changed. Try again in a moment."),
}  # fmt: skip
DESTINATION = "SELECT url FROM links WHERE code = ?"


def wallet(env: Any) -> WalletClient | None:
    """The wallet client when PAID_MODE is "on"; None keeps Phase 1 behavior."""
    if getattr(env, "PAID_MODE", "off") != "on":
        return None
    url, secret = getattr(env, "WALLET_URL", ""), getattr(env, "WALLET_SECRET", "")
    return WalletClient(url, secret, getattr(env, "BOT_SECRET", ""))


def price(wallet: WalletClient | None) -> int | None:
    """What the home form says an alias costs; None with paid mode off."""
    return orders.PRICE_SAT if wallet else None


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



def utc(when: int, fmt: str = "%H:%M") -> Markup:
    at = time.gmtime(when)
    iso = time.strftime("%Y-%m-%dT%H:%MZ", at)
    return h('<time datetime="{iso}">{text} UTC</time>', iso=iso,
             text=time.strftime(fmt, at))  # fmt: skip


def links(*items: tuple[str, str, str]) -> Markup:
    """A row of link buttons from (href, label, extra classes)."""
    return h(LINKS, links=join(h(LINK, href=href, label=label, kind=kind)
                               for href, label, kind in items))  # fmt: skip


def main(state: str, title: str, body: Markup, cookie: str | None, *,
         id: str = "checkout", poll: Markup | str = "",
         focus: Markup | str = "") -> Markup:
    return views.page(h(MAIN, id=id, state=state, title=title, body=body, poll=poll,
                        focus=focus), cookie)  # fmt: skip


def page(origin: str, capability: str, order: dict[str, Any], state: str, url: str,
         cookie: str | None, refusal: Rejected | None = None) -> Markup:
    path, short = PREFIX + capability, f"{origin}/{order['alias']}"
    price, change, pending = order["price_sat"], order["change_sat"], state in PENDING

    def summary(badge: Markup | str, actions: Markup | str = "") -> Markup:
        live = " badge-live" if pending else ""
        return h(ORDER, short=short, mark=SHORT_URL,
                 badge=h(BADGE, badge=badge, live=live),
                 rest=join([h(DEST, url=url), actions]))  # fmt: skip

    if pending:
        body = join([summary("Checking"), h(TEXT, text=CHECKING),
                     links((path, "Check now", ""))])  # fmt: skip
    elif state == "active":
        claim = [(f"{path}/change", "Claim your change", "")] if change else []
        held = h(TEXT, text=CHANGE_HELD.format(change=change)) if change else ""
        body = join([summary("Paid", h(ACTIONS, short=short)), h(TEXT, text=LIVE),
                     held, links(*claim, ("/", "All links", ""))])  # fmt: skip
    elif state == "expired":
        body = join([h(TEXT, text=EXPIRED.format(short=short)),
                     links(("/", "Start again", PRIMARY))])  # fmt: skip
    else:
        failure = f"{refusal} Nothing was spent." if refusal else FAILURES.get(
            order["failure"] or "")  # fmt: skip
        error = join([views.ERROR_ICON, failure]) if failure else ""
        form = h(FORM, action=path, price=price, message=error,
                 state=Markup('data-state="error" ' if failure else ""),
                 invalid=INVALID if failure else "")  # fmt: skip
        body = join([summary(h("Held until {until}", until=utc(order["expires_at"]))),
                     form])  # fmt: skip
    title = "Checking with the mint." if pending else TITLES[state].format(price=price)
    return main(state, title, body, cookie,
                poll=h(POLL, path=path) if pending else "",
                focus=FOCUS if pending or state == "expired" else "")  # fmt: skip


def unavailable(path: str, cookie: str | None) -> Markup:
    """The page for a D1 failure under /checkout/, where an htmx submit or poll
    needs a <main> to swap in. It reads nothing, so it cannot fail the same way."""
    body = join([h(TEXT, text=UNAVAILABLE), links((path, "Reload", ""))])
    return main("unavailable", TITLES["unavailable"], body, cookie, focus=FOCUS)


def refused(request: Any, origin: str, cross_site: Callable[[Any, str], bool]) -> bool:
    """entry's cross-site check, except for this page's own no-JS POST: under
    no-referrer, Chromium sends it with `Origin: null`. Sec-Fetch-Site is set
    by the browser, so same-origin there is trusted; without it, refuse."""
    if (request.headers.get("origin") == "null"
            and request.headers.get("sec-fetch-site") == "same-origin"):  # fmt: skip
        return False
    return cross_site(request, origin)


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
    if method == "POST" and refused(request, origin, cross_site):
        return Response("Cross-site request refused\n", status=403, headers=plain)
    capability = parts.path.removeprefix(PREFIX)
    extra: dict[str, str] = {}
    try:
        if capability.endswith("/change"):
            if method == "POST":
                return Response("Method not allowed\n", status=405,
                                headers={"allow": "GET", **plain})  # fmt: skip
            capability = capability.removesuffix("/change")
            body, status = await _change(db, wallet, origin, capability, cookie)
        else:
            body, status = await _answer(request, db, wallet, origin, capability,
                                         cookie)  # fmt: skip
    except Exception:
        body, status, extra = unavailable(parts.path, cookie), 503, RETARGET
    return Response(body or None, status=status, headers={**HTML, **extra})


async def _answer(request: Any, db: Any, wallet: orders.Wallet, origin: str,
                  capability: str, cookie: str | None) -> tuple[Markup | str, int]:
    order = None
    if CAPABILITY.fullmatch(capability):
        await orders.sweep(db, now())
        order = await orders.by_capability(db, capability)
    if order is None:
        return views.page(views.NOT_FOUND, cookie), 404
    # The alias row holds the destination while the order lives; an expired
    # order's alias may already be someone else's.
    held = await db.prepare(DESTINATION).bind(order["alias"]).first()
    url = held["url"] if held else ""
    if request.method.upper() != "POST":
        state = await orders.reconcile(db, wallet, order, now())
        if state in PENDING and request.headers.get("hx-request") == "true":
            return "", 204  # the poll found nothing new, so htmx swaps nothing
        return page(origin, capability, await orders.by_id(db, order["id"]), state,
                    url, cookie), 200  # fmt: skip
    token = parse_qs(await request.text()).get("token", [""])[0].strip()
    try:
        state = await orders.pay(db, wallet, order, token, now())
    except Rejected as refusal:
        return page(origin, capability, order, order["state"], url, cookie,
                    refusal), 422  # fmt: skip
    return page(origin, capability, await orders.by_id(db, order["id"]), state,
                url, cookie), 200  # fmt: skip


async def _change(db: Any, wallet: Any, origin: str, capability: str,
                  cookie: str | None) -> tuple[Markup, int]:
    """The change claim, the only place the change token is shown. The wallet
    returns the same token until it is spent."""
    order = None
    if CAPABILITY.fullmatch(capability):
        order = await orders.by_capability(db, capability)
    if order is None:
        return views.page(views.NOT_FOUND, cookie), 404
    path = PREFIX + capability
    back = (path, "Back to checkout", "")

    def answer(state: str, status: int, token: Markup | str = "",
               *more: tuple[str, str, str], **values: object) -> tuple[Markup, int]:
        title, message = (h(text, **values) for text in CHANGE[state])
        alias = h(ORDER, short=f"{origin}/{order['alias']}", mark="", badge="", rest="")
        body = join([alias, h(TEXT, text=message), token, links(*more, back)])
        return main(state, title, body, cookie, id="change"), status

    if order["state"] != "active":
        return answer("pending", 409)
    # Validated against ChangeClaim, or an ErrorResponse, or None.
    claim = await wallet.change(order["id"])
    if claim is None:
        return answer("unreachable", 503, "", (f"{path}/change", "Try again", ""))
    if "state" not in claim:  # an ErrorResponse, e.g. order_conflict
        return answer("pending", 409)
    token = ""
    if claim["state"] == "available":
        token = h(CHANGE_TOKEN, amount=claim["change_sat"], token=claim["token"])
    return answer(claim["state"], 200, token, amount=claim["change_sat"],
                  until=utc(claim["expires_at"] or 0, "%Y-%m-%d %H:%M"))  # fmt: skip

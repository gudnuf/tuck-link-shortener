"""Fetch handler: explicit dispatch, HTTP only.

Wrangler serves /assets/* and /favicon.svg before this code runs. Known routes
match first, then a single-segment short code; anything else is a 404 with no
database query.
"""

from __future__ import annotations

from typing import Any
from urllib.parse import parse_qs, urlsplit

from workers import Response, WorkerEntrypoint

import checkout
import links
import orders
import views
from links import CODE_RE, RESERVED, Rejected
from wallet_client import WalletClient

ALLOW = {"/": ("GET", "HEAD"), "/links": ("GET", "POST"), "code": ("GET", "HEAD")}

# Counts change on every click, one URL answers htmx and plain browsers
# differently, and pages follow the theme cookie, so nothing may be reused.
NO_STORE = {"cache-control": "no-store", "vary": "HX-Request"}
RETARGET = {"hx-retarget": "#create-form", "hx-reswap": "outerHTML"}


def html(body: str, status: int = 200, extra: dict[str, str] | None = None,
         *, head: bool = False) -> Response:
    headers = {"content-type": "text/html; charset=utf-8", **NO_STORE, **(extra or {})}
    return Response("" if head else body, status=status, headers=headers)


def redirect(url: str, status: int, extra: dict[str, str] | None = None) -> Response:
    headers = {"location": url, **NO_STORE, **(extra or {})}
    return Response("", status=status, headers=headers)


def plain(body: str, status: int, extra: dict[str, str] | None = None) -> Response:
    headers = {"content-type": "text/plain; charset=utf-8", **(extra or {})}
    return Response(body, status=status, headers=headers)


def code_from_path(path: str) -> str | None:
    """Return the lowercased code for a single-segment path, else None."""
    segment = path[1:].lower().removesuffix("/")
    return segment if CODE_RE.match(segment) and segment not in RESERVED else None


def cross_site(request: Any, origin: str) -> bool:
    sent = request.headers.get("origin")
    return (sent is not None and sent != origin) or (
        request.headers.get("sec-fetch-site") == "cross-site"
    )


async def create(request: Any, db: Any, origin: str, cookie: str | None,
                 is_htmx: bool, wallet: orders.Wallet | None) -> Response:
    fields = parse_qs(await request.text(), keep_blank_values=True)
    raw_url = fields.get("url", [""])[0]
    raw_alias = fields.get("alias", [""])[0]
    try:
        url = links.normalize_url(raw_url, own_origin=origin)
        alias = links.parse_alias(raw_alias)
        if alias and wallet:
            # Paid mode: an alias is only ever held here, never created free.
            who, set_cookie = checkout.requester(cookie, origin)
            _, capability = await orders.reserve(db, alias, url, who, checkout.now())
            path = checkout.PREFIX + capability
            extra = {**checkout.HEADERS, **set_cookie}
            if is_htmx:
                return html("", 200, {"hx-redirect": path, **extra})
            return redirect(path, 303, extra)
        code = await links.create(db, url, alias)
    except Rejected as error:
        refusal = error
    except Exception:
        # A D1 failure: re-render the form so the input survives a retry.
        refusal = Rejected(links.SAVE_FAILED, 503)
    else:
        if not is_htmx:
            return redirect(f"/?created={code}", 303)
        fragment = views.created_fragment(origin, await links.all_links(db), code)
        return html(fragment, 201)

    form = views.form(origin, raw_url, raw_alias, refusal)
    if is_htmx:
        # The form failed, not the list: swap it in place, without a transition.
        return html(form, refusal.status, RETARGET)
    # After a D1 failure the list may be unreadable too, so show the form alone.
    rows = None if refusal.status == 503 else await links.all_links(db)
    return html(views.home(origin, rows, cookie, form_html=form), refusal.status)


async def route(request: Any, db: Any,
                wallet: orders.Wallet | None = None) -> Response:
    method = request.method.upper()
    parts = urlsplit(request.url)
    origin = f"{parts.scheme}://{parts.netloc}"
    cookie = request.headers.get("cookie")
    is_htmx = request.headers.get("hx-request") == "true"
    code = code_from_path(parts.path)
    key = parts.path if parts.path in ALLOW else "code" if code else None

    if key and method not in ALLOW[key]:
        return plain("Method not allowed\n", 405, {"allow": ", ".join(ALLOW[key])})
    if key == "/":
        created = parse_qs(parts.query).get("created", [None])[0]
        page = views.home(origin, await links.all_links(db), cookie, created)
        return html(page, head=method == "HEAD")
    if key == "/links" and method == "GET":
        if not is_htmx:
            return redirect("/", 303)
        return html(views.links_section(origin, await links.all_links(db)))
    if key == "/links":
        if cross_site(request, origin):
            return plain("Cross-site request refused\n", 403)
        return await create(request, db, origin, cookie, is_htmx, wallet)
    capability = parts.path.removeprefix(checkout.PREFIX)
    if wallet and parts.path.startswith(checkout.PREFIX) and "/" not in capability:
        private = {**NO_STORE, **checkout.HEADERS}
        if method not in ("GET", "POST"):
            return plain("Method not allowed\n", 405, {"allow": "GET, POST", **private})
        if method == "POST" and cross_site(request, origin):
            return plain("Cross-site request refused\n", 403, private)
        body, status = await checkout.handle(request, db, wallet, origin, capability,
                                             cookie)  # fmt: skip
        return html(body, status, checkout.HEADERS)
    if code:
        # Only a GET counts; HEAD looks the code up without changing it.
        url = await links.destination(db, code, count=method == "GET")
        if url is not None:
            return redirect(url, 302)
    return html(views.page(views.NOT_FOUND, cookie), 404, head=method == "HEAD")


def paid_wallet(env: Any) -> WalletClient | None:
    """The wallet client when PAID_MODE is "on"; None keeps Phase 1 behavior."""
    if getattr(env, "PAID_MODE", "off") != "on":
        return None
    url, secret = getattr(env, "WALLET_URL", ""), getattr(env, "WALLET_SECRET", "")
    return WalletClient(url, secret)


class Default(WorkerEntrypoint):
    async def fetch(self, request: Any) -> Response:
        try:
            return await route(request, self.env.DB, paid_wallet(self.env))
        except Exception:
            # A D1 error answers 503: no traceback, and no 302 for a failed count.
            # The checkout headers too: this may answer a /checkout/<capability>.
            return plain("Tuck could not reach its database. Try again.\n", 503,
                         {"cache-control": "no-store", **checkout.HEADERS})

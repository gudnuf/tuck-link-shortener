"""Fetch handler: explicit dispatch, HTTP only.

Wrangler serves /assets/* and /favicon.svg before this code runs. Known routes
match first, then a single-segment short code; anything else is a 404 with no
database query.
"""

from __future__ import annotations

import sys
import traceback
from typing import Any
from urllib.parse import parse_qs, urlsplit

from workers import Response, WorkerEntrypoint

import checkout
import links
import views
from links import CODE_RE, RESERVED, Rejected

ALLOW = {"/": ("GET", "HEAD"), "/links": ("GET", "POST"), "code": ("GET", "HEAD")}

# Counts change on every click, one URL answers htmx and plain browsers
# differently, and pages follow the theme cookie, so nothing may be reused.
NO_STORE = {"cache-control": "no-store", "vary": "HX-Request"}
RETARGET = {"hx-retarget": "#create-form", "hx-reswap": "outerHTML"}
# Scripts come only from Tuck. The one inline <style> (hiding Copy without JS)
# is allowed by its hash. Style attributes carry only per-row
# view-transition-name values, and the one data: image is the mark's CSS mask.
# no-referrer makes Chromium send `Origin: null` on the no-JS form POST, which
# cross_site() refuses (variants.spec.ts fails with it).
SECURITY = {
    "x-content-type-options": "nosniff",
    "referrer-policy": "strict-origin-when-cross-origin",
    "content-security-policy": "default-src 'self'; img-src 'self' data:; "
    f"style-src 'self' '{views.NOSCRIPT_HASH}'; style-src-attr 'unsafe-inline'; "
    "frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
}


def html(body: str, status: int = 200, extra: dict[str, str] | None = None,
         *, head: bool = False) -> Response:
    headers = {"content-type": "text/html; charset=utf-8", **NO_STORE, **SECURITY,
               **(extra or {})}
    return Response("" if head else body, status=status, headers=headers)


def redirect(url: str, status: int) -> Response:
    return Response("", status=status, headers={"location": url, **NO_STORE})


def plain(body: str, status: int, extra: dict[str, str] | None = None) -> Response:
    headers = {"content-type": "text/plain; charset=utf-8",
               "x-content-type-options": "nosniff", **(extra or {})}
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


def log_failure(what: str) -> None:
    """Log a caught failure: a template bug must not pass as a D1 outage.

    Only the step or method and path are named, never the request body,
    query or headers.
    """
    print(f"tuck: {what} failed", file=sys.stderr)
    traceback.print_exc()


async def rows_or_none(db: Any) -> list[dict[str, Any]] | None:
    """The list, or None when D1 fails: pages then show it as unavailable."""
    try:
        return await links.all_links(db)
    except Exception:
        log_failure("list read")
        return None


async def post_link(request: Any, db: Any, origin: str, cookie: str | None,
                    is_htmx: bool, wallet: Any) -> Response:
    fields = parse_qs(await request.text(), keep_blank_values=True)
    raw_url = fields.get("url", [""])[0]
    raw_alias = fields.get("alias", [""])[0]
    try:
        url = links.normalize_url(raw_url, own_origin=origin)
        alias = links.parse_alias(raw_alias)
        if alias and wallet:  # paid mode: an alias is held for checkout, never free
            return await checkout.start(request, db, wallet, alias, url,
                                        fields.get("requester", [""])[0], is_htmx)
        link = await links.create(db, url, alias)
    except Rejected as error:
        refusal = error
    except Exception:
        # A D1 failure: re-render the form so the input survives a retry.
        log_failure("save")
        refusal = Rejected(links.SAVE_FAILED, 503, field=None)
    else:
        if not is_htmx:
            return redirect(f"/?created={link['code']}", 303)
        # The row is committed: a failed list read must not report a failure.
        fragment = views.created_fragment(origin, await rows_or_none(db), link,
                                          checkout.price(wallet))
        return html(fragment, 201)

    form = views.form(origin, raw_url, raw_alias, refusal,
                      price=checkout.price(wallet))
    if is_htmx:
        # The form failed, not the list: swap it in place, without a transition.
        return html(form, refusal.status, RETARGET)
    # After a D1 failure the list is not read again.
    rows = None if refusal.status == 503 else await rows_or_none(db)
    return html(views.home(origin, rows, cookie, form_html=form), refusal.status)


async def route(request: Any, db: Any, wallet: Any = None) -> Response:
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
        rows = await rows_or_none(db)
        page = views.home(origin, rows, cookie, created, price=checkout.price(wallet))
        return html(page, 200 if rows is not None else 503, head=method == "HEAD")
    if key == "/links" and method == "GET":
        if not is_htmx:
            return redirect("/", 303)
        return html(views.links_section(origin, await links.all_links(db)))
    if key == "/links":
        if cross_site(request, origin):
            return plain("Cross-site request refused\n", 403)
        return await post_link(request, db, origin, cookie, is_htmx, wallet)
    if wallet and parts.path.startswith(checkout.PREFIX):
        return await checkout.route(request, db, wallet, cross_site)
    if code:
        # Only a GET counts; HEAD looks the code up without changing it.
        url = await links.destination(db, code, count=method == "GET")
        if url is not None:
            return redirect(url, 302)
    return html(views.page(views.NOT_FOUND, cookie), 404, head=method == "HEAD")


class Default(WorkerEntrypoint):
    async def fetch(self, request: Any) -> Response:
        try:
            return await route(request, self.env.DB, checkout.wallet(self.env))
        except Exception:
            log_failure(f"{request.method.upper()} {urlsplit(request.url).path}")
            # A D1 error answers 503: the traceback goes to the log, never to the
            # visitor, and a failed count is never a 302. Checkout headers
            # (no-store and more): it may answer a checkout URL.
            return plain("Tuck could not reach its database. Try again.\n", 503,
                         checkout.HEADERS)

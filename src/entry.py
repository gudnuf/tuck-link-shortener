"""Fetch handler: explicit dispatch, HTTP only.

Wrangler serves /assets/* and /favicon.svg before this code runs. Known routes
match first, then a single-segment short code, /links/<code> (its ticket) or
/links/<code>/qr.svg and qr.png (its QR code); anything else is a 404 with no
database query.
"""

from __future__ import annotations

import sys
import traceback
from typing import Protocol
from urllib.parse import parse_qs, urlsplit

from workers import Response, WorkerEntrypoint

import links
import views
from links import CODE_RE, RESERVED, D1Database, LinkRow, Rejected
from markup import join

ALLOW = {"/": ("GET", "HEAD"), "/links": ("GET", "HEAD", "POST"),
         "code": ("GET", "HEAD"), "ticket": ("GET", "HEAD"), "qr": ("GET", "HEAD")}
QR_TYPES = {"svg": "image/svg+xml", "png": "image/png"}
# A code's QR code never changes: codes are never reassigned or edited.
IMMUTABLE = "public, max-age=31536000, immutable"

# Counts change on every click, one URL answers htmx and plain browsers
# differently, and pages follow the theme cookie, so nothing may be reused.
NO_STORE = {"cache-control": "no-store", "vary": "HX-Request"}
# Scripts, styles and images come only from Tuck. The one inline <style>
# (hiding Copy without JS) is allowed by its hash.
# no-referrer makes Chromium send `Origin: null` on the no-JS form POST, which
# cross_site() refuses (variants.spec.ts fails with it).
SECURITY = {
    "x-content-type-options": "nosniff",
    "referrer-policy": "strict-origin-when-cross-origin",
    "content-security-policy": "default-src 'self'; "
    f"style-src 'self' '{views.NOSCRIPT_HASH}'; "
    "frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
}


class Headers(Protocol):
    def get(self, name: str, /) -> str | None: ...


class Request(Protocol):
    @property
    def method(self) -> str: ...
    @property
    def url(self) -> str: ...
    @property
    def headers(self) -> Headers: ...
    async def text(self) -> str: ...


class Env(Protocol):
    DB: D1Database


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


def ticket_from_path(path: str) -> str | None:
    """Return the code for /links/<code>, matched like a redirect, else None."""
    return code_from_path(path[6:]) if path.startswith("/links/") else None


def qr_from_path(path: str) -> tuple[str, str] | None:
    """Return (code, "svg" or "png") for /links/<code>/qr.svg or .png, else None."""
    head, _, kind = path.rpartition("/qr.")
    # ticket_from_path tolerates one trailing slash; /links/<code>//qr.png is not.
    if kind not in QR_TYPES or head.endswith("/"):
        return None
    code = ticket_from_path(head)
    return (code, kind) if code else None


def cross_site(request: Request, origin: str) -> bool:
    sent = request.headers.get("origin")
    return (sent is not None and sent != origin) or (
        request.headers.get("sec-fetch-site") == "cross-site"
    )


def log_failure(what: str) -> None:
    """Log a caught failure: a template bug must not pass as a D1 outage.

    Only the step or method and path, the exception type and its frames are
    logged. Exception messages and chained causes are not: an adapter may
    echo bound values (a submitted URL) in them.
    """
    error = sys.exc_info()[1]
    frames = "".join(traceback.format_tb(error.__traceback__ if error else None))
    print(f"tuck: {what} failed: {type(error).__name__}\n"
          f"Traceback (most recent call last):\n{frames}", end="", file=sys.stderr)


# The home page lists the newest few; /links lists every link.
RECENT = 5


async def rows_or_none(db: D1Database,
                       limit: int | None = RECENT) -> list[LinkRow] | None:
    """The list, or None when D1 fails: pages then show it as unavailable."""
    try:
        return await links.all_links(db, limit)
    except Exception:
        log_failure("list read")
        return None


async def post_link(request: Request, db: D1Database, origin: str, cookie: str | None,
                    is_htmx: bool) -> Response:
    fields = parse_qs(await request.text(), keep_blank_values=True)
    raw_url = fields.get("url", [""])[0]
    raw_alias = fields.get("alias", [""])[0]
    try:
        url = links.normalize_url(raw_url, own_origin=origin)
        code = await links.create(db, url, links.parse_alias(raw_alias))
    except Rejected as error:
        refusal = error
    except Exception:
        # A D1 failure: re-render the form so the input survives a retry.
        log_failure("save")
        refusal = Rejected(links.SAVE_FAILED, 503, field=None)
    else:
        # The ticket is a page of its own, so Back returns to the form. htmx
        # follows HX-Redirect with a full navigation; a 303 would be followed
        # inside the request and swapped into the form.
        ticket = f"/links/{code}?created=1"
        if is_htmx:
            return Response("", status=200, headers={"hx-redirect": ticket, **NO_STORE})
        return redirect(ticket, 303)

    form = views.form(origin, raw_url, raw_alias, refusal)
    if is_htmx:
        # The form swaps itself in place. A failed save marks no field, so the
        # live region says what happened.
        announce = views.announce(str(refusal)) if refusal.field is None else ""
        return html(join([form, announce]), refusal.status)
    # After a D1 failure the list is not read again.
    rows = None if refusal.status == 503 else await rows_or_none(db)
    return html(views.home(origin, rows, cookie, form_html=form), refusal.status)


async def route(request: Request, db: D1Database) -> Response:
    method = request.method.upper()
    parts = urlsplit(request.url)
    # One trailing slash is tolerated, as on /<code>/ and /links/<code>/.
    path = "/links" if parts.path == "/links/" else parts.path
    origin = f"{parts.scheme}://{parts.netloc}"
    cookie = request.headers.get("cookie")
    is_htmx = request.headers.get("hx-request") == "true"
    code = code_from_path(path)
    ticket = ticket_from_path(path)
    qr = qr_from_path(path)
    key = (path if path in ALLOW else "code" if code
           else "ticket" if ticket else "qr" if qr else None)

    if key and method not in ALLOW[key]:
        return plain("Method not allowed\n", 405, {"allow": ", ".join(ALLOW[key])})
    if key == "/" and method == "GET" and is_htmx:
        # The home page's own list, for its Refresh and its poll.
        return html(views.links_section(origin, await links.all_links(db, RECENT)))
    if key == "/":
        rows = await rows_or_none(db)
        page = views.home(origin, rows, cookie)
        return html(page, 200 if rows is not None else 503, head=method == "HEAD")
    if ticket and (link := await links.ticket(db, ticket)):
        # ?created= only adds the badge to a link that exists.
        created = "created" in parse_qs(parts.query)
        return html(views.ticket(origin, link, cookie, created), head=method == "HEAD")
    if qr and await links.ticket(db, qr[0]):
        image = views.qr_code(f"{origin}/{qr[0]}", qr[1])
        return Response("" if method == "HEAD" else image, headers={
            "content-type": QR_TYPES[qr[1]], "cache-control": IMMUTABLE,
            "x-content-type-options": "nosniff"})
    if key == "/links" and method == "GET" and is_htmx:
        return html(views.links_section(origin, await links.all_links(db), every=True))
    if key == "/links" and method != "POST":
        rows = await rows_or_none(db, None)
        page = views.all_links(origin, rows, cookie)
        return html(page, 200 if rows is not None else 503, head=method == "HEAD")
    if key == "/links":
        if cross_site(request, origin):
            return plain("Cross-site request refused\n", 403)
        return await post_link(request, db, origin, cookie, is_htmx)
    if code:
        # Only a GET counts; HEAD looks the code up without changing it.
        url = await links.destination(db, code, count=method == "GET")
        if url is not None:
            return redirect(url, 302)
    return html(views.page(views.NOT_FOUND, cookie), 404, head=method == "HEAD")


class Default(WorkerEntrypoint):
    env: Env

    async def fetch(self, request: Request) -> Response:
        try:
            return await route(request, self.env.DB)
        except Exception:
            log_failure(f"{request.method.upper()} {urlsplit(request.url).path}")
            # A D1 error answers 503: the traceback goes to the log, never to the
            # visitor, and a failed count is never a 302.
            return plain("Tuck could not reach its database. Try again.\n", 503,
                         {"cache-control": "no-store"})

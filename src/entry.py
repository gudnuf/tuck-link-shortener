"""Fetch handler: explicit dispatch, HTTP only.

Wrangler serves /assets/* and /favicon.svg before this code runs. Known routes
match first, then a single-segment short code; anything else is a 404 with no
database query.
"""

from __future__ import annotations

import asyncio
import sys
import time
import traceback
from typing import Protocol
from urllib.parse import parse_qs, urlsplit

from workers import Response, WorkerEntrypoint

import links
import notes
import views
from links import CODE_RE, RESERVED, D1Database, LinkRow, Rejected
from markup import join

ALLOW = {"/": ("GET", "HEAD"), "/links": ("GET", "POST"),
         "/notes": ("GET", "HEAD", "POST"), "/notes/preview": ("POST",),
         "code": ("GET", "HEAD")}

# Counts change on every click, one URL answers htmx and plain browsers
# differently, and pages follow the theme cookie, so nothing may be reused.
NO_STORE = {"cache-control": "no-store", "vary": "HX-Request"}
RETARGET = {"hx-retarget": "#create-form", "hx-reswap": "outerHTML"}
NOTE_RETARGET = {"hx-retarget": "#note-form", "hx-reswap": "outerHTML"}
# Seconds from a POST's start to its 201. app.ts gives up after 10 s, and a
# create that looks failed gets resent, so the list read after the insert
# stops in time to send the saved row alone.
SAVE_BUDGET = 6.0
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


async def rows_or_none(db: D1Database, timeout: float | None = None
                       ) -> list[LinkRow] | None:
    """The list, or None when D1 fails or takes over `timeout` seconds: pages
    then show it as unavailable."""
    try:
        return await asyncio.wait_for(links.all_links(db), timeout)
    except Exception:
        log_failure("list read")
        return None


async def post_link(request: Request, db: D1Database, origin: str, cookie: str | None,
                    is_htmx: bool) -> Response:
    start = time.monotonic()
    fields = parse_qs(await request.text(), keep_blank_values=True)
    raw_url = fields.get("url", [""])[0]
    raw_alias = fields.get("alias", [""])[0]
    try:
        url = links.normalize_url(raw_url, own_origin=origin)
        link = await links.create(db, url, links.parse_alias(raw_alias))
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
        rows = await rows_or_none(db, SAVE_BUDGET - (time.monotonic() - start))
        fragment = views.created_fragment(origin, rows, link)
        return html(fragment, 201)

    form = views.form(origin, raw_url, raw_alias, refusal)
    if is_htmx:
        # The form failed, not the list: swap it in place, without a transition.
        # A failed save marks no field, so the live region says what happened.
        announce = views.announce(str(refusal)) if refusal.field is None else ""
        return html(join([form, announce]), refusal.status, RETARGET)
    # After a D1 failure the list is not read again.
    rows = None if refusal.status == 503 else await rows_or_none(db)
    return html(views.home(origin, rows, cookie, form_html=form), refusal.status)


async def post_note(request: Request, db: D1Database, origin: str, cookie: str | None,
                    is_htmx: bool) -> Response:
    text = await request.text()
    oversized = len(text) > notes.MAX_FORM
    fields = {} if oversized else parse_qs(text, keep_blank_values=True)
    raw_body = fields.get("body", [""])[0]
    raw_alias = fields.get("alias", [""])[0]
    try:
        if oversized:
            raise Rejected(notes.TOO_LONG, field="body")
        body = notes.parse_body(raw_body)
        notes.check_password(fields.get("password", [""])[0])
        alias = links.parse_alias(raw_alias)
        code = await notes.create(db, body, fields["password"][0], alias)
    except Rejected as error:
        refusal = error
    except Exception:
        log_failure("note save")
        refusal = Rejected(notes.SAVE_FAILED, 503, field=None)
    else:
        if not is_htmx:
            return redirect(f"/?created={code}", 303)
        saved = join([notes.created(origin, code), views.announce("Note saved")])
        return html(saved, 201)
    form = notes.form(origin, raw_body, raw_alias, refusal)
    if is_htmx:
        announce = views.announce(str(refusal)) if refusal.field is None else ""
        return html(join([form, announce]), refusal.status, NOTE_RETARGET)
    return html(notes.create_page(origin, cookie, form), refusal.status)


async def unlock_note(request: Request, db: D1Database, code: str, note: notes.NoteRow,
                      cookie: str | None) -> Response:
    # The password stays in this body: never in a URL, a redirect or the log.
    password = parse_qs(await request.text()).get("password", [""])[0]
    try:
        body = await notes.unlock(db, code, note, password)
    except notes.Locked as error:
        page = notes.unlock_page(code, cookie, error)
        return html(page, 429, {"retry-after": str(error.seconds)})
    except Rejected as error:
        return html(notes.unlock_page(code, cookie, error), error.status)
    return html(notes.note_page(body, cookie))


async def route(request: Request, db: D1Database) -> Response:
    method = request.method.upper()
    parts = urlsplit(request.url)
    origin = f"{parts.scheme}://{parts.netloc}"
    cookie = request.headers.get("cookie")
    is_htmx = request.headers.get("hx-request") == "true"
    code = code_from_path(parts.path)
    key = parts.path if parts.path in ALLOW else "code" if code else None

    # POST on a code is allowed only for a note; links keep their 405.
    note = await notes.lookup(db, code) if code and method == "POST" else None
    if key and method not in ALLOW[key] and note is None:
        return plain("Method not allowed\n", 405, {"allow": ", ".join(ALLOW[key])})
    if key and method == "POST" and cross_site(request, origin):
        return plain("Cross-site request refused\n", 403)
    if code and note is not None:
        return await unlock_note(request, db, code, note, cookie)
    if key == "/":
        created = parse_qs(parts.query).get("created", [None])[0]
        rows = await rows_or_none(db)
        page = views.home(origin, rows, cookie, created)
        return html(page, 200 if rows is not None else 503, head=method == "HEAD")
    if key == "/links" and method == "GET":
        if not is_htmx:
            return redirect("/", 303)
        return html(views.links_section(origin, await links.all_links(db)))
    if key == "/links":
        return await post_link(request, db, origin, cookie, is_htmx)
    if key == "/notes" and method != "POST":
        return html(notes.create_page(origin, cookie), head=method == "HEAD")
    if key == "/notes":
        return await post_note(request, db, origin, cookie, is_htmx)
    if key == "/notes/preview":
        text = await request.text()
        # An oversized form gets the size message without being parsed.
        too_big = len(text) > notes.MAX_FORM
        raw = None if too_big else parse_qs(text).get("body", [""])[0]
        fragment, status = notes.preview(raw)
        return html(fragment, status)
    if code:
        # Only a GET counts; HEAD looks the code up without changing it.
        url = await links.destination(db, code, count=method == "GET")
        if url is not None:
            return redirect(url, 302)
        # A note answers with its password form; nothing is counted.
        if await notes.lookup(db, code):
            return html(notes.unlock_page(code, cookie), head=method == "HEAD")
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

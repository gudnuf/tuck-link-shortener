"""Fetch handler: explicit dispatch, HTTP only.

Static files under /assets/ and /favicon.svg are served by Wrangler assets
before this code runs. Everything else is dispatched here: known routes
first, then a single-segment short code, otherwise 404 with no DB query.
"""

from __future__ import annotations

from typing import Any
from urllib.parse import parse_qs, urlsplit

from workers import Response, WorkerEntrypoint

import links
import views
from links import CODE_RE, RESERVED, Rejected

HTML = "text/html; charset=utf-8"

# Allowed methods per route; any other method gets 405 with this list.
ALLOW_HOME = ("GET", "HEAD")
ALLOW_LINKS = ("GET", "POST")
ALLOW_CODE = ("GET", "HEAD")

# The list changes on every click and the same URL answers htmx and browsers
# differently, so neither a cache nor bfcache may reuse a response.
FRESH = {"cache-control": "no-store", "vary": "HX-Request"}


def html(body: str, status: int = 200, headers: dict[str, str] | None = None,
         *, head: bool = False) -> Response:
    headers = {"content-type": HTML, **(headers or {})}
    return Response("" if head else body, status=status, headers=headers)


def redirect(url: str, status: int, extra: dict[str, str] | None = None) -> Response:
    headers = {"location": url, **(extra or {})}
    return Response("", status=status, headers=headers)


def not_allowed(allow: tuple[str, ...]) -> Response:
    return Response(
        "Method not allowed\n",
        status=405,
        headers={"content-type": "text/plain", "allow": ", ".join(allow)},
    )


def code_from_path(path: str) -> str | None:
    """Return the lowercased code for a single-segment path, else None."""
    segment = path[1:].lower().removesuffix("/")
    if CODE_RE.match(segment) and segment not in RESERVED:
        return segment
    return None


def cross_site(request: Any, origin: str) -> bool:
    sent = request.headers.get("origin")
    fetch_site = request.headers.get("sec-fetch-site")
    return (sent is not None and sent != origin) or fetch_site == "cross-site"


async def create(request: Any, db: Any, origin: str, is_htmx: bool) -> Response:
    form = parse_qs(await request.text(), keep_blank_values=True)
    raw_url = form.get("url", [""])[0]
    raw_alias = form.get("alias", [""])[0]
    try:
        url = links.normalize_url(raw_url, own_origin=origin)
        code = await links.create(db, url, links.parse_alias(raw_alias))
    except Rejected as error:
        form_html = views.form(origin, raw_url, raw_alias, error)
        if is_htmx:
            # The form, not #links, is what failed; swap it without a transition.
            return html(form_html, error.status,
                        {"hx-retarget": "#create-form", "hx-reswap": "outerHTML"})
        rows = await links.all_links(db)
        return html(views.home(origin, rows, form_html=form_html), error.status)
    if is_htmx:
        rows = await links.all_links(db)
        return html(views.created_fragment(origin, rows, code), 201, FRESH)
    return redirect(f"/?created={code}", 303)


class Default(WorkerEntrypoint):
    async def fetch(self, request: Any) -> Response:
        method = request.method.upper()
        parts = urlsplit(request.url)
        origin = f"{parts.scheme}://{parts.netloc}"
        path = parts.path
        db = self.env.DB
        is_htmx = request.headers.get("hx-request") == "true"

        if path == "/":
            if method not in ALLOW_HOME:
                return not_allowed(ALLOW_HOME)
            created = parse_qs(parts.query).get("created", [None])[0]
            rows = await links.all_links(db)
            return html(views.home(origin, rows, created), head=method == "HEAD")

        if path == "/links":
            if method not in ALLOW_LINKS:
                return not_allowed(ALLOW_LINKS)
            if method == "GET":
                if not is_htmx:
                    return redirect("/", 303, FRESH)
                return html(views.links_section(origin, await links.all_links(db)),
                            200, FRESH)
            if cross_site(request, origin):
                return Response("Cross-site request refused\n", status=403)
            return await create(request, db, origin, is_htmx)

        code = code_from_path(path)
        if code is not None:
            if method not in ALLOW_CODE:
                return not_allowed(ALLOW_CODE)
            # HEAD only looks; only a GET counts as a click.
            url = await links.destination(db, code, count=method == "GET")
            if url is not None:
                return redirect(url, 302, {"cache-control": "no-store"})

        return html(views.not_found(), 404, head=method == "HEAD")

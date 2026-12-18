"""Fetch handler: explicit dispatch, HTTP only.

Static files under /assets/ and /favicon.svg are served by Wrangler assets
before this code runs. Everything else is dispatched here: known routes
first, then a single-segment short code, otherwise 404 with no DB query.
"""

from __future__ import annotations

from urllib.parse import urlsplit

from workers import Response, WorkerEntrypoint

from links import CODE_RE, RESERVED

HTML = "text/html; charset=utf-8"
TEXT = "text/plain; charset=utf-8"

# Allowed methods per route; any other method gets 405 with this list.
ALLOW_HOME = ("GET", "HEAD")
ALLOW_LINKS = ("GET", "POST")
ALLOW_CODE = ("GET", "HEAD")

PAGE = """<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Tuck</title>
<link rel="stylesheet" href="/assets/tuck.css">
<script src="/assets/htmx.min.js" defer></script>
<script src="/assets/app.js" defer></script>
</head>
<body>
<main><h1>Tuck</h1></main>
</body>
</html>
"""


def text(body: str, status: int, headers: dict[str, str] | None = None) -> Response:
    headers = {"content-type": TEXT, **(headers or {})}
    return Response(body, status=status, headers=headers)


def not_allowed(allow: tuple[str, ...]) -> Response:
    return text("Method not allowed\n", 405, {"allow": ", ".join(allow)})


def code_from_path(path: str) -> str | None:
    """Return the lowercased code for a single-segment path, else None."""
    segment = path[1:].lower()
    if segment.endswith("/"):
        segment = segment[:-1]
    if CODE_RE.match(segment) and segment not in RESERVED:
        return segment
    return None


class Default(WorkerEntrypoint):
    async def fetch(self, request):
        method = request.method.upper()
        path = urlsplit(request.url).path

        if path == "/":
            if method not in ALLOW_HOME:
                return not_allowed(ALLOW_HOME)
            body = "" if method == "HEAD" else PAGE
            return Response(body, status=200, headers={"content-type": HTML})

        if path == "/links":
            if method not in ALLOW_LINKS:
                return not_allowed(ALLOW_LINKS)
            return text("Not implemented: /links\n", 501)

        code = code_from_path(path)
        if code is not None:
            if method not in ALLOW_CODE:
                return not_allowed(ALLOW_CODE)
            return text("Not implemented: redirect\n", 501)

        return text("Not found\n", 404)

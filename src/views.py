"""Pages and fragments. Every id, class and data- name is in contract.html.

Values go through `h`, so they are escaped. The stored destination is only
text or a `title`, never an href; only the ticket's Open icon links to the
short URL.
"""

from __future__ import annotations

import base64
import hashlib
import io
import re
from datetime import datetime

import segno

from links import LinkRow, Rejected, Ticket
from markup import Markup, h, join

# Without JS, Copy cannot copy. The CSP in entry.py allows this by hash.
NOSCRIPT = Markup(".copy{display:none}")
NOSCRIPT_HASH = "sha256-" + base64.b64encode(
    hashlib.sha256(NOSCRIPT.encode()).digest()
).decode()

PAGE = """<!doctype html>
<html lang="en"{theme}>
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="description" \
content="Tuck turns long URLs into short links and counts every click.">
<meta name="color-scheme" content="light dark">
<meta name="theme-color" content="#e7f0e3" media="(prefers-color-scheme: light)">
<meta name="theme-color" content="#131715" media="(prefers-color-scheme: dark)">
<meta name="apple-mobile-web-app-title" content="Tuck">
<title>Tuck</title>
<link rel="icon" href="/favicon.svg" type="image/svg+xml">
<link rel="apple-touch-icon" href="/apple-touch-icon.png">
<link rel="manifest" href="/manifest.webmanifest">
<link rel="stylesheet" href="/assets/tuck.css">
<script src="/assets/htmx.min.js" defer></script>
<script src="/assets/app.js" defer></script>
<noscript><style>{noscript}</style></noscript>
</head>
<body>
<header class="site-header">
<a class="brand" href="/">\
<svg class="mark" viewBox="0 0 64 64" aria-hidden="true" focusable="false">\
<use href="/favicon.svg#ink"></use>\
<g class="stem"><use href="/favicon.svg#stem"></use>\
<use class="corner" href="/favicon.svg#corner"></use></g></svg>\
<span class="brand-name">Tuck</span></a>
</header>
{main}<footer class="site-footer"><a class="source-link" \
href="https://github.com/gudnuf/tuck-link-shortener" aria-label="Source on GitHub" \
title="Source on GitHub">{github}</a>
<div class="site-tools">
<button class="button about-toggle" type="button" popovertarget="about">About</button>
<div id="about" class="about" popover>
<h2 class="about-title">About Tuck</h2>
<p>Tuck turns long URLs into short links and counts every click.</p>
<p>It was built for a fullstack interview challenge as a Python Cloudflare Worker \
with D1 and htmx, by a human directing a team of AI agents.</p>
<p>The <a href="https://github.com/gudnuf/tuck-link-shortener">source and AI notes</a> \
are on GitHub.</p>
<button class="button about-close" type="button" popovertarget="about" \
popovertargetaction="hide">Close</button>
</div>
<button id="theme-toggle" class="theme-toggle" type="button" hidden \
aria-pressed="{pressed}" aria-label="Dark theme"><svg class="theme-icon" \
aria-hidden="true" focusable="false" viewBox="0 0 24 24">\
<circle cx="12" cy="12" r="8"></circle><path d="M12 4a8 8 0 0 1 0 16z"></path>\
</svg></button>
</div>
</footer>
</body>
</html>
"""

# settle:0ms: htmx applies autofocus when a swap settles, 20 ms later by
# default, so keys typed after the response would land in the old focus.
# Each label wraps its field, so a click on the prefix focuses the alias.
FORM = """<form id="create-form" class="create" action="/links" method="post"
{state}hx-post="/links" hx-swap="outerHTML settle:0ms" hx-sync="this:drop">
<div class="composer">
<label class="field" for="url"><span class="field-label">Long URL</span>
<input id="url" name="url" type="text" inputmode="url" autocomplete="off"
autocapitalize="none" autocorrect="off" spellcheck="false"
placeholder="https://" value="{url}"{url_invalid}></label>
<label class="field" for="alias"><span class="field-label">Alias, optional</span>
<span class="field-prefix"><bdi>{host}/</bdi></span>\
<input id="alias" name="alias" type="text" inputmode="text" autocomplete="off"
autocapitalize="none" autocorrect="off" spellcheck="false"
placeholder="random" value="{alias}"{alias_invalid}></label>
</div>
<p id="form-error" class="form-error" data-network-error="Could not reach Tuck. \
Check your connection and try again.">{message}</p>
<button class="button button-primary" type="submit" \
data-pending-label="Shortening…"{submit_focus}>Shorten</button>
</form>
"""


def icon(box: int, path: str, width: float) -> Markup:
    return h(
        '<svg class="icon" aria-hidden="true" focusable="false" '
        'viewBox="0 0 {box} {box}"><path d="{path}" fill="none" '
        'stroke="currentColor" stroke-width="{width}" stroke-linecap="round" '
        'stroke-linejoin="round"/></svg>',
        box=box, path=path, width=width,
    )


ERROR_ICON = icon(16, "M8 1.5l7 13H1z M8 6v4 M8 11.5v1.5", 1.5)
COPY_ICON = icon(16, "M5.5 5.5h8v8h-8z M10.5 5.5v-3h-8v8h3", 1.5)
SHARE_ICON = icon(16, "M8 10V1.5 M5 4.5l3-3 3 3 M5 7.5H3.5v7h9v-7H11", 1.5)
CLICKS_ICON = icon(16, "M3 2.5l3.6 10 1.7-4.2 4.2-1.7z M9 9l4 4", 1.5)
REFRESH_ICON = icon(24, "M21 4v6h-6 M19.4 15a8 8 0 1 1-1.74-8.66L21 10", 2)
CHEVRON_ICON = icon(16, "M6 3.5l4.5 4.5L6 12.5", 1.5)
BACK_ICON = icon(16, "M10 3.5L5.5 8l4.5 4.5", 1.5)
MORE_ICON = icon(16, "M3.5 6l4.5 4.5L12.5 6", 1.5)
OPEN_ICON = icon(16, "M5 11l6-6 M6 5h5v5", 1.5)
SAVE_ICON = icon(16, "M8 2v8 M4.5 6.5L8 10l3.5-3.5 M2.5 13.5h11", 1.5)
IMAGE_ICON = icon(16, "M2.5 3.5h11v9h-11z M2.5 10.5l3.5-3.5 3 3 2-2 2.5 2.5", 1.5)
PRINT_ICON = icon(16, "M4.5 6V2.5h7V6 M4.5 11.5h-2V6h11v5.5h-2 M4.5 9.5h7v4h-7z", 1.5)
# The GitHub mark (Octicons mark-github), filled rather than stroked.
GITHUB_MARK = h(
    '<svg class="github-mark" aria-hidden="true" focusable="false" viewBox="0 0 16 16">'
    '<path fill="currentColor" d="{d}"/></svg>',
    d=(
        "M8 0c4.42 0 8 3.58 8 8a8.01 8.01 0 0 1-5.45 "
        "7.59c-.4.08-.55-.17-.55-.38 0-.27.01-1.13.01-2.2 "
        "0-.75-.25-1.23-.54-1.48 1.78-.2 3.65-.88 3.65-3.95 "
        "0-.88-.31-1.59-.82-2.15.08-.2.36-1.02-.08-2.12 0 "
        "0-.67-.22-2.2.82-.64-.18-1.32-.27-2-.27-.68 0-1.36.09-2 "
        ".27-1.53-1.03-2.2-.82-2.2-.82-.44 1.1-.16 1.92-.08 2.12-.51.56-.82 "
        "1.28-.82 2.15 0 3.06 1.86 3.75 3.64 3.95-.23.2-.44.55-.51 "
        "1.07-.46.21-1.61.55-2.33-.66-.15-.24-.6-.83-1.23-.82-.67.01-.27.38"
        ".01.53.34.19.73.9.82 "
        "1.13.16.45.68 1.31 2.69.94 0 .67.01 1.3.01 1.49 0 .21-.15.45-.55.38A8 "
        "8 0 0 1 0 8c0-4.42 3.58-8 8-8Z"
    ),
)

# tuck.css lays the table out as blocks and grids, which drops table semantics
# in some browsers (Safari), so every element states its role.
ROW = """<tr id="link-{id}" class="link" role="row"{long}>
<td class="link-short" role="cell">{link}</td>
<td class="link-dest" role="cell"><span class="link-url" title="{url}">{url}</span></td>
<td class="link-count" role="cell" title="Clicks">{clicks}\
<span class="visually-hidden">Clicks </span><span data-count>{count}</span></td>
<td class="link-actions" role="cell"><span class="chevron">{chevron}</span>{copy}</td>
</tr>
"""
# The row's link opens its ticket; tuck.css stretches it over the row. The
# scheme stays in the text for a manual copy but is not shown; the bdi keeps
# the rest left to right when tuck.css cuts a long host from its start.
SHORT_TEXT = """<code data-short-url><span class="short-scheme">{scheme}://</span>\
<bdi>{rest}</bdi></code>"""
SHORT = """<a class="short" href="/links/{code}" \
aria-label="Details for {short}">{text}</a>"""
COPY = """<button class="button copy" type="button" data-copy="{short}" \
aria-label="Copy {short}" title="Copy">{icon}</button>"""

TABLE = """<table class="links-table" role="table">
<thead role="rowgroup">
<tr role="row">
<th scope="col" role="columnheader">Short link</th>
<th scope="col" role="columnheader">Destination</th>
<th scope="col" role="columnheader" class="col-count">Clicks</th>
<th scope="col" role="columnheader"><span class="visually-hidden">Actions</span></th>
</tr>
</thead>
<tbody role="rowgroup">
{rows}</tbody>
</table>
"""

# Without JS the Refresh link reloads its page; app.ts updates in place
# instead, from that page's own list. The home page lists the newest five and
# links to the page of every link.
LINKS_HEAD = """<div class="links-head">
{title}{all}<a id="refresh" class="button" href="{page}" aria-label="Refresh" \
title="Refresh">{icon}</a>
</div>
"""
RECENT_TITLE = Markup('<h2 id="links-title" class="links-title">Recent links</h2>\n')
EVERY_TITLE = Markup('<h1 id="links-title" class="links-title">All links</h1>\n')
ALL_LINKS = h('<a class="button all-links" href="/links">All links{icon}</a>\n',
              icon=CHEVRON_ICON)

UNAVAILABLE = Markup("""<div class="unavailable">
<p>The full list could not load. Refresh to try again.</p>
</div>
""")

EMPTY = Markup(
    '<p class="empty">No links yet. The first one you shorten lands here with '
    "its click count.</p>\n"
)

NOT_FOUND = Markup("""<main class="not-found" data-state="404">
<h1 class="not-found-title">Nothing is tucked here</h1>
<p class="not-found-text">This short link does not exist. \
Check the address, or make a new one.</p>
<a class="button button-primary home-link" href="/">Make a short link</a>
</main>
""")

# The ticket of one link. The destination is text, never an href; Open is the
# only link to the short URL, so opening it counts a click. Share, the code
# and its save menu need JS: tuck.css shows each only under a flag that
# app.ts sets.
TICKET = """<main class="ticket">
<div class="ticket-nav">
<a id="back" class="button" href="/">{back}Links</a>
</div>
<div class="ticket-card">
<div class="ticket-main">
<div class="ticket-head">
<h1 class="ticket-title" tabindex="-1"{created}>{text}</h1>
<a class="button ticket-open" href="{short}" target="_blank" rel="noopener noreferrer" \
aria-label="Open {short} in a new tab" title="Open {short} in a new tab">{open}</a>
</div>
<dl class="ticket-facts">
<div class="ticket-dest"><dt>Goes to</dt><dd>{url}</dd></div>
<div><dt>Code</dt><dd>{code}</dd></div>
<div><dt>Created</dt><dd><time datetime="{iso}">{when}</time></dd></div>
<div><dt>Clicks</dt><dd data-count>{clicks}</dd></div>
</dl>
<div class="ticket-actions">
<button class="button button-primary copy" type="button" data-copy="{short}">\
{copy}Copy link</button>
<button class="button share" type="button" data-share="{short}">{share}\
<span class="share-label">Share</span></button>
</div>
</div>
<div class="ticket-qr">
<a class="qr-link" href="/links/{code}/qr.svg" \
aria-label="Show the QR code for {short} full size">\
<img id="qr-code" class="qr-code" src="/links/{code}/qr.svg" \
alt="QR code for {short}"></a>
<div class="save">
<a id="save-image" class="button" href="/links/{code}/qr.png" \
download="tuck-{code}.png">{save}Save image</a>
<button class="button save-more" type="button" popovertarget="save-menu" \
aria-label="Copy image or print" title="Copy image or print">{more}</button>
<div id="save-menu" class="save-menu" popover>
<button id="copy-image" class="button" type="button">{image}Copy image</button>
<button id="print" class="button" type="button">{print}Print</button>
</div>
</div>
</div>
</div>
</main>
<dialog id="qr-dialog" class="qr-dialog" aria-label="QR code for {short}">
<img class="qr-large" src="/links/{code}/qr.svg" alt="QR code for {short}">
<p class="qr-caption">{caption}</p>
<form method="dialog"><button class="button qr-close">Close</button></form>
</dialog>
<div id="announce" class="visually-hidden" role="status" aria-live="polite"></div>
"""
# After a create, the heading takes focus and reads the badge with the link.
CREATED = (Markup(" autofocus"), Markup('<span class="badge">Created</span> '))

# autofocus moves focus to the field at fault, which reads out its description.
INVALID = Markup(' aria-invalid="true" aria-describedby="form-error" autofocus')
SUBMIT_FOCUS = Markup(' aria-describedby="form-error" autofocus')


def page(main: Markup, cookie: str | None) -> Markup:
    # Only the two allowlisted values reach the markup, never the raw cookie.
    found = re.search(r"(?:^|;)\s*theme=(light|dark)\s*(?:;|$)", cookie or "")
    theme = Markup(f' class="theme-{found[1]}"' if found else "")
    pressed = "true" if found and found[1] == "dark" else "false"
    return h(PAGE, theme=theme, pressed=pressed, main=main, noscript=NOSCRIPT,
             github=GITHUB_MARK)


def form(origin: str, url: str = "", alias: str = "",
         error: Rejected | None = None) -> Markup:
    field = error.field if error else None
    return h(
        FORM,
        state=Markup('data-state="error" ' if error else ""),
        url=url,
        url_invalid=INVALID if field == "url" else "",
        # A failed save blames no field: Shorten takes focus and reads the error.
        submit_focus=SUBMIT_FOCUS if error and field is None else "",
        host=origin.partition("://")[2],
        alias=alias,
        alias_invalid=INVALID if field == "alias" else "",
        message=join([ERROR_ICON, str(error)]) if error else "",
    )


def short_text(short: str, *, wrap: bool = False) -> Markup:
    scheme, _, rest = short.partition("://")
    if wrap:
        # A line may break after the host's slash, so the code stays whole.
        host, _, code = rest.partition("/")
        rest = h("{host}/<wbr>{code}", host=host, code=code)
    return h(SHORT_TEXT, scheme=scheme, rest=rest)


def row(origin: str, link: LinkRow) -> Markup:
    short = f"{origin}/{link['code']}"
    return h(ROW, id=int(link["id"]),
             link=h(SHORT, code=link["code"], short=short, text=short_text(short)),
             copy=h(COPY, short=short, icon=COPY_ICON),
             chevron=CHEVRON_ICON, clicks=CLICKS_ICON,
             # Past this length a phone row has no room for the count beside it.
             long=Markup(" data-long-code" if len(link["code"]) > 28 else ""),
             url=link["url"], count=int(link["clicks"]))


def links_section(origin: str, links: list[LinkRow], *,
                  unavailable: bool = False, every: bool = False) -> Markup:
    """The home page's recent links, or with `every` the page of all links."""
    state = "unavailable" if unavailable else "list" if links else "empty"
    head = h(LINKS_HEAD, title=EVERY_TITLE if every else RECENT_TITLE,
             all="" if every else ALL_LINKS, page="/links" if every else "/",
             icon=REFRESH_ICON)
    return h(
        '<section id="links" class="links" data-state="{state}" '
        'aria-labelledby="links-title">\n'
        '{head}{body}</section>\n',
        head=head,
        state=state,
        body=UNAVAILABLE if unavailable else h(
            TABLE, rows=join(row(origin, link) for link in links)) if links else EMPTY,
    )


def home(origin: str, links: list[LinkRow] | None, cookie: str | None,
         form_html: Markup | None = None) -> Markup:
    # None means the list could not be read: the page still has #links, shown
    # as unavailable.
    main = h(
        '<main class="workspace">\n<h1 class="lede">Tuck a long link into a short '
        'one.</h1>\n{form}{links}</main>\n<div id="announce" '
        'class="visually-hidden" role="status" aria-live="polite"></div>\n',
        form=form_html or form(origin),
        links=links_section(origin, links or [], unavailable=links is None),
    )
    return page(main, cookie)


def all_links(origin: str, links: list[LinkRow] | None, cookie: str | None) -> Markup:
    main = h('<main class="workspace">\n{links}</main>\n<div id="announce" '
             'class="visually-hidden" role="status" aria-live="polite"></div>\n',
             links=links_section(origin, links or [], unavailable=links is None,
                                 every=True))
    return page(main, cookie)


def ticket(origin: str, link: Ticket, cookie: str | None, created: bool) -> Markup:
    short = f"{origin}/{link['code']}"
    # D1 stores UTC as 2026-12-19T10:42:13.000Z; app.ts shows it in local time.
    at = datetime.fromisoformat(link["created_at"])
    when = f"{at.day} {at:%b %Y, %H:%M} UTC"
    focus, badge = CREATED if created else ("", "")
    text = short_text(short, wrap=True)
    return page(h(
        TICKET, created=focus, text=join([badge, text]), short=short,
        url=link["url"], code=link["code"], iso=link["created_at"], when=when,
        clicks=int(link["clicks"]), back=BACK_ICON, open=OPEN_ICON,
        caption=text,
        copy=COPY_ICON, share=SHARE_ICON, save=SAVE_ICON, more=MORE_ICON,
        image=IMAGE_ICON, print=PRINT_ICON,
    ), cookie)


def qr_code(short: str, kind: str) -> str | bytes:
    """The QR code for a short URL as an SVG or a PNG.

    Black on white with segno's 4-module quiet zone in both themes: phone
    cameras read an inverted or borderless code poorly. The SVG has a viewBox
    and no size, so an <img> scales it; the PNG is 16 px a module for print.
    """
    out = io.BytesIO()
    code = segno.make(short, error="m", micro=False)
    if kind == "svg":
        code.save(out, kind="svg", dark="#000", light="#fff", xmldecl=False,
                  svgclass=None, lineclass=None, omitsize=True)
        return out.getvalue().decode()
    code.save(out, kind="png", dark="#000", light="#fff", scale=16)
    return out.getvalue()


def announce(text: str) -> Markup:
    # innerHTML keeps the existing live region, so it speaks once.
    return h('<div id="announce" hx-swap-oob="innerHTML">{text}</div>\n', text=text)

"""Pages and fragments. Every id, class and data- name is in contract.html.

Values go through `h`, so they are escaped. The stored destination is only
text or a `title`; the short URL itself is the link that opens it.
"""

from __future__ import annotations

import base64
import hashlib
import re

from links import CODE_RE, RESERVED, LinkRow, Rejected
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
<meta name="theme-color" content="#111528" media="(prefers-color-scheme: dark)">
<title>Tuck</title>
<link rel="icon" href="/favicon.svg" type="image/svg+xml">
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
</header>
{main}<footer class="site-footer"><a class="source-link" \
href="https://github.com/gudnuf/tuck-link-shortener">Source on GitHub</a></footer>
</body>
</html>
"""

# settle:0ms: htmx applies autofocus when a swap settles, 20 ms later by
# default, so keys typed after the response would land in the old focus.
FORM = """<form id="create-form" class="create" action="/links" method="post"
{state}{oob}hx-post="/links" hx-target="#links"
hx-swap="outerHTML transition:true settle:0ms" hx-sync="this:drop">
<div class="composer">
<div class="field">
<label class="field-label" for="url">Long URL</label>
<input id="url" name="url" type="text" inputmode="url" autocomplete="off"
autocapitalize="none" autocorrect="off" spellcheck="false"
placeholder="https://" value="{url}"{url_invalid}>
</div>
<button class="button button-primary" type="submit" \
data-pending-label="Shortening…"{submit_focus}>Shorten</button>
</div>
<label class="preview" for="alias">
<span class="preview-label">Your link</span>
<span class="preview-url">
<span class="field-prefix"><bdi>{host}/</bdi></span>
<span class="visually-hidden">custom alias (optional, empty for a random code)</span>
<span class="slug">
<input id="alias" name="alias" type="text" inputmode="text" autocomplete="off"
autocapitalize="none" autocorrect="off" spellcheck="false"
placeholder="random" value="{alias}"{alias_state}>
{pencil}
</span>
</span>
</label>
<p id="form-error" class="form-error" data-network-error="Could not reach Tuck. \
Check your connection and try again.">{message}</p>
<p id="alias-hint" class="field-hint">Leave empty for a random code, or type \
3 to 32 letters, digits or hyphens. Saved in lowercase.</p>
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
PENCIL_ICON = icon(16, "M10.5 2.5l3 3L6 13l-3.5.5L3 10z M9 4l3 3", 1.5)
COPY_ICON = icon(16, "M5.5 5.5h8v8h-8z M10.5 5.5v-3h-8v8h3", 1.5)
SHARE_ICON = icon(16, "M8 10V1.5 M5 4.5l3-3 3 3 M5 7.5H3.5v7h9v-7H11", 1.5)
QR_ICON = icon(16, "M2.5 2.5h4v4h-4z M9.5 2.5h4v4h-4z M2.5 9.5h4v4h-4z "
               "M9.5 9.5v4 M13.5 9.5v4 M11.5 11.5v.01", 1.5)
CLICKS_ICON = icon(16, "M3 2.5l3.6 10 1.7-4.2 4.2-1.7z M9 9l4 4", 1.5)
REFRESH_ICON = icon(24, "M21 4v6h-6 M19.4 15a8 8 0 1 1-1.74-8.66L21 10", 2)

# tuck.css lays the table out as blocks and grids, which drops table semantics
# in some browsers (Safari), so every element states its role.
ROW = """<tr id="link-{id}" class="link" role="row"{state}{long} \
style="view-transition-name: link-{id}">
<td class="link-short" role="cell">{link}{badge}</td>
<td class="link-dest" role="cell"><span class="link-url" title="{url}">{url}</span></td>
<td class="link-count" role="cell" title="Clicks">{clicks}\
<span class="visually-hidden">Clicks </span><span data-count>{count}</span></td>
<td class="link-actions" role="cell">{copy}
{more}</td>
</tr>
"""
# The short URL is the link that opens it, so opening counts a click. The
# stored destination is only ever text. The scheme stays in the text for a
# manual copy but is not shown; the bdi keeps the rest left to right when
# tuck.css cuts a long host from its start.
SHORT = """<a class="short" href="{short}" target="_blank" rel="noopener noreferrer" \
aria-label="{short} (opens in a new tab)"{focus}>\
<code data-short-url><span class="short-scheme">{scheme}://</span>\
<bdi>{rest}</bdi></code></a>"""
COPY = """<button class="button copy" type="button" data-copy="{short}" \
aria-label="Copy {short}" title="Copy"{focus}>{icon}</button>"""
# Both need JS: tuck.css shows each only under a flag that app.ts sets.
MORE = """<button class="button share" type="button" data-share="{short}" \
aria-label="Share {short}" title="Share">{share}</button>
<button class="button qr-open" type="button" data-qr="{short}" \
aria-label="QR code for {short}" title="QR code">{qr}</button>"""
# app.ts draws the code and opens this as a modal; the form closes it.
QR_DIALOG = Markup("""<dialog id="qr" class="qr" aria-labelledby="qr-title" \
closedby="any">
<h2 id="qr-title" class="qr-title">QR code</h2>
<svg id="qr-code" class="qr-code" role="img"></svg>
<code id="qr-url" class="qr-url"></code>
<form method="dialog"><button class="button">Close</button></form>
</dialog>
""")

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

# Without JS the Refresh link reloads the page; app.ts updates in place instead.
LINKS_HEAD = h(
    '<div class="links-head">\n'
    '<h2 id="links-title" class="links-title">Links</h2>\n'
    '<a id="refresh" class="button" href="/" aria-label="Refresh" '
    'title="Refresh">{icon}</a>\n</div>\n',
    icon=REFRESH_ICON,
)

UNAVAILABLE = """<div class="unavailable">
<p>The full list could not load. Refresh to try again.</p>
{saved}</div>
"""
# The no-JS hand-off when the list cannot be read. ?created= is only a query
# parameter, so it claims no save; it is shown only as a well-formed code,
# escaped, so a crafted link can show nothing else.
SAVED = """<p>Tuck could not confirm this link was saved. Open it to check: \
{link}
{copy}</p>
"""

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

# autofocus moves focus to the field at fault, which reads out its description.
INVALID = Markup(' aria-invalid="true" aria-describedby="form-error" autofocus')
JUST_CREATED = (
    Markup(' data-state="just-created"'),
    Markup(' <span class="badge">Just created</span>'),
)
HINTED = Markup(' aria-describedby="alias-hint"')
AUTOFOCUS = Markup(" autofocus")
SUBMIT_FOCUS = Markup(' aria-describedby="form-error" autofocus')


def page(main: Markup, cookie: str | None) -> Markup:
    # Only the two allowlisted values reach the markup, never the raw cookie.
    found = re.search(r"(?:^|;)\s*theme=(light|dark)\s*(?:;|$)", cookie or "")
    theme = Markup(f' class="theme-{found[1]}"' if found else "")
    pressed = "true" if found and found[1] == "dark" else "false"
    return h(PAGE, theme=theme, pressed=pressed, main=main, noscript=NOSCRIPT)


def form(origin: str, url: str = "", alias: str = "",
         error: Rejected | None = None, *, oob: bool = False) -> Markup:
    field = error.field if error else None
    return h(
        FORM,
        state=Markup('data-state="error" ' if error else ""),
        oob=Markup('hx-swap-oob="true" ' if oob else ""),
        url=url,
        url_invalid=INVALID if field == "url" else "",
        # A failed save blames no field: Shorten takes focus and reads the error.
        submit_focus=SUBMIT_FOCUS if error and field is None else "",
        # The label wraps the prefix, so a click on it focuses the input.
        host=origin.partition("://")[2],
        alias=alias,
        alias_state=INVALID if field == "alias" else HINTED,
        pencil=PENCIL_ICON,
        message=join([ERROR_ICON, str(error)]) if error else "",
    )


def controls(short: str, focus: str) -> dict[str, Markup]:
    scheme, _, rest = short.partition("://")
    return {
        "link": h(SHORT, short=short, scheme=scheme, rest=rest,
                  focus=AUTOFOCUS if focus == "link" else ""),
        "copy": h(COPY, short=short, icon=COPY_ICON,
                  focus=AUTOFOCUS if focus == "copy" else ""),
    }


def row(origin: str, link: LinkRow, created: str | None, focus: str) -> Markup:
    is_new = link["code"] == created
    state, badge = JUST_CREATED if is_new else ("", "")
    short = f"{origin}/{link['code']}"
    return h(ROW, id=int(link["id"]), state=state, badge=badge,
             **controls(short, focus if is_new else ""),
             more=h(MORE, short=short, share=SHARE_ICON, qr=QR_ICON),
             clicks=CLICKS_ICON,
             # Past this length a phone row has no room for the count beside it.
             long=Markup(" data-long-code" if len(link["code"]) > 28 else ""),
             url=link["url"], count=int(link["clicks"]))


def links_section(origin: str, links: list[LinkRow], created: str | None = None,
                  *, unavailable: bool = False, focus: str = "link") -> Markup:
    # One autofocus per page: htmx focuses Copy after the swap; a full page
    # (the no-JS hand-off, where Copy is hidden) focuses the short link.
    rows = join(row(origin, link, created, focus) for link in links)
    state = "unavailable" if unavailable else "list" if links else "empty"
    saved = not links and created and CODE_RE.match(created) and created not in RESERVED
    link = h(SAVED, **controls(f"{origin}/{created}", "link")) if saved else ""
    note = h(UNAVAILABLE, saved=link)
    return h(
        '<section id="links" class="links" data-state="{state}" '
        'aria-labelledby="links-title">\n'
        '{head}{note}{body}</section>\n',
        head=LINKS_HEAD,
        state=state,
        note=note if unavailable else "",
        body=h(TABLE, rows=rows) if links else "" if unavailable else EMPTY,
    )


def home(origin: str, links: list[LinkRow] | None, cookie: str | None,
         created: str | None = None, form_html: Markup | None = None) -> Markup:
    # None means the list could not be read: the page still has #links, which
    # the form targets, in its unavailable state.
    main = h(
        '<main class="workspace">\n<h1 class="lede">Tuck a long link into a short '
        'one.</h1>\n{form}{links}</main>\n<div id="announce" '
        'class="visually-hidden" role="status" aria-live="polite"></div>\n{qr}',
        qr=QR_DIALOG,
        form=form_html or form(origin),
        links=links_section(origin, links or [], created, unavailable=links is None),
    )
    return page(main, cookie)


def created_fragment(origin: str, links: list[LinkRow] | None,
                     link: LinkRow) -> Markup:
    # htmx swaps the list; the fresh form and the announcement ride along out of
    # band.
    # The link is saved even when the list read after it failed (None), so the
    # new row is shown on its own and the list says it is unavailable.
    return join([
        links_section(origin, links or [link], link["code"],
                      unavailable=links is None, focus="copy"),
        form(origin, oob=True),
        announce("Short link created"),
    ])


def announce(text: str) -> Markup:
    # innerHTML keeps the existing live region, so it speaks once.
    return h('<div id="announce" hx-swap-oob="innerHTML">{text}</div>\n', text=text)

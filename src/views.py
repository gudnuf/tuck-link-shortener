"""Pages and fragments. Every id, class and data- name is in contract.html.

Values go through `h`, so they are escaped. The stored destination is only
text or a `title`; the Open control links to the short URL instead.
"""

from __future__ import annotations

import base64
import hashlib
import re

from links import CODE_RE, RESERVED, LinkRow, Rejected
from markup import Markup, h, join

# Without JS, Copy cannot copy. The CSP below allows this by hash.
NOSCRIPT = Markup(".copy{display:none}")
NOSCRIPT_HASH = "sha256-" + base64.b64encode(
    hashlib.sha256(NOSCRIPT.encode()).digest()
).decode()
# Headers for every page rendered here, checkout's included; they live beside
# the markup they describe. Scripts come only from Tuck. The one inline <style>
# (hiding Copy without JS) is allowed by its hash. Style attributes carry only
# per-row view-transition-name values, and the one data: image is the mark's
# CSS mask. no-referrer makes Chromium send `Origin: null` on the no-JS form
# POST, which cross_site() refuses (variants.spec.ts fails with it).
SECURITY = {
    "x-content-type-options": "nosniff",
    "referrer-policy": "strict-origin-when-cross-origin",
    "content-security-policy": "default-src 'self'; img-src 'self' data:; "
    f"style-src 'self' '{NOSCRIPT_HASH}'; style-src-attr 'unsafe-inline'; "
    "frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
}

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
<a class="brand" href="/"><svg class="mark" aria-hidden="true" focusable="false">\
<use href="/assets/mark.svg#mark"></use></svg><span class="brand-name">Tuck</span></a>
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

FORM = """<form id="create-form" class="create" action="/links" method="post"
{state}{oob}hx-post="/links" hx-target="#links" hx-swap="outerHTML transition:true"
hx-sync="this:drop">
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
<p id="form-error" class="form-error" data-network-error="Could not reach Tuck. \
Check your connection and try again.">{message}</p>
<details class="alias"{open}>
<summary class="alias-toggle">Custom alias (optional)</summary>
<label class="composer alias-field" for="alias">
<span class="visually-hidden">Custom alias (optional)</span>
<span class="field-prefix">{host}/</span>
<input id="alias" name="alias" type="text" inputmode="text" autocomplete="off"
autocapitalize="none" autocorrect="off" spellcheck="false"
value="{alias}"{alias_invalid}>
</label>
{price}<p class="field-hint">3–32 letters, digits or hyphens; starts and ends with \
a letter or digit. Saved in lowercase.</p>
</details>
</form>
"""

ERROR_ICON = Markup(
    '<svg class="icon" aria-hidden="true" focusable="false" viewBox="0 0 16 16">'
    '<path d="M8 1.5l7 13H1z M8 6v4 M8 11.5v1.5" fill="none" '
    'stroke="currentColor" stroke-width="1.5"/></svg>'
)

# tuck.css lays the table out as blocks and grids, which drops table semantics
# in some browsers (Safari), so every element states its role.
ROW = """<tr id="link-{id}" class="link" role="row"{state} \
style="view-transition-name: link-{id}">
<td class="link-short" role="cell"><code data-short-url>{short}</code>{badge}</td>
<td class="link-dest" role="cell"><span class="link-url" title="{url}">{url}</span></td>
<td class="link-count" role="cell"><span data-count>{count}</span></td>
<td class="link-actions" role="cell">
<button class="button copy" type="button" data-copy="{short}" \
aria-label="Copy {short}"{copy_focus}>Copy</button>
<a class="button open" href="{short}" target="_blank" rel="noopener" \
aria-label="Open {short}"{open_focus}>Open</a>
</td>
</tr>
"""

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
LINKS_HEAD = Markup(
    '<div class="links-head">\n'
    '<h2 id="links-title" class="links-title">Links</h2>\n'
    '<a id="refresh" class="button" href="/">Refresh</a>\n</div>\n'
)

UNAVAILABLE = """<div class="unavailable">
<p>The full list could not load. Refresh to try again.</p>
{saved}</div>
"""
# The no-JS hand-off when the list cannot be read. ?created= is only a query
# parameter, so it claims no save; it is shown only as a well-formed code,
# escaped, so a crafted link can show nothing else.
SAVED = """<p>Tuck could not confirm this link was saved. Open it to check: \
<code data-short-url>{short}</code>
<button class="button copy" type="button" data-copy="{short}" \
aria-label="Copy {short}">Copy</button>
<a class="button open" href="{short}" target="_blank" rel="noopener" \
aria-label="Open {short}" autofocus>Open</a></p>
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

# Paid mode only (PLAN.md §9): said before the submit that leads to checkout.
PRICE = """<p class="field-hint">A custom alias costs {price} sat, paid with a Cashu \
token on the next page. Random links stay free.</p>
"""

# autofocus moves focus to the field at fault, which reads out its description.
INVALID = Markup(' aria-invalid="true" aria-describedby="form-error" autofocus')
JUST_CREATED = (
    Markup(' data-state="just-created"'),
    Markup(' <span class="badge">Just created</span>'),
)
AUTOFOCUS = Markup(" autofocus")
SUBMIT_FOCUS = Markup(' aria-describedby="form-error" autofocus')


def page(main: Markup, cookie: str | None) -> Markup:
    # Only the two allowlisted values reach the markup, never the raw cookie.
    found = re.search(r"(?:^|;)\s*theme=(light|dark)\s*(?:;|$)", cookie or "")
    theme = Markup(f' class="theme-{found[1]}"' if found else "")
    pressed = "true" if found and found[1] == "dark" else "false"
    return h(PAGE, theme=theme, pressed=pressed, main=main, noscript=NOSCRIPT)


def form(origin: str, url: str = "", alias: str = "", error: Rejected | None = None,
         *, oob: bool = False, price: int | None = None) -> Markup:
    field = error.field if error else None
    return h(
        FORM,
        state=Markup('data-state="error" ' if error else ""),
        oob=Markup('hx-swap-oob="true" ' if oob else ""),
        url=url,
        url_invalid=INVALID if field == "url" else "",
        # A failed save blames no field: Shorten takes focus and reads the error.
        submit_focus=SUBMIT_FOCUS if error and field is None else "",
        # A preserved alias stays visible instead of folded away.
        open=Markup(" open" if field == "alias" or alias else ""),
        # The prefix sits in the alias label, so a click on it focuses the input.
        host=origin.partition("://")[2],
        alias=alias,
        alias_invalid=INVALID if field == "alias" else "",
        price=h(PRICE, price=price) if price else "",
        message=join([ERROR_ICON, str(error)]) if error else "",
    )


def row(origin: str, link: LinkRow, created: str | None, focus: str) -> Markup:
    is_new = link["code"] == created
    state, badge = JUST_CREATED if is_new else ("", "")
    short = f"{origin}/{link['code']}"
    return h(ROW, id=int(link["id"]), state=state, short=short, badge=badge,
             copy_focus=AUTOFOCUS if is_new and focus == "copy" else "",
             open_focus=AUTOFOCUS if is_new and focus == "open" else "",
             url=link["url"], count=int(link["clicks"]))


def links_section(origin: str, links: list[LinkRow], created: str | None = None,
                  *, unavailable: bool = False, focus: str = "open") -> Markup:
    # One autofocus per page: htmx focuses Copy after the swap; a full page
    # (the no-JS hand-off, where Copy is hidden) focuses Open.
    rows = join(row(origin, link, created, focus) for link in links)
    state = "unavailable" if unavailable else "list" if links else "empty"
    saved = not links and created and CODE_RE.match(created) and created not in RESERVED
    note = h(UNAVAILABLE, saved=h(SAVED, short=f"{origin}/{created}") if saved else "")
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
         created: str | None = None, form_html: Markup | None = None,
         price: int | None = None) -> Markup:
    # None means the list could not be read: the page still has #links, which
    # the form targets, in its unavailable state.
    main = h(
        '<main class="workspace">\n<h1 class="lede">Tuck a long link into a short '
        'one.</h1>\n{form}{links}</main>\n<div id="announce" '
        'class="visually-hidden" role="status" aria-live="polite"></div>\n',
        form=form_html or form(origin, price=price),
        links=links_section(origin, links or [], created, unavailable=links is None),
    )
    return page(main, cookie)


def created_fragment(origin: str, links: list[LinkRow] | None,
                     link: LinkRow, price: int | None = None) -> Markup:
    # htmx swaps the list; the fresh form and the announcement ride along out of
    # band.
    # The link is saved even when the list read after it failed (None), so the
    # new row is shown on its own and the list says it is unavailable.
    return join([
        links_section(origin, links or [link], link["code"],
                      unavailable=links is None, focus="copy"),
        form(origin, oob=True, price=price),
        announce("Short link created"),
    ])


def announce(text: str) -> Markup:
    # innerHTML keeps the existing live region, so it speaks once.
    return h('<div id="announce" hx-swap-oob="innerHTML">{text}</div>\n', text=text)

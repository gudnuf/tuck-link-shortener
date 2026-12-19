"""Password-protected markdown notes (docs/notes/PLAN.md): rules, storage, hashing,
rendering.

The pages live here until the UI step moves them into views.py.
"""

from __future__ import annotations

import hmac
import re
import secrets
from typing import TypedDict, cast

from js import Object, Uint8Array, crypto
from markdown_it import MarkdownIt
from pyodide.ffi import to_js

import views
from links import D1Database, Rejected, insert_coded
from markup import Markup, h, join

MAX_BODY = 20_000
# A character is at most 4 UTF-8 bytes, so 12 characters once percent-encoded;
# a bigger form is refused before parse_qs spends CPU on it.
MAX_FORM = 12 * MAX_BODY + 4096
MIN_PASSWORD = 8
ITERATIONS = 100_000
MAX_TRIES = 5
LOCK_SECONDS = 60

TOO_LONG = f"Keep the note to {MAX_BODY:,} characters or fewer."
SAVE_FAILED = "Something went wrong saving your note. Try again."


class NoteRow(TypedDict):
    """A note as LOOKUP selects it; `wait` is seconds left in a lockout."""

    salt: str
    hash: str
    iterations: int
    wait: int


class Locked(Rejected):
    def __init__(self, seconds: int):
        unit = "second" if seconds == 1 else "seconds"
        super().__init__(f"Too many wrong passwords. Try again in {seconds} {unit}.",
                         429, field="password")
        self.seconds = seconds


class _Markdown(MarkdownIt):
    def validateLink(self, url: str) -> bool:
        # Relative links would resolve against Tuck; every other scheme
        # (javascript:, data:, vbscript:) renders as plain text.
        return SAFE_LINK.match(url) is not None


SAFE_LINK = re.compile(r"(?:https?|mailto):", re.IGNORECASE)
# Images are off: a remote image would tell its host who unlocked the note.
_MD = _Markdown("commonmark", {"html": False}).disable("image")


def render(body: str) -> Markup:
    # The one place HTML enters a page without h(): with raw HTML off the
    # renderer escapes text and attribute values itself.
    return Markup(_MD.render(body))


def parse_body(raw: str) -> str:
    # Browsers submit a textarea's newlines as CRLF; count them as one.
    body = raw.replace("\r\n", "\n")
    if not body.strip():
        raise Rejected("Write something in the note.", field="body")
    if len(body) > MAX_BODY:
        raise Rejected(TOO_LONG, field="body")
    return body


def check_password(password: str) -> None:
    if len(password) < MIN_PASSWORD:
        raise Rejected(f"Use a password of at least {MIN_PASSWORD} characters.",
                       field="password")


async def _derive(password: str, salt: str, iterations: int) -> str:
    key = await crypto.subtle.importKey("raw", to_js(password.encode()), "PBKDF2",
                                        False, to_js(["deriveBits"]))
    params = to_js({"name": "PBKDF2", "hash": "SHA-256", "salt": bytes.fromhex(salt),
                    "iterations": iterations}, dict_converter=Object.fromEntries)
    bits = await crypto.subtle.deriveBits(params, key, 256)
    return bytes(Uint8Array.new(bits).to_py()).hex()


INSERT = (
    "INSERT INTO notes (code, body, salt, hash, iterations) "
    "VALUES (?, ?, ?, ?, ?) ON CONFLICT(code) DO NOTHING RETURNING id"
)
LOOKUP = (
    "SELECT salt, hash, iterations, max(locked_until - unixepoch(), 0) AS wait "
    "FROM notes WHERE code = ?"
)
# The only statement that changes `views`, run after the password matched. Its
# own lock check refuses a success that a parallel burst has already locked.
UNLOCK = """UPDATE notes SET views = views + 1, failures = 0
WHERE code = ? AND locked_until <= unixepoch() RETURNING body"""
# The fifth failure locks the note and starts the count again.
FAIL = """UPDATE notes SET failures = (failures + 1) % ?,
locked_until = CASE WHEN failures + 1 >= ? THEN unixepoch() + ? ELSE locked_until END
WHERE code = ? AND locked_until <= unixepoch()
RETURNING failures, max(locked_until - unixepoch(), 0) AS wait"""


async def create(db: D1Database, body: str, password: str, alias: str | None) -> str:
    """Store a note and return its code, or raise `Rejected` (409 or 503)."""
    salt = secrets.token_bytes(16).hex()
    digest = await _derive(password, salt, ITERATIONS)
    _, code = await insert_coded(db, INSERT, alias, body, salt, digest, ITERATIONS,
                                 failed=SAVE_FAILED)
    return code


async def lookup(db: D1Database, code: str) -> NoteRow | None:
    return cast(NoteRow | None, await db.prepare(LOOKUP).bind(code).first())


async def unlock(db: D1Database, code: str, note: NoteRow, password: str) -> str:
    """Return the note's markdown and count a view, or raise `Rejected` (403)
    or `Locked` (429). A locked note is refused before any hashing."""
    if note["wait"] > 0:
        raise Locked(note["wait"])
    digest = await _derive(password, note["salt"], note["iterations"])
    if hmac.compare_digest(digest, note["hash"]):
        if row := await db.prepare(UNLOCK).bind(code).first():
            return row["body"]
    elif row := await db.prepare(FAIL).bind(MAX_TRIES, MAX_TRIES, LOCK_SECONDS,
                                             code).first():
        if row["wait"] > 0:
            raise Locked(row["wait"])
        left = MAX_TRIES - row["failures"]
        tries = "1 try" if left == 1 else f"{left} tries"
        raise Rejected(f"That password is wrong. {tries} left before a "
                       f"{LOCK_SECONDS}-second wait.", 403, field="password")
    # A parallel attempt locked the note after `note` was read.
    again = await lookup(db, code)
    raise Locked(max(again["wait"] if again else 0, 1))


# Built on the links form: the same composer line, error region and alias
# disclosure, so tuck.css and app.ts treat both forms alike. The textarea
# previews itself; hx-params keeps the password out of preview requests.
FORM = """<form id="note-form" class="create note-form" action="/notes" method="post"
{state}hx-post="/notes" hx-target="this" hx-swap="outerHTML" hx-sync="this:drop">
<div class="note-editor">
<label class="editor-label" for="body">Note (markdown)</label>
<textarea id="body" name="body" rows="10"
hx-post="/notes/preview" hx-trigger="input changed delay:300ms" hx-params="body" \
hx-target="#note-preview" hx-swap="outerHTML" hx-sync="this:replace"{body_invalid}>
{body}</textarea>
<h2 class="editor-label">Preview</h2>
{preview}</div>
<div class="composer">
<div class="field">
<label class="field-label" for="password">Password (8+ characters)</label>
<input id="password" name="password" type="password" \
autocomplete="new-password"{password_invalid}>
</div>
<button class="button button-primary" type="submit" \
data-pending-label="Saving…"{submit_focus}>Save note</button>
</div>
<p id="form-error" class="form-error" data-network-error="Could not reach Tuck. \
Check your connection and try again." \
data-save-error="Tuck could not save that note. Try again.">{message}</p>
<details class="alias"{open}>
<summary class="alias-toggle">Custom alias (optional)</summary>
<label class="composer alias-field" for="alias">
<span class="visually-hidden">Custom alias (optional)</span>
<span class="field-prefix">{host}/</span>
<input id="alias" name="alias" type="text" inputmode="text" autocomplete="off"
autocapitalize="none" autocorrect="off" spellcheck="false"
value="{alias}"{alias_invalid}>
</label>
<p class="field-hint">3–32 letters, digits or hyphens; starts and ends with \
a letter or digit. Saved in lowercase.</p>
</details>
</form>
"""

CREATED = """<div id="note-created" class="note-created">
<p class="note-created-title">Note saved. Share the link, and send the password \
another way.</p>
<p class="note-created-link"><code data-short-url>{short}</code></p>
<div class="link-actions">
<button class="button button-primary copy" type="button" data-copy="{short}" \
aria-label="Copy {short}" autofocus>Copy</button>
<a class="button open" href="{short}" target="_blank" rel="noopener" \
aria-label="Open {short}">Open</a>
<a class="button" href="/notes">Write another</a>
</div>
</div>
"""

UNLOCK_FORM = """<form id="unlock-form" class="create" action="/{code}" \
method="post"{state}>
<div class="composer">
<div class="field">
<label class="field-label" for="password">Password</label>
<input id="password" name="password" type="password" \
autocomplete="current-password"{focus}>
</div>
<button class="button button-primary" type="submit">Unlock</button>
</div>
<p id="form-error" class="form-error">{message}</p>
</form>
"""

INVALID = Markup(' aria-invalid="true" aria-describedby="form-error" autofocus')
DESCRIBED = Markup(' aria-describedby="form-error" autofocus')
ERROR_STATE = Markup('data-state="error" ')


def _message(error: Rejected | None) -> Markup:
    return join([views.ERROR_ICON, str(error)]) if error else Markup("")


def _page(lede: str, content: Markup, cookie: str | None) -> Markup:
    # The live region is the one app.ts announces into, as on the home page.
    main = h('<main class="workspace">\n<h1 class="lede">{lede}</h1>\n'
             '{content}</main>\n'
             '<div id="announce" class="visually-hidden" role="status" '
             'aria-live="polite"></div>\n', lede=lede, content=content)
    return views.page(main, cookie)


def form(origin: str, body: str = "", alias: str = "",
         error: Rejected | None = None) -> Markup:
    # The password is never sent back, whatever went wrong.
    field = error.field if error else None
    return h(FORM, state=ERROR_STATE if error else "", body=body, alias=alias,
             preview=preview(body)[0], host=origin.partition("://")[2],
             open=Markup(" open" if field == "alias" or alias else ""),
             body_invalid=INVALID if field == "body" else "",
             password_invalid=INVALID if field == "password" else "",
             alias_invalid=INVALID if field == "alias" else "",
             submit_focus=DESCRIBED if error and field is None else "",
             message=_message(error))


def create_page(origin: str, cookie: str | None, form_html: Markup | None = None
                ) -> Markup:
    return _page("Tuck a note behind a password.", form_html or form(origin), cookie)


def created(origin: str, code: str) -> Markup:
    return h(CREATED, short=f"{origin}/{code}")


def unlock_page(code: str, cookie: str | None, error: Rejected | None = None) -> Markup:
    focus = Markup(" autofocus") if error is None else (
        DESCRIBED if isinstance(error, Locked) else INVALID)
    content = h(UNLOCK_FORM, code=code, focus=focus, message=_message(error),
                state=Markup(' data-state="error"') if error else "")
    return _page("This note is behind a password.", content, cookie)


def note_page(body: str, cookie: str | None) -> Markup:
    main = h('<main class="workspace">\n<article id="note" class="note-body">\n'
             "{body}</article>\n</main>\n", body=render(body))
    return views.page(main, cookie)


def preview(raw: str | None) -> tuple[Markup, int]:
    """The editor's fragment; `raw` is None when the form was too big to parse."""
    body = None if raw is None else raw.replace("\r\n", "\n")
    if body is None or len(body) > MAX_BODY:
        inner = h('<p class="form-error">{icon}{text}</p>\n', icon=views.ERROR_ICON,
                  text=TOO_LONG)
        status = 422
    else:
        inner, status = render(body), 200
    return h('<div id="note-preview" class="note-body">\n{inner}</div>\n',
             inner=inner), status

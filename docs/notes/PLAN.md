# Tuck notes: plan

A separate track from the Phase 1 submission: this branch (`feature/notes`) is never merged into `phase-1/polish` or `main`, and stays mergeable by merging `main` in. The root [PLAN.md](../../PLAN.md) and [AGENTS.md](../../AGENTS.md) describe the submission and are not changed here; the rules below add to them on this branch.


A note is a markdown text behind a password, shared through a short link. It takes its code from the same generator and namespace as links, with the same optional alias rules, and sits in the same newest-first list. The list never shows a note's content: only its short link, the word "Note" and its view count.

## Routes
| Method | Path | Result | Notes |
|---|---|---|---|
| GET, HEAD | `/notes` | 200, the editor: markdown body with a live preview, password, optional alias | The header's "New note" links here from every page |
| POST | `/notes` | Success: 303 to `/?created=<code>`. Error: 422 (invalid) or 409 (alias taken or reserved) or 503 (no free code, D1 failed) re-renders the form with the body and alias kept and the password field empty. | With `HX-Request`: 201 with `#note-created` (the short link, Copy focused, Open) and "Note saved" in `#announce` out of band; errors send the form with `HX-Retarget: #note-form` |
| POST | `/notes/preview` | 200 with the rendered HTML fragment; 422 with the size message. Stores nothing. | For the editor's live preview |
| GET, HEAD | `/:code` (a note) | 200, the password form, `Cache-Control: no-store`. HEAD has an empty body. Neither counts. | A link code still answers 302 first, unchanged |
| POST | `/:code` (a note) | Right password: 200 with the rendered note, `no-store`, one view counted. Wrong: 403 with the form and "That password is wrong. N tries left before a 60-second wait." Locked: 429 with `Retry-After` and "Too many wrong passwords. Try again in N seconds." | A link or unknown code: 405 `Allow: GET, HEAD`, as before |

Every POST above goes through the same `cross_site()` check as `POST /links` and gets the same plain-text 403. The password travels only in a POST body: it never appears in a URL, a redirect, a log line or a re-rendered form. A wrong password is 403, not 401: 401 requires a `WWW-Authenticate` challenge, which an HTML form does not have. `notes` joins `RESERVED`, so it can no longer be an alias.

## Validation
| Input | Expected |
|---|---|
| Body empty or only whitespace | 422 "Write something in the note." |
| Body of 20,001 characters (after CRLF becomes LF) | 422 "Keep the note to 20,000 characters or fewer." (20,000 is created) |
| Password of 7 characters | 422 "Use a password of at least 8 characters." (8 is created; spaces count and nothing is trimmed) |
| Alias | Same rules, messages and statuses as links (`parse_alias`) |
| Form body over 244,096 characters (12 per allowed character, plus room for the other fields) | 422 with the size message, refused before parsing |

Browsers submit a textarea's newlines as CRLF, so CRLF becomes LF before the length check and the store. The 20,000-character limit keeps one render well inside the Worker's CPU time (Measurements below).

**Password length.** At least 8 characters. Online guessing is capped by the lockout at 5 tries a minute (7,200 a day) per note, and the slow hash is what protects a leaked database. NIST SP 800-63B-4 asks for 15 when a password alone guards an account; a note password is one shared secret, read out or pasted next to the link, so Tuck takes the 8-character floor and accepts passphrases of any length.

## Storage
```sql
-- migrations/0004_notes.sql
CREATE TABLE notes (
  id           INTEGER PRIMARY KEY,
  code         TEXT NOT NULL UNIQUE,
  body         TEXT NOT NULL,              -- markdown source, rendered on each unlock
  salt         TEXT NOT NULL,              -- 16 random bytes, hex
  hash         TEXT NOT NULL,              -- PBKDF2-HMAC-SHA256, 32 bytes, hex
  iterations   INTEGER NOT NULL,           -- per row, so the cost can rise later
  views        INTEGER NOT NULL DEFAULT 0,
  failures     INTEGER NOT NULL DEFAULT 0, -- wrong passwords since the last unlock or lock
  locked_until INTEGER NOT NULL DEFAULT 0, -- unix seconds
  created_at   TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
-- One namespace across both tables: a code the other table holds is skipped,
-- so INSERT … ON CONFLICT DO NOTHING RETURNING returns no row, as for a taken code.
CREATE TRIGGER links_code_free BEFORE INSERT ON links
WHEN EXISTS (SELECT 1 FROM notes WHERE code = NEW.code) BEGIN SELECT RAISE(IGNORE); END;
CREATE TRIGGER notes_code_free BEFORE INSERT ON notes
WHEN EXISTS (SELECT 1 FROM links WHERE code = NEW.code) BEGIN SELECT RAISE(IGNORE); END;
```
- The migration is 0004 because Phase 2 owns 0002 and 0003 on `dev`. Once it reaches `dev` it is applied to the remote tuck-dev D1 and is never edited or renumbered.
- Notes get their own table, so the redirect statement and `links.py`'s insert stay byte for byte. D1 runs one statement at a time, so a trigger's check and its insert cannot interleave with another insert.
- Salt and hash are hex text: binding Python `bytes` through the D1 wrapper is untested, and hex compares with `hmac.compare_digest` as is.
- **Views.** `views` changes only in `UPDATE notes SET views = views + 1, failures = 0 WHERE code = ? AND locked_until <= unixepoch() RETURNING body`, run after the password matched. AGENTS.md's single-writer rule covers it, and a source test greps for it as it does for `clicks`.
- **Lockout.** A wrong password runs one bound statement: `failures + 1`, and on the fifth it sets `locked_until = unixepoch() + 60` and resets `failures` to 0. It and the view update both require `locked_until <= unixepoch()`. While locked, a POST is refused before any hashing. A burst of parallel guesses that all passed the first check still meets the lock in the statement that would reveal success, so a burst learns at most 5 answers.
- **The list.** `LIST` is a `UNION ALL` of both tables ordered by `created_at DESC, id DESC`, with a `kind` column. A note row is `#note-<id>` with `data-kind="note"`: its short link, "Note" in place of a destination, and `views` labelled "Views". `?created=<code>` marks a note row as it does a link row.

## Hashing
PBKDF2-HMAC-SHA256, 100,000 iterations, a 16-byte salt from `secrets.token_bytes`, 32-byte output, compared with `hmac.compare_digest`.
- `hashlib.pbkdf2_hmac` does not exist under Pyodide (no OpenSSL in the Worker), so Tuck calls WebCrypto (`crypto.subtle.deriveBits`) through `from js import crypto`. The output matches CPython's `hashlib` for the same inputs.
- 100,000 is below OWASP's 600,000 for this hash. Each unlock costs Worker CPU, and older workerd releases refused PBKDF2 above 100,000 iterations. The pinned local workerd accepts 600,000; whether production still caps it is _(pending: a deployed check)_. The count is stored per row, so raising it later keeps old notes valid.

## Markdown
markdown-it-py (pinned) on the server, `commonmark` preset with `html` off, the `image` rule off, and a link validator that accepts only `http:`, `https:` and `mailto:` URLs (absolute). The library installs through pywrangler and runs in the Worker.
- Raw HTML is escaped as text. `javascript:`, `data:`, `vbscript:` and relative links render as their literal markdown, including mixed case, entity-encoded and line-split forms. Attributes come only from the renderer (`href`, `title`), escaped.
- Images are off: CSP allows images only from Tuck, and a remote image would tell its host who unlocked the note and when. `![alt](url)` renders as `!` plus a link.
- The renderer's output is the one place HTML enters a page without `h()`; the module wraps it in `Markup` there and nowhere else.

## Measurements (local `pywrangler dev`, macOS arm64, other lanes loading the machine)
| What | Result |
|---|---|
| WebCrypto PBKDF2, 100,000 iterations | 27–118 ms per derive (3 runs) |
| WebCrypto PBKDF2, 600,000 iterations | 239–733 ms per derive (3 runs) |
| markdown-it-py imported inside a request (throwaway probe) | 2,941 ms once |
| Dev start with the import at module top, `a4cbd62` vs `9bb07a8` (2 runs each) | Ready in 3.7–3.9 s vs 3.7–5.7 s; first `GET /` 25–29 ms vs 33–37 ms: no measurable cost |
| `POST /notes/preview`, 20,000 characters, 3 runs each, `a4cbd62` | Open brackets 212–227 ms (the slowest found); paragraphs 55–66 ms; emphasis 42–52 ms; links 33–36 ms; nested quotes or lists 8–11 ms |

## Security notes
- The body is stored in plain text: the password gates the app, not the database. Encrypting the body with a key derived from the password is the next step if a database reader must not see notes.
- The lockout is per note, not per visitor, so anyone can hold a note locked by guessing every minute. There is no IP or account to key on in local mode.
- The note page is `no-store` and carries the same CSP; no script runs on it beyond Tuck's own.

## UI
- The editor's textarea posts to `/notes/preview` on `input changed delay:300ms` with `hx-sync="this:replace"`, so only the latest render lands. `hx-params="body"` keeps the password out of preview requests. A re-rendered form shows the server's preview of the kept body, so the preview also works without JS.
- The note form reuses the links form's parts: the composer line, `#form-error`, the alias disclosure and the pending label. tuck.css matches `.create` for both, and app.ts swaps any 503 that names a target in `HX-Retarget`.
- The password page is a plain form POST, the same with and without JS; 403 and 429 render the page again with `#form-error`.
- New contract names (in `tests/fixtures/contract.html`, state "notes"): `.note-link`, `#note-form`, `.note-form`, `.note-editor`, `.editor-label`, `#body`, `#password`, `#note-preview`, `.note-body`, `#note-created`, `.note-created`, `.note-created-title`, `.note-created-link`, `#unlock-form`, `#note`, `#note-<id>`, `data-kind`.

## Checks
Backend results were first recorded on `a4cbd62`; the results below are on `d01aa5b`, after the UI and the latest `phase-1/polish` merge.
- [x] Unit (CPython, real SQLite with the migrations): create, alias, shared namespace in both directions, unlock, wrong password, lockout and expiry, view counting, markdown safety rows, size limits, preview, cross-site refusal, list rows, htmx create responses, editor wiring. `python -m unittest discover -s tests/unit`: 67 passed (35 of them notes).
- [x] Integration (real Worker): the same flows over HTTP, a PBKDF2 known vector computed by Node's crypto, the list row, the 405 for a link code, `notes` reserved, every Phase 1 test. `npm run test:integration`: 117 passed.
- [x] The tests can fail: `npm run test:mutations`: all 22 mutations caught, 5 of them in `notes.py`.
- [x] E2E, full suite once (Chromium desktop and 360px, WebKit desktop and mobile): `npx playwright test`: 240 passed, 8 skipped (the suite's WebKit-only skips). `tests/e2e/notes.spec.ts` covers the live preview, the htmx save, a wrong password, unlock, the lockout message, the no-JS save and axe in both themes.
- [x] `npm run typecheck` (tsc, pyright strict), `npm run lint` and `npm run check:contract`: clean.

## Rules for agents on this branch
- Standard-library Python plus one runtime dependency, markdown-it-py (pinned in `pyproject.toml`).
- `views` changes only in `UPDATE notes SET views = views + 1, failures = 0 WHERE code = ? AND locked_until <= unixepoch() RETURNING body`, run after the password matched. `tests/integration/source-rules.test.mjs` checks it as it does `clicks`.
- `hashlib.pbkdf2_hmac` does not exist under Pyodide. Passwords use WebCrypto PBKDF2 (`from js import crypto`, `pyodide.ffi.to_js`); `tests/unit/harness.py` stands it in with CPython's hashlib.
- Links and notes share one code namespace through the triggers in `migrations/0004_notes.sql`: a code the other table holds makes the insert return no row. A new coded table needs the same triggers.
- The note body is read and written only in `src/notes.py` (`create`, `unlock`), so encryption at rest would change that one module.

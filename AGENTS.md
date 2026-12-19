# AGENTS.md

Canonical instructions for AI coding agents working in this repo.
`CLAUDE.md` and `GEMINI.md` are symlinks to this file — edit **only** `AGENTS.md`.

## Project

**Tuck** turns a long URL into a short link, redirects visitors with a 302, counts each redirect, and lists every link newest first on one page. Python Cloudflare Worker + local D1, server-rendered HTML enhanced by htmx. `PLAN.md` is the approved spec; read it before changing behavior.

## Status

Phase 1 is feature-complete and in release fixes. Every route in PLAN.md §4 is implemented and tested (integration, CPython unit, Playwright). Phase 2 work is on separate `p2/*` branches.

## Repo layout

```
wrangler.toml             # Worker config: python_workers, assets ./public, D1 binding DB
pyproject.toml  uv.lock   # Python dev tools (workers-py/pywrangler, ruff, pyright)
typings/js.pyi            # stub for the Worker-only `js` module
package.json  package-lock.json  tsconfig.json   # wrangler, tsc, esbuild, Playwright
migrations/0001_links.sql # the links table
migrations/0002_notes.sql # the notes table; triggers keep one code namespace
src/entry.py              # fetch handler, explicit dispatch, HTTP only
src/links.py              # CODE_RE, RESERVED, ALPHABET, normalize_url, new_code, SQL
src/notes.py              # notes: validation, PBKDF2, lockout, markdown, note pages
src/views.py              # pages and fragments
src/markup.py             # escape-by-default HTML helper (h, escape, join, Markup)
client/app.ts             # TypeScript → public/assets/app.js (built, git-ignored)
public/assets/            # htmx.min.js 2.0.11 (vendored), tuck.css, mark.svg
tests/fixtures/contract.html  # frozen UI contract: every state, ids, data-state values
tests/fixtures/validation.json  # PLAN.md §4 validation table as literal rows
tests/unit/               # CPython unit tests: in-memory D1, stubbed js/workers
tests/integration/  tests/e2e/  # real Worker over HTTP; Playwright
public/_headers           # nosniff for static assets
PLAN.md  PRODUCT.md  README.md  docs/
```

## Stack

- Python Worker via `pywrangler` (workers-py 1.17.10), compatibility date 2026-12-17. The top-level config is local D1 only; `[env.preview]` deploys `tuck-preview` to workers.dev with its own D1.
- Standard-library Python plus one runtime dependency, markdown-it-py (pinned, for notes); no template engine.
- htmx 2.0.11 served locally (no CDN). Strict TypeScript, bundled by esbuild.
- Pins: wrangler 4.176.0, @playwright/test 1.66.1, TypeScript, esbuild (see lockfiles).

## Commands

```
uv sync --locked && npm ci          # install pinned toolchain
npm run build                       # esbuild client/app.ts → public/assets/app.js
npm run typecheck                   # tsc --noEmit, then pyright strict on src/
npm run lint                        # ruff check src
uv run pywrangler d1 migrations apply DB --local --persist-to ./state
uv run pywrangler dev --persist-to ./state --port 8787
npm run dev                         # ./dev (Lane A): bootstrap + dev server
npm run test:integration            # node --test tests/integration/ (also runs tests/unit)
npm run test:e2e:install && npm run test:e2e   # Playwright
npm run check:contract              # CSS/TS names must exist in contract.html
npm run test:mutations              # each bug in tests/mutations.json must fail its named test
```

## Conventions

- Write scopes per lane are in PLAN.md §6; do not edit outside yours. The lead commits.
- Markup uses only ids, classes and `data-` names from `tests/fixtures/contract.html`. Change that file first, via the lead.
- `CODE_RE` and `RESERVED` live only in `src/links.py`; import them, never restate them.
- All HTML goes through `src/markup.py` (`h(...)` escapes every value); attributes are always double-quoted.
- Every SQL value is bound. `clicks` changes only in `UPDATE links SET clicks = clicks + 1 WHERE code = ? RETURNING url`. `views` changes only in `UPDATE notes SET views = views + 1, failures = 0 WHERE code = ? AND locked_until <= unixepoch() RETURNING body`, run after the password matched.
- htmx vs TypeScript: use htmx attributes where declarative behavior is simpler (requests, swaps, triggers, OOB updates). Use explicit, strictly typed TypeScript in `client/app.ts` where coordinating browser behavior reads more clearly in code (theme, focus, visibility, error handling). Don't hand-roll what an `hx-` attribute does, and don't stretch `hx-` attributes into logic.
- No JSON routes. `src/` is about 1,040 lines (views.py is 267 of them, notes.py about 230 until its pages move to views.py, the types about 50) and `client/app.ts` about 160 logic lines; grow them only for behavior. Comments explain why.
- `npm run typecheck` checks TypeScript and Python (pyright strict); new code must pass it. Rows are `links.LinkRow`; D1 and the request are typed by the Protocols in `links.py` and `entry.py`.
- No dead code: `tsc` (`noUnusedLocals`/`noUnusedParameters`) and `ruff` must be clean.
- Tests are written before code; expected values are literals, never produced by the code under test.
- Do not put local absolute paths, secrets or transcripts in committed files.

## Writing standards

Applies to README.md, AI_NOTES.md, PLAN.md, this file, comments, commits and PRs. Claude Code agents: load the local `tuck-writing` skill, then run `stop-slop` as an editing pass.

- Every result names its command and short SHA; anything unmeasured is marked `_(pending: what)_`. Never invent results or timings.
- Say it once: PLAN.md is the plan, README.md is setup/decisions/verification/limits, AI_NOTES.md is AI use. Link instead of repeating.
- Specific over vague; lead with the point. No throat-clearing, meta-commentary, em dashes, emoji or marketing tone.
- Comments and docstrings explain why, only where the code can't. Commits: imperative subject, body says what and why, no co-author trailers.
- PR descriptions: "Already verified", "Needs your judgment" (yes/no questions), one decision.
- No local paths, job ids, secrets, transcripts or private brief text in committed files.

## Gotchas

- Never pass Python `None` to `.bind()`: it becomes JS `undefined`, not SQL NULL. With workers-runtime-sdk 1.9.7 the `self.env.DB` wrapper already returns Python values (`.all().results` is a list, `.first()` a dict or `None`); do not call `.to_py()` on them.
- Keep `[assets]` `not_found_handling` at its default so short codes reach the Worker.
- Use htmx 2.x docs only (htmx.org, not four.htmx.org).
- No randomness at import time (Worker snapshots freeze it); call `secrets.choice` inside functions.
- esbuild strips types without checking them; `npm run typecheck` is the check. Pyright reads `workers` from the installed workers-runtime-sdk and `js` from `typings/js.pyi`: add a name there only when src/ uses it.
- Never name a module in `src/` after a stdlib module: `src/` is on the Worker's import path, so it shadows the stdlib (a file named `html.py` broke `from html import escape`). The helper is `src/markup.py` for that reason.
- The Open control links to the short URL (so opening counts a click). The stored destination is shown as escaped text and is never rendered as an `href`.
- htmx logs responses marked `error: true` to the console; 422/409/503 are configured `swap: true, error: false` in `client/app.ts`. A 503 without `HX-Retarget: #create-form` is turned back into an error in `htmx:beforeSwap`, so it never replaces `#links`.
- `hashlib.pbkdf2_hmac` does not exist under Pyodide. Note passwords use WebCrypto PBKDF2 (`from js import crypto`, `pyodide.ffi.to_js`); `tests/unit/harness.py` stands it in with CPython's hashlib.
- Links and notes share one code namespace through triggers in `0002_notes.sql`: a code the other table holds makes the insert return no row. A new coded table needs the same triggers.
- Destination hosts are canonicalized with the runtime's WHATWG parser (`from js import URL` in `src/links.py`), not Python's `idna` codec (IDNA 2003 maps `faß` to `fass`). Under CPython, `tests/unit/harness.py` stubs `js` and `workers`.
- The CSP allows no inline scripts and one inline `<style>` by hash (`views.NOSCRIPT_HASH`). A new inline style or script fails E2E with a console error. `htmx.config.includeIndicatorStyles`, `allowEval` and `allowScriptTags` are off.
- The links table carries explicit ARIA roles because `tuck.css` changes its `display`; keep them on new table markup.
- Referrer-Policy is `strict-origin-when-cross-origin`: `no-referrer` makes Chromium send `Origin: null` on the no-JS form POST, which the cross-site check refuses.
- `pywrangler` regenerates `pylock.toml`, `python_modules/` and `.venv-workers/` on every sync/dev; all are git-ignored.
- Stop the dev server by process group; check `pgrep workerd` is empty afterward.

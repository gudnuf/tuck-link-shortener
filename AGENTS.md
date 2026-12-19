# AGENTS.md

Instructions for AI coding agents, written by agents and readable by their human reviewers.
`CLAUDE.md` and `GEMINI.md` are symlinks to this file; edit **only** `AGENTS.md`.

## Project

**Tuck** turns a long URL into a short link, redirects visitors with a 302, counts each redirect, and lists every link newest first on one page (`/links`; the home page shows the five newest); each link has a ticket page at `/links/<code>`. Python Cloudflare Worker + local D1, server-rendered HTML enhanced by htmx. `PLAN.md` is the approved spec; read it before changing behavior.

## Status

Phase 1 shipped on `main`; every route in PLAN.md §4 is tested. Phase 2 is on the `dev` track (PR #4); it and other experiments never land on `main`.

## Repo layout

```
wrangler.toml             # Worker config: python_workers, assets ./public, D1 binding DB
pyproject.toml  uv.lock   # Python dev tools (workers-py/pywrangler, ruff, pyright)
typings/js.pyi            # stub for the Worker-only `js` module
package.json  package-lock.json  tsconfig.json   # wrangler, tsc, esbuild, Playwright
migrations/0001_links.sql # the links table
src/entry.py              # fetch handler, explicit dispatch, HTTP only
src/links.py              # CODE_RE, RESERVED, ALPHABET, normalize_url, new_code, SQL
src/views.py              # pages and fragments
src/markup.py             # escape-by-default HTML helper (h, escape, join, Markup)
client/app.ts             # TypeScript → public/assets/app.js (built, git-ignored)
public/assets/            # htmx.min.js 2.0.11 (vendored), tuck.css, app icons (PNG)
public/favicon.svg        # shared with the header
public/llms.txt           # how an AI agent creates and reads links (llmstxt.org)
public/manifest.webmanifest  public/apple-touch-icon.png   # installable web app; no service worker
tests/fixtures/contract.html  # frozen UI contract: every state, ids, data-state values
tests/fixtures/validation.json  # PLAN.md §4 validation table as literal rows
tests/unit/               # CPython unit tests: in-memory D1, stubbed js/workers
tests/integration/  tests/e2e/  # real Worker over HTTP; Playwright
public/_headers           # nosniff for static assets
PLAN.md  README.md  PRODUCT.md  docs/   # PRODUCT.md: product context for Impeccable
.agents/skills/           # tuck-change (process), writing and design (impeccable) skills for any harness; .claude/skills links here
.claude/agents/  .codex/agents/   # Impeccable's helper agents, one format per harness
```

## Stack

- Python Worker via `pywrangler` (workers-py 1.17.10), compatibility date 2026-12-17. The top-level config is local D1 only; `[env.preview]` deploys `tuck-preview` to workers.dev with its own D1.
- Standard-library Python plus one runtime dependency, `segno` 1.6.6 (pinned in `pyproject.toml`, vendored by `pywrangler`), which draws the QR code on the server; no template engine.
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
npm run dev                         # ./dev: bootstrap + dev server
npm run test:integration            # node --test tests/integration/ (also runs tests/unit)
npm run test:e2e:install && npm run test:e2e   # Playwright
npm run check:contract              # CSS/TS names must exist in contract.html
npm run test:mutations              # plants each bug in tests/mutations.json in a temp copy; its named test must fail
```

## Conventions

- Every change follows `.agents/skills/tuck-change`.
- Edit only the files your task covers. Agents open PRs; a human merges every PR into `main` or `dev`.
- Design and UI changes go through `.agents/skills/impeccable`, with `PRODUCT.md` as its context.
- Markup uses only ids, classes and `data-` names from `tests/fixtures/contract.html`. Change that file first.
- `CODE_RE` and `RESERVED` live only in `src/links.py`; import them, never restate them.
- All HTML goes through `src/markup.py` (`h(...)` escapes every value); attributes are always double-quoted.
- Every SQL value is bound. `clicks` changes only in `UPDATE links SET clicks = clicks + 1 WHERE code = ? RETURNING url`.
- htmx vs TypeScript: `hx-` attributes where declarative behavior is simpler (requests, swaps, triggers, OOB updates); strictly typed TypeScript in `client/app.ts` where coordination reads more clearly in code (theme, focus, visibility, error handling). Don't hand-roll what an `hx-` attribute does or stretch attributes into logic.
- No JSON routes. `src/` is about 912 lines (views.py is 382 of them, 13 the GitHub mark's path; the types about 55) and `client/app.ts` about 282 logic lines (non-blank, non-comment); grow them only for behavior.
- `npm run typecheck` checks TypeScript and Python (pyright strict); new code must pass it. Rows are `links.LinkRow`; D1 and the request are typed by the Protocols in `links.py` and `entry.py`.
- No dead code: `tsc` (`noUnusedLocals`/`noUnusedParameters`) and `ruff` must be clean.
- Tests are written before code; expected values are literals, never produced by the code under test.

## Writing standards

Applies to every doc, comment, commit and PR. Load `.agents/skills/tuck-writing`, then run `.agents/skills/stop-slop` as an editing pass. Codex reads `.agents/skills` directly, Claude Code through the links in `.claude/skills`; other harnesses can read the `SKILL.md` files as plain instructions.

- README.md and AI_NOTES.md are objective and say AI agents wrote the code and docs. No model name. Credit the human only with decisions `docs/process/DECISIONS.md` marks `· human`.

- Every result names its command and short SHA; anything unmeasured is marked `_(pending: what)_`. Never invent results or timings.
- Say it once: PLAN.md is the plan, README.md is setup/decisions/verification/limits, AI_NOTES.md is AI use. Link instead of repeating.
- Specific over vague; lead with the point. No throat-clearing, em dashes, emoji or marketing tone.
- Comments and docstrings explain why, only where the code can't. Commits: imperative subject, body says what and why, no co-author trailers.
- PR descriptions: "Already verified", "Needs your judgment" (yes/no questions), one decision.
- No local paths, job ids, secrets, transcripts or private brief text in committed files.

## Gotchas

- Never pass Python `None` to `.bind()`: it becomes JS `undefined`, not SQL NULL. With workers-runtime-sdk 1.9.7 the `self.env.DB` wrapper already returns Python values (`.all().results` is a list, `.first()` a dict or `None`); do not call `.to_py()` on them.
- Keep `[assets]` `not_found_handling` at its default so short codes reach the Worker.
- Use htmx 2.x docs only (htmx.org, not four.htmx.org).
- No randomness at import time (Worker snapshots freeze it); call `secrets.choice` inside functions.
- esbuild strips types unchecked; `npm run typecheck` checks them. Pyright reads `workers` from the installed workers-runtime-sdk and `js` from `typings/js.pyi`: add a name there only when src/ uses it.
- Never name a module in `src/` after a stdlib module: `src/` is on the Worker's import path, so it shadows the stdlib (a file named `html.py` broke `from html import escape`). The helper is `src/markup.py` for that reason.
- A row is one link to its ticket, `/links/<code>`; reading a ticket never counts. Only the ticket's Open icon links to the short URL, in a new tab, so opening counts a click. The stored destination is shown as escaped text and is never rendered as an `href`.
- htmx logs responses marked `error: true` to the console; 422/409/503 are configured `swap: true, error: false` in `client/app.ts`. A 422, 409 or 503 that is not Tuck's `#create-form` fragment (the outer handler's plain text, a proxy's HTML page) is turned back into an error in `htmx:beforeSwap`, so it never replaces the form. A successful create answers htmx with `HX-Redirect` to the ticket.
- Destination hosts are canonicalized with the runtime's WHATWG parser (`from js import URL` in `src/links.py`), not Python's `idna` codec (IDNA 2003 maps `faß` to `fass`). Under CPython, `tests/unit/harness.py` stubs `js` and `workers`.
- The CSP allows no inline scripts, one inline `<style>` by hash (`views.NOSCRIPT_HASH`), no `style` attributes and no `data:` images. A new inline style or script fails E2E with a console error; so `htmx.config.attributesToSettle` is `["class"]`, because htmx would copy a `style` attribute onto a swapped input. `htmx.config.includeIndicatorStyles`, `allowEval` and `allowScriptTags` are off.
- Share, the save menu and Copy image hide without support through the `data-can-share`, `data-can-print` and `data-can-copy-image` flags that `client/app.ts` sets on `<html>`. Without JS none is set, so each control is absent, never half-drawn: `#save-image` takes the split-button radius only under `data-can-print`. Do not add them to `views.NOSCRIPT`: its hash is a literal in the CSP test.
- The server draws the QR code (`/links/<code>/qr.svg`, `qr.png`, cached as immutable); the ticket shows it as an `<img>` and Save image is a plain download link, so both work without JS. `jsqr` (decoder, tests only) is a devDependency; nothing loads from a CDN.
- The links table carries explicit ARIA roles because `tuck.css` changes its `display`; keep them on new table markup.
- Referrer-Policy is `strict-origin-when-cross-origin`: `no-referrer` makes Chromium send `Origin: null` on the no-JS form POST, which the cross-site check refuses.
- `pywrangler` regenerates `pylock.toml`, `python_modules/` and `.venv-workers/` on every sync/dev; all are git-ignored.
- Stop the dev server by process group; check `pgrep workerd` is empty afterward.

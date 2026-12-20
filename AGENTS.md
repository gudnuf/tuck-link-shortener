# AGENTS.md

Tuck is a link shortener: a Python Cloudflare Worker with local D1, server-rendered HTML enhanced by htmx 2 and strict TypeScript. Update [the plan](docs/PLAN.md) when behavior changes. Read [the product brief](docs/PRODUCT.md) for design context. `CLAUDE.md` and `GEMINI.md` are symlinks; edit only this file.

Non-obvious places: `scripts/bootstrap` (the one launch path for `./dev` and `nix run`), `tests/fixtures/contract.html` (UI contract), `tests/fixtures/validation.json` (validation table), `tests/mutations.json` (planted bugs), `typings/js.pyi` (stub for the Worker-only `js` module), `.agents/skills/` (process, writing and design skills; `.claude/skills` links here).

## Commands

```
uv sync --locked && npm ci          # install pinned toolchain
npm run dev                         # bootstrap, migrate local D1, serve on :8787
npm run build                       # esbuild client/app.ts → public/assets/app.js (git-ignored)
npm run typecheck                   # tsc --noEmit, then pyright strict on src/
npm run lint                        # ruff check src
npm run check:contract              # CSS/TS names must exist in contract.html
npm run test:integration            # tests/unit under CPython and the real Worker over HTTP
npm run test:mutations              # each planted bug must turn its named test red
npm run test:e2e:install && npm run test:e2e   # Playwright; on macOS wrap in caffeinate -du
```

## Rules

- Follow `.agents/skills/tuck-change` for every change and `.agents/skills/tuck-writing` for every doc, comment, commit and PR.
- Tests first; expected values are literals, never output of the code under test.
- Markup uses only ids, classes and `data-` names in `tests/fixtures/contract.html`; edit that file first.
- All HTML goes through `src/markup.py` (`h(...)` escapes every value); attributes are double-quoted.
- Every SQL value is bound. `clicks` changes only in `UPDATE links SET clicks = clicks + 1 WHERE code = ? RETURNING url`.
- `CODE_RE` and `RESERVED` live only in `src/links.py`; import them, never restate them.
- `hx-` attributes for requests, swaps, triggers and OOB updates; `client/app.ts` for coordination (theme, focus, visibility, error handling). Don't hand-roll what an attribute does or stretch attributes into logic.
- No JSON routes. Grow `src/` and `client/app.ts` only for behavior; no dead code (`tsc` and `ruff` clean).
- Agents open PRs; a human merges every PR. Phase 2 and experiments go to `dev`, never `main`.
- Commits: imperative subject, why in the body, no co-author or other trailers.

## Gotchas

- Never pass Python `None` to `.bind()`: it becomes JS `undefined`, not SQL NULL.
- The `self.env.DB` wrapper (workers-runtime-sdk) already returns Python values: `.all().results` is a list, `.first()` a dict or `None`. Don't call `.to_py()`.
- No randomness at import time (Worker snapshots freeze it); call `secrets.choice` inside functions.
- Never name a module in `src/` after a stdlib module: `src/` is on the Worker's import path and shadows it.
- Hosts are canonicalized with the runtime's WHATWG parser (`from js import URL`), not Python's `idna` (IDNA 2003 maps `faß` to `fass`). `tests/unit/harness.py` stubs `js` and `workers` under CPython.
- The CSP allows no inline scripts, no `style` attributes and no `data:` images; the one inline `<style>` is allowed by `views.NOSCRIPT_HASH`, which the CSP test pins as a literal. Don't edit `views.NOSCRIPT`.
- `client/app.ts` sets `data-can-share`, `data-can-print` and `data-can-copy-image` on `<html>`; CSS hides Share, the save menu and Copy image without them. Without JS none is set.
- Referrer-Policy stays `strict-origin-when-cross-origin`: `no-referrer` makes Chromium send `Origin: null` on the no-JS POST, which the cross-site check refuses.
- Keep `[assets]` `not_found_handling` at its default so short codes reach the Worker.
- Use htmx 2.x docs (htmx.org), not four.htmx.org.
- `pywrangler` regenerates `pylock.toml`, `python_modules/` and `.venv-workers/` on every sync or dev run; all are git-ignored.
- Stop the dev server by its process group; `pgrep workerd` must be empty afterward.

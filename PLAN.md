# Tuck: plan

Tuck turns a long URL into a short link, redirects visitors, counts each redirect and lists every link on one page. It is a calm, single-surface utility: one field, one action, one honest list. The memorable moment is the long URL being tucked into a short link. Phase 1 is the complete standalone challenge: a Python Cloudflare Worker with local D1 and server-rendered HTML enhanced by htmx. Phase 2 is a separate, later extension. It adds paid custom aliases (Cashu test sats via CDK) and a Nostr bot.

**Status:** Gate 1 · plan under review. No application code exists yet.
**Clock:** times are America/Los_Angeles. Planning started at 13:50 PST in an earlier Codex session. This build session started at 14:30:49 PST. Review waits are recorded separately from active work. Phase 2 never counts toward the one-hour Phase 1 target.

---

## 1. Decisions at a glance

| Decision | Choice | Why |
|---|---|---|
| Runtime | Python Worker via `pywrangler`, local D1 binding `DB` | The challenge prefers Python. A probe ran the critical D1 path end to end (§11). |
| Rendering | Standard-library Python functions plus a tiny `html` helper that escapes by default | No template engine or Python dependency. Every interpolation is escaped and every attribute is quoted. |
| Interactivity | htmx 2.0.11, vendored and served locally | Progressive enhancement of the same routes. No CDN and no SPA. |
| Client code | Real TypeScript in `client/app.ts`, strict `tsc --noEmit` (`npm run typecheck`), bundled by pinned esbuild to `public/assets/app.js` (`npm run build`) | Decided at Gate 1. esbuild over Vite: one build command, no second dev server competing with Wrangler. The build output is git-ignored and produced by the bootstrap, so it cannot drift. |
| JSON API / codegen | None in Phase 1 | The browser consumes only HTML, so Phase 1 has no structured cross-language boundary. Schema codegen starts with Phase 2's Python↔Rust wallet contract. |
| Extra feature | Optional custom alias (`/demo-day`) | Helps links that are spoken aloud or shown on slides. Built only after core checks pass. |
| Launch | Nix flake (app + devShell) and `./dev`, sharing one `scripts/bootstrap` | One code path, pinned toolchain, same behavior with and without Nix. |
| Delivery | Parallel Claude worker lanes with disjoint write scopes; the lead integrates | Holds the one-hour target without cutting scope (§6). |

## 2. Scope

| | Phase 1 (required checkpoint) | Phase 2 (only on "Start Phase 2") |
|---|---|---|
| In | Create (random code or alias), 302 redirect with atomic count, newest-first list, D1 persistence across restarts, server validation, designed 404, every UI state, View Transitions, Nix and `./dev` launch, integration and E2E suites, hands-on agent pass, cross-model review, README and AI_NOTES | Paid new aliases (10 test sats, Testnut only) from the web and from Nostr, a private Rust CDK wallet service, a Python↔Rust schema contract, a Nostr bot on a local relay, change recovery, Phase 1 regressions |
| Out | Accounts, wallet or Nostr code, JSON API, deployment, Docker, Rust | Accounts, real funds, public broadcasts or deployment without approval, a rewrite of the web app |
| Never | AI in the product, RMP or native apps, analytics beyond the click count, fake stats or marketing hero | Same |

## 3. Visual direction: "Shorthand"

The direction was set with Impeccable. It replaced the first direction, "Folded paper", after the human found that one too boxy and stacked.

**Rationale.** Tuck is a quick tool used many times a day, so it should read like a steno pad. The page is calm, the one live action is obvious, and the list is easy to scan.
- **Palette.** An eye-ease green ground and blue-black ink in light mode; carbon-paper indigo in dark mode.
- **Color roles.** Cobalt marks only the live action: Shorten, then the new row's Copy. Red is reserved for errors and the mark's hook.

| Token group | Content |
|---|---|
| Type | System UI stack for text, monospace for codes and URLs. No webfonts. Tabular numerals for counts. |
| Color | Ground, ink, muted ink, rule, cobalt action, red error, defined once per theme with `light-dark()`. Errors use text and an icon, never color alone. |
| Shape | One rounded composer line holds the label, the URL field and Shorten. Pills and hairlines replace bordered boxes. |
| Focus | A visible ring on every control, at least 3:1 against the ground. |
| Motion | A CSS-only first-paint entrance that ends by about 300 ms; row transitions on create. All of it is off under reduced motion. |

- **Layout.** A one-line headline sits above the composer. The custom alias is a disclosure below it. The list is one grid at every width: the short link as the display line, the destination under it, the count, then Copy and Open.
- **About and footer.** A native `popover` "About" card, which is a bottom sheet at 360px. A footer link goes to the source on GitHub.
- **Signature motion.** After a create succeeds, the new row settles into the top of the list (`hx-swap="outerHTML transition:true"` on `#links`). Count refreshes, redirects and failures never animate. There are no cross-document view transitions, because they broke no-JS form posts.

**Checkable visual goals**
- [ ] All text meets WCAG AA contrast, and the focus ring is at least 3:1. Check: the Impeccable audit plus an axe scan in E2E.
- [ ] The URL field and the Shorten button are visible without scrolling at 360×640 and at 1440×900. Check: Playwright `toBeInViewport`.
- [ ] A 2,000-character URL causes no horizontal overflow at 360px. Check: E2E asserts `scrollWidth <= clientWidth`.
- [ ] Color has one role per hue: cobalt for the live action, red for errors. Check: the Impeccable audit.
- [ ] Motion lasts 140–220 ms with ease-out, and none runs under reduced motion. Check: the reduced-motion E2E finds `document.getAnimations()` empty after a create.
- [ ] Every interactive element shows visible focus. Check: a keyboard-only E2E and the hands-on pass.

## 4. Phase 1 map

### Files (minimal)
```
flake.nix  flake.lock  dev            # launch (Lane A)
scripts/bootstrap                    # the one shared bootstrap
wrangler.toml  pyproject.toml  uv.lock  package.json  package-lock.json  tsconfig.json
client/app.ts     # TypeScript source → public/assets/app.js (esbuild, git-ignored)
migrations/0001_links.sql
src/entry.py      # fetch handler, explicit dispatch, HTTP only
src/links.py      # normalize_url, code/alias rules, SQL
src/views.py      # pages and fragments
src/markup.py     # escape-by-default helper (not html.py: it would shadow the stdlib)
public/assets/    # htmx.min.js (2.0.11), app.js (built), tuck.css, mark.svg
public/favicon.svg
tests/integration/  tests/e2e/  tests/fixtures/destination/   # second-origin page on :8788
playwright.config.ts  README.md  AI_NOTES.md
```

### Frozen UI contract (Lane 0)
Form `#create-form` contains a "Long URL" field `#url` and a "Custom alias (optional)" field `#alias`, both with `inputmode`, `autocapitalize="none"`, `autocorrect="off"` and `spellcheck="false"`. It also has a "Shorten" button and an error region `#form-error`. The list is `#links`, with rows `#link-<id>`, count cells `[data-count]`, and "Copy" and "Open" controls. The polite live region is `#announce`. The input is `type="text"` so the server's messages are the only validation messages.

Lane 0 also commits `tests/fixtures/contract.html`: one static page showing every state (empty, list, just-created, error, copied, 404) with a fixed `data-state` vocabulary. Lane C styles against it and clones no server markup into TypeScript. A check fails if CSS or TS uses a class, id or `data-` name absent from that file.

### Routes
| Method | Path | Without `HX-Request` | With `HX-Request` | Notes |
|---|---|---|---|---|
| GET, HEAD | `/` | 200, full workspace, newest first (`ORDER BY created_at DESC, id DESC`). `?created=<code>` marks that row "Just created" and autofocuses its Open. If the list cannot be read: 503 with `#links` unavailable (§4 Failures after a commit). | n/a | |
| POST | `/links` | Success: 303 to `/?created=<code>`. Error: 422 (invalid), 409 (taken or reserved) or 503 (no free code, or D1 failed) re-renders the full page with the input preserved. | 201 with the `#links` fragment (the new row's Copy autofocused) plus an out-of-band form reset. 422/409/503 send the form fragment with `HX-Retarget: #create-form` and `HX-Reswap: outerHTML`; a 503 also announces its message out of band in `#announce`. | `htmx.config.responseHandling` swaps 422, 409 and 503, ahead of the defaults. A 503 without `HX-Retarget: #create-form` (the outer handler's plain text) is not swapped and shows the form's own error. |
| GET | `/links` | 303 to `/` | 200 with the list fragment | `Vary: HX-Request` and `Cache-Control: no-store` |
| GET | `/:code` | 302 with `Location: <stored url>` and `Cache-Control: no-store`. Unknown code: designed HTML 404 with a home link. | Same | Prefetch is not special-cased (§4 Clicks) |
| HEAD | `/:code` | Lookup only: 302 or 404, empty body, **no increment** | Same | |
| any other | known path | 405 with `Allow` (`/`: GET, HEAD; `/links`: GET, POST; `/:code`: GET, HEAD) | Same | |
| static | `/assets/*`, `/favicon.svg` | Served by Wrangler assets before the Worker runs. A missing asset falls through to a 404 because it is multi-segment, and never reaches code lookup. | | |

Dispatch is explicit. Known routes are matched first. Then `/:code` matches only a single path segment that, once lowercased and stripped of one trailing slash, matches `^[a-z0-9](?:[a-z0-9-]{1,30}[a-z0-9])$`. Anything else is a 404 without a database query.

### Data
```sql
-- migrations/0001_links.sql
CREATE TABLE links (
  id         INTEGER PRIMARY KEY,
  code       TEXT NOT NULL UNIQUE,          -- random codes and aliases share one namespace
  url        TEXT NOT NULL,                 -- normalized, emitted verbatim as Location
  clicks     INTEGER NOT NULL DEFAULT 0,
  is_alias   INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
```
- The redirect is one statement: `UPDATE links SET clicks = clicks + 1 WHERE code = ? RETURNING url`. Every SQL parameter is bound.
- Phase 2 adds `status TEXT NOT NULL DEFAULT 'active'`, and the redirect adds `AND status = 'active'`. It stays one statement.

### Validation: `normalize_url(raw)` (fixed order)
1. Trim surrounding whitespace.
2. Reject any remaining whitespace or control character.
3. Parse inside `try/except ValueError`, and read `.port` inside the same `try`.
4. Require the `http` or `https` scheme. A missing scheme gets "Add https:// to the start".
5. Require a hostname whose labels are all non-empty and which contains a dot or is `localhost`.
6. Reject userinfo (`user:pass@`).
7. Canonicalize the host with the runtime's WHATWG URL parser, so it is the host a browser visits: UTS-46 IDNA (`faß` becomes `xn--fa-hia`), numeric IPv4 forms (`127.1`, `0x7f.0.0.1`), IPv6 literals, default port dropped. A trailing dot is kept (`example.com.` is its own browser origin) and ignored only when comparing hosts. Reject what that parser refuses (`999.999.999.999`, an IPv6 scope id), and DNS names it accepts but RFC 1035 does not (a label over 63 octets, a name over 253). Percent-encode non-ASCII characters elsewhere, keeping existing `%XX` sequences; the path, query and fragment are otherwise kept exactly as typed. The result must be ASCII and parse again.
8. Reject a destination that loops back to Tuck: Tuck's own hostname on any scheme or port, or any loopback host (`localhost`, `*.localhost`, `127.0.0.0/8` in any numeric spelling, `[::1]`, `0.0.0.0`, trailing-dot and case variants) on the app's port. Other local ports (the `:8788` fixture) stay allowed.
9. Require a length of 2048 characters or less after normalization.
10. Store exactly the normalized string and emit it verbatim in `Location`. Never fetch destinations.

| Input (sent straight to the server) | Expected |
|---|---|
| `"  https://example.com/x?q=1#f \n"` | Created. Stored trimmed. Query and fragment exact in `Location`. |
| `https://a.com/p%2Fq?x=a%26b+c#frag` | Created, stored unchanged (no double encoding) |
| `https://example.com/你好` | Created as `https://example.com/%E4%BD%A0%E5%A5%BD` |
| `https://例え.jp/パス` | Created with an `xn--…` host and a percent-encoded path. `Location` is ASCII. |
| `http://localhost:8788/landing?x=1#y` (local fixture) | Created |
| `example.com/x`, `localhost:3000/x` | 422 "Add https:// to the start" |
| `ftp://example.com`, `javascript:alert(1)` | 422 "Use an http or https link" |
| `https://a.com/a\tb`, `https://a.com/a b` | 422 (inner whitespace or control character) |
| `http://[x`, `https://[broken.example/path` | 422, never 500 |
| `https://example.com:99999/path`, `https://example.com:abc/path`, `https://example.com:0/path` | 422, never 500 |
| `https:example.com/path` | 422 "Add // after https: in the link" |
| `http://.com`, `http://./` | 422 (empty host label) |
| `https://u:p@a.com/`, `https://bank.com@evil.example/` | 422 (credentials not allowed) |
| `<own origin>/loop`, `http://127.0.0.1:8787/x`, `http://127.1:8787/x`, `http://tuck.localhost:8787/x`, `http://[::1]:8787/x`, `http://LOCALHOST.:8787/x`, own hostname on another scheme or port | 422 "That link points back to Tuck" |
| `https://faß.example/doc` | Created as `https://xn--fa-hia.example/doc` (browser IDNA, not IDNA 2003) |
| `https://example.com./doc`, `https://example.com%2E/doc`, `https://example.com。/doc` | Created as `https://example.com./doc` (the trailing dot is part of the origin) |
| A 64-octet label, a 254-octet name | 422 "Use a real domain name: 63 characters or fewer between dots, 253 in all." (63 and 253 are created) |
| `https://999.999.999.999/`, `https://[fe80::1%25eth0]/` | 422 (browsers refuse the host) |
| `https://a.com/?`, `https://a.com/100%`, `https://Bücher.example/` | Created; `Location` round-trips exactly (no dropped `?`, no double encoding), host lowercased and IDNA-encoded |
| 2,049-character URL, empty input | 422 with a specific message |

Every 422 inserts no row and preserves the input. The format rule (`CODE_RE`) and the `RESERVED` set are defined once in `src/links.py` and imported by dispatch, views and tests; nothing restates them.

### Codes and aliases
- **Random codes.** Six characters drawn with `secrets.choice` from the 32-character alphabet `a–z` minus `l` and `o`, plus `2–9`. A UNIQUE conflict or a reserved word triggers a retry, up to 5 attempts. If all attempts fail, the response is 503 with a retry message.
- **Aliases.** Blank means a random code. Otherwise an alias is 3–32 characters of lowercase letters, digits and hyphens, and starts and ends with a letter or digit. The server lowercases it. The error message states the rule, and the UI shows the origin prefix. A taken or reserved alias gets a 409 with the input preserved. Nothing is ever overwritten.
- **Reserved now** (including the Phase 2 names): `links assets static api admin health new checkout pay order orders claim wallet nostr bot`.
- **Lookup.** The path segment is lowercased, and one trailing slash is tolerated. `/DEMO-DAY` and `/demo-day/` each redirect and count once.
- **Duplicates.** The same destination submitted twice creates two links, which is documented. There is no server-side dedupe.

### Clicks, success hand-off, refresh
- **Click definition.** Every GET redirect counts, including repeat visits and browser prefetch (skipping prefetch would undercount when the prefetched redirect is later used). HEAD, static files and unknown codes do not. Chat unfurlers that send a GET will count, and the README says so. The column is labeled "Clicks".
- **Success hand-off.** Rows show and copy the **absolute** short URL, built from the request origin. With htmx: focus moves to the new row's Copy button, the row scrolls into view, and `#announce` says "Short link created" once. Without JS: the 303 to `/?created=<code>` renders that row marked "Just created" with its Open autofocused (Copy is hidden). Each response autofocuses one element. While a create is in flight, the form shows a pending control: the button reads "Shortening…", is disabled and the form is `aria-busy`; it is restored on success or failure. No row or code is shown until the server confirms it.
- **Clipboard fallback.** If copying fails, the full URL is shown as selected text. This is a first-class path because phones on a LAN address are in a non-secure context.
- **Refresh.** The Refresh button, a 15 s poll while the tab is visible, `visibilitychange` and `pageshow` fetch `GET /links` and update `#links` in place: counts change without motion (an unchanged count is not rewritten), rows the page lacks are inserted in server order, and nothing else moves, so focus, scroll and selection stay put even with focus inside the list. Clearing "Just created" drops Copy's accent without a transition. When the table replaces the unavailable note, focus on the note's Open or Copy moves to the same control in the new row. Only pages that have `#links` poll. An update is skipped while a create is pending, and its response is discarded if a newer update or a create started meanwhile (a generation counter), so an older response never moves a count back. A poll, `visibilitychange` or `pageshow` update is skipped while another update is in flight, so a server slower than the poll still lands one; Refresh and creates supersede. Only a Refresh press that fetched is announced. The form uses `hx-sync="this:drop"` and disables its button during a submit, so a rapid double submit creates exactly one row. Without JS, a double submit can create two rows; this is a documented limitation.
- **Failures after a commit.** The insert is the commit point. If reading the list fails after it, or takes longer than `SAVE_BUDGET` (6 s from the POST's start, inside the client's 10 s timeout), the htmx response is still 201: the new row alone, focused, with `#links` in the `unavailable` state; Refresh restores the full list. Without JS, the 303 lands on `/?created=<code>`; if that page cannot read the list, it shows "Tuck could not confirm this link was saved. Open it to check: <short URL>" with Copy and Open, for a value that matches `CODE_RE` only. A query parameter proves no save, so the page never says "Saved". Any page that cannot read the list keeps the form and its input and renders `#links` as `unavailable`. A failed save marks no field invalid: Shorten takes focus, described by `#form-error`, and the htmx response announces the message in `#announce`. Every caught failure logs the step or method and path, the exception type and its traceback frames; never the exception message or its chained causes, which may echo submitted URLs. A response the form does not expect (a 403, a 503 without `HX-Retarget`, another 5xx) restores the control and shows "Tuck could not save that link. Try again."

## 5. Launch and reproducibility

| Entry point | Behavior |
|---|---|
| `nix run github:gudnuf/tuck-link-shortener` | The recommended launch after publication. If the repository is private, Nix needs authenticated GitHub access (an `access-tokens` entry or a `git+ssh://` URL). |
| `nix run .` and `nix run /abs/path/to/checkout` (from another directory) | Both are tested before publication. |
| `./dev` | Non-Nix path. Prerequisites: `uv` and Node 22. It runs the same `scripts/bootstrap`. |

- **One bootstrap.** Both entry points run `scripts/bootstrap`: `uv sync --locked` → `npm ci` (pinned Wrangler, TypeScript, esbuild and Playwright test library; **no browser downloads**) → `npm run build` (esbuild, under a second) → `pywrangler d1 migrations apply DB --local --persist-to "$STATE"` (idempotent) → `pywrangler dev --persist-to "$STATE" --port "${TUCK_PORT:-8787}"`.
- **Pinned toolchain.** `uv.lock` and `package-lock.json` are committed. The Nix app provides its own `uv`, `node` and Python from `flake.lock`, independent of the devShell and of anything installed globally. Wrangler arrives through pywrangler and is still pinned in `package.json`.
- **Writable source cache (Nix).** The store source is copied to a temporary directory, made writable with `chmod -R u+rwX`, then atomically renamed to `${XDG_CACHE_HOME:-~/.cache}/tuck/src-<source-hash>`. An interrupted copy is never mistaken for a complete one. A lockfile-hash stamp skips `uv sync` and `npm ci` when nothing changed.
- **State.** Data lives at `${XDG_STATE_HOME:-~/.local/state}/tuck`, outside both the source cache and the store. `TUCK_STATE` overrides it and is normalized to an absolute path before any `cd`. Upgrading the source keeps the data.
- **Shutdown.** Ctrl-C or SIGTERM stops the whole process group. No `workerd` is left orphaned, and the next start reuses the same state.
- **Timing.** The README reports measured cold start (fresh cache) and warm start separately, per entry point and operating system. Only runs that actually happened are reported.
- **Not required in Phase 1:** Docker, Rust, CDK, a wallet, a relay, a mint or cloud credentials. `wrangler.toml` stays deployable, but nothing is deployed.

## 6. Execution model: parallel lanes

The lead acts as a meta-agent. It owns PLAN.md, reviews every diff, integrates, runs checks, commits and owns the PRs. It writes no feature code. At most 4 Claude workers run at once, with disjoint write scopes and no nested delegation.

| Lane | Writes | Starts | Hands off |
|---|---|---|---|
| **0 · Contract freeze** (short; the lead reviews it) | `wrangler.toml`, `pyproject.toml`/`uv.lock`, `package.json` with **all** npm scripts as stubs, `tsconfig.json`, migration 0001, `src/entry.py` route stubs, vendored htmx, `tuck.css` token names, the UI contract and `contract.html` in §4 | Right after the Gate 1 merge | M0: the frozen interfaces |
| **A · Launch** | `flake.nix`, `flake.lock`, `dev`, `scripts/bootstrap`, `.gitignore` | After M0 | M1 |
| **B · Core** (sole owner of server, SQL and markup) | `src/**`, `migrations/**` | After M0 | M2–M5, then M7 (alias) |
| **C · Design** | `public/assets/tuck.css`, `client/app.ts`, `mark.svg`, `public/favicon.svg` | After M0 | M6. Markup changes go to Lane B as requests. |
| **D · Verification** | `tests/**`, `playwright.config.ts` | After M0. Installs browsers early (outside the launch path). | Destination fixture and smoke suite by M3. E2E specs run once M5 labels are stable. |

**Protect order.** This is the sequence for getting checks green, not a list of cuts: create → redirect and count → list → persistence across restart → validation and 404 → alias. Polish lanes run in parallel but never block these.

After the lanes: a hands-on computer-use agent in a clean session, the Impeccable critique/polish/audit, then three fresh release reviews (§8).

## 7. Time budget (Phase 1, minutes from build start)

| Window | Target | Lanes in this window |
|---|---|---|
| 0–7 | Audit, Impeccable init, plan | Gate 1 (this PR). Actual time is recorded in the README. |
| 7–15 | Launch and D1 | Lane 0 freeze (about 5 min) → A starts, B migrates, D installs browsers |
| 15–30 | Core flow | B: create, redirect, list, validation, 404. C: tokens, mark, states. D: fixture and smoke. |
| 30–39 | Polish and alias | B: htmx hand-off and alias (after M4 is green). C: motion. A: cold/warm timings. |
| 39–52 | Verification and review | E2E run, hands-on pass, Impeccable loop, release reviews start, fixes |
| 52–60 | Docs and demo | README, AI_NOTES, demo script, Gate 2 |

Human review waits and reviewer queue time are logged separately. Any overrun is reported with actual times.

## 8. Phase 1 milestones and acceptance

| # | Observable result | Check |
|---|---|---|
| M0 | The skeleton boots. `GET /` returns 200, and `/assets/htmx.min.js` is served with a JS content type. | `./dev`, then `curl -sI localhost:8787/assets/htmx.min.js` |
| M1 | Every entry point starts on a clean cache. State is at the default path or at `TUCK_STATE`. Ctrl-C leaves no process behind. | `nix run .`, `nix run <abs path>` from `/tmp`, `./dev`, then `pgrep workerd` returns nothing |
| M2 | Create, redirect and count work. | `npm run test:integration -- --grep redirect` (suite created in M2–M3) |
| M3 | The list renders newest first, and data survives a restart. | Integration restart test |
| M4 | The validation table, 404, 405 and namespace rules pass. | Integration validation and route tests |
| M5 | htmx enhancement, the success hand-off, error retargeting and the count-only refresh work. | `npm run test:e2e` (created in M5) |
| M6 | Every state is designed, and the signature motion runs. | E2E plus Impeccable critique screenshots at 360px and desktop |
| M7 | Aliases work: create, 409 on a taken or reserved alias, case-insensitive lookup. | Integration and E2E alias specs |
| M8 | All suites are green on one SHA, the guardrails pass (including the break-it check), and the hands-on pass is complete. | `npm run typecheck && npm run test:integration && npm run test:e2e` |
| M9 | The release reviews are folded in, the docs are written, and the Gate 2 PR is marked ready. | PR shows the reviewed and final SHAs |

**Shared contract checks.** There are none in Phase 1: no structured data crosses a language boundary, because the browser receives HTML only.
- [ ] `npm run typecheck` exits 0. Python view models carry type hints.
- [ ] No route returns `application/json`. The smoke suite asserts content types.

**API and integration smoke** (`npm run test:integration`. The harness owns the server process and uses an absolute temporary state directory, a free port, and requests that never follow redirects.)
- [ ] A create returns a link with 0 clicks.
- [ ] `GET /<code>` returns 302 with the exact `Location` (query and fragment) and `Cache-Control: no-store`.
- [ ] 1 GET + 20 concurrent GETs + 1 GET leave exactly 22 clicks.
- [ ] HEAD and an unknown code each leave the count unchanged.
- [ ] Every rejected row of the validation table returns 422 (never 500), and the table has no new row.
- [ ] An unknown code returns a 404 HTML page with a home link. Nested paths and missing assets return 404 without counting.
- [ ] `/DEMO-DAY` and `/demo-day/` resolve and count once each.
- [ ] `POST /demo-day` returns 405 with an `Allow` header.
- [ ] A taken alias returns 409 and leaves the original destination unchanged. A reserved alias (`checkout`) returns 409.
- [ ] `GET /links` without `HX-Request` returns 303 to `/`. With the header it returns 200 with `Vary` and `no-store`.
- [ ] A destination of `https://a.com/?q="><script>x</script>` and a reflected alias error both render escaped.
- [ ] After a stop and restart on the same state directory, the count and destination are identical. A second state directory does not contain the code. Reopening the first directory shows its data intact.
- [ ] The same smoke suite passes once through `./dev` and once through `nix run .`.

**Automated browser E2E** (Playwright 1.66.1. Projects: Chromium desktop and Chromium at 360px, plus WebKit if installed; actual coverage is stated. Uses real local Wrangler with migrated D1 and the destination fixture on `:8788`. Install with `npm run test:e2e:install`. Traces are kept only on failure and are git-ignored.)
- [ ] Main flow from an empty state: create → one row with 0 clicks → Copy is focused and in view → the clipboard holds `http://localhost:8787/<code>` → open in a new tab → the fixture shows the exact path, query and fragment → return → the count reads 1 without a reload → repeat → it reads 2.
- [ ] Invalid input shows the server's message with the input preserved. After every response there is exactly one form and one list, and existing rows are intact.
- [ ] A taken alias shows a 409 message with the input preserved. Fixing the alias then succeeds without a reload.
- [ ] Alias creation works, and the row shows `/<alias>`.
- [ ] An unknown code shows the 404 page, and its home link returns to the workspace.
- [ ] A long URL causes no overflow at 360px. Keyboard-only submission works. A rapid double submit creates exactly one row.
- [ ] A slow create shows the pending control. When a request fails (route aborted), the pending control is restored, an error is shown, no row appears, and a retry succeeds.
- [ ] Returning to the tab after clicking a link elsewhere shows the new count without a reload or focus loss.
- [ ] No page errors or console errors occur in any test.
- [ ] Variant, JS disabled: the POST redirects to `/?created=` with the row marked. Loading `/links` after an error lands on `/` with the form.
- [ ] Variant, reduced motion: no animations run, and the result is the same.
- [ ] Variant, View Transitions removed: the result is the same, applied instantly.

**AI-risk guardrails** (from a pre-build pitfall review; every worker gets these as rules)
- [ ] **Tests can fail.** Before M8, the lead breaks the increment, the `Location` header and the scheme check one at a time; each must turn a test red.
- [ ] **Tests before code.** Lane D commits the validation table as literal fixtures before Lane B writes `normalize_url`. Expected values are never produced by running the code under test. A milestone counts only after the lead sees its suite red, then green.
- [ ] **Small enough to explain.** `src/` stays under about 550 lines (revised from 400: about 185 lines are readable markup in `views.py`) and `client/app.ts` under about 110 logic lines (revised from 80 after the theme toggle, timeout and count refresh). Comments explain why, not what.
- [ ] **No dead code.** `tsc` with `noUnusedLocals`/`noUnusedParameters`, and `ruff check`, both clean.
- [ ] **Escaping beyond the form.** The Open control links to the short URL, and the stored destination is shown as escaped text, never rendered as an `href`; `?created=` selects a row, and with the list unavailable it is shown only as a well-formed code, escaped, under wording that claims no save; the 404 page does not echo the path. Tests send `?created=<script>` and `/<svg onload=x>`.
- [ ] **Cross-site POST rejected.** `POST /links` with a foreign `Origin` (or `Sec-Fetch-Site: cross-site`) returns 403.
- [ ] **Single counter writer.** A grep shows `clicks` is changed only by the one `UPDATE … RETURNING` statement.
- [ ] **Stack rules:** never pass Python `None` to `.bind()` (it becomes JS `undefined`); keep assets `not_found_handling` at its default so slugs reach the Worker; use htmx 2.x docs only (htmx.org, not four.htmx.org); no randomness at import time (snapshots freeze it); `npm run typecheck` (tsc, then pyright strict) is the only type check (esbuild does not type-check).

**Hands-on computer-use pass** (a clean browser session and the mission only; no source, test scripts, DOM inspection, API calls or database edits)
- [ ] The mission, paraphrased: you need a memorable link for a talk. Make one, paste it into a new tab, confirm where it lands, come back and check the count. Make a mistake, hit a taken alias, open a missing link, and recover without help. Redo the main flow at phone width and with the keyboard only. Report where you hesitated.
- [ ] The report lists the browser and viewport, the observed outcomes, and defects with severity. Confirmed defects are fixed, regression-tested where valuable, and retested on the final SHA. If no computer-use surface works, the pass is marked **unverified** and a manual script is provided.

**Impeccable loop**
- [ ] The critique runs on the working flow, and its highest-impact issues are fixed. The fixes are listed in the PR.
- [ ] Polish and audit run on the finished flow at desktop and 360px. Contrast, focus and overflow findings are resolved or listed as limitations.
- [ ] The motion is watched at normal speed, with normal motion, reduced motion and no View Transitions. No clipping, flicker, layout jump or lost focus is seen.

**Cross-model release review** (on a committed candidate SHA; fresh reviewers; the plan audit does not count)
- [ ] Fresh Claude (independent of the implementation) walks the result as an interviewer: design, accessibility, motion, demo flow, docs and code clarity.
- [ ] Codex (gpt-6.3-astra, high effort, read-only) traces the code against the tests: failure paths, D1 concurrency, both launch paths, and tests that could pass despite broken behavior.
- [ ] Neon and Fable each review through a private, free MaxPlayer job (0 sats).
- [ ] Privacy for all reviewers: public repo artifacts at the candidate SHA or a sanitized reproduction with observed outcomes only. No brief, transcripts, local paths or secrets.
- [ ] Each finding is verified against code or behavior. Material fixes are retested, and the delta is rechecked. The reviewed and final SHAs are both recorded, and coverage gaps are labeled.

**Handoff**
- [ ] The README starts with actual start and end times, timezone, active time and breaks (including planning and review). It covers setup with and without Nix, the alias and who benefits from it, verification commands and results, limitations and next steps, and a short **Security notes** section (open redirect by design, what is escaped, no rate limit, cross-site POST rejected). Every "verified" claim names its command and SHA; timings are copied from the bootstrap's own log.
- [ ] The lead gives the human a one-page walkthrough of the four most-asked areas: the redirect statement, `normalize_url`, error retargeting, and the bootstrap.
- [ ] AI_NOTES.md is written. The 90-second demo script follows the challenge's order. The demo is rehearsed once on the final SHA with a fresh `TUCK_STATE` and a warm cache. The bootstrap fails fast with a clear message if the port is taken. The app is left running at `http://localhost:8787`.

## 9. Phase 2: Nostr and Cashu (only after the human's "Start Phase 2" cue)

**Goal.** In an optional paid mode, a **new** custom alias costs 10 test sats, paid with Testnut tokens in the `sat` unit, from the web or from the Nostr bot. Direct POST cannot bypass payment. Random links stay free, existing aliases are preserved, and the default local mode needs no external system. Phase 2 uses branch `phase-2/nostr-cashu` and its own time budget.

**Architecture**
- `wallet/` is a small private Rust service (axum, `cdk`, `cdk-sqlite`) on localhost. The CDK Python wheels are native and are not assumed to work in Pyodide.
- The Worker calls the wallet through a narrow authenticated internal interface (a shared-secret header). There is no public wallet endpoint.
- **Contract.** One versioned JSON Schema generates Python TypedDicts and Rust Serde types with a pinned, dev-only generator, chosen after checking tool support. It defines amounts as integer sats with bounds, stable error codes, pending/settled/failed states, and optional versus nullable fields. `npm run contract:gen` regenerates; `npm run contract:check` fails on drift. Shared valid and invalid fixtures, including a round trip, run in both languages.
- **Identity.** One test-only BIP39 root is supplied at runtime. It seeds CDK through CDK's seed API and derives a separate Nostr key through NIP-06 (`m/44'/1237'/0'/0/0`) using a maintained library. No raw key is used for both roles. Secrets never appear in Git, URLs, logs or reviews.

**Order state machine.** D1 owns order state. Every transition is `UPDATE … WHERE id = ? AND state = ?`. If zero rows change, nothing further happens. A reserved alias is a `links` row with `status = 'reserved'`, so it returns 404 on redirect.

| From → To | Trigger | Owner |
|---|---|---|
| (none) → `reserved` | An alias request. TTL 10 min, at most 1 open reservation per requester, rate limited. | Worker |
| `reserved` → `paying` | A token passes the pre-swap checks (mint, unit, parse, net value after fees) | Worker |
| `reserved` → `expired` | TTL passed. Only from `reserved`, so in-flight orders never expire. | Worker |
| `paying` → `reserved` (rejected) | The mint refuses, or a pre-swap check fails. The response says the token was **not spent**. | Worker, from the wallet's result |
| `paying` → `paid` | The wallet reports settlement for this `order_id` | Worker |
| `paying` → `uncertain` | Timeout or crash during the swap | Worker |
| `uncertain` → `paid` or `reserved` | Reconciliation only: wallet `GET /orders/:id`, with NUT-09 restore if needed | Worker and wallet |
| `paid` → `active` | The alias row's status flips to `active` in the same conditional update | Worker |

**Wallet idempotency and recovery.** The wallet keeps a swap record keyed by `order_id`, which is the idempotency key. It persists the planned outputs and counter range **before** contacting the mint. A repeated call returns the stored result. A lost response is recovered with a NUT-09 restore. A NUT-07 state check alone cannot recover outputs.

**Change delivery.** Change is shown through a high-entropy checkout capability. The capability URL is shown **before** payment, with a warning to save it. The claim is idempotent: it always returns the same change token until NUT-07 reports it spent (then it is purged) or a 7-day TTL ends (then the merchant may sweep it). Change is custodial until claimed, and this is stated in the UI.

**Settlement shape: milestone-0 feasibility gate.** The default is CDK `receive` followed by `send(net − 10)`, with fees counted on both legs. A single split swap is used only if the pinned CDK source exposes a clean one whose change outputs do not collide with the merchant's NUT-13 restore. Every claim is checked against the pinned source and the live Testnut `/v1/info`, keysets and fees. Only the Testnut URL and the `sat` unit are allowed. Other mints are rejected **before any network call**.

**Nostr bot.** Uses a maintained SDK. A signed kind-1 mention that carries the bot's p-tag and the command `shorten <url> [alias]` is accepted. The bot verifies signatures, ignores its own events, dedupes event ids durably across relays and restarts, and backfills from a stored cursor. A random link gets a public reply that makes clear the destination is public. An alias request gets the checkout privately over NIP-17, with an authenticated web claim as the fallback. Checkout capabilities are never published publicly. The bot runs against a local relay with disposable identities first. Public broadcast requires approval.

**Hosting.** Durable wallet state in a container (ephemeral disk, single writer, counter safety) is an **open risk**. Local mode is the reference until durability is proven across a real process or container replacement.

| P# | Observable result | Check |
|---|---|---|
| P0 | Feasibility: a disposable seeded wallet does a real Testnut receive, swap and change, then restores after a restart. The settlement shape is decided from the pinned source. | `cargo test -p wallet --test feasibility` (created in P0), with the result recorded here |
| P1 | The wallet service and contract work. Codegen is committed, and the drift check fails on a stale file. | `npm run contract:check`, after editing the schema without regenerating |
| P2 | The `status` migration and the order state machine are in place. Phase 1 regressions pass. | `npm run test:integration` and the order unit tests |
| P3 | Web checkout, cancellation, expiry, retry and change claim work. Impeccable states exist for checkout and recovery. | `npm run test:e2e -- checkout` |
| P4 | The bot works on a local relay: free link, paid alias over NIP-17, dedupe across restarts. | `npm run test:nostr` (created in P4) |
| P5 | The full review cycle is complete, and the Gate 3 PR is ready. | PR shows evidence separated into mocked, local, live and hosted |

**Payment cases.** A settlement is one receive plus at most one change send.

| Case | Final state | Settlements | Merchant Δ | Payer's token still spendable? | Extra assertion |
|---|---|---|---|---|---|
| Exact | `active` | 1 | +10 | No | Alias redirects and counts |
| Overpaid | `active` | 1 | +10 | No | Claim returns the same change twice. The payer redeems it at Testnut. |
| Underpaid | `reserved` | 0 | 0 | Yes | Message says the token was not spent |
| Invalid (garbled, wrong mint, wrong unit) | `reserved` | 0 | 0 | Yes | No outbound request to a foreign mint |
| Already spent | `reserved` | 0 | 0 | n/a | Clear error |
| Replay after success | `active` (unchanged) | 0 extra | 0 extra | n/a | Same stored result returned |
| Simultaneous (two submits, one order) | `active` | 1 | +10 | Loser: yes | One conditional update wins |
| Mint outage | `reserved` or `uncertain` → reconciled | 0 or 1 | 0 or +10 | Matches the outcome | No double settlement after recovery |
| Crash after the mint accepts, before D1 commits | `uncertain` → `active` | 1 | +10 | No | Change recovered identical through NUT-09 |
| Expiry | `expired` | 0 | 0 | Yes | Alias free again. In-flight orders untouched. |

- [ ] The Phase 1 integration and E2E suites pass unchanged with paid mode off.
- [ ] After a restart, the Nostr pubkey and wallet identity are the same (disposable fixtures).
- [ ] The hands-on agent follows a local bot mention through the private checkout and confirms the alias opens and counts. Bearer values are kept off agent-visible surfaces.

## 10. Plan review log (round 1)

Every reviewer saw the same synthetic candidate plan, with no source, no challenge text and no other reviewer's critique. Spend was 0 sats. Job ids are recorded locally.

| Reviewer | Top findings | What changed |
|---|---|---|
| Claude (lead) | Recording flow needs a second-origin destination; must-haves map to routes and checks; client JS and codegen weight | Added the destination fixture on `:8788`. Alias waits until core checks pass. Client code is real TypeScript with esbuild (human decision at Gate 1). Codegen is deferred to Phase 2. Rendering is escape-by-default. |
| Codex (gpt-6.3-astra, medium, read-only) | Unpinned toolchain; read-only store copy; URL inputs that crash or cannot be redirected; htmx error target; refresh race; dispatch and 405; smoke isolation | Lockfiles with `--locked`/`npm ci`; temp → chmod → atomic cache; `normalize_url` and the failing-input table; `HX-Retarget`/`HX-Reswap`; `hx-sync` (later simplified to a plain list refresh); explicit dispatch, 405 and negative asset tests; harness-owned isolated state. The D1 interop concern was already settled by the probe. |
| Neon (advisor-mp, Gemini 4 Neon; private free MaxPlayer job) | Crash between swap and D1 commit; contradiction between "claim once" and "same on retry"; single-swap change vs NUT-13 restore; Phase 1 overloaded | Orders persisted before the swap plus NUT-09 recovery; idempotent change claim until spent or TTL; receive-then-send default behind a P0 gate. Risks added: container disk, reservation abuse, change encryption key. |
| Fable (fable-mp, Claude Fable 5.2; private free MaxPlayer job) | Success hand-off unspecified; `/links` dual representation; validation on parsed rather than raw input; no Phase 2 state machine; namespace gaps | Absolute URL, focus and live region, `?created=`; `GET /links` 303 with `Vary`; ordered `normalize_url`; the state machine table; reserved Phase 2 names, case-insensitive lookup, `status` column; input attributes. (Count-only refresh and prefetch skip were later simplified; see §8 AI-risk guardrails.) |

**Rejected or deferred**
- Neon's Phase 1 cuts were **rejected**: dropping TypeScript, View Transitions, the Nix launcher, browser variants, the hands-on pass and the three-model review. The human directed that time risk be met with parallel lanes, and the requirements call for these items. The sequencing insight was kept as the protect order.
- Fable's suggestion to rename the column "Visits" was not taken. It stays "Clicks", matching the challenge's wording, and the README defines it.
- Fable's alternative of rejecting non-ASCII URLs was deferred to Q2. The plan encodes them for now.

## 11. Verified facts vs assumptions

**Verified** locally on macOS arm64 with a throwaway probe (workers-py 1.17.10, compatibility date 2026-12-17, `python_workers` flag):
- D1 `UPDATE … RETURNING url` via `.bind(code).first()` returns the row as a Python dict (the SDK wrapper converts it; no `.to_py()` needed). A missing row returns `None`.
- The redirect is a 302 with the exact `Location` (query and fragment preserved) and `Cache-Control: no-store`.
- A HEAD can be handled as a lookup with no increment. An unknown code returns 404. `public/` assets are served before the Worker by default.
- 1 + 20 concurrent + 1 GETs leave exactly 22 clicks. A restart on the same `--persist-to` directory continues at 23.
- `pywrangler d1 migrations apply DB --local --persist-to <dir>` is idempotent. A warm dev start takes about 7 s.
- pywrangler proxies non-`sync` commands to Wrangler and runs `sync` before `dev`.
- Host toolchain: uv 0.11.3, Node 22.23.1, Nix 2.24.10. Current pins: htmx 2.0.11, @playwright/test 1.66.1, wrangler 4.176.0.

**Assumptions (unproven)**
- The flake and `./dev` work on Linux. Cold-start time under Nix is acceptable.
- htmx 2.0.11 `responseHandling`, combined with `HX-Retarget`, behaves as specified. `transition:true` keeps the input and scroll position still.
- `secrets.choice` and IDNA encoding behave normally under Pyodide.
- WebKit can be installed for Playwright on this host.
- A computer-use surface is available for the hands-on pass.
- Phase 2: the pinned CDK's receive/send and split-swap APIs; Testnut availability, keysets and input fees; NUT-09 restore of in-flight outputs; container storage durability; NIP-17 support in the requester's client.

## 12. Open risks (ranked)

1. **Phase 1 time.** The full scope depends on lane parallelism. Any overrun is reported in real time, never hidden.
2. **Nix cold start and Linux** are unverified. A slow first `nix run` would hurt the reviewer's first impression.
3. **Counts include unfurlers and prefetch.** Chat link previews and browser prefetch send a GET and count; the README says so.
4. **The list is global and unbounded** because there are no accounts. That is fine locally but not if deployed.
5. **Phone coverage is emulation.** On a LAN the page is a non-secure context, so phones always get the clipboard fallback.
6. **A double submit without JS** can create two rows, by design.
7. **Phase 2:** CDK settlement shape; Testnut fees and uptime; durability of wallet state when hosted; custodial change until claimed; key management for stored change encryption; reservation squatting (limited by TTL, per-requester cap and rate limit); no fallback if NIP-17 fails beyond the authenticated web claim.

## 13. Questions for the human at Gate 1

1. ~~**Client language.**~~ **Resolved at Gate 1:** real TypeScript, built by pinned esbuild in the bootstrap (output git-ignored).
2. **Non-ASCII URLs.** Encode them (IDNA host, percent-encoded path) as planned, or reject them with a clear message (smaller and stricter)?
3. **Aliases.** Is a 3-character minimum, lowercase only with case-insensitive lookup, right for links read aloud?
4. **Visual direction.** "Folded paper", with a single tangerine/vermilion accent on warm paper. Approve, or name the direction you prefer.
5. **Click definition.** Every GET redirect, including repeats, chat unfurlers and prefetch, but not HEAD, labeled "Clicks". Agree?
6. **Phase 2 price.** Is 10 sats the merchant's **net** amount (payer covers mint fees, as planned) or the **gross** amount the payer sends?

## 14. Notes: password-protected markdown

A note is a markdown text behind a password, shared through a short link. It takes its code from the same generator and namespace as links, with the same optional alias rules, and sits in the same newest-first list. The list never shows a note's content: only its short link, the word "Note" and its view count. The backend lands first; the editor, the note page styling and the list row follow after the design lane merges.

### Routes
| Method | Path | Result | Notes |
|---|---|---|---|
| GET, HEAD | `/notes` | 200, the create form (markdown body, password, optional alias) | Placement and styling are settled in the UI step |
| POST | `/notes` | Success: 303 to `/?created=<code>`. Error: 422 (invalid) or 409 (alias taken or reserved) or 503 (no free code, D1 failed) re-renders the form with the body and alias kept and the password field empty. | htmx responses are specified in the UI step |
| POST | `/notes/preview` | 200 with the rendered HTML fragment; 422 with the size message. Stores nothing. | For the editor's live preview |
| GET, HEAD | `/:code` (a note) | 200, the password form, `Cache-Control: no-store`. HEAD has an empty body. Neither counts. | A link code still answers 302 first, unchanged |
| POST | `/:code` (a note) | Right password: 200 with the rendered note, `no-store`, one view counted. Wrong: 403 with the form and "That password is wrong. N tries left before a 60-second wait." Locked: 429 with `Retry-After` and "Too many wrong passwords. Try again in N seconds." | A link or unknown code: 405 `Allow: GET, HEAD`, as before |

Every POST above goes through the same `cross_site()` check as `POST /links` and gets the same plain-text 403. The password travels only in a POST body: it never appears in a URL, a redirect, a log line or a re-rendered form. A wrong password is 403, not 401: 401 requires a `WWW-Authenticate` challenge, which an HTML form does not have. `notes` joins `RESERVED`, so it can no longer be an alias.

### Validation
| Input | Expected |
|---|---|
| Body empty or only whitespace | 422 "Write something in the note." |
| Body of 20,001 characters (after CRLF becomes LF) | 422 "Keep the note to 20,000 characters or fewer." (20,000 is created) |
| Password of 7 characters | 422 "Use a password of at least 8 characters." (8 is created; spaces count and nothing is trimmed) |
| Alias | Same rules, messages and statuses as links (`parse_alias`) |
| Form body over 244,096 characters (12 per allowed character, plus room for the other fields) | 422 with the size message, refused before parsing |

Browsers submit a textarea's newlines as CRLF, so CRLF becomes LF before the length check and the store. The 20,000-character limit keeps one render well inside the Worker's CPU time (§14 Measurements).

**Password length.** At least 8 characters. Online guessing is capped by the lockout at 5 tries a minute (7,200 a day) per note, and the slow hash is what protects a leaked database. NIST SP 800-63B-4 asks for 15 when a password alone guards an account; a note password is one shared secret, read out or pasted next to the link, so Tuck takes the 8-character floor and accepts passphrases of any length.

### Storage
```sql
-- migrations/0002_notes.sql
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
  is_alias     INTEGER NOT NULL DEFAULT 0,
  created_at   TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
-- One namespace across both tables: a code the other table holds is skipped,
-- so INSERT … ON CONFLICT DO NOTHING RETURNING returns no row, as for a taken code.
CREATE TRIGGER links_code_free BEFORE INSERT ON links
WHEN EXISTS (SELECT 1 FROM notes WHERE code = NEW.code) BEGIN SELECT RAISE(IGNORE); END;
CREATE TRIGGER notes_code_free BEFORE INSERT ON notes
WHEN EXISTS (SELECT 1 FROM links WHERE code = NEW.code) BEGIN SELECT RAISE(IGNORE); END;
```
- Notes get their own table, so the redirect statement and `links.py`'s insert stay byte for byte. D1 runs one statement at a time, so a trigger's check and its insert cannot interleave with another insert.
- Salt and hash are hex text: binding Python `bytes` through the D1 wrapper is untested, and hex compares with `hmac.compare_digest` as is.
- **Views.** `views` changes only in `UPDATE notes SET views = views + 1, failures = 0 WHERE code = ? AND locked_until <= unixepoch() RETURNING body`, run after the password matched. AGENTS.md's single-writer rule covers it, and a source test greps for it as it does for `clicks`.
- **Lockout.** A wrong password runs one bound statement: `failures + 1`, and on the fifth it sets `locked_until = unixepoch() + 60` and resets `failures` to 0. It and the view update both require `locked_until <= unixepoch()`. While locked, a POST is refused before any hashing. A burst of parallel guesses that all passed the first check still meets the lock in the statement that would reveal success, so a burst learns at most 5 answers.
- **The list.** In the UI step `LIST` becomes a `UNION ALL` of both tables ordered by `created_at DESC`, with a kind column; note rows show the short link, "Note" and `views`. Until then a note is created and reachable but not listed _(pending: UI step)_.

### Hashing
PBKDF2-HMAC-SHA256, 100,000 iterations, a 16-byte salt from `secrets.token_bytes`, 32-byte output, compared with `hmac.compare_digest`.
- `hashlib.pbkdf2_hmac` does not exist under Pyodide (no OpenSSL in the Worker), so Tuck calls WebCrypto (`crypto.subtle.deriveBits`) through `from js import crypto`. The output matches CPython's `hashlib` for the same inputs.
- 100,000 is below OWASP's 600,000 for this hash. Each unlock costs Worker CPU, and older workerd releases refused PBKDF2 above 100,000 iterations. The pinned local workerd accepts 600,000; whether production still caps it is _(pending: a deployed check)_. The count is stored per row, so raising it later keeps old notes valid.

### Markdown
markdown-it-py (pinned) on the server, `commonmark` preset with `html` off, the `image` rule off, and a link validator that accepts only `http:`, `https:` and `mailto:` URLs (absolute). The library installs through pywrangler and runs in the Worker.
- Raw HTML is escaped as text. `javascript:`, `data:`, `vbscript:` and relative links render as their literal markdown, including mixed case, entity-encoded and line-split forms. Attributes come only from the renderer (`href`, `title`), escaped.
- Images are off: CSP allows images only from Tuck, and a remote image would tell its host who unlocked the note and when. `![alt](url)` renders as `!` plus a link.
- The renderer's output is the one place HTML enters a page without `h()`; the module wraps it in `Markup` there and nowhere else.

### Measurements (local `pywrangler dev`, macOS arm64, other lanes loading the machine)
| What | Result |
|---|---|
| WebCrypto PBKDF2, 100,000 iterations | 27–118 ms per derive (3 runs) |
| WebCrypto PBKDF2, 600,000 iterations | 239–733 ms per derive (3 runs) |
| markdown-it-py imported inside a request (throwaway probe) | 2,941 ms once |
| Dev start with the import at module top, `a4cbd62` vs `9bb07a8` (2 runs each) | Ready in 3.7–3.9 s vs 3.7–5.7 s; first `GET /` 25–29 ms vs 33–37 ms: no measurable cost |
| `POST /notes/preview`, 20,000 characters, 3 runs each, `a4cbd62` | Open brackets 212–227 ms (the slowest found); paragraphs 55–66 ms; emphasis 42–52 ms; links 33–36 ms; nested quotes or lists 8–11 ms |

### Security notes
- The body is stored in plain text: the password gates the app, not the database. Encrypting the body with a key derived from the password is the next step if a database reader must not see notes.
- The lockout is per note, not per visitor, so anyone can hold a note locked by guessing every minute. There is no IP or account to key on in local mode.
- The note page is `no-store` and carries the same CSP; no script runs on it beyond Tuck's own.

### Markup names for the contract (added in the UI step, through the lead)
`#note-form`, `#body`, `#password`, `#note-error`, `#unlock-form`, `#note`, `.note-body`, `#note-preview`; existing `.button`, `.button-primary`, `.form-error`, `.field`, `.field-label`, `.visually-hidden` and `ERROR_ICON` are reused.

### Checks
- [x] Unit (CPython, real SQLite with the migrations): create, alias, shared namespace in both directions, unlock, wrong password, lockout and expiry, view counting, markdown safety rows, size limits, preview, cross-site refusal. `python -m unittest discover -s tests/unit` on `a4cbd62`: 60 passed (28 of them notes).
- [x] Integration (real Worker): the same flows over HTTP, a PBKDF2 known vector computed by Node's crypto, the 405 for a link code, `notes` reserved, and every Phase 1 test unchanged. `npm run test:integration` on `a4cbd62`: 116 passed.
- [x] The tests can fail: `npm run test:mutations` on `a4cbd62`: all 22 mutations caught, 5 of them in `notes.py`.
- [x] E2E: the existing suite passes unchanged. `npx playwright test` on `a4cbd62`: 216 passed, 8 skipped (WebKit-only skips in the suite), Chromium and WebKit.
- [x] `npm run typecheck` (tsc, pyright strict), `npm run lint` and `npm run check:contract` on `a4cbd62`: clean.

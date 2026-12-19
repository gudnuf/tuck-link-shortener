# Tuck: plan

Tuck turns a long URL into a short link, redirects visitors, counts each redirect and lists every link on one page (`/links`; the home page shows the five newest). It is a calm, single-surface utility: one field, one action, one honest list. The memorable moment is the long URL being tucked into a short link. Phase 1 is the complete standalone challenge: a Python Cloudflare Worker with local D1 and server-rendered HTML enhanced by htmx. Phase 2 is a separate, later extension. It adds paid custom aliases (Cashu test sats via CDK) and a Nostr bot.

**Status:** Phase 1 is built and merged into `main` (`16869e0`); release polish is on `phase-1/polish`. Phase 2 (§9) is not part of the submission; it is in review on the `dev` track (PR #4). Current results are in the [README](README.md#test-it); the checklists below are the acceptance criteria as approved at Gate 1.
**Clock:** times are America/Los_Angeles. Planning started at 13:50 PST in an earlier Codex session. This build session started at 14:30:49 PST. Review waits are recorded separately from active work. Phase 2 never counts toward the one-hour Phase 1 target.

---

## 1. Decisions at a glance

| Decision | Choice | Why |
|---|---|---|
| Runtime | Python Worker via `pywrangler`, local D1 binding `DB` | The challenge prefers Python. A probe ran the critical D1 path end to end (§11). |
| Rendering | Standard-library Python functions plus a small escape-by-default helper, `markup.py` | No template engine or Python dependency. Every interpolation is escaped and every attribute is quoted. |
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
| Out | Accounts, wallet or Nostr code, JSON API, deployment (except the review-only preview, §5), Docker, Rust | Accounts, real funds, public broadcasts or deployment without approval, a rewrite of the web app |
| Never | AI in the product, RMP or native apps, analytics beyond the click count, fake stats or marketing hero | Same |

## 3. Visual direction: "Shorthand"

The direction was set with Impeccable. It replaced the first direction, "Folded paper", after the human found that one too boxy and stacked.

**Rationale.** Tuck is a quick tool used many times a day, so it should read like a steno pad. The page is calm, the one live action is obvious, and the list is easy to scan.
- **Palette.** An eye-ease green ground and blue-black ink in light mode; a green-black ground (`#131715`) and pale green ink (`#e4eddf`) in dark mode.
- **Color roles.** Cobalt marks only the live action: Shorten, then the ticket's Copy link. Red is reserved for errors and the mark's folded corner.

| Token group | Content |
|---|---|
| Type | System UI stack for text, monospace for codes and URLs. No webfonts. Tabular numerals for counts. |
| Color | Ground, ink, muted ink, rule, cobalt action, red error, defined once per theme with `light-dark()`. Errors use text and an icon, never color alone. |
| Shape | One rounded composer line holds the label, the URL field and Shorten. Pills and hairlines replace bordered boxes. |
| Focus | A visible ring on every control, at least 3:1 against the ground. Text fields show it as a flat 2px edge on their own border; in error that edge is 3px in the error red, the only indicator. |
| Motion | The T shakes once on load. Refresh turns its arrow once. All of it is off under reduced motion. |

- **Layout.** A one-line headline sits above the composer: "Long URL", then "Alias, optional" with the host as its prefix (placeholder "random"). The form error has its own slot, the space between the form (under Shorten on a phone) and the list, so it never moves the list; every message fits two lines at 360px. That holds at the default text size. With 0.12em letter spacing (WCAG 1.4.12) or a larger user font size the list may move down, but the message is never clipped; the slot is not grown for them. The list heading reads "Recent links" and holds All links, a link to `/links`, and Refresh as an icon. A row is one link to its ticket (short link, destination, the count as a pointer icon and a number named "Clicks", a chevron) plus an icon Copy button; a phone row is two lines. A host too long for its line loses its start to an ellipsis, so the code stays whole.
- **Ticket.** `GET /links/<code>` shows one link: the short link as text with an Open icon (new tab, counts a click), "Goes to" as escaped text, code, created time, clicks, a black-on-white QR code drawn by the server, Copy link, Share and Save image. The card is a ticket: a dashed fold separates the link from the stub that holds the QR code, with a notch cut at each end, and the card's edge follows each notch's curve. The QR code is a link to the full-size `qr.svg`; with JS a click opens it in a native modal `<dialog>` sized to the screen, and Esc, Close or a click outside return focus to it, with a ring after a key and without one after a pointer. A modified click (new tab, new window) opens the SVG as without JS. The ticket bar has Links only: it goes back when this tab came from a list page, so the list keeps its scroll, and otherwise loads `/`. Save image is a download link to `tuck-<code>.png`, so the code and its download work without JS; a touch screen that can share a file gets the share sheet instead; on a fine pointer a menu adds Copy image (where `ClipboardItem` takes PNG) and Print (the code and short link only).
- **Header and footer.** The header is the brand alone. The footer holds the theme toggle, then the GitHub mark ("Source on GitHub"), at the right edge of the column, both in muted ink that turns to ink on hover and keyboard focus; without JS the mark stands alone there.
- **Signature motion.** None on create: the page changes to the ticket. Count refreshes, redirects and failures never animate. A pressed Refresh turns its arrow once (500 ms). There are no cross-document view transitions, because they broke no-JS form posts.

**Checkable visual goals**
- [ ] All text meets WCAG AA contrast, and the focus ring is at least 3:1. Check: the Impeccable audit plus an axe scan in E2E.
- [ ] The URL field and the Shorten button are visible without scrolling at 360×640 and at 1440×900. Check: Playwright `toBeInViewport`.
- [ ] A 2,000-character URL causes no horizontal overflow at 360px. Check: E2E asserts `scrollWidth <= clientWidth`.
- [ ] Color has one role per hue: cobalt for the live action, red for errors. Check: the Impeccable audit.
- [ ] Controls transition in 140–220 ms, the Refresh arrow turns in 500 ms and logo motion finishes in about a second. Reduced motion disables all three. Check: the reduced-motion E2E finds `document.getAnimations()` empty after a create.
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
public/assets/    # htmx.min.js (2.0.11), app.js (built), tuck.css
public/favicon.svg        # shared with the header
public/llms.txt           # the create and read calls for AI agents
tests/integration/  tests/e2e/  tests/fixtures/destination/   # second-origin page on :8788
playwright.config.ts  README.md  AI_NOTES.md
```

### Frozen UI contract (Lane 0)
Form `#create-form` contains a "Long URL" field `#url` and an optional alias field `#alias` (accessible name "Alias, optional <host>/"), both with `inputmode`, `autocapitalize="none"`, `autocorrect="off"` and `spellcheck="false"`. It also has a "Shorten" button and an error region `#form-error`. The list is `#links`, with rows `#link-<id>`, count cells `[data-count]`, the row's link to `/links/<code>`, and an icon "Copy" control. The ticket is `main.ticket` with `#back`, `#qr-code`, `#save-image`, `#save-menu`, `#copy-image` and `#print`. The polite live region is `#announce`. The input is `type="text"` so the server's messages are the only validation messages.

Lane 0 also commits `tests/fixtures/contract.html`: one static page showing every state (empty, list, copied, pending, error, unavailable, ticket, 404) with a fixed `data-state` vocabulary. Lane C styles against it and clones no server markup into TypeScript. A check fails if CSS or TS uses a class, id or `data-` name absent from that file.

### Routes
| Method | Path | Without `HX-Request` | With `HX-Request` | Notes |
|---|---|---|---|---|
| GET, HEAD | `/` | 200, the form and the five newest links (`ORDER BY created_at DESC, id DESC LIMIT ?`, bound to 5). If the list cannot be read: 503 with `#links` unavailable and the form intact. | GET: 200, the `#links` fragment of the five newest, with `Vary` and `no-store` | |
| GET, HEAD | `/links` (or `/links/`) | 200, the page of every link, newest first (h1 "All links", no form). If the list cannot be read: 503 with `#links` unavailable. | GET: 200, the `#links` fragment of every link, with `Vary` and `no-store` | |
| POST | `/links` | Success: 303 to `/links/<code>?created=1`. Error: 422 (invalid), 409 (taken or reserved) or 503 (no free code, or D1 failed) re-renders the full page with the input preserved. | Success: 200, empty body, `HX-Redirect: /links/<code>?created=1`. 422/409/503 send the form fragment, which replaces the form; a 503 also announces its message out of band in `#announce`. | `htmx.config.responseHandling` swaps 422, 409 and 503, ahead of the defaults. A 422, 409 or 503 that is not Tuck's `#create-form` fragment (the outer handler's plain text, a proxy's HTML page) is not swapped and shows the form's own error. |
| GET, HEAD | `/links/<code>` | 200, the ticket; reading it never counts. `?created=1` adds the "Created" badge and autofocuses the heading. Unknown code: the 404 page. D1 failure: 503. | Same | One trailing slash tolerated, like `/:code` |
| GET, HEAD | `/links/<code>/qr.svg`, `/links/<code>/qr.png` | 200, the QR code for the short URL (segno, black on white, PNG at 16 px a module) with `Cache-Control: public, max-age=31536000, immutable`; never counts. Unknown code: the 404 page. | Same | |
| GET | `/:code` | 302 with `Location: <stored url>` and `Cache-Control: no-store`. Unknown code: designed HTML 404 with a home link. | Same | Prefetch is not special-cased (§4 Clicks) |
| HEAD | `/:code` | Lookup only: 302 or 404, empty body, **no increment** | Same | |
| any other | known path | 405 with `Allow` (`/`: GET, HEAD; `/links`: GET, HEAD, POST; `/links/<code>` and its QR codes, `/:code`: GET, HEAD) | Same | |
| static | `/assets/*`, `/favicon.svg`, `/llms.txt`, `/manifest.webmanifest`, `/apple-touch-icon.png` | Served by Wrangler assets before the Worker runs; `/llms.txt` is `text/plain; charset=utf-8` and `/manifest.webmanifest` is `application/manifest+json`. Their dots keep them out of `CODE_RE`. A missing asset falls through to a 404 because it is multi-segment, and never reaches code lookup. | | |

Dispatch is explicit. `/links/` is treated as `/links` for every method. Known routes are matched first. Then `/:code` matches only a single path segment that, once lowercased and stripped of one trailing slash, matches `^[a-z0-9](?:[a-z0-9-]{1,30}[a-z0-9])\Z` (`\Z`, because `$` also matches before a trailing newline). Anything else is a 404 without a database query.

### Data
```sql
-- migrations/0001_links.sql
CREATE TABLE links (
  id         INTEGER PRIMARY KEY,
  code       TEXT NOT NULL UNIQUE,          -- random codes and aliases share one namespace
  url        TEXT NOT NULL,                 -- normalized, emitted verbatim as Location
  clicks     INTEGER NOT NULL DEFAULT 0,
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
| A 64-octet label, a 254-octet name | 422 "Use a domain name of up to 253 characters, 63 between dots." (63 and 253 are created) |
| `https://999.999.999.999/`, `https://[fe80::1%25eth0]/` | 422 (browsers refuse the host) |
| `https://a.com/?`, `https://a.com/100%`, `https://Bücher.example/` | Created; `Location` round-trips exactly (no dropped `?`, no double encoding), host lowercased and IDNA-encoded |
| 2,049-character URL, empty input | 422 with a specific message |

Every 422 inserts no row and preserves the input. The format rule (`CODE_RE`) and the `RESERVED` set are defined once in `src/links.py` and imported by dispatch, views and tests; nothing restates them.

### Codes and aliases
- **Random codes.** Six characters drawn with `secrets.choice` from the 32-character alphabet `a–z` minus `l` and `o`, plus `2–9`. A UNIQUE conflict or a reserved word triggers a retry, up to 5 attempts. If all attempts fail, the response is 503 with a retry message.
- **Aliases.** Blank means a random code. Otherwise an alias is 3–32 characters of lowercase letters, digits and hyphens, and starts and ends with a letter or digit. The server checks it is ASCII as typed, then lowercases it (lowercasing first would turn the Kelvin sign, U+212A, into `k`). The error names what is wrong, then states the rule (`That alias has a space and “!”. Use 3–32 letters, digits or hyphens.`; at most two characters are named, so the message fits its slot), and the field shows the origin prefix. A taken or reserved alias gets a 409 with the input preserved. Nothing is ever overwritten.
- **Reserved:** `links` and `assets`, the paths routed before any code lookup.
- **Lookup.** The path segment is lowercased, and one trailing slash is tolerated. `/DEMO-DAY` and `/demo-day/` each redirect and count once.
- **Duplicates.** The same destination submitted twice creates two links, which is documented. There is no server-side dedupe.

### Clicks, success hand-off, refresh
- **Click definition.** Every GET redirect counts, including repeat visits and browser prefetch (skipping prefetch would undercount when the prefetched redirect is later used). HEAD, static files and unknown codes do not. Chat unfurlers that send a GET will count, and the README says so. The column is labeled "Clicks".
- **Success hand-off.** A create lands on the new link's ticket, through `HX-Redirect` with htmx or a 303 without JS; both carry `?created=1`, which the page drops from the address with `history.replaceState`. The ticket's heading takes focus (no ring) and reads "Created <short URL>". "Links" goes back with `history.back()` when a list (`/` or `/links`) was the previous page, so it keeps its scroll; otherwise it links to `/`. Rows and tickets copy, share and encode the **absolute** short URL, built from the request origin. While a create is in flight, the form shows a pending control: the button reads "Shortening…", is disabled, the form is `aria-busy` and its fields are read-only (still sent), so a 422 or 409 cannot overwrite an edit made meanwhile; it is restored on failure and when Back restores the page from the bfcache.
- **Without JS.** A control either works fully or is not shown; none asks for JavaScript. Copy, Share, the save menu and the theme toggle are hidden, the QR code links to the full-size SVG, and Save image is one whole pill that downloads the PNG.
- **Clipboard fallback.** If copying fails, the full URL is shown as selected text. This is a first-class path because phones on a LAN address are in a non-secure context.
- **Refresh.** The Refresh control (an icon link to its own page, `/` or `/links`, named by `aria-label`), a 15 s poll while the tab is visible, `visibilitychange` and `pageshow` fetch that page with `HX-Request` and update `#links` in place: counts change without motion (an unchanged count is not rewritten), rows the page lacks are inserted in server order, rows the fresh list no longer has leave (on the home page, those pushed past the five newest; a row holding focus or either end of the selection stays until a later update), and nothing else moves, so focus, scroll and selection stay put even with focus inside the list. Only pages that have `#links` poll. An update is skipped while a create is pending, and its response is discarded if a newer update or a create started meanwhile (a generation counter), so an older response never moves a count back. A poll, `visibilitychange` or `pageshow` update is skipped while another update is in flight, so a server slower than the poll still lands one; an update unanswered after 30 s (two polls) is abandoned, so a hung request cannot stop polling. Refresh and creates supersede. Only a Refresh press that fetched is announced. Back to a page kept in the back-forward cache leaves a half-typed URL in the form; only a page that left with a create clears it. The form uses `hx-sync="this:drop"` and disables its button during a submit, so a rapid double submit creates exactly one row. Without JS, a double submit can create two rows; this is a documented limitation.
- **Failures after a commit.** The insert is the commit point. The response after it reads nothing, so a slow or failed list read cannot hide a saved link. Any page that cannot read the list keeps the form and its input and renders `#links` as `unavailable`. A failed save marks no field invalid: Shorten takes focus, described by `#form-error`, and the htmx response announces the message in `#announce`. Every caught failure logs the step or method and path, the exception type and its traceback frames; never the exception message or its chained causes, which may echo submitted URLs. A response the form does not expect (a 403, a 503 without the form fragment, another 5xx) restores the control and shows "Tuck could not save that link. Try again."

## 5. Launch and reproducibility

| Entry point | Behavior |
|---|---|
| `nix run github:gudnuf/tuck-link-shortener` | The recommended launch after publication. If the repository is private, Nix needs authenticated GitHub access (an `access-tokens` entry or a `git+ssh://` URL). |
| `nix run .` and `nix run /abs/path/to/checkout` (from another directory) | Both are tested before publication. |
| `./dev` | Non-Nix path. Prerequisites: `uv` and Node 22. It runs the same `scripts/bootstrap`. |

- **One bootstrap.** Both entry points run `scripts/bootstrap`: `uv sync --locked` → `npm ci` (pinned Wrangler, TypeScript, esbuild and Playwright test library; **no browser downloads**) → `npm run build` (esbuild, under a second) → `pywrangler d1 migrations apply DB --local --persist-to "$STATE"` (idempotent) → `pywrangler dev --persist-to "$STATE" --port "${TUCK_PORT:-8787}"`.
- **Pinned toolchain.** `uv.lock` and `package-lock.json` are committed. The Nix app provides its own `uv` and `node` from `flake.lock`, plus Python on macOS (on Linux, uv installs its own pinned CPython), independent of the devShell and of anything installed globally. Wrangler arrives through pywrangler and is still pinned in `package.json`.
- **Writable source cache (Nix).** The store source is copied to a temporary directory, made writable with `chmod -R u+rwX`, then atomically renamed to `${XDG_CACHE_HOME:-~/.cache}/tuck/src-<source-hash>`. An interrupted copy is never mistaken for a complete one. A lockfile-hash stamp skips `uv sync` and `npm ci` when nothing changed.
- **State.** Data lives at `${XDG_STATE_HOME:-~/.local/state}/tuck`, outside both the source cache and the store. `TUCK_STATE` overrides it and is normalized to an absolute path before any `cd`. Upgrading the source keeps the data.
- **Shutdown.** Ctrl-C or SIGTERM stops the whole process group. No `workerd` is left orphaned, and the next start reuses the same state.
- **Timing.** Superseded by the docs trim: the README reports no start timings. A warm dev start took about 7 s in the probe (§11); cold starts are unmeasured.
- **Not required in Phase 1:** Docker, Rust, CDK, a wallet, a relay, a mint or cloud credentials. The local app needs no deploy. A review-only preview, `tuck-preview`, is deployed by hand with `--env preview` (`[env.preview]` in `wrangler.toml`, its own D1).

## 6. Execution model: parallel lanes

The lead acts as a meta-agent. It owns PLAN.md, reviews every diff, integrates, runs checks, commits and owns the PRs. It writes no feature code. At most 4 Claude workers run at once, with disjoint write scopes and no nested delegation.

| Lane | Writes | Starts | Hands off |
|---|---|---|---|
| **0 · Contract freeze** (short; the lead reviews it) | `wrangler.toml`, `pyproject.toml`/`uv.lock`, `package.json` with **all** npm scripts as stubs, `tsconfig.json`, migration 0001, `src/entry.py` route stubs, vendored htmx, `tuck.css` token names, the UI contract and `contract.html` in §4 | Right after the Gate 1 merge | M0: the frozen interfaces |
| **A · Launch** | `flake.nix`, `flake.lock`, `dev`, `scripts/bootstrap`, `.gitignore` | After M0 | M1 |
| **B · Core** (sole owner of server, SQL and markup) | `src/**`, `migrations/**` | After M0 | M2–M5, then M7 (alias) |
| **C · Design** | `public/assets/tuck.css`, `client/app.ts`, `public/favicon.svg` | After M0 | M6. Markup changes go to Lane B as requests. |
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
| M2 | Create, redirect and count work. | `npm run test:integration` (suite created in M2–M3) |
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
- [ ] A taken alias returns 409 and leaves the original destination unchanged. A reserved alias (`links`) returns 409.
- [ ] `GET /links` without `HX-Request` returns the page of every link. With the header it returns the `#links` fragment of every link, with `Vary` and `no-store`; `GET /` with the header returns the five newest.
- [ ] A destination of `https://a.com/?q="><script>x</script>` and a reflected alias error both render escaped.
- [ ] After a stop and restart on the same state directory, the count and destination are identical. A second state directory does not contain the code. Reopening the first directory shows its data intact.
- [ ] The same smoke suite passes once through `./dev` and once through `nix run .`.

**Automated browser E2E** (Playwright 1.66.1. Projects: Chromium desktop and Chromium at 360px, plus WebKit if installed; actual coverage is stated. Uses real local Wrangler with migrated D1 and the destination fixture on `:8788`. Install with `npm run test:e2e:install`. Traces are kept only on failure and are git-ignored.)
- [ ] Main flow from an empty state: create → the ticket with 0 clicks and its heading focused → Copy link puts `http://localhost:8787/<code>` on the clipboard → Open shows the fixture's exact path, query and fragment → Links → the row's count reads 1 → the row opens the ticket without the badge → Links returns to the form.
- [ ] Invalid input shows the server's message with the input preserved. After every response there is exactly one form and one list, and existing rows are intact.
- [ ] A taken alias shows a 409 message with the input preserved. Fixing the alias then succeeds without a reload.
- [ ] Alias creation works, and the ticket shows `/<alias>`.
- [ ] An unknown code shows the 404 page, and its home link returns to the workspace.
- [ ] A long URL causes no overflow at 360px. Keyboard-only submission works. A rapid double submit creates exactly one row.
- [ ] A slow create shows the pending control. When a request fails (route aborted), the pending control is restored, an error is shown, no row appears, and a retry succeeds.
- [ ] Returning to the tab after clicking a link elsewhere shows the new count without a reload or focus loss.
- [ ] No page errors or console errors occur in any test.
- [ ] Variant, JS disabled: the POST redirects to `/links/<code>?created=1` with the badge and the heading focused. Loading `/links` after an error answers 200 with the All links page.
- [ ] Variant, reduced motion: no animations run, and the result is the same.
- [ ] Variant, View Transitions removed: the result is the same, applied instantly.

**AI-risk guardrails** (from a pre-build pitfall review; every worker gets these as rules)
- [ ] **Tests can fail.** Before M8, the lead breaks the increment, the `Location` header and the scheme check one at a time; each must turn a test red.
- [ ] **Tests before code.** Lane D commits the validation table as literal fixtures before Lane B writes `normalize_url`. Expected values are never produced by running the code under test. A milestone counts only after the lead sees its suite red, then green.
- [ ] **Small enough to explain.** `src/` stays near 917 lines and `client/app.ts` near 280 logic lines (917 and 281 with the review fixes and the footer tools; 913 and 252 with the all-links page, the QR modal and the GitHub mark; 854 and 232 with the ticket page and the server QR code; revised from 550 and 110 after the alias preview, Share, the QR code, the in-place list update, the Python types and the ticket). Comments explain why, not what.
- [ ] **No dead code.** `tsc` with `noUnusedLocals`/`noUnusedParameters`, and `ruff check`, both clean.
- [ ] **Escaping beyond the form.** The short URL in a row is the link that opens it, and the stored destination is shown as escaped text, never rendered as an `href`, in rows and on the ticket; the 404 page does not echo the path. Tests send `?created=<script>` and `/<svg onload=x>`.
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
- [ ] The README starts with actual start and end times, timezone, active time and breaks (including planning and review). It covers setup with and without Nix, the alias and who benefits from it, verification commands and results, limitations and next steps, and the security points (open redirect by design, what is escaped, no rate limit, cross-site POST rejected). The separate **Security notes** section was superseded by the docs trim: the open redirect and missing rate limit sit in the README's Known limits; escaping and the cross-site 403 are specified in this plan. Every "verified" claim names its command and SHA.
- [ ] The lead gives the human a one-page walkthrough of the four most-asked areas: the redirect statement, `normalize_url`, error retargeting, and the bootstrap.
- [ ] AI_NOTES.md is written. The 90-second demo script follows the challenge's order. The demo is rehearsed once on the final SHA with a fresh `TUCK_STATE` and a warm cache. The bootstrap fails fast with a clear message if the port is taken. The app is left running at `http://localhost:8787`.

## 9. Phase 2: Nostr and Cashu (only after the human's "Start Phase 2" cue)

**Status:** not in the Phase 1 submission and not on `main`. The work is in PR #4 into `dev`, open, with blockers from its review still to fix. The spec below is as approved; nothing in it is verified on `main`.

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

**Verified later in CI** (once listed as assumptions)
- Linux: `nix run` passes create, redirect, count and restart on x86_64 Ubuntu in `nix.yml` (`bfe6f81`), and CI runs the npm scripts on Ubuntu.
- WebKit installs for Playwright; CI runs the WebKit projects (README, Known limits).

**Assumptions (unproven)**
- Cold-start time under Nix is acceptable.
- htmx 2.0.11 `responseHandling`, combined with `HX-Retarget`, behaves as specified. `transition:true` keeps the input and scroll position still.
- `secrets.choice` and IDNA encoding behave normally under Pyodide.
- A computer-use surface is available for the hands-on pass.
- Phase 2: the pinned CDK's receive/send and split-swap APIs; Testnut availability, keysets and input fees; NUT-09 restore of in-flight outputs; container storage durability; NIP-17 support in the requester's client.

## 12. Open risks (ranked)

1. **Phase 1 time.** The full scope depends on lane parallelism. Any overrun is reported in real time, never hidden.
2. **Nix cold start** is unmeasured, and Linux is proven only on x86_64 Ubuntu (§11). A slow first `nix run` would hurt the reviewer's first impression.
3. **Counts include unfurlers and prefetch.** Chat link previews and browser prefetch send a GET and count; the README says so.
4. **The list is global and unbounded** because there are no accounts. That is fine locally but not if deployed.
5. **Phone coverage is emulation.** On a LAN the page is a non-secure context, so phones always get the clipboard fallback.
6. **A double submit without JS** can create two rows, by design.
7. **Phase 2:** CDK settlement shape; Testnut fees and uptime; durability of wallet state when hosted; custodial change until claimed; key management for stored change encryption; reservation squatting (limited by TTL, per-requester cap and rate limit); no fallback if NIP-17 fails beyond the authenticated web claim.

## 13. Gate 1 questions: answers

1. **Client language.** Real TypeScript, built by pinned esbuild in the bootstrap (output git-ignored). Human decision at Gate 1.
2. **Non-ASCII URLs.** Encoded, not rejected. Hosts go through the runtime's WHATWG URL parser and show as punycode (README, Known limits).
3. **Aliases.** 3 to 32 characters, lowercase letters, digits and inner hyphens (`CODE_RE` in `src/links.py`), with case-insensitive lookup.
4. **Visual direction.** "Folded paper" was replaced by "Shorthand" (§3) after the human found it boxy and stacked.
5. **Click definition.** Every GET redirect counts, including repeats, chat unfurlers and prefetch; HEAD does not. Human approved.
6. **Phase 2 price.** Open: whether 10 sats is net or gross of the mint fee.

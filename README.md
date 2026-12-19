# Tuck

Tuck turns a long URL into a short link, redirects visitors with a 302, counts each redirect and lists every link newest first on one page.

## Working time

Times are America/Los_Angeles (PST), 2026-12-18.

| | |
|---|---|
| Planning started | 13:50 (separate Codex session) |
| Build session started | 14:30:49 (Claude Code) |
| Phase 1 finished | _(pending: end time)_ |
| Active time | _(pending: final timing, planning included)_ |
| Breaks and review waits | _(pending: human review waits and reviewer queue time, listed separately)_ |

These figures come from the session logs. **The human author must confirm them before submission.** _(pending: human confirmation)_

Demo video: _(pending: demo video link)_

## Run it

```sh
nix run github:gudnuf/tuck-link-shortener   # recommended
nix run .                                   # from a checkout
./dev                                       # without Nix; needs uv and Node 22
```

All three run the same `scripts/bootstrap`: install the locked toolchain, build the client, apply the D1 migration, then start Wrangler on `http://localhost:8787`. Ctrl-C stops the whole process group.

_(pending: each entry point verified on the release SHA)_

| Setting | Default | Notes |
|---|---|---|
| `TUCK_STATE` | `${XDG_STATE_HOME:-~/.local/state}/tuck` | Local D1 data. Lives outside the source cache, so upgrading keeps your links. |
| `TUCK_PORT` | `8787` | The bootstrap exits with a message if the port is taken. |

To start from an empty database, stop the server and delete the state directory, or point `TUCK_STATE` at a new one:

```sh
rm -rf "${XDG_STATE_HOME:-$HOME/.local/state}/tuck"
TUCK_STATE=/tmp/tuck-fresh ./dev
```

Cold and warm start times: _(pending: measured per entry point from the bootstrap log)_

### Tests and checks

```sh
npm run test:integration                         # HTTP suite against real Wrangler + local D1
npm run test:e2e:install && npm run test:e2e     # Playwright, includes axe (browsers download once)
npm run typecheck                                # tsc --noEmit, the only type check
npm run lint                                     # ruff check src
npm run check:contract                           # CSS/TS names exist in the UI contract
```

CI (`.github/workflows/ci.yml`) runs all of these on every push and pull request: lint, typecheck, build and contract check in one job, integration and Playwright (Chromium) in another. Actions are pinned to commit SHAs, permissions are read-only, and there are no secrets or deploy steps.

### Preview deploy

```sh
uv run pywrangler deploy --env preview   # from a clean checkout at a pushed SHA
```

`[env.preview]` in `wrangler.toml` deploys a separate Worker, `tuck-preview`, on a Cloudflare-hosted subdomain with its own remote D1. Local dev and the tests never touch it, and CI does not deploy. The preview is an open redirector with no rate limit and no access control: it exists for review only.

Preview URL: _(pending: preview URL, owner decision)_

### Paid mode (Phase 2, Testnut only)

```sh
npm run dev:paid                  # wallet service + Tuck with PAID_MODE=on
scripts/paid-dev --bot            # also a local nostr-rs-relay and the Nostr bot
nix develop -c npm run test:paid-live   # opt-in live E2E against Testnut
nix develop -c npm run test:nostr       # bot on a local relay; pays a DM checkout on Testnut
```

`scripts/paid-dev` keeps state in `TUCK_PAID_STATE` (default `state/paid`, git-ignored). It creates the test mnemonic there once, with mode 0600, and generates fresh bearer secrets on every run. Secrets reach the processes through the environment or a 0600 env file. They are never printed and never passed as arguments. Ports are `TUCK_PORT` (8787), `TUCK_WALLET_PORT` (8790) and `TUCK_RELAY_PORT` (7777). Ctrl-C stops every process group.

## What it does

- Paste a long URL and get a short link such as `http://localhost:8787/k7m2qx`.
- Visiting the short link redirects (302) to the stored URL and adds one click.
- One page lists every link, newest first, with its click count, Copy and Open.
- The list polls every 15 s while the tab is visible and has a Refresh button. New rows appear and counts update in place without moving focus.
- Links and counts persist in local D1 across restarts.
- The server validates input and shows a message that states the rule, with your input kept and focus on the field at fault (URL or alias).
- Unknown codes get a designed 404 page with a way home.
- Every state is designed: empty, pending, just created, error, copied, offline refresh, 404.
- Light and dark themes, an About popover and a footer link to the source.

_(pending: each item above confirmed by the suites at the release SHA)_

**Addition: optional custom alias.** Type `demo-day` and the link becomes `/demo-day`. It helps anyone who shares a link out loud or on a slide, where `/k7m2qx` is hard to say and hard to copy from a screen. I chose it because it is small, it fits the one-field workflow, and it exercises the parts reviewers probe: validation, a shared namespace with random codes, and a conflict path (409 for a taken or reserved alias; nothing is ever overwritten). Aliases are 3 to 32 lowercase letters, digits or hyphens, and lookup is case-insensitive.

## Decisions and tradeoffs

- **Python Worker with local D1.** Python was the preferred language. Before committing, a throwaway probe ran the risky path (Python to D1 under Pyodide) end to end.
- **One statement per redirect:** `UPDATE links SET clicks = clicks + 1 WHERE code = ? RETURNING url`. D1 does the increment and the lookup atomically, so concurrent clicks cannot lose updates and the redirect cannot disagree with the count. No other code writes `clicks`.
- **302 with `Cache-Control: no-store`, never 301.** Browsers cache a 301, so repeat visits would skip the Worker and go uncounted.
- **Server-rendered HTML plus htmx 2.0.11, vendored.** Every route works as a plain form post and link without JavaScript; htmx swaps fragments of the same routes when it is available. There are no JSON routes and no CDN. Copy needs the clipboard, so it is hidden without JavaScript.
- **htmx where declarative, TypeScript where coordinating.** Requests, swaps and the created row's `autofocus` are `hx-` attributes. Theme, the 10 s timeout, 503 handling, pending state and the live list update are strict TypeScript in `client/app.ts`. The rule is in [AGENTS.md](AGENTS.md).
- **Real TypeScript, bundled by esbuild.** `client/app.ts` is checked by `tsc --noEmit`. I picked esbuild over Vite because it is one build command and does not start a second dev server next to Wrangler. The built file is git-ignored and produced by the bootstrap.
- **Polling, not websockets.** A Worker needs a Durable Object as the broadcast hub for websockets. That is more to run and explain than a local single-user tool needs.
- **Click definition.** Every GET of a short link counts: repeat visits, browser prefetch and chat unfurlers included. HEAD, static files and unknown codes do not count. Filtering bots by User-Agent is guesswork, and skipping prefetch undercounts when the prefetched redirect is used.
- **Non-ASCII URLs are encoded.** The host is IDNA-encoded and the rest percent-encoded, so `https://example.com/你好` stores as `https://example.com/%E4%BD%A0%E5%A5%BD` and `Location` stays ASCII.
- **Open goes to the short URL.** Opening a link from the list counts a click, as a visitor would. Stored destinations appear as escaped text and are never rendered as an `href`.
- **Visual direction "Shorthand"** (steno-pad green, cobalt only on the live action, one row grid at every width). It replaced the first "Folded paper" look, which the human found boxy. See [PLAN.md §3](PLAN.md#3-visual-direction-shorthand).

## Verification

Results below cite a command and a SHA. Anything without both is unverified.

| Layer | What it checks | How | Result |
|---|---|---|---|
| Integration | Create, 302 with exact `Location`, 1 + 20 concurrent + 1 GETs = 22 clicks, HEAD and unknown codes don't count, every validation-table row, 404/405, alias 409, reserved aliases, escaping, cross-site POST 403, D1 failure 503, persistence across restart | `npm run test:integration` | _(pending: final test counts at the release SHA)_ |
| Browser E2E | Main flow from empty state through copy, open and count, errors with input kept and focus on the field, alias, 404, 360px overflow, keyboard only, double submit, pending and failure recovery, live updates, themes, no console errors; variants with JS off and reduced motion | `npm run test:e2e` (projects `chromium-desktop`, `chromium-360`; `webkit-desktop` only if WebKit is installed) | _(pending: final test counts and browsers that ran at the release SHA)_ |
| Accessibility | WCAG 2.1 AA with axe on the empty page, the list, the error state and the 404, light and dark | `tests/e2e/a11y.spec.ts`, added in `05e3403` | _(pending: result at the release SHA)_ |
| Tests can fail | 15 hand-made mutations: counter +0 and +2, `Location` fragment, query and fixed value, `javascript:` and `ftp:` schemes, HEAD counting, escaping, cross-site check, alias upsert, self-loop, `RESERVED`, `responseHandling` in `app.ts`, `no-store` | each mutation applied alone at `05e3403`, suites rerun | 14 of 15 red at first; removing `links` from `RESERVED` stayed green. Closed test-first in `c1ba66a`; all 15 red after it. |
| Double submit | A rapid double click creates exactly one row | E2E test "a rapid double submit creates exactly one row", repeated | 80/80 at `a90d396` (74/80 before the fix) |
| Performance | Lighthouse 13.9.0, mobile and desktop, both themes | home and 404 pages at `05e3403` | Home 100/100/100/100 (Perf/A11y/BP/SEO), CLS 0, no webfonts. 404 page BP 96, SEO 90 because it correctly returns status 404. |
| Types and lint | Strict TS, no unused code; ruff clean | `npm run typecheck`, `npm run lint` | _(pending: result at the release SHA)_ |
| CI | All of the above except Lighthouse and break-it | `.github/workflows/ci.yml` | _(pending: CI run at the release SHA)_ |
| Hands-on agent pass | A computer-use agent with no source access makes a link for a talk, follows it, checks the count, makes mistakes and recovers, at phone width and keyboard only | clean browser session at `05e3403` | No blockers. 13 findings; fixes merged in `bc3112a`. Declined: Unicode IDN hosts (see limitations). |
| Release review | Fresh reviewers (Claude, Codex gpt-6.3-astra, Neon, Fable) check the committed candidate | public artifacts only | _(pending: release-review results, reviewed and final SHAs)_ |
| Simplification | `/simplify` and a code-simplifier pass, every suite green | `wc -l src/*.py`: 550 at `27195b9` | _(pending: simplification line counts after the pass)_ |

The validation table was committed as literal fixtures (`33f63c9`) before `normalize_url` existed.

**Pre-build probe (throwaway code, not the shipped app).** On macOS arm64 with workers-py 1.17.10 and compatibility date 2026-12-17, a probe Worker showed:

- `UPDATE … RETURNING url` through `.bind(code).first()` returns the row, or `None` for a missing code.
- 1 + 20 concurrent + 1 GETs left exactly 22 clicks; a restart on the same state directory continued at 23.
- HEAD can be served as a lookup with no increment; `public/` assets are served before the Worker.
- `d1 migrations apply --local` is idempotent; a warm dev start took about 7 s.

## Security notes

- Tuck is an open redirect by design: it sends visitors to any http or https URL someone stored. There is no allowlist or reputation check.
  - An allowlist would be a host list checked in `normalize_url` with a new 422 message: small to add, and it turns Tuck into an internal shortener that only reaches approved sites.
  - A reputation check would look up each destination in a threat feed (Google Safe Browsing, URLhaus) when it is created, and again on redirect because a site can turn bad later. It blocks known phishing and malware, but it adds an API key, a network call on create, a cache table, a choice of failing open or closed when the feed is down, and a warning page in place of the 302 for flagged links. It also sends every stored URL to a third party, and the demo stops working offline.
- Only `http` and `https` are accepted. URLs with credentials (`user:pass@`) and URLs that point back at Tuck itself (including IPv4-mapped loopback) are rejected.
- Aliases that collide with routes (`links`, `assets`, `checkout`, any case) return 409.
- All HTML goes through an escape-by-default helper. `?created=` only selects a row and the 404 page never echoes the path.
- `POST /links` from a foreign `Origin` (or `Sec-Fetch-Site: cross-site`) returns 403.
- There is no rate limiting and no authentication; anyone who can reach the server can create links. This applies to the preview deploy too.

_(pending: each line confirmed by a named test at the release SHA)_

## Known limitations and UI gaps

- Counts include chat unfurlers and browser prefetch (see the click definition).
- The list is global and unbounded because there are no accounts. Fine on localhost, wrong for a public deployment.
- IDN hosts are shown as punycode (`xn--…`) on purpose. Showing Unicode would let a look-alike host pass for a real one (homograph spoofing).
- Without JavaScript, focus after creating lands on Open (Copy is hidden). That fallback relies on the first `[autofocus]` element winning and is verified in Chromium only.
- No testing yet with a real screen reader, in Firefox or Safari, or on a real phone. Phone layouts are tested in Chromium emulation at 360px. Over a LAN address the page is a non-secure context, so phones get the clipboard fallback (the URL shown selected).
- Without JavaScript, a fast double submit can create two rows. The fix in `a90d396` is client-side.
- Submitting the same destination twice creates two links; there is no dedupe.
- On x86_64-darwin the flake uses the nixpkgs 26.05 release (26.11 dropped Intel Macs), whose security support ends at the end of 2026.
- The Nix launch and `./dev` have not been tried on a Linux desktop; CI covers the npm scripts on Ubuntu. _(pending: Linux run, or stays a limitation)_

## With more time

- Per-user lists, which needs accounts or at least a session.
- Rate limiting and a destination reputation check before any public deployment.
- Separate counts for humans, prefetch and unfurlers, if the click definition needs it.
- Pagination or search once the list grows past one screen.
- Screen reader, Firefox, Safari and real-phone passes.
- A Linux CI run of both launch paths.

## Assumptions

- A click is a GET redirect, as defined above. The column says "Clicks".
- One global list is acceptable for a local, single-user tool.
- A 3-character minimum and lowercase, case-insensitive aliases suit links read aloud.
- Non-ASCII URLs should be accepted and encoded rather than rejected.
- Local D1 is the product; the preview deploy is for review only.

See [AI_NOTES.md](AI_NOTES.md) for how AI tools were used. Agents start with [AGENTS.md](AGENTS.md); the approved plan is [PLAN.md](PLAN.md).

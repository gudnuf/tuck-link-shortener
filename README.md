# Tuck

Tuck turns a long URL into a short link, redirects visitors with a 302, counts each redirect and lists every link newest first on one page. It runs as a Python Cloudflare Worker on local D1. The addition is an optional custom alias (`/demo-day` instead of `/k7m2qx`) for links people read aloud or copy from a slide.

Working time: _(pending: final timing, confirmed by the human author)_. Demo video: _(pending: demo video link)_.

## Run it

```sh
nix run github:gudnuf/tuck-link-shortener   # with Nix
./dev                                       # without Nix: needs uv and Node 22+
```

Both run `scripts/bootstrap`: install the locked toolchain, build the client, apply the D1 migration and serve `http://localhost:8787`. Data lives in `TUCK_STATE` (default `~/.local/state/tuck`), so restarts keep your links. `TUCK_PORT` changes the port.

The same steps by hand:

```sh
uv sync --locked && npm ci && npm run build
uv run pywrangler d1 migrations apply DB --local --persist-to ./state
uv run pywrangler dev --persist-to ./state --port 8787
```

### Paid mode (Phase 2, Testnut only)

```sh
npm run dev:paid                  # wallet service + Tuck with PAID_MODE=on
scripts/paid-dev --bot            # also a local nostr-rs-relay and the Nostr bot
nix develop -c npm run test:paid-live   # opt-in live E2E against Testnut
nix develop -c npm run test:nostr       # bot on a local relay; pays a DM checkout on Testnut
nix develop -c cargo test               # Rust workspace, offline
nix develop -c cargo test -- --ignored  # opt-in: the wallet tests that call Testnut
```

`scripts/paid-dev` keeps state in `TUCK_PAID_STATE` (default `state/paid`, git-ignored). It creates the test mnemonic there once, with mode 0600, and generates fresh bearer secrets on every run. Secrets reach the processes through the environment or a 0600 env file. They are never printed and never passed as arguments. Ports are `TUCK_PORT` (8787), `TUCK_WALLET_PORT` (8790) and `TUCK_RELAY_PORT` (7777). Ctrl-C stops every process group.

## Test it

```sh
npm run test:integration                       # HTTP suite against real Wrangler + local D1
npm run test:e2e:install && npm run test:e2e   # Playwright (Chromium), includes axe
npm run typecheck && npm run lint && npm run check:contract
```

At `cbce183` (Chromium only): integration 106/106, E2E 112/112, typecheck 0 errors, lint and contract check clean. CI at the release SHA: _(pending: CI run)_

CI (`.github/workflows/ci.yml`) runs all of these on every push, with pinned actions, read-only permissions and no deploy step.

## Decisions

- **Python Worker + local D1.** Python was the preferred language; a throwaway probe ran Python to D1 under Pyodide end to end before any feature code.
- **One statement per redirect:** `UPDATE links SET clicks = clicks + 1 WHERE code = ? RETURNING url`. The increment and lookup are atomic, so concurrent clicks never lose updates. Tests send 1 + 20 concurrent + 1 GETs and expect exactly 22.
- **302 with `Cache-Control: no-store`, never 301.** A cached 301 skips the Worker, so repeat visits would go uncounted.
- **Server-rendered HTML; htmx where declarative, strict TypeScript where coordinating.** Requests and swaps are `hx-` attributes; theme, timeouts, 503 handling and the 15 s live poll are typed code in `client/app.ts`. No JSON routes, no CDN.
- **Works without JavaScript.** Every route is a plain form post or link; htmx swaps fragments of the same routes. Copy is hidden without JS.
- **URL validation on the server.** Only `http`/`https`, no credentials, and no links back to Tuck itself (any port, loopback address or `*.localhost` name). Hosts are canonicalized by the runtime's WHATWG URL parser, so `faß` stays distinct from `fass`. Errors state the rule and keep the input.
- **Security headers.** A CSP with no inline scripts and `frame-ancestors 'none'`, `nosniff`, and `Referrer-Policy: strict-origin-when-cross-origin` (`no-referrer` makes the no-JS form send `Origin: null`, which the cross-site check refuses). Cross-site `POST /links` returns 403. All HTML goes through an escape-by-default helper.
- **What counts as a click.** Every GET of a short link, including prefetch and chat unfurlers; HEAD and unknown codes do not. Filtering bots by User-Agent is guesswork.
- **Polling over websockets.** Websockets on Workers need a Durable Object as the hub; a local single-user tool does not.

The full spec, routes and validation table are in [PLAN.md](PLAN.md).

## Known limits

- No WebKit, Firefox, real-phone or screen-reader run. E2E runs in Chromium (desktop and 360px); a WebKit project runs only where WebKit is installed.
- Open redirect by design: any http(s) destination, no allowlist or reputation check, no rate limit, no auth. This includes the preview deploy, which is for review only and is shared with reviewers directly.
- One global list with no accounts or pagination, because the challenge asks for a page showing every link. Deployed, that exposes every destination to every visitor. Next step: a signed, HTTP-only session cookie, an owner hash on each link, and the list scoped to its owner.
- Counts include prefetch and chat unfurlers.
- Without JS, a fast double submit can create two rows; the fix is client-side.
- IDN hosts show as punycode on purpose, to defeat look-alike hosts.
- The Nix launch and `./dev` have not been tried on a Linux desktop; CI covers the npm scripts on Ubuntu.
- Paid mode runs only locally. The wallet listens on loopback only (`wallet/src/main.rs`), so a deployed Worker cannot reach it, and deployed builds keep `PAID_MODE` off. Where the wallet would run when deployed is open ([PLAN.md](PLAN.md) §9, Hosting).

How AI was used: [AI_NOTES.md](AI_NOTES.md). Agents start with [AGENTS.md](AGENTS.md).

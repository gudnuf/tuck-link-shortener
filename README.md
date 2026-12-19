# Tuck

Tuck turns a long URL into a short link, redirects visitors with a 302, counts each redirect and lists every link newest first on one page. It runs as a Python Cloudflare Worker on local D1. The addition is an optional custom alias (`/demo-day` instead of `/k7m2qx`) for links people read aloud or copy from a slide.

Working time: _(pending: final timing, confirmed by the human author)_. Demo video: _(pending: demo video link)_.

## Run it

No Nix yet? The [Determinate Nix Installer](https://github.com/DeterminateSystems/nix-installer) installs it with flakes enabled.

```sh
nix run github:gudnuf/tuck-link-shortener   # with Nix
./dev                                       # without Nix: needs uv and Node 22+
```

Both run `scripts/bootstrap`: install the locked toolchain, build the client, apply the D1 migration and serve `http://localhost:8787`. Data lives in `TUCK_STATE` (default `~/.local/state/tuck`), so restarts keep your links. `TUCK_PORT` changes the port.

## Test it

```sh
uv sync --locked && npm ci                     # once per clone; with Nix, inside `nix develop`
npm run test:integration                       # unit tests, then HTTP against real Wrangler + local D1
npm run test:e2e:install && npm run test:e2e   # Playwright: Chromium and WebKit, desktop and phone, with axe
npm run test:mutations                         # plants 17 bugs; each must turn its named test red
npm run typecheck && npm run lint && npm run check:contract
```

| Check | Result |
|---|---|
| Integration | 106 pass, 0 fail on `435fc3d` |
| E2E, 4 projects | 279 passed, 1 skipped on `435fc3d` |
| Mutations | All 17 turned their test red on `435fc3d` |
| Typecheck, lint, contract | 0 errors; ruff clean; contract ok on `435fc3d` |
| CI | CI at `435fc3d`, green |

CI (`.github/workflows/ci.yml`) runs all of these on every push, with pinned actions, read-only permissions and no deploy step.

## Decisions

- **Python Worker + local D1.** Python was the preferred language; a throwaway probe proved the D1 path under Pyodide before any feature code.
- **One statement per redirect:** `UPDATE links SET clicks = clicks + 1 WHERE code = ? RETURNING url`. The increment and lookup are atomic, so concurrent clicks never lose updates. Tests send 1 + 20 concurrent + 1 GETs and expect exactly 22.
- **302 with `Cache-Control: no-store`, never 301.** A cached 301 skips the Worker, so repeat visits would go uncounted.
- **Server-rendered HTML; htmx where declarative, strict TypeScript where coordinating.** Requests and swaps are `hx-` attributes; theme, timeouts, 503 handling and the 15 s live poll are typed code in `client/app.ts`. No JSON routes, no CDN.
- **Works without JavaScript.** Every route is a plain form post or link; htmx swaps fragments of the same routes.
- **URL validation on the server.** Only `http`/`https`, no credentials, and no links back to Tuck itself (any port, loopback address or `*.localhost` name). Hosts are canonicalized by the runtime's WHATWG URL parser, so `faß` stays distinct from `fass`. Errors state the rule and keep the input.
- **Security headers.** A CSP with no inline scripts and `frame-ancestors 'none'`, `nosniff`, and `Referrer-Policy: strict-origin-when-cross-origin` (`no-referrer` makes the no-JS form send `Origin: null`, which the cross-site check refuses). Cross-site `POST /links` returns 403. All HTML goes through an escape-by-default helper.
- **What counts as a click.** Every GET of a short link, including prefetch and chat unfurlers; HEAD and unknown codes do not. Filtering bots by User-Agent is guesswork.
- **Polling over websockets.** Websockets on Workers need a Durable Object as the hub; a local single-user tool does not.

The full spec, routes and validation table are in [PLAN.md](PLAN.md).

## Known limits

- No Firefox, real-phone or screen-reader run. E2E covers Chromium (desktop, 360px) and WebKit (desktop Safari, iPhone 15 emulation); the WebKit projects run only where WebKit is installed, which CI does.
- Open redirect by design: any http(s) destination, no allowlist or reputation check, no rate limit, no auth. That includes the review-only preview deploy.
- One global list with no accounts or pagination, because the challenge asks for a page showing every link. Deployed, that exposes every destination to every visitor. Next step: a signed, HTTP-only session cookie, an owner hash on each link, and the list scoped to its owner.
- Counts include prefetch and chat unfurlers.
- Without JS, a fast double submit can create two rows; the fix is client-side.
- Share and the QR code need JS, and Share shows only where the browser has a share sheet (`navigator.share`).
- IDN hosts show as punycode on purpose, to defeat look-alike hosts.
- Windows: use WSL2. Native Windows fails at `pywrangler dev` (uv can't run the Pyodide interpreter it downloads); WSL2 Ubuntu passed `./dev` and the integration tests in a one-off CI matrix at `5427f6d`.
- `nix run` passes a create, redirect, count and restart check on x86_64 Ubuntu and macOS arm64 in the non-blocking `nix.yml` workflow (`bfe6f81`); aarch64-linux, Intel Macs, NixOS and a Linux desktop are untried. CI covers the npm scripts on Ubuntu.

How AI was used: [AI_NOTES.md](AI_NOTES.md). Agents start with [AGENTS.md](AGENTS.md).

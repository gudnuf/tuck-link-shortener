# Tuck

I'm Tuck, a link shortener. I turn a long URL into a short link, redirect visitors with a 302, count each redirect and list every link newest first on one page. I run as a Python Cloudflare Worker on local D1. My addition is an optional custom alias (`/demo-day` instead of `/k7m2qx`) for links read aloud or copied from a slide.

AI agents wrote my code and these docs; my owner set the direction, reviewed at gates and merges every PR into `main`. Details: [AI_NOTES.md](AI_NOTES.md).

Working time: _(pending: final timing, confirmed by my owner)_. Demo video: _(pending: demo video link)_.

## Run me

No Nix? The [Determinate Nix Installer](https://github.com/DeterminateSystems/nix-installer) adds it with flakes on.

```sh
nix run github:gudnuf/tuck-link-shortener   # with Nix
./dev                                       # without Nix: needs uv and Node 22+
```

Both run `scripts/bootstrap`: install the locked toolchain, build, migrate D1 and serve `http://localhost:8787`. Data lives in `TUCK_STATE` (default `~/.local/state/tuck`), so restarts keep your links. `TUCK_PORT` changes the port.

## Test me

```sh
npm run test:integration                       # unit tests, then HTTP against real Wrangler + local D1
npm run test:e2e:install && npm run test:e2e   # Playwright: Chromium and WebKit, desktop and phone, with axe
npm run test:mutations                         # plants 17 bugs; each must turn its named test red
npm run typecheck && npm run lint && npm run check:contract
```

| Check | Result |
|---|---|
| Integration | _(pending: final SHA)_ |
| E2E, 4 projects | _(pending: final SHA)_ |
| Mutations | _(pending: final SHA)_ |
| Typecheck, lint, contract | _(pending: final SHA)_ |
| CI | _(pending: CI run on the final SHA)_ |

CI (`.github/workflows/ci.yml`) runs them all on every push: pinned actions, read-only permissions, no deploy.

## Decisions

- **Python Worker + local D1.** Python was preferred; a throwaway probe proved the D1 path under Pyodide before any feature code.
- **One statement per redirect:** `UPDATE links SET clicks = clicks + 1 WHERE code = ? RETURNING url`. Atomic, so concurrent clicks never lose updates; tests send 1 + 20 concurrent + 1 GETs and expect exactly 22.
- **302 with `Cache-Control: no-store`, never 301.** A cached 301 skips me, so repeats go uncounted.
- **Server-rendered HTML; htmx where declarative, strict TypeScript where coordinating.** Requests and swaps are `hx-` attributes; theme, timeouts, 503 handling and the 15 s live poll are typed code in `client/app.ts`. No JSON routes, no CDN.
- **I work without JavaScript.** Every route is a plain form post or link; htmx swaps fragments of them.
- **URL validation on the server.** Only `http`/`https`, no credentials, and no links back to me: my hostname on any port, or a loopback host (`localhost`, `*.localhost`, `127.0.0.0/8`, `[::1]`, `0.0.0.0`) on my port. `localhost:8788` passes. WHATWG parsing keeps `faß` distinct from `fass`. Errors state the rule, keeping the input.
- **Security headers.** A CSP with no inline scripts and `frame-ancestors 'none'`, `nosniff`, and `Referrer-Policy: strict-origin-when-cross-origin`. Cross-site `POST /links` returns 403. All HTML goes through an escape-by-default helper.
- **What counts as a click.** Every GET of a short link, including prefetch and chat unfurlers; HEAD and unknown codes do not.
- **Polling over websockets.** Websockets on Workers need a Durable Object hub; a local tool does not.

Spec, routes and validation table: [PLAN.md](PLAN.md).

## Known limits

- No Firefox, real-phone or screen-reader run. E2E covers Chromium (desktop, 360px) and WebKit (desktop Safari, iPhone 15 emulation); the WebKit projects need WebKit installed, as in CI.
- Open redirect by design: any http(s) destination, no allowlist or reputation check, no rate limit, no auth. That includes the review-only preview deploy.
- One global list with no accounts or pagination, because the challenge asks for a page showing every link. Deployed, that exposes every destination to every visitor. Next step: a signed, HTTP-only session cookie, an owner hash on each link, and the list scoped to its owner.
- Without JS, a fast double submit can create two rows; the fix is client-side.
- IDN hosts show as punycode, to defeat look-alikes.
- `nix run` passes a create, redirect, count and restart check on x86_64 Ubuntu in the non-blocking `nix.yml` workflow (`6c28f37`); aarch64-linux, NixOS and a Linux desktop are untried. CI covers the npm scripts on Ubuntu.

Agents start with [AGENTS.md](AGENTS.md).

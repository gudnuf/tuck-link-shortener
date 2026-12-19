# Tuck

I'm Tuck, a link shortener. I turn a long URL into a short link, redirect with a 302, count each redirect and list every link newest first on one page. I run as a Python Cloudflare Worker on local D1. My addition: an optional custom alias (`/demo-day`, not `/k7m2qx`) for links read aloud or copied from a slide.

AI agents wrote my code and docs; my owner set direction, reviewed at gates and merges every PR into `main`. Details: [AI_NOTES.md](AI_NOTES.md).

Working time: _(pending: final timing, confirmed by my owner)_. Demo video: _(pending: demo video link)_.

## Run me

No Nix? The [Determinate Nix Installer](https://github.com/DeterminateSystems/nix-installer) adds it with flakes on.

```sh
nix run github:gudnuf/tuck-link-shortener   # with Nix
./dev                                       # without Nix: needs uv and Node 22+
```

Both run `scripts/bootstrap`: locked toolchain, build, D1 migration, then `http://localhost:8787`. `TUCK_STATE` (default `~/.local/state/tuck`) keeps links across restarts; `TUCK_PORT` sets the port.

## Test me

```sh
uv sync --locked && npm ci                     # once per clone; with Nix, inside `nix develop`
npm run test:integration                       # unit tests, then HTTP against real Wrangler + local D1
npm run test:e2e:install && npm run test:e2e   # Playwright, with axe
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

CI (`.github/workflows/ci.yml`) runs everything on every push: pinned actions, read-only permissions, no deploy.

## Decisions

- **Python Worker + local D1.** Python was preferred; a throwaway probe proved D1 under Pyodide before feature code.
- **One statement per redirect:** `UPDATE links SET clicks = clicks + 1 WHERE code = ? RETURNING url`. Atomic: concurrent clicks never lose updates; 1 + 20 concurrent + 1 GETs leave exactly 22.
- **302 with `Cache-Control: no-store`, never 301.** A cached 301 skips me, so repeats go uncounted.
- **Server-rendered HTML; htmx where declarative, strict TypeScript where coordinating.** Theme, timeouts, 503 handling and the 15 s poll are typed code in `client/app.ts`. No JSON routes, no CDN.
- **I work without JavaScript.** Every route is a plain form post or link; htmx swaps fragments.
- **URL validation on the server.** Only `http`/`https`, no credentials, and no links back to me: my hostname on any port, or a loopback host (`localhost`, `*.localhost`, `127.0.0.0/8`, `[::1]`, `0.0.0.0`) on my port. `localhost:8788` passes. WHATWG parsing keeps `faß` distinct from `fass`. Errors state the rule, keeping the input.
- **Security headers.** A CSP with no inline scripts and `frame-ancestors 'none'`, `nosniff`, and `Referrer-Policy: strict-origin-when-cross-origin`. Cross-site `POST /links` gets 403. All HTML is escaped by default.
- **What counts as a click.** Every GET of a short link, prefetch and chat unfurlers included; not HEAD or unknown codes.
- **Polling over websockets**, which on Workers need a Durable Object hub.

Spec, routes and validation table: [PLAN.md](PLAN.md).

## Known limits

- No Firefox, real-phone or screen-reader run. E2E runs Chromium (desktop, 360px) and WebKit (desktop Safari, iPhone 15 emulation); WebKit projects need WebKit installed, as in CI.
- Open redirect by design: any http(s) destination; no allowlist, reputation check, rate limit or auth, including the review-only preview deploy.
- One global list, no accounts or pagination: the challenge asks for one page of every link. Deployed, every visitor sees every destination. Next step: a signed session cookie and an owner hash per link, scoping the list.
- Without JS, a fast double submit can create two rows.
- Share and the QR code need JS; Share needs a browser share sheet (`navigator.share`).
- IDN hosts show as punycode, to defeat look-alikes.
- Windows: use WSL2. Native `pywrangler dev` fails (uv can't run its downloaded Pyodide); WSL2 Ubuntu passed `./dev` and the integration tests in a one-off CI matrix (`5427f6d`).
- `nix run` passes create, redirect, count and restart on x86_64 Ubuntu and macOS arm64 in the non-blocking `nix.yml` (`bfe6f81`); aarch64-linux, Intel Macs, NixOS and Linux desktops are untried. CI runs the npm scripts on Ubuntu.

Agents start with [AGENTS.md](AGENTS.md).

# Tuck

Tuck is a link shortener. It turns a long URL into a short link, redirects with a 302, counts each redirect and lists every link newest first on one page, `/links`; the home page shows the five newest. A create lands on the link's page, `/links/<code>`, with its QR code, Copy, Share and Save image. It runs as a Python Cloudflare Worker on local D1. The addition: an optional custom alias (`/demo-day`, not `/k7m2qx`) for links read aloud or copied from a slide.

AI agents wrote the code and docs; the human set direction, reviewed at gates and decides every merge into `main`. Details: [AI_NOTES.md](AI_NOTES.md).

Working time: _(pending: final timing, confirmed by the human)_. Demo video: _(pending: demo video link)_.

Preview: https://tuck-preview.damiangoodenough1.workers.dev, a review-only deploy of `main` with its own D1. Anyone with the link can create links there.

## Run it

No Nix? The [Determinate Nix Installer](https://github.com/DeterminateSystems/nix-installer) adds it with flakes on.

```sh
nix run github:gudnuf/tuck-link-shortener   # with Nix
./dev                                       # without Nix: needs uv and Node 22+
```

Both run `scripts/bootstrap`: locked toolchain, build, D1 migration, then `http://localhost:8787`. `TUCK_STATE` (default `~/.local/state/tuck`) keeps links across restarts; `TUCK_PORT` sets the port.

## Test it

```sh
uv sync --locked && npm ci                     # once per clone; with Nix, inside `nix develop`
npm run test:integration                       # unit tests, then HTTP against real Wrangler + local D1
npm run test:e2e:install && npm run test:e2e   # Playwright, with axe
npm run test:mutations                         # plants 21 bugs; each must turn its named test red
npm run typecheck && npm run lint && npm run check:contract
```

| Check | Command | Result |
|---|---|---|
| Integration | `npm run test:integration` | 123 passed, 0 failed at `b09ca69` (CI run 50549506877) |
| E2E, 4 projects | `npm run test:e2e` | 365 passed, 7 skipped at `b09ca69` (CI run 50549506877, attempt 2). Attempt 1: 364 passed, 1 failed (`preview.spec.ts:274` on webkit-mobile), passed on rerun |
| Mutations | `npm run test:mutations` | 21 of 21 turned their test red at `b09ca69` (CI run 50549506877) |
| Typecheck, lint, contract | `npm run typecheck && npm run lint && npm run check:contract` | 0 errors, clean, ok at `b09ca69` (CI run 50549506877) |
| Nix | `nix run` smoke, `nix.yml` | passed on Ubuntu and macOS at `b09ca69` (run 50549506889) |

CI (`.github/workflows/ci.yml`) runs everything on every push: pinned actions, read-only permissions, no deploy.

## Decisions

- **Python Worker + local D1.** Python was preferred; a throwaway probe proved D1 under Pyodide before feature code.
- **One statement per redirect:** `UPDATE links SET clicks = clicks + 1 WHERE code = ? RETURNING url`. Atomic: concurrent clicks never lose updates; 1 + 20 concurrent + 1 GETs leave exactly 22.
- **302 with `Cache-Control: no-store`, never 301.** A cached 301 skips the Worker, so repeats go uncounted.
- **Server-rendered HTML; htmx where declarative, strict TypeScript where coordinating.** Theme, timeouts, 503 handling and the 15 s poll are typed code in `client/app.ts`. No JSON routes, no CDN.
- **Works without JavaScript.** Every route is a plain form post or link; htmx swaps fragments.
- **QR code drawn on the server with `segno`**, the Worker's one Python runtime dependency (pinned, pure Python). The QR code and Save image then work without JavaScript, and the client carries no encoder.
- **URL validation on the server.** Only `http`/`https`, no credentials, and no links back to Tuck: its hostname on any port, or a loopback host (`localhost`, `*.localhost`, `127.0.0.0/8`, `[::1]`, `0.0.0.0`) on its port. `localhost:8788` passes. WHATWG parsing keeps `faß` distinct from `fass`. Errors state the rule, keeping the input.
- **What counts as a click.** Every GET of a short link, prefetch and chat unfurlers included; not HEAD or unknown codes.
- **`/llms.txt` for AI agents.** A static Markdown file ([llmstxt.org](https://llmstxt.org)) gives the curl call that creates a link, the status codes, and the warning that a GET on a short link counts a click. A test runs its curl lines against the Worker. No JSON route.
- **Wrangler, not `cf`.** Python Workers run through `pywrangler`, which wraps Wrangler and bundles `segno`. `cf` 1.0 shipped in December 2026 and its docs do not cover Python Workers, so the Wrangler warning that recommends it is ignored.
- **Installable as a web app, from a manifest alone.** `/manifest.webmanifest` and its PNG icons let a phone or desktop add Tuck to the home screen, so no native client is needed. No service worker: creating links and counting clicks need the server, and a cache could serve a stale release.
- **Polling over websockets**, which on Workers need a Durable Object hub.
- **One global list, no accounts.** The challenge asks for one page of every link, not accounts. Per-user lists would show each person only their own links, which means recording who made each and, with accounts, sign-in. The human weighed per-browser lists and kept the global one.
- **Home shows the five newest; `/links` lists every link.** The form stays near the top of a short page, and the brief's one page of every link is `/links`, one tap away through All links. Each page's Refresh and 15 s poll update its own list.

Spec, routes and validation table: [PLAN.md](PLAN.md).

## Known limits

- No Firefox, real-phone or screen-reader run. E2E runs Chromium (desktop, 360px) and WebKit (desktop Safari, iPhone 15 emulation); WebKit projects need WebKit installed, as in CI.
- Open redirect by design: any http(s) destination; no allowlist, reputation check, rate limit or auth, including the review-only preview deploy.
- No pagination on `/links`; deployed, every visitor sees every destination. That page loads and refreshes the whole list every 15 s, so it grows heavy with many links; the next step is showing the newest 50 with a Show more button.
- Without JS, a fast double submit can create two rows.
- The lists refresh every 15 s with no control to pause it, a gap against WCAG 2.2.2 (Pause, Stop, Hide); Refresh updates a list on demand.
- Share, Copy link, the save menu (Copy image, Print) and the QR modal need JavaScript; without it the QR code opens the full-size SVG.
- IDN hosts show as punycode, to defeat look-alikes.
- Checks that a URL is well formed, not that its site exists: `https://lasjdfljas.com` is accepted. A DNS lookup on create was weighed and left out: it adds latency and an outside dependency, and refuses domains that are registered later or only resolve on an intranet.
- Windows: use WSL2; native `pywrangler dev` fails. WSL2 Ubuntu passed `./dev` and the integration tests in a one-off CI matrix (`5427f6d`).
- `nix run` passes create, redirect, count and restart on x86_64 Ubuntu and macOS arm64 in the non-blocking `nix.yml` (`bfe6f81`); aarch64-linux, Intel Macs, NixOS and Linux desktops are untried. CI runs the npm scripts on Ubuntu.

Agents start with [AGENTS.md](AGENTS.md).

# Tuck

**Working time** · About five active hours by the developer’s estimate. Planning began around 1:50 pm on December 18, 2026 (Pacific). The app merged at 3:16 pm on December 19. Submission prep continued until around 7 pm. The elapsed time includes a long afternoon break on the 18th, an overnight break and periods when agents ran unattended.

Tuck shortens a URL, counts visits and lists every link at `/links`. The home page shows the five newest. Each link gets a page with its destination, click count, QR code and sharing controls.

**Additional feature.** A speaker can choose a custom alias such as `/demo-day` so an audience can type it from a slide or remember it after a talk. Leave the alias blank for a generated code.

- **Product demo** · `Tuck-Product-Demo-504f429.mp4` (1 min 04 s). A separate file recorded on a fresh local database from `504f429`.
- **[Live preview](https://tuck-preview.damiangoodenough1.workers.dev/)** · Anyone can create links and see the shared list. Use public URLs only. The preview has its own D1 database.
- **[AI notes](AI_NOTES.md)** · AI agents wrote the code and docs. The developer set priorities, tried the interface and approved release decisions. See the [build log](docs/process/STATE.md) and [decisions](docs/process/DECISIONS.md). The separate file `Tuck-session-evidence.zip` contains timestamped session excerpts and design mockups.

## Run it

With Nix and flakes enabled, run `nix run github:gudnuf/tuck-link-shortener`. From a checkout with uv and Node 22 or newer, run `./dev`.

Both commands run `scripts/bootstrap` to prepare the pinned dependencies, build the client, migrate D1 and start [localhost:8787](http://localhost:8787). Set `TUCK_PORT` to change the port. Data persists in `TUCK_STATE`, which defaults to `~/.local/state/tuck`.

## Test it

To repeat the main checks locally, create a link, open it, then return to Recent links. Expect one click. Open its details again and confirm the count stays at one. Restart with the same state directory and check the destination and count. Submit plain text to see the validation error, then open an unused code to see the 404.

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

The table records the runs at `b09ca69`. Only documentation changed between that revision and the release tree. [PR #8](https://github.com/gudnuf/tuck-link-shortener/pull/8) merged as [`504f429`](https://github.com/gudnuf/tuck-link-shortener/commit/504f4290bea0ebfb8635f7f8ef94c5f0adf2918f). The post-merge [integration and browser checks](https://github.com/gudnuf/tuck-link-shortener/actions/runs/50552686940) passed. See the [local follow-up](docs/process/STATE.md#local-submission-checks) for the timing investigation after release.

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
- **Python packaging.** `pywrangler` wraps Wrangler and bundles `segno` for the Worker.
- **Installable as a web app, from a manifest alone.** `/manifest.webmanifest` and its PNG icons let a phone or desktop add Tuck to the home screen, so no native client is needed. No service worker: creating links and counting clicks need the server, and a cache could serve a stale release.
- **Polling over websockets**, which on Workers need a Durable Object hub.
- **One global list, no accounts.** The challenge asks for one page of every link, not accounts. Per-user lists would show each person only their own links, which means recording who made each and, with accounts, sign-in. The human weighed per-browser lists and kept the global one.
- **Home shows the five newest; `/links` lists every link.** The form stays near the top of a short page, and the brief's one page of every link is `/links`, one tap away through All links. Each page's Refresh and 15 s poll update its own list.

Spec, routes and validation table: [PLAN.md](PLAN.md).

## Known limits

- Playwright covers Chromium desktop and 360px, plus WebKit desktop and iPhone 15 emulation. A real phone, Firefox and a screen reader remain untested.
- Open redirect by design: any http(s) destination; no allowlist, reputation check, rate limit or auth, including the review-only preview deploy.
- Every visitor can see all destinations on `/links`. Reloading the whole list gets more expensive as it grows.
- Without JS, a fast double submit can create two rows.
- The lists refresh every 15 s with no control to pause it, a gap against WCAG 2.2.2 (Pause, Stop, Hide); Refresh updates a list on demand.
- Share, Copy link, the save menu (Copy image, Print) and the QR modal need JavaScript; without it the QR code opens the full-size SVG.
- IDN hosts show as punycode, to defeat look-alikes.
- Checks that a URL is well formed, not that its site exists: `https://lasjdfljas.com` is accepted. A DNS lookup on create was weighed and left out: it adds latency and an outside dependency, and refuses domains that are registered later or only resolve on an intranet.
- Windows: use WSL2; native `pywrangler dev` fails. WSL2 Ubuntu passed `./dev` and the integration tests in a one-off CI matrix (`5427f6d`).
- `nix run` passes create, redirect, count and restart on x86_64 Ubuntu and macOS arm64 in the non-blocking `nix.yml` (`bfe6f81`); aarch64-linux, Intel Macs, NixOS and Linux desktops are untried. CI runs the npm scripts on Ubuntu.

## With more time

On the next build, sketch the empty form, failed submission and saved link together before implementing them. Trying the first version exposed useful problems, but each later redesign meant updating the layout, browser tests and accessibility checks. By the end, even small changes had a long feedback cycle. Run the affected spec first and keep the full browser matrix for the merge check.

For the product, add a pause and resume control for list updates, then test QR sharing and clipboard fallback on a physical phone. For larger lists, load the newest 50 links first and offer Show more. Before wider deployment, add rate limits and abuse reporting.

Agents start with [AGENTS.md](AGENTS.md).

# Tuck

**Working time** · About five active hours by the developer’s estimate. Planning began around 1:50 pm on December 18, 2026 (Pacific). The app merged at 3:16 pm on December 19. Documentation and video packaging finished around 7:15 pm on the 19th. The elapsed time includes a long afternoon break on the 18th, an overnight break and periods when agents ran unattended.

Tuck turns a long URL into a short link and counts visits. A Python Cloudflare Worker serves HTML and stores the links in D1. The core flow works without JavaScript. htmx and TypeScript add inline feedback and live counts.

[Watch the product demo (1:04)](docs/videos/Tuck-Product-Demo-504f429.mp4) · [Try the preview](https://tuck-preview.damiangoodenough1.workers.dev/) · [How AI was used](AI_NOTES.md) · [Commit history](https://github.com/gudnuf/tuck-link-shortener/commits/main/)

**Every destination is public on the preview.** Use a sample URL. For a private test, run a local instance.

## Run it

With Nix and flakes enabled, run this from any directory.

```sh
nix run github:gudnuf/tuck-link-shortener
```

Or run `./dev` from a checkout with uv and Node.js 22 or newer. Both commands install pinned dependencies, build the client, apply local D1 migrations and start Wrangler at [localhost:8787](http://localhost:8787). Set `TUCK_PORT` to change the port. Local state lives in `~/.local/state/tuck` unless you set `TUCK_STATE`. On Windows, use WSL2.

## Try it as a speaker

**The extra feature is a custom alias.** Someone looking at a slide can remember and type `/slides` when scanning a QR code is inconvenient. Leave the alias blank for a generated code.

1. On a fresh instance, shorten `https://example.org/?talk=design#slides`. The result page, called a ticket, shows the short link, original URL, QR code and zero clicks.
2. Use the arrow beside the short link to open the destination in a new tab. Return to Tuck, go back to the list and select Refresh. The count should be one. Opening the ticket again leaves it at one.
3. Create another link with the alias `slides`. Save its QR image for a slide. Try the same alias again to see the conflict message.
4. Open **All links** at `/links`. Check both codes, destinations and separate counts. The home page shows the five newest links.
5. Stop the server and start it with the same command and state directory. Both links and counts should survive.
6. Submit `not a url` to see the validation message. Visit an unused path such as `/missing-example` to see the 404 page.

The product demo shows the same flow with a sample slide served locally. Its QR code points to the recording machine. The preview has its own database.

## What counts as a click?

A GET of a short URL increments its counter and returns a 302 with `Cache-Control: no-store`. The [database update](src/links.py) increments the count and returns the destination in one statement so simultaneous visits cannot overwrite each other. Caching a permanent redirect could bypass the counter on repeat visits.

Link previews and prefetches can count. HEAD requests, unknown codes and ticket views leave counts unchanged. One person can account for several redirects.

## Test it

From a checkout, run `uv sync --locked && npm ci` once. With Nix, use `nix develop` first.

| What was checked | How to repeat it | Result at [`1ebcc4a`](https://github.com/gudnuf/tuck-link-shortener/pull/9/checks) |
|---|---|---|
| Creation, redirect, concurrent counts, invalid URLs and 404s against local D1 | `npm run test:integration` | Passed |
| Empty, pending, error and success states, keyboard navigation, narrow screens, QR downloads and no-JS flow in Chromium and WebKit | `npm run test:e2e:install && npm run test:e2e` | Passed with browser-specific skips |
| Whether tests detect deliberately introduced bugs | `npm run test:mutations` | All 21 detected |
| Types, lint and UI markup | `npm run typecheck && npm run lint && npm run check:contract` | Passed |
| Create, redirect, stop and restart with saved data | `nix run` via [Nix smoke tests](.github/workflows/nix.yml) | Passed on Ubuntu and macOS |

The [test investigation](docs/process/STATE.md#local-submission-checks) explains why the long-URL test now waits for CSS. An earlier WebKit focus failure passed on rerun. Its cause remains unclear. A separate intermittent page error has better logging and has yet to reproduce.

## Limits and next steps

- The server accepts HTTP and HTTPS destinations after [validation](src/links.py). It cannot tell whether a site is reachable or safe. The shared list has no accounts or abuse controls. Add rate limits and reporting before wider use.
- Lists refresh every 15 seconds with JavaScript and have no pause control, an accessibility gap under WCAG 2.2.2. Add pause and resume first. As the list grows, load it in pages.
- Playwright covers desktop browsers and emulates a phone. A physical phone, Firefox and a screen reader remain untested. Check sharing and clipboard fallback on a real phone next.
- Without JavaScript, users can create links and save the QR image. Clipboard actions and the share menu need JavaScript. A quick double submit without JavaScript can create two links.

### What took longer than expected

Trying the first build exposed problems with the alias field. Each later redesign meant changing both the layout and its browser tests. By the end, even small edits took a long time to check. Next time, sketch the empty form, error and saved result together up front, then run the affected browser test during edits and the full suite before merging.

## How it was built

[Development video (1:55)](docs/videos/Tuck-Development-504f429.mp4) · [UI time-lapse (0:18)](docs/videos/Tuck-UI-Timelapse.mp4)

The development edit combines screen recordings, a local replay of the counter test and a time-lapse reconstructed from nine Git revisions. Download the MP4 files from GitHub if your browser does not preview them.

AI agents wrote the code and documentation. The separate `Tuck-session-evidence.zip` contains timestamped session excerpts and design mockups. See the [plan](PLAN.md) and [decision log](docs/process/DECISIONS.md) for details.

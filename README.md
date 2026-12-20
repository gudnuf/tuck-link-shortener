<h1 align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/images/tuck-dark.png">
    <img src="docs/images/tuck-light.png" width="166" alt="Tuck">
  </picture>
</h1>

<p align="center">
  Shorten a URL, share it and see how many times it was opened.
</p>

<p align="center">
  <a href="https://cdn.jsdelivr.net/gh/gudnuf/tuck-link-shortener@29b1f48c3c0984f7ee9ffd2f204e01bbd0985993/docs/videos/Tuck-Product-Demo-504f429.mp4"><strong>Watch&nbsp;the&nbsp;demo&nbsp;(1:04)</strong></a>
  &nbsp; · &nbsp; <a href="https://tuck-preview.damiangoodenough1.workers.dev/">Try&nbsp;Tuck</a>
  &nbsp;&nbsp;&nbsp; <a href="#run-it">Run&nbsp;locally</a>
  &nbsp; · &nbsp; <a href="https://cdn.jsdelivr.net/gh/gudnuf/tuck-link-shortener@29b1f48c3c0984f7ee9ffd2f204e01bbd0985993/docs/videos/Tuck-Development-504f429.mp4">How&nbsp;it&nbsp;was&nbsp;built&nbsp;(1:55)</a>
</p>

[![Tuck’s desktop form and recent links in light mode beside a mobile detail page with four clicks and a QR code in dark mode](docs/images/tuck.png)](https://cdn.jsdelivr.net/gh/gudnuf/tuck-link-shortener@29b1f48c3c0984f7ee9ffd2f204e01bbd0985993/docs/videos/Tuck-Product-Demo-504f429.mp4)

- **Public preview** · Everyone can see every destination. Use public URLs only.
- **Working time** · About five active hours by the developer’s estimate. Planning began around 1:50 pm on December 18, 2026 (Pacific). The app merged at 3:16 pm on December 19. Video packaging finished around 7:15 pm.
- **Breaks** · A long afternoon break on December 18, an overnight break and periods when agents ran unattended.

## Run it

### With Nix (recommended)

Enable flakes, then run from any directory.

```sh
nix run github:gudnuf/tuck-link-shortener
```

Tested on [NixOS 26.11, Ubuntu and macOS](https://github.com/gudnuf/tuck-link-shortener/pull/13). On Linux, the flake supplies Python and sets the loader for its cached copies of uv and workerd. NixOS needs no system-wide `nix-ld`.

### Without Nix

From the repository root, use [uv](https://docs.astral.sh/uv/) and Node.js 22 or newer. On Windows, use WSL2.

```sh
./dev
```

### Open Tuck

Both commands install dependencies, build the client, apply local D1 migrations and start Wrangler. Open **[localhost:8787](http://localhost:8787)** when the server is ready.

| Optional setting | Purpose | Default |
| --- | --- | --- |
| `TUCK_PORT` | Local server port | `8787` |
| `TUCK_STATE` | Persistent data directory | `$XDG_STATE_HOME/tuck` if set, otherwise `~/.local/state/tuck` |

## Check the core flow

- **Create** · Shorten `https://example.org/page?source=tuck#intro`. The detail page shows a generated code, the destination, a QR code and zero clicks. You can also paste `example.org/page` and Tuck will add `https://`.
- **Redirect** · Click the arrow beside the short link. The destination opens in a new tab with the query and fragment intact.
- **Count** · Return to the list. The count should be one. Opening the detail page again should leave it at one.
- **List** · Create a second link. Check both destinations, codes and independent counts under [All links](http://localhost:8787/links). Home shows the five newest.
- **Restart** · Stop Wrangler and rerun the same command with the same state directory. Both links and their counts should survive.
- **Errors** · Submit `not a url` for a validation message. Visit an unused path such as `/missing-example` for the 404 page.

### Additional Feature
Choose an alias such as `/slides` so someone hearing a link aloud can remember it. Leave the field blank for a generated code.

I chose this because memorable URLs is the primary reason that I would use a link shortener.

## Decisions

- A Python Cloudflare Worker serves HTML. The core flow works without JavaScript. htmx and TypeScript handle inline feedback and list updates.
- One [D1 statement](src/links.py) increments the counter and returns the destination. Concurrent requests cannot overwrite each other’s increments.
- A 302 with `Cache-Control: no-store` keeps repeat visits going through the counter. Previews and prefetches can count. HEAD requests, unknown codes and detail views do not.

## Test it

### Set up once

From a checkout, enter `nix develop` first if you use Nix. Install the dependencies and Playwright browsers.

```sh
uv sync --locked && npm ci
npm run test:e2e:install
```

### Run the checks

```sh
npm run test:integration
npm run test:e2e
npm run test:mutations
npm run typecheck && npm run lint && npm run check:contract
```

| Check | Coverage |
| --- | --- |
| Integration | Creation, redirects, concurrent counts, validation and 404s against local D1 |
| Browser | Form states, keyboard navigation, narrow screens, QR downloads and the no-JavaScript flow in Chromium and WebKit, with browser-specific skips |
| Mutations | Each deliberately introduced bug must fail its corresponding test |
| Static checks | Types, lint rules and UI markup |

[CI passed at `33bc491`](https://github.com/gudnuf/tuck-link-shortener/pull/11/checks). The [Nix smoke tests](.github/workflows/nix.yml) run `nix run .` on Ubuntu and macOS and verify that the link and count survive a restart.

## Known limits

- Validation checks URL syntax. It cannot establish whether a site is safe or reachable. The shared list has no accounts or abuse controls.
- Lists refresh every 15 seconds without a pause control, a gap under WCAG 2.2.2.
- Firefox and screen readers remain untested.
- Without JavaScript, a quick double submit can create two links. Clipboard actions and the share menu require JavaScript.
- A [WebKit focus failure](docs/process/STATE.md#local-submission-checks) passed on rerun. Its cause remains unclear. A separate intermittent page error has stack logging but has yet to recur.

## With more time

- Sketch the empty, pending, error and saved states together earlier. Repeated UI revisions meant reworking the layout and browser tests together.
- Run the affected spec while editing. Keep the full browser matrix for merge checks. By the end, even small UI changes took a long time to verify.
- Add pause and resume controls for list updates and rate limits before wider use.

## Development records

- AI agents wrote the code and documentation. [AI notes](AI_NOTES.md) cover the developer’s decisions and mistakes caught in review.
- [Commit history](https://github.com/gudnuf/tuck-link-shortener/commits/main/) · [Plan](PLAN.md) · [Decision log](docs/process/DECISIONS.md)
- The product demo used a local database at `504f429`. Its QR points to the recording machine. Support for bare domains came later.
- [MP4 files](docs/videos/) · The separate `Tuck-session-evidence.zip` contains timestamped session excerpts and design mockups.

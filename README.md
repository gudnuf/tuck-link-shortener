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
  &nbsp; · &nbsp; <a href="https://cdn.jsdelivr.net/gh/gudnuf/tuck-link-shortener@a25a821a9f828f17f58da783f59623eaf9a31ed9/docs/videos/Tuck-Development-504f429.mp4">How&nbsp;it&nbsp;was&nbsp;built&nbsp;(2:00)</a>
</p>

[![Tuck’s desktop form and recent links in light mode beside a mobile detail page with four clicks and a QR code in dark mode](docs/images/tuck.png)](https://cdn.jsdelivr.net/gh/gudnuf/tuck-link-shortener@29b1f48c3c0984f7ee9ffd2f204e01bbd0985993/docs/videos/Tuck-Product-Demo-504f429.mp4)

- **Public preview** · Everyone can see every destination. Use public URLs only.
- **Working time** · I estimated about five active hours for the original submission. I started planning around 1:50 pm on December 18, 2026 (Pacific). The app merged at 3:16 pm on December 19. I packaged the first videos around 7:15 pm. I kept refining the docs, development video and NixOS setup afterward.
- **Breaks** · I took a long afternoon break on December 18 and stopped overnight. I excluded time when the agents ran unattended.

## Run it

### With Nix (recommended)

I use Nix with flakes enabled. This works from any directory.

```sh
nix run github:gudnuf/tuck-link-shortener
```

I had the launcher tested on [NixOS 26.11, Ubuntu and macOS](https://github.com/gudnuf/tuck-link-shortener/pull/13). On Linux, the flake supplies Python and sets the loader for its cached copies of uv and workerd. NixOS needs no system-wide `nix-ld`.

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

## How I checked the core flow

I used a browser recording and automated tests against local D1.

- **Create** · I checked that a new link shows its code, destination, QR code and zero clicks. Try `https://example.org/page?source=tuck#intro` or paste `example.org/page` to let Tuck add `https://`.
- **Redirect** · I opened the short link with the arrow and checked that the destination kept the query and fragment.
- **Count** · The list showed one click after the redirect. Reopening the detail page left it at one.
- **List** · I checked two links with independent codes and counts under [All links](http://localhost:8787/links). I kept the five newest links on the home page.
- **Restart** · I had the smoke test stop Wrangler and restart it with the same data directory. The link and count survived.
- **Errors** · I checked the validation message for invalid input and the 404 page for an unknown code. Try `not a url` and an unused path such as `/missing-example`.

### Additional feature

I added custom aliases because the main reason I use a link shortener is to get a URL I can remember. I can say `/slides` out loud during a talk. Leaving the field blank generates a code.

## Decisions

- I used a Python Cloudflare Worker to serve HTML. The core flow works without JavaScript. htmx and TypeScript handle inline feedback and list updates.
- I wanted concurrent visits to count independently. One [D1 statement](src/links.py) increments the counter and returns the destination.
- I used a 302 with `Cache-Control: no-store` so repeat visits reach the counter. Previews and prefetches can count. HEAD requests, unknown codes and detail views do not.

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
- I haven’t tested Firefox or a screen reader.
- Without JavaScript, a quick double submit can create two links. Clipboard actions and the share menu require JavaScript.
- A [WebKit focus failure](docs/process/STATE.md#local-submission-checks) passed on rerun. Its cause remains unclear. A separate intermittent page error has stack logging but has yet to recur.

## With more time

- I’d sketch the empty, pending, error and saved states together before polishing the UI. Repeated UI revisions meant reworking the layout and browser tests together.
- I’d run the affected test while editing and save the full browser suite for merge checks. By the end, even small UI changes took a long time to verify.
- I’d add a pause button for list updates and rate limits before wider use.

## Development records

- I used AI agents to write the code and help with the docs. My [AI notes](AI_NOTES.md) cover where I changed direction and what the agents missed.
- [Commit history](https://github.com/gudnuf/tuck-link-shortener/commits/main/) · [Plan](PLAN.md) · [Decision log](docs/process/DECISIONS.md)
- I recorded the product demo against a local database at `504f429` with Codex. Its QR points to the recording machine. Support for bare domains came later.
- [MP4 files](docs/videos/) · I’ve included timestamped session excerpts and design mockups in the separate `Tuck-session-evidence.zip`.

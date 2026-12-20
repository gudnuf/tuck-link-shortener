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
  &nbsp; · &nbsp; <a href="#run-it">Run&nbsp;locally</a>
  &nbsp; · &nbsp; <a href="https://cdn.jsdelivr.net/gh/gudnuf/tuck-link-shortener@a25a821a9f828f17f58da783f59623eaf9a31ed9/docs/videos/Tuck-Development-504f429.mp4">How&nbsp;it&nbsp;was&nbsp;built&nbsp;(2:00)</a>
</p>

[![Tuck’s desktop form and recent links in light mode beside a mobile detail page with four clicks and a QR code in dark mode](docs/images/tuck.png)](https://cdn.jsdelivr.net/gh/gudnuf/tuck-link-shortener@29b1f48c3c0984f7ee9ffd2f204e01bbd0985993/docs/videos/Tuck-Product-Demo-504f429.mp4)

- **Public preview** · Everyone can see every destination. Use public URLs only.
- **Working time** · I estimate about five active hours in the loop. I started planning around 1:50 pm on December 18, 2026 (Pacific). The app merged at 3:16 pm on December 19. I packaged the first videos around 7:15 pm, then kept refining the docs, development video and NixOS setup. I finished my review around 9:10 pm.
- **Breaks** · I took a long afternoon break on December 18 and stopped overnight. I excluded time when the agents ran unattended. Codex and I definitely overengineered the tests, and I spent more time than I wanted waiting for tokens to generate and CI.

## Run it

### With Nix (recommended)

I use Nix with flakes enabled. This works from any directory.

```sh
nix run github:gudnuf/tuck-link-shortener
```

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

I manually tested the flows on my phone and laptop browsers as well as having codex do browser use form time to time. Also I had the plan be written to describe what the app should do and make sure there were tests to prove that it did that.

- **Create** · I checked that a new link shows its code, destination, QR code and zero clicks. Try `https://example.org/page?source=tuck#intro` or paste `example.org/page` to let Tuck add `https://`.
- **Redirect** · I opened the short link with the arrow and checked that the destination kept the query and fragment.
- **Count** · The list showed one click after the redirect. Reopening the detail page left it at one.
- **List** · I checked that [All links](http://localhost:8787/links) showed both links, each with its original URL, short code and click count. The home page shows the five newest links.
- **Restart** · I had the smoke test stop Wrangler and restart it with the same data directory. The link and count survived.
- **Errors** · I checked the validation message for invalid input and the 404 page for an unknown code. Try `not a url` and an unused path such as `/missing-example`.

### Additional feature

I added custom aliases because the main reason I use a link shortener is to get a URL I can remember. If I’m giving a talk, I can say `/slides` out loud and people can type it from memory. Leaving the field blank generates a code.

## Decisions

- I used a Python Cloudflare Worker to serve HTML. The core flow works without JavaScript. htmx and TypeScript handle inline feedback and list updates.
- I used a 302 with `Cache-Control: no-store` so repeat visits reach the counter. Previews and prefetches can count. HEAD requests, unknown codes and detail views do not.
- I added a reproducible dev environment, [optional Cloudflare deployment on `dev`](https://github.com/gudnuf/tuck-link-shortener/blob/c92ed48fffa7caeb2d5dd3fd5fe71c72a24ef360/.github/workflows/ci.yml#L87-L123) and dark mode ;)

## Test it

### Set up once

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
| Mutations | Each planted bug has to make its corresponding test fail |
| Static checks | Types, lint rules and UI markup |

[CI](https://github.com/gudnuf/tuck-link-shortener/actions/runs/50581627480) and the [Nix restart tests on Ubuntu and macOS](https://github.com/gudnuf/tuck-link-shortener/actions/runs/50581627483) passed on `89bb34b`. Both workflows skip docs-only changes.

## Known limits

- Validation checks URL syntax. It cannot establish whether a site is safe or reachable. The shared list has no accounts or abuse controls.
- Lists refresh every 15 seconds. There’s no way to pause updates while reading.
- I haven’t tested Firefox or a screen reader.
- Without JavaScript, a quick double submit can create two links. Clipboard actions and the share menu require JavaScript.

## With more time

- I’d add a Nostr bot you could tag to shorten links for a small payment in bitcoin or ecash. I started that in [PR #4](https://github.com/gudnuf/tuck-link-shortener/pull/4), then realized it was more than I felt like reviewing.

## Development records

- I used AI agents to write the code and help with the docs. My [AI notes](AI_NOTES.md) cover where I changed direction and what the agents missed.
- [Commit history](https://github.com/gudnuf/tuck-link-shortener/commits/main/) · [Product](docs/PRODUCT.md) · [Plan](docs/PLAN.md) · [Decision log](docs/process/DECISIONS.md)
- I recorded the product demo against a local database at `504f429` with Codex. Its QR points to the recording machine. Support for bare domains came later.
- [Timestamped AI session excerpts](docs/evidence/SESSION_EVIDENCE.md) · [Design mockups (PDF)](docs/evidence/Tuck-design-process.pdf) · [MP4 files](docs/videos/)

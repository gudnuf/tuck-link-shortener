# Building Tuck with AI

- Codex helped plan the work, review changes and verify the release.
- Claude Code coordinated implementation and testing. AI agents wrote the code and documentation.
- Skydive tracked release progress and coordinated the recording. Tuck makes no AI calls.

## The design decision that mattered most

- The developer expected a simple form to need little design direction. Trying successive builds exposed a harder question. What should happen when someone selects a link in the list?
- The first QR control could display a code. The developer wanted to save it for a presentation, reviewed four mockups and asked whether a separate panel was necessary.
- The chosen design gives each link a detail page. Selecting a row shows the destination, count and QR image without recording a visit. The arrow opens the short URL and counts the redirect.
- A [browser test](tests/e2e/share-qr.spec.ts) downloads the PNG and decodes it to verify the exact short URL.

## Where the developer changed direction

- **Slow saves** · Asking what users would see if saving stalled exposed a missing timeout. The agents added a [ten-second limit](client/app.ts) and a [browser test](tests/e2e/failure.spec.ts). Retrying automatically could duplicate a link if the server saved it before the response was lost.
- **Scope** · The developer moved an experiment with notes to a separate branch so the submission could focus on shortening, redirecting and counting.

## What AI got wrong

- The first Python validator turned `faß` into `fass`, potentially sending a visitor to a different site. An AI reviewer caught the change.
- The [validator](src/links.py) now uses the Worker’s browser-compatible URL parser. The [validation fixtures](tests/fixtures/validation.json) specify the expected destination independently.

See the [decision log](docs/process/DECISIONS.md) and sections 3, 5, 7 and 10 of the separate session export for the exchanges and mockups.

# Building Tuck with AI

AI agents wrote the code and documentation. The developer used Codex to plan the work and review changes, and Claude Code to coordinate implementation and testing. Skydive tracked the release and coordinated the recording. Tuck makes no AI calls.

## The exchange that changed the interface

The developer expected the agents to design a good link shortener with little direction. Trying successive versions exposed problems the tests missed.

- **Where do I type the alias?** The developer clicked the grey domain expecting to type an alias after the slash. Nothing happened. Revealing the optional field also pushed the list down. The revised form keeps the alias visible and makes the domain part of its label. Clicking either focuses the input.
- **How do I put this QR code on a slide?** The first QR control could display a code. The developer wanted to save it for a presentation, reviewed four mockups and questioned why a separate panel was needed. The chosen design gives each link a detail page called a ticket. A row opens the ticket, where the user can save the image. Only following the short URL counts a visit. A [browser test](tests/e2e/share-qr.spec.ts) downloads the PNG and decodes it to check the exact URL.

## What else needed direction

- **Failure handling.** The developer asked what a user would see if saving stalled. That exposed a missing timeout. The agents added a [ten-second limit](client/app.ts) and [tested the timeout](tests/e2e/failure.spec.ts). Tuck leaves retries to the user. The first request might have saved the link even if its response never arrived.
- **Scope.** The developer moved an experiment with notes out of the submission. That left a single addition to demonstrate, a memorable alias for a link someone needs to type.

## A mistake caught in review

The first Python validator could silently send a visitor to the wrong site. Its hostname encoder turned `faß` into `fass`. An AI reviewer spotted the difference. The [validator](src/links.py) now uses the browser URL parser provided by the Worker, and the [test cases](tests/fixtures/validation.json) give the expected destination explicitly.

See the [decision log](docs/process/DECISIONS.md) and sections 4, 5, 7 and 10 of the session export in `Tuck-session-evidence.zip` for the exchanges and mockups.

# How I built Tuck with AI

- I used Codex to plan and review the work. I had Claude Code open the [plan as a PR](https://github.com/gudnuf/tuck-link-shortener/pull/1) for my approval, then coordinate implementation and testing.
- I used [MaxPlayer](https://www.maxplayer.ai/) for a review from Neon. Depending on what I was reviewing, I also used Fable and Astra locally.
- The agents wrote the code and helped me write the docs. I used Skydive to coordinate the final checks and recording. Tuck itself makes no AI calls.
- codex helped me with the videos and the logo genreation. 

## The prompt that mattered most

I started by giving Codex the challenge brief directly and talking through how to write a one-shot prompt for Claude. I thought I could get a decent UI for something this simple with little direction. I ended up spending most of my time iterating on the UI.

From the beginning, I asked for the “best link shortener.” That led to excessive testing, but it gave me confidence that Tuck was normalizing URLs correctly. Having the tests in place from the start meant very few regressions, if any. I should’ve been more intentional about when they ran. I spent too much time waiting for CI.

Between the prompt, Claude’s plan and the cross-model review, I got a working app right away. It was just ugly.

The [development video](https://cdn.jsdelivr.net/gh/gudnuf/tuck-link-shortener@a25a821a9f828f17f58da783f59623eaf9a31ed9/docs/videos/Tuck-Development-504f429.mp4) shows the builds and mockups at **0:55**. The [session excerpts](docs/evidence/SESSION_EVIDENCE.md) cover [the opening prompt](docs/evidence/SESSION_EVIDENCE.md#1-planning-and-approval), [the alias field](docs/evidence/SESSION_EVIDENCE.md#4-reviewing-the-alias-field) and [the ticket redesign](docs/evidence/SESSION_EVIDENCE.md#10-the-next-design-review). See the [four design mockups (PDF)](docs/evidence/Tuck-design-process.pdf).

## Where I changed direction

- **Live counts** · I considered WebSockets. Adding a Durable Object to broadcast counts felt excessive, so I went with a [15-second poll and a refresh button](https://github.com/gudnuf/tuck-link-shortener/commit/d43fd1e).
- **Browser dependencies** · Tuck originally used a QR code library in the browser. I moved QR generation to the server to keep the client small.
- **Scope** · I moved my [encrypted notes experiment](https://github.com/gudnuf/tuck-link-shortener/tree/feature/notes), [click metadata tracking](https://github.com/gudnuf/tuck-link-shortener/tree/feature/clicks) and the [Nostr bot](https://github.com/gudnuf/tuck-link-shortener/tree/phase-2/nostr-cashu) to separate branches so I could finish the shortener.

## What AI got wrong

Most of what felt “wrong” came down to assumptions the agents made about things I hadn’t specified. The first version I tested worked great, but I also made sure that each stage of the build was reviewed and tested. So here's what the agents claim they got wrong then caught:

- **Wrong destination** · An AI reviewer caught the Python validator changing `faß` to `fass`. Those can be different sites. The fix uses the Worker’s URL parser and [checks the exact hostname](tests/fixtures/validation.json).
- **Duplicate links** · A repeated browser test caught the button becoming clickable before the form update finished. The [fix](https://github.com/gudnuf/tuck-link-shortener/commit/a90d396) kept it disabled through the update.
- **A test that missed a bug** · Removing `links` from the reserved names still passed, even though the list owns that path. The agents [added the missing cases](https://github.com/gudnuf/tuck-link-shortener/commit/c1ba66a) and verified that the same change failed.
- **NixOS** · Ubuntu CI passed, but Python wouldn’t start on NixOS. Fixing Python exposed the same problem in pywrangler’s copy of uv. I had Codex [verify the fix on NixOS](https://github.com/gudnuf/tuck-link-shortener/pull/13) through a full restart.

# How I built Tuck with AI

- I used Codex to plan and review the work. I had Claude Code open the [plan as a PR](https://github.com/gudnuf/tuck-link-shortener/pull/1) for my approval, then coordinate implementation and testing.
- I used [MaxPlayer](https://www.maxplayer.ai/) to get review from Neon along with local reviews by Fable and Astra depending on what was being reviewed.
- The agents wrote the code and helped me write the docs. I used Skydive to coordinate the final checks and recording.

## The design decision that mattered most

I started by giving codex the project brief and talking through how to create a one-shot prompt for Claude. I thought I could get a decent UI for something simple like this with little direction, but ended up having to iterate on the UI as most of my time on the project. From the beginning I said to make it the "best link shortener" which resulted in excessive testing, but I was sure the URL's would be properly normalized. Having the testing infrastructure from the beginning meant very few regressions if any, but I should have been more intentional about when tests run because I spent too much time waiting for CI. Either way, starting the project with Codex to then get Claude to write a plan with cross model review resulted in a great working app right away, it was just ugly.

The [development video](https://cdn.jsdelivr.net/gh/gudnuf/tuck-link-shortener@a25a821a9f828f17f58da783f59623eaf9a31ed9/docs/videos/Tuck-Development-504f429.mp4) shows the builds and mockups at **0:55**. The original exchanges are in sections 1, 4 and 10 of my session export.

## Where I changed direction

- **Live counts** · I considered WebSockets. Adding a Durable Object to broadcast counts felt excessive, so I went with a [15-second poll and a refresh button](https://github.com/gudnuf/tuck-link-shortener/commit/d43fd1e).
- **Retries** · I asked about retrying slow saves. The server might have saved the link before the response timed out. I kept retries manual to avoid duplicates and had the agents [test recovery](tests/e2e/failure.spec.ts).
- **Browser dependencies**: originally Tuck was built with a QR code library in the browser, but I decided to build the QR code SVGs on the server so the client could stay minimal.
- **Scope** · I moved my encrypted notes experiment, click metadata tracking, and the nostr bot to branches so I could finish the shortener.

## What AI got wrong

Mostly what it got "wrong" was what I didn't tell it and it inferred something, but wasn't necessarily wrong. Here's what they say they got wrong:

- **Wrong destination** · An AI reviewer caught the Python validator changing `faß` to `fass`. Those can be different sites. The fix uses the Worker’s URL parser and [checks the exact hostname](tests/fixtures/validation.json).
- **Duplicate links** · A repeated browser test caught the button becoming clickable before the form update finished. The [fix](https://github.com/gudnuf/tuck-link-shortener/commit/a90d396) kept it disabled through the update.
- **A test that missed a bug** · Removing `links` from the reserved names still passed, even though the list owns that path. The agents [added the missing cases](https://github.com/gudnuf/tuck-link-shortener/commit/c1ba66a) and verified that the same change failed.
- **NixOS** · Ubuntu CI passed, but Python wouldn’t start on NixOS. Fixing Python exposed the same problem in Pywrangler’s copy of uv. I had Codex [verify the fix on NixOS](https://github.com/gudnuf/tuck-link-shortener/pull/13) through a full restart.

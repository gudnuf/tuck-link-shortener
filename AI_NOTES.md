# How I built Tuck with AI

- I used Codex to plan and review the work. I had Claude Code open the [plan as a PR](https://github.com/gudnuf/tuck-link-shortener/pull/1) for my approval, then coordinate implementation and testing.
- I used [MaxPlayer](https://www.maxplayer.ai/) to get a free, private review from Neon and [compare its findings](https://github.com/gudnuf/tuck-link-shortener/blob/09c584974a2ff6ea567eca86a1aae34647f80137/docs/process/DECISIONS.md#L101) with three other reviews of the same code.
- The agents wrote the code and helped me write the docs. I used Skydive to coordinate the final checks and recording. Tuck itself makes no AI calls.

## The design decision that mattered most

- I started by asking Codex for a one-shot prompt. I figured the agents could get a decent UI for a link shortener right on the first try, too. I was wrong.
- After a few rounds of polishing the form and list, I was still getting tripped up by something basic. What should happen when I click a link?
- In the [earlier build](https://github.com/gudnuf/tuck-link-shortener/commit/578b224), I went straight to the destination. I could display a QR code but couldn’t save it from the dialog. I wanted to come back to a link, check its count and share it without adding a visit myself.
- I looked at four mockups. At first I liked the panel that slid up from the bottom. Then I asked why we needed a panel at all if each link had [its own page](https://github.com/gudnuf/tuck-link-shortener/commit/b6f77a4). Now I click the row for details and the arrow to visit.
- That sent me down a rabbit hole of QR generation, downloads and another redesign. I’d already spent time polishing controls I ended up removing. I’d still build early, but next time I’d sketch that return visit first.

The [development video](https://cdn.jsdelivr.net/gh/gudnuf/tuck-link-shortener@a25a821a9f828f17f58da783f59623eaf9a31ed9/docs/videos/Tuck-Development-504f429.mp4) shows the builds and mockups at **0:55**. The original exchanges are in sections 1, 4 and 10 of my session export.

## Where I changed direction

- **Live counts** · I considered WebSockets. Adding a Durable Object to broadcast counts felt excessive, so I went with a [15-second poll and a refresh button](https://github.com/gudnuf/tuck-link-shortener/commit/d43fd1e).
- **Retries** · I asked about retrying slow saves. The server might have saved the link before the response timed out. I kept retries manual to avoid duplicates and had the agents [test recovery](tests/e2e/failure.spec.ts).
- **Scope** · I moved my notes experiment to a separate branch so I could finish the shortener.

## What AI got wrong

- **Wrong destination** · An AI reviewer caught the Python validator changing `faß` to `fass`. Those can be different sites. The fix uses the Worker’s URL parser and [checks the exact hostname](tests/fixtures/validation.json).
- **Duplicate links** · A repeated browser test caught the button becoming clickable before the form update finished. The [fix](https://github.com/gudnuf/tuck-link-shortener/commit/a90d396) kept it disabled through the update.
- **A test that missed a bug** · Removing `links` from the reserved names still passed, even though the list owns that path. The agents [added the missing cases](https://github.com/gudnuf/tuck-link-shortener/commit/c1ba66a) and verified that the same change failed.
- **NixOS** · Ubuntu CI passed, but Python wouldn’t start on NixOS. Fixing Python exposed the same problem in Pywrangler’s copy of uv. I had Codex [verify the fix on NixOS](https://github.com/gudnuf/tuck-link-shortener/pull/13) through a full restart.

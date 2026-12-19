# AI notes

## Tools and roles

- **Codex** ran the planning session (13:50 to 14:29) that produced the build brief.
- **Claude Code** acted as lead: it owned the plan, split the work, reviewed every diff, ran checks and committed. It wrote no feature code. Claude worker lanes (launch, core, design, verification, CI, fix and test lanes) built in parallel with disjoint write scopes.
- **Independent plan reviewers:** Codex (gpt-6.3-astra), plus Neon and Fable through free private [MaxPlayer](https://maxplayer.ai) jobs (0 sats). Each saw the same synthetic plan, with no source, no challenge text and no other reviewer's notes.
- **Fable with Impeccable** redesigned the UI as "Shorthand" (`c534a33`) and ran the polish round (`bc3112a`). Fable now runs only as a local subagent.
- **A computer-use agent** did a hands-on pass at `05e3403` in a clean browser with no source access.

## The exchange that mattered most

The first conversation, with Codex (13:50 to 14:29), mattered most. It turned the challenge into one build brief: the product, the two phases, the human approval gates, the verification rules (tests before code, literal fixtures, break-it checks, fresh reviewers) and the limits on Git, privacy and spending. Everything after it ran from that brief as a single prompt to Claude Code. Later exchanges changed details; none changed the shape.

The biggest later change came from plan review. Neon recommended cutting Phase 1 scope to protect the one-hour target. I directed the lead to answer the time risk with parallel lanes instead, so the lead added a short contract-freeze step (config, schema, route stubs and a static `contract.html` with every UI state) and four lanes started at once without touching each other's files. Whether the hour held: _(pending: final timing in the README)_

## What the human decided

- **htmx or TypeScript.** I set the rule: htmx attributes where behavior is declarative, strict TypeScript where coordinating browser behavior reads more clearly in code. An audit under it replaced the created row's TS focus code with a server-rendered `autofocus`, which also covers no-JS.
- **CI.** I asked for test workflows; a lane added `.github/workflows/ci.yml` with pinned actions, read-only permissions and no deploy.
- **Live updates.** My PR review asked for websockets if easy, else a 15 s poll, with a Refresh button either way. The lead chose the poll: websockets on Workers need a Durable Object as the hub.
- **Redesign.** I found the first "Folded paper" look boxy and stacked and asked for a full mobile-first redesign. Fable used Impeccable and kept every id and `data-` name, so the suites applied unchanged. The plan had only a polish pass.
- **Hands-on triage.** The tester found no blockers and 13 issues. The lead sent focus-on-error, a calmer first paint, alias errors beside the alias field, Copy hidden without JS and visible offline Refresh feedback to a polish round. It declined showing IDN hosts in Unicode: punycode is the defense against homograph spoofing.

## What AI got wrong, and how it was caught

- **A helper module shadowed the standard library.** The plan named the escape-by-default helper `src/html.py`. Inside the Worker, `src/` is on the import path, so `from html import escape` imported the module itself and failed with a circular import. The contract-freeze lane caught it by running the skeleton. It became `src/markup.py`, and AGENTS.md now warns against it.
- **A simplification dropped a required state.** Removing the optimistic pending row also removed the only pending state the requirements ask for. The lead caught it while re-reading the requirements and restored it as a pending control ("Shortening…", disabled, `aria-busy`).
- **A stale runtime note.** The probe-era note said D1 results need `.to_py()`. The current SDK already returns Python values. The core lane caught it against the real server, and AGENTS.md was corrected.
- **A research agent stated a false version requirement** for workers-py. The lead checked it against the probe and rejected it, along with a second wrong claim about missing-row results.
- **The lead ended its own session.** During pane cleanup a grep for a lane name matched the lead's own tmux pane, and killing it stopped three running lanes. Uncommitted test work was kept and finished by a new lane; the redesign restarted. Panes are now killed only by explicit id, never the lead's own.
- **A double-submit race.** The test lane found that a rapid double click could create two rows: htmx re-enabled the button before the View Transition swap finished. The fix in `a90d396` keeps the form pending until the swap; the E2E test went from 74/80 to 80/80.
- **A test gap and a flaky harness.** Break-it at `05e3403` applied 15 mutations; removing `links` from `RESERVED` turned nothing red. The test was extended first (`c1ba66a`). The restart flake was a port race: `freePort()` released a port before Wrangler bound it. The harness now retries on a fresh port.

## How output is verified

The validation table was committed as literal fixtures before `normalize_url` existed, so expected values never come from the code under test. Results and their SHAs are in the [README Verification table](README.md#verification). Release review: _(pending: release-review results)_

# AI notes

## Tools and roles

- **Codex** ran the planning session (13:50 to 14:29) that produced the build brief.
- **Claude Code** acted as lead: it owned the plan, split the work, reviewed every diff, ran checks and committed. It wrote no feature code. Up to four Claude worker lanes (launch, core, design, verification) built in parallel with disjoint write scopes.
- **Independent plan reviewers:** Codex (gpt-6.3-astra), plus Neon and Fable through free private [MaxPlayer](https://maxplayer.ai) jobs (0 sats). Each saw the same synthetic plan, with no source, no challenge text and no other reviewer's notes.
- **Impeccable** set the visual direction ("Folded paper") and runs the critique, polish and audit passes. _(pending: audit results)_
- **A computer-use agent** does a hands-on pass in a clean browser with no source access. _(pending)_

## The exchange that mattered most

The first conversation, with Codex (13:50 to 14:29), mattered most. It turned the challenge into one build brief: the product, the two phases, the human approval gates, the verification rules (tests before code, literal fixtures, break-it checks, fresh reviewers) and the limits on Git, privacy and spending. Everything after it ran from that brief as a single prompt to Claude Code. Later exchanges changed details; none changed the shape.

The biggest later change came from plan review. Neon recommended cutting Phase 1 scope to protect the one-hour target. I directed the lead to answer the time risk with parallel lanes instead, so the lead added a short contract-freeze step (config, schema, route stubs and a static `contract.html` with every UI state) and four lanes started at once without touching each other's files. Whether the hour held: _(pending: actual times in the README)_

## What AI got wrong, and how it was caught

- **A helper module shadowed the standard library.** The plan named the escape-by-default helper `src/html.py`. Inside the Worker, `src/` is on the import path, so `from html import escape` imported the module itself and failed with a circular import. The contract-freeze lane caught it by running the skeleton. It became `src/markup.py`, and AGENTS.md now warns against naming a module after a stdlib one.
- **A simplification dropped a required state.** To make the client simpler, the lead removed the optimistic pending row. Nobody noticed that this also removed the only pending state, which the requirements ask for. The lead caught it while re-reading the requirements to outline the README, and restored it as a pending control: the button reads "Shortening…", is disabled, and the form is `aria-busy`.
- **A stale runtime note.** The probe-era note said D1 results need `.to_py()`. The current Python Workers SDK already returns Python values, so that call breaks on `.all().results`. The core lane caught it against the real server, and AGENTS.md was corrected.
- **A research agent stated a false version requirement** for workers-py that contradicted the working probe. The lead checked it against the probe and rejected it, along with a second wrong claim about missing-row results.

## How output is verified

The validation table was committed as literal fixtures before `normalize_url` existed, so expected values never come from the code under test. Before release the lead breaks the counter, the `Location` header and the scheme check one at a time and confirms a test turns red each time; then fresh reviewers check the committed candidate. _(pending: break-it results, suite results and review findings)_

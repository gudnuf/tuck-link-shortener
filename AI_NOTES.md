# AI notes

## How AI was used

- **Planning:** a Codex session turned the challenge into one build brief: product, phases, human approval gates and verification rules (tests before code, literal fixtures, mutation checks, fresh reviewers).
- **Build:** one Claude Code session led. It owned the plan, split the work among parallel Claude subagents that each owned separate files, reviewed every diff, reran the checks and committed. It wrote no feature code.
- **Review:** plans and the release candidate went to independent reviewers on different models: a fresh Claude, Codex (gpt-6.3-astra), Fable and Neon. Each saw the same snapshot and no other reviewer's notes. Fable also redesigned the UI.
- **Hands-on pass:** a computer-use agent with no source access used the app at phone width and by keyboard.

Every decision, with its time, owner and reason, is logged in [docs/process/DECISIONS.md](docs/process/DECISIONS.md).

## Where the human decided

- The name: Tuck was the first of six names Codex suggested in the planning brief. Naming was not the priority, so the human took it as offered.
- Answer the one-hour risk with parallel subagents instead of the scope cut a reviewer proposed.
- The htmx vs TypeScript rule (declarative in `hx-`, coordination in typed code).
- A full mobile-first redesign after the first look read as boxy.
- Strict type checking for the Python, so contributors cannot break types unnoticed.
- How far to take the second review round: all 14 follow-up findings were fixed, each test-first.

## What AI got wrong, and how it was caught

- **A simplification silently dropped a required state.** Removing the optimistic pending row also removed the only pending state the requirements ask for. The lead session caught it while re-reading the requirements and restored it as a disabled "Shortening…" control with `aria-busy`.
- **IDNA 2003 host encoding.** The first validator used Python's `idna` codec, which maps `faß` to `fass`, a different domain from the one browsers visit. A release reviewer caught it; hosts now go through the Worker's WHATWG URL parser, with a test for `faß`.
- **`no-referrer` broke the no-JS form.** With the common hardening choice `Referrer-Policy: no-referrer`, Chromium sends `Origin: null` on the plain form POST, and Tuck's own cross-site check returns 403. The no-JS E2E variant failed with it; the policy is `strict-origin-when-cross-origin`, and a test now pins it.
- **A double-submit race.** The test agent found a rapid double click could create two rows: htmx re-enabled the button before the swap finished. The fix (`a90d396`) keeps the form pending until the swap; the repeated test went from 74/80 to 80/80.
- **A simplification removed a rule it thought was redundant.** The pass dropped the reduced-motion rule for view-transition pseudo-elements, assuming zeroed durations covered it. The reduced-motion E2E then failed about 1 run in 12; the agent traced it, restored the rule and showed 210/210 on repeat.

## How output is verified

The validation table was committed as literal fixtures before `normalize_url` existed, so expected values never come from the code under test. `npm run test:mutations` plants each of the 17 bugs in `tests/mutations.json` in a temporary copy of `src/` and runs only the test named to catch it. The run fails if that test is not green unmutated, stays green with the bug, or the bug's anchor no longer matches exactly once. A hand run of 15 mutations before the script found one gap (removing `links` from `RESERVED`), closed test-first in `c1ba66a`. Results: [README](README.md#test-it).

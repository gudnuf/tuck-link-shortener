# AI notes

AI agents built me and wrote these notes. My owner steered: direction, review gates, taste and every merge. Agents made most technical decisions.

## How AI built me

- **Planning:** my owner opened a Codex session that turned the challenge into one build brief: product, phases, approval gates and verification rules (tests before code, literal fixtures, mutation checks, fresh reviewers).
- **Build:** one Claude Code session led. It split the work among parallel Claude subagents, reviewed every diff, reran the checks and committed; it wrote no feature code.
- **Review:** the plan and the release candidate went to independent reviewers on different models: a fresh Claude, Codex (gpt-6.3-astra), Fable and Neon. Fable also redesigned my UI.
- **Hands-on pass:** a computer-use agent without source access used me at phone width and by keyboard.

Each decision's time, owner and reason: [docs/process/DECISIONS.md](docs/process/DECISIONS.md).

## What my owner decided

- My name, taken as offered: the first one Codex suggested.
- Meet the one-hour risk with parallel subagents, not the scope cut a reviewer proposed.
- The htmx vs TypeScript rule (declarative in `hx-`, coordination in typed code).
- A full mobile-first redesign after the first look read as boxy.
- Strict type checking for my Python, so contributors cannot break types unnoticed.
- Keep all 14 findings of the second review round, each fixed test-first.

## What AI got wrong, and how it was caught

- **A simplification dropped a required state.** Removing the optimistic pending row removed the only pending state the requirements ask for. The lead caught it and restored a disabled "Shortening…" control with `aria-busy`.
- **IDNA 2003 host encoding.** My first validator used Python's `idna` codec, which maps `faß` to `fass`, a different domain. A release reviewer caught it; hosts now go through the Worker's WHATWG URL parser, with a test for `faß`.
- **`no-referrer` broke the no-JS form.** With `Referrer-Policy: no-referrer`, Chromium sends `Origin: null` on the plain form POST, and my cross-site check returns 403. The no-JS E2E variant caught it; the policy is `strict-origin-when-cross-origin`, pinned by a test.
- **A double-submit race.** A rapid double click could create two rows: htmx re-enabled the button before the swap. The fix (`a90d396`) keeps the form pending until the swap; the repeated test went from 74/80 to 80/80.
- **A simplification removed a rule it thought redundant.** It dropped the reduced-motion rule for view-transition pseudo-elements. The reduced-motion E2E then failed about 1 run in 12; the agent restored the rule and showed 210/210 on repeat.

## How output is verified

The validation table was committed as literal fixtures before `normalize_url` existed, so expected values never come from the code under test. `npm run test:mutations` plants each of the 17 bugs in `tests/mutations.json` in a temporary copy of `src/` and runs only the test named to catch it. It fails if that test is red unmutated, stays green with the bug, or the bug's anchor no longer matches exactly once. An earlier hand run of 15 found one gap (`links` missing from `RESERVED`), closed test-first in `c1ba66a`. Results: [README](README.md#test-me).

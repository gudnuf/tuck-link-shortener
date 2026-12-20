# AI notes

AI agents wrote the code and these notes. The developer chose the scope, tested the interface and approved the release.

## How AI built Tuck

- **Planning:** the human opened a Codex session that turned the challenge into one build brief: product, phases, approval gates and verification rules (tests before code, literal fixtures, mutation checks, fresh reviewers).
- **Build:** Claude Code led. It split the work among parallel subagents, reviewed every diff, reran checks and committed; it wrote no feature code.
- **Review:** the plan and the release candidate each went to four independent reviewers, each on a different model and none seeing another's review. One of the four also redesigned the UI.
- **Hands-on pass:** a computer-use agent without source access used the app at phone width and by keyboard.
- **Handoff.** Skydive checked the build status and coordinated the recording and evidence. Codex verified the merge and preview before recording a local demo.

## An exchange that changed the design

Trying the first form exposed a problem the plan missed. Opening the alias field moved the list, and the developer expected to type straight after the domain. The revised form keeps the alias visible beside the host. See the [decision log](docs/process/DECISIONS.md) and §4 of `docs/SESSION_EVIDENCE.md` in the separate `Tuck-session-evidence.zip` bundle.

## What the human decided

- The name Tuck: the first one Codex suggested.
- Hold the one-hour build target without cutting features. A plan reviewer proposed Phase 1 cuts to fit the time; the human rejected them and had the lead split the build into parallel subagent lanes, each writing its own files.
- The htmx vs TypeScript rule (declarative in `hx-`, coordination in typed code).
- A full mobile-first redesign after the first look read as boxy.
- Strict type checking for the Python, so type breaks get caught.
- Keep all 14 findings from Codex's follow-up release review, among them exception messages kept out of the logs, screen-reader feedback on a 503 and DNS label length limits. The human had asked for a trimmed set, then kept all 14 once the fix lane had finished them, each with a failing test written first.
- No Rust multiplatform client to run Tuck beyond the browser: wanted, but far outside the challenge's scope.

## What AI got wrong, and how it was caught

- **A simplification dropped a required state.** Removing the optimistic pending row removed the only pending state the requirements ask for. The lead caught it and restored a disabled "Shortening…" control with `aria-busy`.
- **IDNA 2003 host encoding.** The first validator used Python's `idna` codec, which maps `faß` to `fass`, a different domain. A release reviewer caught it; hosts now go through the Worker's WHATWG parser, with a test for `faß`.
- **`no-referrer` broke the no-JS form.** With `Referrer-Policy: no-referrer`, Chromium sends `Origin: null` on the plain form POST, and the cross-site check returns 403. The no-JS E2E variant caught it; the policy is `strict-origin-when-cross-origin`, pinned by a test.
- **A double-submit race.** A rapid double click could create two rows: htmx re-enabled the button before the swap. The fix (`a90d396`) keeps the form pending until the swap; the repeated test went from 74/80 to 80/80.
- **A simplification removed a rule it thought redundant.** It dropped the reduced-motion rule for view-transition pseudo-elements. The reduced-motion E2E then failed about 1 run in 12; the agent restored the rule and showed 210/210 on repeat. The redesign in `bf2503a` later removed the view transitions and the rule with them.

## How output is verified

Expected values are literals, never output of the code under test. The first 33 of 60 validation rows (`33f63c9`) predate `normalize_url` (`ab94755`); 27 came later. `npm run test:mutations` plants each of 21 bugs in a temporary copy of `src/` and runs only the test named to catch it. It fails if that test is red unmutated, stays green with the bug, or the bug's anchor no longer matches exactly once. An earlier hand run of 15 found one gap (`links` missing from `RESERVED`), closed test-first in `c1ba66a`. Results: [README](README.md#test-it).

---
name: tuck-change
description: How every change to Tuck is made, reviewed, kept in sync and shipped. Use before changing any code, UI, test, doc, dependency, command or process in this repo, however small.
---

# Making a change to Tuck

In this repo the process is the product. A change is done when it is built test-first, reviewed, and every file that describes it agrees with it. Write prose with `.agents/skills/tuck-writing`, then `.agents/skills/stop-slop`.

## 1. Before

- [ ] Read the behavior in `PLAN.md` (§4 holds routes, validation and click rules). If the change alters behavior, change PLAN.md in the same branch.
- [ ] UI or design: work through `.agents/skills/impeccable` with `PRODUCT.md` as its context.
- [ ] New or renamed ids, classes or `data-` names: edit `tests/fixtures/contract.html` first.
- [ ] Re-read the AGENTS.md Conventions and Gotchas that touch your files.

## 2. Build

- [ ] Write the test first. Expected values are literals, never output of the code under test. Run it and see it fail.
- [ ] Write the code; then run, in order:

```sh
npm run typecheck && npm run lint && npm run check:contract
npm run test:integration          # unit tests, then the real Worker over HTTP
npm run test:mutations            # each planted bug must turn its named test red
caffeinate -du nice -n 10 npm run test:e2e   # macOS; plain npm run test:e2e elsewhere
```

- [ ] Run one Playwright suite at a time on a machine; parallel runs make E2E crawl or look stuck.
- [ ] Push and wait for CI (`.github/workflows/ci.yml`, `nix.yml`). CI is authoritative: it runs Linux WebKit, which has failed where macOS passed.

## 3. Review

- [ ] Freeze a SHA. Every reviewer reads that snapshot, nothing newer.
- [ ] Send it to independent reviewers on different models, e.g. a fresh Claude, Codex and Fable. Reviewers share no notes and see no other review.
- [ ] Give all of them one prompt with one output format: severity, `file:line`, failure scenario, verdict (ship / ship with fixes / don't ship).
- [ ] Send no private material: no kickoff brief text, transcripts, local paths or secrets.
- [ ] Run Codex non-interactively with `codex exec ... < /dev/null`; without it, a background run hangs on stdin.
- [ ] Check each finding in the code and mark it confirmed, partly, false or already known. Then fix now, defer or cut. Log the counts and the reason.
- [ ] Fix test-first, as in step 2.

## 4. Sync

If you changed the left column, update the right one in the same branch.

| Changed | Update |
|---|---|
| Behavior, routes, validation | `PLAN.md` §4; README Decisions or Known limits |
| UI markup or states | `tests/fixtures/contract.html`; `PRODUCT.md`; README Known limits |
| `src/` or `client/` size or structure | AGENTS.md line counts (Conventions) and Repo layout |
| Commands, scripts, dependencies | AGENTS.md Commands and Stack; README Run it and Test it; `flake.nix`; `uv.lock` or `package-lock.json` |
| Tests or their results | README results table, refilled from CI on the pushed SHA with the command and short SHA; else `_(pending: what)_` |
| A decision | One line in `docs/process/DECISIONS.md` (below) |
| How AI was used, or an AI error caught | `AI_NOTES.md` |
| Process state: lanes, gates, reviews | `docs/process/STATE.md` |
| A new trap | AGENTS.md Gotchas |

Decision lines read `- HH:MM · decision · why · who`. Take the time from `date +%H:%M`, never an estimate. Write `human` only for calls the human made; agent calls are `lead`. Batch log pushes: each push cancels the running CI.

Last, search the docs for anything you removed:

```sh
git grep -nE 'OLD_ID|OLD_ROUTE|OLD_FLAG' -- '*.md' tests/fixtures/contract.html
```

Every hit is stale text to fix or delete.

## 5. Ship

- [ ] One branch per change. Merge the base in; never rebase, squash or force-push a pushed branch.
- [ ] Commits: imperative subject, body says what and why, no co-author trailers.
- [ ] PR description per AGENTS.md: "Already verified" (command and short SHA), "Needs your judgment" (yes/no questions), one decision.
- [ ] Agents open PRs; a human merges every PR into `main` or `dev`, with a merge commit. Phase 2 work goes to `dev`, never `main`.
- [ ] No deploy, preview or otherwise, without the human's explicit approval.

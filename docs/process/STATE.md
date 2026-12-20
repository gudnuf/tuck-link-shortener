# Tuck: how the build was run

The lead agent's checkpoints, condensed and kept to show how the build was orchestrated: one Claude Code session as meta-agent, subagent lanes doing the hands-on work, the human owning every merge.
Each decision and its reason is in [DECISIONS.md](DECISIONS.md). Times are PST on 2026-12-18, taken from `git log` where an older checkpoint disagreed.

## Planning and Gate 1 (13:50 to 14:53)

- **13:50 to 14:29, planning.** A separate Codex session turned the challenge into a private kickoff brief. 14:05: agent-native repo skeleton (`4059c43`). 14:31: build clock starts with an empty commit (`c951bc6`).
- **~14:36, meta-agent mode.** Human directive: the lead orchestrates and reviews artifacts; Claude subagents write the code.
- **Runtime probe.** Before choosing Python Workers the lead proved the risky parts: `UPDATE … RETURNING` through D1, exact 302 `Location`, 22/22 counts under 20 concurrent GETs, persistence across restart, HEAD not counted.
- **Plan review, four reviewers.** The same candidate plan, with no private brief text, went to the lead, Codex (gpt-6.3-astra), Fable and Neon; 0 sats spent. The lead accepted all 8 Codex findings and Fable's F1 to F5. The human rejected Neon's Phase 1 scope cuts and answered time risk with parallel lanes instead.
- **Gate 1.** PR #1 "Plan Tuck and define acceptance checks" (PLAN.md only, head `a2557f0`). The human approved the custom alias as the extra feature, the visual direction and the lane plan, chose real TypeScript over `@ts-check` JS, and approved eleven AI-risk guardrails. Merged at 14:53 (`5e0b25e`).

## Phase 1 build (14:53 to 15:47)

- **Contract freeze, 15:01** (`9113be6`). Lane 0 froze config, schema, route stubs and `tests/fixtures/contract.html`; validation fixtures landed before any code (`33f63c9`).
- **Parallel lanes A to D**, disjoint write scopes, lead commits after review. A: launch (`73db425`). B: core (`ab94755`) and D1 503s (`1a9c7c1`). C: design, theme and first-paint entrance (`d69305a`, `2c457e3`, `d85a7d3`). D: integration and E2E suites (`a7b55a1`, `bb75e10`). At the 15:16 checkpoint the lead reran integration 60/60, ruff, typecheck, contract check.
- **Human redirects during the build:** a class-based light/dark toggle; a fast first paint with no webfonts; docs drafted early on their own branch (PR #3, merged 15:39 as `87cea81`); the htmx-vs-TypeScript rule; live list updates from the PR #2 review (`d43fd1e`); a full redesign; a workers.dev preview (`04d604d`).
- **Process log moved into the repo, 15:19** (`25e8750`), scrubbed of job ids and local paths, at the human's request.

## Incident: accidental session end

During tmux pane cleanup, a grep for a lane name matched the lead's own pane and ended the lead session. Lanes D, F and the design lane stopped with it. The restart was checkpointed at 15:47 (`dc18e69`): Lane D's uncommitted tests were finished by a new test lane and the redesign started over. Pane cleanup now kills by explicit pane id only.

## Phase 2 starts in parallel, 15:47

The human stepped away and asked for Phase 1 to be finished for their review and Phase 2 to start meanwhile. `phase-2/nostr-cashu` branched from `dc18e69` with its own clock. Phase 1 is merged forward into it, never rebased.

## Phase 1 finish (16:12 to 18:11)

- **Test lane, 16:12** (`f9c382b`). Fixed a fresh-clone race that cancelled 58/62 integration tests (now 67/67) and a restart flake (10/10). Found a real double-submit race (4/40), fixed at 16:23 (`a90d396`, 80/80 on repeat).
- **Redesign "Shorthand", 16:13** (`c534a33`). A Fable lane using Impeccable replaced the layout the human found boxy and stacked. With the human away, the lead dropped the comp-review gate; the branch kept it reversible.
- **Lighthouse and hands-on pass at `05e3403`.** Lighthouse 13.9.0: home 100/100/100/100 on mobile and desktop, both themes, CLS 0. The hands-on pass found no blockers and 13 findings, fixed in the polish round (`bc3112a`, 16:48).
- **Break-it at `05e3403`.** All 15 hand-made mutations turned tests red; one gap closed test-first (`c1ba66a`).
- **Docs pass 2**, 16:52 (`26a79b0`).
- **Simplification, 17:19** (`ccf27e4`). `/simplify`, then code-simplifier, then a test audit, with a keep list. app.ts 134 to 113 logic lines; E2E 84 to 72 with mutation evidence for each folded test. Lead reran integration 67/67, E2E 72/72.
- **Release review at `964c821`**, the same four-reviewer mix with Codex on high. Codex said don't ship (3 blockers); the other three said ship with fixes. Every finding fixed test-first and merged at 18:09 (`766d350`): lead reran integration 96/96, E2E 100/100.

## Release follow-up (21:23 to 22:10)

- **Follow-up review.** Codex re-reviewed the fixes: 9 of 13 fixed, 4 partly, ship with fixes. The first run hung on stdin for three hours and was rerun. Demo rehearsal at `e3fcd2b` passed every step at 1280 and 360 px, with and without JS.
- **Fix round 2, 21:46** (`383bb90`). The human first trimmed the round to reachable findings; the lane had already finished all 14 test-first, so the human kept them. Two trim commits on the lane branch were never merged.
- **Human launch finding, 21:52** (`4261622`). In a real terminal, launch stopped at Wrangler's migration prompt, which the non-TTY tests never saw; with stdin closed the server started on an empty database. Local migrations are now noninteractive.
- **Types, 21:52** (`f41d5e0`). The human asked that contributors not break things unnoticed: pyright strict on `src/`, a `LinkRow` TypedDict and boundary Protocols. Lead-verified at `763cd4f`: typecheck 0 errors, integration 106/106, E2E 112/112.
- **Docs trim, 22:04** (`a767a91`). The human found the docs too long: README cut to 703 words, AI_NOTES to 489.
- **First-run failure, 22:09** (`ed4d678`). `wrangler: command not found` after a fresh `npm ci`: the bootstrap test reinstalled `node_modules` while parallel tests started wrangler. 106/106 on 5 fresh runs.
- **Design pass (in flight).** The human asked for fewer words and buttons: a live "Your link" alias preview replacing the disclosure, icon Copy and Refresh, the short link itself opening in a new tab, no dark-mode glow, and a full audit against the challenge's frontend criteria.

- **Evidence hygiene, 22:12** (`dbfd6d3`). The decision log's hand-written times had drifted up to an hour ahead of their commits; 76 labels were corrected from git blame, and log times now come from the clock. The global link list stays (the must-have lists every link); the README gives its privacy cost and the next step (`ee2ccab`).

## Polish and two tracks (22:24 to 23:21)

- PR #2 merged into main as a merge commit (16869e0); polish continues on `phase-1/polish` toward one PR to main.
- Merged into polish: WebKit E2E projects, `npm run test:mutations` (17 planted bugs, in CI), two small simplify passes (RESERVED is `links` and `assets`; `is_alias` dropped), `nix run` on Linux with a non-blocking `nix.yml` check, the Determinate installer line, the AI-generated name noted in AI_NOTES.
- A test audit found no slop; trims to the run matrix and four merged pairs are approved for after the design merge. A cold-reader audit found every must-have met and named the paperwork gaps.
- The design lane was stopped mid-run; its commits were pushed (d86e13e) and a fresh lane continues: polish merge, then Share, QR and long-host handling.
- Two tracks from here: `main` is the submission only; `dev` holds notes, Nostr and Cashu and auto-deploys to an isolated tuck-dev Worker. Migrations on dev only append. The human merges every PR.

## Reviews, design merge and the verifiable deck (23:21 to 23:50)

- The design pass merged into polish (54a88e4); PR #6, the folded-T logo, merged as 2e2dfc8 and was deployed to tuck-preview for the recording. CI is red on one E2E test, preview.spec.ts:63, which the design lane is fixing.
- The README's by-hand steps were removed (7545be4).
- PR #4 review (Claude, Fable, Neon; Codex refused by its cyber filter): merge into dev after the blockers. The main blocker: a slow mint can take a payer's token after the Worker has released the order. Running the wallet and bot on Workers is feasible with caveats; a wasm32 build spike is under way.
- Notes is parked at 56ac5f7 (migration 0004, its own save-error message) until dev has PR #5 and PR #4.
- New dev feature: coarse click metadata (country, device, browser, bot, referrer host, hour; no IP or raw UA), on feature/clicks.
- The human's mobile feedback: rows are too wordy; the click count becomes an icon plus a number.
- The deck becomes a verification tool: every claim cites a SHA, path or command, and it is written as a briefing to the human, with honest attribution.

## Overnight: the human's feedback in, CI green, final review (23:50 to 01:29)

The human asked for all their feedback and UI polish in Phase 1, the docs rewrite in Tuck's voice as its own PR, and a setup that works on any likely reviewer machine, then went to bed.

- Design merged (a08dc3d): Share and QR per row, hosts cut from the start, phone rows on two lines with an icon count. The CI failure in preview.spec.ts was two real bugs: a three-line error slot that Linux fonts overflow, and a test wait that rejected on a cancelled WebKit animation.
- A second Linux-only WebKit failure was a real 1px clip (f33b1be); a third lane found and fixed a focus race, where htmx moved focus 20 ms after a swap (1e45ff9).
- Docs cleanup merged (5512bb3); the Tuck-voice rewrite is PR #7 into phase-1/polish, waiting for the human.
- Approved test trims merged (3e687fd): 356 to 268 E2E runs.
- Setup checked on macOS with and without Nix, Ubuntu and WSL2; native Windows fails upstream, so the README says use WSL2. nix.yml now also runs on macOS.
- Polish CI went green at cbf76ad and again at 15299bd. Local E2E needs `caffeinate -du`: display sleep stalls WebKit.
- The PR #4 review is posted as a comment. The Workers spike (p2/workers-spike 5b2a6fd) says port, about 6 days.
- The deck became a briefing to the human, audited claim by claim by a separate agent (12 of 179 failed, all fixed).
- Final release review at 15299bd by Opus, Codex, Fable and Neon: all "ship with fixes", no blockers. Triage verified 34 findings; 13 are being fixed, 14 deferred.

## Morning: focus rings, the redesign and cleanup (from 09:00, 2026-12-19)

- The human's UI feedback: a ring after clicking Copy, Share or QR, and Copy lighting up after create. Fixed in p1/focus-rings (6fa9a03, then 4cfe80c for Linux WebKit's QR opener); CI green at 5df4dca.
- The human merged PR #5 (dev deploys) and asked for a cleaner create flow. A designer lane made four mockup directions, then the final design: the ticket view at /links/<code>, rows that open it with only an inline Copy, the alias rule only in its error, Save image per device, and green-black dark tokens. The human made it part of the submission.
- PR #7 merged after the human's review: "my human" replaces "my owner", and the session count is gone from AI_NOTES.
- Answers: note bodies are encrypted, the alias price is 10 sats net, the list stays global. Fourteen remote branches deleted.
- The redesign lane (p1/ticket) is building, tests first: contract 0792ba9, failing server tests e807a61.

## Midday: redesign, skills and docs review (to 12:30, 2026-12-19)

- Docs: PR #7 merged, then the persona dropped for objective voice (39a7cfe); README review edits (7b5204f) and AI_NOTES review fixes (72f101d).
- Skills ship for any harness in .agents/skills (tuck-writing, stop-slop, impeccable, tuck-change) with .claude/skills links; Impeccable's helper agents and a public PRODUCT.md are committed.
- The ticket redesign with server-drawn QR (segno 1.6.6) merged at 0e400cd; CI green. Pagination stays a known limit.
- Running: p1/ticket-2 (the human's six review items plus the no-shift error slot) and p1/llms-txt.

## Afternoon: round 2, llms.txt, the manifest and reviews (to 13:20, 2026-12-19)

- Merged /llms.txt (a8e7caa), redesign round 2 (12f5790) and the web app manifest (6ea6219) into polish; CI green on each branch. A stray screenshot from round 1 was removed (b8830db).
- README: unchecked domains as a known limit; Wrangler kept over `cf` 1.0, which does not cover Python Workers.
- Two independent reviews of c976cdf (Opus, Codex): no high findings; 4 overlapping. One lane (p1/review-fixes) fixes them, sweeps stale text and takes the human's UI review: whole no-JS controls, theme toggle and About in the footer, and the ticket notches restored with an outline that traces them.

## Phase 1 release

[PR #8](https://github.com/gudnuf/tuck-link-shortener/pull/8) merged into main on December 19 at 15:16 PST. The reviewed head `f5eb707` and merge `504f429` have the same Git tree. The separate [release log](https://github.com/gudnuf/tuck-link-shortener/commit/0c254442d038dd2b019311e0c7e8e2c41a13f0fe) on `phase-1/polish` records the preview deployment. Phase 2 remains separate in PR #4.

The deployment used a clean checkout of main. The preview CSS and compiled JavaScript matched the release build. The first recording used a gallery of design mockups. The final product demo uses a fresh local database and redirects to a sample presentation slide. Both recordings used the same app revision. The [README](../../README.md) names the recording and session evidence files.

## Local submission checks

An isolated worktree based on `504f429` used the installed Playwright browsers and local Wrangler with fresh D1 state. The commands below use the repository’s test selectors. The local runner supplied the server and ports separately to avoid dependency sync.

- **Overflow.** `playwright test tests/e2e/interaction.spec.ts:14 --project=chromium-desktop --workers=4 --repeat-each=16` failed six times before the change. A separate 24-run diagnostic found five early overflows. Each occurred before the stylesheet was attached. All 24 fit after page load. The revised test waits for load, checks the stylesheet and retains the strict width comparison. With `--workers=4 --repeat-each=12` across all four projects, 48 of 48 passed.
- **Focus ring.** `playwright test tests/e2e/preview.spec.ts:274 --project=webkit-mobile --workers=3 --repeat-each=36` passed 36 of 36. The earlier CI failure remains unexplained. The assertions are unchanged.
- **Regression checks.** `playwright test tests/e2e/interaction.spec.ts tests/e2e/preview.spec.ts --workers=4` passed 84 of 84. Forcing the destination onto one line and removing the error ring in a disposable copy made both tests fail on Chromium desktop and WebKit mobile.
- **Separate page error.** The intermittent page error has not been reproduced. `8a4ebd6` added stack logging so a recurrence can be traced.

The developer supplied the active-time estimate in the [README](../../README.md). The build log includes overlapping work and unattended runs. A physical-phone check and the refresh accessibility limitation remain open.

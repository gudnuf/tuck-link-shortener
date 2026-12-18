# Tuck — decision log (source for AI_NOTES.md)

Private working log. AI_NOTES.md is drafted from this at Gate 2; scrub before copying
(no brief text, job ids, local paths, raw reviews). Times PST, 2026-12-18.
Format: time · decision · why · who decided · alternatives rejected.

## Planning (Codex session, 13:50–14:29)
- 13:50 · Planning started in Codex; produced the private kickoff brief. · Separate planning from build. · human

## Build session (Claude Code, from 14:30:49)
- 14:05 · Agent-native repo: AGENTS.md canonical, CLAUDE.md/GEMINI.md symlinks. · Any harness gets the same context. · human
- ~14:36 · Lead runs as meta-agent; Claude subagents do hands-on work; lead reviews artifacts, never self-report. · Keep strategic context clean; verify via outputs. · human
- 14:3x · Runtime probe before committing to Python Workers. · Biggest unknown was Python↔D1 interop under Pyodide. Result: UPDATE…RETURNING atomic, 22/22 concurrent clicks, restart persistence, HEAD no-count. · lead
- 14:3x · Python Worker + local D1, server-rendered HTML + htmx 2.0.11 vendored, no SPA. · Challenge prefers Python; HTML-only browser boundary keeps it small. · lead
- 14:3x · Redirect = one `UPDATE … SET clicks = clicks + 1 … RETURNING url`. · Atomic, no read-modify-write race, redirect and count can't disagree. · lead (probe-verified)
- 14:3x · 302 + Cache-Control: no-store, never 301. · 301 is cached by browsers, so repeat clicks would go uncounted. · lead
- 14:3x · Cross-model plan review: Claude, Codex (gpt-6.3-astra), Neon and Fable via free private MaxPlayer jobs; same synthetic plan, no brief, 0 sats. · Independent perspectives without leaking private material. · human (added Fable; required Astra 6.3)
- 14:3x · Accepted all 8 Codex findings (pinned lockfiles, writable Nix cache, strict normalize_url, HX-Retarget, hx-sync, explicit dispatch/405, isolated test harness). · Each was a concrete failure mode. · lead
- 14:3x · Accepted Neon's Phase 2 findings (persist before swap + NUT-09, idempotent change claim, receive-then-send default). Rejected Neon's Phase 1 cuts. · Human: answer time risk with parallel lanes, not scope cuts. · human
- 14:4x · Accepted Fable F1–F5 (success hand-off, /links 303+Vary, ordered normalize_url, Phase 2 state machine, namespace/reserved words). Kept "Clicks" label over "Visits". · Matches challenge wording; README defines it. · lead
- 14:4x · Extra feature = optional custom alias. · Useful for links spoken aloud / on slides; built only after core is green. · lead, approved by human at Gate 1
- 14:4x · Visual direction "Folded paper" via Impeccable. · Product idea = long thing tucked small; calm single accent. · lead, approved by human
- 14:4x · Parallel worker lanes (0 contract, A launch, B core, C design, D verification) with disjoint write scopes + protect order. · Hold one-hour target without cutting scope. · human directive
- 14:4x · Non-ASCII URLs encoded (IDNA host, percent-encoded path), not rejected. · More useful; still emits ASCII Location. · lead (human did not object)
- 14:4x · Impeccable hooks skipped. · Keep tooling local, nothing shipped. · lead
- 14:50 · PR description: agent-verified vs needs-judgment, one decision. · Human reviews reasoning, not code. · human
- ~14:50 · Client code = real TypeScript bundled by pinned esbuild (was @ts-check JS). · Human preference for real TS. esbuild over Vite: one command, no second dev server competing with Wrangler; output git-ignored, built by bootstrap. · human (TS) / lead (esbuild)
- ~14:50 · Clicks count chat unfurlers; no User-Agent bot filter. · Filtering is guesswork; simple and documented beats clever. · lead, explained to human
- ~14:52 · Pre-build AI-pitfall research (3 parallel agents: interviewer pitfalls, stack gotchas, plan red-team). · It's a coding interview; AI-typical failures cost points. Two agent claims rejected after checking against the probe (workers-py version, missing-row None). · human asked
- ~14:53 · Adopted guardrails 1–11: break-it test check, tests-before-code fixtures, size budget (src ≲400 lines, app.ts ≲80), dead-code checks, extra XSS paths, cross-site POST 403, single counter writer, stack rules, loopback self-loop rejection, contract.html, demo rehearsal + port check, README security notes + SHA-cited claims, walkthrough for the human. · Target the specific ways AI-built submissions fail review. · human approved
- ~14:53 · Simplified refresh to a list re-fetch on tab return; dropped pending row and generation guard. · Complex client state = flaky tests, hard to explain. · human approved
- ~14:53 · Prefetch counts like any GET. · Skipping it undercounts when the prefetched redirect is used. · human approved
- ~14:53 · Rejected: moving Phase 2 to its own doc (brief allows one plan doc); merging launch lane into Lane 0; dropping Nix writable cache (needed for `nix run github:`). · lead
- 14:54 · PR #1 merged with a merge commit (no squash). Phase 1 started on phase-1/web. · Preserve reviewable history. · human approved
- 15:0x · Restored an explicit pending state as a pending *control* (button "Shortening…", disabled, aria-busy) after the 14:53 simplification dropped the pending row. · Re-reading the requirements for the README outline showed the requirements ask for a pending state; the simplification had silently removed it. AI_NOTES candidate: AI omission caught by re-checking against requirements. · lead
- 15:1x · Docs quality: installed stop-slop (MIT, pinned commit, project-local and git-excluded, read before installing) as an editing pass for README/AI_NOTES/PR text; kept local tools for the rest: Impeccable `clarify` for UI copy, claude-md-improver for AGENTS.md. Adopted Tuck doc rules (below) instead of stop-slop's essay rules wholesale. · Human asked for docs that aren't AI filler. stop-slop's "no passive voice / no adverbs" is essay dogma; technical docs keep precise passives where the actor doesn't matter. · lead
- 15:1x · Renamed src/html.py → src/markup.py. · Lane 0 found `src/` is on the Worker import path, so html.py shadowed the stdlib `html` and broke `from html import escape` (circular import). AI_NOTES candidate: real AI error caught by running it. · lead
- 15:1x · Open control targets the short URL; destination shown as escaped text, never an href. · Opening from the list should count a click (demo flow), and never rendering stored URLs as hrefs removes a whole XSS path. · lead
- 15:1x · htmx 422/409 response rules use error:false. · htmx logs console.error for error:true rules and E2E fails on console errors. · Lane 0, accepted
- 15:1x · TypeScript pinned 7.1.2 (native compiler). · Current stable; typechecks clean. · Lane 0, accepted
- 15:06 · Docs drafted now on a separate branch (docs/phase-1 → PR into phase-1/web) in a git worktree, with explicit "pending" markers; second pass after Phase 1 completes. · Human asked for docs early; a worktree keeps the docs writer out of the lanes' shared working tree. · human (early docs) / lead (worktree, PR base)
- 15:06 · Human cue: start Phase 2 when Phase 1 is done, in parallel with the final docs pass. Phase 2 time tracked separately, never counted toward the one-hour claim. · human
- 15:1x · AGENTS.md D1 gotcha corrected: SDK 1.9.7's binding wrapper already returns Python values, so `.to_py()` on `.all().results` breaks. · Lane B found the plan/probe note was stale (probe used `hasattr(row,"to_py")`, which hid it). Another AI_NOTES candidate. · Lane B finding, lead fixed doc
- 15:2x · Writing standards saved as a repo-local `tuck-writing` skill (.claude/skills, git-excluded) plus a short "Writing standards" section in AGENTS.md (committed; read by Claude, Codex, Gemini). · Human asked for reusable shared standards. The brief forbids shipping skills/tooling in the app, so the full skill stays local and AGENTS.md carries the rules every harness sees. · human (ask) / lead (split)
- 15:2x · Failure UX: random-code collisions retry silently on the server (≤5, then 503); taken alias = immediate 409, no retry; client never auto-retries POST (not idempotent: a retry after a slow success duplicates the link); htmx timeout 10 s (default is none, so a hung request would spin forever); D1 errors → 503 with input kept, never a raw 500. · Human asked how failures look to the user; reviewing it found the missing timeout and unhandled DB errors. · human question / lead
- 15:2x · Lane C design committed (d69305a): paper #f5f1e8, ink #1c1a17, accent #e8501a (fills/focus), accent-ink #a8350a (text); system grotesque + mono; 3 extra tokens approved (paper-raised, accent-wash, accent-ink); neutrals tinted toward the accent hue (one hue). · Lane C, approved
- 15:2x · Light/dark theme: class-based (`html.theme-light|theme-dark`, no class = follow prefers-color-scheme); only color tokens change per theme; server sets the class from a `theme` cookie (allowlisted) so first paint is right with no inline script; toggle rendered hidden and revealed by JS (no-JS users get the system theme). Not the challenge "addition" (that's the alias); it's UI polish. · Human asked for a class-based toggle; cookie over localStorage avoids a flash of the wrong theme without an inline script. · human (feature) / lead (cookie, contract)

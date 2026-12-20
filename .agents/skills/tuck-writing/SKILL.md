---
name: tuck-writing
description: Tuck's writing standards for README.md, AI_NOTES.md, PLAN.md, AGENTS.md, code comments, docstrings, commit messages, PR descriptions and UI copy. Use whenever writing or editing any prose or comment in this repo, and before handing docs to the lead.
---

# Tuck writing standards

The reader is an interviewer or a reviewer with little time. Every sentence must tell them something they can check or act on.

## Rules for all prose

1. **Every claim has evidence or a pending marker.** A result names the command and the short SHA that produced it ("`npm run test:integration` on `abc1234`: 31 passed"). If something is not measured yet, write `_(pending: what)_`. Never invent results, timings or coverage.
2. **Say it once.** PLAN.md holds the plan. README.md holds setup, decisions, verification and limits. AI_NOTES.md holds how AI was used. Link to another doc instead of repeating it.
3. **Specific over vague.** Name the statement, header, status code or file. "302 with `Cache-Control: no-store`" beats "proper caching".
4. **Lead with the point.** No throat-clearing ("Here's the thing", "It's worth noting"), no meta-commentary ("This section explains"), no pull-quote closers, no "not X, it's Y" framing, no em dashes, no emoji, no badges, no marketing adjectives.
5. **Short over complete.** Tables for comparisons, lists for steps, prose for reasons. Cut any sentence the reader would not miss.
6. **Honest about limits.** Unverified, partial and failed items are stated plainly in the place a reader would look.
7. **Private material stays out.** No local absolute paths, job ids, emails, secrets, transcripts, or text from the private brief.

Passive voice and precise adverbs ("atomically", "exactly") are fine in technical docs when the actor doesn't matter.

## Per document

| Document | Standard |
|---|---|
| README.md | Follows the challenge's order: working time first, run it, what it does plus the addition (who benefits, why), decisions and tradeoffs (non-obvious only), verification table (layer, what, how, result with SHA), limitations and UI gaps, with more time, assumptions. Objective voice: say AI agents wrote the code and docs, name no model, and credit the human only with decisions DECISIONS.md marks `· human`. |
| AI_NOTES.md | A few bullets: tools and roles, the one exchange that mattered most, real AI errors with how each was caught and fixed, how output was verified. Tools by name, no model names. Under ~40 lines. |
| PLAN.md | The single plan. Checklists are observable: each item names its check. Verified facts are separate from assumptions. |
| AGENTS.md | Instructions an agent needs before touching code: layout, commands, conventions, gotchas. No narrative. |
| Code comments | Explain why, never what. Delete comments that restate the line. Docstrings only where a contract is not obvious from the signature (e.g. `normalize_url`). |
| Commit messages | Imperative subject under ~60 characters; body says what changed and why. No co-author trailers. |
| PR descriptions | "Already verified" (brief evidence), "Needs your judgment" (yes/no questions), one decision. Detail lives in the docs, not the PR. |
| UI copy | Say what happened and what to do next. Error messages state the rule ("Use an http or https link"). Labels match the domain ("Clicks"). |

## Before handing off

Run the `stop-slop` skill as an editing pass, then check:

- [ ] Every result cites a command and SHA, or is marked pending.
- [ ] Nothing is repeated from another doc.
- [ ] `grep -nE "/Users/|/private/|@.*\.(me|com)"` finds nothing private.
- [ ] No em dashes, no emoji, no throat-clearing openers.
- [ ] A reader skimming headings and first lines gets the whole story.

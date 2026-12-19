# Click details: plan

Experimental, on `dev` only. Each redirect adds one coarse record of what kind of visitor followed the link, never who. The human chose "coarse only". Phase 1's [PLAN.md](../../PLAN.md) lists analytics beyond the click count under "Never", so this feature stays off `main` until the human decides otherwise.

## What is recorded

One counter row per link, UTC hour and visitor class, in `visits` ([migrations/0005_clicks.sql](../../migrations/0005_clicks.sql)):

| Column | Source | Kept as |
|---|---|---|
| `hour` | the Worker clock | UTC, truncated to the hour: `2026-12-18T14` |
| `country` | `request.cf.country` | two-letter code; `''` for unknown or `XX` |
| `device` | User-Agent | `mobile`, `tablet` or `desktop` |
| `browser` | User-Agent | `chrome`, `safari`, `firefox`, `edge`, `samsung`, `opera` or `other` |
| `bot` | User-Agent, plus `cf.botManagement.verifiedBot` when present | `0` or `1` |
| `referrer_host` | `Referer` | host only, lowercased, no port; `''` when absent or not http(s) |
| `count` | | `+1` per visit for the same key |

The write is one upsert, `INSERT … ON CONFLICT (code, hour, country, device, browser, bot, referrer_host) DO UPDATE SET count = count + 1`, so rows grow with distinct classes per hour, not with visits.

## What is never recorded

The IP address, the raw User-Agent, the full referrer (path, query, fragment), city, region, postal code, ASN, coordinates and time zone. None of them has a column. [tests/unit/test_visits.py](../../tests/unit/test_visits.py) checks the column list against a literal and checks that a request carrying all of them binds only the classes above.

Why: a per-link breakdown by country, device, browser and source answers "where did my link travel" without building a visitor log. With no IP and no raw User-Agent, a row cannot single out a person, and there is nothing worth retaining or deleting per visitor.

## The redirect stays as it was

- The hot path is unchanged: `UPDATE links SET clicks = clicks + 1 WHERE code = ? RETURNING url`, then a 302 with `Cache-Control: no-store`.
- The upsert runs after the response through `ctx.waitUntil`. `visits.record` catches and logs every error (`tuck: click details failed: <type>`, no message), and scheduling is guarded too. A broken `visits` table still yields a 302 and a counted click.
- `HEAD` records nothing, and neither does the stats page.

## The stats page

The click count in each row links to `/<code>/stats`, a server-rendered page covering the last 14 days: clicks per day, then the top five countries, devices, browsers and referrers as CSS bars. It has no JSON route and no chart library. An unknown code gets the 404 page.

## Decisions

- **No bot score.** `cf.botManagement.score` needs Enterprise Bot Management, and wrangler dev's stored cf data scores every local request 1. Only `verifiedBot` and the User-Agent mark a bot.
- **Table name `visits`.** A guardrail in `tests/integration/source-rules.test.mjs` refuses any write statement that mentions `clicks`, which protects the redirect statement.
- **The clock is read in Python.** The hour key is built before binding, so the unit tests pass a literal time.

## Not verified

- `request.cf` outside local dev. Locally, wrangler serves one stored cf object, so every visit reads country `US`. _(pending: a deployed preview with real traffic)_
- `ctx.waitUntil` on a deployed Worker. It works under `pywrangler dev` (see `tests/integration/visits.test.mjs`). _(pending: preview deploy)_

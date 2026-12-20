# Product

<!-- impeccable:product-schema 1 -->

> Source: [README.md](README.md) and [PLAN.md](PLAN.md). Update this file when either changes what Tuck does or who it serves.

## Platform

web

## Stack

Python Cloudflare Worker (pywrangler) with local D1. Server-rendered semantic HTML, handcrafted CSS, htmx 2.0.11 served locally, and strict TypeScript in `client/app.ts` only where browser coordination reads more clearly in code. QR codes are drawn on the server. No webfonts, no CDN.

## Users

People mid-task who need a short link now: writing a message, presenting a slide, sharing from a phone. They paste, copy and move on, then come back later to see whether the link was used.

## Product Purpose

Turn a long URL into a short link, redirect visitors with a 302, count each redirect, and list every link newest first on one page (`/links`; the home page shows the five newest). Success: the user trusts the destination, copies the result at once, and recognizes their link and its count when they return.

## Positioning

A calm single-surface utility: one field, one action, one honest list. The memorable moment is the long URL being tucked into a short link. An optional alias (`/demo-day`, not `/k7m2qx`) serves links read aloud or copied from a slide.

## Operating Context

Repeated quick use on a wide desktop and on a 360px phone, by touch, keyboard and screen reader. Short links get pasted into chats, slides and documents, opened in new tabs, and scanned from a QR code. Users return to the same tab to check counts, which refresh in place.

## Capabilities and Constraints

- Create with a random six-character code or an optional lowercase alias. A create lands on the link's ticket at `/links/<code>`: the short link with Open, the destination as escaped text, code, created time, clicks, a QR code, Copy link, Share and Save image. The QR code opens full size in a modal.
- One global list, newest first: the five newest at `/` under "Recent links", every link at `/links`. Each row links to its ticket and has a Copy button. No accounts.
- Every GET of a short link counts as a click; reading a ticket never does.
- URL validation happens on the server and its messages state the rule. Unknown codes get a designed 404.
- Works without JavaScript; htmx enhances the same routes. Without it, a control that needs the script is hidden, never shown half-working. Share and some image actions need browser support.
- No AI in the product, no analytics beyond the click count, no JSON routes.

## Brand Commitments

- Name: Tuck, with a small original mark (a T with a folded corner) used as the favicon.
- Personality: precise, quiet, a little playful.
- Direction "Shorthand" (PLAN.md §3): a steno-pad green ground and blue-black ink in light mode, a green-black ground and pale green ink in dark mode. Cobalt marks only the live action; red is reserved for errors and the mark's folded corner.
- No marketing hero, decorative dashboard or fake stats.

## Evidence on Hand

None. No users, testimonials, metrics or brand assets beyond the mark. Do not fabricate any.

## Product Principles

1. The URL field and Shorten are the focal point at 360px and on a wide desktop.
2. Show only what the server confirmed: real codes, real counts.
3. Every state is designed: empty, pending, success, validation error, network failure, clipboard failure, list unavailable, not found.
4. Motion never delays the user; reduced motion gets the same result with no animation.
5. Fast for repeat use: keyboard-first, touch-friendly, legible.

## Accessibility & Inclusion

WCAG AA contrast, a visible focus ring of at least 3:1 on every control, keyboard-complete flows, live-region announcements for async results, and `prefers-reduced-motion` respected. Color never carries meaning alone.

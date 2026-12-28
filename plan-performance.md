# Plan — Website Performance (low-bandwidth first)

> Reference bar: **mcmaster.com** (Akamai CDN, critical CSS inline, hover-prefetch, service worker, LCP ~174 ms) · Users: **slow PH mobile connections**

## 1. Performance budget (the contract)

| Metric | Target | Enforced by |
|---|---|---|
| TTFB (public page, edge-cached) | **< 200 ms** | Vercel logs |
| LCP on **Slow 4G** simulation | **< 1.5 s** | Lighthouse CI per PR |
| CLS | **0** | fixed dimensions everywhere |
| HTML (booking page) | **< 40 KB** gzip | CI size check |
| First Load JS (public pages) | **< 50 KB** gzip | `size-limit` in CI |
| Total page weight | **< 250 KB** | Lighthouse |
| Third-party requests | **0** | — |

A PR that blows a budget **fails CI**. Enforced from **M0 onward**, not bolted on.

## 2. Rendering: server-first, JS-last (the McMaster lesson)

- **Server Components by default** — public pages ship HTML, not a JS app that builds itself in the browser. Zero hydration for menu/about/booking shell.
- **`"use client"` only for genuinely interactive bits** (date picker, slot grid).
- **Progressive enhancement via server actions** — booking form is a real `<form>`; it works **even if JS never loads**. On a failing network that's a booking vs a bounce.
- **SSG + ISR** for public pages: pre-rendered, served from Vercel edge (like McMaster's CDN-cached HTML), revalidated hourly; `revalidateTag('hours')` when hours change.
- **Admin pages: `no-store`** — session-protected, never edge-cached.
- **Slots/availability: ≤30 s freshness** via `revalidateTag`, invalidated on every booking → nobody sees a stale last slot.

## 3. Caching ladder

```
Vercel Edge (static HTML / ISR)      ← public pages, hours, menu   [minutes–hours]
Immutable assets (*.hash.js/.css)    ← never re-fetched            [1 year]
Browser HTTP cache (ETag / SWR)      ← repeat visits instant
Next data cache (revalidateTag)      ← config tables, slot lists
Service worker (OPTIONAL, M5 stretch)← McMaster-style ~7 ms repeat loads
```

- Hashed assets: `Cache-Control: public, max-age=31536000, immutable` (Vercel default).
- HTML: **stale-while-revalidate** → repeat visitor sees the page instantly while it refreshes.
- **Prefetch on hover/viewport** — Next `<Link>` native prefetch, eager on booking-flow links (McMaster's signature move).
- SW skipped for MVP: HTTP caching gets ~90% of the win; SW risks stale slot data. Revisit in M5.

## 4. Payload minimization

- **JS:** no client-side data fetching for first paint, no lodash/moment (native `Date` / tree-shaken `date-fns`), no carousel/animation libs. Every client component is a budget line item.
- **CSS:** Tailwind purge → few KB; Next inlines small critical CSS automatically.
- **Fonts:** one self-hosted subset via `next/font` (Latin, one weight, `display: swap`, metric-matched fallback → zero FOUT shift); system stack = 0 bytes if branding allows. **No icon fonts.**
- **Images:** `next/image` with **explicit width/height** (McMaster's no-jank rule → CLS 0), AVIF/WebP, correct `sizes`, `priority` only on LCP hero. Hero ≤ **60 KB**; logo inline SVG.
- **Zero third parties:** no chat widgets, tag managers, marketing pixels. Vercel Speed Insights is edge-collected and tiny; nothing loads from another origin → fewer DNS lookups and failure points.
- **Brotli + HTTP/2** (Vercel defaults), HTTP/3 on. **One origin** for everything — splitting asset domains (as McMaster does) adds DNS round-trips we can't afford.

## 5. Making the network shorter

- **Vercel function region = `sin1` (Singapore)** — static is edge-served, but dynamic TTFB (availability, booking POST) is function-region-bound. Biggest single win available.
- **Neon region = Singapore** — Manila↔SG ≈ 30–40 ms RTT.
- **One round trip per interaction** — server actions return the updated UI in the same response (no JSON fetch waterfall). Booking confirm = 1 POST.
- **Tiny DOM** — shallow markup; slot grid = plain HTML rows.

## 6. UX while the network hurts

- **Optimistic UI** — tapping a slot highlights instantly; spinner only if >300 ms.
- **Skeleton rows** for slot lists (no layout shift, no spinner-flash).
- **Form submittable without JS** (progressive enhancement above).
- Explicit dimensions everywhere → nothing reflows as slow assets arrive.

## 7. Enforcement & monitoring

- **Lighthouse CI per PR** — throttled to Slow 4G + mid-tier phone (not desktop broadband).
- **`size-limit`** on First Load JS.
- **Post-launch RUM:** Vercel Speed Insights → p75 LCP/INP/CLS from *real* visitors on *real* PH networks. Tune from field data.

## 8. Deliberately not doing (McMaster ethos)

Video backgrounds · carousels · chat widgets · animation libraries · web fonts beyond one file · client-side routers for first paint · marketing pixels · any byte the user didn't ask for.

**Expected outcome:** ~30 KB HTML + ~40 KB JS + one ~50 KB hero → **sub-1.5 s LCP on Slow 4G**, near-instant repeat visits — the mcmaster.com feel, built with Next.js conventions.


## 9. Availability freshness versus booking correctness

The 30-second slot freshness target in §2 is a presentation/performance target, not a guarantee that a displayed slot remains available until submission.

- Public availability may be cached or revalidated for up to 30 seconds to keep the booking page responsive on slow mobile networks.
- Every booking submission must perform an authoritative availability recheck inside the database transaction immediately before committing the reservation and all table assignments.
- The database overlap constraint is the final concurrency safeguard. If another guest wins the race, return a concise “this slot was just taken” response and refresh the affected availability.
- Invalidate or revalidate the relevant availability cache after reservation creation, staff confirmation, cancellation, expiry, seating, completion, no-show, table changes, operating-hours changes, and closures.
- Do not allow cached availability, optimistic UI, or a delayed expiry worker to decide whether a booking can commit. Expired pending requests must be treated as inactive by the authoritative query even if background cleanup is late.
- Keep the user-facing response lightweight: preserve the single-submit flow, avoid extra client-side fetch waterfalls, and show a recoverable message when the transaction rejects a now-unavailable slot.

These correctness checks do not change the performance budgets in §1; they define the safe boundary for cached data.

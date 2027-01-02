# Dine Reserve System — Master Plan

> Single-restaurant online reservation system. Public booking page + staff admin dashboard.
> Target a low-cost demonstration deployment; confirm eligible production hosting. Performance target: mcmaster.com-class speed on low-bandwidth connections.

**Date:** 16 December 2026 · **Status:** Planning — technology stack proposal pending team review

---

## 1. Scope

- **Single restaurant** (one venue, one config), not multi-tenant.
- **Public users:** browse availability and submit a pending request — no accounts; confirmation email follows staff approval.
- **Staff users:** sign in with Google, manage reservations, tables, operating hours, closures.
- **Low-cost infrastructure** — free-tier development/demo target where eligible; validate provider limits and commercial-use terms before launch.

## 2. Tech stack

The [formal technology stack and application architecture proposal](docs/technology-stack.md) expands this inventory into frontend/backend responsibilities, module boundaries, page routes, HTTP endpoints and selection rationale. Review it before M0; it is not an implementation or approval record.

| Layer | Choice | Why |
|---|---|---|
| App | **Next.js (App Router) + React + TypeScript (strict)** | One codebase, one deploy; server actions + targeted route handlers. Select a supported stable/LTS major at M0. |
| DB | **Neon Postgres (free) + Drizzle ORM** | Serverless driver, type-safe queries, migrations in git |
| UI | **Tailwind CSS + shadcn/ui** | Fast, professional defaults, tiny purged CSS |
| Auth | **Better Auth + Google OAuth only** | See [plan-auth.md](plan-auth.md) |
| Email | **Resend (free tier — verify daily and monthly caps, see §4)** | Confirmations, cancellations, admin alerts |
| Rate limit | **Upstash Redis (free)** | Auth/booking spam protection |
| Hosting | **Vercel (eligible plan)** | Auto deploy from GitHub, HTTPS, preview URLs per PR |
| Errors | **Sentry (free tier)** | Prod error tracking |
| Package mgr | **pnpm** | Fast, strict `node_modules`, single lockfile |
| Lint/format | **Biome** | One tool instead of ESLint + Prettier |
| Tests | **Vitest** (unit) + **Playwright** (e2e) | Availability engine unit-tested; one end-to-end booking flow |
| CI | **GitHub Actions** | lint, typecheck, test, migration check, perf budgets |

## 3. Architecture

```
Browser ── public booking pages (SSR/SSG, SEO)
       └── /admin dashboard (session-protected)
              ↓
   Server Actions / Route Handlers  →  Zod validation + Upstash rate limit
              ↓
   Service layer: availability engine, booking rules, table assignment
              ↓
   Drizzle repos ──→ Neon Postgres (timestamps UTC, business date in Asia/Manila)
              ↓
   Resend (email) · Sentry (errors) · Upstash (rate limit)
```

### Domain model

| Table | Purpose |
|---|---|
| `staff_users` | Google allowlist, roles (`owner` / `staff`) |
| `tables` | Physical tables: capacity, section, optional table_group_id, active flag |
| `operating_hours` | Service windows: **one row per window** (weekday, open/close, validity range); a break is a gap between rows |
| `closures` | Holidays, private events, maintenance blackouts |
| `reservations` | Core bookings with status lifecycle and expiry |
| `reservation_tables` | UUID assignment rows, UUID reservation/table foreign keys, occupied range and release marker |
| `notification_outbox`, `notification_attempts` | Durable email jobs and delivery attempts |
| `restaurant_config` | Party-size max, booking window, turn duration, **slot interval** |
| `audit_log` | who / when / what for admin mutations |
| Better Auth tables | `user`, `session`, `account`, `verification` (library-managed) |

**Reservation status lifecycle:**
`pending → confirmed → seated → completed` · `pending → expired` · `pending/confirmed → cancelled` · `confirmed → no_show`

### Availability engine (core logic)

Slot generation is a pure function of configuration, operating hours, closures and active assignments:

1. Select `operating_hours` rows whose `weekday` matches the Asia/Manila weekday of the requested `local_date` and whose `valid_from`/`valid_to` range covers it. **One row = one service window**; several rows may exist for the same weekday (a break is simply a gap between rows) and no row means closed. A window with `closes_at < opens_at` runs past midnight and belongs to the business date on which it opens.
2. Emit candidate starts on the `restaurant_config.slot_interval_minutes` grid from the window's `opens_at`, with the last seating at `closes_at − turn_duration_minutes` so every booking fits inside the window. Filter out starts that fail the lead time or staff review window in §7.
3. Subtract `closures` whose instant range overlaps the candidate's full occupancy interval `[starts_at, starts_at + turn_duration_minutes)`.
4. Fetch active assignment ranges joined to reservations, including ranges crossing midnight; ignore overdue pending holds for the advisory result.
5. A table is free for a candidate when no unreleased `occupied_during` overlaps that interval; the booking transaction repeats this check under lock.
6. Match the requested party size to a table combination using the rule below.
7. Return free slots; keep the matching logic in pure TypeScript so it is unit-testable.

**Table selection.** Use the same rules in the preview and the locked transaction. Availability may change between them.

1. Reject `party_size > restaurant_config.max_party_size` up front; consider only `tables.is_active = true`.
2. A single table can stand alone. Combine tables only when all share one non-null `table_group_id`. Owners assign the same group only if every subset can physically seat one party together. Leave unverified tables ungrouped. Keep only sets with enough seats.
3. Order the survivors by (a) fewest tables — fewer tables set and cleared, more capacity left for others — then (b) least excess capacity (`sum(capacity) − party_size`), then (c) ascending `tables.name` as the stable tie-break.
4. Section preference is deliberately **not** used in MVP: it would need its own configuration and would break the deterministic ordering above.

If no compatible arrangement in the active inventory can seat the party, explain the capacity limit. If it could fit but those tables are occupied, omit that time and offer alternatives. Under the inventory lock, recheck group membership, availability and capacity before assigning any table. Reject group edits that would invalidate an unreleased assignment.

### Double-booking prevention

- Booking runs in one interactive DB transaction: lock the singleton `restaurant_config` row, then relevant reservation and table rows in deterministic ID order. Release expired pending assignments before claiming capacity.
- The `reservation_tables_no_overlap` GiST exclusion constraint rejects overlaps on the same `table_id` where `released_at IS NULL`; the partial unique index `reservation_tables_one_active_pair` prevents duplicate active reservation/table pairs. See the [schema contract](docs/examples/schema-contract.sql).
- Race of two guests on the last slot → exactly one wins; loser gets a clean "just taken" message.
- Verified with a parallel-attempts integration test (M6).

## 4. Considerations

- **Timezone:** store UTC instants + a `local_date` (Asia/Manila business date) column; never rely on server local time.
- **PII:** guest name/phone/email retained 24 months (configurable), then deleted/anonymized; immediate deletion on request.
- **Free-tier cold starts:** Vercel functions and Neon compute suspend when idle → ~1–2 s wake. Accepted trade-off; no keep-alive polling (burns CU-hours).
- **Email limits:** transactional only, but the free tier is **not** assumed to be sufficient. At ~50–100 bookings/day with an acknowledgement plus a confirmation — plus occasional expiry and cancellation notices — demand is ~100–200 emails/day and up to ~6k/month, which likely exceeds Resend's free daily *and* monthly caps. Verify current quotas at M0, budget a paid tier or reduce message count, and alert on outbox backlog.
- **Backups:** nightly `pg_dump` via GitHub Actions → encrypted private object storage outside Git, with 30-day retention and restore tests.
- **Mobile-first + a11y:** most bookings happen on a phone, one-handed.
- **Idempotency:** booking-link confirm clicks must not create duplicates.

## 5. Deployment topology (proposed; validate plan eligibility)

| Service | Purpose | Notes |
|---|---|---|
| GitHub | Source + CI | Push = deploy trigger |
| Vercel | App hosting | Function region **`sin1` (Singapore)** — nearest to Manila |
| Neon | Postgres | Region **Singapore**; branches for dev; **direct URL for interactive transactions**, pooled URL for single-statement reads |
| Resend | Email | **A domain you control is required to send** (a subdomain of an existing domain is fine); verify DNS/DKIM/SPF before production. Demand may exceed the free tier — see email limits in §4 |
| Upstash | Rate limiting | Verify quotas; QStash proposed for the signed expiry/outbox sweep at a **quota-safe cadence** ([dispatch model](docs/technology-stack.md)), with a GitHub Actions scheduled workflow as fallback |
| Sentry | Error tracking | Free tier |
| Google Cloud | OAuth client | See [plan-auth.md](plan-auth.md) |

A custom domain for the **site** is optional (~$10/yr; `*.vercel.app` works from day one), but **Resend requires a domain you control** to send from — buy one (~$10–15/yr) or use a subdomain of a domain you already own. The site domain and the sending domain can be the same purchase.

## 6. Milestones

| # | Deliverable | Exit criteria |
|---|---|---|
| **M0** | Scaffold + CI + deploy pipeline | Empty Next app live on Vercel, Neon connected, CI green on PR (lint, typecheck, test, **size/Lighthouse perf budgets**), **team sign-off on the [consistency-review decisions](docs/plan-consistency-review.md)** and the M0 verification gates (direct-URL transaction, Resend quotas, QStash cadence) |
| **M1** | Data layer + auth | Schema/migrations/seed; Better Auth Google login working; guards on `/admin` |
| **M2** | Public booking flow | Date/party-size → slots → confirm → email received |
| **M3** | Admin dashboard | Day/week calendar; confirm/seat/cancel/no-show; block tables |
| **M4** | Config | Operating hours, closures, table & party-size management |
| **M5** | Hardening | Rate limits, Sentry, audit log, backup job, e2e test (perf budgets already live since M0) |
| **M6** | Launch | Concurrency test on booking race, README + handover docs |

Architecture and route details → [docs/technology-stack.md](docs/technology-stack.md) · Auth details → [plan-auth.md](plan-auth.md) · Database details → [plan-database.md](plan-database.md) · Performance details → [plan-performance.md](plan-performance.md) · Pre-implementation review → [docs/plan-consistency-review.md](docs/plan-consistency-review.md)


## 7. Reservation architecture clarifications

This section supersedes any conflicting reservation details in earlier sections and aligns the master plan with `docs/recommended-architecture-fixes.md`.

### Reservation lifecycle and confirmation

- A guest submission creates a `pending` request. Staff must manually confirm it; sending the guest an acknowledgement is not confirmation.
- **Proposed booking deadlines (M0 review).** Use the database clock after acquiring the inventory lock. Apply the same rules to previews. Require at least two hours between submission and seating. Exactly two hours qualifies.
  - For visits up to and including 24 hours away, start the 30-minute review period at submission if open, otherwise at the next opening. Use Asia/Manila service windows including overnight hours, breaks and closures. Opening is inclusive and closing exclusive. Use elapsed minutes once the period begins.
  - For visits more than 24 hours away, use `least(created_at + 24 hours, starts_at − 4 hours)` even if submitted while closed.
  - Require a service opening or open period before the deadline and `created_at < expires_at < starts_at`. If either check fails, omit that slot and reject stale submissions without holding tables. Save the deadline once on the server. At the deadline, expiry wins over confirmation.
- Lifecycle: `pending → confirmed → seated → completed`. Terminal alternatives are `cancelled`, `no_show`, and `expired`. Define permitted transitions in the service layer and audit staff-triggered transitions.
- The expiry worker is a cleanup mechanism, not the source of truth: availability and confirmation transactions must treat a pending request whose expiry has passed as inactive even if the worker is delayed.
- Send a request-received email for pending requests and a separate confirmation email only after staff confirmation. Use a durable outbox/retry mechanism so transient email failures do not lose notifications.

### Table assignment and overlap safety

- A reservation may occupy one or more physical tables. Model this with a `reservation_tables` join table rather than a single `table_id` on `reservations`.
- Each assigned table must be protected against overlapping occupied intervals. Use a database-enforced exclusion constraint on a stored half-open time range (`[start, end)`) per table; adjacent reservations are therefore allowed.
- A booking transaction must recheck availability and write all table assignments atomically. Lock candidate table rows in deterministic order to reduce deadlocks. Cached slot results are advisory only.
- `pending`, `confirmed`, and `seated` reservations occupy tables while their effective occupancy interval is active. Cancellation, expiry, completion, and no-show handling must release or close assignments according to the defined business rules.

### Operational controls

- Keep Better Auth responsible for identity and sessions; keep application authorization (active staff status and `owner`/`staff` role) in the application's `staff_users` table.
- Store encrypted database backups outside the source repository, retain 30 days, and verify recovery with a scheduled restore test. Do not place production dumps or encryption keys in Git.
- Detailed constraints, indexes, lifecycle rules, and acceptance tests are specified in [plan-database.md](plan-database.md) and [docs/recommended-architecture-fixes.md](docs/recommended-architecture-fixes.md).


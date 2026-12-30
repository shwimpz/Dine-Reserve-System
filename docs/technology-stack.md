# Dine Reserve System — Proposed Technology Stack and Application Architecture

**Status:** Proposal for team review (PR #6). This is an implementation blueprint, not a record of an implemented system or newly approved technology decisions. It complements the existing master, database, authentication and performance plans.

## 1. Background and objectives

Dine Reserve System is a web-based reservation platform for a single restaurant in the Philippines. In a manual process, reservations may arrive through messages, phone calls or walk-ins; availability and table assignments may be tracked separately. This can lead to delayed responses, conflicting bookings and difficulty keeping staff informed. The proposed system consolidates requests, table occupancy, schedules and staff decisions in one place while offering guests a mobile-friendly booking experience without requiring an account.

### Objectives

- Let guests select a date, party size and available time, and submit a reservation request.
- Centralize staff management of pending bookings, confirmations, arrivals, cancellations and completed visits.
- Prevent overlapping reservations, including bookings requiring multiple physical tables.
- Protect guest information and restrict administrative actions to authorized staff.
- Maintain a lightweight experience on slower mobile connections and a maintainable, low-cost deployment.

### Scope and agreed decisions

Single venue; no customer accounts, payment processing, multi-restaurant tenancy or native mobile application in MVP. Keep manual staff confirmation, a pending hold with a two-tier expiry (30 minutes for visits starting within 24 hours; otherwise 24 hours after submission or 4 hours before service, whichever comes first), multi-table assignment and encrypted backups with 30-day retention. A guest acknowledgement is not a confirmed reservation. Retention and future configurability changes require separate team agreement.

## 2. Architecture style

Use a **full-stack modular monolith**: one Next.js application, one TypeScript codebase, one relational database. Frontend pages and backend request handlers are in the same deployable application but business logic is separated into server-only modules. There is no separate Express server or external public REST platform in MVP.

```mermaid
flowchart TD
    G[Guest browser] --> UI[Next.js public pages]
    S[Staff browser] --> ADM[Next.js admin pages]
    UI --> B[Server Actions / Route Handlers]
    ADM --> B
    B --> V[Validation, rate limits and staff authorization]
    V --> D[Reservation, availability and configuration services]
    D --> R[Drizzle repositories]
    R --> PG[(Neon PostgreSQL)]
    ADM --> A[Better Auth handler]
    A <--> O[Google OAuth]
    A --> PG
    Q[Scheduled worker trigger] --> W[Signed jobs endpoint]
    W --> D
    W --> PG
    W --> E[Resend email]
    GH[GitHub Actions backup job] --> PG
    GH --> BK[(Private encrypted backup storage)]
```

The browser never receives database credentials, OAuth client secrets or email API keys. Server Actions handle first-party form mutations; Route Handlers expose only the HTTP contracts needed by browsers or external integrations. Both call the same service layer instead of implementing booking rules twice. Server Components may call authorized services directly for initial page rendering; they should not make unnecessary HTTP calls to their own app.

## 3. Formal technology stack

### Frontend

| Layer | Proposed technology | Responsibility and rationale |
| --- | --- | --- |
| Framework | Next.js App Router + React | File-based routing, server rendering and static public content with interactive components only where needed. |
| Language | TypeScript in strict mode | Shared types and compile-time checks across forms, services and data access. |
| Markup | HTML5 | Semantic, accessible forms and navigation; progressive enhancement for low bandwidth. |
| Styling | CSS + Tailwind CSS | Responsive layout with constrained CSS payload and consistent design tokens. |
| UI components | shadcn/ui, selectively | Reusable accessible component foundations; avoid shipping unnecessary interactive libraries. |
| Form handling | Native HTML forms + React Server Actions | Minimize client JavaScript; validate on server, show field errors and preserve booking inputs. |

### Backend and data

| Layer | Proposed technology | Responsibility and rationale |
| --- | --- | --- |
| Runtime | Node.js (supported LTS compatible with framework and database driver) | Run server actions, route handlers, transactional business logic and third-party integrations. |
| Backend framework | Next.js Server Actions and Route Handlers | Same-origin web backend, no second server to deploy or duplicate API logic. |
| Validation | Zod | Validate untrusted form data, request parameters and service inputs. |
| Database | PostgreSQL on Neon | Relational integrity, transactions, row locking, range exclusion constraints and managed hosting. |
| Query/migrations | Drizzle ORM + Drizzle Kit | Typed parameterized queries; reviewed SQL migrations, including custom SQL for overlap constraints. |
| DB connectivity | Neon serverless WebSocket driver + Drizzle Neon adapter, on **two named connection paths** | Interactive transactions for locking, rechecking and assigning tables in one transaction use the **direct (non-pooled) URL**; advisory availability, list pages and auth lookups use the **pooled URL**. Do not substitute HTTP-only non-interactive queries for booking writes. Verify driver versions and that the direct URL holds a multi-statement locked transaction at M0. |
| Identity | Better Auth + Google OAuth, Drizzle adapter | Reuse maintained OAuth/session handling, avoid custom password storage and keep identity in PostgreSQL. |
| Authorization | Application-owned staff role checks | Active staff membership and owner/staff permission checks on every protected operation. |
| Rate limits | Upstash Redis + rate-limit library | Distributed request throttling, not reservation storage or authoritative availability. |
| Notifications | Resend + PostgreSQL outbox | Transactional emails with durable retry state and separate acknowledgement/confirmation messages. |

### Infrastructure and developer tooling

| Tool/service | Purpose and rationale |
| --- | --- |
| Vercel | Proposed app deployment, HTTPS, edge-cached public assets and previews. Target Singapore functions near the Singapore Neon database. |
| Upstash QStash (proposed addition) | Signed scheduled HTTP trigger for expiry and email outbox batches; avoids needing a continuously running worker. Verify plan quotas and retry policy before choosing it. |
| GitHub Actions | CI: lint, typecheck, unit/integration tests, migration checks, performance budgets; controlled production migrations and scheduled backups. |
| Cloudflare R2 (proposed backup destination) | Private encrypted object storage with lifecycle deletion; never store production dumps in Git. |
| Sentry | Error reporting with sensitive-data redaction; avoid public-page client overhead. |
| pnpm | Reproducible dependency installation through committed lockfile. |
| Biome | Consistent formatting and linting. |
| Vitest + Playwright | Unit tests for booking rules and browser-level tests for guest/staff flows. |
| Lighthouse CI + size-limit | Enforce the existing low-bandwidth performance budgets. |

**Version and hosting decisions:** the existing master plan proposes Next.js 15. Because its security support is nearing its end, prefer the current supported stable/LTS major at scaffolding, with compatible React, Node.js and dependency versions pinned in the lockfile after a compatibility check. Do not silently upgrade the project. Free tiers are a development/demo cost target, not a guaranteed production budget. Vercel Hobby is for personal/non-commercial use; a commercial restaurant rollout needs an eligible hosting plan or alternative. Validate recurring-job frequency, database extensions, quotas and SMTP/domain setup before launch.

## 4. Database and authentication architecture

Logical model (see [database plan](../plan-database.md) for constraints and migrations and the [btree_gist integration proposal](btree-gist-integration.md) for concrete SQL, transaction ordering and the Neon setup):

| Table/group | Responsibility |
| --- | --- |
| Better Auth user, session, account and any required library tables | Identity, connected Google identity and revocable session data. Migrate the schema generated for the actual Better Auth version. |
| staff_users | UUID PK, normalized unique approved_email, nullable unique text user_id referencing Better Auth user.id, active status and role. |
| tables | Physical tables, capacity, section and active state. |
| operating_hours, closures, restaurant_config | Service windows, exceptions, booking limits and Asia/Manila time rules. |
| reservations | Guest contact data, party size, business date, UTC start/end, state and expiry deadline. |
| reservation_tables | Independent UUID PK, UUID reservation_id/table_id FKs, occupied_during tstzrange, assigned_at and nullable released_at. |
| audit_log | Actor, action, target and timestamp for privileged changes. |
| notification_outbox | Durable email intent and retry state, inserted with the booking change. |
| notification_attempts | Delivery attempts keyed by UUID outbox_id and attempt_no. |

- Relate reservations to tables through the assignment rows; protect each active physical table using PostgreSQL range exclusion constraints. The proposed active/history strategy is a nullable released_at marker with a partial GiST exclusion constraint; see the linked integration proposal.
- Recheck closures, operating windows, capacity and occupancy inside the booking transaction using consistent lock ordering. Release expired conflicting claims atomically before inserting new ones so a delayed worker cannot leave stale blocking assignments.
- Store business dates in Asia/Manila and timestamps as UTC instants. Treat cached availability as advisory.
- Separate APP_URL (runtime least privilege) from MIGRATOR_URL (CI DDL role), with isolated development/test data and TLS. Never connect directly from the browser.
- Send notifications from the outbox after commit; external email failures must not roll back a successful booking. Use retry backoff and a stable notification identifier.
- Back up nightly to private encrypted object storage with 30-day retention; test recovery in an isolated environment. Keep keys separate from backup storage.

### Staff sign-in and permissions

1. The owner pre-approves a staff Google identity. For first login, propose an owner-managed normalized email allowlist with a unique user ID link set only after successful verified Google authentication; confirm exact schema/provisioning mechanism with the team at M1. Never auto-grant a role to an arbitrary Google account.
2. Staff opens /admin/login; Better Auth initiates Google sign-in via its mounted catch-all handler and verifies the returned identity.
3. Only a verified approved identity may gain privileged access. Link first-login identity safely; reject mismatched identities and inactive accounts. Use the database-backed session and secure HttpOnly cookies.
4. Protected reads and mutations resolve the server-side session and active staff membership; owner-only functions also enforce the owner role. Route guards are for navigation, not the security boundary.
5. Disabling a staff account denies further privileged requests and triggers session revocation. Audit staff/role changes and keep secrets out of logs.

| Capability | Guest | Staff | Owner |
| --- | --- | --- | --- |
| View public availability / request reservation | Yes | Yes | Yes |
| List and manage restaurant reservations | No | Yes | Yes |
| Manage physical tables, hours, closures and settings | No | No | Yes |
| Approve/deactivate staff or change roles | No | No | Yes |

## 5. Proposed software directory structure

The following is the target scaffold, not existing source files.

```text
Dine-Reserve-System/
├── README.md
├── plan.md
├── plan-auth.md
├── plan-database.md
├── plan-performance.md
├── docs/
│   ├── technology-stack.md
│   └── recommended-architecture-fixes.md
├── public/                         # Static images and branding
├── src/
│   ├── app/
│   │   ├── layout.tsx
│   │   ├── globals.css
│   │   ├── (public)/
│   │   │   ├── page.tsx
│   │   │   ├── book/page.tsx
│   │   │   ├── book/received/page.tsx
│   │   │   ├── menu/page.tsx
│   │   │   ├── about/page.tsx
│   │   │   └── privacy/page.tsx
│   │   ├── admin/
│   │   │   ├── login/page.tsx       # Outside protected layout
│   │   │   └── (protected)/
│   │   │       ├── layout.tsx
│   │   │       ├── page.tsx
│   │   │       ├── reservations/page.tsx
│   │   │       ├── reservations/[id]/page.tsx
│   │   │       ├── tables/page.tsx
│   │   │       ├── hours/page.tsx
│   │   │       ├── closures/page.tsx
│   │   │       ├── settings/page.tsx
│   │   │       └── staff/page.tsx
│   │   └── api/
│   │       ├── auth/[...all]/route.ts
│   │       ├── availability/route.ts
│   │       └── internal/jobs/route.ts
│   ├── components/
│   │   ├── ui/                     # Shared primitives
│   │   ├── booking/
│   │   └── admin/
│   ├── actions/                    # Server-only form entry points
│   │   ├── booking.ts
│   │   ├── reservations.ts
│   │   └── management.ts
│   ├── server/
│   │   ├── auth/                   # Better Auth config + requireStaff/requireOwner
│   │   ├── db/                     # Connection, schema and repositories
│   │   ├── services/               # Availability, booking, staff and config
│   │   ├── jobs/                   # Expiry and outbox batch processing
│   │   └── integrations/           # Resend, Upstash, error reporting
│   └── lib/                        # Shared validation, date handling and types
├── drizzle/                        # Version-controlled SQL migrations
├── tests/
│   ├── unit/
│   ├── integration/
│   └── e2e/
├── scripts/                        # Seed, backup and restore procedures
├── .github/workflows/              # CI and scheduled backup
├── .env.example                    # Variable names only, no secrets
├── drizzle.config.ts
├── next.config.ts
├── biome.json
├── package.json
└── pnpm-lock.yaml
```

Parenthesized Next.js route groups organize code without changing URL paths; bracketed segments represent route parameters. Mark server-only modules so a Client Component cannot import database/auth secrets. Keep validation shared where safe; authorization and transaction logic belong exclusively on the server.

## 6. Application pages and routes

| URL | Access | Purpose |
| --- | --- | --- |
| / | Public | Restaurant information, operating hours and booking entry. |
| /book | Public | Party size, date, slot selection and guest contact form. |
| /book/received | Public | Generic submission acknowledgement; clearly not confirmation. No guest data in the URL or cache. |
| /menu | Public | Lightweight restaurant menu/information if provided. |
| /about | Public | Location/contact information. |
| /privacy | Public | Guest data use, retention and contact for privacy requests. |
| /admin/login | Public entry | Google sign-in for approved staff. |
| /admin | Active staff/owner | Dashboard overview of arrivals and pending requests. |
| /admin/reservations | Active staff/owner | Date/status filters, calendar and reservation list. |
| /admin/reservations/[id] | Active staff/owner | Details and allowed state transitions. |
| /admin/tables | Owner | Table inventory, capacity and active status. |
| /admin/hours | Owner | Operating hours and service windows. |
| /admin/closures | Owner | Holiday and temporary closure management. |
| /admin/settings | Owner | Restaurant configuration and booking limits. |
| /admin/staff | Owner | Approved staff and role management. |

All protected routes are dynamic and non-cacheable. Redirect unauthenticated users to login; deny unauthorized roles on the server even if a URL is entered directly. Guest cancellation via a secure opaque email token is a possible follow-up; do not expose reservation records through predictable public IDs.

## 7. HTTP API and internal mutation contracts

MVP uses App Router Route Handlers for explicit HTTP endpoints, with same-origin Server Actions for first-party forms instead of a duplicate CRUD REST service.

| Method and endpoint | Caller / access | Input and response |
| --- | --- | --- |
| GET /api/availability?date=YYYY-MM-DD&partySize=N | Public / rate-limited | Validate local date and party size; return date, timezone and available start times only. 200, 400, 429 or 503. No guest or staff information. Advisory cache at most 30 seconds; authoritative recheck on submit. |
| GET, POST /api/auth/[...all] | Better Auth client and Google | Library-managed sign-in, callback at /api/auth/callback/google, session and sign-out. Use documented library request/response formats; do not implement custom token parsing or credential routes. |
| POST /api/internal/jobs | Signed scheduler only | Verify QStash signature against raw request before parsing; run bounded expiry/outbox batches idempotently. 2xx on handled work, 401/403 for invalid authorization, 5xx on retryable processing failures. No guest records or diagnostic secrets returned. |

Example availability response (illustrative, not live data):

```json
{"date":"2027-01-05","timezone":"Asia/Manila","slots":[{"startsAt":"2027-01-05T18:00:00+08:00"},{"startsAt":"2027-01-05T18:30:00+08:00"}]}
```

The following named Server Actions are invoked from forms by Next.js using its POST transport, not stable REST URLs. Every action validates input again and shares the domain service with any future API.

| Action | Access | Contract |
| --- | --- | --- |
| createReservation | Public / rate-limited | date, slot, party size, name, email, phone, opaque idempotency key; creates one pending booking + assignments + outbox atomically; returns request acknowledgement or structured validation/conflict error. |
| transitionReservation | Staff/owner | reservation ID and allowed action (confirm, cancel, seat, complete, no-show); checks current state and deadline; audits actor; returns updated state. |
| saveTable / saveHours / saveClosure | Owner | Validated inventory or schedule update; reject conflicting changes, audit, invalidate availability. |
| saveSettings | Owner | Validated configuration changes within defined limits; audit, invalidate relevant cached data. |
| approveStaff / updateStaff / deactivateStaff | Owner | Verified identity allowlist and role changes; audit, prevent removal of last active owner and revoke sessions as needed. |

For application errors use stable categories such as VALIDATION_ERROR, FORBIDDEN, SLOT_TAKEN, INVALID_TRANSITION, RATE_LIMITED and TEMPORARILY_UNAVAILABLE. Do not reveal SQL, secrets, stack traces or guest details. For any future JSON booking route, use HTTP 400/403/409/429/503 as appropriate and the same transactional service. Mutations use same-origin protections; signed worker requests are independent of staff browser sessions. Duplicate form retries use a server-enforced idempotency key; the database constraints remain the final occupancy safeguard.

## 8. End-to-end request flow

1. Guest visits /book; public rendering loads date/party-size inputs and requests advisory slots.
2. Submission calls createReservation. Validate and throttle, start interactive database transaction, recheck rules, expire overdue conflicting pending holds, lock venue inventory and candidate tables under the proposed common lock order, and claim every required table.
3. Commit the pending reservation (server-computed two-tier expiry) and notification outbox together. Show /book/received; do not say confirmed. Send the acknowledgement immediately after commit; the sweep only retries failures.
4. Authorized staff opens /admin/reservations/[id], then confirms before expiry through transitionReservation. Atomic conditional transition clears expiry and writes confirmation notification; expired requests cannot be confirmed.
5. Staff later marks seated/completed or handles cancellation/no-show according to valid transitions. Release all relevant occupancy and invalidate availability after state changes.

**Outbox dispatch (proposed):** send each notification **immediately after the booking transaction commits**, leaving the row `pending` on failure. A low-frequency sweep then retries whatever is still pending, so guest-facing email latency never depends on the scheduler — target: acknowledgement dispatched within 60 seconds of submission.

**Scheduled work (proposed):** run the signed sweep on QStash at a **quota-safe cadence**. Verify the plan's daily message limit at M0 before choosing an interval: a 1–5 minute schedule is 288–1,440 triggers/day and will exceed most free tiers. Because expiry semantics are enforced by database time on every relevant request, correctness never depends on sweep frequency, so start at 15–30 minutes and shorten only if backlog metrics say so. **Fallback:** a GitHub Actions scheduled workflow calling the same signed endpoint (5-minute minimum interval, no extra vendor, quota already budgeted). Do not rely on once-daily free hosting cron for timely cleanup. Measure notification latency and backlog, and pick the plan or scheduler that meets the target.

## 9. Why this design over alternatives

| Alternative | Assessment |
| --- | --- |
| React SPA + separate Express backend | Valid where independent API clients/teams warrant it; adds separate deployment, cross-origin concerns and client JavaScript relative to this small server-first app. |
| Microservices | Separate scaling and ownership are unnecessary for a single-venue MVP; distributed transactions and operational overhead would complicate table occupancy. |
| Document database | Flexible records are useful in other domains; relational foreign keys, range constraints and transactional table assignment are a better fit here. |
| Custom passwords/authentication | Requires password hashing, recovery and verification flows; Better Auth + Google reuses a dedicated identity implementation while our app owns permissions. |
| Redis as booking source of truth | Fast cache, but does not replace relational integrity and durable reservation/outbox records. Use it for rate limiting only. |

## 10. Implementation and validation gates

- **M0:** approve stack and hosting terms; select supported versions, scaffold routes/modules, pin dependencies, enable CI and performance budgets.
- **M1:** isolated database migration/seed, verify interactive transactions and btree_gist privileges, implement Google OAuth/allowlist/session/role tests.
- **M2:** implement availability and booking forms, conflict/duplicate-submit behavior, acknowledgement, expiry and outbox worker.
- **M3–M4:** build staff dashboard and owner settings, audit transitions and role-denied requests.
- **M5–M6:** test overlap races, expired holds, email retry, backup restoration, accessibility and slow-mobile performance. Confirm operational quotas and hosting eligibility before launch.

Open choices for team review: exact supported framework version and hosting plan; first-login allowlist mechanism; worker scheduling quota and retry policy; occupancy buffer and active/history migration design; recovery objectives. **Additional gates added by the plan consistency review:** approve the seven proposed decisions in [recommended-architecture-fixes](recommended-architecture-fixes.md) §1, verify the direct-URL interactive transaction at M0, verify Resend daily/monthly quotas and sending-domain setup, and confirm the QStash cadence fits its quota (or switch to the GitHub Actions fallback). No implementation or build/test results are claimed in this proposal.

## 11. Technical references

- [Next.js Route Handlers](https://nextjs.org/docs/app/getting-started/route-handlers) and [support policy](https://nextjs.org/support-policy)
- [Drizzle and Neon connectivity](https://orm.drizzle.team/docs/connect-neon)
- [Better Auth Next.js integration](https://better-auth.com/docs/integrations/next)
- [QStash schedules](https://upstash.com/docs/qstash/features/schedules) and [signature verification](https://upstash.com/docs/qstash/howto/signature)
- [Vercel plans](https://vercel.com/docs/plans) and [Hobby plan terms](https://vercel.com/legal/terms)
- [Existing master plan](../plan.md), [authentication plan](../plan-auth.md), [database plan](../plan-database.md), [performance plan](../plan-performance.md)


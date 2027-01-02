# Dine Reserve System

A single-restaurant online reservation system with a public booking experience and a staff administration dashboard.

## Background and objectives

Restaurant reservations handled through separate messages, calls or manual records can be difficult to coordinate. Dine Reserve System proposes a centralized booking workflow in which guests request available dining times and restaurant staff manage approvals, table assignments and occupancy from one dashboard.

The objectives are to:

- Provide a fast, accessible mobile-first reservation experience without requiring customer accounts.
- Let staff review requests, confirm bookings and track arrivals and completed visits.
- Prevent overlapping bookings, including reservations requiring multiple physical tables.
- Protect guest information through server-side access controls and reliable database transactions.
- Maintain a manageable, low-cost architecture for a single venue.

## Proposed technology stack

| Layer | Technology |
| --- | --- |
| Frontend | Next.js App Router, React, TypeScript, HTML, Tailwind CSS, shadcn/ui |
| Backend | Node.js, Next.js Server Actions and Route Handlers, Zod |
| Database | Neon PostgreSQL, Drizzle ORM and migrations |
| Authentication / authorization | Better Auth, Google OAuth, application staff roles |
| Integrations | Resend email, Upstash rate limiting, proposed QStash scheduled jobs |
| Infrastructure | Vercel, GitHub Actions, private encrypted object storage (proposed R2), Sentry |
| Development and testing | pnpm, Biome, Vitest, Playwright, Lighthouse CI, size-limit |

The proposed architecture is a modular full-stack application: browser → server-rendered pages and server handlers → reservation services → Drizzle → PostgreSQL. Authentication and authorization remain server-side; no direct database access from the browser.

See the [formal technology stack and application architecture](docs/technology-stack.md) for technology justifications, directory structure, page routes, API endpoints, database and authentication design, and implementation gates. The stack and new technical choices are proposals for team review, not yet implemented or formally approved.

## Project plan

The repository currently contains the planning and architecture documents:

- [Technology stack and architecture](docs/technology-stack.md) — background, objectives, application structure, routes, endpoints, and technology selection rationale.
- [Master plan](plan.md) — scope, stack, architecture, lifecycle, and delivery milestones.
- [Database plan](plan-database.md) — schema, security, transaction integrity, indexes, and backup strategy.
- [PostgreSQL btree_gist integration](docs/btree-gist-integration.md) — why the extension is needed, overlap examples, Neon/Drizzle setup, proposed SQL migration, lifecycle and concurrency tests; includes a [rollback-only SQL demonstration](docs/examples/btree-gist-demo.sql).
- [Authentication plan](plan-auth.md) — Google OAuth, staff authorization, roles, and session security.
- [Performance plan](plan-performance.md) — low-bandwidth performance budgets, rendering, caching, and availability correctness.
- [Recommended architecture fixes](docs/recommended-architecture-fixes.md) — consolidated design decisions, implementation order, and acceptance criteria.
- [Plan consistency review](docs/plan-consistency-review.md) — six cross-document gaps found before implementation, the fixes written into the plans, and the decisions awaiting team approval.

## Current architecture decisions

- Single venue; public guests do not need accounts.
- Staff sign in with Google through Better Auth.
- Staff manually confirm reservation requests.
- Proposed [booking rules](plan.md#reservation-lifecycle-and-confirmation) require two hours of notice. For visits within 24 hours, the 30-minute clock begins at submission or reopening. Advance requests use a separate deadline.
- Operating hours are stored one row per service window; a break is a gap between rows.
- Slot generation and table selection are deterministic: a configurable slot interval, last seating at close minus turn duration, then compatible tables chosen fewest-first, then tightest fit, then by name.
- A reservation may require multiple physical tables.
- PostgreSQL transaction checks and a proposed GiST exclusion constraint prevent overlapping unreleased assignments for the same physical table; `btree_gist` enables equality comparison of table IDs within the GiST constraint.
- Encrypted backups are stored outside the source repository with 30-day retention.

## Status

The repository is in the planning/architecture stage. Implementation should follow the milestones in [plan.md](plan.md) after the proposed technology stack is reviewed. Confirm a supported framework version, hosting eligibility and recurring-job limits before scaffolding or commercial launch. Neon documents support for `btree_gist`; before production launch, validate extension availability and migration permissions in the selected project, define backup recovery objectives, and exercise the concurrency and restore tests.

## Security

Never commit production credentials, OAuth secrets, database dumps, guest personal data, or backup encryption keys. Keep secrets in the deployment platform's environment-variable store and keep encrypted backups in private object storage.

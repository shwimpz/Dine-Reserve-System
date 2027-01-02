# Dine Reserve System

A single-restaurant online reservation system with a public booking experience and a staff administration dashboard.

## Run the local preview

Open this folder in VS Code and choose **Terminal > New Terminal**. Use Node.js 26 and pnpm 12.31.0. To install pnpm if missing, run `npm install -g pnpm@12.31.0`.

1. Run `pnpm install --frozen-lockfile` once and whenever the lockfile changes.
2. Run `pnpm dev` and open [the homepage](http://127.0.0.1:3000).
3. Choose a date, time and party size. **Find a table** shows sample times only. Close the preview and press Ctrl+C in the terminal to stop the server.

The demo requires no credentials or database. Its Manila hours, 30-day window and eight-person limit are examples. Party size appears in the summary. Inventory, staff approval, email and storage are future work.

### Local production and QA

Run `pnpm check` for linting, type checks, unit tests and the production build. Run `pnpm start --port 3001` to serve that build at [the production preview](http://127.0.0.1:3001). Keep it bound to loopback. Use Ctrl+C to stop a foreground server. Rebuild and restart to pick up changes.

- With Chrome installed, run `pnpm test:e2e` after building. It uses port 3117 to check four widths, keyboard focus and automated accessibility rules on the homepage and dialogs.
- Run `pnpm test:perf` with Chrome installed. It starts a temporary production server on port 3118, records a mobile Lighthouse run in `test-results/lighthouse.json` and enforces the [homepage budgets](plan-performance.md). Run it after the browser tests because Playwright clears that directory. The first-load script and HTML checks use gzip bytes. The total uses transferred bytes. Check deployed edge latency separately when hosting is approved.
- The application workflow runs both suites separately from the PostgreSQL tests. These checks use synthetic data and do not need secrets.

Development uses the Next.js App Router. For production, `pnpm build` renders the same self-contained preview component to HTML and bundles its interactions with Preact compatibility mode. Next.js serves this generated file at the root through a production-only rewrite. This avoids loading the entire Next.js client runtime. Keep Next-specific APIs outside this component. Revisit that boundary before connecting live inventory or server actions. Never put credentials in the static preview.

### Optional database check for a later hosted environment

Leave cloud services disconnected for local demos. When authorized, configure the pooled Neon URL in `DATABASE_URL` and its matching direct URL in `DATABASE_URL_DIRECT` in ignored `.env.local`. Run `pnpm test:neon` against a disposable development branch. It checks a pooled read and uses a temporary table to test locking, backend continuity and rollback. This does not apply the proposed schema or test concurrent requests.

The [sample dining room photo](https://images.unsplash.com/photo-1517248135467-4c7edcad34c4) comes from Unsplash. Replace it with an approved venue photo before launch.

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

See the [formal technology stack and application architecture](docs/technology-stack.md) for technology justifications, directory structure, page routes, API endpoints, database and authentication design, and implementation gates. The preview implements the frontend foundation. Remaining integrations need team review.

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

The repository includes an M0 Next.js preview. Implementation should follow the milestones in [plan.md](plan.md) after the proposed technology stack is reviewed. Confirm a supported framework version, hosting eligibility and recurring-job limits before commercial launch. Neon documents support for `btree_gist`; before production launch, validate extension availability and migration permissions in the selected project, define backup recovery objectives, and exercise the concurrency and restore tests.

## Security

Never commit production credentials, OAuth secrets, database dumps, guest personal data, or backup encryption keys. Keep secrets in the deployment platform's environment-variable store and keep encrypted backups in private object storage.

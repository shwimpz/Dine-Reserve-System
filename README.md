# Dine Reserve System

A single-restaurant online reservation system with a public booking experience and a staff administration dashboard.

## Project plan

The repository currently contains the planning and architecture documents:

- [Master plan](plan.md) — scope, stack, architecture, lifecycle, and delivery milestones.
- [Database plan](plan-database.md) — schema, security, transaction integrity, indexes, and backup strategy.
- [Authentication plan](plan-auth.md) — Google OAuth, staff authorization, roles, and session security.
- [Performance plan](plan-performance.md) — low-bandwidth performance budgets, rendering, caching, and availability correctness.
- [Recommended architecture fixes](docs/recommended-architecture-fixes.md) — consolidated design decisions, implementation order, and acceptance criteria.

## Current architecture decisions

- Single venue; public guests do not need accounts.
- Staff sign in with Google through Better Auth.
- Staff manually confirm reservation requests.
- Pending requests expire after 30 minutes unless confirmed.
- A reservation may require multiple physical tables.
- PostgreSQL transaction checks and overlap constraints protect against double-booking.
- Encrypted backups are stored outside the source repository with 30-day retention.

## Status

The repository is in the planning/architecture stage. Implementation should follow the milestones in [plan.md](plan.md). Before production launch, validate the Neon extension and migration permissions required by the table-overlap constraint, define backup recovery objectives, and exercise the concurrency and restore tests.

## Security

Never commit production credentials, OAuth secrets, database dumps, guest personal data, or backup encryption keys. Keep secrets in the deployment platform's environment-variable store and keep encrypted backups in private object storage.

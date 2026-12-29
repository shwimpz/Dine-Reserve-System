# Plan — Database Security & Optimization

> Stack: **Neon Postgres (free) + Drizzle**, Singapore region · single-restaurant scale

## 0. Free-tier facts we design around

- 1 GB storage · 100 CU-hours/mo · scale-to-zero after 5 min idle (resume ~hundreds of ms)
- ~105 direct connections/compute; built-in pooler (pgbouncer) accepts 10k
- 0.25 CU default (≈1 GB RAM), autoscale to 2 CU free
- No real PITR on free → **we own backups**

Scale reality: ~50–100 bookings/day ≈ 36k rows/year → 1 GB is decades of data. **Storage is a non-issue; only `reservations` grows.**

## 1. Security

### Connections & credentials
- **Two DB roles:**
  - `MIGRATOR_URL` — DDL rights, used only by `drizzle-kit migrate` in CI.
  - `APP_URL` — `SELECT/INSERT/UPDATE/DELETE` only, `CREATE` revoked. App can never alter schema even if compromised.
- **TLS enforced** (Neon default). Credentials only in Vercel env vars — never repo, never client bundle, never logs. Rotate on leak/staff change.
- **Pooled connection string (port 6543)** for runtime — Vercel serverless spawns many short-lived functions; direct connections would exhaust the ~105 limit.
- **No direct DB exposure to the browser** — all access through server actions with `getSession()` + role checks.

### Query layer
- **Drizzle parameterizes everything** — no string-built SQL anywhere; raw SQL only via `sql` template with params → SQL injection structurally eliminated.
- **Zod validation** at the server-action boundary before any DB touch.
- **Audit log** table on every admin mutation (who/when/what).

### Data protection
- **PII minimization:** guest name/phone/email kept ≤ **24 months**, then hard-delete or anonymize; immediate delete on guest request.
- **Environments:** Neon **branches** for dev (10 free/project) — dev tooling never points at prod; prod URL only in prod env vars.
- **Backups:** nightly `pg_dump` via GitHub Actions → private repo (or Cloudflare R2 free 10 GB). This is our DR story.
- **Migrations:** generated SQL reviewed in PRs, applied by CI with the migrator role — never `push` against prod.

## 2. Optimization

The current occupancy design is in §4 and the [btree_gist integration proposal](docs/btree-gist-integration.md). The original single-table exact-start index is superseded; do not create it.

### Schema & indexes (hot path = `reservations`)

```sql
CREATE INDEX idx_res_active_window
  ON reservations (local_date, starts_at, ends_at)
  WHERE status IN ('pending','confirmed','seated');  -- partial: skips cancelled noise

```

- Store **both** `local_date` (Manila business date) and UTC `starts_at/ends_at` → availability filters by `local_date` with zero timezone math in SQL (index-friendly, no function calls).
- **`staff(email)` unique** for allowlist lookups. Nothing else needs indexes — over-indexing tiny tables only slows writes.

### Availability engine
- Fetch active bookings for the date in **one indexed query**, compute slots in **TypeScript**. Milliseconds at this scale, and the logic is pure/unit-testable (Vitest target) instead of opaque SQL.

### Concurrency (the double-booking fix)
- Booking transaction: lock inventory and candidate table rows, recheck ranges, then insert all table assignments atomically; PostgreSQL exclusion constraint is the final guard (see §4).
- Two guests racing for the last slot → **exactly one wins**; the other gets a clean "just taken" message.
- Integration-tested in M6: N parallel booking attempts → exactly 1 success.

### Connections & performance
- Runtime = pooled Neon connection and transaction-capable driver (see the technology stack). Keep locks and writes on a single interactive DB transaction.
- **No keep-alive polling** — each connection resets the 5-min suspend timer; polling would burn the 100 CU-hours. Nightly backup = a few min/day, negligible.
- Compute: 0.25 CU plenty; free autoscale to 2 CU covers Friday-dinner peaks.
- **No data-caching layer** (Redis for data) — config tables fit in function memory; Upstash is for rate-limiting only. Add caching only if `EXPLAIN ANALYZE` shows pain.
- **Observability:** Neon console dashboard + `pg_stat_statements`; `EXPLAIN ANALYZE` on the availability query is part of the dev test loop.

## 3. Bottom line

- **Security** = roles + parameterization + auth-gated paths + audit — not cleverness.
- **Optimization** = one partial index + DB-enforced booking races + logic in testable TS.
- Costs $0 on the free tier.


## 4. Reservation integrity and lifecycle (authoritative design)

This section supersedes the earlier single-table reservation index and locking proposal in §2. A unique key on `(table_id, starts_at)` only prevents identical start times; it does **not** prevent overlapping reservations.

### Database entity relationship diagram (ERD)

[![Proposed logical ERD showing reservations, physical table assignments, staff authorization, notifications and Better Auth entities](figures/database-erd.svg)](figures/database-erd.svg)

**Figure 1 — Dine Reserve System conceptual database schema.** Click the figure to view it at full size. The [editable Mermaid ERD and relationship notes](figures/database-erd.md) provide a text alternative and explain primary keys, foreign keys, unique keys and cardinalities.

The diagram includes the previously proposed reservation, staff, identity, inventory, scheduling, audit and notification entities. It reflects the latest [btree_gist proposal](docs/btree-gist-integration.md): an active reservation may claim multiple physical tables, and the assignment's occupied time range and nullable release timestamp protect capacity while preserving history. The exact Better Auth-generated schema, first-login allowlist, notification fields and migration constraints remain subject to M1 validation; the diagram is a conceptual proposal, not an applied schema.

### Logical schema additions and responsibilities

- `reservations`: guest/request data, party size, status, UTC `starts_at`/`ends_at`, Manila `local_date`, server-generated `created_at` and `expires_at`, plus lifecycle timestamps as needed.
- `reservation_tables`: one assignment row per physical table, with `reservation_id`, `table_id`, a stored `tstzrange`, and a proposed `released_at` marker to preserve historical assignments without blocking capacity. The concrete proposal uses an assignment UUID and a partial unique active reservation/table pair.
- `staff_users`: Better Auth user reference, role (`owner` or `staff`), active/disabled state, and any staff-specific metadata. Do not treat the Better Auth identity table as the authorization allowlist.
- Keep `operating_hours`, `closures`, `tables`, `restaurant_config`, and `audit_log` as distinct domain tables. Better Auth continues to manage its own identity/session/account tables.

### Prevent overlapping table assignments in PostgreSQL

Neon documents support for `btree_gist`; verify the selected project's permissions and installed version in an isolated test database. Install through an authorized migration and use a GiST exclusion constraint on the assignment table. The key invariant is: a physical table cannot have two active assignments whose occupied ranges overlap.

Illustrative migration pattern for the proposed unreleased-assignment strategy (full DDL, connection setup, demo and service flow are in the [btree_gist integration proposal](docs/btree-gist-integration.md)):

```sql
CREATE EXTENSION IF NOT EXISTS btree_gist;

ALTER TABLE reservation_tables
  ADD COLUMN occupied_during tstzrange NOT NULL,
  ADD COLUMN released_at timestamptz;

ALTER TABLE reservation_tables
  ADD CONSTRAINT reservation_tables_no_overlap
  EXCLUDE USING gist (
    table_id WITH =,
    occupied_during WITH &&
  ) WHERE (released_at IS NULL);
```

Use half-open ranges (`[)`) when constructing `occupied_during`, so one booking ending at 19:00 does not conflict with another beginning at 19:00. The assignment range must reflect the full operational occupancy buffer, not merely the guest-facing start time. Confirm that the required extension and constraint can be created by the configured Neon migration role before relying on this design.

### Transaction and lifecycle rules

1. Begin an interactive Drizzle transaction; under the proposed singleton venue-inventory lock, obtain a fresh DB clock and release overdue pending claims transactionally.
2. Calculate candidate table combinations and lock chosen table rows in deterministic order, using the shared lock order in the integration proposal.
3. Recheck closures, operating hours, active reservations, table capacity and effective occupancy ranges inside the transaction.
4. Insert the reservation and every required `reservation_tables` row atomically. Let the exclusion constraint arbitrate any remaining race; translate a conflict into a clear “slot just taken” response.
5. A reservation is `pending` until a staff member confirms it. Set `expires_at = created_at + interval '30 minutes'` on the server.
6. Expiry processing uses a conditional update (for example, only transition rows still `pending` and already expired) so it cannot overwrite a concurrent staff confirmation. Availability must ignore expired pending requests even before the cleanup worker runs.
7. Cancellation, expiry, completion, and no-show transitions must mark every active assignment released in the same transaction under the proposed history-preserving design. `seated` reservations continue to occupy their assigned tables.

Use the status set `pending`, `confirmed`, `seated`, `completed`, `cancelled`, `no_show`, and `expired`. Enforce valid transitions in server-side domain logic and record staff actions in `audit_log`.

### Indexes to retain or revise

- Retain an active reservation lookup index suitable for `local_date`, start/end filtering, and status filtering, but verify its usefulness with `EXPLAIN ANALYZE` against the actual query.
- Do not create the obsolete unique `reservations(table_id, starts_at)` index for a fresh implementation. If it was ever applied, remove it only after the assignment-based constraint is verified.
- Add indexes for `reservation_tables.reservation_id` and `reservation_tables.table_id` as required by foreign-key joins and assignment cleanup. The GiST exclusion constraint supplies its own supporting index.
- Keep a unique normalized email index on `staff_users` if email is stored there; if staff rows reference Better Auth user IDs, make that reference unique as appropriate.

### Notifications and backup recovery

- Persist notification intent in an outbox table in the same transaction as the reservation state change. A worker sends pending acknowledgement and post-confirmation email separately, retries transient failures, and records delivery attempts.
- Run encrypted nightly logical backups to private object storage outside GitHub (Cloudflare R2 is a possible destination). Retain 30 days, restrict access, keep encryption keys separately, and test restoration at least monthly. Define recovery-point and recovery-time objectives before launch.
- Do not commit database dumps, guest PII, backup credentials, or encryption keys to this repository.

### Required database tests

- Two concurrent overlapping assignments for the same physical table cannot both commit.
- Adjacent half-open ranges can both commit.
- One reservation can atomically claim multiple tables.
- `seated` reservations remain unavailable.
- Expired pending requests stop blocking advisory availability and can be reclaimed transactionally even when the expiry worker has not yet run.
- A staff confirmation racing with expiry has exactly one valid outcome.
- Cancellation/expiry/completion/no-show releases or closes every associated assignment.
- Failed email delivery is retried without duplicating the reservation or state transition.

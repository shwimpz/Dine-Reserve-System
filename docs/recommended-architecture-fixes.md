# Recommended Architecture Fixes

> Consolidated follow-up to the repository review. This document turns the five recommended fixes into implementation-ready decisions for the single-restaurant Dine Reserve System.
>
> **Scope:** architecture and implementation guidance only. It does not apply database migrations or change application behavior.

## 1. Prevent overlapping reservations (high priority)

### Problem

A unique index on `(table_id, starts_at)` rejects two reservations with the exact same start time, but it does not reject overlapping intervals such as 18:00–19:30 and 19:00–20:30. The current index predicate also excludes `seated` reservations even though the availability plan treats them as occupied.

### Recommended database guarantee

Use a PostgreSQL exclusion constraint so the database itself rejects overlapping time ranges for the same physical table. Enable `btree_gist` in a reviewed migration:

```sql
CREATE EXTENSION IF NOT EXISTS btree_gist;

ALTER TABLE reservations
  ADD CONSTRAINT reservations_no_overlapping_active_table_time
  EXCLUDE USING gist (
    table_id WITH =,
    tstzrange(starts_at, ends_at, '[)') WITH &&
  )
  WHERE (status IN ('pending', 'confirmed', 'seated'));
```

The half-open range `[)` allows one reservation to end at the exact instant the next begins. Confirm that the Neon Postgres role used for migrations can install `btree_gist` before adopting this migration.

If a reservation can occupy multiple physical tables, replace the single `table_id` on the reservation with a reservation-to-table assignment table and apply the exclusion constraint to that assignment table.

### Transaction flow

1. Validate the request and calculate `ends_at` from the configured turn duration on the server.
2. Start a database transaction.
3. Lock the candidate table row with `SELECT ... FOR UPDATE`.
4. Re-check table capacity, opening hours, closures, and overlapping active reservations inside the transaction.
5. Insert the reservation and its idempotency key.
6. Commit. Translate an exclusion-constraint conflict into a friendly “This slot was just taken; choose another time” response.

The row lock serializes assignment attempts for a given table; the exclusion constraint remains the final database-level protection. Availability shown in the browser is advisory and must always be rechecked at submission.

### Tests

- Two concurrent requests for the same table and time: exactly one succeeds.
- Partially overlapping reservations: rejected.
- Adjacent reservations where one ends as the next starts: allowed.
- A `seated` reservation blocks an overlapping booking.
- Cancelled and completed reservations do not block new bookings.
- Multi-table assignment (if supported) cannot overlap on any assigned table.

## 2. Define pending-reservation expiry (high priority)

### Recommended lifecycle

Use these states:

- `pending`: booking request is created but not yet confirmed.
- `confirmed`: booking is accepted and occupies capacity.
- `seated`: guest is currently using the table and still occupies capacity.
- `completed`: visit is finished; no longer occupies capacity.
- `cancelled`: cancelled by guest or staff; no longer occupies capacity.
- `no_show`: guest did not arrive; no longer occupies capacity.
- `expired`: pending request was not confirmed before its deadline; no longer occupies capacity.

Add a nullable `expires_at timestamptz` column. Set it when a pending reservation is created. Choose the actual confirmation window as a product decision (suggested initial default: 15 minutes) and make it configurable rather than embedding it in code.

A scheduled worker should mark overdue pending reservations as `expired`. Also treat `pending AND expires_at <= now()` as non-blocking in availability checks, so a delayed worker cannot hold inventory indefinitely. The transition should be idempotent.

### Confirmation policy

The current plan says public guests receive email confirmation but does not state whether a booking is auto-confirmed or awaits staff/email action. For the MVP, explicitly choose one policy before implementation:

- **Auto-confirm:** successful booking is immediately `confirmed`; email is a receipt/confirmation. No pending hold is needed.
- **Manual confirmation:** create `pending`, send an acknowledgement, and confirm via a staff action or a time-limited guest confirmation link. The link must be signed, single-use, and idempotent.

Do not use an expiring pending state if the product is actually auto-confirming every booking.

## 3. Make the database schema and constraints explicit (medium priority)

The following is the proposed logical schema. Adapt names and column types to the final Drizzle schema; do not create duplicate auth identity tables.

| Table | Core fields | Important rules |
|---|---|---|
| `staff_users` | `id`, `user_id`, `role`, `is_active`, `created_at`, `updated_at` | `user_id` unique FK to Better Auth `user.id`; role limited to `owner` or `staff` |
| `tables` | `id`, `name`, `capacity`, `section`, `is_active`, timestamps | capacity > 0; stable unique table name |
| `operating_hours` | `id`, `weekday`, `opens_at`, `closes_at`, `valid_from`, `valid_until` | weekday 0–6; support multiple service windows per weekday |
| `closures` | `id`, `starts_at`, `ends_at`, `reason`, `created_by` | ends_at > starts_at; may represent full or partial closure |
| `reservations` | `id`, guest name/email/phone, party size, `table_id`, `starts_at`, `ends_at`, `local_date`, `status`, `expires_at`, timestamps | party size > 0; ends_at > starts_at; FK to table; valid status constraint |
| `restaurant_config` | `id`, max party size, booking window, turn duration, timezone | single-row/single-venue configuration; timezone set to `Asia/Manila` |
| `audit_log` | `id`, `actor_user_id`, `action`, `entity_type`, `entity_id`, `metadata`, `created_at` | append-only from the application; index by entity and timestamp |
| Better Auth tables | library-managed `user`, `session`, `account` | generated and migrated using Better Auth's Drizzle schema |

### Additional constraints and indexes

- Add foreign keys for all relationships; decide explicitly whether deleting a table or staff record is restricted or soft-deactivated.
- Constrain reservation status to the lifecycle above (Postgres enum or CHECK constraint).
- Add `CHECK (party_size > 0)` and `CHECK (ends_at > starts_at)`.
- Index `reservations(local_date, starts_at)` for the day availability query, with a partial predicate matching the statuses that occupy capacity.
- Index `staff_users(user_id)` uniquely and `audit_log(entity_type, entity_id, created_at)`.
- Use UTC `timestamptz` instants and retain `local_date` as the Asia/Manila business date.
- Define how overnight service windows are represented (close on the following local date) and test daylight/timezone conversions even though the venue timezone is fixed.
- If multi-table bookings are required, model assignments explicitly rather than silently assuming one reservation always maps to one table.

## 4. Separate authentication identity from staff authorization (medium priority)

Better Auth owns identity and sessions. Application authorization belongs in `staff_users`.

- Keep Better Auth's `user`, `session`, and `account` tables library-managed.
- Use `staff_users.user_id` as a unique FK to Better Auth's user ID. Store only application-specific role and active state here.
- At sign-in, require Google's verified email and an approved staff record. Do not create a staff row automatically for arbitrary Google accounts.
- On every protected server action and admin data access, load the current session and re-check that the linked staff row exists, is active, and has the required role.
- Middleware may redirect unauthenticated users for navigation, but it is not the authorization boundary.
- Deactivate a staff record to revoke application access immediately; revoke active Better Auth sessions as part of offboarding.
- Keep the allowlist and break-glass owner process documented. Avoid having both a free-form email allowlist and a staff table act as competing sources of truth.

### Role matrix

| Capability | `staff` | `owner` |
|---|---:|---:|
| View/manage reservations | Yes | Yes |
| Mark seated, completed, cancelled, no-show | Yes | Yes |
| Manage tables and operating hours | No | Yes |
| Manage staff access and roles | No | Yes |
| Change restaurant-wide configuration | No | Yes |

## 5. Move backups out of the source repository (medium priority)

Do not store production database dumps in the application Git repository. Database exports can contain guest PII, are copied into clones and history, and make source access equivalent to access to customer records.

Recommended backup policy:

- Run an encrypted nightly `pg_dump` to a private object-storage bucket (the existing plan mentions Cloudflare R2 as an option).
- Encrypt before upload; keep encryption keys outside the repository and outside the backup bucket.
- Use least-privilege credentials dedicated to backup upload. Do not reuse the application database role.
- Define retention (suggested starting point: 7 daily, 4 weekly, and 3 monthly copies), then confirm legal/privacy requirements before production.
- Keep backup logs free of guest PII and secrets.
- Perform a restore test at least monthly into a non-production Neon branch or isolated database. A backup is not proven until it restores.
- Document recovery steps, restore owner, and target recovery point/time.
- Apply the existing 24-month guest PII retention policy to production data; ensure backup retention and deletion requests are addressed in the privacy policy and operational procedure.

## 6. Implementation order

1. Decide auto-confirm versus manual confirmation and whether a reservation can span multiple tables.
2. Finalize Drizzle schema and migration strategy, including extension availability for `btree_gist`.
3. Implement the overlap-safe transaction and database constraint.
4. Implement the reservation state transitions and expiry worker (only if manual confirmation is selected).
5. Implement staff authorization checks and role matrix.
6. Implement encrypted backups and a verified restore procedure.
7. Add unit, integration, concurrency, authorization, expiry, and restore tests before launch.

## 7. Decisions still required from the product owner

These are intentionally not guessed in this proposal:

- Auto-confirm every successful booking, or require manual confirmation?
- If manual confirmation, how long should a pending booking remain valid? Suggested default: 15 minutes.
- Can one reservation occupy multiple physical tables, or must it always use exactly one?
- What is the desired backup retention and recovery objective?
- Are partial closures and overnight operating hours required in the first release?

## 8. Acceptance criteria

- The database rejects overlapping active reservations for the same table, including concurrent requests.
- Adjacent reservations are allowed when the end and start instants match.
- Availability and booking submission use the same active-status rules.
- Pending expiry is deterministic, idempotent, and tested if pending reservations are used.
- Every admin operation verifies session, active staff membership, and role server-side.
- Staff deactivation prevents further admin access.
- Backups are encrypted, stored outside Git, and successfully restored in a documented test.
- Migrations and tests run in CI before production deployment.

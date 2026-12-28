# Recommended Architecture Fixes

> Consolidated architecture decisions for the single-restaurant Dine Reserve System.
> **Status:** Product-owner decisions incorporated. This is implementation guidance; it does not apply migrations or change application behavior.

## 1. Approved product decisions

| Decision | Approved value |
|---|---|
| Reservation confirmation | Manual staff confirmation |
| Pending reservation expiry | 30 minutes |
| Table assignment | A reservation may occupy multiple physical tables |
| Backup retention | 30 days |

## 2. Prevent overlapping reservations

### Problem

A unique index on `(table_id, starts_at)` only rejects identical start times. It does not reject overlapping intervals. The existing predicate also excludes `seated` reservations even though seated guests still occupy tables.

### Multi-table data model

Use a join table instead of a single `table_id` on reservations:

```sql
CREATE TABLE reservation_tables (
  reservation_id uuid NOT NULL REFERENCES reservations(id),
  table_id uuid NOT NULL REFERENCES tables(id),
  PRIMARY KEY (reservation_id, table_id)
);
```

Adapt ID types to the actual Drizzle schema. A reservation may have one or more assignments. Validate that combined table capacity meets the party size, and prefer the smallest suitable combination.

### Database-level protection

The database must reject overlapping active occupancy for the same physical table. PostgreSQL's `btree_gist` extension plus an exclusion constraint over `(table_id WITH =, occupied_during WITH &&)` is a suitable approach. Use a dedicated occupancy/assignment relation that stores the time range directly; PostgreSQL exclusion constraints cannot use subqueries to look up reservation start/end values.

Illustrative shape (final migration must align types and active-row lifecycle):

```sql
CREATE EXTENSION IF NOT EXISTS btree_gist;

ALTER TABLE reservation_tables
  ADD COLUMN occupied_during tstzrange NOT NULL;

ALTER TABLE reservation_tables
  ADD CONSTRAINT reservation_tables_no_overlap
  EXCLUDE USING gist (
    table_id WITH =,
    occupied_during WITH &&
  );
```

The range should be half-open `[)`, allowing one booking to end exactly when the next begins. Ensure occupancy rows are released or archived transactionally when a reservation is cancelled, expired, completed, or marked no-show. Alternatively, keep active occupancy in a separate table and enforce the exclusion constraint there. Verify Neon extension and migration-role support before implementation.

### Transaction flow

1. Validate the request and calculate `ends_at` on the server using the configured turn duration.
2. Begin a database transaction.
3. Select candidate tables and lock them in a consistent order to reduce deadlocks.
4. Re-check operating hours, closures, capacity, and overlapping occupancy inside the transaction.
5. Insert the reservation and all selected table assignments atomically.
6. Commit. Translate a database conflict into a friendly “This slot was just taken” response.

Availability shown in the browser is advisory and must always be rechecked at submission.

### Required tests

- Concurrent requests for the same table/time: at most one succeeds.
- Partial overlap on any assigned table: rejected.
- Adjacent reservations: allowed.
- A seated reservation continues to occupy its tables.
- Cancelled, expired, completed, and no-show reservations release occupancy.
- Multi-table bookings block every assigned table for the full interval.
- Concurrent attempts using different table combinations cannot create overlapping assignments.

## 3. Manual confirmation and 30-minute expiry

### Reservation lifecycle

- `pending`: guest request received; awaits staff decision and temporarily holds assigned tables.
- `confirmed`: staff accepted the booking.
- `seated`: guest is using the assigned tables.
- `completed`: visit finished; no longer occupies capacity.
- `cancelled`: cancelled by guest or staff; no longer occupies capacity.
- `no_show`: guest did not arrive; no longer occupies capacity.
- `expired`: staff did not confirm before the deadline; no longer occupies capacity.

Add `expires_at timestamptz`. Set it server-side to creation time plus **30 minutes** for pending reservations.

### Expiry behavior

- A scheduled worker changes overdue pending reservations to `expired`.
- Availability checks must treat `pending AND expires_at <= now()` as non-blocking even if the worker is delayed.
- Expiry must be idempotent and conditional: update only rows still pending whose deadline has passed.
- Expiry releases every assigned table in the same transaction.
- A staff confirmation racing with expiry must have one winner. Use a row lock or conditional state transition; an expired reservation must never become confirmed accidentally.
- Notify the guest when the request expires, if email delivery is configured.

### Staff confirmation flow

1. Guest submits a booking request.
2. Server validates availability and creates a pending reservation, table assignments, and 30-minute deadline.
3. Send an acknowledgement email that clearly says the request is pending, not confirmed.
4. Staff reviews the request in the admin dashboard and confirms or rejects/cancels it.
5. On confirmation, atomically set status to `confirmed`, clear `expires_at`, and send the confirmation email.
6. If no staff action occurs within 30 minutes, expire the request and release its tables.

Use a durable outbox or equivalent retry mechanism so temporary email-provider failures do not lose notifications. Email processing must be idempotent.

## 4. Explicit database schema and constraints

Proposed logical schema; adapt names and types to the final Drizzle schema.

| Table | Core fields | Important rules |
|---|---|---|
| `staff_users` | `id`, `user_id`, `role`, `is_active`, timestamps | Unique FK to Better Auth `user.id`; role is owner or staff |
| `tables` | `id`, `name`, `capacity`, `section`, `is_active`, timestamps | capacity > 0; unique table name |
| `operating_hours` | weekday, open/close times, validity dates | weekday 0–6; allow multiple service windows |
| `closures` | start/end instants, reason, creator | end > start; full or partial closure |
| `reservations` | guest details, party size, start/end, `local_date`, status, `expires_at` | party size > 0; end > start; valid status |
| `reservation_tables` | reservation ID, table ID, occupied interval | Join table; multiple tables per reservation; overlap protection |
| `restaurant_config` | max party size, booking window, turn duration, timezone | Single-venue config; `Asia/Manila` |
| `audit_log` | actor, action, entity type/ID, metadata, timestamp | Append-only from app; index entity and timestamp |
| Better Auth tables | library-managed `user`, `session`, `account` | Generated/migrated with Better Auth Drizzle schema |

Additional rules:
- Add foreign keys for relationships; prefer deactivation over deleting tables or staff referenced by history.
- Constrain status to the lifecycle above (Postgres enum or CHECK).
- Add `CHECK (party_size > 0)` and `CHECK (ends_at > starts_at)`.
- Index `reservations(local_date, starts_at)` for day availability, with a partial predicate matching capacity-occupying states.
- Add unique `staff_users(user_id)` and `audit_log(entity_type, entity_id, created_at)` indexes.
- Store UTC `timestamptz` instants and retain `local_date` as the Asia/Manila business date.
- Define overnight service-window representation and test timezone conversion.
- Create, update, and release table occupancy atomically with reservation state changes.
- Decide whether pending reservations may be reassigned before confirmation; any reassignment must be transactional and overlap-safe.

## 5. Separate authentication identity from staff authorization

Better Auth owns identity and sessions. Application authorization belongs in `staff_users`.

- Keep Better Auth's `user`, `session`, and `account` tables library-managed.
- Use `staff_users.user_id` as a unique FK to Better Auth's user ID; store application role and active state here.
- At sign-in, require Google's verified email and an approved staff record. Do not auto-create staff rows for arbitrary Google accounts.
- Every protected server action and admin data access must load the session and re-check staff membership, active state, and required role.
- Middleware may redirect for navigation but is not the authorization boundary.
- Deactivate staff access immediately and revoke active sessions during offboarding.
- Keep one source of truth for staff authorization.

### Role matrix

| Capability | staff | owner |
|---|---:|---:|
| View/manage reservations | Yes | Yes |
| Confirm, seat, complete, cancel, mark no-show | Yes | Yes |
| Manage tables and operating hours | No | Yes |
| Manage staff access and roles | No | Yes |
| Change restaurant-wide configuration | No | Yes |

## 6. Encrypted backups with 30-day retention

Do not store production database dumps in the application Git repository. Dumps may contain guest PII and become available to repository clones and history.

Approved retention: **30 days**.

- Run encrypted nightly `pg_dump` to a private object-storage bucket (Cloudflare R2 is one option in the project plan).
- Encrypt before upload; keep encryption keys outside both the repository and backup bucket.
- Use least-privilege backup credentials, separate from the application DB role.
- Retain nightly backups for 30 days, then automatically delete expired objects.
- Keep logs free of guest PII and secrets.
- Restore-test at least monthly into a non-production Neon branch or isolated database.
- Document recovery steps, restore owner, and recovery objectives.
- Explain in privacy procedures that deleted guest data may remain in encrypted backups until the 30-day retention window expires.

## 7. Implementation order

1. Finalize the multi-table assignment model and verify Neon support for the required extension.
2. Finalize Drizzle schema and migrations, including overlap-safe occupancy constraints.
3. Implement transactional table selection, assignment, and booking conflict handling.
4. Implement manual confirmation, 30-minute expiry, expiry worker, and durable email retry.
5. Implement server-side staff authorization and role checks.
6. Implement encrypted nightly backups with 30-day retention and a verified restore procedure.
7. Add unit, integration, concurrency, authorization, expiry-race, email-retry, and restore tests.

## 8. Acceptance criteria

- A reservation can be assigned multiple physical tables atomically.
- No physical table can have overlapping active occupancy, including concurrent booking attempts.
- Adjacent bookings are allowed when end and start instants match.
- Pending reservations hold assigned tables for at most 30 minutes unless staff confirms them.
- Expiry is deterministic, idempotent, race-safe, and releases all assigned tables.
- Guest emails distinguish pending acknowledgement from actual confirmation.
- Every admin operation verifies session, active staff membership, and role server-side.
- Staff deactivation prevents further admin access.
- Backups are encrypted, stored outside Git, retained for 30 days, and successfully restored in a documented test.
- Migrations and tests run in CI before production deployment.

## 9. Remaining implementation details

These are technical choices, not unresolved product decisions:
- Choose the exact occupancy-table design so PostgreSQL can enforce the exclusion constraint without subqueries.
- Verify `btree_gist` availability and migration permissions on the selected Neon setup.
- Choose the scheduled worker and retry policy for expiry and transactional email outbox processing.
- Define table-combination selection (minimum excess capacity, preferred sections, deterministic tie-breaking).
- Define restore objectives and access controls for backup encryption keys.


## 10. Traceability: which existing repository documents this proposal improves

This section maps each proposal item to the current source documents and exact sections reviewed. It explains what is being clarified, corrected, or extended. The intent is to update the existing project plan coherently—not silently replace decisions in unrelated documents.

### A. Master plan — `plan.md`

| Existing location | What it currently says | Improvement proposed here |
|---|---|---|
| **§1 Scope** | Public users browse availability and book; confirmation is by email. | Clarify that a successful public submission creates a pending request, not a confirmed booking. Staff must confirm it within 30 minutes; guest emails distinguish acknowledgement from confirmation. |
| **§3 Architecture → Domain model** | Lists `reservations` and the lifecycle `pending → confirmed → seated → completed`; cancellation/no-show branches are included. | Add the `expired` state, define the meaning of each state, add `expires_at`, and introduce `reservation_tables` so one reservation can use multiple physical tables. |
| **§3 Architecture → Availability engine** | Fetches active `pending/confirmed/seated` reservations and subtracts occupied seats/tables. | Define pending expiry semantics, ensure overdue pending requests stop blocking availability, and calculate occupancy across every assigned table. Keep the server-side availability check authoritative. |
| **§3 Architecture → Double-booking prevention** | Locks a target table row and relies on a partial unique index over `(table_id, starts_at)` for pending/confirmed. | Replace exact-start-only protection with interval-overlap protection per physical table. Include seated occupancy; handle multi-table assignment in one transaction; define adjacent-slot behavior and race tests. |
| **§4 Considerations → Backups** | Nightly `pg_dump` through GitHub Actions to a private repository. | Move production dumps out of source control to encrypted private object storage; retain for 30 days; document restore tests and privacy implications. |
| **§6 Milestones** | M1 data/auth; M2 public booking; M3 admin; M5 hardening/backups; M6 concurrency test. | Add explicit implementation tasks and exit criteria for multi-table assignments, staff confirmation, 30-minute expiry, overlap constraints, email retries, and verified backup restoration. |

### B. Database plan — `plan-database.md`

| Existing location | What it currently says | Improvement proposed here |
|---|---|---|
| **§1 Security → Data protection → Backups** | Nightly dump to a private repo or R2. | Make encrypted object storage the selected approach; exclude Git repositories; set the approved 30-day retention and monthly restore test. |
| **§2 Optimization → Schema & indexes** | Active-window index; unique `(table_id, starts_at)` partial index for pending/confirmed. | Explain why exact start-time uniqueness does not stop partial overlaps. Replace it with database-enforced interval exclusion for active table occupancy, including seated reservations; support multiple assignment rows. |
| **§2 Optimization → Availability engine** | One indexed query for active bookings; slot computation in TypeScript. | Preserve the one-query/server-first principle while applying the same lifecycle and expiry rules to availability. Ensure all table assignments are considered. |
| **§2 Optimization → Concurrency** | Lock target table row, then insert; parallel-attempt integration test. | Lock candidate table rows in deterministic order, insert reservation and all assignments atomically, and add tests for overlapping intervals, different table combinations, and confirmation/expiry races. |
| **§0 Free-tier facts / §1 Security → Connections & credentials** | Neon free-tier assumptions, separate migrator/app roles, pooled runtime connection. | No replacement proposed. Add a migration preflight to verify that the chosen Neon project/role supports `btree_gist` if the exclusion-constraint design is adopted. |

### C. Authentication plan — `plan-auth.md`

| Existing location | What it currently says | Improvement proposed here |
|---|---|---|
| **§2 Sign-in flow** | Checks verified Google email against a staff allowlist; Better Auth stores identity and session. | Keep Better Auth as identity/session authority, but make the application staff record the canonical source for role and active status. |
| **§3 Security checklist → Deny by default** | Only emails in the `staff` table are allowed. | Specify the relationship between the Better Auth user and `staff_users` using a unique user ID foreign key; do not auto-provision arbitrary Google accounts. |
| **§3 Security checklist → Defense in depth** | Route guard plus `getSession()` in every admin server action. | Retain this and explicitly require active staff membership and role verification in every protected server-side operation. Middleware alone is never authorization. |
| **§3 Security checklist → Roles** | Owner manages staff/hours/config; staff manages reservations. | Add a clear permission matrix and include confirm, seat, complete, cancel, and no-show actions. |
| **§5 Implementation notes** | Describes Better Auth tables and a sign-in allowlist hook. | Clarify that Better Auth tables remain library-managed while `staff_users` is an application authorization table. |

### D. Performance plan — `plan-performance.md`

No performance budget or rendering strategy is being changed by this proposal. The current document's targets and techniques remain in place.

| Existing location | Relationship to this proposal |
|---|---|
| **§2 Rendering → Slots/availability freshness** | The stated ≤30-second freshness is a display/cache target, not permission to accept stale inventory. Booking submission must always re-check availability in the database transaction. |
| **§3 Caching ladder** | Keep the existing caching strategy, but do not treat cached availability as authoritative when committing a booking. |
| **§5 Making the network shorter** | Keep the existing Singapore Vercel/Neon region strategy. The proposed transaction and multi-table assignment must remain server-side. |
| **§7 Enforcement & monitoring** | Existing Lighthouse and size budgets remain unchanged; this proposal adds database/concurrency/expiry tests, not new frontend performance targets. |

### E. README — `README.md`

The current README contains only a title and a placeholder sentence. It does not yet document setup, architecture, environment variables, migrations, local development, testing, deployment, or operations. This proposal does not rewrite the README, but the project should replace the placeholder with a proper developer handover once implementation begins. The final README should link to `plan.md`, `plan-auth.md`, `plan-database.md`, `plan-performance.md`, and this architecture decision document.

### F. Consistency edits required when the proposal is implemented

The proposal identifies related source-plan wording that should be updated together in a follow-up documentation change:

1. In `plan.md`, change the public booking description from email confirmation alone to a pending request awaiting staff confirmation.
2. In `plan.md` and `plan-database.md`, replace the single-table reservation assumption and exact-start unique index with the multi-table assignment/interval-occupancy design.
3. In `plan-database.md`, replace the private-repository backup destination with encrypted object storage and the 30-day retention policy.
4. In `plan-auth.md`, reconcile references to a generic `staff` allowlist/table with the canonical `staff_users` relationship to Better Auth users.
5. Keep `plan-performance.md` performance targets unchanged, but explicitly state in its availability caching section that cache freshness never bypasses transactional server-side availability validation.

These are documentation alignment tasks for implementation planning. The current PR proposal file is an explanatory supplement; it does not yet edit those five original files.

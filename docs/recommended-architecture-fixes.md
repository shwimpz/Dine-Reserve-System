# Recommended Architecture Fixes

> Consolidated architecture decisions for the single-restaurant Dine Reserve System.
> **Status:** Product-owner decisions incorporated. This is implementation guidance; it does not apply migrations or change application behavior.

## 1. Approved product decisions

| Decision | Approved value |
|---|---|
| Reservation confirmation | Manual staff confirmation |
| Pending reservation expiry | 30 minutes for near-term requests; advance requests follow the proposed two-tier rule below |
| Table assignment | A reservation may occupy multiple physical tables |
| Backup retention | 30 days |

### Proposed decisions from the plan consistency review (pending team approval at M0)

These close the gaps found while reviewing the plan as a whole. Each is written as a concrete, buildable rule; none is applied to the running system. See [plan-consistency-review](plan-consistency-review.md) for the finding behind each row.

| # | Decision | Proposed value |
|---|---|---|
| 1 | Pending expiry for advance requests | Two-tier: `starts_at` within 24 h → `created_at + 30 min`; otherwise `least(created_at + 24 h, starts_at − 4 h)` |
| 2 | Slot grid | New `restaurant_config.slot_interval_minutes`; last seating = window close − `turn_duration_minutes` |
| 3 | Table combination selection | Fewest tables → least excess capacity → ascending table name (no section preference in MVP) |
| 4 | Operating-hours model | One row per service window; multiple rows per weekday; breaks are gaps between rows |
| 5 | Runtime DB connections | Direct URL for interactive transactions, pooled URL for single-statement reads, verified at M0 |
| 6 | Email sending domain and quota | Domain you control is required to send; verify Resend daily/monthly caps and budget a paid tier |
| 7 | Outbox dispatch and scheduler quota | Send immediately after commit; low-frequency sweep retries; GitHub Actions scheduled workflow as QStash fallback |

## 2. Prevent overlapping reservations

### Problem

A unique index on `(table_id, starts_at)` only rejects identical start times. It does not reject overlapping intervals. The existing predicate also excludes `seated` reservations even though seated guests still occupy tables.

### Multi-table data model

Use a join table with its own UUID primary key rather than a composite primary key. The UUID preserves historical assignments if a reservation later claims the same table again. Both parent IDs and FK columns are UUIDs.
 
### Database-level protection

The [schema contract](examples/schema-contract.sql) and [btree_gist integration proposal](btree-gist-integration.md) define the same assignment table and constraints as the [ERD](../figures/database-erd.md):

```sql
-- Apply once using the authorized CI migration role.
-- Parent reservations and tables must exist first.
CREATE EXTENSION IF NOT EXISTS btree_gist;

CREATE TABLE reservation_tables (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  reservation_id uuid NOT NULL REFERENCES reservations(id) ON DELETE RESTRICT,
  table_id uuid NOT NULL REFERENCES tables(id) ON DELETE RESTRICT,
  occupied_during tstzrange NOT NULL,
  assigned_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  released_at timestamptz,
  CONSTRAINT reservation_tables_valid_range CHECK (
    NOT isempty(occupied_during)
    AND NOT lower_inf(occupied_during)
    AND NOT upper_inf(occupied_during)
    AND isfinite(lower(occupied_during))
    AND isfinite(upper(occupied_during))
    AND lower_inc(occupied_during)
    AND NOT upper_inc(occupied_during)
  ),
  CONSTRAINT reservation_tables_release_time CHECK (
    released_at IS NULL OR released_at >= assigned_at
  ),
  CONSTRAINT reservation_tables_no_overlap
    EXCLUDE USING gist (
      table_id WITH =,
      occupied_during WITH &&
    ) WHERE (released_at IS NULL)
);

CREATE UNIQUE INDEX reservation_tables_one_active_pair
  ON reservation_tables (reservation_id, table_id)
  WHERE released_at IS NULL;

CREATE INDEX reservation_tables_reservation_idx
  ON reservation_tables (reservation_id);
CREATE INDEX reservation_tables_table_idx
  ON reservation_tables (table_id);
```

Only unreleased assignments block capacity. Release every assignment atomically on a terminal transition. Stored ranges are finite, nonempty and half-open. Do not use a second occupancy table or a composite PK in this proposed design. Validate Neon permissions before applying real migrations.

### Transaction flow

1. Validate the request and calculate `ends_at` on the server using the configured turn duration.
2. Begin a database transaction.
3. Lock the singleton inventory/config row, obtain a fresh database clock, expire overdue pending claims, then lock reservation and candidate table rows in deterministic ID order.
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

## 3. Manual confirmation and pending expiry

### Reservation lifecycle

- `pending`: guest request received; awaits staff decision and temporarily holds assigned tables.
- `confirmed`: staff accepted the booking.
- `seated`: guest is using the assigned tables.
- `completed`: visit finished; no longer occupies capacity.
- `cancelled`: cancelled by guest or staff; no longer occupies capacity.
- `no_show`: guest did not arrive; no longer occupies capacity.
- `expired`: staff did not confirm before the deadline; no longer occupies capacity.

Add `expires_at timestamptz`, always set server-side. **Proposed two-tier rule (pending team approval at M0):**

- `starts_at` within **24 hours** of submission → `expires_at = created_at + interval '30 minutes'`. This keeps the already-approved 30-minute value exactly where it belongs: imminent, scarce capacity with staff on shift.
- otherwise → `expires_at = least(created_at + interval '24 hours', starts_at - interval '4 hours')`. Advance requests get up to a day to be confirmed, and no hold survives to within 4 hours of service.

Both branches keep `expires_at > created_at`, satisfying `reservations_expiry_after_creation`. Keep the three values (30 min, 24 h, 4 h) as named constants in the reservation service; promote them to `restaurant_config` only if the team wants them tunable. A single fixed 30-minute deadline for every request is rejected: a booking submitted for three weeks out would expire before any staff member could act on it.

### Expiry behavior

- A scheduled worker changes overdue pending reservations to `expired`.
- Availability checks must treat `pending AND expires_at <= now()` as non-blocking even if the worker is delayed.
- Expiry must be idempotent and conditional: update only rows still pending whose deadline has passed.
- Expiry releases every assigned table in the same transaction.
- A staff confirmation racing with expiry must have one winner. Use a row lock or conditional state transition; an expired reservation must never become confirmed accidentally.
- Notify the guest when the request expires, if email delivery is configured.

### Staff confirmation flow

1. Guest submits a booking request.
2. Server validates availability and creates a pending reservation, table assignments, and the server-computed expiry deadline described above.
3. Send an acknowledgement email that clearly says the request is pending, not confirmed.
4. Staff reviews the request in the admin dashboard and confirms or rejects/cancels it.
5. On confirmation, atomically set status to `confirmed`, clear `expires_at`, and send the confirmation email.
6. If no staff action occurs before the deadline, expire the request and release its tables.

Use a durable outbox or equivalent retry mechanism so temporary email-provider failures do not lose notifications. Email processing must be idempotent.

## 4. Explicit database schema and constraints

Proposed logical schema; adapt names and types to the final Drizzle schema.

| Table | Core fields | Important rules |
|---|---|---|
| `staff_users` | `id` UUID, `user_id` text, `approved_email`, `role`, `is_active`, timestamps | Nullable unique FK to Better Auth `user.id`; normalized unique approved email; role is owner or staff |
| `tables` | `id`, `name`, `capacity`, `section`, `is_active`, timestamps | capacity > 0; unique table name |
| `operating_hours` | weekday, open/close times, validity dates | **one row per service window**; multiple rows per weekday are allowed and a break is the gap between them; weekday 0–6; reject overlapping windows for the same weekday and validity range |
| `closures` | start/end instants, reason, creator | end > start; full or partial closure |
| `reservations` | guest details, party size, start/end, `local_date`, status, `expires_at` | party size > 0; end > start; valid status |
| `reservation_tables` | `id`, `reservation_id`, `table_id`, `occupied_during`, `assigned_at`, `released_at` | UUID PK/FKs; partial unique active pair and partial GiST exclusion |
| `notification_outbox` | `id`, `reservation_id`, `event_type`, `status`, `dedupe_key`, `attempt_count`, `next_attempt_at`, `created_at` | UUID FK; unique dedupe key |
| `notification_attempts` | `id`, `outbox_id`, `attempt_no`, `delivery_status`, `provider_message_id`, `sanitized_error_code`, `attempted_at` | UUID FK; unique (outbox_id, attempt_no) |
| `restaurant_config` | max party size, booking window, turn duration, **slot interval**, timezone | Single-venue config; `Asia/Manila`; `slot_interval_minutes` spaces offered start times and is independent of `turn_duration_minutes` |
| `audit_log` | actor, action, entity type/ID, metadata, timestamp | Append-only from app; index entity and timestamp |
| Better Auth tables | library-managed `user`, `session`, `account`, `verification` | Generated/migrated with Better Auth Drizzle schema |

Additional rules:
- Add foreign keys for relationships; prefer deactivation over deleting tables or staff referenced by history.
- Constrain status to the lifecycle above (Postgres enum or CHECK).
- Add `CHECK (party_size > 0)` and `CHECK (ends_at > starts_at)`.
- Index `reservations(local_date, starts_at)` for day availability, with a partial predicate matching capacity-occupying states.
- Add unique `staff_users(user_id)` and `audit_log(entity_type, entity_id, created_at)` indexes.
- Store UTC `timestamptz` instants and retain `local_date` as the Asia/Manila business date.
- Overnight service windows are defined: `closes_at < opens_at` runs past midnight and belongs to the business date on which the window opens. Test the timezone conversion.
- Slot generation: candidate starts on the `slot_interval_minutes` grid from each matching service window, with the last seating at `closes_at − turn_duration_minutes`. The full algorithm is in the master plan's availability engine.
- Table combination selection is deterministic and shared by the advisory preview and the booking transaction: fewest tables, then least excess capacity, then ascending table name. Reject the request when no combination fits rather than returning an empty slot list.
- Reject overlapping service windows for the same weekday and validity range in the service; the schema cannot express this as a simple constraint, so it needs a service-level test.
- Create, update, and release table occupancy atomically with reservation state changes.
- Decide whether pending reservations may be reassigned before confirmation; any reassignment must be transactional and overlap-safe.

## 5. Separate authentication identity from staff authorization

Better Auth owns identity and sessions. Application authorization belongs in `staff_users`.

- Keep Better Auth's `user`, `session`, and `account` tables library-managed.
- Use nullable unique text `staff_users.user_id` as the FK to Better Auth's user ID and `staff_users.approved_email` as the normalized unique allowlist. Link once after verified sign-in; store application role and active state here.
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
4. Implement manual confirmation, the two-tier pending expiry, the expiry worker, and durable email retry.
5. Implement server-side staff authorization and role checks.
6. Implement encrypted nightly backups with 30-day retention and a verified restore procedure.
7. Add unit, integration, concurrency, authorization, expiry-race, email-retry, and restore tests.

## 8. Acceptance criteria

- A reservation can be assigned multiple physical tables atomically.
- No physical table can have overlapping active occupancy, including concurrent booking attempts.
- Adjacent bookings are allowed when end and start instants match.
- Pending reservations hold their assigned tables for the duration of their expiry window — 30 minutes when the visit starts within 24 hours, otherwise until the earlier of 24 hours after submission and 4 hours before service — unless staff confirms them.
- Expiry is deterministic, idempotent, race-safe, and releases all assigned tables.
- Guest emails distinguish pending acknowledgement from actual confirmation.
- Every admin operation verifies session, active staff membership, and role server-side.
- Staff deactivation prevents further admin access.
- Backups are encrypted, stored outside Git, retained for 30 days, and successfully restored in a documented test.
- Migrations and tests run in CI before production deployment.

## 9. Remaining implementation details

These are technical choices, not unresolved product decisions:
- The occupancy-table design is fixed by the [schema contract](examples/schema-contract.sql); confirm it still matches the generated Better Auth schema at M1.
- Verify `btree_gist` availability and migration permissions on the selected Neon setup.
- Confirm the outbox sweep cadence fits the chosen scheduler's quota; the dispatch model itself is proposed in §1.
- Table-combination selection is specified in §4; section preference is deliberately left out of MVP.
- Define restore objectives and access controls for backup encryption keys.
- Run the M0 verification gates added by the consistency review: direct-URL interactive transaction, Resend quotas and sending domain, scheduler cadence.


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

The README now documents the project's objectives, the proposed stack, the document index and the current architecture decisions. It still lacks setup, environment variables, migrations, local development, testing, deployment and operations runbooks; that developer handover remains due once implementation begins, and M6 lists it as a deliverable. The final README should link to `plan.md`, `plan-auth.md`, `plan-database.md`, `plan-performance.md`, and this architecture decision document.

### F. Consistency review

The original traceability tables above describe the pre-revision baseline, not alternative implementation instructions. Where they mention a flat "30-minute" expiry, that value has since been refined into the two-tier rule in §3; the tables are retained as a record of what this proposal corrected at the time. The current plans and ERD use the same proposed [schema contract](examples/schema-contract.sql). See the [schema consistency audit](schema-consistency-audit.md) for remaining validation gates. Keep the existing performance targets and approved expiry/retention decisions unchanged.


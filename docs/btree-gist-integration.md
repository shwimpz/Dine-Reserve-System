# PostgreSQL btree_gist — Double-booking prevention and integration

**Status:** Proposed database implementation for PR #6, following the [technology stack proposal](technology-stack.md). No production database or application code has been changed. This document makes the occupancy approach in [plan-database.md](../plan-database.md) concrete; the team must approve and validate it before implementation.

## 1. Why the extension is needed

A conventional unique constraint on (table_id, starts_at) rejects two reservations that begin at the same instant. It does not reject reservations for the same table that begin at different times but overlap. Checking availability in JavaScript alone also leaves a race: two guests can both see the last slot as available before either one writes to the database.

PostgreSQL has built-in range types and exclusion constraints. Its GiST (Generalized Search Tree) indexing mechanism can compare ranges for overlap. The bundled **btree_gist** extension adds GiST operator classes for ordinary scalar values, including UUIDs and integers. This allows the physical table ID and the occupied time interval to participate in the same GiST-backed exclusion constraint.

The extension is not an independent database, ORM or JavaScript package, and it does not prevent double bookings by itself. PostgreSQL enforces the exclusion constraint we define using it.

| Component | Role |
| --- | --- |
| btree_gist | Enables GiST equality comparison for table_id, assumed UUID in the proposed schema. |
| tstzrange | Represents a time interval using timestamp-with-time-zone endpoints. |
| = | Checks whether two assignments refer to the same physical table. |
| && | Checks whether two occupied intervals overlap. |
| EXCLUDE USING gist | Prevents two qualifying rows for which both comparisons are true; maintains the supporting GiST index automatically. |

The invariant is: no two **unreleased** assignments may have the same table ID and overlapping occupied time ranges. A conventional B-tree unique constraint remains useful for IDs; it does not replace this interval rule.

## 2. Demonstration

All examples below use Philippine local time (Asia/Manila, UTC+08:00), with a hypothetical 90-minute occupancy duration and no additional cleanup buffer. The durations are illustrations, not approved restaurant settings.

| Attempt | Physical table | Occupied interval | Result |
| --- | --- | --- | --- |
| A | T01 | 18:00–19:30 | Accepted |
| B | T01 | 18:30–20:00 | Rejected: overlaps A |
| C | T02 | 18:30–20:00 | Accepted: different table |
| D | T01 | 19:30–21:00 | Accepted: boundary touches but does not overlap A |
| E | T01 + T03 | 18:45–20:15 | Entire booking rejected if T01 is occupied; T03 cannot be left partially assigned. |

```mermaid
gantt
    title Illustrative occupancy comparison (Asia/Manila)
    dateFormat HH:mm
    axisFormat %H:%M
    section Table T01
    A - accepted :a, 18:00, 90m
    B - rejected (illustrative) :crit, b, 18:30, 90m
    D - accepted :d, 19:30, 90m
    section Table T02
    C - accepted :c, 18:30, 90m
```

A half-open interval [start, end) includes the start but excludes the end. PostgreSQL's tstzrange constructor takes '[)' as the third argument. A booking ending at 19:30 therefore does not conflict with one starting at 19:30, unless the first booking's operational cleanup buffer extends its stored occupied range.

```sql
SELECT
  tstzrange('2027-01-05 18:00+08', '2027-01-05 19:30+08', '[)')
    && tstzrange('2027-01-05 18:30+08', '2027-01-05 20:00+08', '[)')
    AS overlaps,  -- true
  tstzrange('2027-01-05 18:00+08', '2027-01-05 19:30+08', '[)')
    && tstzrange('2027-01-05 19:30+08', '2027-01-05 21:00+08', '[)')
    AS adjacent_overlaps;  -- false
```

The [full-schema review harness](examples/schema-contract-test.sql) exercises the same proposed tables and FK types. A standalone [rollback-only SQL demonstration](examples/btree-gist-demo.sql) checks these scenarios, rejection SQLSTATE 23P01, release and all-or-nothing multi-table inserts. Run it on an isolated PostgreSQL/Neon test database, not production.

## 3. Integration with the proposed technology stack

```mermaid
flowchart TD
    U[Guest booking page] --> A[Next.js Server Action]
    S[Authorized staff dashboard] --> T[Reservation transition action]
    J[Signed QStash trigger] --> W[Expiry job handler]
    A --> V[Zod validation and rate limiting]
    T --> P[Better Auth session and staff role check]
    V --> B[Reservation service]
    P --> B
    W --> B
    B --> D[Drizzle interactive transaction]
    D --> N[(Neon PostgreSQL)]
    N --> X[GiST exclusion constraint]
    X -->|No conflict| C[Commit reservation and all table assignments]
    X -->|23P01 conflict| R[Rollback and slot-taken response]
    C --> O[Durable notification outbox]
```

- **Next.js / Node.js:** receives the booking form, validates party size, date, requested slot and contact data, and invokes the reservation service. The service decides table IDs and time ranges; the browser never supplies trusted assignment data.
- **Drizzle:** sends parameterized SQL using a connection supporting interactive transactions (Neon WebSocket serverless driver with a compatible Drizzle adapter). Booking, expiry and transition transactions use the **direct (non-pooled) Neon URL** so the same backend session is held from lock acquisition to commit; advisory reads may use the pooled URL. A non-interactive HTTP-only query adapter must not be used for this flow, and the pooled URL must not be assumed to hold a locked transaction until it is verified at M0.
- **Neon:** hosts PostgreSQL and its supported extension. It enforces the constraint for every write, including requests from separate Vercel function instances.
- **Better Auth:** handles staff identities and sessions; the application checks active staff and role before each privileged state transition.
- **Upstash Redis / QStash:** Redis rate-limits requests; the signed scheduler triggers expiry and notification jobs. Neither owns occupancy records.
- **Resend:** sends email from the committed outbox. Email failures cannot undo a committed booking.

## 4. Neon setup and migration responsibilities

Neon lists btree_gist as a supported Postgres extension. Actual privileges and extension version in the team's chosen project/database still need verification.

1. Create an isolated dev/test database with synthetic data (avoid copying production guest records into a shared test branch).
2. Obtain three named connections from the Neon console (never assume a pooler port): a **direct** connection for the migration role, a **direct TLS** URL for the application's interactive-transaction path, and a **pooled TLS** URL for single-statement reads. Verify at M0 that the direct application URL holds a multi-statement transaction that locks, re-reads and rolls back.
3. Connect using the authorized migration role in the target database, run the preflight below, then enable the extension through a reviewed migration. It must be available in each target database; the app should never install it at runtime.
4. Verify that both the extension and exclusion constraint exist after migrations run. Fail CI if production-target schema verification is missing or the constraint cannot be applied. Do not silently fall back to JavaScript-only checks.
5. If the migrator cannot install the extension, an authorized database administrator can install it once using the appropriate permissions. Do not grant administrative privileges to APP_URL.

```sql
-- Read-only preflight, against the intended database:
SELECT current_database(), current_user, current_setting('server_version');
SELECT name, default_version, installed_version
FROM pg_available_extensions WHERE name = 'btree_gist';

-- Authorized migration role only (not application runtime):
CREATE EXTENSION IF NOT EXISTS btree_gist;

SELECT extname, extversion FROM pg_extension WHERE extname = 'btree_gist';
```

### Drizzle migration workflow (at M1, after scaffolding)

- Define ordinary tables/columns/foreign keys in the TypeScript database schema. Represent tstzrange using the actual pinned Drizzle version's range or custom-type mapping; validate round-trip timezone and bounds handling.
- Generate and review the base schema migration. If exclusion constraints are not represented by the selected Drizzle version, generate a custom SQL migration with `pnpm exec drizzle-kit generate --custom --name=table-occupancy`, add the extension, checks and constraint, and commit the migration.
- Apply in the isolated test environment using `pnpm exec drizzle-kit migrate` configured with MIGRATOR_URL. Ensure ordering: extension before GiST constraint; parent tables before foreign keys.
- Use SQL migration tests and catalog introspection to detect accidentally dropped constraints. Do not run schema push against production or include raw secrets in GitHub.

The application imports the transaction-capable Drizzle client from src/server/db; only server modules may use APP_URL. MIGRATOR_URL belongs to protected CI configuration, not client bundles or the application deploy. Pin and compatibility-test the driver/framework versions under the stack proposal.

## 5. Proposed database implementation

The [application schema contract](examples/schema-contract.sql) defines UUID primary keys in reservations(id) and tables(id), with matching UUID foreign keys in reservation_tables. This is the proposed physical naming/type contract shared with the ERD. The generated Better Auth schema and integration must still be verified at M1.

Use one assignment row per physical table per reservation, including a stored range and a nullable released_at marker. A separate assignment UUID (rather than only a composite primary key) allows historical assignment records to survive eventual reassignments. Partial constraints apply only to unreleased rows. This is a proposal for team approval; assignment-history retention must follow the project's privacy rules.

### Migration shape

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

The exclusion index prevents same-table time overlap, while the partial unique index prevents assigning one table twice to the same active booking. Historical rows do not hold capacity because released_at is no longer NULL. Keep released rows for authorized historical use; restrict update/delete rights and maintain audit records. Remove the obsolete reservations(table_id, starts_at) unique index once the assignment-based constraint is verified. If migrating existing data, backfill valid ranges, resolve pre-existing overlaps and only then enable the exclusion constraint.

The reservation row remains authoritative for status, party size, guest information, UTC start/end and expires_at. The assignment range is authoritative for booked occupancy. All rows for one reservation receive a server-derived occupied interval, including approved buffer; any edit to scheduling must update all active assignments atomically and recheck the constraint.

### Availability query (parameterized repository template)

```sql
SELECT DISTINCT rt.table_id
FROM reservation_tables AS rt
JOIN reservations AS r ON r.id = rt.reservation_id
WHERE rt.released_at IS NULL
  AND r.status IN ('pending', 'confirmed', 'seated')
  AND (r.status <> 'pending' OR r.expires_at > clock_timestamp())
  AND rt.occupied_during && tstzrange($1::timestamptz, $2::timestamptz, '[)');
```

This is advisory when called for a public slot preview. It excludes overdue pending requests from displayed occupancy. The actual constraint does **not** reference current time or another table, because active index membership cannot depend on a volatile clock or a cross-table subquery. A delayed worker may therefore leave an unreleased assignment until the next booking transaction releases it. Never try to encode now() in the exclusion predicate.

## 6. Backend booking transaction

For the single-restaurant MVP, propose a coarse, transaction-scoped inventory lock, acquired by every booking, expiry, staff transition and inventory/schedule mutation before reading or writing occupancy. A stable singleton restaurant_config row locked with SELECT FOR UPDATE is sufficient; seed it at M1 and protect it from deletion. This simplifies interleaving across multi-table combinations and configuration changes without introducing distributed locks. Keep transactions short and benchmark contention. The exclusion constraint remains the final guard even if a writer bypasses the application lock.

**Lock order:** singleton inventory/config row first; reservation rows (ascending ID if multiple); then physical table rows (ascending ID); then assignment writes. Re-read mutable inventory after the lock. All writers must use the same protocol, including background jobs and owner configuration changes.

Proposed service flow:

1. Validate the request server-side, rate-limit, normalize dates to Asia/Manila, and use an idempotency key to handle retries.
2. Open a Drizzle interactive transaction (use READ COMMITTED with the common lock or explicitly test alternative isolation).
3. Acquire the singleton inventory lock, then obtain a fresh database clock instant. For pending expiry, use clock_timestamp() after acquiring the lock; do not use a transaction-start timestamp that may be stale after waiting.
4. Lock and expire overdue pending reservations; set status to expired and released_at for every unreleased assignment in the same transaction. Add expiry notification intent to the outbox. This step ensures expired holds cannot falsely block a valid new claim even if the scheduler is delayed.
5. Re-read operating hours, closures, table inventory and capacity; derive the occupancy range and choose a compatible combination of free physical tables. Lock chosen table rows in deterministic order. Reject the booking if the party cannot be accommodated.
6. Insert the pending reservation with server-generated `created_at` and an `expires_at` computed from the two-tier rule in [the master plan](../plan.md) (`created_at + 30 minutes` for visits starting within 24 hours, otherwise `least(created_at + 24 hours, starts_at − 4 hours)`). Insert all selected physical table assignments and the acknowledgement outbox row in the same transaction. Check idempotency uniqueness at the database boundary.
7. Commit. Only now show an acknowledgement, not confirmation, and invalidate the relevant availability cache. Do not send email while holding locks.
8. If the database raises exclusion_violation (SQLSTATE 23P01 for reservation_tables_no_overlap), the whole attempted booking transaction rolls back, including any inserted assignments. Refresh availability and return SLOT_TAKEN. Retry transient serialization/deadlock errors (40001/40P01) only with a bounded full-transaction retry and the same idempotency key. Unexpected database errors remain generic to guests and are logged safely.

Illustrative TypeScript service boundary (pseudocode; helper functions are not implemented yet):

```ts
try {
  const booking = await db.transaction(async (tx) => {
    await lockVenueInventory(tx);
    const now = await readDatabaseClock(tx);
    await expireDuePendingReservationsAndRelease(tx, now);
    const replay = await findIdempotentBooking(tx, input);
    if (replay) return replay;
    const selection = await recheckAndLockAvailableTables(tx, input);
    const reservation = await insertPendingReservation(tx, input, selection);
    await insertAllAssignments(tx, reservation.id, selection);
    await enqueueAcknowledgement(tx, reservation.id);
    return reservation;
  });
  return { ok: true, status: booking.status };
} catch (error) {
  // Extract SQLSTATE + constraint from the actual driver's error/cause.
  if (isConstraintError(error, "23P01", "reservation_tables_no_overlap")) {
    return { ok: false, code: "SLOT_TAKEN" };
  }
  throw error; // outer boundary handles retries and sanitized errors
}
```

No caller can select a physical table or claim capacity without the authoritative service. If a failed booking rolls back expiry cleanup too, expired rows are still excluded from advisory reads and a later valid transaction or the worker will retry cleanup.

### Lifecycle and release

| Reservation state | Assignment treatment |
| --- | --- |
| pending, deadline not passed | Unreleased: temporary hold on all chosen tables. |
| confirmed | Keep assignments unreleased; confirmation must win against expiry before deadline. |
| seated | Keep unreleased; staff controls seating and completion. |
| expired, cancelled, completed, no_show | Set released_at for every unreleased assignment in the same transaction as the status change and audit/outbox entry. |

The staff-confirmation and expiry paths both lock inventory and the relevant reservation. A confirmation must conditionally update only pending rows with expires_at strictly later than a fresh database clock; expiry accepts pending rows whose deadline is <= the clock. Neither can overwrite the other's committed outcome.

The stored range guards **scheduled** occupancy, not real-world seating beyond the planned end. If seated guests overrun, block new immediate assignments/seating on that table until staff releases it and surface conflicts with already-confirmed future bookings. Extending an existing occupied range must use the same constraint and fail if it conflicts; resolve the future assignment operationally, never override the constraint. The final buffer/overrun policy remains for team approval.

## 7. Verification and acceptance criteria

| Test | Expected result |
| --- | --- |
| Same table, equal start/end | Second insert fails with 23P01. |
| Same table, partial overlap or containment | Rejected even with different start times. |
| Different tables, overlapping time | Both succeed. |
| Same table, adjacent half-open intervals | Both succeed when stored operational ranges touch. |
| Null, empty, infinite or invalid range | Rejected by schema validation/checks. |
| Multi-table booking with one conflicting table | All inserts roll back; no partial reservation or outbox. |
| Independent concurrent transactions claim the same table/time | At most one commits; second waits for first result then fails on conflict if first commits. |
| First competing transaction rolls back | Waiting transaction may succeed when otherwise valid. |
| Pending expiry, including delayed worker | Server transaction releases due claims before reusing table. |
| Confirmation races expiry | One valid transition outcome; expired request cannot be confirmed. |
| Cancellation/completion/no-show | Historical assignments remain, capacity released atomically. |
| Seated/overrun | Staff cannot seat new guests into an occupied physical table. |
| Retry after lost network response | Idempotency returns existing booking instead of creating a duplicate. |
| Migration + app-role checks | Extension and named constraint present; app can write valid claims but cannot alter schema. |

### Post-migration verification

```sql
SELECT conname, contype, pg_get_constraintdef(oid) AS definition
FROM pg_constraint
WHERE conrelid = 'reservation_tables'::regclass
  AND conname = 'reservation_tables_no_overlap';
```

Expect contype = 'x' plus the table ID equality, range overlap and unreleased predicate in the definition. Run the rollback-only demo first, then implement integration tests against the real migration. For concurrency tests use independent DB sessions, not two operations inside the same transaction. Test using runtime and migration credentials separately. Gate rollout on successful execution, not merely the existence of this document.

## 8. Implementation placement and next steps

| Proposed file/module from Request #1 | Responsibility |
| --- | --- |
| drizzle/ custom migration | Extension and exclusion constraint DDL checked into Git. |
| src/server/db/ schema and repository | Map range type, parameterized reads and writes, interactive transaction configuration. |
| src/server/services/ | Deterministic assignment, inventory lock, booking and lifecycle transitions. |
| src/actions/booking.ts | First-party form entry point, validation, rate limit and conflict response. |
| src/actions/reservations.ts | Authorized staff transition entry point. |
| src/app/api/internal/jobs/route.ts | Signed scheduled trigger, calls expiry/outbox service. |
| tests/integration/ | Constraint, concurrency, expiry and migration tests with synthetic data. |

Complete Request #1's stack approval and scaffolding first. Then implement M1 migration/permission checks, M2 booking/expiry services, M3 staff lifecycle operations and M6 concurrent testing before production use.

### References

- [PostgreSQL btree_gist](https://www.postgresql.org/docs/current/btree-gist.html)
- [PostgreSQL range types and exclusion constraints](https://www.postgresql.org/docs/current/rangetypes.html)
- [PostgreSQL SQLSTATE error codes](https://www.postgresql.org/docs/current/errcodes-appendix.html)
- [Neon btree_gist extension](https://neon.com/docs/extensions/btree_gist)
- [Neon roles and permissions](https://neon.com/docs/reference/compatibility)
- [Neon connection methods](https://neon.com/docs/connect/choose-connection)
- [Drizzle custom SQL migrations](https://orm.drizzle.team/docs/kit-custom-migrations)


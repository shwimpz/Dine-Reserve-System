# Schema consistency review — PR #6

Addresses [UAZeus's merge review](https://github.com/shwimpz/Dine-Reserve-System/pull/6#issuecomment-8185243904).

## Proposed source of truth

- [Application SQL contract](examples/schema-contract.sql): ten application entities, physical column names, FK types and proposed constraints.
- [ERD](../figures/database-erd.md) and [SVG](../figures/database-erd.svg): same application entities and fields; Better Auth's four illustrative entities are generated separately.
- [Integration guide](btree-gist-integration.md): same assignment DDL, lock order, conflict handling and release semantics.
- [Full-schema harness](examples/schema-contract-test.sql): rollback-only check using a disposable DB and an auth ID fixture. The [original sequential demo](examples/btree-gist-demo.sql) remains a smaller constraint illustration, not a migration.

| Check | Aligned proposal |
| --- | --- |
| Application primary keys | UUID id on all ten app tables; auth user.id is proposed text, to confirm against generated schema |
| Assignment foreign keys | reservation_id → reservations.id; table_id → tables.id (both UUID) |
| Identity FK | staff_users.user_id nullable unique text → user.id; approved_email unique normalized text |
| Audit/closure FKs | actor_staff_id nullable; created_by_staff_id required; both UUID → staff_users.id |
| Notification FKs | reservation_id UUID → reservations.id; outbox_id UUID → notification_outbox.id |
| History | independent assignment UUID; partial unique (reservation_id, table_id) when released_at IS NULL |
| Overlap | reservation_tables_no_overlap: GiST table_id WITH =, occupied_during WITH &&, predicate released_at IS NULL |
| Range | finite nonempty half-open tstzrange; adjacent times allowed |
| Singleton | restaurant_config unique expression index, seed one row, prohibit deletion via application permissions |
| Roles | enum staff_role; reservation status: enum reservation_status |

## Proposed details needing team review

- The contract uses nullable guest contact fields to support anonymization while preserving history; validate required booking inputs in the service. Restrict FK-parent deletion; define anonymization/retention procedures and role permissions. No production customer data should enter test fixtures.
- Operating hours weekday 0 = Sunday; closes_at earlier than opens_at means next-day closing. No row means closed. Validate overlapping service windows in the service.
- Exact Better Auth-generated types/physical names and installed extension privileges must be verified at M1. Auth fixtures deliberately do not mimic full Better Auth internals.
- Enforce state transitions, actual capacity, at least one active assignment, correct occupancy range, lock order, idempotency request matching, audit, cleanup and outbox consistency in the transactional service. Constraints alone do not enforce these cross-row rules.
- Restrict append-only audit privileges, define notification event/status vocabulary and retry policy, decide seated overrun/cleanup buffer, and preserve approved manual confirmation, the pending-expiry rule (30 minutes for near-term visits; the two-tier rule proposed in the consistency review for advance requests) and 30-day retention. Configurability requests are separate review items.

## Required verification

Run the harness only against an isolated disposable database using the command in its header. It uses the real proposed application contract and a minimal auth fixture; it is not a production migration or a concurrency test. Run independent-session concurrent transactions, actual generated auth migration/FK tests, pending expiry vs confirmation races, stale hold reclaim tests, service integration and migration-role permission checks before M1/M6 sign-off. Do not claim the operational guarantees on documentation inspection alone.


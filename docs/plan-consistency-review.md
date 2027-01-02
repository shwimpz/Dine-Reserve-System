# Plan consistency review

**Status:** findings written into the source plans; every proposal below needs team approval at M0. Nothing in this document has been implemented.
**Scope:** a whole-plan read of `plan.md`, `plan-database.md`, `plan-auth.md`, `plan-performance.md`, `docs/technology-stack.md`, `docs/recommended-architecture-fixes.md`, `docs/btree-gist-integration.md` and `docs/examples/schema-contract.sql` before any code is written.

## Why this document exists

Six gaps surfaced while reading the plan as a whole rather than one document at a time. Each was either a **contradiction between documents** or a **rule the plan assumed but never wrote down**. All six are fixed in place in the source documents; this file records what was wrong, what changed, and what still needs a decision.

## Findings and fixes

| # | Finding | Where it appeared | Fix (written into) | Status |
|---|---|---|---|---|
| 1 | A request could expire while staff were off duty | [Master plan §7](../plan.md#reservation-lifecycle-and-confirmation) | Two hours of notice, 30 minutes from submission or reopening for near-term requests, separate advance deadline | **Needs team approval** |
| 2 | The availability engine had no slot-generation algorithm and no table-combination rule, and `restaurant_config` had no slot interval | `plan.md` §3, `recommended-architecture-fixes` §4/§9, `schema-contract.sql` | Slot grid on the new `slot_interval_minutes`, last seating at close − turn duration; compatible combinations ordered fewest tables → least excess capacity → name | **Needs team approval** |
| 3 | `plan.md` promised "break windows" and `recommended-architecture-fixes` promised "multiple service windows", but the schema had a single open/close pair per row | `plan.md` §3, `recommended-architecture-fixes` §4, `schema-contract.sql` | One row per service window; a break is a gap between rows; overlapping windows rejected in the service | **Needs team approval** |
| 4 | `plan.md` specified a pooled connection string "for runtime" while `btree-gist-integration` required an interactive transaction held on one backend session | `plan.md` §5, `plan-database` §1, `technology-stack` §3 | Two named paths — direct URL for transactions, pooled URL for single-statement reads — with an M0 verification gate | **Needs team approval** |
| 5 | `plan.md` called the custom domain optional and called 3k emails/month plenty, but Resend requires a domain you control and ~100–200 emails/day likely exceeds both free caps | `plan.md` §4/§5 | Sending domain marked required; quota demand estimated from the plan's own booking volume; verification made an M0 gate; budget a paid tier | **Needs team approval** |
| 6 | A 1–5 minute QStash schedule implies 288–1,440 triggers/day, and guest email latency depended on that scheduler | `technology-stack` §8, `plan.md` §5 | Send immediately after commit; a low-frequency sweep only retries failures; GitHub Actions scheduled workflow as fallback | **Needs team approval** |

## Where the decisions are collected

All seven proposed values (finding 2 splits into two decisions) are consolidated in [recommended-architecture-fixes §1](recommended-architecture-fixes.md#1-approved-product-decisions) so the team can approve or reject them in one pass rather than hunting through five documents.

## What this review deliberately did not change

- **Approved round-1 decisions:** manual staff confirmation, multi-table assignment, 30-day encrypted backup retention, and the original 30-minute default.
- **Internally consistent work:** the GiST exclusion-constraint design, lock ordering, expiry-on-read semantics, the auth model, and the performance budgets. These were read and left alone.
- **Performance targets:** unchanged, as stated in `recommended-architecture-fixes` §10 D.

## Still open for a later pass

These were found during the same review but are not contradictions — they are gaps that need product or process input rather than a wording fix:

- Guest self-service: reservation status lookup and cancellation by secure token (`technology-stack` §6 defers it).
- Staff-created reservations for phone and walk-in callers — absent from the actions table and role matrix.
- Idempotency-key scope, generation and lifetime (`schema-contract.sql` stores a global unique key with no TTL).
- PII retention/anonymization procedure — the FK chain is `ON DELETE RESTRICT`, so "delete" must mean anonymize, and the who/when is undefined.
- Rate-limit numbers (per-IP availability, per-email booking).
- Notification event/status vocabulary, retry policy, and recipient/payload fields.
- WCAG conformance target and an accessibility check in CI.
- Budget table, milestone estimates and owners.

## Verification performed on this review's edits

- `docs/examples/schema-contract-test.sql` was updated for the new `restaurant_config.slot_interval_minutes` column and the new `notification_outbox_pending_idx`; run it against an isolated disposable database using the command in its header.
- `figures/database-erd.svg` was hand-edited (it is a hand-laid-out figure, not mermaid output) to add the `slot_interval_minutes` row, keeping it consistent with the Mermaid source in `figures/database-erd.md`.
- Run the harness before M1 sign-off; documentation inspection alone does not establish these guarantees.

## Booking acceptance cases for M0 review

Assume Manila hours of 10 AM to 2 PM and 5 PM to 10 PM daily, with no closures unless specified. Use the same cases in the availability preview and the booking transaction.

| Submission | Requested seating | Expected result |
|---|---|---|
| 10 AM | 11:59 AM today | Reject under two hours, even if the slot grid permits it |
| 10 AM | Noon today | Accept with a 10:30 AM deadline |
| 8 AM | 10:30 AM today | Reject because expiry would coincide with seating |
| 8 AM | 11 AM today | Expire at 10:30 AM |
| 3 PM | 6 PM today | Expire at 5:30 PM after the break |
| Noon | Noon tomorrow | Exactly 24 hours out, expire at 12:30 PM today |
| Noon | 1 PM tomorrow | Expire at 9 AM tomorrow |
| Noon | Noon next week | Expire at noon tomorrow |
| 8 AM | 11 AM today with a closure until 10:45 AM | Reject because the deadline would fall after seating |

For a party of six, T1 (two seats, A) and T2 (four seats, A) may combine. T1 and T3 (four seats, B) may not. A standalone table with six seats and no group is valid and ranks first. If the only fitting set becomes busy after preview, return a slot conflict and leave no partial assignment.

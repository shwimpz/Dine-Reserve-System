# Database schema — conceptual ERD

This is the updated conceptual diagram for the single-restaurant Dine Reserve System. It preserves the earlier conversational ERD's entities and relation families, incorporates the technology stack and btree_gist proposals, and is not an applied database migration. Better Auth's exact types, column names and additional library fields will follow the generated schema at M1.

[View the attached SVG diagram](database-erd.svg).

```mermaid
erDiagram
    user ||--o{ session : "has"
    user ||--o{ account : "links"
    user |o--o| staff_users : "authorizes"
    staff_users |o--o{ audit_log : "acts in"
    staff_users ||--o{ closures : "creates"
    reservations ||--o{ reservation_tables : "assigns"
    tables ||--o{ reservation_tables : "is allocated via"
    reservations ||--o{ notification_outbox : "queues"
    notification_outbox ||--o{ notification_attempts : "records"
    reservations {
        uuid id PK
        text guest_name
        text guest_email
        text guest_phone
        integer party_size
        date local_date
        timestamptz starts_at
        timestamptz ends_at
        enum status
        timestamptz created_at
        timestamptz expires_at
        text idempotency_key UK
    }
    reservation_tables {
        uuid id PK
        uuid reservation_id FK
        uuid table_id FK
        tstzrange occupied_during
        timestamptz assigned_at
        timestamptz released_at
    }
    tables {
        uuid id PK
        text name UK
        integer capacity
        text section
        text table_group_id "nullable"
        boolean is_active
        timestamptz created_at
        timestamptz updated_at
    }
    notification_outbox {
        uuid id PK
        uuid reservation_id FK
        text event_type
        text status
        text dedupe_key UK
        integer attempt_count
        timestamptz next_attempt_at
        timestamptz created_at
    }
    notification_attempts {
        uuid id PK
        uuid outbox_id FK
        integer attempt_no
        text delivery_status
        text provider_message_id
        text sanitized_error_code
        timestamptz attempted_at
    }
    restaurant_config {
        uuid id PK
        text timezone
        integer max_party_size
        integer booking_window_days
        integer turn_duration_minutes
        integer slot_interval_minutes
    }
    operating_hours {
        uuid id PK
        smallint weekday
        time opens_at
        time closes_at
        date valid_from
        date valid_to
    }
    user {
        text id PK
        text email UK
        boolean email_verified
        text name
        timestamptz created_at
    }
    staff_users {
        uuid id PK
        text user_id FK, UK
        text approved_email UK
        enum role
        boolean is_active
        timestamptz created_at
        timestamptz updated_at
    }
    audit_log {
        uuid id PK
        uuid actor_staff_id FK
        text action
        text entity_type
        text entity_id
        jsonb metadata
        timestamptz created_at
    }
    session {
        text id PK
        text user_id FK
        text token UK
        timestamptz expires_at
    }
    account {
        text id PK
        text user_id FK
        text provider_id
        text account_id
    }
    closures {
        uuid id PK
        uuid created_by_staff_id FK
        timestamptz starts_at
        timestamptz ends_at
        text reason
    }
    verification {
        text id PK
        text identifier
        text value
        timestamptz expires_at
    }
```

## Reading the diagram

- **PK**: primary key; **FK**: foreign key; **UK**: unique key. `1` = exactly one, `0..1` = zero or one, `0..*` = zero or many.
- A reservation can have multiple table assignments through `reservation_tables`. Historical released assignments remain in the relation. A newly accepted booking must hold at least one active assignment, enforced in the service transaction; the diagram shows physical FK cardinality (zero or more assignment rows).
- `reservation_tables.id` is the proposed UUID assignment key. `released_at` is nullable. The partial unique active pair `(reservation_id, table_id)` and GiST exclusion rule `(table_id WITH =, occupied_during WITH &&) WHERE (released_at IS NULL)` protect active assignments; see [btree_gist integration](../docs/btree-gist-integration.md).
- `staff_users.user_id` is nullable before first verified sign-in and uniquely links a Better Auth user once provisioned (proposed first-login model). `approved_email` is the normalized unique allowlist entry. Both sides of the relationship may initially be absent. Roles and active status are application-owned. `audit_log.actor_staff_id` is nullable for system actions; the audit target is a polymorphic identifier, not a physical FK to every possible entity.
- For MVP reservation notifications, `notification_outbox.reservation_id` is a required FK; `notification_attempts.outbox_id` references a single queued job. A unique pair `(outbox_id, attempt_no)` is proposed; provider IDs/error codes must be sanitized and secrets excluded.
- `restaurant_config` is a single-venue singleton, not a restaurant tenant table; `operating_hours` holds one row per service window, so several rows per weekday express a break as a gap between rows. Neither needs a fabricated tenant FK. `verification.identifier` is managed by Better Auth and is not assumed to be a foreign key to user.
- The [proposed SQL schema contract](../docs/examples/schema-contract.sql) uses the same application columns and types (the two enum types are `reservation_status` and `staff_role`). The Better Auth columns shown are conceptual and must be mapped against the actual version-generated schema at M1. Pending expiry follows the proposed two-tier deadline described in [the master plan](../plan.md), UTC timestamps are used with a Manila business date, and the approved lifecycle states remain unchanged. Required/nullability rules, exact types, overnight windows, retention, FK deletion policy and other migrations must be finalized at M1.
- No customer account, payment, or separate restaurant tenant table has been added.

Sources: [database plan](../plan-database.md), [authentication plan](../plan-auth.md), [technology stack](../docs/technology-stack.md), [architecture recommendations](../docs/recommended-architecture-fixes.md).


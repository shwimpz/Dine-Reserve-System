-- Proposed application schema contract for PR #6 (not a production migration).
-- Prerequisite: generated Better Auth "user"(id text PRIMARY KEY) in the same schema.
-- Run through the isolated review harness. Do not apply directly to production.
-- At M1 generate the actual Better Auth schema and verify the adapter's physical names/types.
CREATE TYPE reservation_status AS ENUM ('pending','confirmed','seated','completed','cancelled','no_show','expired');
CREATE TYPE staff_role AS ENUM ('owner','staff');

CREATE TABLE staff_users (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id text UNIQUE REFERENCES "user"(id) ON DELETE RESTRICT,
  approved_email text NOT NULL UNIQUE CHECK (approved_email = lower(btrim(approved_email)) AND approved_email <> ''),
  role staff_role NOT NULL,
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE TABLE tables (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL UNIQUE,
  capacity integer NOT NULL CHECK (capacity > 0),
  section text,
  -- Owner-defined group label. NULL allows standalone use only. Validate membership in the booking service.
  table_group_id text CHECK (table_group_id IS NULL OR table_group_id ~ '^[A-Z0-9_-]+$'),
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE TABLE restaurant_config (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  timezone text NOT NULL CHECK (timezone = 'Asia/Manila'),
  max_party_size integer NOT NULL CHECK (max_party_size > 0),
  booking_window_days integer NOT NULL CHECK (booking_window_days > 0),
  -- turn_duration_minutes = how long a table stays occupied; slot_interval_minutes =
  -- spacing of offered start times. They may differ (e.g. 30-minute slots, 90-minute turn).
  turn_duration_minutes integer NOT NULL CHECK (turn_duration_minutes > 0),
  slot_interval_minutes integer NOT NULL CHECK (slot_interval_minutes > 0)
);
-- At most one row. Seed exactly one with team-approved settings at M1; forbid app deletion.
CREATE UNIQUE INDEX restaurant_config_singleton ON restaurant_config ((true));

CREATE TABLE operating_hours (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  weekday smallint NOT NULL CHECK (weekday BETWEEN 0 AND 6),
  opens_at time NOT NULL,
  closes_at time NOT NULL CHECK (closes_at <> opens_at),
  valid_from date NOT NULL,
  valid_to date CHECK (valid_to >= valid_from)
);
-- One row = one service window. Several rows per weekday are allowed; a break is a
-- gap between rows, and no row for a weekday means closed. closes_at < opens_at means
-- the window runs past midnight into the next calendar day and belongs to the business
-- date on which it opens. weekday 0 = Sunday. Overlapping windows for the same weekday
-- and validity range are rejected in the service (see plan.md, availability engine).
CREATE TABLE closures (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  created_by_staff_id uuid NOT NULL REFERENCES staff_users(id) ON DELETE RESTRICT,
  starts_at timestamptz NOT NULL,
  ends_at timestamptz NOT NULL CHECK (ends_at > starts_at),
  reason text NOT NULL
);
CREATE TABLE reservations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  guest_name text,
  guest_email text,
  guest_phone text,
  party_size integer NOT NULL CHECK (party_size > 0),
  local_date date NOT NULL,
  starts_at timestamptz NOT NULL,
  ends_at timestamptz NOT NULL CHECK (ends_at > starts_at),
  status reservation_status NOT NULL DEFAULT 'pending',
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  expires_at timestamptz,
  idempotency_key text NOT NULL UNIQUE,
  CONSTRAINT reservations_pending_expiry CHECK (status <> 'pending' OR (expires_at IS NOT NULL AND expires_at < starts_at)),
  CONSTRAINT reservations_expiry_after_creation CHECK (expires_at IS NULL OR expires_at > created_at)
);
CREATE INDEX idx_res_active_window ON reservations (local_date, starts_at, ends_at)
  WHERE status IN ('pending','confirmed','seated');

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

CREATE TABLE audit_log (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  actor_staff_id uuid REFERENCES staff_users(id) ON DELETE RESTRICT,
  action text NOT NULL,
  entity_type text NOT NULL,
  entity_id text NOT NULL,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX audit_log_entity_idx ON audit_log (entity_type, entity_id, created_at);

CREATE TABLE notification_outbox (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  reservation_id uuid NOT NULL REFERENCES reservations(id) ON DELETE RESTRICT,
  event_type text NOT NULL,
  status text NOT NULL DEFAULT 'pending',
  dedupe_key text NOT NULL UNIQUE,
  attempt_count integer NOT NULL DEFAULT 0 CHECK (attempt_count >= 0),
  next_attempt_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE TABLE notification_attempts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  outbox_id uuid NOT NULL REFERENCES notification_outbox(id) ON DELETE RESTRICT,
  attempt_no integer NOT NULL CHECK (attempt_no > 0),
  delivery_status text NOT NULL,
  provider_message_id text,
  sanitized_error_code text,
  attempted_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE (outbox_id, attempt_no)
);
CREATE INDEX notification_attempts_outbox_idx ON notification_attempts (outbox_id);

-- Backlog sweep: read pending rows by due time without scanning delivered rows.
CREATE INDEX notification_outbox_pending_idx
  ON notification_outbox (next_attempt_at)
  WHERE status = 'pending';


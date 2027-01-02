import { sql } from "drizzle-orm";
import {
  boolean,
  check,
  customType,
  date,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  smallint,
  text,
  time,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { user } from "./auth";

const instant = (name: string) => timestamp(name, { withTimezone: true });
const clock = sql`clock_timestamp()`;
const range = customType<{ data: string }>({ dataType: () => "tstzrange" });

export const reservationStatus = pgEnum("reservation_status", [
  "pending",
  "confirmed",
  "seated",
  "completed",
  "cancelled",
  "no_show",
  "expired",
]);
export const staffRole = pgEnum("staff_role", ["owner", "staff"]);

export const staffUsers = pgTable(
  "staff_users",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    userId: text("user_id")
      .unique()
      .references(() => user.id, { onDelete: "restrict" }),
    approvedEmail: text("approved_email").notNull().unique(),
    role: staffRole("role").notNull(),
    isActive: boolean("is_active").notNull().default(true),
    createdAt: instant("created_at").notNull().default(clock),
    updatedAt: instant("updated_at").notNull().default(clock),
  },
  (t) => [
    check(
      "staff_users_approved_email_check",
      sql`${t.approvedEmail} = lower(btrim(${t.approvedEmail})) AND ${t.approvedEmail} <> ''`,
    ),
  ],
);

export const tables = pgTable(
  "tables",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    name: text("name").notNull().unique(),
    capacity: integer("capacity").notNull(),
    section: text("section"),
    tableGroupId: text("table_group_id"),
    isActive: boolean("is_active").notNull().default(true),
    createdAt: instant("created_at").notNull().default(clock),
    updatedAt: instant("updated_at").notNull().default(clock),
  },
  (t) => [
    check("tables_capacity_check", sql`${t.capacity} > 0`),
    check(
      "tables_table_group_id_check",
      sql`${t.tableGroupId} IS NULL OR ${t.tableGroupId} ~ '^[A-Z0-9_-]+$'`,
    ),
  ],
);

export const restaurantConfig = pgTable(
  "restaurant_config",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    timezone: text("timezone").notNull(),
    maxPartySize: integer("max_party_size").notNull(),
    bookingWindowDays: integer("booking_window_days").notNull(),
    turnDurationMinutes: integer("turn_duration_minutes").notNull(),
    slotIntervalMinutes: integer("slot_interval_minutes").notNull(),
  },
  (t) => [
    check("restaurant_config_timezone_check", sql`${t.timezone} = 'Asia/Manila'`),
    check("restaurant_config_max_party_size_check", sql`${t.maxPartySize} > 0`),
    check("restaurant_config_booking_window_days_check", sql`${t.bookingWindowDays} > 0`),
    check("restaurant_config_turn_duration_minutes_check", sql`${t.turnDurationMinutes} > 0`),
    check("restaurant_config_slot_interval_minutes_check", sql`${t.slotIntervalMinutes} > 0`),
    uniqueIndex("restaurant_config_singleton").on(sql`(true)`),
  ],
);

export const operatingHours = pgTable(
  "operating_hours",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    weekday: smallint("weekday").notNull(),
    opensAt: time("opens_at").notNull(),
    closesAt: time("closes_at").notNull(),
    validFrom: date("valid_from").notNull(),
    validTo: date("valid_to"),
  },
  (t) => [
    check("operating_hours_weekday_check", sql`${t.weekday} BETWEEN 0 AND 6`),
    check("operating_hours_closes_at_check", sql`${t.closesAt} <> ${t.opensAt}`),
    check("operating_hours_valid_to_check", sql`${t.validTo} >= ${t.validFrom}`),
  ],
);

export const closures = pgTable(
  "closures",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    createdByStaffId: uuid("created_by_staff_id")
      .notNull()
      .references(() => staffUsers.id, { onDelete: "restrict" }),
    startsAt: instant("starts_at").notNull(),
    endsAt: instant("ends_at").notNull(),
    reason: text("reason").notNull(),
  },
  (t) => [check("closures_ends_at_check", sql`${t.endsAt} > ${t.startsAt}`)],
);

export const reservations = pgTable(
  "reservations",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    guestName: text("guest_name"),
    guestEmail: text("guest_email"),
    guestPhone: text("guest_phone"),
    partySize: integer("party_size").notNull(),
    localDate: date("local_date").notNull(),
    startsAt: instant("starts_at").notNull(),
    endsAt: instant("ends_at").notNull(),
    status: reservationStatus("status").notNull().default("pending"),
    createdAt: instant("created_at").notNull().default(clock),
    expiresAt: instant("expires_at"),
    idempotencyKey: text("idempotency_key").notNull().unique(),
  },
  (t) => [
    check("reservations_party_size_check", sql`${t.partySize} > 0`),
    check("reservations_ends_at_check", sql`${t.endsAt} > ${t.startsAt}`),
    check(
      "reservations_pending_expiry",
      sql`${t.status} <> 'pending' OR (${t.expiresAt} IS NOT NULL AND ${t.expiresAt} < ${t.startsAt})`,
    ),
    check(
      "reservations_expiry_after_creation",
      sql`${t.expiresAt} IS NULL OR ${t.expiresAt} > ${t.createdAt}`,
    ),
    index("idx_res_active_window")
      .on(t.localDate, t.startsAt, t.endsAt)
      .where(sql`${t.status} IN ('pending','confirmed','seated')`),
  ],
);

// PostgreSQL exclusion constraint reservation_tables_no_overlap is installed by
// a custom SQL migration because this version of Drizzle cannot declare it.
export const reservationTables = pgTable(
  "reservation_tables",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    reservationId: uuid("reservation_id")
      .notNull()
      .references(() => reservations.id, { onDelete: "restrict" }),
    tableId: uuid("table_id")
      .notNull()
      .references(() => tables.id, { onDelete: "restrict" }),
    occupiedDuring: range("occupied_during").notNull(),
    assignedAt: instant("assigned_at").notNull().default(clock),
    releasedAt: instant("released_at"),
  },
  (t) => [
    check(
      "reservation_tables_valid_range",
      sql`NOT isempty(${t.occupiedDuring}) AND NOT lower_inf(${t.occupiedDuring}) AND NOT upper_inf(${t.occupiedDuring}) AND isfinite(lower(${t.occupiedDuring})) AND isfinite(upper(${t.occupiedDuring})) AND lower_inc(${t.occupiedDuring}) AND NOT upper_inc(${t.occupiedDuring})`,
    ),
    check(
      "reservation_tables_release_time",
      sql`${t.releasedAt} IS NULL OR ${t.releasedAt} >= ${t.assignedAt}`,
    ),
    uniqueIndex("reservation_tables_one_active_pair")
      .on(t.reservationId, t.tableId)
      .where(sql`${t.releasedAt} IS NULL`),
    index("reservation_tables_reservation_idx").on(t.reservationId),
    index("reservation_tables_table_idx").on(t.tableId),
  ],
);

export const auditLog = pgTable(
  "audit_log",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    actorStaffId: uuid("actor_staff_id").references(() => staffUsers.id, { onDelete: "restrict" }),
    action: text("action").notNull(),
    entityType: text("entity_type").notNull(),
    entityId: text("entity_id").notNull(),
    metadata: jsonb("metadata")
      .$type<Record<string, unknown>>()
      .notNull()
      .default(sql`'{}'::jsonb`),
    createdAt: instant("created_at").notNull().default(clock),
  },
  (t) => [index("audit_log_entity_idx").on(t.entityType, t.entityId, t.createdAt)],
);

export const notificationOutbox = pgTable(
  "notification_outbox",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    reservationId: uuid("reservation_id")
      .notNull()
      .references(() => reservations.id, { onDelete: "restrict" }),
    eventType: text("event_type").notNull(),
    status: text("status").notNull().default("pending"),
    dedupeKey: text("dedupe_key").notNull().unique(),
    attemptCount: integer("attempt_count").notNull().default(0),
    nextAttemptAt: instant("next_attempt_at"),
    createdAt: instant("created_at").notNull().default(clock),
  },
  (t) => [
    check("notification_outbox_attempt_count_check", sql`${t.attemptCount} >= 0`),
    index("notification_outbox_pending_idx")
      .on(t.nextAttemptAt)
      .where(sql`${t.status} = 'pending'`),
  ],
);

export const notificationAttempts = pgTable(
  "notification_attempts",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    outboxId: uuid("outbox_id")
      .notNull()
      .references(() => notificationOutbox.id, { onDelete: "restrict" }),
    attemptNo: integer("attempt_no").notNull(),
    deliveryStatus: text("delivery_status").notNull(),
    providerMessageId: text("provider_message_id"),
    sanitizedErrorCode: text("sanitized_error_code"),
    attemptedAt: instant("attempted_at").notNull().default(clock),
  },
  (t) => [
    check("notification_attempts_attempt_no_check", sql`${t.attemptNo} > 0`),
    unique("notification_attempts_outbox_id_attempt_no_key").on(t.outboxId, t.attemptNo),
    index("notification_attempts_outbox_idx").on(t.outboxId),
  ],
);

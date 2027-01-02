import { readFile } from "node:fs/promises";
import pg from "pg";
import { migrationTarget } from "./db-target.mjs";

let client;
let app;
let stage = "connect";
try {
  const { value, isCI } = migrationTarget();
  client = new pg.Client({ connectionString: value, connectionTimeoutMillis: 15000 });
  await client.connect();
  stage = "migrated schema";
  const expected = [
    "account",
    "session",
    "user",
    "verification",
    "staff_users",
    "tables",
    "restaurant_config",
    "operating_hours",
    "closures",
    "reservations",
    "reservation_tables",
    "notification_outbox",
    "notification_attempts",
    "audit_log",
  ];
  const { rows } = await client.query(
    "SELECT tablename FROM pg_tables WHERE schemaname = 'public'",
  );
  if (!expected.every((name) => rows.some((row) => row.tablename === name)))
    throw Error("Missing migrated table");
  await client.query("BEGIN");
  try {
    await client.query(await readFile("tests/db/migrated-schema.sql", "utf8"));
  } finally {
    await client.query("ROLLBACK");
  }
  console.log(
    "PASS: all 14 tables; auth FK, singleton, valid range and expiry, overlap, adjacency, multi-table atomicity, history, notification and audit constraints.",
  );
  stage = "runtime role access";
  const url = process.env.DATABASE_URL_DIRECT;
  if (!url) throw Error("DATABASE_URL_DIRECT missing");
  const runtime = new URL(url);
  const target = new URL(value);
  if (
    runtime.hostname !== target.hostname ||
    runtime.pathname !== target.pathname ||
    runtime.username !== "dine_app"
  )
    throw Error("Runtime connection must match development database");
  if (!isCI) runtime.searchParams.set("sslmode", "verify-full");
  app = new pg.Client({ connectionString: runtime.toString(), connectionTimeoutMillis: 15000 });
  await app.connect();
  const {
    rows: [rights],
  } = await app.query(`SELECT current_user AS role,
    has_schema_privilege(current_user, 'public', 'CREATE') AS ddl,
    has_schema_privilege(current_user, 'drizzle', 'USAGE') AS migration_history,
    has_table_privilege(current_user, 'restaurant_config', 'DELETE') AS config_delete,
    has_table_privilege(current_user, 'audit_log', 'UPDATE') AS audit_update,
    has_table_privilege(current_user, 'reservation_tables', 'DELETE') AS assignment_delete,
    has_table_privilege(current_user, 'reservations', 'INSERT') AS booking_write,
    has_table_privilege(current_user, 'reservations', 'SELECT') AS booking_read`);
  if (
    rights.role !== "dine_app" ||
    rights.ddl ||
    rights.migration_history ||
    rights.config_delete ||
    rights.audit_update ||
    rights.assignment_delete ||
    !rights.booking_write ||
    !rights.booking_read
  )
    throw Error("Unexpected grant");
  await app.query("SELECT id FROM reservations LIMIT 1");
  console.log(
    "PASS: runtime role can read/write reservations but cannot migrate, delete config/history or rewrite audit logs.",
  );
} catch (error) {
  console.error(
    "Database test failed at",
    stage,
    "(credentials suppressed). SQLSTATE:",
    error.code ?? "unknown",
  );
  process.exitCode = 1;
} finally {
  await client?.end().catch(() => {});
  await app?.end().catch(() => {});
}

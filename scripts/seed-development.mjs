import pg from "pg";
import { migrationTarget } from "./db-target.mjs";

let client;
try {
  const { value } = migrationTarget();
  client = new pg.Client({ connectionString: value, connectionTimeoutMillis: 15000 });
  await client.connect();
  await client.query("BEGIN");
  // Demo settings match the preview. Do not overwrite existing configuration,
  // hours, inventory or add real staff/guest data.
  await client.query(
    "LOCK TABLE restaurant_config, operating_hours, tables IN SHARE ROW EXCLUSIVE MODE",
  );
  await client.query(`INSERT INTO restaurant_config (timezone,max_party_size,booking_window_days,turn_duration_minutes,slot_interval_minutes)
    VALUES ('Asia/Manila',8,30,90,30) ON CONFLICT DO NOTHING`);
  await client.query(`INSERT INTO tables (name,capacity,section)
    SELECT name, capacity, 'Demo' FROM (VALUES ('DEMO-T01',2),('DEMO-T02',4),('DEMO-T03',8)) AS sample(name,capacity)
    WHERE NOT EXISTS (SELECT 1 FROM tables WHERE name NOT LIKE 'DEMO-%')
    ON CONFLICT (name) DO NOTHING`);
  await client.query(`INSERT INTO operating_hours (weekday,opens_at,closes_at,valid_from)
    SELECT day, opens, closes, DATE '2027-01-01' FROM generate_series(0,6) AS day
      CROSS JOIN (VALUES (TIME '10:00',TIME '14:00'),(TIME '17:00',TIME '22:00')) AS hours(opens,closes)
    WHERE NOT EXISTS (SELECT 1 FROM operating_hours)`);
  await client.query("COMMIT");
  console.log("Development-only sample configuration, inventory and hours ready.");
} catch (error) {
  await client?.query("ROLLBACK").catch(() => {});
  console.error(
    "Development seed failed (credentials suppressed). SQLSTATE:",
    error.code ?? "unknown",
  );
  process.exitCode = 1;
} finally {
  await client?.end().catch(() => {});
}

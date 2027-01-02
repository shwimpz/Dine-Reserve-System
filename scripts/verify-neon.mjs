import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { Client, neon } from "@neondatabase/serverless";

if (existsSync(".env.local")) process.loadEnvFile(".env.local");
const { DATABASE_URL: pooled, DATABASE_URL_DIRECT: direct } = process.env;
async function verify() {
  if (!pooled || !direct) throw new Error("Missing connection settings");
  const poolUrl = new URL(pooled),
    directUrl = new URL(direct);
  if (
    !poolUrl.hostname.endsWith(".neon.tech") ||
    !poolUrl.hostname.includes("-pooler.") ||
    poolUrl.hostname.replace("-pooler.", ".") !== directUrl.hostname ||
    poolUrl.pathname !== directUrl.pathname
  )
    throw new Error("Mismatched endpoints");
  const sql = neon(pooled);
  const [read] = await sql`SELECT current_database() AS db`;
  const client = new Client({ connectionString: direct, connectionTimeoutMillis: 10000 });
  await client.connect();
  try {
    await client.query("BEGIN");
    try {
      const name = `m0_${randomUUID().replaceAll("-", "")}`;
      const before = await client.query("SELECT pg_backend_pid() AS pid, current_database() AS db");
      await client.query(`CREATE TEMP TABLE ${name} (id integer PRIMARY KEY) ON COMMIT DROP`);
      await client.query(`INSERT INTO ${name} VALUES (1)`);
      const locked = await client.query(
        `SELECT id,pg_backend_pid() AS pid FROM ${name} WHERE id=1 FOR UPDATE`,
      );
      if (before.rows[0].db !== read.db || locked.rows[0]?.pid !== before.rows[0].pid)
        throw new Error("Connection changed");
      await client.query(`UPDATE ${name} SET id=2`);
    } finally {
      await client.query("ROLLBACK");
    }
    console.log("Pooled read and direct row-lock transaction passed. Rolled back.");
  } finally {
    await client.end();
  }
}
verify().catch(() => {
  console.error(
    "Neon check failed. Verify DATABASE_URL (pooled), DATABASE_URL_DIRECT (direct), endpoint access and temporary table privileges. Credentials suppressed.",
  );
  process.exitCode = 1;
});

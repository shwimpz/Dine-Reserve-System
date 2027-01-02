import { existsSync } from "node:fs";
import { neon, Pool } from "@neondatabase/serverless";
import { sql } from "drizzle-orm";
import { drizzle as httpDrizzle } from "drizzle-orm/neon-http";
import { drizzle as wsDrizzle } from "drizzle-orm/neon-serverless";

let pool;
try {
  if (existsSync(".env.local")) process.loadEnvFile(".env.local");
  const {
    DATABASE_URL: pooled,
    DATABASE_URL_DIRECT: direct,
    NEON_DEVELOPMENT_HOST: host,
  } = process.env;
  if (!pooled || !direct || !host) throw Error("Missing development settings");
  const p = new URL(pooled),
    d = new URL(direct);
  if (
    d.hostname !== host ||
    p.hostname.replace("-pooler.", ".") !== host ||
    d.pathname !== p.pathname ||
    d.username !== "dine_app" ||
    p.username !== "dine_app"
  )
    throw Error("Incorrect development database");
  const read = httpDrizzle(neon(pooled));
  const result = await read.execute(sql`SELECT id FROM restaurant_config LIMIT 1`);
  if (result.rows.length !== 1) throw Error("Missing development seed");
  pool = new Pool({ connectionString: direct, max: 1, connectionTimeoutMillis: 15000 });
  const db = wsDrizzle(pool);
  const marker = "intentional-test-rollback";
  try {
    await db.transaction(async (tx) => {
      await tx.execute(sql`CREATE TEMP TABLE drizzle_lock_probe (value integer) ON COMMIT DROP`);
      await tx.execute(sql`INSERT INTO drizzle_lock_probe VALUES (1)`);
      const { rows } = await tx.execute(sql`SELECT value FROM drizzle_lock_probe FOR UPDATE`);
      if (rows[0]?.value !== 1) throw Error("Row lock failed");
      await tx.execute(sql`UPDATE drizzle_lock_probe SET value = 2`);
      throw Error(marker);
    });
    throw Error("Transaction did not abort");
  } catch (error) {
    if (error.message !== marker) throw error;
  }
  const after = await db.execute(
    sql`SELECT to_regclass('pg_temp.drizzle_lock_probe') IS NULL AS rolled_back`,
  );
  if (!after.rows[0]?.rolled_back) throw Error("Test transaction was not rolled back");
  console.log("PASS: Drizzle HTTP read and WebSocket interactive transaction/rollback on Neon.");
} catch (error) {
  console.error(
    "Drizzle connection test failed (credentials suppressed). SQLSTATE:",
    error.code ?? "unknown",
  );
  process.exitCode = 1;
} finally {
  await pool?.end();
}

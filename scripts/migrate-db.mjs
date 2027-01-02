import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import pg from "pg";
import { migrationTarget } from "./db-target.mjs";

let pool;
try {
  const { value } = migrationTarget();
  pool = new pg.Pool({ connectionString: value, max: 1, connectionTimeoutMillis: 15000 });
  await migrate(drizzle(pool), { migrationsFolder: "./drizzle" });
  console.log("Drizzle migrations applied.");
} catch (error) {
  console.error(
    "Migration failed (credentials suppressed). SQLSTATE:",
    error.cause?.code ?? error.code ?? "unknown",
  );
  process.exitCode = 1;
} finally {
  await pool?.end();
}

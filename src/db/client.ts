import "server-only";
import { neon, Pool } from "@neondatabase/serverless";
import { drizzle as httpDrizzle } from "drizzle-orm/neon-http";
import { drizzle as wsDrizzle } from "drizzle-orm/neon-serverless";
import * as schema from "./schema";

function connection(name: "DATABASE_URL" | "DATABASE_URL_DIRECT", pooled: boolean) {
  const value = process.env[name];
  if (!value) throw new Error(`Missing server setting: ${name}`);
  const url = new URL(value);
  if (!url.hostname.endsWith(".neon.tech") || url.hostname.includes("-pooler.") !== pooled) {
    throw new Error(`Incorrect Neon endpoint type for ${name}`);
  }
  return value;
}

// Lazy initialization lets local/static builds run without a database.
export function readDb() {
  return httpDrizzle(neon(connection("DATABASE_URL", true)), { schema });
}

// Create a small pool for one transaction scope and always release connections.
export async function withTransactionDb<T>(
  work: (
    tx: Parameters<Parameters<ReturnType<typeof wsDrizzle<typeof schema>>["transaction"]>[0]>[0],
  ) => Promise<T>,
): Promise<T> {
  const pool = new Pool({ connectionString: connection("DATABASE_URL_DIRECT", false), max: 1 });
  try {
    return await wsDrizzle(pool, { schema }).transaction(work);
  } finally {
    await pool.end();
  }
}

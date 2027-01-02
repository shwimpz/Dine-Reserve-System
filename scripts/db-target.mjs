import { existsSync } from "node:fs";

// Never load an environment file over explicitly supplied CI settings.
export function migrationTarget() {
  if (!process.env.MIGRATOR_URL && existsSync(".env.local")) process.loadEnvFile(".env.local");
  const value = process.env.MIGRATOR_URL;
  if (!value) throw Error("MIGRATOR_URL is missing");
  const url = new URL(value);
  if (!["postgres:", "postgresql:"].includes(url.protocol))
    throw Error("Invalid database protocol");
  if (process.env.CI === "true" && url.hostname === "127.0.0.1" && url.pathname === "/dine_test") {
    return { value, isCI: true };
  }
  if (
    !process.env.NEON_DEVELOPMENT_HOST ||
    url.hostname !== process.env.NEON_DEVELOPMENT_HOST ||
    !url.hostname.endsWith(".neon.tech") ||
    url.hostname.includes("-pooler.") ||
    !["require", "verify-full"].includes(url.searchParams.get("sslmode"))
  ) {
    throw Error("Migration must target the configured direct Neon development endpoint");
  }
  // Preserve hostname and certificate validation across pg major versions.
  url.searchParams.set("sslmode", "verify-full");
  return { value: url.toString(), isCI: false };
}

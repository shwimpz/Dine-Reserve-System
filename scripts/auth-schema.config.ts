// Schema generation only: this configuration has no real database or OAuth
// credentials and is never imported by a web route.
import { neon } from "@neondatabase/serverless";
import { betterAuth } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { drizzle } from "drizzle-orm/neon-http";

export const auth = betterAuth({
  baseURL: "http://localhost:3000",
  secret: "schema-generation-only-not-a-runtime-secret",
  database: drizzleAdapter(drizzle(neon("postgresql://schema:unused@localhost/schema")), {
    provider: "pg",
  }),
});

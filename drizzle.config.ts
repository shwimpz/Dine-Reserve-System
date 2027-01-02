import { defineConfig } from "drizzle-kit";

// Generation/checking requires no credentials. Apply reviewed migrations with
// pnpm db:migrate using the separate migration role.
export default defineConfig({
  dialect: "postgresql",
  schema: "./src/db/schema/index.ts",
  out: "./drizzle",
});

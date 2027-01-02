import { defineConfig } from "@playwright/test";
export default defineConfig({
  testDir: "./tests",
  testMatch: "**/*.e2e.ts",
  use: { baseURL: "http://127.0.0.1:3117", channel: process.env.CI ? undefined : "chrome" },
  webServer: { command: "pnpm start --port 3117", url: "http://127.0.0.1:3117" },
});

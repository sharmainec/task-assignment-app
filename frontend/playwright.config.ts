import { defineConfig, devices } from "@playwright/test";
import { API_PORT, WEB_PORT } from "./tests/e2e/database.ts";

export default defineConfig({
  testDir: "tests/e2e",
  workers: 1,
  forbidOnly: true,
  reporter: "list",
  globalTeardown: "./tests/e2e/teardown.ts",
  use: {
    baseURL: `http://localhost:${WEB_PORT}`,
    trace: "retain-on-failure",
  },
  projects: [{ name: "chromium", use: { ...devices["Desktop Chrome"] } }],
  webServer: [
    {
      command: "node tests/e2e/startApi.ts",
      url: `http://localhost:${API_PORT}/api/health`,
      reuseExistingServer: false,
      timeout: 60_000,
    },
    {
      command: `npx vite --port ${WEB_PORT} --strictPort`,
      env: { API_PROXY_TARGET: `http://localhost:${API_PORT}` },
      url: `http://localhost:${WEB_PORT}`,
      reuseExistingServer: false,
      timeout: 60_000,
    },
  ],
});

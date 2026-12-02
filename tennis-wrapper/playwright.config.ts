import { defineConfig, devices } from "@playwright/test";

/**
 * E2E against the dev harness: kiosk on :5173, mock game on :5174 (two origins), and the mock
 * game on the kiosk's own origin at /game/.
 */
export default defineConfig({
  testDir: "e2e",
  timeout: 60_000,
  retries: 0,
  reporter: "list",
  use: {
    baseURL: "http://localhost:5173",
    trace: "off",
    ...devices["iPad Pro 11 landscape"],
    browserName: "chromium",
  },
  webServer: {
    command: "node dev/harness.ts",
    url: "http://localhost:5173/api/v1/health",
    reuseExistingServer: !process.env.CI,
    timeout: 60_000,
    stdout: "ignore",
    stderr: "pipe",
  },
});

import path from "node:path";
import { defineConfig, devices } from "@playwright/test";

const PORT = 3100;
const BASE_URL = `http://localhost:${PORT}`;

/**
 * Test-owned folder for the skeleton's per-session temporary files, so end-to-end
 * tests can check it is empty after each journey. Never holds a real bill.
 */
export const SKELETON_TMP_DIR = path.resolve(__dirname, "tests/.tmp/skeleton");

export default defineConfig({
  testDir: "tests/e2e",
  fullyParallel: true,
  // One test at a time: every session of the one server shares SKELETON_TMP_DIR, and the
  // journeys check that folder is empty once a session ends (NFR8.3).
  workers: 1,
  forbidOnly: !!process.env.CI,
  // No retries: a flaky end-to-end failure must be seen, not retried away.
  retries: 0,
  reporter: process.env.CI ? [["list"], ["html", { open: "never" }]] : "list",
  use: {
    baseURL: BASE_URL,
    trace: "retain-on-failure",
  },
  projects: [
    { name: "phone", use: { ...devices["Pixel 7"] } },
    { name: "desktop", use: { ...devices["Desktop Chrome"] } },
  ],
  webServer: {
    command: `npm run build && npm run start -- -p ${PORT}`,
    url: BASE_URL,
    reuseExistingServer: !process.env.CI,
    timeout: 240_000,
    env: {
      APP_BUILD_PROFILE: "skeleton",
      SITE_ORIGIN: BASE_URL,
      SKELETON_TMP_DIR,
      NEXT_TELEMETRY_DISABLED: "1",
    },
  },
});

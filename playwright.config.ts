import path from "node:path";
import { defineConfig, devices } from "@playwright/test";

const PORT = 3100;
const BASE_URL = `http://localhost:${PORT}`;

/**
 * Test-owned folder for the skeleton's per-session temporary files, so end-to-end
 * tests can check it is empty after each journey. Never holds a real bill.
 */
export const SKELETON_TMP_DIR = path.resolve(__dirname, "tests/.tmp/skeleton");

/** The local fake identity provider for the staff sign-in tests (rules-access Bolt 12). */
export const FAKE_PROVIDER_PORT = 3101;
export const FAKE_PROVIDER = `http://127.0.0.1:${FAKE_PROVIDER_PORT}`;

/**
 * The second server of the same build, with document-intake's dev and E2E profile wired as C8
 * (DOCUMENT_INTAKE_WIRING=unit: in-memory stores, child-process renderer; code-generation
 * Steps 18 and 23). Since Step 50 the unit is the default on the skeleton's own server on PORT
 * too, so this one no longer differs in its wiring; it stays, with its own session store and rate
 * counts, for the document-intake specs until the founder decides to fold it in (Step 64).
 */
export const INTAKE_PORT = 3102;
export const INTAKE_BASE_URL = `http://localhost:${INTAKE_PORT}`;
export const INTAKE_TMP_DIR = path.resolve(__dirname, "tests/.tmp/document-intake");

/** The request header the tests set as the client address, so each test has its own rate-limit bucket. */
export const CLIENT_ADDRESS_HEADER = "x-e2e-client-address";

/** The synthetic staff accounts of the skeleton app (invented names and subjects only). */
const SKELETON_STAFF_ACCOUNTS = JSON.stringify([
  { displayName: "Synthetic E2E Ops", subject: "synthetic-e2e-ops", roles: ["ops"] },
  { displayName: "Synthetic E2E Support", subject: "synthetic-e2e-support", roles: ["support"] },
]);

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
  webServer: [
    {
      // Test-only provider on 127.0.0.1; it never talks to a real identity provider.
      command: "npx tsx tests/fixtures/synthetic/rules-access/fakeProviderServer.ts",
      url: `${FAKE_PROVIDER}/.well-known/openid-configuration`,
      reuseExistingServer: !process.env.CI,
      timeout: 30_000,
      env: { FAKE_PROVIDER_PORT: String(FAKE_PROVIDER_PORT) },
    },
    {
      command: `npm run build && npm run start -- -p ${PORT}`,
      url: BASE_URL,
      reuseExistingServer: !process.env.CI,
      timeout: 240_000,
      env: {
        APP_BUILD_PROFILE: "skeleton",
        SITE_ORIGIN: BASE_URL,
        SKELETON_TMP_DIR,
        NEXT_TELEMETRY_DISABLED: "1",
        STAFF_OIDC_ISSUER: FAKE_PROVIDER,
        STAFF_OIDC_CLIENT_ID: "synthetic-internal-tools",
        // Plain HTTP for the local fake provider only; refused in the launch profile.
        STAFF_OIDC_ALLOW_HTTP: "1",
        STAFF_CLIENT_ADDRESS_HEADER: CLIENT_ADDRESS_HEADER,
        SKELETON_STAFF_ACCOUNTS,
      },
    },
    {
      // Starts once the build above is serving, so both servers run the same build.
      command: `until curl -sf ${BASE_URL} >/dev/null; do sleep 2; done; npm run start -- -p ${INTAKE_PORT}`,
      url: INTAKE_BASE_URL,
      reuseExistingServer: !process.env.CI,
      timeout: 300_000,
      env: {
        APP_BUILD_PROFILE: "skeleton",
        SITE_ORIGIN: INTAKE_BASE_URL,
        SKELETON_TMP_DIR: INTAKE_TMP_DIR,
        NEXT_TELEMETRY_DISABLED: "1",
        DOCUMENT_INTAKE_WIRING: "unit",
      },
    },
  ],
});

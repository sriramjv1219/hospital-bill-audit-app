import path from "node:path";
import { defineConfig, devices } from "@playwright/test";
import { E2E_STAFF_ACCOUNTS } from "./tests/e2e/internal-ui/helpers/pages";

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
 * The document-intake specs' base URL. Since code-generation Step 64 they run against the one
 * skeleton server on PORT, which wires document-intake's dev and E2E profile as C8 by default
 * (in-memory stores, child-process renderer; Steps 18 and 50): the second server on port 3102 was
 * folded in. Each intake spec still ends its own session after every test, so the skeleton
 * journeys' empty-folder checks keep their meaning.
 */
export const INTAKE_BASE_URL = BASE_URL;

/** The request header the tests set as the client address, so each test has its own rate-limit bucket. */
export const CLIENT_ADDRESS_HEADER = "x-e2e-client-address";

/**
 * The synthetic staff accounts of the skeleton app (invented names and subjects only): ops, support
 * and, since internal-ui code-generation Step 18 (R-13), Synthetic E2E Admin with ops and
 * domain-admin. Kept beside the internal-ui page picker that chooses among them.
 */
const SKELETON_STAFF_ACCOUNTS = JSON.stringify(E2E_STAFF_ACCOUNTS);

/**
 * The internal-ui specs that run on one project only (cicd-pipeline section 2), so none runs twice:
 * the policy, budget, axe, privacy and record checks on desktop, the layout check on phone.
 */
const DESKTOP_ONLY = [
  /internal-ui[\\/](policy|pageBudget|a11y|privacy|records|rules|quality|testset|admin|support|shell)\.spec\.ts$/,
  // family-ui (code generation Step 2): the policy, budget, offline, tab, axe, privacy and save
  // checks run on desktop only.
  /family-ui[\\/](policy|scriptBudget|offline|tabs|a11y|privacy|save)\.spec\.ts$/,
];
const PHONE_ONLY = [
  /internal-ui[\\/]layout\.spec\.ts$/,
  // family-ui: the layout and shell checks, each screen's spec and the Group 2 journey (code
  // generation Step 30) run on phone only.
  /family-ui[\\/](layout|shell|start|consent|upload|progress|confirm|report|lines|desk|letters|finish|session|journey-start)\.spec\.ts$/,
];

/**
 * The job split of family-ui cicd-pipeline section 2 (review-01 R-04; code generation Step 18): the
 * `checks` job's time (20.6 min on main at 96a49b5) plus the family specs' 17-minute estimate passes
 * the 22-minute watch line, so the family specs run in their own `family-ui-e2e` job. The `checks`
 * job sets `SKIP_FAMILY_UI_E2E=1`, which leaves tests/e2e/family-ui/ out of both projects; the
 * `family-ui-e2e` job runs `playwright test tests/e2e/family-ui` without it. Locally nothing is set
 * and every spec runs.
 */
const FAMILY_UI_SPECS = /family-ui[\\/][^\\/]+\.spec\.ts$/;
const SKIPPED = process.env.SKIP_FAMILY_UI_E2E === "1" ? [FAMILY_UI_SPECS] : [];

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
    { name: "phone", use: { ...devices["Pixel 7"] }, testIgnore: [...DESKTOP_ONLY, ...SKIPPED] },
    {
      name: "desktop",
      use: { ...devices["Desktop Chrome"] },
      testIgnore: [...PHONE_ONLY, ...SKIPPED],
    },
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
  ],
});

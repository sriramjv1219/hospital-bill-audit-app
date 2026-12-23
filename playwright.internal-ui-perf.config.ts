import { defineConfig, devices } from "@playwright/test";
import base from "./playwright.config";

/**
 * The internal-ui speed job's Playwright set-up (code-generation Step 50; cicd-pipeline section 2,
 * "Speed job"): the same skeleton server and fake identity provider as the end-to-end tests, with
 * the `*.perf.ts` specs on desktop Chromium only. Run through `tests/perf/internal-ui/run.ts`.
 */
export default defineConfig({
  ...base,
  testDir: "tests/perf/internal-ui",
  testMatch: /\.perf\.ts$/,
  fullyParallel: false,
  reporter: "list",
  projects: [{ name: "desktop", use: { ...devices["Desktop Chrome"] } }],
});

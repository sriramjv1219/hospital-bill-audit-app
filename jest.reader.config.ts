import type { Config } from "jest";
import nextJest from "next/jest.js";

/**
 * The reader test environment (bill-analysis plan Steps 2 and 12): isolation, timing, load,
 * restart and alert-injection tests against the reader image, run by the `reader-checks` job.
 * Not part of the default `jest` run. Without Docker these tests skip locally with a message
 * and fail in CI (`CI` set).
 */
const createJestConfig = nextJest({ dir: "./" });

const config: Config = {
  testEnvironment: "node",
  // The accuracy runner's container test shares this environment (accuracy-runner plan Step 18);
  // each job passes its own folder, so the reader job never runs it and the runner job never runs
  // the reader's tests.
  testMatch: [
    "<rootDir>/tests/reader/**/*.test.ts",
    "<rootDir>/tests/accuracy-runner/container/**/*.test.ts",
  ],
  moduleNameMapper: {
    "^@/(.*)$": "<rootDir>/$1",
    "^server-only$": "<rootDir>/tests/mocks/empty.js",
  },
  // Image builds and the 10-minute load run are long.
  testTimeout: 30 * 60 * 1000,
  maxWorkers: 1,
};

export default createJestConfig(config);

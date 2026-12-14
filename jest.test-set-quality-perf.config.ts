import type { Config } from "jest";
import nextJest from "next/jest.js";

/**
 * The test-set-quality performance environment (code-generation Step 57; performance-design
 * section 9): timing and load tests against the throwaway PostgreSQL (`npm run test:db:up`) and
 * S3-compatible file area (`npm run test:s3:up`) with made-up bills only, run by the
 * `test-set-quality-performance` job. Not part of the default `jest` run, and it collects no
 * coverage. `TEST_SET_PERF_FORM=short|full` picks the form.
 */
const createJestConfig = nextJest({ dir: "./" });

const config: Config = {
  testEnvironment: "node",
  testMatch: ["<rootDir>/tests/perf/test-set-quality/**/*.perf.test.ts"],
  moduleNameMapper: {
    "^@/(.*)$": "<rootDir>/$1",
    "^server-only$": "<rootDir>/tests/mocks/empty.js",
  },
  collectCoverage: false,
  // The full form builds a 2 GiB export.
  testTimeout: 60 * 60 * 1000,
  maxWorkers: 1,
};

export default createJestConfig(config);

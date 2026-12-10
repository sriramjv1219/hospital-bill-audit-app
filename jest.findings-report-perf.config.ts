import type { Config } from "jest";
import nextJest from "next/jest.js";

/**
 * The findings-report performance environment (findings-report plan Steps 2 and 26): timing and
 * load tests of the build and read paths against the in-memory store with made-up bills, run by
 * the performance job. Not part of the default `jest` run, and it collects no coverage.
 * `FINDINGS_REPORT_PERF=short|full` picks the run length.
 */
const createJestConfig = nextJest({ dir: "./" });

const config: Config = {
  testEnvironment: "node",
  testMatch: ["<rootDir>/tests/perf/findings-report/**/*.perf.test.ts"],
  moduleNameMapper: {
    "^@/(.*)$": "<rootDir>/$1",
    "^server-only$": "<rootDir>/tests/mocks/empty.js",
  },
  collectCoverage: false,
  // The full load run is long.
  testTimeout: 30 * 60 * 1000,
  maxWorkers: 1,
};

export default createJestConfig(config);

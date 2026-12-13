import type { Config } from "jest";
import nextJest from "next/jest.js";

/**
 * The feedback-insights performance environment (feedback-insights plan Steps 2 and 21): the
 * in-process route load test against the in-memory stores with made-up sessions, run by the
 * performance job. Not part of the default `jest` run, and it collects no coverage.
 * `FEEDBACK_INSIGHTS_PERF=short|full` picks the run length. The record-store timing tests run in
 * the database job instead (`jest.db.config.ts`).
 */
const createJestConfig = nextJest({ dir: "./" });

const config: Config = {
  testEnvironment: "node",
  testMatch: ["<rootDir>/tests/perf/feedback-insights/**/*.perf.test.ts"],
  moduleNameMapper: {
    "^@/(.*)$": "<rootDir>/$1",
    "^server-only$": "<rootDir>/tests/mocks/empty.js",
  },
  collectCoverage: false,
  // The full load run is 10 minutes.
  testTimeout: 30 * 60 * 1000,
  maxWorkers: 1,
};

export default createJestConfig(config);

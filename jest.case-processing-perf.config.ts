import type { Config } from "jest";
import nextJest from "next/jest.js";

/**
 * The case-processing speed and capacity environment (code-generation Step 52; cicd-pipeline
 * stage 6): whole-job timing, load, stress and concurrency tests of the worker on the throwaway
 * PostgreSQL store (`npm run test:db:up`) with stub steps timed like the real ones and synthetic
 * bills only. Not part of the default `jest` run, and it collects no coverage. The real runs belong
 * to Build and Test and the release workflow, against a test environment on the chosen worker host;
 * figures from a laptop or a CI runner are not meaningful for the targets.
 * `CASE_PROCESSING_TIME_SCALE` (0.1 by default here) shortens every duration.
 */
const createJestConfig = nextJest({ dir: "./" });

const config: Config = {
  testEnvironment: "node",
  testMatch: ["<rootDir>/tests/perf/case-processing/**/*.perf.test.ts"],
  moduleNameMapper: {
    "^@/(.*)$": "<rootDir>/$1",
    "^server-only$": "<rootDir>/tests/mocks/empty.js",
  },
  collectCoverage: false,
  testTimeout: 30 * 60 * 1000,
  maxWorkers: 1,
};

export default createJestConfig(config);

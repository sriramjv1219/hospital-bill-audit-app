import type { Config } from "jest";
import nextJest from "next/jest.js";

/**
 * The session-privacy speed and capacity environment (code-generation Step 52; cicd-pipeline
 * stage 7; NFR1.1 to NFR1.6, NFR2.1, NFR14.1 to NFR14.4, NFR14.7): route-operation timings at twice
 * the NFR14.1 rate with 600 live and 100 ENDING sessions, the end routes with healthy and with
 * timing-out stub owners, the sweep with 200 due sessions, the backlog check, and the connection
 * count against each role's limit, on the throwaway PostgreSQL store (`npm run test:db:up`) with
 * synthetic sessions only. Not part of the default `jest` run, and it collects no coverage. The real
 * runs belong to Build and Test and the release workflow, against a test environment on the chosen
 * hosts; figures from a laptop or a CI runner are not meaningful for the targets.
 * `CASE_PROCESSING_TIME_SCALE` (0.1 by default here) shortens every scaled duration.
 */
const createJestConfig = nextJest({ dir: "./" });

const config: Config = {
  testEnvironment: "node",
  testMatch: ["<rootDir>/tests/perf/session-privacy/**/*.perf.test.ts"],
  moduleNameMapper: {
    "^@/(.*)$": "<rootDir>/$1",
    "^server-only$": "<rootDir>/tests/mocks/empty.js",
  },
  collectCoverage: false,
  testTimeout: 30 * 60 * 1000,
  maxWorkers: 1,
};

export default createJestConfig(config);

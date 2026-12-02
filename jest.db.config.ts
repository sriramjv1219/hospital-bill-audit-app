import type { Config } from "jest";
import nextJest from "next/jest.js";

const createJestConfig = nextJest({ dir: "./" });

/**
 * The rules-access database tests (plan Step 2): real PostgreSQL in a throwaway Docker container
 * (`npm run test:db:up`), one database per test file. Not part of the default `jest` run, which
 * keeps its own `testMatch` under `tests/unit`; the `database` job of the automatic checks runs it.
 */
const config: Config = {
  coverageProvider: "v8",
  testEnvironment: "node",
  testMatch: ["<rootDir>/tests/db/**/*.test.{ts,tsx}"],
  moduleNameMapper: {
    "^@/(.*)$": "<rootDir>/$1",
    "^server-only$": "<rootDir>/tests/mocks/empty.js",
  },
  testTimeout: 120_000,
  maxWorkers: 1,
};

export default createJestConfig(config);

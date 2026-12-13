import type { Config } from "jest";
import nextJest from "next/jest.js";

const createJestConfig = nextJest({ dir: "./" });

/**
 * The renderer tests (test-set-quality code-generation Step 2 and Step 16): the built renderer
 * bundle (`npm run renderer:build`), its container image and its systemd launcher. Not part of the
 * default `jest` run; the `renderer-checks` job runs it with `RENDERER_ISOLATION_REQUIRED=1`, which
 * turns every skip for a missing Docker or systemd into a failure.
 */
const config: Config = {
  coverageProvider: "v8",
  testEnvironment: "node",
  testMatch: ["<rootDir>/tests/renderer/**/*.test.{ts,tsx}"],
  moduleNameMapper: {
    "^@/(.*)$": "<rootDir>/$1",
    "^server-only$": "<rootDir>/tests/mocks/empty.js",
  },
  testTimeout: 120_000,
  maxWorkers: 1,
};

export default createJestConfig(config);

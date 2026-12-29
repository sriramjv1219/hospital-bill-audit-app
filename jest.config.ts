import type { Config } from "jest";
import nextJest from "next/jest.js";

const createJestConfig = nextJest({
  // Loads next.config.ts and .env files into the test environment.
  dir: "./",
});

const config: Config = {
  coverageProvider: "v8",
  // Server-side code is the default; screen tests opt into jsdom with a
  // `@jest-environment jsdom` docblock per file.
  testEnvironment: "node",
  testMatch: ["<rootDir>/tests/unit/**/*.test.{ts,tsx,mjs,js}"],
  moduleNameMapper: {
    "^@/(.*)$": "<rootDir>/$1",
    // Test configuration only: lets Jest load server modules. The build keeps the
    // `server-only` guard, checked by `npm run check:client-import` (NFR7.6).
    "^server-only$": "<rootDir>/tests/mocks/empty.js",
  },
  collectCoverageFrom: [
    "contracts/**/*.{ts,tsx,mjs,js}",
    "app/**/*.{ts,tsx,mjs,js}",
    "text/**/*.{ts,tsx,mjs,js}",
    "scripts/**/*.{ts,tsx,mjs,js}",
    "units/**/*.{ts,tsx,mjs,js}",
    "reader/src/**/*.{ts,mjs,js}",
    // internal-ui (code generation Step 2): the copied design-system parts and the request filter.
    // `units/internal-ui/**` and `contracts/shared/**` are already covered by the patterns above.
    "components/ui/**/*.{ts,tsx}",
    // family-ui (code generation Step 1): the shared nonce provider. `units/family-ui/**` and
    // `contracts/shared/**` are already covered by the patterns above.
    "components/security/**/*.{ts,tsx}",
    "proxy.ts",
    // Type-only files carry no runtime lines:
    "!contracts/types/**",
    "!**/*.d.ts",
    "!**/node_modules/**",
    "!tests/**",
  ],
  coverageThreshold: {
    global: {
      lines: 80,
    },
  },
};

// Exported this way so next/jest can load the async Next.js config.
export default createJestConfig(config);

import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";
import prettierConfig from "eslint-config-prettier/flat";

/**
 * Import boundaries for the contracts unit (security-design.md sections 1 and 3 to 5):
 * - only `contracts/server/log` may import `pino` (one allow-list logger, NFR8.1);
 * - only `contracts/server/ids` may import secure random from `node:crypto` (BR3.2, TS-4);
 * - `contracts/types` may import other modules with `import type` only (NFR7.6).
 */
const pinoRestriction = {
  name: "pino",
  message: "Log only through contracts/server/log (NFR8.1).",
};
const cryptoRandomRestriction = {
  name: "node:crypto",
  importNames: ["randomBytes", "randomUUID", "getRandomValues", "webcrypto"],
  message: "Make IDs only through contracts/server/ids (BR3.2, TS-4).",
};
const cryptoRandomRestrictionBare = { ...cryptoRandomRestriction, name: "crypto" };

const eslintConfig = defineConfig([
  ...nextVitals,
  ...nextTs,
  {
    files: ["**/*.{js,mjs,cjs,jsx,ts,tsx,mts}"],
    rules: {
      "no-restricted-imports": [
        "error",
        { paths: [pinoRestriction, cryptoRandomRestriction, cryptoRandomRestrictionBare] },
      ],
    },
  },
  {
    files: ["contracts/server/log/**"],
    rules: {
      "no-restricted-imports": [
        "error",
        { paths: [cryptoRandomRestriction, cryptoRandomRestrictionBare] },
      ],
    },
  },
  {
    files: ["contracts/server/ids/**"],
    rules: {
      "no-restricted-imports": ["error", { paths: [pinoRestriction] }],
    },
  },
  {
    files: ["contracts/types/**"],
    rules: {
      "@typescript-eslint/consistent-type-imports": [
        "error",
        { prefer: "type-imports", disallowTypeAnnotations: false },
      ],
      "@typescript-eslint/no-import-type-side-effects": "error",
      "no-restricted-syntax": [
        "error",
        {
          selector: "ImportDeclaration[importKind!='type']",
          message: "contracts/types may import other modules with `import type` only (NFR7.6).",
        },
        {
          selector: "ExportNamedDeclaration[source][exportKind!='type']",
          message: "contracts/types re-exports with `export type` only (NFR7.6).",
        },
        {
          selector: "ExportAllDeclaration[exportKind!='type']",
          message: "contracts/types re-exports with `export type` only (NFR7.6).",
        },
      ],
    },
  },
  // Turns off ESLint rules that conflict with Prettier; must stay last among rule sets.
  prettierConfig,
  // Override default ignores of eslint-config-next.
  globalIgnores([
    // Default ignores of eslint-config-next:
    ".next/**",
    "out/**",
    "build/**",
    "next-env.d.ts",
    // Workflow tooling and records, generated output and reports:
    ".claude/**",
    "aidlc/**",
    "coverage/**",
    "playwright-report/**",
    "test-results/**",
    "openapi/**",
  ]),
]);

export default eslintConfig;

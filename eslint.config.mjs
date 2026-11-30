import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";
import prettierConfig from "eslint-config-prettier/flat";

/**
 * Import boundaries for the contracts unit (security-design.md sections 1 and 3 to 5):
 * - only `contracts/server/log` may import `pino` (one allow-list logger, NFR8.1);
 * - only `contracts/server/ids` may import secure random from `node:crypto` (BR3.2, TS-4);
 * - `contracts/types` may import other modules with `import type` only (NFR7.6).
 *
 * Import boundaries for the bill-analysis unit (bill-analysis security-design.md section 1):
 * - only `units/bill-analysis/reading/gateway.ts` and `reading/pool.ts` may import a
 *   process, socket or HTTP module, or the reader program (NFR7.1, NFR19.1);
 * - only `units/bill-analysis/net/tls.ts` may import `node:tls` (the TLS policy, NFR7.6);
 * - only `units/bill-analysis/vault/` may use WebCrypto (identifier sealing, NFR7.2, TS-3);
 * - nothing in `units/bill-analysis` imports the app (`app/**`).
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

const ONLY_GATEWAY =
  "Only reading/gateway.ts and reading/pool.ts may open processes or sockets (NFR7.1).";
const gatewayOnlyModules = [
  "node:child_process",
  "child_process",
  "node:net",
  "net",
  "node:http",
  "http",
  "node:https",
  "https",
  "node:http2",
  "http2",
  "node:dgram",
  "dgram",
].map((name) => ({ name, message: ONLY_GATEWAY }));
const tlsModules = ["node:tls", "tls"].map((name) => ({
  name,
  message: "Only units/bill-analysis/net/tls.ts may import node:tls (NFR7.6).",
}));
const readerProgramPatterns = [
  { group: ["@/reader/*", "**/reader/src/*", "**/reader/src/**"], message: ONLY_GATEWAY },
];
const appPatterns = [
  { group: ["@/app/*", "@/app/**"], message: "units/bill-analysis never imports the app." },
];
const vaultCryptoProperties = [
  {
    object: "crypto",
    property: "subtle",
    message: "Only units/bill-analysis/vault uses WebCrypto (NFR7.2).",
  },
  {
    object: "globalThis",
    property: "crypto",
    message: "Only units/bill-analysis/vault uses WebCrypto (NFR7.2).",
  },
];
const billAnalysisPaths = [pinoRestriction, cryptoRandomRestriction, cryptoRandomRestrictionBare];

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
  {
    files: ["units/bill-analysis/**"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          paths: [...billAnalysisPaths, ...gatewayOnlyModules, ...tlsModules],
          patterns: [...readerProgramPatterns, ...appPatterns],
        },
      ],
      "no-restricted-properties": ["error", ...vaultCryptoProperties],
    },
  },
  {
    files: ["units/bill-analysis/reading/gateway.ts", "units/bill-analysis/reading/pool.ts"],
    rules: {
      "no-restricted-imports": [
        "error",
        { paths: [...billAnalysisPaths, ...tlsModules], patterns: appPatterns },
      ],
    },
  },
  {
    files: ["units/bill-analysis/net/tls.ts"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          paths: [...billAnalysisPaths, ...gatewayOnlyModules],
          patterns: [...readerProgramPatterns, ...appPatterns],
        },
      ],
    },
  },
  {
    // The vault seals identifiers with WebCrypto AES-256-GCM and a fresh random nonce (TS-3).
    files: ["units/bill-analysis/vault/**"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          paths: [pinoRestriction, ...gatewayOnlyModules, ...tlsModules],
          patterns: [...readerProgramPatterns, ...appPatterns],
        },
      ],
      "no-restricted-properties": "off",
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

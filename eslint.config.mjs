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
  message:
    "Only units/bill-analysis/net/tls.ts and units/findings-report/store/tls.ts may import node:tls (NFR7.6, NFR7.3).",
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

/**
 * Import boundaries for the rules-access unit (rules-access nfr-design logical-components.md;
 * tech-stack-decisions TS-9; plan Step 1):
 * - rules-access imports neither bill-analysis nor test-set-quality, and never the app;
 * - only `units/rules-access/store/` may import `pg` (no raw database error leaves the unit);
 * - only `units/rules-access/auth/` may import `openid-client`;
 * - only test-set-quality may import `setCheckLive` (NFR4.1, NFR16.1): nothing else reaches the
 *   one module that makes a check live;
 * - every log event name is on the contracts logger's closed list, which `log()` enforces by type.
 */
const pgRestriction = {
  name: "pg",
  message: "Only units/rules-access/store may import pg (no raw database error leaves the unit).",
};
const openidRestriction = {
  name: "openid-client",
  message: "Only units/rules-access/auth may import openid-client (NFR7.2).",
};
const rulesAccessPatterns = [
  { group: ["@/app/*", "@/app/**"], message: "units/rules-access never imports the app." },
  {
    group: ["@/units/bill-analysis", "@/units/bill-analysis/*", "@/units/bill-analysis/**"],
    message: "rules-access imports neither bill-analysis nor test-set-quality (TS-9).",
  },
  {
    group: [
      "@/units/test-set-quality",
      "@/units/test-set-quality/*",
      "@/units/test-set-quality/**",
    ],
    message: "rules-access imports neither bill-analysis nor test-set-quality (TS-9).",
  },
];
const setCheckLivePattern = {
  group: ["@/units/rules-access/changes/promotion", "@/units/rules-access/changes/promotion/*"],
  message: "Only test-set-quality may import setCheckLive (NFR4.1, NFR16.1).",
};
const rulesAccessPaths = [
  pinoRestriction,
  cryptoRandomRestriction,
  cryptoRandomRestrictionBare,
  pgRestriction,
  openidRestriction,
];

/**
 * Import boundaries for the accuracy-runner unit (accuracy-runner code-generation plan Step 1;
 * tech-stack-decisions TS-1; NFR7.7):
 * - the runner reaches bill-analysis and rules-access only through their `index.ts` facades (C10,
 *   C13), never their internals, so it measures exactly the code that ships;
 * - the launcher imports nothing from the runner: only `shared/` and its own files (`isolation.ts`).
 */
const FACADE_ONLY = "accuracy-runner uses other units only through their index.ts facades (TS-1).";
const accuracyFacadePatterns = [
  {
    group: ["@/units/bill-analysis/*", "@/units/bill-analysis/**", "**/bill-analysis/*"],
    message: FACADE_ONLY,
  },
  {
    group: ["@/units/rules-access/*", "@/units/rules-access/**", "**/rules-access/*"],
    message: FACADE_ONLY,
  },
  { group: ["@/app/*", "@/app/**"], message: "accuracy-runner never imports the app." },
];
const launcherPatterns = [
  {
    group: [
      "@/units/accuracy-runner/runner",
      "@/units/accuracy-runner/runner/*",
      "@/units/accuracy-runner/runner/**",
      "../runner",
      "../runner/*",
      "../runner/**",
    ],
    message: "The launcher imports only accuracy-runner/shared and its own files (plan Step 1).",
  },
];
const accuracyPaths = [pinoRestriction, cryptoRandomRestriction, cryptoRandomRestrictionBare];

/**
 * Import boundaries for the findings-report unit (findings-report code-generation plan Step 1;
 * security-design section 1; TS-9):
 * - findings-report never imports the app, bill-analysis or accuracy-runner, and reaches
 *   rules-access only through its `index.ts` facade;
 * - `checkWording/**` and `wording/wordingRules.ts` are pure and browser-safe: they import only
 *   `wording/wordingRules.ts` and their own files, never `server-only`, `node:*` or `contracts/server`;
 * - only `units/findings-report/store/tls.ts` may import `node:tls` (NFR7.3).
 */
const findingsReportPatterns = [
  { group: ["@/app/*", "@/app/**"], message: "units/findings-report never imports the app." },
  {
    group: ["@/units/bill-analysis", "@/units/bill-analysis/*", "@/units/bill-analysis/**"],
    message: "findings-report never imports bill-analysis; it receives C10 data (TS-9).",
  },
  {
    group: ["@/units/accuracy-runner", "@/units/accuracy-runner/*", "@/units/accuracy-runner/**"],
    message: "findings-report never imports accuracy-runner (TS-9).",
  },
  {
    group: ["@/units/rules-access/*", "@/units/rules-access/**"],
    message: "findings-report reaches rules-access only through its index.ts facade (C13).",
  },
];
const PURE_WORDING =
  "checkWording and wording/wordingRules.ts are pure and browser-safe: they import only wording/wordingRules.ts (TS-9).";
const pureWordingPatterns = [
  { regex: "^(server-only|node:.*|fs|path|os|crypto|tls|net|http|https)$", message: PURE_WORDING },
  { regex: "^@/(?!units/findings-report/wording/wordingRules$)", message: PURE_WORDING },
  { regex: "^\\.\\./", message: PURE_WORDING },
];
const findingsReportPaths = [pinoRestriction, cryptoRandomRestriction, cryptoRandomRestrictionBare];

/**
 * Import boundaries for the feedback-insights unit (feedback-insights code-generation plan Step 1;
 * security-design sections 2 and 3; NFR7.7, NFR7.8):
 * - feedback-insights imports only contracts: never the app and no other unit (bill-analysis and
 *   findings-report arrive as C10 and C11 interfaces, injected by the container);
 * - it never imports `KeyedStore`: session rows are written only through `GuardedSessionStore`;
 * - only `store/pg/**`, `store/migrate.ts` and `scripts/feedback-insights/**` may import `pg`;
 * - each record-store client stays with its role: the writer in `consent/` and `insurance/`, the
 *   reader in `quality/`, the deletion client in `deletion/`, the total client only in
 *   `scripts/feedback-insights/insurance-total.ts` (`store/pg/` composes them; NFR7.7);
 * - no file outside feedback-insights and test-set-quality imports `groupedRatings` (NFR7.8).
 */
const fiPgRestriction = {
  name: "pg",
  message:
    "Only units/feedback-insights/store/pg, store/migrate.ts and scripts/feedback-insights may import pg (NFR7.7).",
};
const feedbackInsightsPaths = [
  pinoRestriction,
  cryptoRandomRestriction,
  cryptoRandomRestrictionBare,
  fiPgRestriction,
];
const feedbackInsightsPatterns = [
  { group: ["@/app/*", "@/app/**"], message: "units/feedback-insights never imports the app." },
  {
    regex: "^@/units/(?!feedback-insights(/|$))",
    message:
      "feedback-insights imports only contracts; other units arrive through C10 and C11 interfaces (TS-9).",
  },
  {
    regex: "(^|/)contracts/server/store/keyedStore$",
    message: "feedback-insights writes session rows only through GuardedSessionStore (CN-35).",
  },
];
const recordClient = (file, where) => ({
  regex: `(^|/)store/pg/${file}$`,
  message: `The record-store ${file} is used only in ${where} (NFR7.7).`,
});
const writerClientPattern = recordClient("writerClient", "consent/ and insurance/");
const readerClientPattern = recordClient("readerClient", "quality/");
const deletionClientPattern = recordClient("deletionClient", "deletion/");
const totalClientPattern = recordClient(
  "totalClient",
  "scripts/feedback-insights/insurance-total.ts",
);
const allRecordClientPatterns = [
  writerClientPattern,
  readerClientPattern,
  deletionClientPattern,
  totalClientPattern,
];
/** The feedback-insights import rule with some record-store clients allowed. */
function feedbackInsightsImports({ allowPg = false, allow = [] } = {}) {
  return [
    "error",
    {
      paths: feedbackInsightsPaths.filter((p) => !(allowPg && p === fiPgRestriction)),
      patterns: [
        ...feedbackInsightsPatterns,
        ...allRecordClientPatterns.filter((p) => !allow.includes(p)),
      ],
    },
  ];
}

const setCheckLiveSyntax = {
  selector:
    "ImportDeclaration[source.value=/changes\\/promotion(\\.[jt]sx?)?$/], ExportNamedDeclaration[source.value=/changes\\/promotion(\\.[jt]sx?)?$/], ExportAllDeclaration[source.value=/changes\\/promotion(\\.[jt]sx?)?$/], ImportExpression[source.value=/changes\\/promotion(\\.[jt]sx?)?$/]",
  message: "Only test-set-quality may import setCheckLive (NFR4.1, NFR16.1).",
};
const groupedRatingsSyntax = {
  selector: "ImportSpecifier[imported.name='groupedRatings']",
  message: "Only test-set-quality may import groupedRatings, after its staff check (NFR7.8).",
};
/** The record-store clients named by `names` (a regex alternation), imported outside the unit. */
function recordClientSyntax(names) {
  const source = `/feedback-insights\\/store\\/pg\\/(${names})(\\.[jt]sx?)?$/`;
  return {
    selector: `ImportDeclaration[source.value=${source}], ExportNamedDeclaration[source.value=${source}], ExportAllDeclaration[source.value=${source}], ImportExpression[source.value=${source}]`,
    message:
      "The record-store clients stay inside feedback-insights; only the total client is used by insurance-total.ts (NFR7.7).",
  };
}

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
    // Only test-set-quality may import `setCheckLive` (NFR4.1, NFR16.1; TS-9): nothing else may
    // import the one module that makes a check live. A different rule from the import lists above,
    // so no later block replaces it. The same rule keeps `groupedRatings` and the record-store
    // clients inside feedback-insights (NFR7.7, NFR7.8); the blocks below give the files this one
    // leaves out the parts of the rule that still apply to them.
    files: ["**/*.{js,mjs,cjs,jsx,ts,tsx,mts}"],
    ignores: [
      "units/test-set-quality/**",
      "units/rules-access/changes/**",
      "units/feedback-insights/**",
      "scripts/feedback-insights/insurance-total.ts",
      "tests/**",
    ],
    rules: {
      "no-restricted-syntax": [
        "error",
        setCheckLiveSyntax,
        groupedRatingsSyntax,
        recordClientSyntax("writerClient|readerClient|deletionClient|totalClient"),
      ],
    },
  },
  {
    files: ["units/feedback-insights/**"],
    rules: { "no-restricted-syntax": ["error", setCheckLiveSyntax] },
  },
  {
    files: ["scripts/feedback-insights/insurance-total.ts"],
    rules: {
      "no-restricted-syntax": [
        "error",
        setCheckLiveSyntax,
        groupedRatingsSyntax,
        recordClientSyntax("writerClient|readerClient|deletionClient"),
      ],
    },
  },
  {
    files: ["units/test-set-quality/**"],
    rules: {
      "no-restricted-syntax": [
        "error",
        recordClientSyntax("writerClient|readerClient|deletionClient|totalClient"),
      ],
    },
  },
  {
    files: ["units/rules-access/changes/**"],
    rules: {
      "no-restricted-syntax": [
        "error",
        groupedRatingsSyntax,
        recordClientSyntax("writerClient|readerClient|deletionClient|totalClient"),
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
  {
    files: ["units/rules-access/**"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          paths: rulesAccessPaths,
          patterns: [...rulesAccessPatterns, setCheckLivePattern],
        },
      ],
    },
  },
  {
    files: ["units/rules-access/store/**"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          paths: rulesAccessPaths.filter((p) => p !== pgRestriction),
          patterns: [...rulesAccessPatterns, setCheckLivePattern],
        },
      ],
    },
  },
  {
    files: ["units/rules-access/auth/**"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          paths: rulesAccessPaths.filter((p) => p !== openidRestriction),
          patterns: [...rulesAccessPatterns, setCheckLivePattern],
        },
      ],
    },
  },
  {
    // The test-set-quality unit is the only caller of `setCheckLive`; it may import the module.
    files: ["units/test-set-quality/**"],
    rules: { "no-restricted-imports": ["error", { paths: [pinoRestriction] }] },
  },
  {
    files: ["units/accuracy-runner/**"],
    rules: {
      "no-restricted-imports": [
        "error",
        { paths: accuracyPaths, patterns: accuracyFacadePatterns },
      ],
    },
  },
  {
    files: ["units/accuracy-runner/launcher/**"],
    rules: {
      "no-restricted-imports": [
        "error",
        { paths: accuracyPaths, patterns: [...accuracyFacadePatterns, ...launcherPatterns] },
      ],
    },
  },
  {
    files: ["units/findings-report/**"],
    rules: {
      "no-restricted-imports": [
        "error",
        { paths: [...findingsReportPaths, ...tlsModules], patterns: findingsReportPatterns },
      ],
    },
  },
  {
    files: ["units/findings-report/store/tls.ts"],
    rules: {
      "no-restricted-imports": [
        "error",
        { paths: findingsReportPaths, patterns: findingsReportPatterns },
      ],
    },
  },
  {
    files: [
      "units/findings-report/checkWording/**",
      "units/findings-report/wording/wordingRules.ts",
    ],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          paths: [...findingsReportPaths, ...tlsModules],
          patterns: [...findingsReportPatterns, ...pureWordingPatterns],
        },
      ],
      "no-restricted-globals": [
        "error",
        { name: "fetch", message: PURE_WORDING },
        { name: "localStorage", message: PURE_WORDING },
        { name: "sessionStorage", message: PURE_WORDING },
        { name: "indexedDB", message: PURE_WORDING },
      ],
    },
  },
  {
    files: ["units/feedback-insights/**"],
    rules: { "no-restricted-imports": feedbackInsightsImports() },
  },
  {
    files: ["units/feedback-insights/consent/**", "units/feedback-insights/insurance/**"],
    rules: { "no-restricted-imports": feedbackInsightsImports({ allow: [writerClientPattern] }) },
  },
  {
    files: ["units/feedback-insights/quality/**"],
    rules: { "no-restricted-imports": feedbackInsightsImports({ allow: [readerClientPattern] }) },
  },
  {
    files: ["units/feedback-insights/deletion/**"],
    rules: { "no-restricted-imports": feedbackInsightsImports({ allow: [deletionClientPattern] }) },
  },
  {
    // The pools and clients themselves, which compose one another.
    files: ["units/feedback-insights/store/pg/**"],
    rules: {
      "no-restricted-imports": feedbackInsightsImports({
        allowPg: true,
        allow: allRecordClientPatterns,
      }),
    },
  },
  {
    files: ["units/feedback-insights/store/migrate.ts"],
    rules: { "no-restricted-imports": feedbackInsightsImports({ allowPg: true }) },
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

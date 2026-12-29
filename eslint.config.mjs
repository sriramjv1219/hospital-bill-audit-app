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
/** A `pg` query config with a `name`: a named (prepared) statement (R-17). */
const namedQueryMessage =
  "No named pg statement in the session stores: a transaction-mode pooler cannot keep it (R-17).";
const namedQuerySyntax = [
  {
    // An object passed straight to `.query(...)`, or any object with a `text` (a config built first);
    // one selector, so a node matching both is reported once.
    selector:
      "CallExpression[callee.property.name='query'] > ObjectExpression > Property[key.name='name'], " +
      "ObjectExpression:has(> Property[key.name='text']) > Property[key.name='name']",
    message: namedQueryMessage,
  },
];
/** The record-store clients named by `names` (a regex alternation), imported outside the unit. */
function recordClientSyntax(names) {
  const source = `/feedback-insights\\/store\\/pg\\/(${names})(\\.[jt]sx?)?$/`;
  return {
    selector: `ImportDeclaration[source.value=${source}], ExportNamedDeclaration[source.value=${source}], ExportAllDeclaration[source.value=${source}], ImportExpression[source.value=${source}]`,
    message:
      "The record-store clients stay inside feedback-insights; only the total client is used by insurance-total.ts (NFR7.7).",
  };
}

/**
 * Import boundaries for the test-set-quality unit (test-set-quality code-generation plan Step 1;
 * security-design sections 1 to 5; NFR7.2, NFR7.3, NFR16.1, TS-9):
 * - test-set-quality imports only contracts: never the app and no other unit (rules-access,
 *   feedback-insights and bill-analysis arrive as interfaces, injected by the container), except
 *   `routes/**`, which may import only `@/units/rules-access/routes/boundary`;
 * - only `store/pg/**` and `store/migrate.ts` import `pg` (and `scripts/test-set-quality/**`,
 *   outside the unit); only `files/s3/**` imports `@aws-sdk/client-s3`;
 * - each credential's client stays with its module: the web client in `uploads/`, `labels/`,
 *   `withdrawal/`, `sink/`, `health/` and `export/parts`; the job client in `jobs/` and `restore/`;
 *   the export client in `export/builder` and `export/claim`; the render client in
 *   `render/renderJob.ts` (`store/pg/` and `files/s3/` compose them);
 * - only `render/transports/**` opens a process or a socket;
 * - `setCheckLive` only in `promotion/`, `groupedRatings` only in `dashboard/`, a call of
 *   `.checkAccess(` only in `export/` and `drafts/` (internal-ui CN-IU3);
 * - no usage-reporting package anywhere in the unit.
 */
const tsPgRestriction = {
  name: "pg",
  message:
    "Only units/test-set-quality/store/pg, store/migrate.ts and scripts/test-set-quality may import pg (NFR7.3).",
};
const tsS3Restriction = {
  name: "@aws-sdk/client-s3",
  message: "Only units/test-set-quality/files/s3 may import @aws-sdk/client-s3 (NFR7.3).",
};
const ONLY_TRANSPORTS =
  "Only units/test-set-quality/render/transports may open processes or sockets (NFR7.7).";
const tsProcessModules = ["node:child_process", "child_process", "node:net", "net"].map((name) => ({
  name,
  message: ONLY_TRANSPORTS,
}));
const USAGE_REPORTING =
  "No usage-reporting package in the test set (NFR8.1; team rule on usage reporting).";
const usageReportingPatterns = [
  {
    group: [
      "@vercel/analytics",
      "@vercel/analytics/*",
      "@vercel/speed-insights",
      "@vercel/speed-insights/*",
      "@sentry/*",
      "posthog-js",
      "posthog-node",
      "mixpanel",
      "mixpanel-browser",
      "@segment/*",
      "@amplitude/*",
      "@datadog/*",
      "dd-trace",
      "newrelic",
      "@bugsnag/*",
      "logrocket",
    ],
    message: USAGE_REPORTING,
  },
];
const testSetPaths = [
  pinoRestriction,
  cryptoRandomRestriction,
  cryptoRandomRestrictionBare,
  tsPgRestriction,
  tsS3Restriction,
  ...tsProcessModules,
];
const credentialClient = (folder, file, where) => ({
  regex: `(^|/)${folder}/${file}(\\.ts)?$`,
  message: `The ${file} credential client is used only in ${where} (NFR7.3).`,
});
const TS_WEB_WHERE = "uploads/, labels/, withdrawal/, sink/, health/ and export/parts";
const tsClients = {
  web: [
    credentialClient("files/s3", "webClient", TS_WEB_WHERE),
    credentialClient("store/pg", "appClient", TS_WEB_WHERE),
  ],
  job: [
    credentialClient("files/s3", "jobClient", "jobs/ and restore/"),
    credentialClient("store/pg", "jobClient", "jobs/ and restore/"),
  ],
  export: [
    credentialClient("files/s3", "exportClient", "export/builder and export/claim"),
    credentialClient("store/pg", "exportClient", "export/builder and export/claim"),
  ],
  render: [
    credentialClient("files/s3", "renderClient", "render/renderJob.ts"),
    credentialClient("store/pg", "renderClient", "render/renderJob.ts"),
  ],
};
const allTsClients = Object.values(tsClients).flat();
/** The test-set-quality import rule, with some modules or credential clients allowed. */
function testSetImports({ allowModules = [], allowClients = [], allowBoundary = false } = {}) {
  const otherUnits = allowBoundary
    ? "^@/units/(?!test-set-quality(/|$)|rules-access/routes/boundary$)"
    : "^@/units/(?!test-set-quality(/|$))";
  return [
    "error",
    {
      paths: testSetPaths.filter((p) => !allowModules.includes(p.name)),
      patterns: [
        {
          group: ["@/app/*", "@/app/**"],
          message: "units/test-set-quality never imports the app.",
        },
        {
          regex: otherUnits,
          message: allowBoundary
            ? "test-set-quality routes import only @/units/rules-access/routes/boundary (TS-9)."
            : "test-set-quality imports only contracts; other units arrive through interfaces (TS-9).",
        },
        ...usageReportingPatterns,
        ...allTsClients.filter((p) => !allowClients.includes(p)),
      ],
    },
  ];
}
const checkAccessSyntax = {
  selector: "CallExpression[callee.property.name='checkAccess']",
  message: "Only units/test-set-quality/export calls checkAccess (security-design section 3).",
};
/** The test-set-quality syntax rule, less the parts a folder is allowed. */
function testSetSyntax({ setCheckLive = false, groupedRatings = false, checkAccess = false } = {}) {
  return [
    "error",
    ...(setCheckLive ? [] : [setCheckLiveSyntax]),
    ...(groupedRatings ? [] : [groupedRatingsSyntax]),
    ...(checkAccess ? [] : [checkAccessSyntax]),
    recordClientSyntax("writerClient|readerClient|deletionClient|totalClient"),
  ];
}

/**
 * Import boundaries for the document-intake unit (document-intake code-generation plan Step 1;
 * security-design sections 1, 6 and 15; NFR7.2, NFR7.7, NFR21.1; TS-1, TS-9):
 * - document-intake imports only contracts: never the app and no other unit (test-set-quality,
 *   session-privacy and the others arrive as contracts interfaces, injected by the container);
 * - only `store/pg/**` imports `pg`; only `files/s3/**` imports `@aws-sdk/client-s3`;
 * - each credential's client is built only in its own module: the web and worker clients of
 *   `store/pg/` and `files/s3/` are imported only by their own folder and by the composition point
 *   `index.ts`;
 * - only `render/transports/**` opens a process or a socket, and the transports are reached only
 *   through `render/intakeClient.ts` (and composed in `index.ts`);
 * - no usage-reporting package anywhere in the unit.
 */
const diPgRestriction = {
  name: "pg",
  message: "Only units/document-intake/store/pg may import pg (NFR7.2).",
};
const diS3Restriction = {
  name: "@aws-sdk/client-s3",
  message: "Only units/document-intake/files/s3 may import @aws-sdk/client-s3 (NFR7.2).",
};
const DI_ONLY_TRANSPORTS =
  "Only units/document-intake/render/transports may open processes or sockets (NFR7.7).";
const diProcessModules = ["node:child_process", "child_process", "node:net", "net"].map((name) => ({
  name,
  message: DI_ONLY_TRANSPORTS,
}));
const diPaths = [
  pinoRestriction,
  cryptoRandomRestriction,
  cryptoRandomRestrictionBare,
  diPgRestriction,
  diS3Restriction,
  ...diProcessModules,
];
const diCredentialClients = [
  {
    regex: "(^|/)(store/pg|files/s3)/(webClient|workerClient)(\\.ts)?$",
    message:
      "A document-intake credential client is used only in its own folder and index.ts (NFR7.2).",
  },
];
const diTransports = [
  {
    regex: "(^|/)render/transports/",
    message:
      "The renderer is reached only through units/document-intake/render/intakeClient.ts (NFR7.7).",
  },
];
/** The document-intake import rule, with some modules or patterns allowed. */
function documentIntakeImports({
  allowModules = [],
  allowClients = false,
  allowTransports = false,
} = {}) {
  return [
    "error",
    {
      paths: diPaths.filter((p) => !allowModules.includes(p.name)),
      patterns: [
        {
          group: ["@/app/*", "@/app/**"],
          message: "units/document-intake never imports the app.",
        },
        {
          regex: "^@/units/(?!document-intake(/|$))",
          message:
            "document-intake imports only contracts; other units arrive through interfaces (TS-9).",
        },
        ...usageReportingPatterns,
        ...(allowClients ? [] : diCredentialClients),
        ...(allowTransports ? [] : diTransports),
      ],
    },
  ];
}

/**
 * Import boundaries for the case-processing unit (case-processing code-generation plan Step 1;
 * security-design sections 1 and 8; NFR7.2, NFR7.7, NFR21.1; TS-3):
 * - case-processing imports only contracts: never the app and no other unit (document-intake,
 *   bill-analysis, findings-report, rules-access and the scheduled jobs arrive as contracts
 *   interfaces, injected by the container or the worker entry point);
 * - only `store/pg/**` imports `pg`;
 * - the `cp_job` client (`store/pg/jobClient.ts`) is imported only by `worker/**`, so the app never
 *   holds the job credential;
 * - the app and the contracts stand-ins never import the worker entry point `worker/main.ts`;
 * - no usage-reporting package anywhere in the unit.
 */
const cpPgRestriction = {
  name: "pg",
  message: "Only units/case-processing/store/pg may import pg (NFR7.2).",
};
const cpPaths = [
  pinoRestriction,
  cryptoRandomRestriction,
  cryptoRandomRestrictionBare,
  cpPgRestriction,
];
const cpJobClient = {
  regex: "(^|/)jobClient(\\.ts)?$",
  message: "The cp_job client is used only by units/case-processing/worker (NFR7.2, TS-3).",
};
/** The same client by its full path, refused in the app and the stand-ins (Step 43 found it open). */
const cpJobClientFromApp = {
  regex: "(^|/)units/case-processing/store/pg/jobClient(\\.ts)?$",
  message: "The app never holds the cp_job client (security-design section 1; NFR7.2).",
};
const cpWorkerMain = {
  regex: "(^|/)units/case-processing/worker/main(\\.ts)?$",
  message: "The app never imports the case-processing worker entry point (NFR7.7; cicd stage 3).",
};
/** The case-processing import rule, with `pg` or the job client allowed. */
function caseProcessingImports({ allowPg = false, allowJobClient = false } = {}) {
  return [
    "error",
    {
      paths: cpPaths.filter((p) => !(allowPg && p.name === "pg")),
      patterns: [
        {
          group: ["@/app/*", "@/app/**"],
          message: "units/case-processing never imports the app.",
        },
        {
          regex: "^@/units/(?!case-processing(/|$))",
          message:
            "case-processing imports only contracts; other units arrive through interfaces (TS-3).",
        },
        ...usageReportingPatterns,
        ...(allowJobClient ? [] : [cpJobClient]),
      ],
    },
  ];
}

/**
 * Import boundaries for the session-privacy unit (session-privacy code-generation plan Step 1;
 * security-design sections 2 and 8; logical-components section 4; NFR7.2, NFR7.10, NFR21.1):
 * - session-privacy imports only contracts (and its own files): never the app, the text catalogue
 *   or another unit; case-processing, feedback-insights and every owner arrive through the
 *   contracts interfaces, injected by the container or the worker composition;
 * - only `store/pg/**` imports `pg`;
 * - the `session_privacy_worker` client (`store/pg/workerClient.ts`) is imported only from
 *   `sweep/**` and the two operator commands `scripts/session-privacy/{stuck-endings,
 *   continue-endings}.ts`, so the app never holds the worker credential;
 * - the app never imports `sweep/**` or the operator commands;
 * - no usage-reporting package anywhere in the unit or its scripts.
 */
const spPgRestriction = {
  name: "pg",
  message: "Only units/session-privacy/store/pg may import pg (NFR7.2).",
};
const spWorkerClient = {
  regex: "(^|/)units/session-privacy/store/pg/workerClient(\\.ts)?$",
  message:
    "The session_privacy_worker client is used only by units/session-privacy/sweep and the two " +
    "operator commands (NFR7.2, NFR7.10).",
};
/** The same client by a relative path inside the store folder. */
const spWorkerClientRelative = {
  regex: "^\\.{1,2}/(.*/)?workerClient(\\.ts)?$",
  message: spWorkerClient.message,
};
const spFromApp = [
  {
    regex: "(^|/)units/session-privacy/sweep(/|$)",
    message: "The app never imports the session-privacy sweep (logical-components section 4).",
  },
  {
    regex: "(^|/)scripts/session-privacy/(stuck-endings|continue-endings)(\\.ts)?$",
    message: "The app never imports the operator commands (NFR7.10).",
  },
  spWorkerClient,
];
/** The session-privacy import rule, with `pg` or the worker client allowed. */
function sessionPrivacyImports({ allowPg = false, allowWorkerClient = false } = {}) {
  return [
    "error",
    {
      paths: [
        pinoRestriction,
        cryptoRandomRestriction,
        cryptoRandomRestrictionBare,
        ...(allowPg ? [] : [spPgRestriction]),
      ],
      patterns: [
        {
          regex: "^@/(?!contracts/|units/session-privacy(/|$))",
          message:
            "session-privacy imports only contracts; other units arrive through interfaces (NFR7.2).",
        },
        ...usageReportingPatterns,
        ...(allowWorkerClient ? [] : [spWorkerClient, spWorkerClientRelative]),
      ],
    },
  ];
}
/** The operator scripts' rule: no usage reporting; the worker client only in the two commands. */
function sessionPrivacyScripts({ allowWorkerClient = false } = {}) {
  return [
    "error",
    {
      paths: [pinoRestriction, cryptoRandomRestriction, cryptoRandomRestrictionBare],
      patterns: [
        ...usageReportingPatterns,
        ...(allowWorkerClient ? [] : [spWorkerClient, spWorkerClientRelative]),
      ],
    },
  ];
}

/*
 * The browser-safe contracts module (change note CN-IU6; internal-ui security-design section 16):
 * `contracts/shared/**` is loaded in the browser, so it never imports `server-only`, server
 * contracts, a unit or the app (NFR Design R-15). The project-wide `pino` and crypto-random
 * restrictions are copied in, because this block replaces the global one for these files.
 */
const contractsSharedImports = [
  "error",
  {
    paths: [
      pinoRestriction,
      cryptoRandomRestriction,
      cryptoRandomRestrictionBare,
      { name: "server-only", message: "contracts/shared is browser-safe (CN-IU6)." },
    ],
    patterns: [
      {
        regex: "^@/contracts/(?!shared/|types/)",
        message: "contracts/shared imports only contracts/shared and contracts/types (CN-IU6).",
      },
      { regex: "^@/units(/|$)", message: "contracts/shared never imports a unit (CN-IU6)." },
      { regex: "^@/app(/|$)", message: "contracts/shared never imports the app (CN-IU6)." },
    ],
  },
];

/*
 * internal-ui's import boundary (security-design section 15): the unit and its pages may import
 * the browser-safe contracts, `@/contracts/types/**`, their own files, `@/components/ui/**`,
 * `@/components/security/NonceProvider` (moved there by family-ui CN-FU9), the text catalogue, `next`, `react`, `zod` and the pinned UI packages. Only the server files under
 * `units/internal-ui/access/` may reach `@/contracts/standins/container`, for `resolveStaffSession`.
 */
const INTERNAL_UI_BOUNDARY =
  "internal-ui reaches other units only through the C2 API (security-design section 15).";
function internalUiImports({ allowContainer = false } = {}) {
  return [
    "error",
    {
      paths: [
        pinoRestriction,
        cryptoRandomRestriction,
        cryptoRandomRestrictionBare,
        { name: "pg", message: INTERNAL_UI_BOUNDARY },
      ],
      patterns: [
        {
          regex: allowContainer
            ? "^@/contracts/(?!shared/|types/|standins/container$)"
            : "^@/contracts/(?!shared/|types/)",
          message: INTERNAL_UI_BOUNDARY,
        },
        { regex: "^@/units/(?!internal-ui(/|$))", message: INTERNAL_UI_BOUNDARY },
        { regex: "^@/app(/|$)", message: "internal-ui never imports the app." },
        {
          regex:
            "^@/(?!contracts/|units/|app(/|$)|components/ui(/|$)|components/security/NonceProvider$|text/catalogue$)",
          message: INTERNAL_UI_BOUNDARY,
        },
        { regex: "(^|/)(store|stores|pg)(/|$)", message: INTERNAL_UI_BOUNDARY },
      ],
    },
  ];
}
const BROWSER_STORAGE = "Page data stays in page memory (internal-ui NFR8.1, security-design 6).";
function storageGlobals(names) {
  return [
    [
      "no-restricted-globals",
      "error",
      ...names.map((name) => ({ name, message: BROWSER_STORAGE })),
    ],
    [
      "no-restricted-properties",
      "error",
      ...["window", "globalThis", "self"].flatMap((object) =>
        names.map((property) => ({ object, property, message: BROWSER_STORAGE })),
      ),
    ],
  ];
}
const ALL_STORAGE = ["localStorage", "sessionStorage", "indexedDB", "caches"];
const INTERNAL_UI_FILES = ["units/internal-ui/**", "app/internal/**"];
const INTERNAL_UI_IGNORES = ["app/internal/api/**"];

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
    // Statements are unnamed in the session stores (session-privacy NFR Design R-17; NFR14.7;
    // code-generation Step 41): a named `pg` statement is prepared on one server connection, which a
    // transaction-mode pooler does not keep. The global rule's parts still apply to these files.
    files: ["units/session-privacy/**", "contracts/server/store/**"],
    rules: {
      "no-restricted-syntax": [
        "error",
        setCheckLiveSyntax,
        groupedRatingsSyntax,
        recordClientSyntax("writerClient|readerClient|deletionClient|totalClient"),
        ...namedQuerySyntax,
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
    // test-set-quality: setCheckLive only in promotion/, groupedRatings only in dashboard/,
    // checkAccess only in export/ (plan Step 1).
    files: ["units/test-set-quality/**"],
    rules: { "no-restricted-syntax": testSetSyntax() },
  },
  {
    files: ["units/test-set-quality/promotion/**"],
    rules: { "no-restricted-syntax": testSetSyntax({ setCheckLive: true }) },
  },
  {
    // internal-ui CN-IU3: a label-draft save checks the role with no entry, and writes the
    // once-per-session entry itself (NFR8.3).
    files: ["units/test-set-quality/drafts/**"],
    rules: { "no-restricted-syntax": testSetSyntax({ checkAccess: true }) },
  },
  {
    files: ["units/test-set-quality/dashboard/**"],
    rules: { "no-restricted-syntax": testSetSyntax({ groupedRatings: true }) },
  },
  {
    files: ["units/test-set-quality/export/**"],
    rules: { "no-restricted-syntax": testSetSyntax({ checkAccess: true }) },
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
    files: ["units/test-set-quality/**"],
    rules: { "no-restricted-imports": testSetImports() },
  },
  {
    files: ["units/test-set-quality/routes/**"],
    rules: { "no-restricted-imports": testSetImports({ allowBoundary: true }) },
  },
  {
    // The pools and clients themselves, which compose one another.
    files: ["units/test-set-quality/store/pg/**"],
    rules: {
      "no-restricted-imports": testSetImports({ allowModules: ["pg"], allowClients: allTsClients }),
    },
  },
  {
    files: ["units/test-set-quality/store/migrate.ts"],
    rules: { "no-restricted-imports": testSetImports({ allowModules: ["pg"] }) },
  },
  {
    files: ["units/test-set-quality/files/s3/**"],
    rules: {
      "no-restricted-imports": testSetImports({
        allowModules: ["@aws-sdk/client-s3"],
        allowClients: allTsClients,
      }),
    },
  },
  {
    files: ["units/test-set-quality/render/transports/**"],
    rules: {
      "no-restricted-imports": testSetImports({
        allowModules: tsProcessModules.map((p) => p.name),
      }),
    },
  },
  {
    files: [
      "units/test-set-quality/uploads/**",
      "units/test-set-quality/labels/**",
      "units/test-set-quality/withdrawal/**",
      "units/test-set-quality/sink/**",
      "units/test-set-quality/health/**",
      "units/test-set-quality/export/parts*",
      "units/test-set-quality/export/parts/**",
    ],
    rules: { "no-restricted-imports": testSetImports({ allowClients: tsClients.web }) },
  },
  {
    files: ["units/test-set-quality/jobs/**", "units/test-set-quality/restore/**"],
    rules: { "no-restricted-imports": testSetImports({ allowClients: tsClients.job }) },
  },
  {
    files: [
      "units/test-set-quality/export/builder*",
      "units/test-set-quality/export/builder/**",
      "units/test-set-quality/export/claim*",
      "units/test-set-quality/export/claim/**",
    ],
    rules: { "no-restricted-imports": testSetImports({ allowClients: tsClients.export }) },
  },
  {
    files: ["units/test-set-quality/render/renderJob.ts"],
    rules: { "no-restricted-imports": testSetImports({ allowClients: tsClients.render }) },
  },
  {
    files: ["units/document-intake/**"],
    rules: { "no-restricted-imports": documentIntakeImports() },
  },
  {
    // The composition point builds the credential clients and the transports.
    files: ["units/document-intake/index.ts"],
    rules: {
      "no-restricted-imports": documentIntakeImports({
        allowClients: true,
        allowTransports: true,
      }),
    },
  },
  {
    files: ["units/document-intake/store/pg/**"],
    rules: {
      "no-restricted-imports": documentIntakeImports({ allowModules: ["pg"], allowClients: true }),
    },
  },
  {
    files: ["units/document-intake/files/s3/**"],
    rules: {
      "no-restricted-imports": documentIntakeImports({
        allowModules: ["@aws-sdk/client-s3"],
        allowClients: true,
      }),
    },
  },
  {
    files: ["units/document-intake/render/intakeClient.ts"],
    rules: { "no-restricted-imports": documentIntakeImports({ allowTransports: true }) },
  },
  {
    files: ["units/document-intake/render/transports/**"],
    rules: {
      "no-restricted-imports": documentIntakeImports({
        allowModules: diProcessModules.map((p) => p.name),
        allowTransports: true,
      }),
    },
  },
  {
    files: ["units/case-processing/**"],
    rules: { "no-restricted-imports": caseProcessingImports() },
  },
  {
    files: ["units/case-processing/store/pg/**"],
    rules: { "no-restricted-imports": caseProcessingImports({ allowPg: true }) },
  },
  {
    // The worker is the one place the cp_job client is built and used (security-design section 1).
    files: ["units/case-processing/worker/**"],
    rules: { "no-restricted-imports": caseProcessingImports({ allowJobClient: true }) },
  },
  {
    files: ["units/session-privacy/**"],
    rules: { "no-restricted-imports": sessionPrivacyImports() },
  },
  {
    files: ["units/session-privacy/store/pg/**"],
    rules: { "no-restricted-imports": sessionPrivacyImports({ allowPg: true }) },
  },
  {
    // The sweep is the one place in the unit the session_privacy_worker client is used (NFR7.2).
    files: ["units/session-privacy/sweep/**"],
    rules: { "no-restricted-imports": sessionPrivacyImports({ allowWorkerClient: true }) },
  },
  {
    files: ["scripts/session-privacy/**"],
    rules: { "no-restricted-imports": sessionPrivacyScripts() },
  },
  {
    // The two operator commands run on the worker host with the worker credential (NFR7.10).
    files: [
      "scripts/session-privacy/stuck-endings.ts",
      "scripts/session-privacy/continue-endings.ts",
    ],
    rules: { "no-restricted-imports": sessionPrivacyScripts({ allowWorkerClient: true }) },
  },
  {
    // The app's bundle never includes the worker entry point (cicd-pipeline stage 3) or the cp_job
    // client (security-design section 1), nor session-privacy's sweep, its worker client or its
    // operator commands (session-privacy logical-components section 4). Later blocks for parts of
    // the app (internal-ui) keep their own, stricter rule.
    files: ["app/**", "contracts/standins/**"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          paths: [pinoRestriction, cryptoRandomRestriction, cryptoRandomRestrictionBare],
          patterns: [cpWorkerMain, cpJobClientFromApp, ...spFromApp],
        },
      ],
    },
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
  {
    files: ["contracts/shared/**"],
    rules: { "no-restricted-imports": contractsSharedImports },
  },
  {
    // internal-ui (security-design section 15): no raw HTML anywhere in the unit, its pages or the
    // copied design-system parts (NFR7.7).
    files: [...INTERNAL_UI_FILES, "components/ui/**"],
    ignores: INTERNAL_UI_IGNORES,
    rules: { "react/no-danger": "error" },
  },
  {
    files: INTERNAL_UI_FILES,
    ignores: INTERNAL_UI_IGNORES,
    rules: {
      "no-restricted-imports": internalUiImports(),
      "no-console": "error",
      ...Object.fromEntries(
        storageGlobals(ALL_STORAGE).map(([rule, ...options]) => [rule, options]),
      ),
    },
  },
  {
    files: ["units/internal-ui/access/**"],
    rules: { "no-restricted-imports": internalUiImports({ allowContainer: true }) },
  },
  {
    // The one module that keeps step-up fields, in this tab's session storage only (NFR7.5).
    files: ["units/internal-ui/stepup/stepUpStore.ts"],
    rules: Object.fromEntries(
      storageGlobals(ALL_STORAGE.filter((name) => name !== "sessionStorage")).map(
        ([rule, ...options]) => [rule, options],
      ),
    ),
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
    "renderer/dist/**",
  ]),
]);

export default eslintConfig;

import "server-only";
import type { ErrorCode, Result } from "@/contracts/types/errors";
import type { SessionId } from "@/contracts/types/ids";
import type {
  BillAnalysis,
  DocumentIntake,
  FindingClassifier,
  FindingsReport,
  PinnedSnapshot,
} from "@/contracts/types/interfaces/units";
import type { BillStage, RuleSnapshot } from "@/contracts/types/shapes";
import type {
  BetaConsentLookup,
  BetaHandoverSink,
  BillReaderAdapter,
  ScheduledJob,
  SessionDataOwner,
  SessionLiveness,
} from "@/contracts/types/interfaces/c6";
import {
  isAdapterAllowed,
  readRuntimeConfig,
  type ConfigEnv,
  type RuntimeConfig,
} from "@/contracts/server/config/runtimeConfig";
import {
  processSingleton,
  resetProcessSingleton,
} from "@/contracts/server/config/processSingleton";
import type { DeletionOwner } from "@/contracts/server/registry/sessionKeyed";
import { checkWiring } from "@/contracts/server/registry/wiring";
import type { RetryPolicy } from "@/contracts/server/retry/policies";
import { LateWriteGuard } from "@/contracts/server/guard/lateWriteGuard";
import { TempFileStore } from "@/contracts/server/store/tempFileStore";
import { PROBE_TOKEN_PATTERN } from "@/contracts/server/routes/probe";
import { fail, ok } from "@/contracts/server/errors/result";
import { bindFindingClassifier } from "@/contracts/standins/findingClassifier";
import { STUB_RULE_SNAPSHOT } from "@/contracts/standins/stubSnapshot";
import {
  createSessionPrivacy,
  readSessionPrivacyConfig,
  sessionStoreFor,
  type SessionPrivacyService,
  type SessionPrivacyUnit,
} from "@/units/session-privacy";
import { sessionPrivacySettings, type TimeScale } from "@/units/session-privacy/settings";
import type { StoreFault } from "@/units/session-privacy/store/store";
import { isKnownTextVersion } from "@/text/catalogue";
import {
  createBillAnalysis,
  parseLabelledBill,
  type BillAnalysisUnit,
} from "@/units/bill-analysis";
import {
  createFeedbackInsights,
  createFeedbackRateLimiter,
  InMemoryRecordStore,
  registerFeedbackInsightsLabels,
  systemClock,
  type FeedbackInsightsUnit,
  type FeedbackRateLimiter,
} from "@/units/feedback-insights";
import { createRulesAccess, type RulesAccessUnit } from "@/units/rules-access";
import {
  createCaseProcessing,
  readCaseProcessingConfig,
  type CaseProcessingUnit,
  type ProcessingUnits,
  type RulesPort,
} from "@/units/case-processing";
import {
  BETA_OFF,
  checkLaunchBeta,
  createDocumentIntake,
  readIntakeWiring,
  type BetaWiring,
  type DocumentIntakeUnit,
  type RateCounter,
  type IntakeProfileOptions,
  type IntakeWiring,
} from "@/units/document-intake";
import {
  ChildProcessTransport,
  createTestSetQuality,
  defaultChildTransportOptions,
  HEALTH_PROBE_KEY,
  InMemoryObjectStore,
  InMemoryTestSetStore,
  readTestSetConfig,
  RendererPool,
  type TestSetAccess,
  type TestSetQualityDeps,
  type TestSetQualityUnit,
} from "@/units/test-set-quality";
import type { TestSetEnv } from "@/units/test-set-quality/config";
import { CHECK_DECLARATIONS } from "@/contracts/server/declarations/checkDeclarations";
import {
  createFindingsReport,
  InMemoryReportStore,
  registerFindingsReportLabels,
  type FindingsReportUnit,
} from "@/units/findings-report";
import { InMemoryRulesAccessStore } from "@/units/rules-access/store/memoryStore";
import { readFeedbackSessionConfig } from "@/units/feedback-insights/session/sessionStoreConfig";
import { feedbackSessionStore } from "@/units/feedback-insights/session/sessionFeedbackStore";
import { readStaffAuthSettings } from "@/units/rules-access/auth/config";
import { InternalAccess, type ProviderFetch } from "@/units/rules-access/auth/internalAccess";
import { readSkeletonAccounts } from "@/units/rules-access/setup/skeletonAccounts";
import { InMemoryAccessStore } from "@/units/rules-access/store/memoryAccessStore";
import { loadApprovedReaders } from "@/units/bill-analysis/reading/approvedReaders";
import { ReaderGateway, type ReaderEngine } from "@/units/bill-analysis/reading/gateway";
import { ReaderPool } from "@/units/bill-analysis/reading/pool";
import { RecordedOutputAdapter } from "@/units/bill-analysis/reading/recordedOutputAdapter";
import { readerTierFor } from "@/units/bill-analysis/reading/tiers";
import { InMemoryBillAnalysisStore } from "@/units/bill-analysis/store/inMemoryStore";
import { registerBillAnalysisLabels } from "@/units/bill-analysis/telemetry/labels";
import { IdentifierVault } from "@/units/bill-analysis/vault/identifierVault";
import { KeyRing } from "@/units/bill-analysis/vault/keyRing";
import { InMemorySecretStore, throwawayKeys } from "@/units/bill-analysis/vault/secretStore";

/**
 * Every part the skeleton wires, sharing one process (functional-spec.md section 7): the
 * stand-ins and the real bill-analysis (U4), findings-report (U6), feedback-insights (U7) and
 * rules-access (U9) units.
 */
export interface StandInContainer {
  readonly config: RuntimeConfig;
  /** The bill-reader adapter case-processing passes to `readPage`: the unit's reader gateway. */
  readonly adapter: BillReaderAdapter;
  readonly tempFiles: TempFileStore;
  /** C7: the real session-privacy unit's facade (code-generation Step 25; Q3 A). */
  readonly sessionPrivacy: SessionPrivacyService;
  /** The composed session-privacy unit: its store, runner and lookups (tests, routes). */
  readonly sessionPrivacyUnit: SessionPrivacyUnit;
  /**
   * C8: the document-intake unit in its dev and E2E profile (in-memory stores, child-process
   * renderer), the default since code-generation Step 50.
   */
  readonly documentIntake: DocumentIntake;
  /** The composed document-intake unit: its clean-up job, deps and probe token (tests, routes). */
  readonly intakeUnit: DocumentIntakeUnit;
  /** The probe session's secret (DOCUMENT_INTAKE_PROBE_TOKEN, R-06); none answers NOT_FOUND. */
  readonly intakeProbeToken?: string;
  /** The upload routes' per-session rate count, 300 a minute (document-intake NFR7.4, LC-2). */
  readonly intakeRateCounter: RateCounter;
  readonly billAnalysis: BillAnalysisUnit;
  /** The real rules-access unit over an in-memory library (synthetic data only until a store is chosen). */
  readonly rulesAccess: RulesAccessUnit;
  /**
   * The real case-processing unit (U5) on its in-memory store, with the worker inside the app
   * process (code-generation Step 26): C9 plus the route boundary's rate count, the scheduled-job
   * runner and the test hooks `jobSettled` and `jobRules`.
   */
  readonly caseProcessing: CaseProcessingUnit;
  /** The real findings-report unit over an in-memory report store (synthetic data only). */
  readonly findingsReport: FindingsReportUnit;
  /** The finding classifier, bound at its composition point (CN-22, R-17). */
  readonly findingClassifier: FindingClassifier;
  /** The real feedback-insights unit over in-memory stores (synthetic data only until a store is chosen). */
  readonly feedbackInsights: FeedbackInsightsUnit;
  /** The feedback routes' rate limit, on feedback-insights's guarded session store (NFR7.5; CN-37). */
  readonly feedbackRateLimiter: FeedbackRateLimiter;
  /**
   * The real test-set-quality unit (U10) over in-memory stores and file area, with the sandboxed
   * renderer as a child process (synthetic data only until hosting is chosen; code-generation Q12).
   */
  readonly testSetQuality: TestSetQualityUnit;
  /** The owners session-privacy deletes through, as wired (after any test wrapping). */
  readonly owners: Readonly<Record<DeletionOwner, SessionDataOwner>>;
  /**
   * What case-processing's jobs call, as wired here: the separate worker's stand-in composition
   * (`contracts/standins/workerComposition.ts`; case-processing code-generation Step 38).
   */
  readonly processingUnits: ProcessingUnits;
  /** Every unit's scheduled jobs, as registered on `caseProcessing.runner` (W11 step 1). */
  readonly scheduledJobs: readonly ScheduledJob[];
  /** Ends the reader processes, if any, and stops the in-app worker (tests and shutdown). */
  shutdown(): void;
}

/** Replacements tests may pass; the skeleton build passes none. */
export interface ContainerOverrides {
  /** Replaces the recorded-output adapter behind the reader gateway (code-test tier only). */
  readonly adapter?: BillReaderAdapter;
  /** The reader program in the `reader-test` profile, for example `["node", "reader/src/main.ts"]`. */
  readonly readerCommand?: readonly string[];
  readonly betaEnabled?: boolean;
  /**
   * document-intake's beta hand-over (Step 56): the sink, else test-set-quality's own
   * `acceptBetaOriginal`. The consent comes from session-privacy's `betaConsentFor` (W17). Wired
   * only when the beta is on.
   */
  readonly betaSink?: BetaHandoverSink;
  /** Test hook: the session store answers the code this returns for an operation, applying nothing. */
  readonly sessionStoreFault?: StoreFault;
  /** session-privacy's time scale in the `test` profile (tests; otherwise its configured scale). */
  readonly sessionPrivacyTimeScale?: TimeScale;
  readonly readerPolicy?: RetryPolicy;
  /** The snapshot case-processing pins (tests run the real checks with the fixture snapshot). */
  readonly snapshot?: RuleSnapshot;
  /**
   * Makes case-processing pin from the real rules-access unit instead of the stub snapshot (the
   * library must hold a launch load first, or every job fails with a retry, BR5.5).
   */
  readonly pinFromRulesAccess?: boolean | { pinSnapshot(): Promise<Result<PinnedSnapshot>> };
  /** The bill stage case-processing passes to `buildBillModel` (tests). */
  readonly billStageFor?: (sessionId: SessionId) => BillStage | undefined;
  /** Wraps an owner as session-privacy sees it, for example to make its first delete fail. */
  readonly wrapOwner?: (unit: DeletionOwner, owner: SessionDataOwner) => SessionDataOwner;
  /** The staff sign-in settings' environment (STAFF_*, SKELETON_STAFF_ACCOUNTS); default `process.env`. */
  readonly staffEnv?: ConfigEnv;
  /** Routes staff provider calls to the in-process fake provider (tests). */
  readonly staffFetch?: ProviderFetch;
  /** The clock of internal access (tests). */
  readonly staffNow?: () => Date;
  /** Makes feedback-insights's session and record stores fail with the code it answers (NFR1.3 tests). */
  readonly feedbackStoreFault?: (operation: string) => ErrorCode | undefined;
  /** Slows each call of feedback-insights's session store until it settles (route load test). */
  readonly feedbackStoreDelay?: (operation: string) => Promise<void>;
  /** Replaces test-set-quality's parts (tests): its store, file area or renderer. */
  readonly testSet?: Partial<Pick<TestSetQualityDeps, "store" | "files" | "usage" | "renderer">>;
  /** The test-set environment (TEST_SET_*); default `process.env`. */
  readonly testSetEnv?: TestSetEnv;
  /**
   * Which C8 is wired; default DOCUMENT_INTAKE_WIRING from `process.env` (Steps 18, 50 and 64).
   * Only `unit` exists since the stand-in was deleted in Step 64.
   */
  readonly intakeWiring?: IntakeWiring;
  /** The probe token (R-06); default DOCUMENT_INTAKE_PROBE_TOKEN from `process.env`. */
  readonly intakeProbeToken?: string;
  /** Replaces parts of document-intake's dev profile (tests): stores, permits, renderer. */
  readonly intake?: IntakeProfileOptions;
  /** Replaces the upload routes' rate count (tests). */
  readonly intakeRateCounter?: RateCounter;
}

/** Why the container refused to start; start-up failures are fatal. */
export class StartupRefused extends Error {}

/**
 * The probe token (R-06): the override, else DOCUMENT_INTAKE_PROBE_TOKEN, checked by
 * document-intake's config reader. A bad value refuses start-up, naming only the variable.
 */
function intakeProbeTokenFor(overrides: ContainerOverrides): string | undefined {
  if (overrides.intakeProbeToken !== undefined) return overrides.intakeProbeToken;
  const raw = process.env.DOCUMENT_INTAKE_PROBE_TOKEN;
  if (raw === undefined || raw === "") return undefined;
  if (!PROBE_TOKEN_PATTERN.test(raw)) {
    throw new StartupRefused(
      "document-intake configuration refused: DOCUMENT_INTAKE_PROBE_TOKEN is not in the expected form",
    );
  }
  return raw;
}

/** The C8 wiring: the override, else DOCUMENT_INTAKE_WIRING (read by document-intake's config). */
function intakeWiringFor(overrides: ContainerOverrides): IntakeWiring {
  if (overrides.intakeWiring) return overrides.intakeWiring;
  const read = readIntakeWiring(process.env);
  if (!read.ok)
    throw new StartupRefused(`document-intake configuration refused: ${read.error.reason}`);
  return read.value;
}

/**
 * The reader engine behind the gateway: the recorded-output adapter in the code-test tier, the
 * reader pool over the self-hosted reader in the reader-test tier (change note CN-10).
 */
function readerEngine(config: RuntimeConfig, overrides: ContainerOverrides): ReaderEngine {
  if (config.profile !== "reader-test") return overrides.adapter ?? new RecordedOutputAdapter();
  const [command, ...args] = overrides.readerCommand ?? [];
  if (!command) throw new StartupRefused("the reader-test profile needs READER_COMMAND (CN-10)");
  const pool = new ReaderPool({ command, args, name: "pdfjs-text+tesseract-js" });
  void pool.start(); // pages wait for the start; an unhealthy pool answers SERVICE_UNAVAILABLE
  return pool;
}

/**
 * Internal access for the skeleton (rules-access Bolt 12): an in-memory access store, the staff
 * sign-in settings from the environment (no provider configured means no one can sign in), and the
 * synthetic accounts of SKELETON_STAFF_ACCOUNTS for the end-to-end tests.
 */
function internalAccess(config: RuntimeConfig, overrides: ContainerOverrides): InternalAccess {
  const env = overrides.staffEnv ?? process.env;
  const settings = readStaffAuthSettings(env, config.profile, config.siteOrigin);
  if (!settings.ok) throw new StartupRefused(`staff sign-in refused: ${settings.error.reason}`);
  const now = overrides.staffNow;
  const store = new InMemoryAccessStore(now);
  const accounts = readSkeletonAccounts(
    env.SKELETON_STAFF_ACCOUNTS,
    config.profile,
    settings.value.oidc?.issuer.href.replace(/\/$/, ""),
  );
  if (!accounts.ok) throw new StartupRefused(`staff accounts refused: ${accounts.error.reason}`);
  for (const account of accounts.value) {
    if (!store.seedAccount(account)) throw new StartupRefused("staff accounts repeat a subject");
  }
  return new InternalAccess({
    store,
    settings: settings.value,
    ...(now ? { now } : {}),
    ...(overrides.staffFetch ? { fetch: overrides.staffFetch } : {}),
  });
}

/**
 * test-set-quality for the skeleton (code-generation Step 22): in-memory store and file area (the
 * `health/probe` object put in place as provisioning would), the renderer as a child process started
 * on first use, bill-analysis's strict LabelledBill check (Q7) and the declared checks. Its access
 * to rules-access is the unit itself: `authorize` with step-up and `checkAccess` (CN-TQ5),
 * `promotionBasis` and `setCheckLive` (security-design sections 2 and 8).
 */
function testSetQualityFor(
  rulesAccess: RulesAccessUnit,
  overrides: ContainerOverrides,
  betaEnabled: boolean,
  ratings: NonNullable<TestSetQualityDeps["ratings"]>,
): TestSetQualityUnit {
  const config = readTestSetConfig(overrides.testSetEnv ?? process.env);
  if (!config.ok)
    throw new StartupRefused(`test-set configuration refused: ${config.error.reason}`);
  const files = overrides.testSet?.files ?? new InMemoryObjectStore();
  if (!overrides.testSet?.files) {
    // A few fixed bytes, no data, put in place as the provisioning step would (security-design 1).
    if (files instanceof InMemoryObjectStore)
      files.seed(HEALTH_PROBE_KEY, Uint8Array.of(0x6f, 0x6b));
  }
  // rules-access's own authorize (with step-up, CN-TQ5), checkAccess, promotionBasis and
  // setCheckLive (security-design sections 2 and 8).
  const access: TestSetAccess = rulesAccess;
  return createTestSetQuality({
    store: overrides.testSet?.store ?? new InMemoryTestSetStore(),
    files,
    ...(overrides.testSet?.usage
      ? { usage: overrides.testSet.usage }
      : files instanceof InMemoryObjectStore
        ? { usage: files }
        : {}),
    ...(config.value.quotas.pagesBytes !== undefined ||
    config.value.quotas.workingBytes !== undefined
      ? {
          quotas: {
            ...(config.value.quotas.pagesBytes !== undefined
              ? { pages: config.value.quotas.pagesBytes }
              : {}),
            ...(config.value.quotas.workingBytes !== undefined
              ? { working: config.value.quotas.workingBytes }
              : {}),
          },
        }
      : {}),
    renderer:
      overrides.testSet?.renderer ??
      new RendererPool({ transport: new ChildProcessTransport(defaultChildTransportOptions()) }),
    access,
    validateLabelledBill: parseLabelledBill,
    declaredChecks: new Set(CHECK_DECLARATIONS.map((d) => d.checkId)),
    ...(config.value.storeClosed ? { storeClosed: true } : {}),
    ...(process.env.NODE_ENV ? { nodeEnv: process.env.NODE_ENV } : {}),
    betaEnabled,
    // feedback-insights' groupedRatings (C12), bound lazily: that unit is built after this one.
    ratings,
  });
}

/**
 * The rules case-processing pins (C13): the real rules-access unit when `pinFromRulesAccess` asks
 * for it (an empty library then fails every job with a retry, BR5.5), otherwise a fixed snapshot,
 * the deep-frozen stub `stand-in-0` or the one a test passes, answered for its own label only.
 */
function rulesFor(rulesAccess: RulesAccessUnit, overrides: ContainerOverrides): RulesPort {
  const pinner =
    overrides.pinFromRulesAccess === true ? rulesAccess : overrides.pinFromRulesAccess || undefined;
  if (pinner) {
    return {
      pinSnapshot: () => pinner.pinSnapshot(),
      snapshotAt: (input) => rulesAccess.snapshotAt(input),
    };
  }
  const fixed = overrides.snapshot ?? STUB_RULE_SNAPSHOT;
  return {
    pinSnapshot: async () => ok({ snapshot: fixed, usedFallback: false }),
    snapshotAt: async (input) =>
      input.ruleLibraryVersion === fixed.ruleLibraryVersion
        ? ok(fixed)
        : fail("NOT_FOUND", "no such rule library version"),
  };
}

/**
 * Wires bill-analysis, findings-report, feedback-insights, rules-access and the stand-ins and checks at start-up (fails fast): no stand-in is
 * wired in the launch profile (BR10.6); the reader gateway's readers are on the profile's
 * allow-list and approved for its tier (BR9.4, NFR19.1); a current identifier key is held
 * (bill-analysis NFR7.2); every registry owner is wired and declares exactly its registry entries
 * (BR5.3, BR5.8). The scheduled jobs, test-set-quality's five among them, are registered with
 * the worker (D-CD9).
 */
export function createContainer(
  config: RuntimeConfig,
  overrides: ContainerOverrides = {},
): StandInContainer {
  if (config.profile === "launch") {
    throw new StartupRefused("no stand-in may be wired in the launch profile (BR10.6)");
  }
  const engine = readerEngine(config, overrides);
  if (!isAdapterAllowed(config.profile, engine.name)) {
    throw new StartupRefused("bill-reader adapter is not on the allow-list (BR9.4)");
  }
  const approved = loadApprovedReaders();
  const tier = readerTierFor(config.profile);
  if (!approved.ok || !tier.ok) throw new StartupRefused("reader configuration refused");
  const gateway = ReaderGateway.create({
    tier: tier.value,
    approved: approved.value,
    readers: engine.name.split("+"),
    engine,
    retryPolicy: overrides.readerPolicy,
  });
  if (!gateway.ok) throw new StartupRefused(`reader gateway refused: ${gateway.error.reason}`);
  registerBillAnalysisLabels(approved.value);
  registerFindingsReportLabels();
  registerFeedbackInsightsLabels();
  const store = new InMemoryBillAnalysisStore();
  // A throwaway key generated now: the skeleton and the tests handle synthetic bills only.
  const keys = throwawayKeys();
  const ring = KeyRing.fromKeys(keys, { secretStore: new InMemorySecretStore(keys), usage: store });
  if (!ring.ok) throw new StartupRefused("no current identifier key (NFR7.2)");
  const adapter: BillReaderAdapter = gateway.value;
  const tempFiles = new TempFileStore(config.tmpRoot);
  const rulesAccess = createRulesAccess({
    store: new InMemoryRulesAccessStore(),
    access: internalAccess(config, overrides),
  });
  const betaEnabled = overrides.betaEnabled ?? config.betaEnabled;
  // The dashboard's ratings source (BR9.5), set once feedback-insights exists below.
  const ratingsSource: { groupedRatings?: TestSetQualityDeps["ratings"] } = {};
  const testSetQuality = testSetQualityFor(rulesAccess, overrides, betaEnabled, () =>
    ratingsSource.groupedRatings
      ? ratingsSource.groupedRatings()
      : Promise.resolve(fail("SERVICE_UNAVAILABLE", "ratings are not wired yet")),
  );
  // C8 is the document-intake unit (code-generation Steps 50 and 64). Its beta hand-over (Step 56)
  // goes to test-set-quality's sink, with consent from session-privacy's `betaConsentFor` (W17);
  // its clean-up job asks session-privacy's `isLive` (W16). Both are read through `sessionPrivacyRef`,
  // set once the unit is built below; until then `isLive` answers `unavailable`, so nothing is
  // deleted by mistake.
  intakeWiringFor(overrides);
  const sessionPrivacyRef: { unit?: SessionPrivacyUnit } = {};
  const liveness: SessionLiveness = {
    isLive: (sessionId) =>
      sessionPrivacyRef.unit
        ? sessionPrivacyRef.unit.liveness.isLive(sessionId)
        : Promise.resolve(ok("unavailable")),
  };
  const betaConsent: BetaConsentLookup = {
    betaConsentFor: (sessionId) =>
      sessionPrivacyRef.unit
        ? sessionPrivacyRef.unit.betaConsent.betaConsentFor(sessionId)
        : Promise.resolve(fail("SERVICE_UNAVAILABLE", "session-privacy is not wired yet")),
  };
  const intakeBeta: BetaWiring = betaEnabled
    ? { enabled: true, sink: overrides.betaSink ?? testSetQuality, consent: betaConsent }
    : BETA_OFF;
  const launchBeta = checkLaunchBeta(config.profile, intakeBeta);
  if (!launchBeta.ok)
    throw new StartupRefused(`document-intake refused: ${launchBeta.error.reason}`);
  const intakeUnit = createDocumentIntake({
    beta: intakeBeta,
    liveness,
    ...overrides.intake,
  });
  const documentIntake: DocumentIntake = intakeUnit.service;
  const billAnalysis = createBillAnalysis({
    store,
    vault: new IdentifierVault(ring.value),
    gateway: gateway.value,
  });
  const findingsReport = createFindingsReport({
    store: new InMemoryReportStore(),
    rulesAccess: {
      // A snapshot case-processing pins without this container's library (the stub `stand-in-0`,
      // or one a test passes) has no library version behind it here, so its timelines are the
      // snapshot's own (none for the stub: the ladder shows the fallback text, BR13.1). Every
      // other version is read from the real rules-access unit (C13).
      grievanceTimelines: async (input) => {
        const fixed = overrides.snapshot ?? STUB_RULE_SNAPSHOT;
        if (input.ruleLibraryVersion !== fixed.ruleLibraryVersion)
          return rulesAccess.grievanceTimelines(input);
        const items = fixed.referenceItems as {
          grievanceTimelines?: readonly { step: string; days: number }[];
        };
        return ok(items.grievanceTimelines ?? []);
      },
    },
  });
  const findingClassifier = bindFindingClassifier();
  // feedback-insights sees bill-analysis and findings-report only through their C10 and C11 types.
  // feedback-insights' guarded store by profile: in memory here (Q3 A; session-privacy Step 19).
  const feedbackSessionConfig = readFeedbackSessionConfig(process.env, config.profile, "app");
  if (!feedbackSessionConfig.ok) {
    throw new StartupRefused(`feedback-insights refused: ${feedbackSessionConfig.error.reason}`);
  }
  const feedbackSessionMade = feedbackSessionStore({
    config: feedbackSessionConfig.value,
    clock: systemClock,
    ...(overrides.feedbackStoreFault ? { fault: overrides.feedbackStoreFault } : {}),
    ...(overrides.feedbackStoreDelay ? { delay: overrides.feedbackStoreDelay } : {}),
  });
  if (!feedbackSessionMade.ok) {
    throw new StartupRefused(`feedback-insights refused: ${feedbackSessionMade.error.reason}`);
  }
  const feedbackSessionStoreMade = feedbackSessionMade.value;
  const caseReader: BillAnalysis = billAnalysis;
  const findingsReader: FindingsReport = findingsReport;
  const feedbackInsights = createFeedbackInsights({
    sessionStore: feedbackSessionStoreMade,
    guard: new LateWriteGuard(),
    records: new InMemoryRecordStore({ clock: systemClock, fault: overrides.feedbackStoreFault }),
    caseReader,
    findingsReader,
    clock: systemClock,
  });
  ratingsSource.groupedRatings = () => feedbackInsights.groupedRatings();
  const feedbackRateLimiter = createFeedbackRateLimiter({
    sessionStore: feedbackSessionStoreMade,
    clock: systemClock,
  });
  const processing = readCaseProcessingConfig(process.env, config.profile);
  if (!processing.ok)
    throw new StartupRefused(`case-processing configuration refused: ${processing.error.reason}`);
  const processingUnits: ProcessingUnits = {
    intake: documentIntake,
    analysis: billAnalysis,
    findings: findingsReport,
    rules: rulesFor(rulesAccess, overrides),
    adapter,
    ...(overrides.billStageFor ? { billStageFor: overrides.billStageFor } : {}),
  };
  const caseProcessing = createCaseProcessing({
    profile: config.profile,
    settings: processing.value.settings,
    units: processingUnits,
  });
  // The app process flushes its call counts on the host's stop signal (Step 45; R-16 via Q4 A). Not
  // under Jest, where many containers are built in one process and none receives SIGTERM.
  const removeSigtermFlush =
    process.env.JEST_WORKER_ID === undefined
      ? caseProcessing.callCounts.flushOnSigterm(process)
      : undefined;
  const wrap = overrides.wrapOwner ?? ((_unit: DeletionOwner, owner: SessionDataOwner) => owner);
  const owners: Record<DeletionOwner, SessionDataOwner> = {
    "document-intake": wrap("document-intake", documentIntake),
    "bill-analysis": wrap("bill-analysis", billAnalysis),
    "case-processing": wrap("case-processing", caseProcessing),
    "findings-report": wrap("findings-report", findingsReport),
    "feedback-insights": wrap("feedback-insights", feedbackInsights),
  };
  const wiring = checkWiring(owners);
  if (!wiring.ok)
    throw new StartupRefused(
      `session data owners are not wired correctly (BR5.8): ${wiring.error.reason}`,
    );
  // C7 is the session-privacy unit (code-generation Step 25; Q3 A): the in-memory session store in
  // this container's profiles (`test`, `skeleton`, `reader-test`); `launch` never reaches here.
  const sessionConfig = readSessionPrivacyConfig(process.env, config.profile, "app");
  if (!sessionConfig.ok) {
    throw new StartupRefused(`session-privacy refused: ${sessionConfig.error.reason}`);
  }
  const sessionPrivacyConfig = {
    ...sessionConfig.value,
    betaEnabled,
    ...(config.profile === "test" && overrides.sessionPrivacyTimeScale !== undefined
      ? { timeScale: overrides.sessionPrivacyTimeScale }
      : {}),
  };
  const sessionStore = sessionStoreFor(sessionPrivacyConfig, {
    clock: systemClock,
    settings: sessionPrivacySettings(sessionPrivacyConfig.timeScale),
    ...(overrides.sessionStoreFault ? { fault: overrides.sessionStoreFault } : {}),
  });
  if (!sessionStore.ok) {
    throw new StartupRefused(`session-privacy refused: ${sessionStore.error.reason}`);
  }
  const sessionPrivacyUnit = createSessionPrivacy({
    config: sessionPrivacyConfig,
    peers: { caseProcessing, feedbackInsights, owners },
    isKnownText: isKnownTextVersion,
    store: sessionStore.value,
    clock: systemClock,
  });
  sessionPrivacyRef.unit = sessionPrivacyUnit;
  const sessionPrivacy = sessionPrivacyUnit.service;
  const probeToken = intakeProbeTokenFor(overrides);
  // session-privacy's idle sweep (its code-generation Step 33; W10) comes first, as C7's
  // `idleSweep`: in these profiles it runs on the in-memory session store with no owner schema.
  const scheduledJobs: readonly ScheduledJob[] = [
    sessionPrivacy.idleSweep,
    feedbackInsights.deletionJob,
    rulesAccess.access.relay,
    rulesAccess.access.retention,
    // test-set-quality's quarantine sweep, withdrawal retry, render job, promotion settle and
    // export claim (Steps 34, 48 and 50).
    ...testSetQuality.jobs,
    // document-intake's clean-up job (Step 57, Q11): in the separate worker from Bolt 31 too.
    intakeUnit.sweep.job(),
  ];
  for (const job of scheduledJobs) {
    const registered = caseProcessing.runner.register(job);
    if (!registered.ok) throw new StartupRefused("scheduled job could not be registered (BR6.1)");
  }
  return {
    config,
    adapter,
    tempFiles,
    sessionPrivacy,
    sessionPrivacyUnit,
    documentIntake,
    intakeUnit,
    ...(probeToken !== undefined ? { intakeProbeToken: probeToken } : {}),
    intakeRateCounter: overrides.intakeRateCounter ?? intakeUnit.rateCounter,
    billAnalysis,
    rulesAccess,
    caseProcessing,
    findingsReport,
    findingClassifier,
    feedbackInsights,
    feedbackRateLimiter,
    testSetQuality,
    owners,
    processingUnits,
    scheduledJobs,
    shutdown: () => {
      if (engine instanceof ReaderPool) engine.stop();
      removeSigtermFlush?.();
      void caseProcessing.shutdown();
    },
  };
}

const CONTAINER_KEY = "stand-in-container";

/** `READER_COMMAND`: the reader program as a JSON list of strings (reader-test profile only). */
export function readReaderCommand(raw: string | undefined): readonly string[] | undefined {
  if (!raw) return undefined;
  try {
    const parsed: unknown = JSON.parse(raw);
    const isList =
      Array.isArray(parsed) && parsed.length > 0 && parsed.every((p) => typeof p === "string");
    return isList ? (parsed as string[]) : undefined;
  } catch {
    return undefined;
  }
}

/**
 * The process-wide container, created on first use from the environment (APP_BUILD_PROFILE,
 * SITE_ORIGIN, SKELETON_TMP_DIR, and READER_COMMAND in the reader-test profile). Every route
 * handler in the process sees the same one.
 */
export function getContainer(): StandInContainer {
  return processSingleton(CONTAINER_KEY, () => {
    const config = readRuntimeConfig(process.env);
    if (!config.ok) throw new StartupRefused(`configuration refused: ${config.error.reason}`);
    return createContainer(config.value, {
      readerCommand: readReaderCommand(process.env.READER_COMMAND),
    });
  });
}

/** Drops the process-wide container so the next `getContainer` builds a fresh one (tests). */
export function resetContainer(): void {
  resetProcessSingleton(CONTAINER_KEY);
}

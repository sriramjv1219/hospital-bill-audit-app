import "server-only";
import type { BetaConsentId, SessionId } from "@/contracts/types/ids";
import type {
  BetaHandoverSink,
  BillReaderAdapter,
  SessionDataOwner,
} from "@/contracts/types/interfaces/c6";
import {
  isAdapterAllowed,
  readRuntimeConfig,
  type RuntimeConfig,
} from "@/contracts/server/config/runtimeConfig";
import {
  processSingleton,
  resetProcessSingleton,
} from "@/contracts/server/config/processSingleton";
import type { DeletionOwner } from "@/contracts/server/registry/sessionKeyed";
import { checkWiring } from "@/contracts/server/registry/wiring";
import type { RetryPolicy } from "@/contracts/server/retry/policies";
import { TempFileStore } from "@/contracts/server/store/tempFileStore";
import { BillAnalysisStandIn } from "@/contracts/standins/billAnalysis";
import { CaseProcessingStandIn } from "@/contracts/standins/caseProcessing";
import { DocumentIntakeStandIn } from "@/contracts/standins/documentIntake";
import { FeedbackInsightsStandIn } from "@/contracts/standins/feedbackInsights";
import { FindingsReportStandIn } from "@/contracts/standins/findingsReport";
import { RecordedOutputAdapter } from "@/contracts/standins/recordedOutputAdapter";
import { SessionPrivacyStandIn } from "@/contracts/standins/sessionPrivacy";

/** Every stand-in the skeleton wires, sharing one process (functional-spec.md section 7). */
export interface StandInContainer {
  readonly config: RuntimeConfig;
  readonly adapter: BillReaderAdapter;
  readonly tempFiles: TempFileStore;
  readonly sessionPrivacy: SessionPrivacyStandIn;
  readonly documentIntake: DocumentIntakeStandIn;
  readonly billAnalysis: BillAnalysisStandIn;
  readonly caseProcessing: CaseProcessingStandIn;
  readonly findingsReport: FindingsReportStandIn;
  readonly feedbackInsights: FeedbackInsightsStandIn;
  /** The owners session-privacy deletes through, as wired (after any test wrapping). */
  readonly owners: Readonly<Record<DeletionOwner, SessionDataOwner>>;
}

/** Replacements tests may pass; the skeleton build passes none. */
export interface ContainerOverrides {
  readonly adapter?: BillReaderAdapter;
  readonly betaEnabled?: boolean;
  readonly betaSink?: BetaHandoverSink;
  readonly betaConsentFor?: (sessionId: SessionId) => BetaConsentId | undefined;
  readonly ownerDeletionPolicy?: RetryPolicy;
  readonly readerPolicy?: RetryPolicy;
  /** Wraps an owner as session-privacy sees it, for example to make its first delete fail. */
  readonly wrapOwner?: (unit: DeletionOwner, owner: SessionDataOwner) => SessionDataOwner;
}

/** Why the container refused to start; start-up failures are fatal. */
export class StartupRefused extends Error {}

/**
 * Wires the seven stand-ins and checks at start-up (fails fast): no stand-in is wired in
 * the launch profile (BR10.6); the bill-reader adapter is on the profile's allow-list
 * (BR9.4, NFR19.1); every registry owner is wired and declares exactly its registry
 * entries (BR5.3, BR5.8). The two scheduled jobs are registered with the worker (D-CD9).
 */
export function createContainer(
  config: RuntimeConfig,
  overrides: ContainerOverrides = {},
): StandInContainer {
  if (config.profile === "launch") {
    throw new StartupRefused("no stand-in may be wired in the launch profile (BR10.6)");
  }
  const adapter = overrides.adapter ?? new RecordedOutputAdapter();
  if (!isAdapterAllowed(config.profile, adapter.name)) {
    throw new StartupRefused("bill-reader adapter is not on the allow-list (BR9.4)");
  }
  const tempFiles = new TempFileStore(config.tmpRoot);
  const documentIntake = new DocumentIntakeStandIn({
    tempFiles,
    betaEnabled: overrides.betaEnabled ?? config.betaEnabled,
    betaSink: overrides.betaSink,
    betaConsentFor: overrides.betaConsentFor,
  });
  const billAnalysis = new BillAnalysisStandIn({ readerPolicy: overrides.readerPolicy });
  const findingsReport = new FindingsReportStandIn();
  const feedbackInsights = new FeedbackInsightsStandIn();
  const caseProcessing = new CaseProcessingStandIn({
    intake: documentIntake,
    analysis: billAnalysis,
    findings: findingsReport,
    adapter,
  });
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
  const sessionPrivacy = new SessionPrivacyStandIn({
    caseProcessing,
    owners,
    ownerDeletionPolicy: overrides.ownerDeletionPolicy,
  });
  for (const job of [sessionPrivacy.idleSweep, feedbackInsights.deletionJob]) {
    const registered = caseProcessing.runner.register(job);
    if (!registered.ok) throw new StartupRefused("scheduled job could not be registered (BR6.1)");
  }
  return {
    config,
    adapter,
    tempFiles,
    sessionPrivacy,
    documentIntake,
    billAnalysis,
    caseProcessing,
    findingsReport,
    feedbackInsights,
    owners,
  };
}

const CONTAINER_KEY = "stand-in-container";

/**
 * The process-wide container, created on first use from the environment (APP_BUILD_PROFILE,
 * SITE_ORIGIN, SKELETON_TMP_DIR). Every route handler in the process sees the same one.
 */
export function getContainer(): StandInContainer {
  return processSingleton(CONTAINER_KEY, () => {
    const config = readRuntimeConfig(process.env);
    if (!config.ok) throw new StartupRefused(`configuration refused: ${config.error.reason}`);
    return createContainer(config.value);
  });
}

/** Drops the process-wide container so the next `getContainer` builds a fresh one (tests). */
export function resetContainer(): void {
  resetProcessSingleton(CONTAINER_KEY);
}

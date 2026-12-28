// The session-privacy unit (U2): the family's anonymous session, consent, declarations and the
// upload gate; the idle clock; the one way a session ends, with every owner's deletion; and the store
// that holds all of it (unit-of-work.md U2). This is the unit's composition point. It imports only
// contracts and its own modules; case-processing, feedback-insights and every owner arrive through
// the contracts interfaces, injected by the container or the worker composition (NFR7.2).
//
// `createSessionPrivacy` gives the C7 facade, `SessionLiveness` and `BetaConsentLookup` for
// document-intake (W16, W17), and the `idleSweep` scheduled job of C7 (code-generation Steps 25 and
// 33). The worker's PostgreSQL parts are built by `sweep/workerParts.ts`, which the app never imports.
import "@/units/session-privacy/boundary";
import type { Result } from "@/contracts/types/errors";
import type { BetaConsentId, SessionId } from "@/contracts/types/ids";
import type {
  BetaConsentLookup,
  SessionLiveness,
  SessionLivenessAnswer,
} from "@/contracts/types/interfaces/c6";
import type {
  EndSessionInput,
  RecordBetaConsentInput,
  RecordConsentInput,
  RecordDeclarationInput,
  RecordStorageConsentInput,
  ResolveSessionInput,
  SessionPrivacy,
  StartSessionInput,
} from "@/contracts/types/interfaces/units";
import type { Deadline } from "@/contracts/server/deadline";
import { ok } from "@/contracts/server/errors/result";
import { EndSessionInput as EndSessionSchema } from "@/contracts/server/schemas/operations";
import { ids } from "@/contracts/server/schemas/primitives";
import type { AfterOptions } from "@/contracts/server/routes/afterResponse";
import {
  realSleep,
  systemClock,
  type SessionClock,
  type Sleep,
} from "@/units/session-privacy/boundary";
import type { SessionPrivacyConfig } from "@/units/session-privacy/config";
import { EndingRunner } from "@/units/session-privacy/ending/endingRunner";
import { EndRequests } from "@/units/session-privacy/ending/endRequests";
import { touchActivity } from "@/units/session-privacy/service/activity";
import { recordBetaConsent } from "@/units/session-privacy/service/betaConsent";
import { recordConsent } from "@/units/session-privacy/service/consent";
import {
  guarded,
  type ServiceContext,
  type SessionPrivacyPeers,
  type TextVersionCheck,
} from "@/units/session-privacy/service/context";
import { recordDeclaration } from "@/units/session-privacy/service/declaration";
import { idleStatus } from "@/units/session-privacy/service/idleStatus";
import { lockAnswers } from "@/units/session-privacy/service/lockAnswers";
import { betaConsentFor, isLive } from "@/units/session-privacy/service/lookups";
import { resolveSession } from "@/units/session-privacy/service/resolveSession";
import { startSession } from "@/units/session-privacy/service/startSession";
import {
  countCall,
  recordOutcome,
  type CallOutcome,
  type RateMode,
} from "@/units/session-privacy/service/routeCounts";
import { recordStorageConsent } from "@/units/session-privacy/service/storageConsent";
import {
  sessionPrivacySettings,
  type SessionPrivacySettings,
} from "@/units/session-privacy/settings";
import { InMemorySessionStore } from "@/units/session-privacy/store/inMemoryStore";
import type { SessionStore } from "@/units/session-privacy/store/store";
import type { ExpiredRowRemover } from "@/units/session-privacy/sweep/housekeeping";
import { createIdleSweep, type SweepRunReport } from "@/units/session-privacy/sweep/idleSweep";

export {
  PROCESS_KINDS,
  readSessionPrivacyConfig,
  SESSION_PRIVACY_ENV_NAMES,
  type ProcessKind,
  type SessionPrivacyConfig,
} from "@/units/session-privacy/config";
export {
  IN_MEMORY_PROFILES,
  sessionStoreFor,
  usesInMemoryStore,
} from "@/units/session-privacy/store/storeFor";
export type { CallOutcome, RateMode } from "@/units/session-privacy/service/routeCounts";
export type {
  SessionPrivacyPeers,
  TextKind,
  TextVersionCheck,
} from "@/units/session-privacy/service/context";
export {
  IDLE_SWEEP_INTERVAL_S,
  IDLE_SWEEP_NAME,
  type SweepRunReport,
} from "@/units/session-privacy/sweep/idleSweep";
export { OWNER_SCHEMAS, type ExpiredRowRemover } from "@/units/session-privacy/sweep/housekeeping";

/** What the unit is built with. */
export interface SessionPrivacyDeps {
  readonly config: SessionPrivacyConfig;
  /** case-processing, feedback-insights and every owner, through their contracts interfaces. */
  readonly peers: SessionPrivacyPeers;
  /** The text catalogue's version-ID lookup (CN-SP4, CN-SP7), injected by the composition point. */
  readonly isKnownText: TextVersionCheck;
  /** The store; the in-memory store when absent (the test, skeleton and reader-test profiles, Q3 A). */
  readonly store?: SessionStore;
  readonly clock?: SessionClock;
  readonly sleep?: Sleep;
  /** How work after the answer is handed to the host (R-02); the config's mode when absent. */
  readonly after?: AfterOptions;
  /**
   * Each owner schema's `remove_expired()` for the sweep's housekeeping, built from the worker's
   * pool by `sweep/workerParts.ts` (none with the in-memory stores).
   */
  readonly removers?: readonly ExpiredRowRemover[];
  /** The worker's own stop signal (the host's stop), which the sweep honours (NFR3.13). */
  readonly stopSignal?: AbortSignal;
  /** Called with each sweep run's report (tests; Step 43). */
  readonly onSweepReport?: (report: SweepRunReport) => void;
}

/** The C7 facade with the end operations' optional request deadline (the end routes pass theirs). */
export interface SessionPrivacyService extends SessionPrivacy {
  endSession(input: EndSessionInput, deadline?: Deadline): ReturnType<SessionPrivacy["endSession"]>;
  discardEverything(
    sessionId: SessionId,
    deadline?: Deadline,
  ): ReturnType<SessionPrivacy["discardEverything"]>;
}

/** What this unit's routes count (NFR7.7, NFR3.1): the call limit and the call count. */
export interface SessionPrivacyRouteCounts {
  /** Counts a call against the session's 60 a minute; RATE_LIMITED only for a refusable route. */
  countCall(sessionId: SessionId, mode: RateMode, deadline?: Deadline): Promise<Result<void>>;
  /** Adds the request's outcome to the minute's call count. */
  recordOutcome(outcome: CallOutcome): Promise<Result<void>>;
}

/** The unit's parts. */
export interface SessionPrivacyUnit {
  readonly config: SessionPrivacyConfig;
  readonly settings: SessionPrivacySettings;
  readonly store: SessionStore;
  readonly clock: SessionClock;
  /** C7. */
  readonly service: SessionPrivacyService;
  /** For document-intake's clean-up job (W16). */
  readonly liveness: SessionLiveness;
  /** For document-intake's beta hand-over (W17). */
  readonly betaConsent: BetaConsentLookup;
  /** The route counts (Step 26). */
  readonly routes: SessionPrivacyRouteCounts;
  /** The ending runner the end requests, the sweep and the operator commands share. */
  readonly runner: EndingRunner;
  readonly endings: EndRequests;
}

/**
 * Builds the unit. `launch` refuses the in-memory store (Q3 A): there the PostgreSQL store must be
 * given.
 */
export function createSessionPrivacy(deps: SessionPrivacyDeps): SessionPrivacyUnit {
  const clock = deps.clock ?? systemClock;
  if (!deps.store && deps.config.profile === "launch") {
    throw new Error("the launch profile needs the PostgreSQL session store (Q3 A)");
  }
  const settings = sessionPrivacySettings(deps.config.timeScale);
  const store = deps.store ?? new InMemorySessionStore({ clock, settings });
  const context: ServiceContext = {
    store,
    settings,
    clock,
    sleep: deps.sleep ?? realSleep,
    betaEnabled: deps.config.betaEnabled,
    isKnownText: deps.isKnownText,
    peers: deps.peers,
    after: deps.after ?? { mode: deps.config.afterResponse },
  };
  const runner = new EndingRunner(context);
  const endings = new EndRequests(context, runner);
  const idleSweep = createIdleSweep({
    context,
    runner,
    ...(deps.removers ? { removers: deps.removers } : {}),
    ...(deps.stopSignal ? { stopSignal: deps.stopSignal } : {}),
    ...(deps.onSweepReport ? { onReport: deps.onSweepReport } : {}),
  });
  // Not frozen: route tests spy on single operations of the wired facade.
  const service: SessionPrivacyService = {
    startSession: (input?: StartSessionInput, deadline?: Deadline) =>
      startSession(context, endings, input, deadline),
    resolveSession: (input: ResolveSessionInput, deadline?: Deadline) =>
      resolveSession(context, input, deadline),
    recordConsent: (input: RecordConsentInput) => recordConsent(context, input),
    recordDeclaration: (input: RecordDeclarationInput) => recordDeclaration(context, input),
    recordBetaConsent: (input: RecordBetaConsentInput) => recordBetaConsent(context, input),
    lockAnswers: (sessionId: SessionId) => lockAnswers(context, sessionId),
    recordStorageConsent: (input: RecordStorageConsentInput) =>
      recordStorageConsent(context, input),
    touchActivity: (sessionId: SessionId, deadline?: Deadline) =>
      touchActivity(context, sessionId, deadline),
    idleStatus: (sessionId: SessionId) => idleStatus(context, sessionId),
    endSession: (input: EndSessionInput, deadline?: Deadline) =>
      guarded(EndSessionSchema, input, async (i) => {
        const kind = i.reason === "discarded" ? "discard" : "finish";
        const ended = await endings.end(i.sessionId, kind, deadline, i.reason);
        return ended.ok ? ok({ ending: true as const, ...ended.value }) : ended;
      }),
    discardEverything: (sessionId: SessionId, deadline?: Deadline) =>
      guarded(ids.SessionId, sessionId, async (sid) => {
        const ended = await endings.end(sid, "discard", deadline);
        return ended.ok ? ok({ deletionStarted: true as const, ...ended.value }) : ended;
      }),
    idleSweep,
  };
  const liveness: SessionLiveness = Object.freeze({
    isLive: (sessionId: SessionId): Promise<Result<SessionLivenessAnswer>> =>
      isLive(context, sessionId),
  });
  const betaConsent: BetaConsentLookup = Object.freeze({
    betaConsentFor: (sessionId: SessionId): Promise<Result<BetaConsentId | null>> =>
      betaConsentFor(context, sessionId),
  });
  const routes: SessionPrivacyRouteCounts = Object.freeze({
    countCall: (sessionId: SessionId, mode: RateMode, deadline?: Deadline) =>
      countCall(context, sessionId, mode, deadline),
    recordOutcome: (outcome: CallOutcome) => recordOutcome(context, outcome),
  });
  return {
    config: deps.config,
    settings,
    store,
    clock,
    service,
    liveness,
    betaConsent,
    routes,
    runner,
    endings,
  };
}

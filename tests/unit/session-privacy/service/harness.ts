// The service and ending test harness (code-generation Steps 21 and 24): the real unit with the
// in-memory store under Jest's fake clock (Date.now and setTimeout), and stub case-processing,
// feedback-insights and owners that can answer, fail or hang. Synthetic sessions only.
import type { Result } from "@/contracts/types/errors";
import type { SessionId } from "@/contracts/types/ids";
import type { SessionDataOwner } from "@/contracts/types/interfaces/c6";
import type {
  PreparationStatus,
  StoreConsentedRecordOutput,
} from "@/contracts/types/interfaces/units";
import type { Progress } from "@/contracts/types/shapes";
import { fail, ok } from "@/contracts/server/errors/result";
import { deletionList, type DeletionOwner } from "@/contracts/server/registry/sessionKeyed";
import type { AfterOptions } from "@/contracts/server/routes/afterResponse";
import { readSessionPrivacyConfig } from "@/units/session-privacy/config";
import {
  createSessionPrivacy,
  type ExpiredRowRemover,
  type SweepRunReport,
  type SessionPrivacyPeers,
  type SessionPrivacyUnit,
  type TextKind,
} from "@/units/session-privacy";
import { InMemorySessionStore } from "@/units/session-privacy/store/inMemoryStore";
import type { SessionStore, StoreFault } from "@/units/session-privacy/store/store";
import { sessionPrivacySettings } from "@/units/session-privacy/settings";
import { captureLogs, type CapturedLogs } from "../../contracts/harness/logCapture";

/** 2026-03-02T10:00:00Z: every test starts here. */
export const T0 = Date.UTC(2026, 2, 2, 10, 0, 0);

/** The text version IDs the stub catalogue knows. */
export const KNOWN: Readonly<Record<TextKind, string>> = Object.freeze({
  notice: "notice-v1",
  consentWording: "consent-v1",
  beta: "beta-v1",
});

/** How a stub answers: a value, a failure code, or never. */
export type Behaviour<T> = "ok" | "fail" | "hang" | ((call: number) => Promise<Result<T>>);

const NEVER = <T>(): Promise<T> => new Promise<T>(() => undefined);

/** A stub operation that counts its calls and answers as told. */
export class StubCall<T> {
  calls = 0;
  constructor(
    public behaviour: Behaviour<T>,
    private readonly value: () => T,
    private readonly code: "STORE_UNAVAILABLE" | "STORE_FAILED" | "INTERNAL" = "STORE_UNAVAILABLE",
  ) {}

  readonly call = (): Promise<Result<T>> => {
    this.calls += 1;
    const b = this.behaviour;
    if (typeof b === "function") return b(this.calls);
    if (b === "hang") return NEVER();
    if (b === "fail") return Promise.resolve(fail(this.code, "stub failure"));
    return Promise.resolve(ok(this.value()));
  };
}

/** The stub peers of one test. */
export interface StubPeers {
  readonly preparation: StubCall<PreparationStatus>;
  readonly progress: StubCall<Progress>;
  readonly cancel: StubCall<void>;
  readonly storeRecord: StubCall<StoreConsentedRecordOutput>;
  readonly owners: Readonly<Record<DeletionOwner, StubCall<{ deleted: true }>>>;
  /** The peers as the unit sees them. */
  readonly peers: SessionPrivacyPeers;
}

/** A progress answer with the report ready or not. */
export const progressOf = (reportReady: boolean): Progress => ({
  jobState: reportReady ? "completed" : "running",
  steps: [],
  reportReady,
  tooLong: false,
  firstLookReady: reportReady,
  failedPages: 0,
});

export function stubPeers(): StubPeers {
  const preparation = new StubCall<PreparationStatus>("ok", () => ({ preparing: false }));
  const progress = new StubCall<Progress>("ok", () => progressOf(true));
  const cancel = new StubCall<void>("ok", () => undefined);
  const storeRecord = new StubCall<StoreConsentedRecordOutput>(
    "ok",
    () => ({ stored: true }),
    "STORE_FAILED",
  );
  const ownerCalls = Object.fromEntries(
    deletionList().map((owner) => [
      owner,
      new StubCall<{ deleted: true }>("ok", () => ({ deleted: true as const })),
    ]),
  ) as Record<DeletionOwner, StubCall<{ deleted: true }>>;
  const owners = {} as Record<DeletionOwner, SessionDataOwner>;
  for (const owner of deletionList()) {
    owners[owner] = {
      deleteSessionData: () => ownerCalls[owner].call(),
      listSessionKeyedEntities: () => [],
    };
  }
  return {
    preparation,
    progress,
    cancel,
    storeRecord,
    owners: ownerCalls,
    peers: {
      caseProcessing: {
        preparationStatus: () => preparation.call(),
        progress: () => progress.call(),
        cancel: () => cancel.call(),
      },
      feedbackInsights: {
        storeConsentedRecord: () => storeRecord.call(),
        deleteSessionData: () => ownerCalls["feedback-insights"].call(),
      },
      owners,
    },
  };
}

/** What a test is built with. */
export interface HarnessOptions {
  readonly betaEnabled?: boolean;
  readonly fault?: StoreFault;
  /** Wraps the store, to delay or race its operations. */
  readonly wrap?: (store: InMemorySessionStore) => SessionStore;
  readonly after?: AfterOptions;
  /** The sweep's owner-schema removers (Step 33). */
  readonly removers?: readonly ExpiredRowRemover[];
  /** The worker's stop signal (Step 33). */
  readonly stopSignal?: AbortSignal;
  /** Each sweep run's report (Step 34). */
  readonly onSweepReport?: (report: SweepRunReport) => void;
}

/** One test's world. */
export interface Harness {
  readonly unit: SessionPrivacyUnit;
  readonly memory: InMemorySessionStore;
  readonly stubs: StubPeers;
  readonly logs: CapturedLogs;
  /** Alert event names raised so far, in order. */
  alerts(): string[];
  /** Log event names written so far, in order. */
  events(): string[];
  /** A new ACTIVE session. */
  start(): Promise<SessionId>;
  /** A new session with consent and a complete "Mine" declaration (and the beta answer when on). */
  ready(): Promise<SessionId>;
  /** Moves the fake clock on, running every timer due on the way. */
  advance(ms: number): Promise<void>;
  /** Moves the clock on without running timers (time passing while nothing runs). */
  jump(ms: number): void;
  stop(): void;
}

/** Builds a harness; call `stop()` in `afterEach`. Turns on Jest's fake timers at T0. */
export function harness(options: HarnessOptions = {}): Harness {
  jest.useFakeTimers({ now: T0 });
  const env: Record<string, string> = { CASE_PROCESSING_TIME_SCALE: "1" };
  if (options.betaEnabled) env.SESSION_PRIVACY_BETA_ENABLED = "true";
  const config = readSessionPrivacyConfig(env, "test", "app");
  if (!config.ok) throw new Error("test config");
  const clock = { now: () => Date.now() };
  const settings = sessionPrivacySettings(config.value.timeScale);
  const memory = new InMemorySessionStore({
    clock,
    settings,
    ...(options.fault ? { fault: options.fault } : {}),
  });
  const stubs = stubPeers();
  const logs = captureLogs();
  const unit = createSessionPrivacy({
    config: config.value,
    peers: stubs.peers,
    isKnownText: (kind, versionId) => KNOWN[kind] === versionId,
    store: options.wrap ? options.wrap(memory) : memory,
    clock,
    after: options.after ?? { mode: "unavailable" },
    ...(options.removers ? { removers: options.removers } : {}),
    ...(options.stopSignal ? { stopSignal: options.stopSignal } : {}),
    ...(options.onSweepReport ? { onSweepReport: options.onSweepReport } : {}),
  });
  const service = unit.service;
  const start = async () => {
    const started = await service.startSession();
    if (!started.ok) throw new Error(`start: ${started.error.code}`);
    return started.value.sessionId;
  };
  return {
    unit,
    memory,
    stubs,
    logs,
    alerts: () => logs.alerts().map((line) => String(line.event)),
    events: () => logs.lines().map((line) => String(line.event)),
    start,
    ready: async () => {
      const sessionId = await start();
      const consent = await service.recordConsent({
        sessionId,
        noticeShown: true,
        processingConsent: true,
        noticeVersion: KNOWN.notice,
        consentWordingVersion: KNOWN.consentWording,
      });
      if (!consent.ok) throw new Error(`consent: ${consent.error.code}`);
      const declared = await service.recordDeclaration({
        sessionId,
        relationship: "self",
        authorisedToShare: true,
      });
      if (!declared.ok) throw new Error(`declaration: ${declared.error.code}`);
      if (options.betaEnabled) {
        const beta = await service.recordBetaConsent({
          sessionId,
          agree: false,
          betaTextVersion: KNOWN.beta,
        });
        if (!beta.ok) throw new Error(`beta: ${beta.error.code}`);
      }
      return sessionId;
    },
    advance: (ms) => jest.advanceTimersByTimeAsync(ms),
    jump: (ms) => jest.setSystemTime(Date.now() + ms),
    stop: () => {
      logs.stop();
      jest.useRealTimers();
    },
  };
}

/** The code of a failed result, or "ok". */
export const codeOf = (result: Result<unknown>): string => (result.ok ? "ok" : result.error.code);

/** Runs `work` while the fake clock moves on in 50 ms steps, for at most `maxMs`. */
export async function settle<T>(h: Harness, work: Promise<T>, maxMs = 60_000): Promise<T> {
  let done = false;
  let value: T | undefined;
  let error: unknown;
  work.then(
    (v) => {
      done = true;
      value = v;
    },
    (e: unknown) => {
      done = true;
      error = e;
    },
  );
  for (let waited = 0; !done && waited <= maxMs; waited += 50) await h.advance(50);
  if (!done) throw new Error("work did not settle");
  if (error) throw error;
  return value as T;
}

/** Owners other than `but`, set to answer ok. */
export const otherOwners = (but: DeletionOwner): DeletionOwner[] =>
  deletionList().filter((owner) => owner !== but);

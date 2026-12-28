// One process of session-privacy's two-process harness (code-generation Step 37). Forked by
// processHarness.ts through tsx, with the same `react-server` condition and server-only hook as the
// unit's commands, in the `test` profile at the harness's time scale, on the throwaway PostgreSQL.
//
// - The **app** process runs the C7 facade on the `session_privacy_app` store: the end requests
//   (Discard, "I'm done", "Start a new check") and the family's answers, as the routes call them.
// - A **worker** process runs session-privacy as the worker builds it (`sweep/workerParts.ts`): the
//   `session_privacy_worker` store, each owner schema's `remove_expired()`, and the sweep, either one
//   run at a time on the parent's command, or every interval under case-processing's PostgreSQL run
//   lock (`ScheduledJobScheduler` with `PgRunLock` on a case-processing database of its own).
//
// case-processing, feedback-insights and every owner are stubs that ask the parent over IPC, so one
// synthetic world answers every call and can fail it, hang it, delay it or hold it at a named point.
// With `fiUrl`, feedback-insights' deletion is its real deleter on its owner schema (after the
// parent's say-so), and the app can write its rows: the late-write check of Step 40. A `SIGTERM`
// stops a worker the way the host does (NFR3.13): it starts nothing new, lets the run in flight
// finish and record its attempts, then exits 0. A lost parent exits 1. Synthetic data only.
import type { Result } from "@/contracts/types/errors";
import type { SessionId } from "@/contracts/types/ids";
import type { SessionDataOwner } from "@/contracts/types/interfaces/c6";
import { readProcessingSettings } from "@/contracts/server/config/processingConfig";
import { LateWriteGuard } from "@/contracts/server/guard/lateWriteGuard";
import { deletionList, type DeletionOwner } from "@/contracts/server/registry/sessionKeyed";
import { createSessionDataDeleter } from "@/units/feedback-insights/session/sessionDataDeleter";
import {
  createSessionFeedbackStore,
  feedbackSessionStore,
  type SessionFeedbackStore,
} from "@/units/feedback-insights/session/sessionFeedbackStore";
import { createFeedbackSessionPool } from "@/units/feedback-insights/store/pg/pool";
import { createProcessingPool } from "@/units/case-processing/store/pg/pool";
import { PgRunLock } from "@/units/case-processing/store/pg/runLock";
import { ScheduledJobScheduler } from "@/units/case-processing/worker/scheduledJobScheduler";
import { readSessionPrivacyConfig } from "@/units/session-privacy/config";
import {
  createSessionPrivacy,
  type SessionPrivacyPeers,
  type SessionPrivacyUnit,
  type SweepRunReport,
} from "@/units/session-privacy";
import { createSessionPool } from "@/units/session-privacy/store/pg/pool";
import { PgSessionStore } from "@/units/session-privacy/store/pg/pgStore";
import { createWorkerSessionPrivacy } from "@/units/session-privacy/sweep/workerParts";
import { continueEndings } from "../../../scripts/session-privacy/continue-endings";
import { stuckEndings } from "../../../scripts/session-privacy/stuck-endings";

/** What the parent passes as the child's one argument (JSON). */
export interface SpChildSpec {
  readonly role: "app" | "worker";
  readonly label: string;
  /** The role's own session-privacy login URL. */
  readonly sessionUrl: string;
  /** feedback-insights' owner login URL (`_app` for the app, `_worker` for a worker). */
  readonly fiUrl?: string;
  /** The `cp_job` URL of a case-processing database, for the run lock. */
  readonly runLockUrl?: string;
  readonly timeScale: number;
}

/** Messages from the child. */
export type SpChildMessage =
  | { readonly t: "call"; readonly id: number; readonly name: string; readonly input: unknown }
  | { readonly t: "result"; readonly id: number; readonly value: unknown }
  | { readonly t: "report"; readonly report: ReportSummary }
  | { readonly t: "ready" }
  | { readonly t: "drained" };

/** Messages from the parent. */
export type SpParentMessage =
  | { readonly t: "answer"; readonly id: number; readonly result: unknown }
  | { readonly t: "cmd"; readonly id: number; readonly name: string; readonly args: unknown[] };

/** A sweep run's report, as it crosses the IPC channel. */
export interface ReportSummary {
  readonly label: string;
  readonly startedAt: number;
  readonly durationMs: number;
  readonly processed: number;
  readonly marked: readonly string[];
  readonly worked: readonly string[];
  readonly deleted: number;
}

const spec = JSON.parse(process.argv[2] ?? "{}") as SpChildSpec;

const send = (message: SpChildMessage) => {
  if (process.connected) process.send?.(message);
};

let sequence = 0;
const pending = new Map<number, (result: unknown) => void>();
process.on("disconnect", () => process.exit(1));

/** Asks the parent's world to answer one call. */
function ask<T>(name: string, input: Record<string, unknown>): Promise<Result<T>> {
  sequence += 1;
  const id = sequence;
  return new Promise((resolve) => {
    pending.set(id, (result) => resolve(result as Result<T>));
    send({ t: "call", id, name, input });
  });
}

const KNOWN = { notice: "notice-v1", consentWording: "consent-v1", beta: "beta-v1" } as const;

async function feedbackStore(): Promise<SessionFeedbackStore | undefined> {
  if (!spec.fiUrl) return undefined;
  const process = spec.role === "app" ? "app" : "worker";
  const pool = createFeedbackSessionPool({
    process,
    connectionString: spec.fiUrl,
    profile: "test",
    connectWaitMs: 5_000,
  });
  if (!pool.ok) throw new Error(pool.error.reason);
  const store = feedbackSessionStore({
    config: { process, profile: "launch", inMemory: false, databaseUrl: "unused" },
    clock: { now: () => Date.now() },
    pool: pool.value,
  });
  if (!store.ok) throw new Error(store.error.reason);
  return createSessionFeedbackStore(store.value);
}

function stubPeers(fi: SessionFeedbackStore | undefined): SessionPrivacyPeers {
  const realFi = fi
    ? createSessionDataDeleter({ sessions: fi, guard: new LateWriteGuard(), clock: Date })
    : undefined;
  const fiDelete = async (sessionId: SessionId): Promise<Result<{ deleted: true }>> => {
    const asked = await ask<{ deleted: true }>("delete:feedback-insights", { sessionId });
    if (!asked.ok || !realFi) return asked;
    return realFi.deleteSessionData(sessionId);
  };
  const owners = {} as Record<DeletionOwner, SessionDataOwner>;
  for (const owner of deletionList()) {
    owners[owner] = {
      deleteSessionData:
        owner === "feedback-insights"
          ? fiDelete
          : (sessionId) => ask(`delete:${owner}`, { sessionId }),
      listSessionKeyedEntities: () => [],
    };
  }
  return {
    caseProcessing: {
      preparationStatus: (sessionId) => ask("preparationStatus", { sessionId }),
      progress: (sessionId) => ask("progress", { sessionId }),
      cancel: (sessionId) => ask("cancel", { sessionId }),
    },
    feedbackInsights: {
      storeConsentedRecord: (sessionId) => ask("storeConsentedRecord", { sessionId }),
      deleteSessionData: fiDelete,
    },
    owners,
  };
}

const summary = (report: SweepRunReport, startedAt: number): ReportSummary => ({
  label: spec.label,
  startedAt,
  durationMs: report.durationMs,
  processed: report.processed,
  marked: [...report.marking.marked],
  worked: [...report.slots.worked],
  deleted: report.slots.deleted,
});

async function main() {
  const env: Record<string, string> = { CASE_PROCESSING_TIME_SCALE: String(spec.timeScale) };
  env[
    spec.role === "app" ? "SESSION_PRIVACY_APP_DATABASE_URL" : "SESSION_PRIVACY_WORKER_DATABASE_URL"
  ] = spec.sessionUrl;
  const config = readSessionPrivacyConfig(env, "test", spec.role === "app" ? "app" : "worker");
  if (!config.ok) throw new Error(config.error.reason);
  const fi = await feedbackStore();
  const peers = stubPeers(fi);
  const stop = new AbortController();
  let unit: SessionPrivacyUnit;
  let close: () => Promise<void>;
  const inFlight = new Set<Promise<unknown>>();
  const track = <T>(work: Promise<T>): Promise<T> => {
    inFlight.add(work);
    void work.finally(() => inFlight.delete(work));
    return work;
  };
  let runStartedAt = 0;
  if (spec.role === "app") {
    const pool = createSessionPool("session_privacy_app", {
      connectionString: spec.sessionUrl,
      allowPlainConnection: true,
      connectWaitMs: 5_000,
    });
    if (!pool.ok) throw new Error(pool.error.reason);
    unit = createSessionPrivacy({
      config: config.value,
      peers,
      isKnownText: (kind, versionId) => KNOWN[kind] === versionId,
      store: new PgSessionStore({ pool: pool.value }),
    });
    close = () => pool.value.pool.end();
  } else {
    const parts = createWorkerSessionPrivacy({
      config: config.value,
      peers,
      stopSignal: stop.signal,
      pool: { allowPlainConnection: true, connectWaitMs: 5_000 },
      onSweepReport: (report) => send({ t: "report", report: summary(report, runStartedAt) }),
    });
    if (!parts.ok) throw new Error(parts.error.reason);
    unit = parts.value.unit;
    close = parts.value.close;
  }
  const sweep = unit.service.idleSweep;
  const sweepRun = (signal?: AbortSignal) => {
    runStartedAt = Date.now();
    return sweep.run(signal);
  };
  let scheduler: ScheduledJobScheduler | undefined;

  const commands: Record<string, (...args: never[]) => Promise<unknown>> = {
    start: async () => {
      const started = await unit.service.startSession();
      if (!started.ok) throw new Error(started.error.code);
      return started.value.sessionId;
    },
    ready: async () => {
      const started = await unit.service.startSession();
      if (!started.ok) throw new Error(started.error.code);
      const sessionId = started.value.sessionId;
      const consent = await unit.service.recordConsent({
        sessionId,
        noticeShown: true,
        processingConsent: true,
        noticeVersion: KNOWN.notice,
        consentWordingVersion: KNOWN.consentWording,
      });
      const declared = await unit.service.recordDeclaration({
        sessionId,
        relationship: "self",
        authorisedToShare: true,
      });
      if (!consent.ok || !declared.ok) throw new Error("answers");
      return sessionId;
    },
    /** A session with consent and the declaration given (the marker test, Step 53). */
    readyAs: async (declaration: Record<string, unknown>) => {
      const started = await unit.service.startSession();
      if (!started.ok) throw new Error(started.error.code);
      const sessionId = started.value.sessionId;
      const consent = await unit.service.recordConsent({
        sessionId,
        noticeShown: true,
        processingConsent: true,
        noticeVersion: KNOWN.notice,
        consentWordingVersion: KNOWN.consentWording,
      });
      const declared = await unit.service.recordDeclaration({
        sessionId,
        ...declaration,
      } as Parameters<typeof unit.service.recordDeclaration>[0]);
      if (!consent.ok || !declared.ok) throw new Error("answers");
      return sessionId;
    },
    /** Any service answer of a session, as the routes would get it (the marker test). */
    resolve: async (sessionId: SessionId) =>
      unit.service.resolveSession({ cookieValue: sessionId }),
    /** The operator's stuck-endings listing on a terminal, with its captured output. */
    stuckListing: async () => {
      const out: string[] = [];
      const err: string[] = [];
      const code = await stuckEndings([], {
        store: unit.store,
        now: () => unit.clock.now(),
        streams: { out: (t) => out.push(t), err: (t) => err.push(t) },
        isTTY: true,
      });
      return { code, out: out.join(""), err: err.join("") };
    },
    /** continue-endings for one session ID, with its captured output. */
    continueOne: async (sessionId: string) => {
      const out: string[] = [];
      const err: string[] = [];
      const code = await continueEndings([sessionId], {
        unit,
        streams: { out: (t) => out.push(t), err: (t) => err.push(t) },
      });
      return { code, out: out.join(""), err: err.join("") };
    },
    storageYes: async (sessionId: SessionId) =>
      unit.service.recordStorageConsent({ sessionId, keep: true }),
    idleEnd: async (sessionId: SessionId) =>
      unit.store.markEnding(sessionId, { reason: "idle", now: unit.clock.now() }),
    discard: async (sessionId: SessionId) => unit.service.discardEverything(sessionId),
    finish: async (sessionId: SessionId) =>
      unit.service.endSession({ sessionId, reason: "finished" }),
    replace: async (sessionId: SessionId) =>
      unit.service.startSession({ cookieValue: sessionId, replaceExisting: true }),
    discardAfterResolve: async (sessionId: SessionId) => {
      const resolved = await unit.service.resolveSession({
        cookieValue: sessionId,
        purpose: "discard",
      });
      await ask("afterResolve", { sessionId });
      const ended = await unit.service.discardEverything(sessionId);
      return { resolved: resolved.ok, ended };
    },
    fiWrite: async (sessionId: SessionId) => {
      if (!fi) throw new Error("no feedback-insights store");
      const put = await fi.plan.putIfOpen(sessionId, "session", {
        sessionId,
        answer: "talk-to-billing-desk",
      });
      return put.ok ? "written" : put.error.code;
    },
    sweep: async () => track(sweepRun()),
    continueAll: async () => {
      const out: string[] = [];
      const code = await continueEndings(["--all"], {
        unit,
        streams: { out: (t) => out.push(t), err: (t) => out.push(t) },
      });
      return { code, out: out.join("") };
    },
    startScheduler: async () => {
      if (!spec.runLockUrl) throw new Error("no run lock");
      const settings = readProcessingSettings({ profile: "test", timeScale: spec.timeScale });
      if (!settings.ok) throw new Error(settings.error.reason);
      const job = createProcessingPool("cp_job", {
        connectionString: spec.runLockUrl,
        max: 2,
        allowPlainConnection: true,
      });
      if (!job.ok) throw new Error(job.error.reason);
      const lock = new PgRunLock({
        job: job.value,
        leaseMs: settings.value.durations.runLockLease,
        dueToleranceMs: settings.value.durations.dueTolerance,
      });
      const ensured = await lock.ensureRows([sweep.name]);
      if (!ensured.ok) throw new Error(ensured.error.reason);
      scheduler = new ScheduledJobScheduler({
        settings: settings.value,
        lock,
        holder: spec.label,
      });
      const registered = scheduler.runner.register({
        ...sweep,
        run: (signal?: AbortSignal) => track(sweepRun(signal)),
      });
      if (!registered.ok) throw new Error(registered.error.reason);
      scheduler.start();
      return "started";
    },
  };

  process.on("message", (message: SpParentMessage) => {
    if (message?.t === "answer") {
      const resolve = pending.get(message.id);
      pending.delete(message.id);
      resolve?.(message.result);
      return;
    }
    if (message?.t !== "cmd") return;
    const command = commands[message.name];
    const work = command
      ? (command as (...a: unknown[]) => Promise<unknown>)(...message.args)
      : Promise.reject(new Error(`no command ${message.name}`));
    work.then(
      (value) => send({ t: "result", id: message.id, value }),
      (error: unknown) =>
        send({
          t: "result",
          id: message.id,
          value: { thrown: error instanceof Error ? error.message : "failed" },
        }),
    );
  });

  process.on("SIGTERM", () => {
    stop.abort();
    scheduler?.stopStarting();
    void (async () => {
      while (inFlight.size > 0) await Promise.allSettled([...inFlight]);
      send({ t: "drained" });
      await close();
      process.exit(0);
    })();
  });

  send({ t: "ready" });
}

main().catch((error: unknown) => {
  process.stderr.write(`spChild failed: ${error instanceof Error ? error.message : "error"}\n`);
  process.exit(1);
});

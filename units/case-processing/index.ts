// The case-processing unit (U5): the coordinator of a family's check as background jobs, and the
// long-lived worker that runs them and every unit's scheduled jobs (unit-of-work.md U5; ADR-003).
// This is the unit's composition point. It imports only contracts and its own modules; other units
// arrive through the contracts interfaces, injected by the container or the worker entry point.
//
// Group 1 of the code-generation plan (Steps 1 to 18) built the foundations behind this facade: the
// settings, the pure model, the store port with its in-memory and PostgreSQL stores, and the value
// checks the logger needs. Group 2 (Steps 19 to 32) adds the C9 operations, the job executor and,
// when the other units are given, the worker inside the app process (`test`, `skeleton` and
// `reader-test` only, NFR7.7). The container wires this unit in place of the contracts stand-in
// (Step 26). Group 3 adds the separate worker process with its leases and the PostgreSQL parts.
// Group 4 (Step 45) counts every operation call for the good-call ratio (telemetry/callCounts.ts).
import "@/units/case-processing/boundary";
import { systemClock, type ProcessingClock } from "@/units/case-processing/boundary";
import type { BuildProfile } from "@/contracts/server/config/runtimeConfig";
import {
  defaultProcessingSettings,
  type ProcessingSettings,
} from "@/contracts/server/config/processingConfig";
import type { Result } from "@/contracts/types/errors";
import type { JobId, SessionId } from "@/contracts/types/ids";
import type { CaseProcessing, StartJobInput } from "@/contracts/types/interfaces/units";
import type { ScheduledJob } from "@/contracts/types/interfaces/c6";
import { JobRunner } from "@/contracts/server/jobs/scheduledJobs";
import { entitiesOwnedBy } from "@/contracts/server/registry/sessionKeyed";
import { ScheduledJobInput } from "@/contracts/server/schemas/operations";
import { cancel } from "@/units/case-processing/operations/cancel";
import { guarded } from "@/units/case-processing/operations/common";
import type { OperationsContext } from "@/units/case-processing/operations/context";
import { deleteSessionData } from "@/units/case-processing/operations/deleteSessionData";
import { isPreparing } from "@/units/case-processing/operations/isPreparing";
import { preparationStatus } from "@/units/case-processing/operations/preparationStatus";
import { progress } from "@/units/case-processing/operations/progress";
import { checkRate } from "@/units/case-processing/operations/rateCount";
import { retryJob } from "@/units/case-processing/operations/retryJob";
import { startJob } from "@/units/case-processing/operations/startJob";
import type { ProcessingUnits } from "@/units/case-processing/ports";
import { InMemoryProcessingStore } from "@/units/case-processing/store/inMemoryStore";
import type {
  ProcessingStore,
  RateGroup,
  WorkerRowsStore,
} from "@/units/case-processing/store/store";
import { CallCounts } from "@/units/case-processing/telemetry/callCounts";
import { registerCaseProcessingLogValues } from "@/units/case-processing/telemetry/logValues";
import { InAppWorker } from "@/units/case-processing/worker/inAppWorker";

export type { ProcessingUnits, RulesPort } from "@/units/case-processing/ports";
export type { RateGroup } from "@/units/case-processing/store/store";
export { InAppWorkerRefused, inAppWorkerAllowed } from "@/units/case-processing/worker/inAppWorker";
export { readCaseProcessingConfig } from "@/units/case-processing/config";
export { CallCounts, type SignalSource } from "@/units/case-processing/telemetry/callCounts";

/** The registry entities this unit owns and deletes with a session (NFR8.2; BR9.1). */
export const CASE_PROCESSING_ENTITIES = [
  "ProcessingJob",
  "SessionProcessing",
  "ProcessingRateCount",
] as const;

/** What the unit is built with. */
export interface CaseProcessingDeps {
  readonly profile?: BuildProfile;
  /** The store; the in-memory store when absent (the test, skeleton and reader-test profiles, Q6 A). */
  readonly store?: ProcessingStore & WorkerRowsStore;
  /** The settings, already scaled; the profile's defaults when absent. */
  readonly settings?: ProcessingSettings;
  readonly clock?: ProcessingClock;
  /**
   * The other units a job calls. When given, the worker inside the app process runs the jobs (its
   * construction refuses the `launch` profile, NFR7.7); when absent, jobs are queued and nothing
   * runs them in this process (the separate worker's case, and the Group 1 tests).
   */
  readonly units?: ProcessingUnits;
  /** The scheduled-job registry; a fresh in-memory one when absent. */
  readonly runner?: JobRunner;
  /**
   * The process's call counts (Step 45); fresh counts flushed every 60 s (scaled) on an unref'd
   * timer when absent.
   */
  readonly callCounts?: CallCounts;
}

/** The rules a session's runs pinned (test hook; NFR5.1). */
export interface JobRules {
  readonly ruleLibraryVersion?: string;
  readonly rulesFallback: boolean;
}

/** The unit: the C9 operations, the route boundary's rate count, its parts and the test hooks. */
export interface CaseProcessingUnit extends CaseProcessing {
  readonly settings: ProcessingSettings;
  readonly store: ProcessingStore & WorkerRowsStore;
  readonly clock: ProcessingClock;
  /** The scheduled jobs registered with this unit (D-CD9); the job driver runs what is due. */
  readonly runner: JobRunner;
  /** The worker in the app process, when the other units were given. */
  readonly worker?: InAppWorker;
  /** The process's operation call counts for the good-call ratio (NFR3.1; Step 45). */
  readonly callCounts: CallCounts;
  listSessionKeyedEntities(): readonly string[];
  /** One call of a C1 processing route (security-design section 2): RATE_LIMITED past the limit. */
  checkRate(sessionId: SessionId, group: RateGroup): Promise<Result<void>>;
  /** Resolves once the session has no job queued or running (tests and skeleton helpers). */
  jobSettled(sessionId: SessionId): Promise<void>;
  /** The rules the session's runs pinned, from the in-memory store only (tests; NFR5.1). */
  jobRules(sessionId: SessionId): JobRules | undefined;
  /** Stops the in-app worker and waits for its jobs. */
  shutdown(): Promise<void>;
}

/** Builds the unit, registers its log value checks (CN-CP5) and starts the in-app worker if any. */
export function createCaseProcessing(deps: CaseProcessingDeps = {}): CaseProcessingUnit {
  registerCaseProcessingLogValues();
  const clock = deps.clock ?? systemClock;
  const settings = deps.settings ?? defaultProcessingSettings(deps.profile ?? "test");
  const store = deps.store ?? new InMemoryProcessingStore({ clock });
  const runner = deps.runner ?? new JobRunner();
  const callCounts =
    deps.callCounts ?? new CallCounts({ intervalMs: settings.durations.gauges, clock });
  if (!deps.callCounts) callCounts.start();
  const worker = deps.units
    ? new InAppWorker({ store, settings, units: deps.units, clock })
    : undefined;
  const context: OperationsContext = {
    store,
    settings,
    clock,
    ...(deps.units ? { intake: deps.units.intake } : {}),
    ...(worker ? { onQueued: () => worker.wake() } : {}),
  };
  worker?.start();
  return {
    settings,
    store,
    clock,
    runner,
    ...(worker ? { worker } : {}),
    callCounts,
    startJob: callCounts.counted((input: StartJobInput): Promise<Result<{ jobId: JobId }>> =>
      startJob(context, input),
    ),
    retryJob: callCounts.counted((sessionId: SessionId) => retryJob(context, sessionId)),
    progress: callCounts.counted((sessionId: SessionId) => progress(context, sessionId)),
    isPreparing: callCounts.counted((sessionId: SessionId) => isPreparing(context, sessionId)),
    preparationStatus: callCounts.counted((sessionId: SessionId) =>
      preparationStatus(context, sessionId),
    ),
    cancel: callCounts.counted((sessionId: SessionId) => cancel(context, sessionId)),
    deleteSessionData: callCounts.counted((sessionId: SessionId) =>
      deleteSessionData(context, sessionId),
    ),
    registerScheduledJob: (job: ScheduledJob) =>
      guarded(ScheduledJobInput, job, async (valid) => runner.register(valid)),
    listSessionKeyedEntities: () => [...CASE_PROCESSING_ENTITIES],
    checkRate: (sessionId, group) => checkRate(context, sessionId, group),
    jobSettled: async (sessionId) => {
      await worker?.settled(sessionId);
    },
    jobRules: (sessionId) => {
      if (!(store instanceof InMemoryProcessingStore)) return undefined;
      const processing = store.peekProcessing(sessionId);
      if (!processing) return undefined;
      return {
        ...(processing.ruleLibraryVersion
          ? { ruleLibraryVersion: processing.ruleLibraryVersion }
          : {}),
        rulesFallback: processing.rulesFromFallback,
      };
    },
    shutdown: async () => {
      callCounts.stop();
      callCounts.flush();
      await worker?.stop();
    },
  };
}

/** True when the unit's entity list equals the registry's case-processing entries (BR9.1). */
export function entitiesMatchRegistry(): boolean {
  const registered = entitiesOwnedBy("case-processing");
  return (
    registered.length === CASE_PROCESSING_ENTITIES.length &&
    CASE_PROCESSING_ENTITIES.every((entity) => registered.includes(entity))
  );
}

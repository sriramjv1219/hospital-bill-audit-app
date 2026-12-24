// Shared parts of the C9 operations (BR1.3; D-CD5; code-generation Step 19): the strict-input
// boundary every operation runs through, the job records a decision inserts, and the idle-time
// bookkeeping of observability-design section 2. Pure apart from `guarded`'s logging.
import "@/units/case-processing/boundary";
import type { z } from "zod";
import type { Millis } from "@/units/case-processing/boundary";
import type { Result } from "@/contracts/types/errors";
import type { JobId, SessionId } from "@/contracts/types/ids";
import { internal } from "@/contracts/server/errors/result";
import { log, logFault } from "@/contracts/server/log/logger";
import { parseInput } from "@/contracts/server/schemas/parse";
import type {
  JobKind,
  ProcessingJobRecord,
  RunStart,
  SessionProcessingRecord,
} from "@/units/case-processing/model/records";
import { isPreparing } from "@/units/case-processing/model/progressView";
import { initialSteps } from "@/units/case-processing/model/steps";
import type { JobPatch, SessionPatch } from "@/units/case-processing/store/store";

/**
 * The boundary of every C9 operation (BR1.3): the input is checked by its strict schema
 * (VALIDATION_FAILED on any mismatch), the body runs, and an unexpected fault becomes INTERNAL,
 * logged without its message. A named failure is logged by its code only, never its reason.
 */
export async function guarded<S extends z.ZodType, T>(
  schema: S,
  raw: unknown,
  body: (input: z.output<S>) => Promise<Result<T>>,
): Promise<Result<T>> {
  const input = parseInput(schema, raw);
  if (!input.ok) {
    log("unit.failure", { code: input.error.code });
    return input;
  }
  try {
    const result = await body(input.value);
    if (!result.ok) log("unit.failure", { code: result.error.code });
    return result;
  } catch (error) {
    logFault("unit.fault", error);
    return internal();
  }
}

/** What a new job is made from. */
export interface NewJob {
  readonly jobId: JobId;
  readonly sessionId: SessionId;
  readonly kind: JobKind;
  readonly start: RunStart;
}

function baseJob(input: NewJob): Omit<ProcessingJobRecord, "state"> {
  return {
    jobId: input.jobId,
    sessionId: input.sessionId,
    kind: input.kind,
    fromStep: input.start.fromStep,
    ...(input.start.onlyFileIds ? { onlyFileIds: [...input.start.onlyFileIds] } : {}),
    steps: initialSteps(input.start.fromStep),
    runFileIds: [],
    originalsReleased: false,
    pagesAnswered: [],
    failedPages: 0,
    hasPhotoPages: false,
    resumeCount: 0,
    leaseToken: 0,
    stopRequested: false,
    releaseMarker: false,
  };
}

/** A job queued now, at the back of the queue (BR2.4). */
export function queuedJob(input: NewJob, now: Millis): ProcessingJobRecord {
  return { ...baseJob(input), state: "queued", queuedAt: now };
}

/** A held follow-up, never queued until the job in front ends (BR2.3). */
export function heldJob(input: NewJob): ProcessingJobRecord {
  return { ...baseJob(input), state: "held" };
}

/** The patch that queues a held job now with `start` (W2 step 5; BR2.3). */
export function queueHeldPatch(start: RunStart, now: Millis): JobPatch {
  return {
    state: "queued",
    queuedAt: now,
    fromStep: start.fromStep,
    onlyFileIds: start.onlyFileIds ? [...start.onlyFileIds] : null,
    steps: initialSteps(start.fromStep),
  };
}

/** The patch that merges a held job's start into `start` (BR2.3). */
export function mergeHeldPatch(start: RunStart): JobPatch {
  return {
    fromStep: start.fromStep,
    onlyFileIds: start.onlyFileIds ? [...start.onlyFileIds] : null,
    steps: initialSteps(start.fromStep),
  };
}

/** The start a held job holds now. */
export function startOfJob(job: Pick<ProcessingJobRecord, "fromStep" | "onlyFileIds">): RunStart {
  return job.onlyFileIds
    ? { fromStep: job.fromStep, onlyFileIds: [...job.onlyFileIds] }
    : { fromStep: job.fromStep };
}

/**
 * The idle bookkeeping when a session that had nothing queued, running or held gets a queued job
 * (observability-design section 2): the idle time so far is added to `idleMs` and `idleSince` is
 * cleared, so the family's time reading a report or deciding on Retry is not counted.
 */
export function leaveIdle(
  processing: SessionProcessingRecord | undefined,
  jobs: readonly ProcessingJobRecord[],
  now: Millis,
): SessionPatch {
  if (!processing || isPreparing(jobs) || processing.idleSince === undefined) return {};
  return { idleMs: processing.idleMs + Math.max(0, now - processing.idleSince), idleSince: null };
}

/** A new SessionProcessing record: the session's first accepted `startJob`. */
export function newProcessing(
  sessionId: SessionId,
  now: Millis,
  photoPagesSeen: boolean,
): SessionProcessingRecord {
  return {
    sessionId,
    rulesFromFallback: false,
    photoPagesSeen,
    revision: 0,
    createdAt: now,
    idleMs: 0,
  };
}

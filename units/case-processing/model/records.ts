// The records case-processing keeps (entities.md; code-generation Step 7): ProcessingJob with its
// five StepStatus values, and SessionProcessing, plus the fields the NFR Design added by change
// note: `releaseMarker`, `recordedEnd` and `requeuedAt` on a job, `idleSince` and `idleMs` on the
// session record (security-design section 5; observability-design section 2). Only IDs, states,
// counts, times, step names, codes and version labels: never page content, a line, an amount, a
// file name or a called unit's reason text (BR1.2). Pure types and vocabulary: no I/O.
import "@/units/case-processing/boundary";
import type { Millis } from "@/units/case-processing/boundary";
import type { CheckRunId, FileId, JobId, PageId, SessionId } from "@/contracts/types/ids";

/** Why a job was created (entities.md `kind`). */
export const JOB_KINDS = ["first", "follow-up", "retry"] as const;
/** A job's kind. */
export type JobKind = (typeof JOB_KINDS)[number];

/** A job's states (functional-spec.md section 6); `held` is internal and never shown (BR6.1). */
export const JOB_STATES = [
  "held",
  "queued",
  "running",
  "completed",
  "failed",
  "timed-out",
  "cancelled",
] as const;
/** A job's state. */
export type JobState = (typeof JOB_STATES)[number];

/** The five steps, in their fixed order (C1 Progress; BR3.1). */
export const STEP_NAMES = ["read", "bill-model", "checks", "findings", "report"] as const;
/** A step's name. */
export type StepName = (typeof STEP_NAMES)[number];

/** The start points of C9 `startJob` and of a run (entities.md `fromStep`). */
export const START_STEPS = ["read", "bill-model", "checks"] as const;
/** A run's start point. */
export type StartStep = (typeof START_STEPS)[number];

/** A step's states, in the C1 Progress vocabulary (entities.md StepStatus). */
export const STEP_STATES = ["pending", "running", "done", "failed"] as const;
/** A step's state. */
export type StepState = (typeof STEP_STATES)[number];

/** Why a job failed or timed out; logged as a code, never shown as text (BR3.9). */
export const FAILURE_CODES = [
  "STEP_FAILED",
  "STEP_TIMEOUT",
  "JOB_TIMEOUT",
  "INTERRUPTED",
  "RULES_UNAVAILABLE",
  "INTERNAL",
] as const;
/** A job's failure code. */
export type FailureCode = (typeof FAILURE_CODES)[number];

/**
 * How a job's reading ended, kept while its originals are released (security-design section 5):
 * the read step finished, the job failed with a code, timed out, or was interrupted.
 */
export const RECORDED_ENDS = [
  "read-done",
  "timed-out",
  "interrupted",
  ...FAILURE_CODES.map((code) => `failed:${code}` as const),
] as const;
/** A recorded end. */
export type RecordedEnd = (typeof RECORDED_ENDS)[number];

/** A check run's purpose, as `runChecks` answers it (CN-CP1; BR3.5). */
export const RUN_PURPOSES = ["first-look", "full"] as const;
/** A run purpose. */
export type RunPurpose = (typeof RUN_PURPOSES)[number];

/** A session's bill kind on its milestones: photographed pages seen, or not (observability section 2). */
export const BILL_KINDS = ["typed", "photo"] as const;
/** A bill kind. */
export type BillKind = (typeof BILL_KINDS)[number];

/** The most files a run reads or releases, and the most a held job gathers (the file limit). */
export const MAX_RUN_FILES = 20;
/** The most pages a run records (the page limit). */
export const MAX_RUN_PAGES = 60;

/** One step of a job (entities.md StepStatus). */
export interface StepStatus {
  readonly step: StepName;
  readonly state: StepState;
  readonly startedAt?: Millis;
  readonly endedAt?: Millis;
}

/** Where a run starts and, for a read of added documents, which files it reads (BR2.3, BR3.2). */
export interface RunStart {
  readonly fromStep: StartStep;
  /** Set only when `fromStep` is `read`; absent means every page document-intake hands over. */
  readonly onlyFileIds?: readonly FileId[];
}

/** ProcessingJob (entities.md) with the change-note fields. */
export interface ProcessingJobRecord {
  readonly jobId: JobId;
  readonly sessionId: SessionId;
  readonly kind: JobKind;
  readonly state: JobState;
  readonly fromStep: StartStep;
  readonly onlyFileIds?: readonly FileId[];
  /** Decides the queue order; kept through a resume (BR2.4, BR5.2). */
  readonly queuedAt?: Millis;
  /** The job's latest entry to the queue after a resume, for the queue-wait metric (R-21). */
  readonly requeuedAt?: Millis;
  /** Set on the first claim and kept through a resume; the 15-minute limit counts from it. */
  readonly startedAt?: Millis;
  readonly finishedAt?: Millis;
  readonly steps: readonly StepStatus[];
  readonly currentStep?: StepName;
  /** The release set, recorded before the first page is read (BR3.2, BR3.3). */
  readonly runFileIds: readonly FileId[];
  readonly originalsReleased: boolean;
  /** Pages whose read result has been recorded in this run (BR5.2). */
  readonly pagesAnswered: readonly PageId[];
  readonly failedPages: number;
  readonly hasPhotoPages: boolean;
  readonly checkRunId?: CheckRunId;
  readonly runPurpose?: RunPurpose;
  readonly findingsRevision?: number;
  readonly ruleLibraryVersion?: string;
  readonly resumeCount: number;
  /** Opaque worker instance ID while running; never a host name or address. */
  readonly leaseHolder?: string;
  /** Raised on every claim and takeover; a write with an older token is refused (BR5.3). */
  readonly leaseToken: number;
  readonly leaseExpiresAt?: Millis;
  /** Set only by cancel; never written by a worker (BR2.7, BR5.3). */
  readonly stopRequested: boolean;
  readonly failureCode?: FailureCode;
  /** Set while the job's originals are being released (security-design section 5). */
  readonly releaseMarker: boolean;
  readonly recordedEnd?: RecordedEnd;
}

/** SessionProcessing (entities.md) with the change-note fields. */
export interface SessionProcessingRecord {
  readonly sessionId: SessionId;
  /** Written once, first writer wins (BR4.1). */
  readonly ruleLibraryVersion?: string;
  readonly rulesFromFallback: boolean;
  /** Never cleared once set (BR2.2, BR6.2). */
  readonly photoPagesSeen: boolean;
  /** Raised by every write that changes the session's set of jobs (BR2.8). */
  readonly revision: number;
  readonly firstLookReadyAt?: Millis;
  readonly reportReadyAt?: Millis;
  /** The session's first accepted `startJob`. */
  readonly createdAt: Millis;
  /** When the session last had no job queued, running or held (observability-design section 2). */
  readonly idleSince?: Millis;
  /** The total of those idle times so far. */
  readonly idleMs: number;
}

/** The exact field names a ProcessingJob may hold; the model test checks nothing else is kept. */
export const PROCESSING_JOB_FIELDS = [
  "jobId",
  "sessionId",
  "kind",
  "state",
  "fromStep",
  "onlyFileIds",
  "queuedAt",
  "requeuedAt",
  "startedAt",
  "finishedAt",
  "steps",
  "currentStep",
  "runFileIds",
  "originalsReleased",
  "pagesAnswered",
  "failedPages",
  "hasPhotoPages",
  "checkRunId",
  "runPurpose",
  "findingsRevision",
  "ruleLibraryVersion",
  "resumeCount",
  "leaseHolder",
  "leaseToken",
  "leaseExpiresAt",
  "stopRequested",
  "failureCode",
  "releaseMarker",
  "recordedEnd",
] as const satisfies readonly (keyof ProcessingJobRecord)[];

/** The exact field names a SessionProcessing may hold. */
export const SESSION_PROCESSING_FIELDS = [
  "sessionId",
  "ruleLibraryVersion",
  "rulesFromFallback",
  "photoPagesSeen",
  "revision",
  "firstLookReadyAt",
  "reportReadyAt",
  "createdAt",
  "idleSince",
  "idleMs",
] as const satisfies readonly (keyof SessionProcessingRecord)[];

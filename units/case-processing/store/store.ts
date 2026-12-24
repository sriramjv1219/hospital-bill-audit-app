// The processing store port (code-generation Step 9; BR2.4, BR2.8, BR4.1, BR5.3, BR9.1; NFR3.8,
// NFR7.6; security-design sections 1 to 4; performance-design section 2). Two stores meet it: the
// in-memory store (test, skeleton and reader-test profiles) and the PostgreSQL store (the database
// job, and every environment once hosting is decided). The operations and the worker see only this
// port, so the same decisions run on both.
//
// Every change to a session's set of jobs is one session step (BR2.8): the store reads the
// session's view, the caller's pure `decide` chooses the answer and the writes, and the store writes
// them in one step that succeeds only if `SessionProcessing.revision` is unchanged, raising it by 1.
// On a changed revision it reads and decides again, at most 3 times, then answers
// STORE_UNAVAILABLE. A work step (one that creates or queues work) checks the closed-session marker
// inside the session lock first and writes nothing for a closed session (security-design section 3).
// A worker step is fenced: it needs the job to exist with the worker's lease token (BR5.3).
import "@/units/case-processing/boundary";
import type { Millis } from "@/units/case-processing/boundary";
import type { Result } from "@/contracts/types/errors";
import type { JobId, SessionId } from "@/contracts/types/ids";
import type {
  ProcessingJobRecord,
  SessionProcessingRecord,
} from "@/units/case-processing/model/records";

/** Which credential a store call uses (security-design section 1). */
export type StoreActor = "operations" | "job";

/** A mutable job field may be set, or cleared with `null` where it is optional. */
type Patch<T, K extends keyof T> = {
  readonly [P in K]?: undefined extends T[P] ? Exclude<T[P], undefined> | null : T[P];
};

/** Every job field a write may change: all but the identity and the session. */
export type JobField = Exclude<keyof ProcessingJobRecord, "jobId" | "sessionId" | "kind">;
/** A change to one job. */
export type JobPatch = Patch<ProcessingJobRecord, JobField>;

/** Every SessionProcessing field a write may change, `revision` aside (the store raises it). */
export type SessionField = Exclude<
  keyof SessionProcessingRecord,
  "sessionId" | "revision" | "createdAt"
>;
/** A change to the session's processing record. */
export type SessionPatch = Patch<SessionProcessingRecord, SessionField>;

/** What a session step reads (inside the session lock, for the PostgreSQL store). */
export interface SessionView {
  readonly sessionId: SessionId;
  readonly processing?: SessionProcessingRecord;
  /** Every job of the session, oldest `queuedAt` first, never-queued jobs last. */
  readonly jobs: readonly ProcessingJobRecord[];
  /** The store's clock at the read, so a decision stamps times the store agrees with. */
  readonly now: Millis;
}

/** The writes of one session step. */
export interface SessionChange {
  /** Creates SessionProcessing; the step fails over and decides again if one appeared meanwhile. */
  readonly createProcessing?: SessionProcessingRecord;
  readonly processing?: SessionPatch;
  readonly insertJobs?: readonly ProcessingJobRecord[];
  readonly updateJobs?: readonly { readonly jobId: JobId; readonly patch: JobPatch }[];
}

/** A session step's decision: the answer, and the writes when there are any. */
export interface SessionDecision<T> {
  readonly result: Result<T>;
  readonly change?: SessionChange;
}

/** How a session step runs. */
export interface SessionStepOptions {
  readonly actor: StoreActor;
  /**
   * A work step: creates or queues work for the session (startJob, the merge, retryJob, the lease
   * check's re-queue). It checks the closed-session marker inside the lock and writes nothing when
   * the marker is there. Cancel, deletion and job ends are not work steps (security-design
   * section 3). The job credential never checks the marker: it has no right on that table.
   */
  readonly work: boolean;
  /** A worker's step: the job must exist with this lease token, or nothing is written (BR5.3). */
  readonly fence?: { readonly jobId: JobId; readonly leaseToken: number };
}

/** What a session step ended with, besides a store failure. */
export type SessionStepAnswer<T> =
  | { readonly kind: "decided"; readonly result: Result<T> }
  /** The session is closed: its deletion has started (work steps only). */
  | { readonly kind: "closed" }
  /** The fenced job is gone or its token moved on: the lease was lost or the session deleted. */
  | { readonly kind: "fenced" };

/** The oldest queued job's age and the queue's length, for the queue gauge (BR8.1). */
export interface QueueGauge {
  readonly queued: number;
  /** Age of the oldest queued job, by `queuedAt`; 0 when the queue is empty. */
  readonly oldestAgeMs: number;
}

/** A worker write's outcome besides a store failure: false when it changed nothing (fenced). */
export type FencedWrite = Result<boolean>;

/** What a worker's rule pin answers: the session's label after the write, or null when fenced. */
export interface PinnedLabel {
  readonly ruleLibraryVersion: string;
  readonly rulesFromFallback: boolean;
}

/** A rate count's route group: the two `POST` routes count together (security-design section 2). */
export type RateGroup = "start" | "progress";

/** The processing store (security-design sections 1 to 6; performance-design section 2). */
export interface ProcessingStore {
  /** The store's clock, which every lease and time comparison uses. */
  now(): Millis;

  /** Reads a session's view outside any step (progress, isPreparing). */
  readSession(sessionId: SessionId): Promise<Result<SessionView>>;
  /** True once the session's deletion has started: the closed-session marker exists. */
  isClosed(sessionId: SessionId): Promise<Result<boolean>>;
  /** One session step (BR2.8), re-decided at most 3 times on a changed revision. */
  sessionStep<T>(
    sessionId: SessionId,
    options: SessionStepOptions,
    decide: (view: SessionView) => SessionDecision<T>,
  ): Promise<Result<SessionStepAnswer<T>>>;

  /**
   * Claims the queued job with the oldest `queuedAt` (ties by `jobId`) in one step that sets it
   * `running`, sets the holder, raises the token, sets the lease and, on the first claim only,
   * `startedAt` (BR2.4, BR5.1). Null when nothing is queued. Two workers never take one job.
   */
  claimNext(holder: string, leaseMs: number): Promise<Result<ProcessingJobRecord | null>>;
  /** Renews a held lease; false when no row changed (lease lost or session deleted): stop. */
  renewLease(jobId: JobId, leaseToken: number, leaseMs: number): Promise<FencedWrite>;
  /** A worker's job write, fenced by its token (BR5.3). False when no row changed. */
  writeJob(jobId: JobId, leaseToken: number, patch: JobPatch): Promise<FencedWrite>;
  /**
   * The worker's rule pin (BR4.1): writes the label only while it is unset and the job's token is
   * current (first writer wins), then answers the session's label; null when fenced.
   */
  pinRuleVersion(
    jobId: JobId,
    leaseToken: number,
    sessionId: SessionId,
    label: PinnedLabel,
  ): Promise<Result<PinnedLabel | null>>;
  /** Sets `photoPagesSeen` with a fenced job write (W4 step 1); false when fenced. */
  markPhotoPagesSeen(jobId: JobId, leaseToken: number, sessionId: SessionId): Promise<FencedWrite>;

  /** Running jobs whose lease ran out, oldest expiry first (W10 step 1). */
  expiredJobs(limit: number): Promise<Result<ProcessingJobRecord[]>>;
  /**
   * Takes over an expired job for the lease check: only while its lease has run out; raises the
   * token and sets a fresh lease held by `holder` (security-design section 4). Null when not expired.
   */
  takeOver(
    jobId: JobId,
    holder: string,
    leaseMs: number,
  ): Promise<Result<ProcessingJobRecord | null>>;
  /** Sessions with a held job and nothing queued or running in front (W10 step 5). */
  strandedHeldSessions(limit: number): Promise<Result<SessionId[]>>;

  /**
   * The route rate count (security-design section 2): one statement that starts a new window with
   * count 1 when the window is older than `windowMs`, and otherwise raises the count. Answers the new
   * count, or "closed" when the session's deletion has started.
   */
  countRate(
    sessionId: SessionId,
    group: RateGroup,
    windowMs: number,
  ): Promise<Result<number | "closed">>;

  /** Deletion step 1: the closed-session marker (kept `markerTtlMs`), expired markers removed. */
  closeSession(sessionId: SessionId, markerTtlMs: number): Promise<Result<void>>;
  /** Deletion step 3: every job, the processing record and the rate counts of the session. */
  deleteSessionRecords(sessionId: SessionId): Promise<Result<void>>;
  /** How many of the session's records remain (deletion step 4). */
  remainingRecords(sessionId: SessionId): Promise<Result<number>>;

  /** The queue gauge (BR8.1). */
  queueGauge(): Promise<Result<QueueGauge>>;
  /** Running jobs held by one worker (the running gauge; BR2.5). */
  runningCount(holder: string): Promise<Result<number>>;
}

/** One worker's heartbeat row (observability-design section 3; review R-02). */
export interface WorkerBeat {
  readonly workerId: string;
  readonly release: string;
  readonly startedAt: Millis;
  /** Set once every scheduled-job registration succeeded. */
  readonly registeredAt?: Millis;
}

/**
 * The worker rows (reliability-design section 6; observability-design section 3): the heartbeat
 * table. The in-memory store has them now; the PostgreSQL statements are in `store/pg/heartbeat.ts`
 * and the run lock in `store/pg/runLock.ts` (code-generation Step 35).
 */
export interface WorkerRowsStore {
  /** Upserts this worker's heartbeat row with `beatAt = now`. */
  beat(beat: WorkerBeat): Promise<Result<void>>;
  /** Workers whose last beat is under `windowMs` old. */
  liveWorkers(windowMs: number): Promise<Result<number>>;
  /** Deletes this worker's row at exit. */
  removeWorker(workerId: string): Promise<Result<void>>;
  /** Deletes rows whose last beat is older than `ageMs` (a day). */
  removeStaleWorkers(ageMs: number): Promise<Result<number>>;
}

/** The most times a session step decides again after a changed revision (BR2.8). */
export const MAX_REDECIDES = 3;

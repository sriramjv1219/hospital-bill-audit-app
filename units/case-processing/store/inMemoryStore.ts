// The in-memory processing store (code-generation Step 9; Q6 A): the store of the test, skeleton
// and reader-test profiles, with the same behaviour as the PostgreSQL store. A session step reads a
// copy of the session's view, lets the caller decide, and writes only if the session's revision is
// unchanged (BR2.8); there is no lock, so two steps that interleave conflict and the later decides
// again, which is exactly what BR2.8 guards against. Writes are checked against the role grants of
// security-design section 1. `fault` and `delay` hooks let tests fail or slow any call.
import "@/units/case-processing/boundary";
import { systemClock, type Millis, type ProcessingClock } from "@/units/case-processing/boundary";
import type { Result } from "@/contracts/types/errors";
import type { JobId, SessionId } from "@/contracts/types/ids";
import { fail, internal, ok, okVoid } from "@/contracts/server/errors/result";
import type {
  ProcessingJobRecord,
  SessionProcessingRecord,
} from "@/units/case-processing/model/records";
import { byQueueOrder, isFinal } from "@/units/case-processing/model/states";
import {
  applyPatch,
  jobPatchAllowed,
  sessionPatchAllowed,
} from "@/units/case-processing/store/grants";
import {
  MAX_REDECIDES,
  type FencedWrite,
  type JobPatch,
  type PinnedLabel,
  type ProcessingStore,
  type QueueGauge,
  type RateGroup,
  type SessionChange,
  type SessionDecision,
  type SessionStepAnswer,
  type SessionStepOptions,
  type SessionView,
  type WorkerBeat,
  type WorkerRowsStore,
} from "@/units/case-processing/store/store";

/** The store calls a hook can name. */
export type StoreOp =
  | "readSession"
  | "isClosed"
  | "sessionStep"
  | "sessionStep.write"
  | "claimNext"
  | "renewLease"
  | "writeJob"
  | "pinRuleVersion"
  | "markPhotoPagesSeen"
  | "expiredJobs"
  | "takeOver"
  | "strandedHeldSessions"
  | "countRate"
  | "closeSession"
  | "deleteSessionRecords"
  | "remainingRecords"
  | "queueGauge"
  | "runningCount"
  | "beat"
  | "liveWorkers"
  | "removeWorker"
  | "removeStaleWorkers";

/** Test hooks: fail a call, or hold it at a point. */
export interface InMemoryStoreHooks {
  /** True to make the call answer STORE_UNAVAILABLE. */
  fault?(op: StoreOp, sessionId?: SessionId): boolean;
  /** Awaited at the start of a call, and in a session step between its read and its write. */
  delay?(op: StoreOp, sessionId?: SessionId, attempt?: number): Promise<void>;
}

/** What the in-memory store is built with. */
export interface InMemoryStoreOptions {
  readonly clock?: ProcessingClock;
  readonly hooks?: InMemoryStoreHooks;
}

interface SessionRows {
  processing?: SessionProcessingRecord;
  readonly jobs: Map<JobId, ProcessingJobRecord>;
}

const UNAVAILABLE = () => fail("STORE_UNAVAILABLE", "processing store unavailable");

/**
 * At most one job of a session is queued or running, and at most one is held (BR2.1, BR2.3): the
 * same rule the PostgreSQL schema enforces with its two deferred exclusion constraints.
 */
export function onePerSession(jobs: readonly ProcessingJobRecord[]): boolean {
  const active = jobs.filter((job) => job.state === "queued" || job.state === "running").length;
  const held = jobs.filter((job) => job.state === "held").length;
  return active <= 1 && held <= 1;
}
const copy = <T>(value: T): T => structuredClone(value);

/** The processing store in memory (ProcessingStore and WorkerRowsStore). */
export class InMemoryProcessingStore implements ProcessingStore, WorkerRowsStore {
  private readonly sessions = new Map<SessionId, SessionRows>();
  private readonly closed = new Map<SessionId, Millis>();
  private readonly rates = new Map<string, { windowStart: Millis; count: number }>();
  private readonly beats = new Map<string, WorkerBeat & { beatAt: Millis }>();
  private readonly clock: ProcessingClock;
  private readonly hooks: InMemoryStoreHooks;

  constructor(options: InMemoryStoreOptions = {}) {
    this.clock = options.clock ?? systemClock;
    this.hooks = options.hooks ?? {};
  }

  now(): Millis {
    return this.clock.now();
  }

  private async enter(op: StoreOp, sessionId?: SessionId): Promise<boolean> {
    await this.hooks.delay?.(op, sessionId);
    return this.hooks.fault?.(op, sessionId) === true;
  }

  private rows(sessionId: SessionId): SessionRows | undefined {
    return this.sessions.get(sessionId);
  }

  private view(sessionId: SessionId): SessionView {
    const rows = this.rows(sessionId);
    return {
      sessionId,
      ...(rows?.processing ? { processing: copy(rows.processing) } : {}),
      jobs: rows ? [...rows.jobs.values()].map(copy).sort(byQueueOrder) : [],
      now: this.clock.now(),
    };
  }

  /**
   * The session's processing record as held now, without the hooks (the unit's synchronous test
   * hook `jobRules`; never used by a job or an operation).
   */
  peekProcessing(sessionId: SessionId): SessionProcessingRecord | undefined {
    const processing = this.rows(sessionId)?.processing;
    return processing ? copy(processing) : undefined;
  }

  /** A job as held now, without the hooks (tests; never used by a job or an operation). */
  peekJob(jobId: JobId): ProcessingJobRecord | undefined {
    const found = this.findJob(jobId);
    return found ? copy(found.job) : undefined;
  }

  async readSession(sessionId: SessionId): Promise<Result<SessionView>> {
    if (await this.enter("readSession", sessionId)) return UNAVAILABLE();
    return ok(this.view(sessionId));
  }

  async isClosed(sessionId: SessionId): Promise<Result<boolean>> {
    if (await this.enter("isClosed", sessionId)) return UNAVAILABLE();
    return ok(this.closed.has(sessionId));
  }

  private fenceHolds(sessionId: SessionId, fence: SessionStepOptions["fence"]): boolean {
    if (!fence) return true;
    const job = this.rows(sessionId)?.jobs.get(fence.jobId);
    return job !== undefined && job.leaseToken === fence.leaseToken;
  }

  async sessionStep<T>(
    sessionId: SessionId,
    options: SessionStepOptions,
    decide: (view: SessionView) => SessionDecision<T>,
  ): Promise<Result<SessionStepAnswer<T>>> {
    if (options.actor === "job" && options.work) return internal("the job role never starts work");
    for (let attempt = 0; attempt <= MAX_REDECIDES; attempt += 1) {
      if (await this.enter("sessionStep", sessionId)) return UNAVAILABLE();
      if (options.work && this.closed.has(sessionId)) return ok({ kind: "closed" });
      if (!this.fenceHolds(sessionId, options.fence)) return ok({ kind: "fenced" });
      const view = this.view(sessionId);
      let decision: SessionDecision<T>;
      try {
        decision = decide(view);
      } catch {
        return internal("a session step's decision failed");
      }
      if (!decision.change) return ok({ kind: "decided", result: decision.result });
      await this.hooks.delay?.("sessionStep.write", sessionId, attempt);
      if (this.hooks.fault?.("sessionStep.write", sessionId) === true) return UNAVAILABLE();
      if (options.work && this.closed.has(sessionId)) return ok({ kind: "closed" });
      if (!this.fenceHolds(sessionId, options.fence)) return ok({ kind: "fenced" });
      const written = this.write(sessionId, view, decision.change, options);
      if (written === "conflict") continue;
      if (written !== "ok") return written;
      return ok({ kind: "decided", result: decision.result });
    }
    return fail("STORE_UNAVAILABLE", "the session changed on every try");
  }

  /** Applies a change if the revision is unchanged; "conflict" makes the step decide again. */
  private write(
    sessionId: SessionId,
    view: SessionView,
    change: SessionChange,
    options: SessionStepOptions,
  ): "ok" | "conflict" | Result<never> {
    const rows = this.rows(sessionId) ?? { jobs: new Map<JobId, ProcessingJobRecord>() };
    const current = rows.processing;
    if (change.createProcessing) {
      if (options.actor !== "operations") return internal("only the operations role creates");
      if (current) return "conflict";
    } else {
      if (!current) {
        // A worker never creates the record; with it gone the session was deleted (BR5.3).
        return options.actor === "job" ? internal("no processing record") : "conflict";
      }
      if (current.revision !== view.processing?.revision) return "conflict";
    }
    if (change.processing && !sessionPatchAllowed(options.actor, change.processing)) {
      return internal("a write outside the role's processing columns");
    }
    if (change.insertJobs?.length && options.actor !== "operations") {
      return internal("only the operations role inserts jobs");
    }
    if (change.insertJobs?.some((job) => job.sessionId !== sessionId || rows.jobs.has(job.jobId))) {
      return internal("a job of another session, or one already held");
    }
    const updates: [ProcessingJobRecord, JobPatch][] = [];
    for (const { jobId, patch } of change.updateJobs ?? []) {
      const job = rows.jobs.get(jobId);
      if (!job || isFinal(job.state)) return "conflict";
      const target = options.fence?.jobId === jobId ? "own" : "held";
      if (options.actor === "job" && target === "held" && job.state !== "held") return "conflict";
      if (!jobPatchAllowed(options.actor, target, patch)) {
        return internal("a write outside the role's job columns");
      }
      updates.push([job, patch]);
    }
    const nextJobs = new Map(rows.jobs);
    for (const job of change.insertJobs ?? []) nextJobs.set(job.jobId, copy(job));
    for (const [job, patch] of updates) nextJobs.set(job.jobId, applyPatch(job, copy(patch)));
    if (!onePerSession([...nextJobs.values()])) {
      return internal("a session would hold two active or two held jobs");
    }
    const base = change.createProcessing ?? current!;
    const nextProcessing = applyPatch(base, change.processing ?? {});
    this.sessions.set(sessionId, {
      processing: { ...nextProcessing, revision: (current?.revision ?? -1) + 1 },
      jobs: nextJobs,
    });
    return "ok";
  }

  private allJobs(): ProcessingJobRecord[] {
    return [...this.sessions.values()].flatMap((rows) => [...rows.jobs.values()]);
  }

  private findJob(jobId: JobId): { rows: SessionRows; job: ProcessingJobRecord } | undefined {
    for (const rows of this.sessions.values()) {
      const job = rows.jobs.get(jobId);
      if (job) return { rows, job };
    }
    return undefined;
  }

  async claimNext(holder: string, leaseMs: number): Promise<Result<ProcessingJobRecord | null>> {
    if (await this.enter("claimNext")) return UNAVAILABLE();
    const next = this.allJobs()
      .filter((job) => job.state === "queued")
      .sort(byQueueOrder)[0];
    if (!next) return ok(null);
    const now = this.clock.now();
    const claimed: ProcessingJobRecord = {
      ...next,
      state: "running",
      leaseHolder: holder,
      leaseToken: next.leaseToken + 1,
      leaseExpiresAt: now + leaseMs,
      startedAt: next.startedAt ?? now,
    };
    this.rows(next.sessionId)!.jobs.set(next.jobId, claimed);
    return ok(copy(claimed));
  }

  async renewLease(jobId: JobId, leaseToken: number, leaseMs: number): Promise<FencedWrite> {
    if (await this.enter("renewLease")) return UNAVAILABLE();
    const found = this.findJob(jobId);
    if (!found || found.job.leaseToken !== leaseToken || found.job.state !== "running") {
      return ok(false);
    }
    found.rows.jobs.set(jobId, { ...found.job, leaseExpiresAt: this.clock.now() + leaseMs });
    return ok(true);
  }

  async writeJob(jobId: JobId, leaseToken: number, patch: JobPatch): Promise<FencedWrite> {
    if (await this.enter("writeJob")) return UNAVAILABLE();
    if (!jobPatchAllowed("job", "own", patch)) return internal("a write outside the job columns");
    const found = this.findJob(jobId);
    if (!found || found.job.leaseToken !== leaseToken || isFinal(found.job.state)) return ok(false);
    found.rows.jobs.set(jobId, applyPatch(found.job, copy(patch)));
    return ok(true);
  }

  async pinRuleVersion(
    jobId: JobId,
    leaseToken: number,
    sessionId: SessionId,
    label: PinnedLabel,
  ): Promise<Result<PinnedLabel | null>> {
    if (await this.enter("pinRuleVersion", sessionId)) return UNAVAILABLE();
    const rows = this.rows(sessionId);
    const job = rows?.jobs.get(jobId);
    if (!rows?.processing || !job || job.leaseToken !== leaseToken) return ok(null);
    if (rows.processing.ruleLibraryVersion === undefined) {
      rows.processing = {
        ...rows.processing,
        ruleLibraryVersion: label.ruleLibraryVersion,
        rulesFromFallback: label.rulesFromFallback,
      };
    }
    const stored: PinnedLabel = {
      ruleLibraryVersion: rows.processing.ruleLibraryVersion!,
      rulesFromFallback: rows.processing.rulesFromFallback,
    };
    rows.jobs.set(jobId, { ...job, ruleLibraryVersion: stored.ruleLibraryVersion });
    return ok(stored);
  }

  async markPhotoPagesSeen(
    jobId: JobId,
    leaseToken: number,
    sessionId: SessionId,
  ): Promise<FencedWrite> {
    if (await this.enter("markPhotoPagesSeen", sessionId)) return UNAVAILABLE();
    const rows = this.rows(sessionId);
    const job = rows?.jobs.get(jobId);
    if (!rows?.processing || !job || job.leaseToken !== leaseToken) return ok(false);
    rows.processing = { ...rows.processing, photoPagesSeen: true };
    return ok(true);
  }

  async expiredJobs(limit: number): Promise<Result<ProcessingJobRecord[]>> {
    if (await this.enter("expiredJobs")) return UNAVAILABLE();
    const now = this.clock.now();
    return ok(
      this.allJobs()
        .filter((job) => job.state === "running" && (job.leaseExpiresAt ?? 0) < now)
        .sort((a, b) => (a.leaseExpiresAt ?? 0) - (b.leaseExpiresAt ?? 0))
        .slice(0, limit)
        .map(copy),
    );
  }

  async takeOver(
    jobId: JobId,
    holder: string,
    leaseMs: number,
  ): Promise<Result<ProcessingJobRecord | null>> {
    if (await this.enter("takeOver")) return UNAVAILABLE();
    const found = this.findJob(jobId);
    const now = this.clock.now();
    if (!found || found.job.state !== "running" || (found.job.leaseExpiresAt ?? 0) >= now) {
      return ok(null);
    }
    const taken: ProcessingJobRecord = {
      ...found.job,
      leaseToken: found.job.leaseToken + 1,
      leaseHolder: holder,
      leaseExpiresAt: now + leaseMs,
    };
    found.rows.jobs.set(jobId, taken);
    return ok(copy(taken));
  }

  async strandedHeldSessions(limit: number): Promise<Result<SessionId[]>> {
    if (await this.enter("strandedHeldSessions")) return UNAVAILABLE();
    const stranded: SessionId[] = [];
    for (const [sessionId, rows] of this.sessions) {
      const jobs = [...rows.jobs.values()];
      const held = jobs.some((job) => job.state === "held");
      const front = jobs.some((job) => job.state === "queued" || job.state === "running");
      if (held && !front) stranded.push(sessionId);
    }
    return ok(stranded.sort().slice(0, limit));
  }

  async countRate(
    sessionId: SessionId,
    group: RateGroup,
    windowMs: number,
  ): Promise<Result<number | "closed">> {
    if (await this.enter("countRate", sessionId)) return UNAVAILABLE();
    if (this.closed.has(sessionId)) return ok("closed");
    const key = `${sessionId}|${group}`;
    const now = this.clock.now();
    const row = this.rates.get(key);
    const next =
      !row || row.windowStart <= now - windowMs
        ? { windowStart: now, count: 1 }
        : { windowStart: row.windowStart, count: row.count + 1 };
    this.rates.set(key, next);
    return ok(next.count);
  }

  async closeSession(sessionId: SessionId, markerTtlMs: number): Promise<Result<void>> {
    if (await this.enter("closeSession", sessionId)) return UNAVAILABLE();
    const now = this.clock.now();
    for (const [id, closedAt] of this.closed) {
      if (closedAt < now - markerTtlMs) this.closed.delete(id);
    }
    if (!this.closed.has(sessionId)) this.closed.set(sessionId, now);
    return okVoid();
  }

  async deleteSessionRecords(sessionId: SessionId): Promise<Result<void>> {
    if (await this.enter("deleteSessionRecords", sessionId)) return UNAVAILABLE();
    this.sessions.delete(sessionId);
    for (const group of ["start", "progress"] as const) this.rates.delete(`${sessionId}|${group}`);
    return okVoid();
  }

  async remainingRecords(sessionId: SessionId): Promise<Result<number>> {
    if (await this.enter("remainingRecords", sessionId)) return UNAVAILABLE();
    const rows = this.rows(sessionId);
    const rates = (["start", "progress"] as const).filter((g) =>
      this.rates.has(`${sessionId}|${g}`),
    ).length;
    return ok((rows?.jobs.size ?? 0) + (rows?.processing ? 1 : 0) + rates);
  }

  async queueGauge(): Promise<Result<QueueGauge>> {
    if (await this.enter("queueGauge")) return UNAVAILABLE();
    const queued = this.allJobs().filter((job) => job.state === "queued");
    const oldest = Math.min(...queued.map((job) => job.queuedAt ?? Number.MAX_SAFE_INTEGER));
    return ok({
      queued: queued.length,
      oldestAgeMs: queued.length === 0 ? 0 : Math.max(0, this.clock.now() - oldest),
    });
  }

  async runningCount(holder: string): Promise<Result<number>> {
    if (await this.enter("runningCount")) return UNAVAILABLE();
    return ok(
      this.allJobs().filter((job) => job.state === "running" && job.leaseHolder === holder).length,
    );
  }

  async beat(beat: WorkerBeat): Promise<Result<void>> {
    if (await this.enter("beat")) return UNAVAILABLE();
    this.beats.set(beat.workerId, { ...beat, beatAt: this.clock.now() });
    return okVoid();
  }

  async liveWorkers(windowMs: number): Promise<Result<number>> {
    if (await this.enter("liveWorkers")) return UNAVAILABLE();
    const now = this.clock.now();
    return ok([...this.beats.values()].filter((b) => now - b.beatAt < windowMs).length);
  }

  async removeWorker(workerId: string): Promise<Result<void>> {
    if (await this.enter("removeWorker")) return UNAVAILABLE();
    this.beats.delete(workerId);
    return okVoid();
  }

  async removeStaleWorkers(ageMs: number): Promise<Result<number>> {
    if (await this.enter("removeStaleWorkers")) return UNAVAILABLE();
    const now = this.clock.now();
    let removed = 0;
    for (const [id, b] of this.beats) {
      if (now - b.beatAt > ageMs) {
        this.beats.delete(id);
        removed += 1;
      }
    }
    return ok(removed);
  }

  /** Raises a session's revision outside any step, as a concurrent writer would (tests). */
  bumpRevision(sessionId: SessionId): void {
    const rows = this.rows(sessionId);
    if (rows?.processing) {
      rows.processing = { ...rows.processing, revision: rows.processing.revision + 1 };
    }
  }
}

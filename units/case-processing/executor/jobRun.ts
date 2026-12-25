// One claimed job as its worker runs it (functional-spec.md W3 steps 4 to 6; BR3.7, BR3.8, BR3.10,
// BR5.3; code-generation Step 21). It keeps the worker's copy of the job, writes it only through
// the store's token-fenced job write (one write at a time, so two pages answered together never
// overwrite each other's progress), and offers the two check points every step uses: before each
// step and after each call to another unit, the job stops on `stopRequested` and stops without
// writing when its lease token is no longer current or its records are gone. The worker's lease
// keeper can also stop it (a renewal that changed no row, or none succeeded for 40 s): the stop
// signal marks the run lost at once, and a call or a reading in progress stops waiting for it.
import "@/units/case-processing/boundary";
import type { Millis, ProcessingClock, Sleep } from "@/units/case-processing/boundary";
import type { Result } from "@/contracts/types/errors";
import type { ProcessingSettings } from "@/contracts/server/config/processingConfig";
import { log } from "@/contracts/server/log/logger";
import { raceDeadline } from "@/units/case-processing/executor/deadline";
import { jobDeadline } from "@/units/case-processing/model/limits";
import type {
  ProcessingJobRecord,
  StepName,
  StepStatus,
} from "@/units/case-processing/model/records";
import { applyPatch } from "@/units/case-processing/store/grants";
import type { JobPatch, ProcessingStore } from "@/units/case-processing/store/store";

/** Why a job stopped before its step ended. */
export type Halt =
  /** `stopRequested` was seen: the job ends cancelled. */
  | { readonly kind: "stop" }
  /** The lease token moved on or the records are gone: stop without writing (BR5.3). */
  | { readonly kind: "lost" }
  /** A called unit answered SESSION_INVALID: deletion started; stop without writing. */
  | { readonly kind: "session-invalid" }
  /** The job passed its 15 minutes from `startedAt` (BR3.8). */
  | { readonly kind: "job-timeout" }
  /** The step passed its limit (BR3.7). */
  | { readonly kind: "step-timeout" };

/** What a raced, checked call to another unit gave. */
export type Called<T> = { readonly kind: "answered"; readonly result: Result<T> } | Halt;

/** What a run needs from the worker. */
export interface JobRunDeps {
  readonly store: ProcessingStore;
  readonly clock: ProcessingClock;
  readonly sleep: Sleep;
  readonly settings: ProcessingSettings;
}

/** The worker's copy of one claimed job. */
export class JobRun {
  private current: ProcessingJobRecord;
  private writes: Promise<unknown> = Promise.resolve();
  private lostLease = false;
  private readonly lostController = new AbortController();

  /**
   * @param stop fired by the worker's lease keeper when the lease is lost (reliability-design
   *   section 3), or by a release task's limit: the run is then lost and writes nothing more.
   */
  constructor(
    private readonly deps: JobRunDeps,
    claimed: ProcessingJobRecord,
    stop?: AbortSignal,
  ) {
    this.current = claimed;
    if (stop?.aborted) this.markLost();
    else stop?.addEventListener("abort", () => this.markLost(), { once: true });
  }

  /** Aborted once the run is lost, so a call or a reading in progress stops waiting. */
  get lostSignal(): AbortSignal {
    return this.lostController.signal;
  }

  /** The job as the worker last wrote it. */
  get job(): ProcessingJobRecord {
    return this.current;
  }

  get token(): number {
    return this.current.leaseToken;
  }

  /** True once a write was refused: every later write is skipped. */
  get lost(): boolean {
    return this.lostLease;
  }

  now(): Millis {
    return this.deps.clock.now();
  }

  /** When the job passes its running time (BR3.8); `startedAt` is set on the first claim. */
  jobDeadline(): Millis {
    return jobDeadline(this.current.startedAt ?? this.now(), this.deps.settings.durations);
  }

  /** Marks the lease lost (a renewal or a write found the token gone, or the keeper stopped it). */
  markLost(): void {
    this.lostLease = true;
    if (!this.lostController.signal.aborted) this.lostController.abort();
  }

  /**
   * A fenced write of the job (BR5.3), after every earlier one. True when it changed the job; false
   * (and the job is lost) when the token moved on, the records are gone or the store failed.
   */
  write(patch: JobPatch): Promise<boolean> {
    return this.update(() => patch);
  }

  /**
   * A fenced write whose patch is worked out from the job as it stands once every earlier write
   * has finished, so concurrent page results add to each other instead of overwriting.
   */
  update(patchOf: (job: ProcessingJobRecord) => JobPatch): Promise<boolean> {
    const next = this.writes.then(async () => {
      if (this.lostLease) return false;
      const patch = patchOf(this.current);
      const written = await this.deps.store.writeJob(this.current.jobId, this.token, patch);
      if (!written.ok) log("unit.failure", { code: written.error.code });
      if (!written.ok || !written.value) {
        this.markLost();
        return false;
      }
      this.current = applyPatch(this.current, patch);
      return true;
    });
    this.writes = next.catch(() => undefined);
    return next;
  }

  /** Waits for the writes already started. */
  async settled(): Promise<void> {
    await this.writes;
  }

  /** Updates the worker's copy after a write made elsewhere (the rule pin, a session step). */
  adopt(patch: JobPatch): void {
    this.current = applyPatch(this.current, patch);
  }

  /**
   * The check point (W3 step 5; BR3.10): reads the job's record. Gone, or with another token: lost.
   * `stopRequested`: stop. A store failure counts as lost, so the job stops without writing and the
   * lease check resumes it (functional-spec section 9).
   */
  async checkPoint(): Promise<Halt | undefined> {
    if (this.lostLease) return { kind: "lost" };
    const view = await this.deps.store.readSession(this.current.sessionId);
    const record = view.ok
      ? view.value.jobs.find((j) => j.jobId === this.current.jobId)
      : undefined;
    if (!record || record.leaseToken !== this.token) {
      this.markLost();
      return { kind: "lost" };
    }
    return record.stopRequested ? { kind: "stop" } : undefined;
  }

  /**
   * A call to another unit raced against the earlier of `stepDeadline` and the job's deadline, then
   * the check point. A late answer is dropped (NFR1.5); SESSION_INVALID stops the job.
   */
  async call<T>(fn: () => Promise<Result<T>>, stepDeadline?: Millis): Promise<Called<T>> {
    const job = this.jobDeadline();
    const deadline = stepDeadline === undefined ? job : Math.min(stepDeadline, job);
    if (this.lostLease) return { kind: "lost" };
    const raced = await this.untilLost(
      raceDeadline(fn, deadline, this.deps.clock, this.deps.sleep),
    );
    if (raced === "lost") return { kind: "lost" };
    if (raced.kind === "late") {
      return deadline === job ? { kind: "job-timeout" } : { kind: "step-timeout" };
    }
    const halt = await this.checkPoint();
    if (halt) return halt;
    if (!raced.result.ok && raced.result.error.code === "SESSION_INVALID") {
      return { kind: "session-invalid" };
    }
    return raced;
  }

  /** Waits for `work`, or answers "lost" as soon as the run is lost (the call is left to settle). */
  untilLost<T>(work: Promise<T>): Promise<T | "lost"> {
    const signal = this.lostController.signal;
    if (signal.aborted) return Promise.resolve("lost");
    let onLost!: () => void;
    const lost = new Promise<"lost">((resolve) => {
      onLost = () => resolve("lost");
      signal.addEventListener("abort", onLost, { once: true });
    });
    return Promise.race([work, lost]).finally(() => signal.removeEventListener("abort", onLost));
  }

  /** The steps with one step changed. */
  stepsWith(step: StepName, change: Partial<StepStatus>): StepStatus[] {
    return this.current.steps.map((s) => (s.step === step ? { ...s, ...change } : s));
  }

  /** Writes `step` running with its start time (W3 step 4). */
  startStep(step: StepName): Promise<boolean> {
    const now = this.now();
    const steps = this.current.steps.map((s) =>
      s.step === step ? { step, state: "running" as const, startedAt: now } : s,
    );
    return this.write({ steps, currentStep: step });
  }

  /** When `step` started, as written. */
  stepStartedAt(step: StepName): Millis {
    return this.current.steps.find((s) => s.step === step)?.startedAt ?? this.now();
  }
}

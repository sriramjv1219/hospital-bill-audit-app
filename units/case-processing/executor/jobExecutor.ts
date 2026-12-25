// The job executor (functional-spec.md W3 steps 3 to 9, W4 to W6; BR3.1 to BR3.10, BR4.1, BR4.2;
// NFR1.5, NFR3.7, NFR6.1, NFR8.5; performance-design section 6; Infrastructure Design R-13;
// code-generation Step 21). It runs one claimed job to its end:
//   1. The session's rule snapshot: with no label stored, `pinSnapshot` and the first-writer-wins
//      pin (a loser reads the stored label with `snapshotAt`); with a label, `snapshotAt`. A failure
//      ends the job `failed` RULES_UNAVAILABLE before any step, nothing read or released.
//   2. The steps in their fixed order from the first one not done. Before each step and after each
//      call it checks `stopRequested` and its lease; every call is raced against its step limit and
//      the 15 minutes from `startedAt`, and a late answer is dropped.
//   3. The end: one fenced session step (executor/jobEnd.ts). A failure or time-out while reading
//      first records the unanswered pages failed and releases the originals (BR3.3). A lost lease,
//      or a called unit's SESSION_INVALID, stops the job without writing anything more.
// Check outcomes, page images and readings stay in this run's memory and are dropped at its end.
import "@/units/case-processing/boundary";
import type { RuleSnapshot } from "@/contracts/types/shapes";
import { logFault, log } from "@/contracts/server/log/logger";
import { endJob, type JobEnd } from "@/units/case-processing/executor/jobEnd";
import { JobRun, type Halt } from "@/units/case-processing/executor/jobRun";
import { billModelStep } from "@/units/case-processing/executor/steps/billModel";
import { checksStep } from "@/units/case-processing/executor/steps/checks";
import { findingsStep, reportStep } from "@/units/case-processing/executor/steps/findingsReport";
import { readStep, releaseDepsOf } from "@/units/case-processing/executor/steps/read";
import type {
  ExecutorDeps,
  RunMemory,
  StepContext,
  StepOutcome,
} from "@/units/case-processing/executor/steps/types";
import type {
  FailureCode,
  ProcessingJobRecord,
  RecordedEnd,
  StepName,
} from "@/units/case-processing/model/records";
import { STEP_NAMES } from "@/units/case-processing/model/records";
import { initialSteps, stateOf } from "@/units/case-processing/model/steps";
import { RELEASED, releaseOriginals } from "@/units/case-processing/release/releaseCoordinator";
import {
  alertBuildStepFailed,
  logCancelled,
  logStepDone,
  logStepFailed,
} from "@/units/case-processing/telemetry/events";

const STEPS: Readonly<Record<StepName, (context: StepContext) => Promise<StepOutcome>>> = {
  read: readStep,
  "bill-model": billModelStep,
  checks: checksStep,
  findings: findingsStep,
  report: reportStep,
};

/** How the run stopped short of an end write. */
type Stopped = { readonly kind: "lost" } | { readonly kind: "session-invalid" };

/** What the executor is built with: the executor deps and an optional queue listener. */
export interface JobExecutorDeps extends ExecutorDeps {
  /** Told when a job end queued the session's held follow-up. */
  readonly onQueued?: () => void;
}

/** Runs claimed jobs to their end. */
export class JobExecutor {
  constructor(private readonly deps: JobExecutorDeps) {}

  /**
   * Runs one claimed job; never rejects. `stop` is the lease keeper's signal: once it fires the job
   * stops without writing anything more (reliability-design section 3).
   */
  async run(claimed: ProcessingJobRecord, stop?: AbortSignal): Promise<void> {
    // Steps before `fromStep` are done; a resumed job keeps the steps the lease check wrote (BR3.1).
    const steps = claimed.resumeCount === 0 ? initialSteps(claimed.fromStep) : claimed.steps;
    const run = new JobRun(this.deps, { ...claimed, steps }, stop);
    const memory: RunMemory = { unrecorded: [] };
    let end: JobEnd | Stopped;
    try {
      end = await this.execute(run, memory);
    } catch (error) {
      logFault("unit.fault", error, { jobId: claimed.jobId });
      end = {
        kind: "failed",
        code: "INTERNAL",
        ...(run.job.currentStep ? { step: run.job.currentStep } : {}),
      };
    }
    await this.finish(run, memory, end);
  }

  private async execute(run: JobRun, memory: RunMemory): Promise<JobEnd | Stopped> {
    // The first write: the steps as this run starts them, fenced like every other.
    if (!(await run.write({ steps: run.job.steps }))) return { kind: "lost" };
    const snapshot = await this.snapshotFor(run);
    if ("kind" in snapshot) return snapshot;
    const context: StepContext = { run, deps: this.deps, snapshot: snapshot.value, memory };
    for (const step of STEP_NAMES) {
      if (stateOf(run.job.steps, step) === "done") continue;
      const halt = await run.checkPoint();
      if (halt) return this.endOfHalt(halt, step);
      if (run.now() >= run.jobDeadline()) return { kind: "timed-out", step };
      if (!(await run.startStep(step))) return { kind: "lost" };
      const outcome = await STEPS[step](context);
      const durationMs = Math.max(0, run.now() - run.stepStartedAt(step));
      if (outcome.kind === "done") {
        const now = run.now();
        const written = await run.write({
          ...outcome.patch,
          steps: run.stepsWith(step, { state: "done", endedAt: now }),
        });
        if (!written) return { kind: "lost" };
        logStepDone(run.job.jobId, step, durationMs);
        continue;
      }
      const end = this.endOfOutcome(outcome, step);
      if (end.kind === "failed" || end.kind === "timed-out") {
        const reason = end.kind === "failed" ? end.code : "JOB_TIMEOUT";
        logStepFailed(run.job.jobId, step, durationMs, reason);
        alertBuildStepFailed(step, reason);
      }
      return end;
    }
    return { kind: "completed" };
  }

  private endOfHalt(halt: Halt, step: StepName): JobEnd | Stopped {
    switch (halt.kind) {
      case "stop":
        return { kind: "cancelled" };
      case "lost":
      case "session-invalid":
        return halt;
      case "job-timeout":
        return { kind: "timed-out", step };
      case "step-timeout":
        return { kind: "failed", code: "STEP_TIMEOUT", step };
    }
  }

  private endOfOutcome(outcome: StepOutcome, step: StepName): JobEnd | Stopped {
    if (outcome.kind === "failed") {
      const code: FailureCode = outcome.code;
      return { kind: "failed", code, step, ...(outcome.patch ? { patch: outcome.patch } : {}) };
    }
    if (outcome.kind === "done") return { kind: "completed" };
    return this.endOfHalt(outcome, step);
  }

  /** The run's snapshot (BR4.1, BR4.2), or how the job ends instead. */
  private async snapshotFor(run: JobRun): Promise<{ value: RuleSnapshot } | JobEnd | Stopped> {
    const { store, units } = this.deps;
    const { sessionId, jobId } = run.job;
    const view = await store.readSession(sessionId);
    if (!view.ok) return { kind: "lost" };
    const label = view.value.processing?.ruleLibraryVersion;
    if (label === undefined) {
      const pinned = await run.call(() => units.rules.pinSnapshot());
      if (pinned.kind !== "answered") return this.endOfHalt(pinned, "read");
      if (!pinned.result.ok) return { kind: "failed", code: "RULES_UNAVAILABLE" };
      const snapshot = pinned.result.value.snapshot;
      const stored = await store.pinRuleVersion(jobId, run.token, sessionId, {
        ruleLibraryVersion: snapshot.ruleLibraryVersion,
        rulesFromFallback: pinned.result.value.usedFallback,
      });
      if (!stored.ok || !stored.value) {
        run.markLost();
        return { kind: "lost" };
      }
      run.adopt({ ruleLibraryVersion: stored.value.ruleLibraryVersion });
      // First writer wins: a run that lost the pin reads the stored label (BR4.1).
      if (stored.value.ruleLibraryVersion === snapshot.ruleLibraryVersion)
        return { value: snapshot };
      return this.snapshotAt(run, stored.value.ruleLibraryVersion);
    }
    return this.snapshotAt(run, label);
  }

  private async snapshotAt(
    run: JobRun,
    label: string,
  ): Promise<{ value: RuleSnapshot } | JobEnd | Stopped> {
    const read = await run.call(() =>
      this.deps.units.rules.snapshotAt({ ruleLibraryVersion: label }),
    );
    if (read.kind !== "answered") return this.endOfHalt(read, "read");
    if (!read.result.ok) return { kind: "failed", code: "RULES_UNAVAILABLE" };
    if (run.job.ruleLibraryVersion !== label) {
      if (!(await run.write({ ruleLibraryVersion: label }))) return { kind: "lost" };
    }
    return { value: read.result.value };
  }

  /** The end write, after the release a failed or timed-out read needs (BR3.3). */
  private async finish(run: JobRun, memory: RunMemory, end: JobEnd | Stopped): Promise<void> {
    await run.settled();
    if (end.kind === "lost") return;
    if (end.kind === "session-invalid") {
      // Deletion started: nothing more is written; the evidence is the code only (NFR10.1).
      logCancelled(run.job.jobId, "SESSION_INVALID");
      return;
    }
    let final: JobEnd = end;
    if (this.needsRelease(run, end)) {
      const recorded: RecordedEnd = end.kind === "timed-out" ? "timed-out" : `failed:${end.code}`;
      const released = await releaseOriginals(run, releaseDepsOf(this.deps), recorded, {
        ...(memory.pages ? { pages: memory.pages } : {}),
        unrecorded: memory.unrecorded,
      });
      if (!released) return;
      final = { ...end, patch: { ...end.patch, ...RELEASED } };
    }
    if (run.lost) return;
    const written = await endJob(
      this.deps.store,
      run.job,
      final,
      memory.purpose ?? run.job.runPurpose,
      this.deps.onQueued,
    );
    if (!written.ok) log("unit.failure", { code: written.error.code, jobId: run.job.jobId });
  }

  /** A failure or time-out before the read step finished, with a release set not yet released. */
  private needsRelease(
    run: JobRun,
    end: JobEnd,
  ): end is Extract<JobEnd, { kind: "failed" | "timed-out" }> {
    if (end.kind !== "failed" && end.kind !== "timed-out") return false;
    const job = run.job;
    return (
      !job.originalsReleased && job.runFileIds.length > 0 && stateOf(job.steps, "read") !== "done"
    );
  }
}

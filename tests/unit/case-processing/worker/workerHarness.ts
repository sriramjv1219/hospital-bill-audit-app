// The harness of the lease-check and release-task tests (code-generation Step 39): the executor
// harness's in-memory store and stub units on the real clock under Jest's fake timers, with the
// worker's lease keeper, release tasks and lease check. A test puts a job in the state a killed
// worker would leave it in, moves the store's clock past its lease, and runs one check. Synthetic
// sessions, files and pages only.
import type { JobId } from "@/contracts/types/ids";
import { setLogDestination } from "@/contracts/server/log/logger";
import type { ProcessingJobRecord } from "@/units/case-processing/model/records";
import { ReleaseTasks, type ReleaseTaskOutcome } from "@/units/case-processing/release/releaseTask";
import type { JobPatch } from "@/units/case-processing/store/store";
import { LeaseChecker } from "@/units/case-processing/worker/leaseChecker";
import { LeaseKeeper } from "@/units/case-processing/worker/leaseKeeper";
import { executorHarness, type Script } from "../executor/harness";

/** Log lines written during the test. */
export function captureLogs() {
  const lines: string[] = [];
  setLogDestination({ write: (line: string) => void lines.push(line) });
  return {
    lines,
    events: (name: string) => lines.filter((l) => l.includes(`"event":"${name}"`)),
    stop: () => setLogDestination(undefined),
  };
}

/** A harness with a lease check of worker `w-check`. */
export function checkerHarness(options: Parameters<typeof executorHarness>[0] = {}) {
  const h = executorHarness(options);
  let queued = 0;
  const done: [JobId, ReleaseTaskOutcome][] = [];
  const keeper = new LeaseKeeper({ store: h.store, settings: h.settings });
  const tasks = new ReleaseTasks({
    store: h.store,
    settings: h.settings,
    intake: h.units.intake,
    keeper,
    onQueued: () => void (queued += 1),
    onDone: (jobId, outcome) => done.push([jobId, outcome]),
  });
  const checker = new LeaseChecker({
    store: h.store,
    settings: h.settings,
    holder: "w-check",
    tasks,
    onQueued: () => void (queued += 1),
  });
  const d = h.settings.durations;

  /** Writes fields onto a job as cp_operations would (resumeCount, the marker, stopRequested). */
  async function setAsOperations(job: ProcessingJobRecord, patch: JobPatch): Promise<void> {
    const answer = await h.store.sessionStep(
      job.sessionId,
      { actor: "operations", work: false, fence: { jobId: job.jobId, leaseToken: job.leaseToken } },
      () => ({
        result: { ok: true, value: true },
        change: { updateJobs: [{ jobId: job.jobId, patch }] },
      }),
    );
    if (!answer.ok || answer.value.kind !== "decided") throw new Error("operations write refused");
  }

  /** Writes fields onto a job as its worker would (cp_job, fenced). */
  async function setAsWorker(job: ProcessingJobRecord, patch: JobPatch): Promise<void> {
    const written = await h.store.writeJob(job.jobId, job.leaseToken, patch);
    if (!written.ok || !written.value) throw new Error("worker write refused");
  }

  /** A job claimed by a worker that then stopped at `step`, with `patch` applied as it left it. */
  async function killedAt(
    step: "read" | "bill-model" | "checks" | "findings" | "report",
    over: {
      from?: "read" | "bill-model" | "checks";
      worker?: JobPatch;
      operations?: JobPatch;
    } = {},
  ): Promise<ProcessingJobRecord> {
    await h.start(over.from ?? "read");
    const job = await h.claim();
    const order = ["read", "bill-model", "checks", "findings", "report"] as const;
    const at = order.indexOf(step);
    const now = Date.now();
    await setAsWorker(job, {
      currentStep: step,
      steps: order.map((name, i) =>
        i < at
          ? { step: name, state: "done", startedAt: now, endedAt: now }
          : i === at
            ? { step: name, state: "running", startedAt: now }
            : { step: name, state: "pending" },
      ),
      ...(at > 0 ? { originalsReleased: true, runFileIds: [h.fileId] } : {}),
      ...over.worker,
    });
    if (over.operations) await setAsOperations(job, over.operations);
    return (await h.job(job.jobId))!;
  }

  /** Moves the store's clock past the job's lease without firing any timer. */
  function expire(ms = d.lease + 1): void {
    jest.setSystemTime(Date.now() + ms);
  }

  return {
    ...h,
    h,
    d,
    keeper,
    tasks,
    checker,
    done,
    get queued() {
      return queued;
    },
    setAsOperations,
    setAsWorker,
    killedAt,
    expire,
    /** Lets release tasks finish under the fake timers. */
    async settleTasks(stepMs = 100, limitMs = 5 * 60_000): Promise<void> {
      for (let waited = 0; tasks.size > 0 && waited <= limitMs; waited += stepMs) {
        await jest.advanceTimersByTimeAsync(stepMs);
      }
      await tasks.idle();
    },
  };
}

export type { Script };

// case-processing code-generation Step 39: the scheduled-job scheduler (functional-spec.md W11
// step 2; BR7.1; NFR3.5, NFR3.11; reliability-design sections 5 and 6). Jest's fake timers drive the
// real clock; the contracts' in-memory run lock stands for `scheduled_job_run` (its SQL twin is
// tested in the database job). Synthetic jobs count their runs; no bill content anywhere.
import {
  defaultProcessingSettings,
  readProcessingSettings,
} from "@/contracts/server/config/processingConfig";
import type { ScheduledJob } from "@/contracts/types/interfaces/c6";
import { ok } from "@/contracts/server/errors/result";
import { InMemoryRunLock } from "@/contracts/server/jobs/runLock";
import { ScheduledJobScheduler } from "@/units/case-processing/worker/scheduledJobScheduler";
import { WorkerCore } from "@/units/case-processing/worker/workerCore";
import { executorHarness } from "../executor/harness";
import { captureLogs } from "./workerHarness";

let logs: ReturnType<typeof captureLogs>;
beforeEach(() => {
  jest.useFakeTimers();
  logs = captureLogs();
});
afterEach(() => {
  logs.stop();
  jest.useRealTimers();
});

const settings = defaultProcessingSettings("test");
const d = settings.durations;
const MINUTE = 60_000;

/** A synthetic job that counts its runs and may take `takesMs` (fake) to finish. */
function countingJob(name: string, intervalSeconds: number, takesMs = 0) {
  const runs: number[] = [];
  const signals: AbortSignal[] = [];
  const job: ScheduledJob = {
    name,
    schedule: intervalSeconds === 60 ? "every minute" : "hourly",
    intervalSeconds,
    run: async (signal?: AbortSignal) => {
      runs.push(Date.now());
      if (signal) signals.push(signal);
      if (takesMs) await new Promise((resolve) => setTimeout(resolve, takesMs));
      return ok({ processed: 1 });
    },
  };
  return { job, runs, signals };
}

function lockOf() {
  return new InMemoryRunLock({ leaseMs: d.runLockLease, dueToleranceMs: d.dueTolerance });
}

function schedulerOf(lock: InMemoryRunLock, holder = "w-a", s = settings) {
  return new ScheduledJobScheduler({ settings: s, lock, holder });
}

describe("the scheduled-job scheduler (NFR3.11)", () => {
  it("[S21] the one-minute jobs still run every minute beside an hourly job taking 10 minutes, and processing goes on", async () => {
    const lock = lockOf();
    const scheduler = schedulerOf(lock);
    const sweep = countingJob("session-idle-sweep", 60);
    const deletion = countingJob("consented-record-deletion", 60);
    const hourly = countingJob("access-log-retention", 3600, 10 * MINUTE);
    for (const j of [sweep, deletion, hourly])
      expect(scheduler.runner.register(j.job).ok).toBe(true);
    // A processing job runs on the same worker meanwhile, with a slow (50 s) checks step.
    const h = executorHarness({ script: { delayMs: { runChecks: 50_000 } } });
    const core = new WorkerCore({
      store: h.store,
      settings: h.settings,
      units: h.units,
      holder: "w-a",
    });
    await h.start("bill-model");
    scheduler.start();
    core.start();
    await jest.advanceTimersByTimeAsync(12 * MINUTE + 100);
    expect(sweep.runs).toHaveLength(13);
    expect(deletion.runs).toHaveLength(13);
    expect(hourly.runs).toHaveLength(1);
    for (let i = 1; i < sweep.runs.length; i += 1) {
      expect(sweep.runs[i]! - sweep.runs[i - 1]!).toBe(MINUTE);
    }
    expect((await h.session()).jobs[0]!.state).toBe("completed");
    scheduler.stopStarting();
    await core.stop();
  });

  it("ticks once at once when started", async () => {
    const scheduler = schedulerOf(lockOf());
    const sweep = countingJob("session-idle-sweep", 60);
    scheduler.runner.register(sweep.job);
    scheduler.start();
    await jest.advanceTimersByTimeAsync(1);
    expect(sweep.runs).toHaveLength(1);
    expect(scheduler.started).toBe(true);
    scheduler.stopStarting();
  });

  it("two workers on one lock: each job runs once per interval and never on both", async () => {
    const lock = lockOf();
    const sweep = countingJob("session-idle-sweep", 60, 20_000);
    let concurrent = 0;
    let maxConcurrent = 0;
    const run = sweep.job.run;
    const watched: ScheduledJob = {
      ...sweep.job,
      run: async (signal) => {
        concurrent += 1;
        maxConcurrent = Math.max(maxConcurrent, concurrent);
        try {
          return await run(signal);
        } finally {
          concurrent -= 1;
        }
      },
    };
    const a2 = schedulerOf(lock, "w-a");
    const b2 = schedulerOf(lock, "w-b");
    a2.runner.register(watched);
    b2.runner.register(watched);
    a2.start();
    await jest.advanceTimersByTimeAsync(500);
    b2.start();
    await jest.advanceTimersByTimeAsync(10 * MINUTE);
    expect(maxConcurrent).toBe(1);
    expect(sweep.runs.length).toBeGreaterThanOrEqual(10);
    expect(sweep.runs.length).toBeLessThanOrEqual(11);
    a2.stopStarting();
    b2.stopStarting();
  });

  it("the holder dies during a one-minute job: another worker runs it within 2 minutes", async () => {
    const lock = lockOf();
    const dead = countingJob("session-idle-sweep", 60, 60 * MINUTE);
    const a = schedulerOf(lock, "w-a");
    a.runner.register(dead.job);
    a.start();
    await jest.advanceTimersByTimeAsync(10);
    expect(lock.holderOf("session-idle-sweep")).toBe("w-a");
    // w-a dies: its ticks and renewals stop (the run's own promise never settles).
    a.stopStarting();
    jest.clearAllTimers();
    const diedAt = Date.now();
    const alive = countingJob("session-idle-sweep", 60);
    const b = schedulerOf(lock, "w-b");
    b.runner.register(alive.job);
    b.start();
    await jest.advanceTimersByTimeAsync(2 * MINUTE);
    expect(alive.runs.length).toBeGreaterThanOrEqual(1);
    expect(alive.runs[0]! - diedAt).toBeLessThanOrEqual(2 * MINUTE);
    b.stopStarting();
  });

  it("the holder dies during an hourly job: the lost run is taken at once, not at the next hour", async () => {
    const lock = lockOf();
    const a = schedulerOf(lock, "w-a");
    a.runner.register(countingJob("access-log-retention", 3600, 10 * 60 * MINUTE).job);
    a.start();
    await jest.advanceTimersByTimeAsync(10);
    a.stopStarting();
    jest.clearAllTimers();
    const diedAt = Date.now();
    const alive = countingJob("access-log-retention", 3600);
    const b = schedulerOf(lock, "w-b");
    b.runner.register(alive.job);
    b.start();
    await jest.advanceTimersByTimeAsync(2 * MINUTE);
    expect(alive.runs).toHaveLength(1);
    expect(alive.runs[0]! - diedAt).toBeLessThanOrEqual(2 * MINUTE);
    b.stopStarting();
  });

  it("ticks jittered by up to 3 s still run the one-minute jobs every tick (the 5 s due tolerance)", async () => {
    const lock = lockOf();
    const scheduler = schedulerOf(lock);
    const sweep = countingJob("session-idle-sweep", 60);
    scheduler.runner.register(sweep.job);
    // A timer only ever fires late: each tick lands 0 to 3 s after its nominal time.
    const jitters = [0, 2_900, 100, 3_000, 0, 2_500, 3_000, 0];
    let at = Date.now();
    for (const jitter of jitters) {
      jest.setSystemTime(at + jitter);
      await scheduler.runner.runDue(Date.now());
      at += MINUTE;
      jest.setSystemTime(at);
    }
    expect(sweep.runs).toHaveLength(jitters.length);
  });

  it("the missed-run check reads the last start from the lock, across a restart", async () => {
    const lock = lockOf();
    const first = schedulerOf(lock, "w-a");
    first.runner.register(countingJob("session-idle-sweep", 60).job);
    await first.runner.runDue(Date.now());
    // The worker restarts 3 minutes later: a fresh runner, the same stored last start.
    jest.setSystemTime(Date.now() + 3 * MINUTE);
    const restarted = schedulerOf(lock, "w-b");
    restarted.runner.register(countingJob("session-idle-sweep", 60).job);
    await restarted.runner.runDue(Date.now());
    expect(logs.events("alert.scheduled-job-missed")).toHaveLength(1);
  });

  it("no missed-run alert on a fresh lock or within two intervals", async () => {
    const lock = lockOf();
    const scheduler = schedulerOf(lock);
    scheduler.runner.register(countingJob("session-idle-sweep", 60).job);
    await scheduler.runner.runDue(Date.now());
    jest.setSystemTime(Date.now() + MINUTE + 30_000);
    await scheduler.runner.runDue(Date.now());
    expect(logs.events("alert.scheduled-job-missed")).toHaveLength(0);
  });

  it("stopStarting (the drain): no run starts after it, a run in progress ends and keeps its lock renewed", async () => {
    const lock = lockOf();
    const scheduler = schedulerOf(lock);
    const slow = countingJob("session-idle-sweep", 60, 2 * MINUTE);
    scheduler.runner.register(slow.job);
    scheduler.start();
    await jest.advanceTimersByTimeAsync(10);
    scheduler.stopStarting();
    await jest.advanceTimersByTimeAsync(MINUTE + 30_000);
    expect(lock.holderOf("session-idle-sweep")).toBe("w-a");
    expect(scheduler.inFlight).toBe(1);
    await jest.advanceTimersByTimeAsync(MINUTE);
    expect(scheduler.inFlight).toBe(0);
    expect(slow.runs).toHaveLength(1);
    await jest.advanceTimersByTimeAsync(5 * MINUTE);
    expect(slow.runs).toHaveLength(1);
  });

  it("idle answers true once the runs end, and false at its limit", async () => {
    const scheduler = schedulerOf(lockOf());
    scheduler.runner.register(countingJob("session-idle-sweep", 60, 30_000).job);
    scheduler.start();
    await jest.advanceTimersByTimeAsync(10);
    scheduler.stopStarting();
    const poll = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
    const short = scheduler.idle(1_000, poll);
    await jest.advanceTimersByTimeAsync(1_500);
    expect(await short).toBe(false);
    const long = scheduler.idle(60_000, poll);
    await jest.advanceTimersByTimeAsync(31_000);
    expect(await long).toBe(true);
  });

  it("a renewal that finds the lock lost fires the run's stop signal", async () => {
    const lock = lockOf();
    const scheduler = schedulerOf(lock);
    const slow = countingJob("session-idle-sweep", 60, 5 * MINUTE);
    scheduler.runner.register(slow.job);
    scheduler.start();
    await jest.advanceTimersByTimeAsync(10);
    // Another holder took the row over (its lease ran out while the store was out of reach).
    jest.setSystemTime(Date.now() + d.runLockLease + 1);
    expect(await lock.take("session-idle-sweep", 0, "w-other")).not.toBeNull();
    await jest.advanceTimersByTimeAsync(d.runLockRenew + 10);
    expect(slow.signals[0]!.aborted).toBe(true);
    expect(logs.events("scheduled-job.lock-lost")).toHaveLength(1);
    scheduler.stopStarting();
  });

  it("a failing job raises its alert and the other jobs still run", async () => {
    const scheduler = schedulerOf(lockOf());
    const good = countingJob("session-idle-sweep", 60);
    scheduler.runner.register(good.job);
    scheduler.runner.register({
      name: "consented-record-deletion",
      schedule: "every minute",
      intervalSeconds: 60,
      run: async () => ({ ok: false, error: { code: "STORE_UNAVAILABLE", reason: "synthetic" } }),
    });
    scheduler.start();
    await jest.advanceTimersByTimeAsync(2 * MINUTE + 10);
    expect(good.runs).toHaveLength(3);
    expect(logs.events("alert.scheduled-job-failed")).toHaveLength(3);
  });

  it("a run lock that cannot be reached skips that tick; the next tick runs the job", async () => {
    const lock = lockOf();
    let down = true;
    const take = lock.take.bind(lock);
    lock.take = async (...args) => {
      if (down) throw new Error("synthetic outage");
      return take(...args);
    };
    const scheduler = schedulerOf(lock);
    const sweep = countingJob("session-idle-sweep", 60);
    scheduler.runner.register(sweep.job);
    scheduler.start();
    await jest.advanceTimersByTimeAsync(10);
    expect(sweep.runs).toHaveLength(0);
    down = false;
    await jest.advanceTimersByTimeAsync(MINUTE);
    expect(sweep.runs).toHaveLength(1);
    expect(logs.lines.some((l) => l.includes("synthetic outage"))).toBe(false);
    scheduler.stopStarting();
  });

  it("a finished one-minute job is not run again before its interval, less the tolerance", async () => {
    const lock = lockOf();
    const scheduler = schedulerOf(lock);
    const sweep = countingJob("session-idle-sweep", 60);
    scheduler.runner.register(sweep.job);
    await scheduler.runner.runDue(Date.now());
    jest.setSystemTime(Date.now() + MINUTE - d.dueTolerance - 1);
    await scheduler.runner.runDue(Date.now());
    expect(sweep.runs).toHaveLength(1);
    jest.setSystemTime(Date.now() + 2);
    await scheduler.runner.runDue(Date.now());
    expect(sweep.runs).toHaveLength(2);
  });

  it("at the 1/10 time scale a 60 s job runs every 6 s, its registration checked on 60 s", async () => {
    const scaled = readProcessingSettings({ profile: "test", timeScale: "0.1" });
    if (!scaled.ok) throw new Error("settings");
    const lock = new InMemoryRunLock({
      leaseMs: scaled.value.durations.runLockLease,
      dueToleranceMs: scaled.value.durations.dueTolerance,
    });
    const scheduler = schedulerOf(lock, "w-a", scaled.value);
    const sweep = countingJob("session-idle-sweep", 60);
    expect(scheduler.runner.register(sweep.job).ok).toBe(true);
    expect(scheduler.runner.register({ ...countingJob("too-fast", 6).job }).ok).toBe(false);
    scheduler.start();
    await jest.advanceTimersByTimeAsync(60_000 + 10);
    expect(sweep.runs).toHaveLength(11);
    scheduler.stopStarting();
  });
});

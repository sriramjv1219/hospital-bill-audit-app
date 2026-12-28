// case-processing code-generation Step 39: the drain (NFR3.5; reliability-design section 5;
// infrastructure-specification review R-06). The whole separate worker on the in-memory store, run
// lock and heartbeat rows, with stub units and Jest's fake timers: on the stop signal it stops
// claiming and starting scheduled runs, keeps leases, gauges and the heartbeat, waits for its work up
// to the drain time, then deletes its heartbeat row. Synthetic data only.
import {
  defaultProcessingSettings,
  readProcessingSettings,
  type ProcessingSettings,
} from "@/contracts/server/config/processingConfig";
import { ok } from "@/contracts/server/errors/result";
import { InMemoryRunLock } from "@/contracts/server/jobs/runLock";
import type { ScheduledJob } from "@/contracts/types/interfaces/c6";
import { DrainController } from "@/units/case-processing/worker/drain";
import { ProcessingWorker } from "@/units/case-processing/worker/processingWorker";
import { executorHarness, type Script } from "../executor/harness";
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

const MINUTE = 60_000;

function workerOf(
  options: { script?: Script; jobs?: ScheduledJob[]; settings?: ProcessingSettings } = {},
) {
  const h = executorHarness(options.script ? { script: options.script } : {});
  const settings = options.settings ?? h.settings;
  const lock = new InMemoryRunLock({
    leaseMs: settings.durations.runLockLease,
    dueToleranceMs: settings.durations.dueTolerance,
  });
  const worker = new ProcessingWorker({
    store: h.store,
    rows: h.store,
    lock,
    settings,
    composition: { units: h.units, scheduledJobs: async () => ok(options.jobs ?? []) },
    workerId: "w-drain",
    release: "v-test",
  });
  return { h, worker, lock, settings };
}

describe("the drain (NFR3.5)", () => {
  it("with nothing running it stops at once and deletes its heartbeat row", async () => {
    const { h, worker } = workerOf();
    expect((await worker.start()).ok).toBe(true);
    expect(await h.store.liveWorkers(MINUTE)).toEqual({ ok: true, value: 1 });
    const draining = worker.drain();
    await jest.advanceTimersByTimeAsync(1_000);
    expect(await draining).toBe("idle");
    expect(await h.store.liveWorkers(MINUTE)).toEqual({ ok: true, value: 0 });
  });

  it("stops claiming: a job queued during the drain is left for another worker", async () => {
    const { h, worker } = workerOf({ script: { delayMs: { runChecks: 20_000 } } });
    await worker.start();
    await h.start("bill-model");
    worker.core.wake();
    await jest.advanceTimersByTimeAsync(10);
    const draining = worker.drain();
    const { newSession } = await import("../support");
    const other = newSession();
    const { startJob } = await import("@/units/case-processing/operations/startJob");
    await startJob(h.operations, { sessionId: other, from: "bill-model" });
    await jest.advanceTimersByTimeAsync(30_000);
    expect(await draining).toBe("idle");
    const view = await h.store.readSession(other);
    expect(view.ok && view.value.jobs[0]!.state).toBe("queued");
    expect((await h.session()).jobs[0]!.state).toBe("completed");
  });

  it("waits for a running job, keeping its lease renewed, and the job completes with no resume", async () => {
    const { h, worker } = workerOf({ script: { delayMs: { buildBillModel: 50_000 } } });
    await worker.start();
    await h.start("bill-model");
    worker.core.wake();
    await jest.advanceTimersByTimeAsync(10);
    let done = false;
    const draining = worker.drain().then(() => void (done = true));
    await jest.advanceTimersByTimeAsync(45_000);
    expect(done).toBe(false);
    expect(await h.store.expiredJobs(10)).toEqual({ ok: true, value: [] });
    await jest.advanceTimersByTimeAsync(20_000);
    await draining;
    expect((await h.session()).jobs[0]).toMatchObject({ state: "completed", resumeCount: 0 });
  });

  it("keeps the queue gauge every minute and the heartbeat through the drain", async () => {
    const { h, worker } = workerOf({
      script: { delayMs: { buildBillModel: 55_000, runChecks: 55_000 } },
    });
    await worker.start();
    // A job of about two minutes: two 55 s steps.
    await h.start("bill-model");
    worker.core.wake();
    await jest.advanceTimersByTimeAsync(10);
    const queueBefore = logs.events("case-processing.queue").length;
    const beatsBefore = logs.events("case-processing.workers").length;
    const draining = worker.drain();
    await jest.advanceTimersByTimeAsync(2 * MINUTE + 10);
    await draining;
    expect(logs.events("case-processing.queue").length).toBeGreaterThan(queueBefore);
    expect(logs.events("case-processing.workers").length).toBeGreaterThan(beatsBefore);
  });

  it("ends at the drain time with a job still running: the job is left to the lease check", async () => {
    const scaled = readProcessingSettings({ profile: "test", drainSeconds: "50" });
    if (!scaled.ok) throw new Error("settings");
    const { h, worker, settings } = workerOf({
      script: { gate: { buildBillModel: () => new Promise(() => {}) } },
      settings: scaled.value,
    });
    await worker.start();
    await h.start("bill-model");
    worker.core.wake();
    await jest.advanceTimersByTimeAsync(10);
    const startedAt = Date.now();
    const draining = worker.drain();
    await jest.advanceTimersByTimeAsync(settings.drainMs + 10);
    expect(await draining).toBe("drain-time");
    expect(Date.now() - startedAt).toBeGreaterThanOrEqual(settings.drainMs);
    // Its lease is no longer renewed: it runs out for another worker's check.
    jest.setSystemTime(Date.now() + settings.durations.lease + 1);
    const expired = await h.store.expiredJobs(10);
    expect(expired.ok && expired.value).toHaveLength(1);
  });

  it("stops starting scheduled runs; a run in progress keeps its lock and ends", async () => {
    const runs: number[] = [];
    const slow: ScheduledJob = {
      name: "session-idle-sweep",
      schedule: "every minute",
      intervalSeconds: 60,
      run: async () => {
        runs.push(Date.now());
        await new Promise((r) => setTimeout(r, 90_000));
        return ok({ processed: 1 });
      },
    };
    const { worker, lock } = workerOf({ jobs: [slow] });
    await worker.start();
    await jest.advanceTimersByTimeAsync(10);
    expect(runs).toHaveLength(1);
    const draining = worker.drain();
    await jest.advanceTimersByTimeAsync(80_000);
    expect(lock.holderOf("session-idle-sweep")).toBe("w-drain");
    await jest.advanceTimersByTimeAsync(20_000);
    expect(await draining).toBe("idle");
    expect(runs).toHaveLength(1);
  });

  it("fires the stop signal of a scheduled run in progress, which returns at once (session-privacy NFR3.13)", async () => {
    const seen: { signal?: AbortSignal } = {};
    let returnedAt = 0;
    const watching: ScheduledJob = {
      name: "session-idle-sweep",
      schedule: "every minute",
      intervalSeconds: 60,
      run: async (signal?: AbortSignal) => {
        seen.signal = signal;
        // Starts new work every second until its stop signal fires, as the idle sweep does.
        while (!signal?.aborted) await new Promise((r) => setTimeout(r, 1_000));
        returnedAt = Date.now();
        return ok({ processed: 0 });
      },
    };
    const { worker, lock } = workerOf({ jobs: [watching] });
    await worker.start();
    await jest.advanceTimersByTimeAsync(10);
    expect(seen.signal?.aborted).toBe(false);
    const drainStartedAt = Date.now();
    const draining = worker.drain();
    expect(seen.signal?.aborted).toBe(true);
    await jest.advanceTimersByTimeAsync(2_000);
    expect(await draining).toBe("idle");
    expect(returnedAt - drainStartedAt).toBeLessThanOrEqual(1_000);
    // The run ended normally: its lock was finished, not left to expire.
    expect(lock.holderOf("session-idle-sweep")).toBeUndefined();
  });

  it("a second stop signal joins the drain already running", async () => {
    const { worker } = workerOf();
    await worker.start();
    const first = worker.drain();
    expect(worker.drain()).toBe(first);
    await jest.advanceTimersByTimeAsync(1_000);
    await first;
    expect(worker.drainer.started).toBe(true);
  });

  it("the controller races the work against the drain time and always finishes", async () => {
    const order: string[] = [];
    const controller = new DrainController({
      drainMs: 1_000,
      parts: {
        stopClaiming: () => order.push("claims"),
        stopStartingRuns: () => order.push("runs"),
        workIdle: () => new Promise(() => {}),
        finish: async () => void order.push("finish"),
      },
    });
    const outcome = controller.drain();
    await jest.advanceTimersByTimeAsync(1_000);
    expect(await outcome).toBe("drain-time");
    expect(order).toEqual(["claims", "runs", "finish"]);
  });

  it("with the drain at its 50 s floor a typical job still finishes", async () => {
    const floor = readProcessingSettings({ profile: "test", drainSeconds: "50" });
    if (!floor.ok) throw new Error("settings");
    expect(floor.value.drainMs).toBe(50_000);
    expect(readProcessingSettings({ profile: "test", drainSeconds: "49" }).ok).toBe(false);
    const { h, worker } = workerOf({
      settings: floor.value,
      script: { delayMs: { runChecks: 10_000 } },
    });
    await worker.start();
    await h.start("checks");
    worker.core.wake();
    await jest.advanceTimersByTimeAsync(10);
    const draining = worker.drain();
    await jest.advanceTimersByTimeAsync(15_000);
    expect(await draining).toBe("idle");
    expect((await h.session()).jobs[0]!.state).toBe("completed");
    void defaultProcessingSettings;
  });

  it("closes what the composition opened at the end", async () => {
    const h = executorHarness();
    let closed = 0;
    const worker = new ProcessingWorker({
      store: h.store,
      rows: h.store,
      lock: new InMemoryRunLock(),
      settings: h.settings,
      composition: {
        units: h.units,
        scheduledJobs: async () => ok([]),
        close: async () => void (closed += 1),
      },
      workerId: "w-close",
      release: "v",
    });
    await worker.start();
    const draining = worker.drain();
    await jest.advanceTimersByTimeAsync(1_000);
    await draining;
    await worker.drain();
    expect(closed).toBe(1);
  });
});

describe("the drain: more cases", () => {
  it("waits for a release task in progress", async () => {
    const { h, worker } = workerOf({ script: { delayMs: { releaseOriginal: 20_000 } } });
    await worker.start();
    await h.start("read");
    const job = await h.claim();
    await h.store.writeJob(job.jobId, job.leaseToken, {
      runFileIds: [h.fileId],
      releaseMarker: true,
      recordedEnd: "read-done",
    });
    jest.setSystemTime(Date.now() + h.settings.durations.lease + 1);
    await worker.core.checker.check();
    expect(worker.core.tasks.size).toBe(1);
    let done = false;
    const draining = worker.drain().then(() => void (done = true));
    await jest.advanceTimersByTimeAsync(10_000);
    expect(done).toBe(false);
    await jest.advanceTimersByTimeAsync(15_000);
    await draining;
    expect(h.released).toEqual([h.fileId]);
  });

  it("keeps the lease check running during the drain", async () => {
    const { h, worker } = workerOf({ script: { delayMs: { runChecks: 50_000 } } });
    await worker.start();
    await h.start("checks");
    worker.core.wake();
    await jest.advanceTimersByTimeAsync(10);
    let checks = 0;
    const check = worker.core.checker.check.bind(worker.core.checker);
    worker.core.checker.check = () => {
      checks += 1;
      return check();
    };
    const draining = worker.drain();
    await jest.advanceTimersByTimeAsync(55_000);
    await draining;
    expect(checks).toBeGreaterThan(0);
  });

  it("deletes the heartbeat row even when the drain time runs out", async () => {
    const short = readProcessingSettings({ profile: "test", drainSeconds: "50" });
    if (!short.ok) throw new Error("settings");
    const { h, worker } = workerOf({
      settings: short.value,
      script: { gate: { runChecks: () => new Promise(() => {}) } },
    });
    await worker.start();
    await h.start("checks");
    worker.core.wake();
    await jest.advanceTimersByTimeAsync(10);
    const draining = worker.drain();
    await jest.advanceTimersByTimeAsync(short.value.drainMs + 10);
    expect(await draining).toBe("drain-time");
    expect(await h.store.liveWorkers(MINUTE)).toEqual({ ok: true, value: 0 });
  });

  it("stops the gauges and the heartbeat once it has finished", async () => {
    const { worker } = workerOf();
    await worker.start();
    const draining = worker.drain();
    await jest.advanceTimersByTimeAsync(1_000);
    await draining;
    const gauges = logs.events("case-processing.queue").length;
    const beats = logs.events("case-processing.workers").length;
    await jest.advanceTimersByTimeAsync(5 * MINUTE);
    expect(logs.events("case-processing.queue")).toHaveLength(gauges);
    expect(logs.events("case-processing.workers")).toHaveLength(beats);
  });

  it("a due scheduled job does not start once the drain began", async () => {
    const runs: number[] = [];
    const quick: ScheduledJob = {
      name: "session-idle-sweep",
      schedule: "every minute",
      intervalSeconds: 60,
      run: async () => {
        runs.push(Date.now());
        return ok({ processed: 0 });
      },
    };
    const { h, worker } = workerOf({
      jobs: [quick],
      script: { delayMs: { buildBillModel: 55_000, runChecks: 55_000 } },
    });
    await worker.start();
    await h.start("bill-model");
    worker.core.wake();
    await jest.advanceTimersByTimeAsync(10);
    expect(runs).toHaveLength(1);
    const draining = worker.drain();
    await jest.advanceTimersByTimeAsync(2 * MINUTE + 10);
    await draining;
    expect(runs).toHaveLength(1);
  });
});

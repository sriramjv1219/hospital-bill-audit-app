// case-processing code-generation Step 26: the worker inside the app process (BR7.1, BR7.3;
// NFR7.7; TS-3) and the unit facade that starts it. Stub units and synthetic pages only.
import { defaultProcessingSettings } from "@/contracts/server/config/processingConfig";
import { setLogDestination } from "@/contracts/server/log/logger";
import { createCaseProcessing } from "@/units/case-processing";
import { startJob } from "@/units/case-processing/operations/startJob";
import {
  InAppWorker,
  InAppWorkerRefused,
  inAppWorkerAllowed,
} from "@/units/case-processing/worker/inAppWorker";
import { executorHarness } from "../executor/harness";
import { newSession } from "../support";

let logged: string[];
beforeEach(() => {
  jest.useFakeTimers();
  logged = [];
  setLogDestination({ write: (line: string) => void logged.push(line) });
});
afterEach(() => {
  setLogDestination(undefined);
  jest.useRealTimers();
});
const events = (name: string) => logged.filter((l) => l.includes(`"event":"${name}"`));

/** A worker over a fresh harness's store and stub units. */
function workerOf(script: Parameters<typeof executorHarness>[0] = {}) {
  const h = executorHarness(script);
  const worker = new InAppWorker({ store: h.store, settings: h.settings, units: h.units });
  const operations = { ...h.operations, onQueued: () => worker.wake() };
  return { h, worker, operations };
}

describe("the in-app worker", () => {
  it("runs only in the test, skeleton and reader-test profiles (NFR7.7)", () => {
    expect(inAppWorkerAllowed("test")).toBe(true);
    expect(inAppWorkerAllowed("skeleton")).toBe(true);
    expect(inAppWorkerAllowed("reader-test")).toBe(true);
    expect(inAppWorkerAllowed("launch")).toBe(false);
  });

  it("refuses to be built in the launch profile", () => {
    const h = executorHarness();
    expect(
      () =>
        new InAppWorker({
          store: h.store,
          settings: defaultProcessingSettings("launch"),
          units: h.units,
        }),
    ).toThrow(InAppWorkerRefused);
  });

  it("refuses a unit built with the other units in launch: only the separate worker runs jobs", () => {
    const h = executorHarness();
    expect(() => createCaseProcessing({ profile: "launch", units: h.units })).toThrow(
      InAppWorkerRefused,
    );
    expect(() => createCaseProcessing({ profile: "launch" })).not.toThrow();
  });

  it("claims a job as soon as it is queued and runs it to the end", async () => {
    const { h, worker, operations } = workerOf();
    worker.start();
    const started = await startJob(operations, { sessionId: h.sessionId, from: "read" });
    expect(started.ok).toBe(true);
    await jest.advanceTimersByTimeAsync(100);
    await worker.settled(h.sessionId);
    const [job] = (await h.session()).jobs;
    expect(job!.state).toBe("completed");
    expect(events("job.claimed")).toHaveLength(1);
    await worker.stop();
  });

  it("finds a job queued without a wake on its next 5 s look", async () => {
    const { h, worker } = workerOf();
    worker.start();
    await startJob(h.operations, { sessionId: h.sessionId, from: "read" });
    await jest.advanceTimersByTimeAsync(1_000);
    expect((await h.session()).jobs[0]!.state).toBe("queued");
    await jest.advanceTimersByTimeAsync(h.settings.durations.claimLook);
    expect((await h.session()).jobs[0]!.state).not.toBe("queued");
    await worker.stop();
  });

  it("runs at most maxConcurrentJobs at once, in queue order", async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const { h, worker } = workerOf({ script: { gate: { buildBillModel: () => gate } } });
    // Three sessions on one store: runs from bill-model need no pages, so any session will do.
    worker.start();
    for (const sessionId of [h.sessionId, newSession(), newSession()]) {
      await startJob(h.operations, { sessionId, from: "bill-model" });
    }
    worker.wake();
    await jest.advanceTimersByTimeAsync(50);
    expect(worker.runningJobs).toBe(h.settings.maxConcurrentJobs);
    release();
    await jest.advanceTimersByTimeAsync(5_000);
    expect(worker.runningJobs).toBe(0);
    await worker.stop();
  });

  it("resolves settled at once for a session with no job", async () => {
    const { h, worker } = workerOf();
    await expect(worker.settled(h.sessionId)).resolves.toBeUndefined();
  });

  it("stops claiming once stopped, and settled no longer waits", async () => {
    const { h, worker, operations } = workerOf();
    await worker.stop();
    await startJob(operations, { sessionId: h.sessionId, from: "read" });
    await jest.advanceTimersByTimeAsync(10_000);
    expect((await h.session()).jobs[0]!.state).toBe("queued");
    await expect(worker.settled(h.sessionId)).resolves.toBeUndefined();
  });

  it("waits for its running jobs when stopped", async () => {
    const { h, worker, operations } = workerOf({ script: { delayMs: { runChecks: 2_000 } } });
    worker.start();
    await startJob(operations, { sessionId: h.sessionId, from: "read" });
    await jest.advanceTimersByTimeAsync(100);
    let stopped = false;
    const stopping = worker.stop().then(() => void (stopped = true));
    await jest.advanceTimersByTimeAsync(500);
    expect(stopped).toBe(false);
    await jest.advanceTimersByTimeAsync(5_000);
    await stopping;
    expect((await h.session()).jobs[0]!.state).toBe("completed");
  });

  it("logs a refused claim by its code and keeps looking", async () => {
    const { h, worker } = workerOf();
    const claimNext = h.store.claimNext.bind(h.store);
    let refused = 0;
    h.store.claimNext = async (holder, lease) => {
      if (refused === 0) {
        refused += 1;
        return { ok: false, error: { code: "STORE_UNAVAILABLE", reason: "synthetic" } };
      }
      return claimNext(holder, lease);
    };
    await startJob(h.operations, { sessionId: h.sessionId, from: "read" });
    worker.start();
    await jest.advanceTimersByTimeAsync(10);
    expect(logged.some((l) => l.includes('"code":"STORE_UNAVAILABLE"'))).toBe(true);
    await jest.advanceTimersByTimeAsync(h.settings.durations.claimLook + 2_000);
    await worker.settled(h.sessionId);
    expect((await h.session()).jobs[0]!.state).toBe("completed");
    await worker.stop();
  });
});

describe("the unit facade with the in-app worker", () => {
  it("runs a started job and exposes jobSettled and jobRules", async () => {
    const h = executorHarness();
    const unit = createCaseProcessing({ store: h.store, units: h.units });
    const started = await unit.startJob({ sessionId: h.sessionId, from: "read" });
    expect(started.ok).toBe(true);
    const settling = unit.jobSettled(h.sessionId);
    await jest.advanceTimersByTimeAsync(5_000);
    await settling;
    expect(await unit.progress(h.sessionId)).toMatchObject({
      ok: true,
      value: { jobState: "completed", reportReady: true },
    });
    expect(unit.jobRules(h.sessionId)).toEqual({
      ruleLibraryVersion: "stand-in-0",
      rulesFallback: false,
    });
    expect(unit.jobRules(newSession())).toBeUndefined();
    await unit.shutdown();
  });

  it("queues jobs and runs nothing without the other units", async () => {
    const h = executorHarness();
    const unit = createCaseProcessing({ store: h.store });
    expect(unit.worker).toBeUndefined();
    const started = await unit.startJob({ sessionId: h.sessionId, from: "bill-model" });
    expect(started.ok).toBe(true);
    await jest.advanceTimersByTimeAsync(10_000);
    expect((await h.session()).jobs[0]!.state).toBe("queued");
    await expect(unit.jobSettled(h.sessionId)).resolves.toBeUndefined();
  });

  it("registers a scheduled job once, refusing a duplicate and a bad interval (BR6.1)", async () => {
    const unit = createCaseProcessing();
    const job = {
      name: "synthetic-job",
      schedule: "hourly",
      intervalSeconds: 3600,
      run: async () => ({ ok: true as const, value: { processed: 0 } }),
    };
    expect((await unit.registerScheduledJob(job)).ok).toBe(true);
    expect(await unit.registerScheduledJob(job)).toMatchObject({
      ok: false,
      error: { code: "VALIDATION_FAILED" },
    });
    expect(
      await unit.registerScheduledJob({ ...job, name: "too-fast", intervalSeconds: 30 }),
    ).toMatchObject({ ok: false, error: { code: "VALIDATION_FAILED" } });
    expect(unit.runner.names()).toEqual(["synthetic-job"]);
  });

  it("counts the route calls through checkRate", async () => {
    const h = executorHarness();
    const unit = createCaseProcessing({ store: h.store });
    for (let i = 0; i < 30; i += 1) {
      expect((await unit.checkRate(h.sessionId, "start")).ok).toBe(true);
    }
    expect(await unit.checkRate(h.sessionId, "start")).toMatchObject({
      ok: false,
      error: { code: "RATE_LIMITED" },
    });
  });
});

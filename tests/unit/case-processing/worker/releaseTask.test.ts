// case-processing code-generation Step 39: the release task (BR3.3; NFR3.4, NFR8.3, NFR8.4;
// security-design section 5; Infrastructure Design R-15; Q2). A task gets a job the lease check took
// over and repeats mark, record and release, then applies the recorded end, within its 60 s limit.
// Jest's fake timers, the in-memory store, stub units serving synthetic pages only.
import type { ProcessingJobRecord, RecordedEnd } from "@/units/case-processing/model/records";
import { cancel } from "@/units/case-processing/operations/cancel";
import { deleteSessionData } from "@/units/case-processing/operations/deleteSessionData";
import { startJob } from "@/units/case-processing/operations/startJob";
import { ReleaseTasks } from "@/units/case-processing/release/releaseTask";
import { captureLogs, checkerHarness } from "./workerHarness";

let logs: ReturnType<typeof captureLogs>;
beforeEach(() => {
  jest.useFakeTimers();
  logs = captureLogs();
});
afterEach(() => {
  logs.stop();
  jest.useRealTimers();
});

type Harness = ReturnType<typeof checkerHarness>;

/** A marked job of a killed worker, taken over by `w-check` as the lease check would. */
async function takenOver(
  c: Harness,
  recordedEnd: RecordedEnd = "read-done",
  over: Parameters<Harness["killedAt"]>[1] = {},
): Promise<ProcessingJobRecord> {
  const killed = await c.killedAt("read", {
    ...over,
    worker: { runFileIds: [c.fileId], releaseMarker: true, recordedEnd, ...over.worker },
  });
  c.expire();
  const taken = await c.store.takeOver(killed.jobId, "w-check", c.d.lease);
  if (!taken.ok || !taken.value) throw new Error("takeover failed");
  return taken.value;
}

describe("the release task (R-15)", () => {
  it("runs at most two at a time, and refuses a job it already works on", async () => {
    const c = checkerHarness({
      script: { gate: { releaseOriginal: () => new Promise(() => {}) } },
    });
    const a = await takenOver(c);
    expect(c.tasks.start(a, "read-done")).toBe(true);
    expect(c.tasks.start(a, "read-done")).toBe(false);
    const b = { ...a, jobId: "job_bbbbbbbbbbbbbbbbbbbbbb" as never };
    const third = { ...a, jobId: "job_cccccccccccccccccccccc" as never };
    expect(c.tasks.start(b, "read-done")).toBe(true);
    expect(c.tasks.free).toBe(false);
    expect(c.tasks.start(third, "read-done")).toBe(false);
    expect(c.tasks.size).toBe(2);
    await c.settleTasks(1_000);
  });

  it("remembers a job it tried, so the cut-off can apply after one try (Q2)", async () => {
    const c = checkerHarness();
    const a = await takenOver(c);
    expect(c.tasks.hasTried(a.jobId)).toBe(false);
    c.tasks.start(a, "read-done");
    expect(c.tasks.hasTried(a.jobId)).toBe(true);
    await c.settleTasks();
    expect(c.tasks.hasTried(a.jobId)).toBe(true);
  });

  it("asks document-intake for the pages again and keeps them to the release set", async () => {
    const c = checkerHarness();
    const a = await takenOver(c);
    c.calls.length = 0;
    c.tasks.start(a, "read-done");
    await c.settleTasks();
    expect(c.calls.filter((n) => n === "pagesToProcess")).toHaveLength(1);
    expect(c.recorded).toHaveLength(c.pages.length);
    expect(c.released).toEqual([c.fileId]);
  });

  it("a hung releaseOriginal ends the task at its 60 s limit, and the lease is no longer renewed", async () => {
    const c = checkerHarness({
      script: { gate: { releaseOriginal: () => new Promise(() => {}) } },
    });
    const a = await takenOver(c);
    const startedAt = Date.now();
    c.tasks.start(a, "read-done");
    await c.settleTasks(1_000);
    expect(c.done).toEqual([[a.jobId, "limit"]]);
    expect(Date.now() - startedAt).toBeGreaterThanOrEqual(c.d.releaseTaskLimit);
    expect(Date.now() - startedAt).toBeLessThan(c.d.releaseTaskLimit + 2_000);
    expect(c.keeper.size).toBe(0);
    expect(logs.lines.some((l) => l.includes('"step":"release-original"'))).toBe(true);
    // The job still carries its marker; its lease runs out for a later check.
    c.expire();
    const expired = await c.store.expiredJobs(10);
    expect(expired.ok && expired.value.map((j) => j.jobId)).toEqual([a.jobId]);
    expect(c.store.peekJob(a.jobId)!.releaseMarker).toBe(true);
  });

  it("keeps the job's lease renewed while a slow release runs", async () => {
    const c = checkerHarness({ script: { delayMs: { releaseOriginal: 40_000 } } });
    const a = await takenOver(c);
    c.tasks.start(a, "read-done");
    await jest.advanceTimersByTimeAsync(35_000);
    const expired = await c.store.expiredJobs(10);
    expect(expired).toEqual({ ok: true, value: [] });
    await c.settleTasks();
    expect(c.done).toEqual([[a.jobId, "released"]]);
  });

  it("stops writing when its lease is taken over: nothing more is recorded on the job", async () => {
    const c = checkerHarness({ script: { delayMs: { releaseOriginal: 30_000 } } });
    const a = await takenOver(c);
    c.tasks.start(a, "read-done");
    await jest.advanceTimersByTimeAsync(10);
    // Another worker took the job over: the keeper's next renewal finds the token gone.
    c.expire();
    expect((await c.store.takeOver(a.jobId, "w-other", c.d.lease)).ok).toBe(true);
    await c.settleTasks();
    expect(c.done).toEqual([[a.jobId, "lost"]]);
    const job = c.store.peekJob(a.jobId)!;
    expect(job).toMatchObject({
      state: "running",
      leaseHolder: "w-other",
      originalsReleased: false,
    });
  });

  it("read-done: the read step done with the originals released, then resumed once from bill-model", async () => {
    const c = checkerHarness();
    const a = await takenOver(c);
    c.tasks.start(a, "read-done");
    await c.settleTasks();
    expect(c.store.peekJob(a.jobId)).toMatchObject({
      state: "queued",
      fromStep: "bill-model",
      resumeCount: 1,
      originalsReleased: true,
      releaseMarker: false,
    });
    expect(c.queued).toBe(1);
  });

  it("read-done with a stop asked during the release: ended cancelled, never queued again", async () => {
    let letGo!: () => void;
    const gate = new Promise<void>((resolve) => (letGo = resolve));
    const c = checkerHarness({ script: { gate: { releaseOriginal: () => gate } } });
    const a = await takenOver(c);
    c.tasks.start(a, "read-done");
    await jest.advanceTimersByTimeAsync(10);
    expect((await cancel(c.operations, c.sessionId)).ok).toBe(true);
    letGo();
    await c.settleTasks();
    expect(c.store.peekJob(a.jobId)).toMatchObject({ state: "cancelled", originalsReleased: true });
  });

  it("timed-out: released, then ended timed-out with JOB_TIMEOUT", async () => {
    const c = checkerHarness();
    const a = await takenOver(c, "timed-out");
    c.tasks.start(a, "timed-out");
    await c.settleTasks();
    expect(c.store.peekJob(a.jobId)).toMatchObject({
      state: "timed-out",
      failureCode: "JOB_TIMEOUT",
      originalsReleased: true,
    });
    expect(logs.events("job.timed-out")).toHaveLength(1);
  });

  it("interrupted: released, then ended failed INTERRUPTED with the alert, its follow-up queued", async () => {
    const c = checkerHarness();
    const a = await takenOver(c, "interrupted", { operations: { resumeCount: 1 } });
    await startJob(c.operations, { sessionId: c.sessionId, from: "checks" });
    c.tasks.start(a, "interrupted");
    await c.settleTasks();
    const view = await c.session();
    expect(view.jobs.find((j) => j.jobId === a.jobId)).toMatchObject({
      state: "failed",
      failureCode: "INTERRUPTED",
    });
    expect(view.jobs.find((j) => j.state === "queued")!.fromStep).toBe("bill-model");
    expect(logs.events("alert.case-processing.job-interrupted")).toHaveLength(1);
  });

  it("NFR8.4: a page whose failed result cannot be recorded is still counted failed and its file released", async () => {
    const c = checkerHarness({ script: { fail: { recordReadResults: ["STORE_UNAVAILABLE"] } } });
    const a = await takenOver(c, "failed:STEP_FAILED");
    c.tasks.start(a, "failed:STEP_FAILED");
    await c.settleTasks();
    const job = c.store.peekJob(a.jobId)!;
    expect(job.pagesAnswered).toHaveLength(c.pages.length);
    expect(job.failedPages).toBe(c.pages.length);
    expect(c.released).toEqual([c.fileId]);
    expect(job).toMatchObject({ state: "failed", failureCode: "STEP_FAILED" });
  });

  it("a session deleted during the release: nothing is written and the task ends lost", async () => {
    let letGo!: () => void;
    const gate = new Promise<void>((resolve) => (letGo = resolve));
    const c = checkerHarness({ script: { gate: { releaseOriginal: () => gate } } });
    const a = await takenOver(c);
    c.tasks.start(a, "read-done");
    await jest.advanceTimersByTimeAsync(10);
    expect((await deleteSessionData(c.operations, c.sessionId)).ok).toBe(true);
    letGo();
    await c.settleTasks();
    expect(c.done).toEqual([[a.jobId, "lost"]]);
    expect(await c.store.remainingRecords(c.sessionId)).toEqual({ ok: true, value: 0 });
  });

  it("idle waits for every running task", async () => {
    const c = checkerHarness({ script: { delayMs: { releaseOriginal: 5_000 } } });
    const a = await takenOver(c);
    c.tasks.start(a, "read-done");
    let idle = false;
    const waiting = c.tasks.idle().then(() => void (idle = true));
    await jest.advanceTimersByTimeAsync(1_000);
    expect(idle).toBe(false);
    await jest.advanceTimersByTimeAsync(5_000);
    await waiting;
    expect(idle).toBe(true);
  });

  it("a store that throws ends the task lost with a fault logged, and frees the slot", async () => {
    const c = checkerHarness();
    const a = await takenOver(c);
    c.store.writeJob = async () => {
      throw new Error("synthetic store fault");
    };
    c.tasks.start(a, "read-done");
    await c.settleTasks();
    expect(c.done).toEqual([[a.jobId, "lost"]]);
    expect(c.tasks.free).toBe(true);
    expect(logs.events("unit.fault").length).toBeGreaterThan(0);
    expect(logs.lines.some((l) => l.includes("synthetic store fault"))).toBe(false);
  });

  it("a capacity of one is honoured (the setting the tests use for a busy worker)", async () => {
    const c = checkerHarness({
      script: { gate: { releaseOriginal: () => new Promise(() => {}) } },
    });
    const tasks = new ReleaseTasks({
      store: c.store,
      settings: c.settings,
      intake: c.units.intake,
      keeper: c.keeper,
      capacity: 1,
    });
    const a = await takenOver(c);
    expect(tasks.start(a, "read-done")).toBe(true);
    expect(tasks.free).toBe(false);
    for (let i = 0; i < 70 && tasks.size > 0; i += 1) await jest.advanceTimersByTimeAsync(1_000);
    expect(tasks.free).toBe(true);
  });
});

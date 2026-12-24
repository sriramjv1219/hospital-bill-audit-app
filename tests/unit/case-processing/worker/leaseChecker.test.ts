// case-processing code-generation Step 39: the lease check (functional-spec.md W10; BR2.3, BR3.3,
// BR5.2, BR5.3; NFR3.3, NFR3.4, NFR3.8; security-design sections 4 and 5; Infrastructure Design
// R-14, R-15; Q2). Jest's fake timers drive the real clock; the in-memory store; stub units serving
// synthetic pages. Each test leaves a job as a killed worker would and runs one check.
import { isPreparing } from "@/units/case-processing/operations/isPreparing";
import { retryJob } from "@/units/case-processing/operations/retryJob";
import { startJob } from "@/units/case-processing/operations/startJob";
import { cancel } from "@/units/case-processing/operations/cancel";
import { deleteSessionData } from "@/units/case-processing/operations/deleteSessionData";
import { WorkerCore } from "@/units/case-processing/worker/workerCore";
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

describe("the lease check: no marker (BR5.2)", () => {
  it("does nothing while no lease has run out", async () => {
    const c = checkerHarness();
    await c.killedAt("bill-model");
    const summary = await c.checker.check();
    expect(summary).toEqual({ expired: 0, routes: {}, recovered: 0 });
    expect((await c.session()).jobs[0]!.state).toBe("running");
  });

  it("[S12] a worker killed during bill-model: queued again, keeping its queue time, from bill-model", async () => {
    const c = checkerHarness();
    const killed = await c.killedAt("bill-model");
    c.expire();
    const summary = await c.checker.check();
    expect(summary.routes).toEqual({ decide: 1 });
    const job = await c.job(killed.jobId);
    expect(job).toMatchObject({
      state: "queued",
      fromStep: "bill-model",
      resumeCount: 1,
      queuedAt: killed.queuedAt,
      startedAt: killed.startedAt,
      leaseToken: killed.leaseToken + 1,
    });
    expect(job.leaseHolder).toBeUndefined();
    expect(job.requeuedAt).toBe(Date.now());
    expect(job.steps.map((s) => s.state)).toEqual([
      "done",
      "pending",
      "pending",
      "pending",
      "pending",
    ]);
    expect(logs.events("job.resumed")).toHaveLength(1);
    expect(c.queued).toBe(1);
  });

  it("[S12] the resumed job runs from bill-model and never reads again", async () => {
    const c = checkerHarness();
    await c.killedAt("bill-model");
    c.expire();
    await c.checker.check();
    c.calls.length = 0;
    const ended = await c.runNext();
    expect(ended.state).toBe("completed");
    expect(c.calls).not.toContain("readPage");
    expect(c.calls).not.toContain("pagesToProcess");
    expect(c.calls).toContain("buildBillModel");
  });

  it("resumes a read with its release set, its answered pages and its file list kept", async () => {
    const c = checkerHarness();
    const first = c.pages[0]!;
    const killed = await c.killedAt("read", {
      worker: { runFileIds: [c.fileId], pagesAnswered: [first.pageId] },
    });
    c.expire();
    await c.checker.check();
    const job = await c.job(killed.jobId);
    expect(job).toMatchObject({ state: "queued", fromStep: "read", resumeCount: 1 });
    expect(job.runFileIds).toEqual([c.fileId]);
    expect(job.pagesAnswered).toEqual([first.pageId]);
    c.calls.length = 0;
    await c.runNext();
    const readCount = c.calls.filter((name) => name === "readPage").length;
    expect(readCount).toBe(c.pages.length - 1);
  });

  it("resumes a job killed during findings from the checks step", async () => {
    const c = checkerHarness();
    const killed = await c.killedAt("findings");
    c.expire();
    await c.checker.check();
    const job = await c.job(killed.jobId);
    expect(job.fromStep).toBe("checks");
    expect(job.steps.map((s) => s.state)).toEqual([
      "done",
      "done",
      "pending",
      "pending",
      "pending",
    ]);
  });

  it("[S13] a second interruption ends the job failed INTERRUPTED with the alert, and Retry is offered", async () => {
    const c = checkerHarness();
    const killed = await c.killedAt("checks", { operations: { resumeCount: 1 } });
    c.expire();
    await c.checker.check();
    const job = await c.job(killed.jobId);
    expect(job).toMatchObject({ state: "failed", failureCode: "INTERRUPTED" });
    expect(job.steps.find((s) => s.step === "checks")!.state).toBe("failed");
    expect(logs.events("alert.case-processing.job-interrupted")).toHaveLength(1);
    expect(logs.events("job.failed")).toHaveLength(1);
    const retried = await retryJob(c.operations, c.sessionId);
    expect(retried.ok).toBe(true);
    const view = await c.session();
    expect(view.jobs.find((j) => j.kind === "retry")!.fromStep).toBe("checks");
  });

  it("[S23] a held follow-up from checks behind a twice-interrupted job is queued in the same step with the retry start", async () => {
    const c = checkerHarness();
    const killed = await c.killedAt("bill-model", { operations: { resumeCount: 1 } });
    const follow = await startJob(c.operations, { sessionId: c.sessionId, from: "checks" });
    expect(follow.ok).toBe(true);
    expect((await c.session()).jobs.find((j) => j.state === "held")).toBeDefined();
    c.expire();
    await c.checker.check();
    const view = await c.session();
    expect(view.jobs.find((j) => j.jobId === killed.jobId)!.state).toBe("failed");
    const queued = view.jobs.find((j) => j.state === "queued")!;
    expect(queued.fromStep).toBe("bill-model");
    expect(view.jobs.some((j) => j.state === "held")).toBe(false);
    await c.runNext();
    expect(await isPreparing(c.operations, c.sessionId)).toEqual({ ok: true, value: false });
  });

  it("ends a stop-requested job cancelled with its held follow-up, and calls no other unit", async () => {
    const c = checkerHarness();
    const killed = await c.killedAt("checks");
    await startJob(c.operations, { sessionId: c.sessionId, from: "checks" });
    expect((await cancel(c.operations, c.sessionId)).ok).toBe(true);
    c.calls.length = 0;
    c.expire();
    const summary = await c.checker.check();
    expect(summary.routes).toEqual({ cancel: 1 });
    const view = await c.session();
    expect(view.jobs.find((j) => j.jobId === killed.jobId)!.state).toBe("cancelled");
    expect(view.jobs.every((j) => j.state === "cancelled")).toBe(true);
    expect(c.calls).toEqual([]);
  });

  it("[S24] queues a held job left with nothing in front, carrying the failed job's unfinished work", async () => {
    const c = checkerHarness();
    const killed = await c.killedAt("checks");
    await startJob(c.operations, { sessionId: c.sessionId, from: "checks" });
    // A repair left the job in front failed and its follow-up held: the next check queues it.
    await c.setAsOperations(killed, {
      state: "failed",
      failureCode: "STEP_FAILED",
      finishedAt: Date.now(),
      steps: killed.steps.map((s) => (s.step === "checks" ? { ...s, state: "failed" } : s)),
    });
    const queuedBefore = logs.events("job.queued").length;
    const summary = await c.checker.check();
    expect(summary.recovered).toBe(1);
    const queued = (await c.session()).jobs.find((j) => j.state === "queued")!;
    expect(queued.fromStep).toBe("checks");
    expect(logs.events("job.queued")).toHaveLength(queuedBefore + 1);
  });

  it("[S24] a job end and its follow-up's release are one step: after a kill with neither written, the check resumes the job and the follow-up stays held behind it", async () => {
    const c = checkerHarness();
    const killed = await c.killedAt("report");
    await startJob(c.operations, { sessionId: c.sessionId, from: "bill-model" });
    c.expire();
    await c.checker.check();
    const view = await c.session();
    expect(view.jobs.find((j) => j.jobId === killed.jobId)!.state).toBe("queued");
    expect(view.jobs.filter((j) => j.state === "held")).toHaveLength(1);
    await c.runNext();
    const after = await c.session();
    expect(after.jobs.find((j) => j.jobId === killed.jobId)!.state).toBe("completed");
    expect(after.jobs.some((j) => j.state === "held")).toBe(false);
  });

  it("leaves a job renewed since the read: the takeover finds its lease in force", async () => {
    const c = checkerHarness();
    const killed = await c.killedAt("checks");
    c.expire();
    const expiredJobs = c.store.expiredJobs.bind(c.store);
    c.store.expiredJobs = async (limit) => {
      const found = await expiredJobs(limit);
      await c.store.renewLease(killed.jobId, killed.leaseToken, c.d.lease);
      return found;
    };
    const summary = await c.checker.check();
    expect(summary.routes).toEqual({ leave: 1 });
    expect((await c.job(killed.jobId)).leaseToken).toBe(killed.leaseToken);
  });

  it("runs one check at a time: a second call answers the running one", async () => {
    const c = checkerHarness();
    const first = c.checker.check();
    const second = c.checker.check();
    expect(second).toBe(first);
    expect(c.checker.checking).toBe(true);
    await first;
    expect(c.checker.checking).toBe(false);
  });

  it("logs a store failure by its code and still runs the recovery", async () => {
    const c = checkerHarness();
    c.store.expiredJobs = async () => ({
      ok: false,
      error: { code: "STORE_UNAVAILABLE", reason: "synthetic" },
    });
    const summary = await c.checker.check();
    expect(summary.expired).toBe(0);
    expect(logs.lines.some((l) => l.includes('"code":"STORE_UNAVAILABLE"'))).toBe(true);
    expect(logs.lines.some((l) => l.includes("synthetic"))).toBe(false);
  });

  it("queues nothing for a session whose deletion started: the recovery is a work step", async () => {
    const c = checkerHarness();
    const killed = await c.killedAt("checks");
    await startJob(c.operations, { sessionId: c.sessionId, from: "checks" });
    await c.setAsOperations(killed, { state: "failed", failureCode: "STEP_FAILED", finishedAt: 1 });
    await c.store.closeSession(c.sessionId, 60_000);
    const summary = await c.checker.check();
    expect(summary.recovered).toBe(0);
    expect((await c.session()).jobs.some((j) => j.state === "queued")).toBe(false);
  });

  it("runs every 30 s on its timer once started, and the claimer starts one before it claims", async () => {
    const c = checkerHarness();
    let checks = 0;
    const check = c.checker.check.bind(c.checker);
    c.checker.check = () => {
      checks += 1;
      return check();
    };
    c.checker.start();
    await jest.advanceTimersByTimeAsync(c.d.leaseCheck * 3 + 10);
    expect(checks).toBe(3);
    c.checker.stop();
    await jest.advanceTimersByTimeAsync(c.d.leaseCheck * 2);
    expect(checks).toBe(3);
  });

  it("a deleted session's job: the takeover answers nothing to write and nothing is left", async () => {
    const c = checkerHarness();
    await c.killedAt("checks");
    expect((await deleteSessionData(c.operations, c.sessionId)).ok).toBe(true);
    c.expire();
    const summary = await c.checker.check();
    expect(summary.expired).toBe(0);
    expect(await c.store.remainingRecords(c.sessionId)).toEqual({ ok: true, value: 0 });
  });
});

describe("the lease check: the release-marker path (security-design section 5; R-14, R-15; Q2)", () => {
  it("R-14: marker and stopRequested: cancelled at once, marker cleared, no document-intake call", async () => {
    const c = checkerHarness();
    const killed = await c.killedAt("read", {
      worker: { runFileIds: [c.fileId], releaseMarker: true, recordedEnd: "read-done" },
    });
    await startJob(c.operations, { sessionId: c.sessionId, from: "bill-model" });
    await cancel(c.operations, c.sessionId);
    c.calls.length = 0;
    c.expire();
    const summary = await c.checker.check();
    expect(summary.routes).toEqual({ cancel: 1 });
    const job = await c.job(killed.jobId);
    expect(job).toMatchObject({
      state: "cancelled",
      releaseMarker: false,
      originalsReleased: false,
    });
    expect(job.recordedEnd).toBeUndefined();
    expect(c.calls).not.toContain("recordReadResults");
    expect(c.calls).not.toContain("releaseOriginal");
    expect((await c.session()).jobs.every((j) => j.state === "cancelled")).toBe(true);
  });

  it("hands a marked job to a release task: unanswered pages recorded failed, each file released once, then resumed from bill-model", async () => {
    const c = checkerHarness();
    const first = c.pages[0]!;
    const killed = await c.killedAt("read", {
      worker: {
        runFileIds: [c.fileId],
        pagesAnswered: [first.pageId],
        releaseMarker: true,
        recordedEnd: "read-done",
      },
    });
    c.expire();
    const summary = await c.checker.check();
    expect(summary.routes).toEqual({ release: 1 });
    await c.settleTasks();
    expect(c.recorded.map((r) => r.readState)).toEqual(["failed", "failed"]);
    expect(c.released).toEqual([c.fileId]);
    const job = await c.job(killed.jobId);
    expect(job).toMatchObject({
      state: "queued",
      fromStep: "bill-model",
      originalsReleased: true,
      releaseMarker: false,
      resumeCount: 1,
      failedPages: 2,
    });
    expect(job.steps[0]!.state).toBe("done");
    expect(c.done).toEqual([[killed.jobId, "released"]]);
  });

  it("a marked failed read is released and ends failed with its code, its held follow-up queued", async () => {
    const c = checkerHarness();
    const killed = await c.killedAt("read", {
      worker: { runFileIds: [c.fileId], releaseMarker: true, recordedEnd: "failed:STEP_TIMEOUT" },
    });
    await startJob(c.operations, { sessionId: c.sessionId, from: "checks" });
    c.expire();
    await c.checker.check();
    await c.settleTasks();
    const view = await c.session();
    expect(view.jobs.find((j) => j.jobId === killed.jobId)).toMatchObject({
      state: "failed",
      failureCode: "STEP_TIMEOUT",
      originalsReleased: true,
    });
    expect(view.jobs.find((j) => j.state === "queued")!.fromStep).toBe("bill-model");
    expect(c.released).toEqual([c.fileId]);
  });

  it("a marked read-done job already resumed once ends INTERRUPTED after its release, with the alert", async () => {
    const c = checkerHarness();
    const killed = await c.killedAt("read", {
      worker: { runFileIds: [c.fileId], releaseMarker: true, recordedEnd: "read-done" },
      operations: { resumeCount: 1 },
    });
    c.expire();
    await c.checker.check();
    await c.settleTasks();
    expect(await c.job(killed.jobId)).toMatchObject({
      state: "failed",
      failureCode: "INTERRUPTED",
      originalsReleased: true,
    });
    expect(logs.events("alert.case-processing.job-interrupted")).toHaveLength(1);
  });

  it("an unmarked second interruption in the read step goes through the release with `interrupted`", async () => {
    const c = checkerHarness();
    const killed = await c.killedAt("read", {
      worker: { runFileIds: [c.fileId] },
      operations: { resumeCount: 1 },
    });
    c.expire();
    const summary = await c.checker.check();
    expect(summary.routes).toEqual({ release: 1 });
    await c.settleTasks();
    expect(c.recorded).toHaveLength(c.pages.length);
    expect(c.released).toEqual([c.fileId]);
    expect(await c.job(killed.jobId)).toMatchObject({
      state: "failed",
      failureCode: "INTERRUPTED",
      originalsReleased: true,
    });
  });

  it("Q2: while both release tasks are busy a marked job is left alone, and taken by a later check", async () => {
    let letGo!: () => void;
    const gate = new Promise<void>((resolve) => (letGo = resolve));
    const c = checkerHarness({ script: { gate: { releaseOriginal: () => gate } } });
    const marked = { releaseMarker: true, recordedEnd: "read-done" as const };
    const a = await c.killedAt("read", { worker: { runFileIds: [c.fileId], ...marked } });
    // Two more sessions' marked jobs on the same store.
    const sessions = [a];
    for (let i = 0; i < 2; i += 1) {
      const other = (await import("../support")).newSession();
      await startJob(c.operations, { sessionId: other, from: "bill-model" });
      const job = await c.claim();
      await c.setAsWorker(job, { runFileIds: [c.fileId], ...marked });
      sessions.push(job);
    }
    c.expire();
    const first = await c.checker.check();
    expect(first.routes).toEqual({ release: 2, leave: 1 });
    const left = sessions.find((j) => !c.tasks.isRunning(j.jobId))!;
    expect((await c.store.readSession(left.sessionId)).ok).toBe(true);
    expect(c.store.peekJob(left.jobId)!.leaseToken).toBe(left.leaseToken);
    letGo();
    await c.settleTasks();
    const second = await c.checker.check();
    expect(second.routes).toEqual({ release: 1 });
    await c.settleTasks();
    expect(c.store.peekJob(left.jobId)!.originalsReleased).toBe(true);
  });

  it("Q2: a marked job past its 15 minutes whose release was tried is ended with its recorded end, without another try", async () => {
    const c = checkerHarness({ script: { delayMs: { releaseOriginal: 10 * 60_000 } } });
    const killed = await c.killedAt("read", {
      worker: { runFileIds: [c.fileId], releaseMarker: true, recordedEnd: "failed:STEP_FAILED" },
    });
    c.expire();
    await c.checker.check();
    // The task's try hangs and ends at its 60 s limit.
    await c.settleTasks(1_000);
    expect(c.done).toEqual([[killed.jobId, "limit"]]);
    const releaseCalls = c.calls.filter((n) => n === "releaseOriginal").length;
    c.expire(c.d.jobLimit);
    const summary = await c.checker.check();
    expect(summary.routes).toEqual({ "cut-off": 1 });
    expect(c.calls.filter((n) => n === "releaseOriginal").length).toBe(releaseCalls);
    expect(await c.job(killed.jobId)).toMatchObject({
      state: "failed",
      failureCode: "STEP_FAILED",
      releaseMarker: false,
      originalsReleased: false,
    });
    expect(logs.lines.some((l) => l.includes('"step":"release-original"'))).toBe(true);
  });

  it("Q2: a timed-out marked job past its 15 minutes still gets its one release try", async () => {
    const c = checkerHarness();
    const killed = await c.killedAt("read", {
      worker: { runFileIds: [c.fileId], releaseMarker: true, recordedEnd: "timed-out" },
    });
    c.expire(c.d.jobLimit + c.d.lease);
    const summary = await c.checker.check();
    expect(summary.routes).toEqual({ release: 1 });
    await c.settleTasks();
    expect(c.released).toEqual([c.fileId]);
    expect(await c.job(killed.jobId)).toMatchObject({
      state: "timed-out",
      failureCode: "JOB_TIMEOUT",
      originalsReleased: true,
    });
  });

  it("a hung release task never delays another lost job's resume", async () => {
    const c = checkerHarness({
      script: { gate: { releaseOriginal: () => new Promise(() => {}) } },
    });
    await c.killedAt("read", {
      worker: { runFileIds: [c.fileId], releaseMarker: true, recordedEnd: "read-done" },
    });
    const { newSession } = await import("../support");
    const other = newSession();
    await startJob(c.operations, { sessionId: other, from: "bill-model" });
    const second = await c.claim();
    await c.setAsWorker(second, { currentStep: "bill-model" });
    c.expire();
    const summary = await c.checker.check();
    expect(summary.routes).toEqual({ release: 1, decide: 1 });
    expect(c.store.peekJob(second.jobId)!.state).toBe("queued");
    await c.settleTasks(1_000);
  });

  it("a worker core resumes a killed worker's job end to end on its own lease check", async () => {
    const c = checkerHarness();
    const killed = await c.killedAt("checks");
    const core = new WorkerCore({
      store: c.store,
      settings: c.settings,
      units: c.units,
      holder: "w-2",
    });
    c.expire();
    core.start();
    for (let i = 0; i < 20 && core.runningJobs === 0; i += 1)
      await jest.advanceTimersByTimeAsync(50);
    await jest.advanceTimersByTimeAsync(5_000);
    await core.stop();
    expect(await c.job(killed.jobId)).toMatchObject({ state: "completed", resumeCount: 1 });
  });
});

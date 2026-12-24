// case-processing code-generation Step 24: the job executor with stub units and a fake clock (W3 to
// W6; BR3.1 to BR3.10, BR4.1, BR4.2; NFR1.5, NFR3.7; R-13, R-14). Synthetic pages and readings only.
import type { PinnedSnapshot } from "@/contracts/types/interfaces/units";
import { ok } from "@/contracts/server/errors/result";
import { setLogDestination } from "@/contracts/server/log/logger";
import { STUB_RULE_SNAPSHOT } from "@/contracts/standins/stubSnapshot";
import { cancel } from "@/units/case-processing/operations/cancel";
import { deleteSessionData } from "@/units/case-processing/operations/deleteSessionData";
import { retryJob } from "@/units/case-processing/operations/retryJob";
import { startJob } from "@/units/case-processing/operations/startJob";
import { newFile, pagesOf } from "../support";
import { executorHarness } from "./harness";

const states = (job: { steps: readonly { state: string }[] }) => job.steps.map((s) => s.state);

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

describe("the job executor", () => {
  it("runs a 3-page PDF through the five steps in order and releases before the bill model [S1]", async () => {
    const h = executorHarness();
    await h.start();
    const job = await h.runNext();
    expect(job.state).toBe("completed");
    expect(states(job)).toEqual(["done", "done", "done", "done", "done"]);
    expect(h.recorded).toHaveLength(3);
    expect(h.released).toEqual([h.fileId]);
    expect(h.calls.indexOf("releaseOriginal")).toBeLessThan(h.calls.indexOf("billModelInputs"));
    expect(job.originalsReleased).toBe(true);
    expect(job.releaseMarker).toBe(false);
    const session = await h.session();
    expect(session.processing?.firstLookReadyAt).toBeDefined();
    expect(session.processing?.reportReadyAt).toBeDefined();
    expect(events("job.step-done").map((l) => JSON.parse(l).step)).toEqual([
      "read",
      "bill-model",
      "checks",
      "findings",
      "report",
    ]);
    expect(events("job.completed")).toHaveLength(1);
  });

  it("marks only first look ready for a first-look run (BR3.6)", async () => {
    const h = executorHarness({ script: { purpose: "first-look" } });
    await h.start();
    await h.runNext();
    const session = await h.session();
    expect(session.processing?.firstLookReadyAt).toBeDefined();
    expect(session.processing?.reportReadyAt).toBeUndefined();
  });

  it("reads 12 photographed pages at most 6 at a time on the 8-minute budget [S2]", async () => {
    const h = executorHarness({
      pages: pagesOf(newFile(), 12, "image"),
      script: { readMs: () => 45_000 },
    });
    await h.start();
    const job = await h.runNext(5_000);
    expect(h.maxInFlightReads).toBe(6);
    expect(job.hasPhotoPages).toBe(true);
    expect(job.failedPages).toBe(0);
    expect((await h.session()).processing?.photoPagesSeen).toBe(true);
  });

  it("records pages the reader gives up on as failed, completes, and releases every file [S3]", async () => {
    const fileA = newFile();
    const fileB = newFile();
    const h = executorHarness({
      pages: [...pagesOf(fileA, 2), ...pagesOf(fileB, 2)],
      script: { readState: (page) => (page === 2 ? "error" : "read") },
    });
    await h.start();
    const job = await h.runNext();
    expect(job.state).toBe("completed");
    expect(job.failedPages).toBe(2);
    expect(h.recorded.filter((r) => r.readState === "failed")).toHaveLength(2);
    expect([...h.released].sort()).toEqual([fileA, fileB].sort());
  });

  it("stops at the next check point after a discard during reading, recording nothing more [S9]", async () => {
    let letGo!: () => void;
    const gate = new Promise<void>((resolve) => (letGo = resolve));
    const h = executorHarness({ script: { gate: { pageImage: () => gate } } });
    await h.start();
    const job = await h.claim();
    const running = h.executor.run(job);
    await jest.advanceTimersByTimeAsync(10);
    await h.start("checks");
    await cancel(h.operations, h.sessionId);
    letGo();
    await jest.advanceTimersByTimeAsync(10);
    await running;
    const ended = await h.job(job.jobId);
    expect(ended.state).toBe("cancelled");
    expect(h.recorded).toHaveLength(0);
    expect(h.released).toHaveLength(0);
    expect(h.calls).not.toContain("billModelInputs");
    const held = (await h.session()).jobs.filter((j) => j.jobId !== job.jobId);
    expect(held.map((j) => j.state)).toEqual(["cancelled"]);
    expect(states(ended)[0]).toBe("pending");
  });

  it("fails at checks keeping read and bill model; the retry runs from checks and completes [S10]", async () => {
    const h = executorHarness({ script: { fail: { runChecks: ["INTERNAL"] } } });
    await h.start();
    const failed = await h.runNext();
    expect(failed).toMatchObject({ state: "failed", failureCode: "STEP_FAILED" });
    expect(states(failed)).toEqual(["done", "done", "failed", "pending", "pending"]);
    const retried = await retryJob(h.operations, h.sessionId);
    expect(retried.ok).toBe(true);
    const calls = h.calls.length;
    const done = await h.runNext();
    expect(done).toMatchObject({ kind: "retry", fromStep: "checks", state: "completed" });
    expect(h.calls.slice(calls)).not.toContain("pagesToProcess");
    expect(h.calls.slice(calls)).not.toContain("buildBillModel");
  });

  it("fails the findings step without calling buildFindings when 12 s are left [S11]", async () => {
    const h = executorHarness({ script: { delayMs: { reportDetails: 48_000 } } });
    await h.start();
    const job = await h.runNext(1_000);
    expect(job).toMatchObject({ state: "failed", failureCode: "STEP_TIMEOUT" });
    expect(h.calls).not.toContain("buildFindings");
    const alerts = logged.filter((l) => l.includes("alert.case-processing.build-step-failed"));
    expect(alerts).toHaveLength(1);
  });

  it("calls buildFindings with exactly the 50 s floor left (R-14)", async () => {
    const h = executorHarness({ script: { delayMs: { reportDetails: 10_000 } } });
    await h.start();
    const job = await h.runNext(1_000);
    expect(job.state).toBe("completed");
    expect(h.calls).toContain("buildFindings");
  });

  it("uses the session's first label for a later run through snapshotAt [S16]", async () => {
    let version = "1.2026-12-01";
    const h = executorHarness({
      script: {
        pinned: () =>
          ok({
            snapshot: { ...STUB_RULE_SNAPSHOT, ruleLibraryVersion: version },
            usedFallback: false,
          }),
      },
    });
    await h.start();
    await h.runNext();
    version = "2.2026-12-20";
    await h.start("checks");
    const second = await h.runNext();
    expect(second.ruleLibraryVersion).toBe("1.2026-12-01");
    expect(h.calls.filter((c) => c === "pinSnapshot")).toHaveLength(1);
    expect(h.calls).toContain("snapshotAt");
  });

  it("records rulesFromFallback; an empty library fails before reading with nothing released [S17]", async () => {
    const fallback = executorHarness({
      script: {
        pinned: () =>
          ok({ snapshot: STUB_RULE_SNAPSHOT, usedFallback: true } satisfies PinnedSnapshot),
      },
    });
    await fallback.start();
    await fallback.runNext();
    expect((await fallback.session()).processing?.rulesFromFallback).toBe(true);

    const empty = executorHarness({ script: { fail: { pinSnapshot: "SERVICE_UNAVAILABLE" } } });
    await empty.start();
    const before = empty.calls.length;
    const job = await empty.runNext();
    expect(job).toMatchObject({ state: "failed", failureCode: "RULES_UNAVAILABLE" });
    expect(empty.calls.slice(before)).toEqual(["pinSnapshot"]);
    expect(empty.released).toHaveLength(0);
  });

  it("pins again on the retry after an empty library and runs from read [S30]", async () => {
    const h = executorHarness({ script: { fail: { pinSnapshot: ["SERVICE_UNAVAILABLE"] } } });
    await h.start();
    await h.runNext();
    expect((await h.session()).processing?.ruleLibraryVersion).toBeUndefined();
    await retryJob(h.operations, h.sessionId);
    const done = await h.runNext();
    expect(done).toMatchObject({ fromStep: "read", state: "completed" });
    expect((await h.session()).processing?.ruleLibraryVersion).toBe("stand-in-0");
    expect(h.calls.filter((c) => c === "pinSnapshot")).toHaveLength(2);
  });

  it("follows a failed pagesToProcess with a read of the originals and their release [S27]", async () => {
    const h = executorHarness({ script: { fail: { pagesToProcess: ["SERVICE_UNAVAILABLE"] } } });
    // The first start's own pagesToProcess succeeds; the read step's fails.
    h.failures.delete("pagesToProcess");
    await h.start();
    h.failures.set("pagesToProcess", ["SERVICE_UNAVAILABLE"]);
    const failed = await h.runNext();
    expect(failed).toMatchObject({ state: "failed", failureCode: "STEP_FAILED" });
    expect(h.released).toHaveLength(0);
    await startJob(h.operations, { sessionId: h.sessionId, from: "checks" });
    const follow = await h.runNext();
    expect(follow).toMatchObject({ fromStep: "read", state: "completed" });
    expect(h.released).toEqual([h.fileId]);
  });

  it("resumes a read that answered file A and none of B, then releases both [S28]", async () => {
    const fileA = newFile();
    const fileB = newFile();
    const pages = [...pagesOf(fileA, 2), ...pagesOf(fileB, 2)];
    const h = executorHarness({ pages });
    await h.start();
    const first = await h.claim();
    // The lease check's resume, as Group 3 writes it: A's pages answered, B's not, read again.
    await h.store.sessionStep(h.sessionId, { actor: "operations", work: true }, (view) => ({
      result: ok(true),
      change: {
        updateJobs: [
          {
            jobId: first.jobId,
            patch: {
              state: "queued",
              resumeCount: 1,
              leaseToken: first.leaseToken + 1,
              pagesAnswered: pages.slice(0, 2).map((p) => p.pageId),
              requeuedAt: view.now,
            },
          },
        ],
      },
    }));
    // runFileIds as the first worker wrote it before its first page.
    await h.store.writeJob(first.jobId, first.leaseToken + 1, { runFileIds: [fileA] });
    const resumed = await h.runNext();
    expect(resumed.state).toBe("completed");
    expect(h.recorded.map((r) => r.pageId).sort()).toEqual(
      pages
        .slice(2)
        .map((p) => p.pageId)
        .sort(),
    );
    expect([...h.released].sort()).toEqual([fileA, fileB].sort());
  });

  it("records unanswered pages failed and releases when the job times out while reading [S29]", async () => {
    const h = executorHarness({
      pages: pagesOf(newFile(), 6),
      script: { readMs: (page) => (page <= 3 ? 1_000 : 2_000_000) },
    });
    await h.start();
    const job = await h.claim();
    // Already 14 minutes into its running time (a resume keeps startedAt).
    await h.store.writeJob(job.jobId, job.leaseToken, { startedAt: Date.now() - 14 * 60_000 });
    let done = false;
    const running = h.executor
      .run({ ...job, startedAt: Date.now() - 14 * 60_000 })
      .then(() => void (done = true));
    for (let i = 0; i < 200 && !done; i += 1) await jest.advanceTimersByTimeAsync(1_000);
    await running;
    const ended = await h.job(job.jobId);
    expect(ended).toMatchObject({
      state: "timed-out",
      failureCode: "JOB_TIMEOUT",
      originalsReleased: true,
    });
    expect(ended.failedPages).toBe(3);
    expect(h.recorded.filter((r) => r.readState === "failed")).toHaveLength(3);
    expect(h.released).toEqual([h.pages[0]!.fileId]);
    expect(events("job.timed-out")).toHaveLength(1);
  });

  it("stops without a write when the session is deleted during buildBillModel [S31]", async () => {
    let letGo!: () => void;
    const gate = new Promise<void>((resolve) => (letGo = resolve));
    const h = executorHarness({ script: { gate: { buildBillModel: () => gate } } });
    await h.start();
    const job = await h.claim();
    const running = h.executor.run(job);
    await jest.advanceTimersByTimeAsync(100);
    const deleted = await deleteSessionData(h.operations, h.sessionId);
    expect(deleted.ok).toBe(true);
    letGo();
    await jest.advanceTimersByTimeAsync(100);
    await running;
    expect(await h.store.remainingRecords(h.sessionId)).toEqual(ok(0));
    expect(h.calls).not.toContain("recordBillModelResults");
    expect(events("job.completed")).toHaveLength(0);
  });

  it("stops as if cancelled when a called unit answers SESSION_INVALID", async () => {
    const h = executorHarness({ script: { fail: { billModelInputs: "SESSION_INVALID" } } });
    await h.start();
    const job = await h.runNext();
    expect(job.state).toBe("running");
    const line = events("job.cancelled").map((l) => JSON.parse(l));
    expect(line).toEqual([expect.objectContaining({ reasonCode: "SESSION_INVALID" })]);
  });

  it("fails the bill-model step at 60 s and drops the late answer (BR3.7)", async () => {
    const h = executorHarness({ script: { delayMs: { buildBillModel: 70_000 } } });
    await h.start();
    const job = await h.runNext();
    expect(job).toMatchObject({ state: "failed", failureCode: "STEP_TIMEOUT" });
    expect(states(job)).toEqual(["done", "failed", "pending", "pending", "pending"]);
    await jest.advanceTimersByTimeAsync(20_000);
    expect(h.calls).not.toContain("recordBillModelResults");
  });

  it("fails the checks step at 60 s with STEP_TIMEOUT", async () => {
    const h = executorHarness({ script: { delayMs: { runChecks: 61_000 } } });
    await h.start();
    const job = await h.runNext();
    expect(job).toMatchObject({ state: "failed", failureCode: "STEP_TIMEOUT" });
    expect(states(job)[2]).toBe("failed");
  });

  it("fails the report step when the shared 60 s budget runs out, with the alert", async () => {
    const h = executorHarness({ script: { delayMs: { buildReport: 70_000 } } });
    await h.start();
    const job = await h.runNext();
    expect(job).toMatchObject({ state: "failed", failureCode: "STEP_TIMEOUT" });
    expect(states(job)).toEqual(["done", "done", "done", "done", "failed"]);
    expect(
      logged.filter((l) => l.includes("alert.case-processing.build-step-failed")),
    ).toHaveLength(1);
  });

  it("records the pages still unread failed when the read budget runs out, and goes on (BR3.2)", async () => {
    const h = executorHarness({
      pages: pagesOf(newFile(), 7),
      script: { readMs: (page) => (page === 7 ? 300_000 : 1_000) },
    });
    await h.start();
    const job = await h.runNext(5_000);
    expect(job.state).toBe("completed");
    expect(job.failedPages).toBe(1);
    expect(h.recorded.filter((r) => r.readState === "failed")).toHaveLength(1);
  });

  it("keeps completed steps after each step's failure, and the retry starts as BR2.9 says (NFR3.7)", async () => {
    for (const [call, from] of [
      ["recordBillModelResults", "bill-model"],
      ["runChecks", "checks"],
      ["buildFindings", "checks"],
      ["buildReport", "checks"],
    ] as const) {
      const h = executorHarness({ script: { fail: { [call]: ["INTERNAL"] } } });
      await h.start();
      const failed = await h.runNext();
      expect(failed.state).toBe("failed");
      await retryJob(h.operations, h.sessionId);
      const retried = await h.runNext();
      expect(retried).toMatchObject({ fromStep: from, state: "completed" });
    }
  });

  it("queues the held follow-up at the back of the queue in the same step as the job end [S6]", async () => {
    const h = executorHarness({ script: { delayMs: { buildReport: 500 } } });
    await h.start();
    const job = await h.claim();
    const running = h.executor.run(job);
    await h.start("checks");
    await jest.advanceTimersByTimeAsync(1_000);
    await running;
    const session = await h.session();
    // Jobs come back in queue order: the follow-up was queued when the job in front ended.
    expect(session.jobs.map((j) => [j.state, j.fromStep])).toEqual([
      ["completed", "read"],
      ["queued", "checks"],
    ]);
    const [first, held] = session.jobs;
    expect(held!.queuedAt).toBe(first!.finishedAt);
    expect(held!.queuedAt).toBeGreaterThan(first!.queuedAt!);
    expect(h.heldQueued).toBe(1);
  });

  it("decides again when a fix arrives as the job in front ends: never stranded [S25]", async () => {
    const h = executorHarness();
    await h.start();
    const job = await h.claim();
    const running = h.executor.run(job);
    const fix = startJob(h.operations, { sessionId: h.sessionId, from: "checks" });
    await jest.advanceTimersByTimeAsync(1_000);
    await Promise.all([running, fix]);
    const session = await h.session();
    expect(session.jobs.filter((j) => j.state === "held")).toHaveLength(0);
    expect(session.jobs.filter((j) => j.state === "queued")).toHaveLength(1);
  });

  it("moves a held follow-up's start to the failed job's retry start (BR2.9)", async () => {
    const h = executorHarness({ script: { fail: { buildBillModel: ["INTERNAL"] } } });
    await h.start();
    const job = await h.claim();
    const running = h.executor.run(job);
    await h.start("checks");
    await jest.advanceTimersByTimeAsync(1_000);
    await running;
    const queued = (await h.session()).jobs.find((j) => j.state === "queued");
    expect(queued?.fromStep).toBe("bill-model");
  });

  it("writes nothing for a worker whose lease was taken over [S14]", async () => {
    const h = executorHarness();
    await h.start();
    const job = await h.claim();
    await h.store.writeJob(job.jobId, job.leaseToken, { leaseToken: job.leaseToken + 1 });
    const before = h.calls.length;
    await h.executor.run(job);
    const after = await h.job(job.jobId);
    expect(after.state).toBe("running");
    expect(h.calls.slice(before)).toHaveLength(0);
  });

  it("never logs a session, file or page ID (BR1.2)", async () => {
    const h = executorHarness({ script: { fail: { runChecks: ["INTERNAL"] } } });
    await h.start();
    await h.runNext();
    const all = logged.join("");
    expect(all).not.toContain(h.sessionId);
    expect(all).not.toContain(h.fileId);
    for (const page of h.pages) expect(all).not.toContain(page.pageId);
  });

  it("answers a thrown fault of a called unit as a failed step, never a crash (BR1.3)", async () => {
    const h = executorHarness();
    h.units.analysis.runChecks = async () => {
      throw new Error("synthetic");
    };
    await h.start();
    const job = await h.runNext();
    expect(job).toMatchObject({ state: "failed", failureCode: "STEP_FAILED" });
  });
});

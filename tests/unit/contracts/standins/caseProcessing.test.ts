// Step 10: case-processing stand-in behaviour (C9; BR5.7, BR6.1, BR8.2, BR9.2, BR10.2). Since
// case-processing code-generation Step 26 the container wires the real unit: these checks run
// against it, adapted where the real unit's documented behaviour differs (Group 2 code summary).
import type { Result } from "@/contracts/types/errors";
import type { SessionId } from "@/contracts/types/ids";
import type { BillReaderAdapter } from "@/contracts/types/interfaces/c6";
import type { PageReading } from "@/contracts/types/shapes";
import { fail, ok } from "@/contracts/server/errors/result";
import { STUB_RULE_SNAPSHOT } from "@/contracts/standins/stubSnapshot";
import { captureLogs, type CapturedLogs } from "../harness/logCapture";
import {
  openSession,
  processAll,
  readFixture,
  reportOf,
  testContainer,
  upload,
  type TestContainer,
} from "../harness/standIns";

function code(result: Result<unknown>) {
  return result.ok ? "OK" : result.error.code;
}

/** An adapter whose reads wait until the test releases them. */
function heldAdapter() {
  const waiting: (() => void)[] = [];
  const adapter: BillReaderAdapter = {
    name: "recorded-output",
    schemaVersion: 1,
    readPage: () =>
      new Promise<Result<PageReading>>((resolve) =>
        waiting.push(() => resolve(fail("READ_REJECTED", "synthetic"))),
      ),
  };
  return { adapter, releaseAll: () => waiting.splice(0).forEach((release) => release()), waiting };
}

async function until(condition: () => boolean) {
  for (let i = 0; i < 200 && !condition(); i += 1) await new Promise((r) => setTimeout(r, 5));
}

describe("case-processing stand-in", () => {
  let env: TestContainer;
  let logs: CapturedLogs;
  let sessionId: SessionId;

  beforeEach(async () => {
    logs = captureLogs();
    env = await testContainer();
    sessionId = await openSession(env.c);
  });
  afterEach(async () => {
    logs.stop();
    await env.cleanup();
  });

  it("runs read, bill model, checks, findings and report in order and completes", async () => {
    await upload(env.c, sessionId, await readFixture("skeleton-bill.pdf"));
    expect(await processAll(env.c, sessionId)).toMatch(/^job_/);
    const progress = await env.c.caseProcessing.progress(sessionId);
    expect(progress).toEqual(
      ok({
        jobState: "completed",
        steps: ["read", "bill-model", "checks", "findings", "report"].map((step) => ({
          step,
          state: "done",
        })),
        reportReady: true,
        tooLong: false,
        firstLookReady: true,
        failedPages: 0,
      }),
    );
    const order = logs
      .lines()
      .filter((l) => l.event === "job.step-done")
      .map((l) => l.step);
    expect(order).toEqual(["read", "bill-model", "checks", "findings", "report"]);
  });

  it("releases the original after reading (FR2.3)", async () => {
    await upload(env.c, sessionId, await readFixture("skeleton-bill.pdf"));
    await processAll(env.c, sessionId);
    expect(await env.c.tempFiles.listFiles(sessionId)).toEqual(ok([]));
  });

  it("marks a page that cannot be read as failed, carries on, and still releases the original (BR9.2)", async () => {
    await upload(env.c, sessionId, await readFixture("skeleton-bill-fail.pdf"));
    await processAll(env.c, sessionId);
    const progress = await env.c.caseProcessing.progress(sessionId);
    expect(progress.ok && progress.value.jobState).toBe("completed");
    expect(progress.ok && progress.value.failedPages).toBe(1);
    expect(await env.c.tempFiles.listFiles(sessionId)).toEqual(ok([]));
  });

  it("runs one job per session: a second start while running gets JOB_RUNNING", async () => {
    await env.cleanup();
    const held = heldAdapter();
    env = await testContainer({ adapter: held.adapter });
    sessionId = await openSession(env.c);
    await upload(env.c, sessionId, await readFixture("skeleton-bill.pdf"));
    expect(code(await env.c.caseProcessing.startJob({ sessionId, from: "read" }))).toBe("OK");
    expect(await env.c.caseProcessing.isPreparing(sessionId)).toEqual(ok(true));
    expect(code(await env.c.caseProcessing.startJob({ sessionId, from: "read" }))).toBe(
      "JOB_RUNNING",
    );
    await until(() => held.waiting.length > 0);
    held.releaseAll();
    await env.c.caseProcessing.jobSettled(sessionId);
    expect(await env.c.caseProcessing.isPreparing(sessionId)).toEqual(ok(false));
    // Every page has a result and the original is released: nothing is left to read (BR2.2).
    expect(code(await env.c.caseProcessing.startJob({ sessionId, from: "read" }))).toBe(
      "VALIDATION_FAILED",
    );
    expect(code(await env.c.caseProcessing.startJob({ sessionId, from: "bill-model" }))).toBe("OK");
    await env.c.caseProcessing.jobSettled(sessionId);
  });

  it("cancel stops the job after its current call; nothing more is written (BR5.7)", async () => {
    await env.cleanup();
    const held = heldAdapter();
    env = await testContainer({ adapter: held.adapter });
    sessionId = await openSession(env.c);
    await upload(env.c, sessionId, await readFixture("skeleton-bill.pdf"));
    await env.c.caseProcessing.startJob({ sessionId, from: "read" });
    await until(() => held.waiting.length > 0);
    // `cancel` answers at once; the job stops at its next check point, after the current call.
    expect(code(await env.c.caseProcessing.cancel(sessionId))).toBe("OK");
    held.releaseAll();
    await env.c.caseProcessing.jobSettled(sessionId);
    const progress = await env.c.caseProcessing.progress(sessionId);
    expect(progress.ok && progress.value.jobState).toBe("cancelled");
    // The read step stopped before it ended, so it is not done.
    expect(progress.ok && progress.value.steps.map((s) => s.state)).toEqual([
      "pending",
      "pending",
      "pending",
      "pending",
      "pending",
    ]);
    // No revision was built: the unit answers NOT_FOUND (findings-report section 13).
    expect(code(await reportOf(env.c, sessionId))).toBe("NOT_FOUND");
    expect(code(await env.c.billAnalysis.viewCase(sessionId))).toBe("NOT_FOUND");
  });

  it("cancel with no job, and progress before any job", async () => {
    expect(code(await env.c.caseProcessing.cancel(sessionId))).toBe("OK");
    expect(code(await env.c.caseProcessing.progress(sessionId))).toBe("NOT_FOUND");
    expect(await env.c.caseProcessing.isPreparing(sessionId)).toEqual(ok(false));
  });

  it("answers retryJob NOT_FOUND with no job, and nothing to retry after a completed one", async () => {
    expect(code(await env.c.caseProcessing.retryJob(sessionId))).toBe("NOT_FOUND");
    await upload(env.c, sessionId, await readFixture("skeleton-bill.pdf"));
    await processAll(env.c, sessionId);
    expect(await env.c.caseProcessing.retryJob(sessionId)).toMatchObject(
      fail("VALIDATION_FAILED", "nothing to retry"),
    );
  });

  it("registers scheduled jobs with the BR6.1 checks", async () => {
    expect(env.c.caseProcessing.runner.names()).toEqual([
      // session-privacy's idle sweep is registered again by its Step 33 (Group 3); until then
      // idle sessions end at 30:00 on their next request (CN-SP14).
      "consented-record-deletion",
      "access-log-relay",
      "access-log-retention",
      // test-set-quality Steps 34, 48 and 50.
      "test-set-quarantine-sweep",
      "test-set-withdrawal-retry",
      "test-set-render",
      "test-set-promotion-settle",
      "test-set-export-build",
      "document-intake-sweep",
    ]);
    const job = {
      name: "another-job",
      schedule: "hourly",
      intervalSeconds: 3600,
      run: async () => ok({ processed: 0 }),
    };
    expect(code(await env.c.caseProcessing.registerScheduledJob(job))).toBe("OK");
    expect(code(await env.c.caseProcessing.registerScheduledJob(job))).toBe("VALIDATION_FAILED");
    expect(
      code(
        await env.c.caseProcessing.registerScheduledJob({
          ...job,
          name: "fast",
          intervalSeconds: 30,
        }),
      ),
    ).toBe("VALIDATION_FAILED");
  });

  it("pins the deep-frozen stub snapshot stand-in-0 (BR8.2)", () => {
    expect(STUB_RULE_SNAPSHOT.ruleLibraryVersion).toBe("stand-in-0");
    expect(Object.isFrozen(STUB_RULE_SNAPSHOT)).toBe(true);
    expect(Object.isFrozen(STUB_RULE_SNAPSHOT.checks[0])).toBe(true);
    expect(() => {
      (STUB_RULE_SNAPSHOT.checks as unknown as unknown[]).push({});
    }).toThrow(TypeError);
  });

  it("deletes the session's job and refuses a later start (BR5.9)", async () => {
    await upload(env.c, sessionId, await readFixture("skeleton-bill.pdf"));
    await processAll(env.c, sessionId);
    expect(await env.c.caseProcessing.deleteSessionData(sessionId)).toEqual(ok({ deleted: true }));
    expect(code(await env.c.caseProcessing.progress(sessionId))).toBe("NOT_FOUND");
    expect(code(await env.c.caseProcessing.startJob({ sessionId, from: "read" }))).toBe(
      "SESSION_INVALID",
    );
    expect(env.c.caseProcessing.listSessionKeyedEntities()).toEqual([
      "ProcessingJob",
      "SessionProcessing",
      "ProcessingRateCount",
    ]);
  });
});

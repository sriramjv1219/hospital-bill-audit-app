// case-processing code-generation Step 20: `progress`, `isPreparing` and the route rate count on
// the in-memory store (W9; BR6.1 to BR6.3; D-CD2; security-design section 2). The other units are
// stubs that fail the test when called: progress and isPreparing never call another unit.
import type { SessionId } from "@/contracts/types/ids";
import { checkRate } from "@/units/case-processing/operations/rateCount";
import { isPreparing } from "@/units/case-processing/operations/isPreparing";
import { progress } from "@/units/case-processing/operations/progress";
import { startJob } from "@/units/case-processing/operations/startJob";
import { registerCaseProcessingLogValues } from "@/units/case-processing/telemetry/logValues";
import {
  claim,
  codeOf,
  endClaimed,
  newFile,
  newSession,
  operationsContext,
  pagesOf,
  pagesStub,
} from "../support";

describe("progress and isPreparing", () => {
  let sessionId: SessionId;
  let stub: ReturnType<typeof pagesStub>;
  let env: ReturnType<typeof operationsContext>;

  beforeEach(() => {
    registerCaseProcessingLogValues();
    sessionId = newSession();
    stub = pagesStub(new Map([[sessionId, pagesOf(newFile(), 2)]]));
    env = operationsContext({ intake: stub.intake });
  });

  const shown = async () => {
    const answer = await progress(env.context, sessionId);
    if (!answer.ok) throw new Error(answer.error.code);
    return answer.value;
  };

  it("answers NOT_FOUND before any job, and isPreparing false", async () => {
    expect(codeOf(await progress(env.context, sessionId))).toBe("NOT_FOUND");
    expect(await isPreparing(env.context, sessionId)).toEqual({ ok: true, value: false });
  });

  it("shows a queued job with five pending steps and nothing ready", async () => {
    await startJob(env.context, { sessionId, from: "read" });
    expect(await shown()).toEqual({
      jobState: "queued",
      steps: ["read", "bill-model", "checks", "findings", "report"].map((step) => ({
        step,
        state: "pending",
      })),
      reportReady: false,
      tooLong: false,
      firstLookReady: false,
      failedPages: 0,
    });
  });

  it("shows the running job, never the held one, and isPreparing true [S22]", async () => {
    await startJob(env.context, { sessionId, from: "read" });
    await claim(env.store);
    await startJob(env.context, { sessionId, from: "checks" });
    expect((await shown()).jobState).toBe("running");
    expect(await isPreparing(env.context, sessionId)).toEqual({ ok: true, value: true });
  });

  it("answers isPreparing true for a held job alone (BR6.3)", async () => {
    await startJob(env.context, { sessionId, from: "read" });
    const job = await claim(env.store);
    await startJob(env.context, { sessionId, from: "checks" });
    await endClaimed(env.store, job, { state: "completed" });
    expect(await isPreparing(env.context, sessionId)).toEqual({ ok: true, value: true });
  });

  it("shows the finished job with the latest queuedAt once nothing runs", async () => {
    await startJob(env.context, { sessionId, from: "read" });
    await endClaimed(env.store, await claim(env.store), { state: "completed", failedPages: 2 });
    env.clock.advance(1_000);
    await startJob(env.context, { sessionId, from: "checks" });
    await endClaimed(env.store, await claim(env.store), {
      state: "failed",
      failureCode: "STEP_FAILED",
    });
    const answer = await shown();
    expect(answer.jobState).toBe("failed");
    expect(answer.failedPages).toBe(0);
    expect(await isPreparing(env.context, sessionId)).toEqual({ ok: true, value: false });
  });

  it("sets tooLong after 5 minutes for a typed bill with no first look (BR6.2)", async () => {
    await startJob(env.context, { sessionId, from: "read" });
    env.clock.advance(300_000);
    expect((await shown()).tooLong).toBe(false);
    env.clock.advance(1);
    expect((await shown()).tooLong).toBe(true);
  });

  it("sets tooLong after 10 minutes once photographed pages were seen [S2]", async () => {
    stub.pages.set(sessionId, pagesOf(newFile(), 12, "image"));
    await startJob(env.context, { sessionId, from: "read" });
    env.clock.advance(599_999);
    expect((await shown()).tooLong).toBe(false);
    env.clock.advance(2);
    expect((await shown()).tooLong).toBe(true);
  });

  it("keeps the 10-minute expectation for a later run from checks [S32]", async () => {
    stub.pages.set(sessionId, pagesOf(newFile(), 3, "image"));
    await startJob(env.context, { sessionId, from: "read" });
    await endClaimed(env.store, await claim(env.store), {
      state: "failed",
      failureCode: "STEP_FAILED",
    });
    await startJob(env.context, { sessionId, from: "checks" });
    env.clock.advance(400_000);
    expect((await shown()).tooLong).toBe(false);
  });

  it("never sets tooLong for a finished job", async () => {
    await startJob(env.context, { sessionId, from: "read" });
    await endClaimed(env.store, await claim(env.store), { state: "completed" });
    env.clock.advance(3_600_000);
    expect((await shown()).tooLong).toBe(false);
  });

  it("reads firstLookReady and reportReady from the session record", async () => {
    await startJob(env.context, { sessionId, from: "read" });
    const job = await claim(env.store);
    await env.store.sessionStep(
      sessionId,
      { actor: "job", work: false, fence: { jobId: job.jobId, leaseToken: job.leaseToken } },
      (view) => ({
        result: { ok: true, value: true },
        change: {
          processing: { firstLookReadyAt: view.now, reportReadyAt: view.now },
          updateJobs: [{ jobId: job.jobId, patch: { state: "completed", finishedAt: view.now } }],
        },
      }),
    );
    expect(await shown()).toMatchObject({ firstLookReady: true, reportReady: true });
  });

  it("makes no call to another unit and writes nothing", async () => {
    await startJob(env.context, { sessionId, from: "read" });
    const calls = stub.calls.length;
    const before = await env.store.readSession(sessionId);
    await progress(env.context, sessionId);
    await isPreparing(env.context, sessionId);
    const after = await env.store.readSession(sessionId);
    expect(stub.calls).toHaveLength(calls);
    expect(after.ok && after.value.processing?.revision).toBe(
      before.ok && before.value.processing?.revision,
    );
  });

  it("refuses a malformed session ID and passes on a store failure", async () => {
    expect(codeOf(await progress(env.context, "x"))).toBe("VALIDATION_FAILED");
    expect(codeOf(await isPreparing(env.context, "x"))).toBe("VALIDATION_FAILED");
    jest
      .spyOn(env.store, "readSession")
      .mockResolvedValue({ ok: false, error: { code: "STORE_UNAVAILABLE", reason: "x" } });
    expect(codeOf(await progress(env.context, sessionId))).toBe("STORE_UNAVAILABLE");
    expect(codeOf(await isPreparing(env.context, sessionId))).toBe("STORE_UNAVAILABLE");
  });
});

describe("the processing routes' rate count", () => {
  let sessionId: SessionId;
  let env: ReturnType<typeof operationsContext>;

  beforeEach(() => {
    sessionId = newSession();
    env = operationsContext();
  });

  async function countTo(group: "start" | "progress", n: number) {
    let last = "OK";
    for (let i = 0; i < n; i += 1) last = codeOf(await checkRate(env.context, sessionId, group));
    return last;
  }

  it("allows the 30th start call in a minute and refuses the 31st", async () => {
    expect(await countTo("start", 30)).toBe("OK");
    expect(codeOf(await checkRate(env.context, sessionId, "start"))).toBe("RATE_LIMITED");
  });

  it("allows the 60th progress call in a minute and refuses the 61st", async () => {
    expect(await countTo("progress", 60)).toBe("OK");
    expect(codeOf(await checkRate(env.context, sessionId, "progress"))).toBe("RATE_LIMITED");
  });

  it("counts the two groups apart", async () => {
    await countTo("start", 30);
    expect(codeOf(await checkRate(env.context, sessionId, "progress"))).toBe("OK");
  });

  it("starts a new window after a minute (never scaled)", async () => {
    await countTo("start", 31);
    env.clock.advance(60_000);
    expect(codeOf(await checkRate(env.context, sessionId, "start"))).toBe("OK");
  });

  it("answers SESSION_INVALID for a session whose deletion has started", async () => {
    await env.store.closeSession(sessionId, 86_400_000);
    expect(codeOf(await checkRate(env.context, sessionId, "start"))).toBe("SESSION_INVALID");
  });

  it("counts each session apart", async () => {
    await countTo("start", 31);
    expect(codeOf(await checkRate(env.context, newSession(), "start"))).toBe("OK");
  });
});

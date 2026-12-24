// case-processing code-generation Step 20: `retryJob` and the follow-ups that carry a failed job's
// work (W7; BR2.6, BR2.8, BR2.9; CN-CP4) on the in-memory store. Synthetic data only.
import type { FileId, SessionId } from "@/contracts/types/ids";
import type { StepStatus } from "@/units/case-processing/model/records";
import { retryJob } from "@/units/case-processing/operations/retryJob";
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

const steps = (...states: StepStatus["state"][]): StepStatus[] =>
  (["read", "bill-model", "checks", "findings", "report"] as const).map((step, i) => ({
    step,
    state: states[i] ?? "pending",
  }));

describe("retryJob", () => {
  let sessionId: SessionId;
  let fileA: FileId;
  let env: ReturnType<typeof operationsContext>;
  let queued: number;

  beforeEach(() => {
    registerCaseProcessingLogValues();
    sessionId = newSession();
    fileA = newFile();
    queued = 0;
    env = operationsContext({
      intake: pagesStub(new Map([[sessionId, pagesOf(fileA, 2)]])).intake,
      onQueued: () => void (queued += 1),
    });
  });

  const retry = () => retryJob(env.context, sessionId);
  async function failFirst(patch: Parameters<typeof endClaimed>[2]) {
    await startJob(env.context, { sessionId, from: "read" });
    await endClaimed(env.store, await claim(env.store), patch);
  }
  async function queuedJob() {
    const view = await env.store.readSession(sessionId);
    return view.ok ? view.value.jobs.find((j) => j.state === "queued") : undefined;
  }

  it("answers NOT_FOUND for a session with no job", async () => {
    expect(codeOf(await retry())).toBe("NOT_FOUND");
  });

  it("answers JOB_RUNNING while a job is queued, running or held", async () => {
    await startJob(env.context, { sessionId, from: "read" });
    expect(codeOf(await retry())).toBe("JOB_RUNNING");
    await claim(env.store);
    expect(codeOf(await retry())).toBe("JOB_RUNNING");
    await startJob(env.context, { sessionId, from: "checks" });
    expect(codeOf(await retry())).toBe("JOB_RUNNING");
  });

  it("answers VALIDATION_FAILED after a completed job: nothing to retry [S19]", async () => {
    await failFirst({ state: "completed", steps: steps("done", "done", "done", "done", "done") });
    expect(codeOf(await retry())).toBe("VALIDATION_FAILED");
  });

  it("answers VALIDATION_FAILED after a cancelled job", async () => {
    await failFirst({ state: "cancelled" });
    expect(codeOf(await retry())).toBe("VALIDATION_FAILED");
  });

  it("retries from checks after a failed checks step, at the back of the queue [S10]", async () => {
    await failFirst({
      state: "failed",
      failureCode: "STEP_FAILED",
      originalsReleased: true,
      steps: steps("done", "done", "failed"),
    });
    env.clock.advance(1_000);
    expect(codeOf(await retry())).toBe("OK");
    expect(await queuedJob()).toMatchObject({
      kind: "retry",
      fromStep: "checks",
      queuedAt: env.clock.now(),
    });
    expect(queued).toBe(2);
  });

  it("retries from checks after a failed findings or report step (outcomes are not kept)", async () => {
    await failFirst({
      state: "failed",
      failureCode: "STEP_TIMEOUT",
      originalsReleased: true,
      steps: steps("done", "done", "done", "done", "failed"),
    });
    await retry();
    expect((await queuedJob())?.fromStep).toBe("checks");
  });

  it("retries from bill-model after a failed bill-model step", async () => {
    await failFirst({
      state: "failed",
      failureCode: "STEP_FAILED",
      originalsReleased: true,
      steps: steps("done", "failed"),
    });
    await retry();
    expect((await queuedJob())?.fromStep).toBe("bill-model");
  });

  it("retries from bill-model after a read that timed out with its originals released [S29]", async () => {
    await failFirst({
      state: "timed-out",
      failureCode: "JOB_TIMEOUT",
      originalsReleased: true,
      steps: steps("failed"),
    });
    await retry();
    expect((await queuedJob())?.fromStep).toBe("bill-model");
  });

  it("retries from read with its files when nothing was read or released [S27]", async () => {
    await startJob(env.context, { sessionId, from: "read" });
    const job = await claim(env.store);
    await endClaimed(env.store, job, {
      state: "failed",
      failureCode: "STEP_FAILED",
      steps: steps("failed"),
    });
    await retry();
    expect(await queuedJob()).toMatchObject({ fromStep: "read" });
    expect((await queuedJob())?.onlyFileIds).toBeUndefined();
  });

  it("retries from read when the rules were unavailable before any step [S30]", async () => {
    await failFirst({ state: "failed", failureCode: "RULES_UNAVAILABLE", steps: steps() });
    await retry();
    expect((await queuedJob())?.fromStep).toBe("read");
  });

  it("carries a failed read into a later line fix: the follow-up starts from read [S27]", async () => {
    await failFirst({ state: "failed", failureCode: "STEP_FAILED", steps: steps("failed") });
    expect(codeOf(await startJob(env.context, { sessionId, from: "checks" }))).toBe("OK");
    expect(await queuedJob()).toMatchObject({ kind: "follow-up", fromStep: "read" });
  });

  it("carries a failed bill model into a later line fix: from bill-model (BR2.9)", async () => {
    await failFirst({
      state: "failed",
      failureCode: "STEP_FAILED",
      originalsReleased: true,
      steps: steps("done", "failed"),
    });
    await startJob(env.context, { sessionId, from: "checks" });
    expect((await queuedJob())?.fromStep).toBe("bill-model");
  });

  it("refuses with SESSION_INVALID once deletion has started", async () => {
    await failFirst({ state: "failed", failureCode: "STEP_FAILED", steps: steps("failed") });
    await env.store.closeSession(sessionId, 86_400_000);
    expect(codeOf(await retry())).toBe("SESSION_INVALID");
  });

  it("refuses a malformed session ID (BR1.3)", async () => {
    expect(codeOf(await retryJob(env.context, "not-an-id"))).toBe("VALIDATION_FAILED");
    expect(codeOf(await retryJob(env.context, undefined))).toBe("VALIDATION_FAILED");
  });

  it("answers STORE_UNAVAILABLE when the store fails", async () => {
    await failFirst({ state: "failed", failureCode: "STEP_FAILED", steps: steps("failed") });
    jest
      .spyOn(env.store, "sessionStep")
      .mockResolvedValueOnce({ ok: false, error: { code: "STORE_UNAVAILABLE", reason: "x" } });
    expect(codeOf(await retry())).toBe("STORE_UNAVAILABLE");
  });

  it("excludes the time spent deciding on Retry from idleMs once queued (observability 2)", async () => {
    await failFirst({ state: "failed", failureCode: "STEP_FAILED", steps: steps("failed") });
    // The job end left the session idle from now (the executor writes this; set it as it would).
    await env.store.sessionStep(sessionId, { actor: "operations", work: false }, (view) => ({
      result: { ok: true, value: true },
      change: { processing: { idleSince: view.now } },
    }));
    env.clock.advance(120_000);
    await retry();
    const view = await env.store.readSession(sessionId);
    expect(view.ok && view.value.processing).toMatchObject({ idleMs: 120_000 });
    expect(view.ok && view.value.processing?.idleSince).toBeUndefined();
  });
});

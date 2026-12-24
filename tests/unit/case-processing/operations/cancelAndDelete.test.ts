// case-processing code-generation Step 20: `cancel` and `deleteSessionData` on the in-memory store
// (W8, W12; BR2.7, BR9.1; NFR8.2; security-design section 3). Synthetic data only.
import type { SessionId } from "@/contracts/types/ids";
import { setLogDestination } from "@/contracts/server/log/logger";
import { cancel } from "@/units/case-processing/operations/cancel";
import { deleteSessionData } from "@/units/case-processing/operations/deleteSessionData";
import { startJob } from "@/units/case-processing/operations/startJob";
import { InMemoryProcessingStore } from "@/units/case-processing/store/inMemoryStore";
import { registerCaseProcessingLogValues } from "@/units/case-processing/telemetry/logValues";
import {
  claim,
  codeOf,
  fakeClock,
  newFile,
  newSession,
  operationsContext,
  pagesOf,
  pagesStub,
} from "../support";

describe("cancel and deleteSessionData", () => {
  let sessionId: SessionId;
  let env: ReturnType<typeof operationsContext>;

  beforeEach(() => {
    registerCaseProcessingLogValues();
    sessionId = newSession();
    env = operationsContext({
      intake: pagesStub(new Map([[sessionId, pagesOf(newFile(), 2)]])).intake,
    });
  });

  const states = async () => {
    const view = await env.store.readSession(sessionId);
    return view.ok ? view.value.jobs.map((j) => [j.state, j.stopRequested]) : [];
  };

  it("cancels a queued job at once", async () => {
    await startJob(env.context, { sessionId, from: "read" });
    expect(codeOf(await cancel(env.context, sessionId))).toBe("OK");
    expect(await states()).toEqual([["cancelled", false]]);
  });

  it("raises stopRequested on the running job and cancels the held one [S9]", async () => {
    await startJob(env.context, { sessionId, from: "read" });
    await claim(env.store);
    await startJob(env.context, { sessionId, from: "checks" });
    expect(codeOf(await cancel(env.context, sessionId))).toBe("OK");
    expect(await states()).toEqual([
      ["running", true],
      ["cancelled", false],
    ]);
  });

  it("answers at once without waiting for the worker (BR2.7)", async () => {
    await startJob(env.context, { sessionId, from: "read" });
    await claim(env.store);
    const started = Date.now();
    await cancel(env.context, sessionId);
    expect(Date.now() - started).toBeLessThan(1_000);
  });

  it("changes nothing when repeated, and with no job at all", async () => {
    expect(codeOf(await cancel(env.context, sessionId))).toBe("OK");
    await startJob(env.context, { sessionId, from: "read" });
    await cancel(env.context, sessionId);
    const before = await env.store.readSession(sessionId);
    await cancel(env.context, sessionId);
    const after = await env.store.readSession(sessionId);
    expect(after.ok && after.value.processing?.revision).toBe(
      before.ok && before.value.processing?.revision,
    );
  });

  it("still cancels once deletion has started (not a work step, BR1.1)", async () => {
    await startJob(env.context, { sessionId, from: "read" });
    await env.store.closeSession(sessionId, 86_400_000);
    expect(codeOf(await cancel(env.context, sessionId))).toBe("OK");
    expect(await states()).toEqual([["cancelled", false]]);
  });

  it("logs job.cancelled once per cancelled job, with no session ID", async () => {
    await startJob(env.context, { sessionId, from: "read" });
    const lines: string[] = [];
    setLogDestination({ write: (line: string) => void lines.push(line) });
    try {
      await cancel(env.context, sessionId);
      await cancel(env.context, sessionId);
    } finally {
      setLogDestination(undefined);
    }
    expect(lines.filter((l) => l.includes('"job.cancelled"'))).toHaveLength(1);
    expect(lines.join("")).not.toContain(sessionId);
  });

  it("marks the session idle when nothing is left running", async () => {
    await startJob(env.context, { sessionId, from: "read" });
    await cancel(env.context, sessionId);
    const view = await env.store.readSession(sessionId);
    expect(view.ok && view.value.processing?.idleSince).toBe(env.clock.now());
  });

  it("refuses a malformed session ID", async () => {
    expect(codeOf(await cancel(env.context, "nope"))).toBe("VALIDATION_FAILED");
    expect(codeOf(await deleteSessionData(env.context, 42))).toBe("VALIDATION_FAILED");
  });

  it("deletes every job, the processing record and the rate counts, and answers deleted [S20]", async () => {
    await startJob(env.context, { sessionId, from: "read" });
    await claim(env.store);
    await startJob(env.context, { sessionId, from: "checks" });
    await env.store.countRate(sessionId, "start", 60_000);
    expect(await deleteSessionData(env.context, sessionId)).toEqual({
      ok: true,
      value: { deleted: true },
    });
    expect(await env.store.remainingRecords(sessionId)).toEqual({ ok: true, value: 0 });
  });

  it("answers deleted on a repeat (BR9.1)", async () => {
    await startJob(env.context, { sessionId, from: "read" });
    await deleteSessionData(env.context, sessionId);
    expect(codeOf(await deleteSessionData(env.context, sessionId))).toBe("OK");
  });

  it("refuses later starts once deleted (the closed-session marker) [S18]", async () => {
    await startJob(env.context, { sessionId, from: "read" });
    await deleteSessionData(env.context, sessionId);
    expect(codeOf(await startJob(env.context, { sessionId, from: "read" }))).toBe(
      "SESSION_INVALID",
    );
    expect(await env.store.remainingRecords(sessionId)).toEqual({ ok: true, value: 0 });
  });

  it("answers STORE_UNAVAILABLE when a record is left, so session-privacy retries", async () => {
    await startJob(env.context, { sessionId, from: "read" });
    jest.spyOn(env.store, "remainingRecords").mockResolvedValueOnce({ ok: true, value: 1 });
    expect(codeOf(await deleteSessionData(env.context, sessionId))).toBe("STORE_UNAVAILABLE");
  });

  it("answers STORE_UNAVAILABLE when the marker or the delete cannot be written", async () => {
    const clock = fakeClock();
    let failing: string | undefined = "closeSession";
    const store = new InMemoryProcessingStore({
      clock,
      hooks: { fault: (op) => op === failing },
    });
    const faulty = operationsContext({ store, clock });
    expect(codeOf(await deleteSessionData(faulty.context, sessionId))).toBe("STORE_UNAVAILABLE");
    failing = "deleteSessionRecords";
    expect(codeOf(await deleteSessionData(faulty.context, sessionId))).toBe("STORE_UNAVAILABLE");
    failing = undefined;
    expect(codeOf(await deleteSessionData(faulty.context, sessionId))).toBe("OK");
  });

  it("lets a worker still in a call find its fenced write refused after deletion (BR5.3) [S31]", async () => {
    await startJob(env.context, { sessionId, from: "read" });
    const job = await claim(env.store);
    await deleteSessionData(env.context, sessionId);
    expect(await env.store.writeJob(job.jobId, job.leaseToken, { failedPages: 1 })).toEqual({
      ok: true,
      value: false,
    });
  });

  it("deletes one session's records only", async () => {
    const other = newSession();
    const both = operationsContext({
      intake: pagesStub(
        new Map([
          [sessionId, pagesOf(newFile(), 1)],
          [other, pagesOf(newFile(), 1)],
        ]),
      ).intake,
    });
    await startJob(both.context, { sessionId, from: "read" });
    await startJob(both.context, { sessionId: other, from: "read" });
    await deleteSessionData(both.context, sessionId);
    const view = await both.store.readSession(other);
    expect(view.ok && view.value.jobs).toHaveLength(1);
  });
});

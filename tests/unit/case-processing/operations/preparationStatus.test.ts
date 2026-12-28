// session-privacy code-generation Step 17: case-processing's `preparationStatus` (C9; CN-SP10;
// BR5.3, BR5.6 of session-privacy). `preparing` agrees with `isPreparing`; `preparationEndedAt` is
// `SessionProcessing.idleSince` once nothing is queued, running or held. A read: nothing is written.
// Synthetic sessions and pages only.
import { InMemoryProcessingStore } from "@/units/case-processing/store/inMemoryStore";
import { cancel } from "@/units/case-processing/operations/cancel";
import { isPreparing } from "@/units/case-processing/operations/isPreparing";
import { preparationStatus } from "@/units/case-processing/operations/preparationStatus";
import { startJob } from "@/units/case-processing/operations/startJob";
import { registerCaseProcessingLogValues } from "@/units/case-processing/telemetry/logValues";
import { createCaseProcessing } from "@/units/case-processing";
import {
  claim,
  codeOf,
  endClaimed,
  fakeClock,
  newFile,
  newSession,
  operationsContext,
  pagesOf,
  pagesStub,
} from "../support";

describe("preparationStatus (CN-SP10)", () => {
  beforeEach(() => registerCaseProcessingLogValues());

  function setUp(store?: InMemoryProcessingStore) {
    const sessionId = newSession();
    const stub = pagesStub(new Map([[sessionId, pagesOf(newFile(), 2)]]));
    const clock = fakeClock();
    const env = operationsContext({ intake: stub.intake, clock, ...(store ? { store } : {}) });
    return { sessionId, env };
  }

  it("answers preparing false with no end time when no job ever ran", async () => {
    const { sessionId, env } = setUp();
    expect(await preparationStatus(env.context, sessionId)).toEqual({
      ok: true,
      value: { preparing: false },
    });
  });

  it("answers preparing true and no end time while a job is queued", async () => {
    const { sessionId, env } = setUp();
    await startJob(env.context, { sessionId, from: "read" });
    expect(await preparationStatus(env.context, sessionId)).toEqual({
      ok: true,
      value: { preparing: true },
    });
  });

  it("answers preparing true while a job is running", async () => {
    const { sessionId, env } = setUp();
    await startJob(env.context, { sessionId, from: "read" });
    await claim(env.store);
    const status = await preparationStatus(env.context, sessionId);
    expect(status).toEqual({ ok: true, value: { preparing: true } });
  });

  it("answers preparing true for a held job alone (BR6.3)", async () => {
    const { sessionId, env } = setUp();
    await startJob(env.context, { sessionId, from: "read" });
    const job = await claim(env.store);
    await startJob(env.context, { sessionId, from: "checks" });
    await endClaimed(env.store, job, { state: "completed" });
    expect(await preparationStatus(env.context, sessionId)).toEqual({
      ok: true,
      value: { preparing: true },
    });
  });

  it("answers the time preparation ended once nothing is queued, running or held", async () => {
    const { sessionId, env } = setUp();
    await startJob(env.context, { sessionId, from: "read" });
    env.clock.advance(12 * 60_000);
    const endedAt = env.clock.now();
    expect((await cancel(env.context, sessionId)).ok).toBe(true);
    env.clock.advance(5 * 60_000);
    expect(await preparationStatus(env.context, sessionId)).toEqual({
      ok: true,
      value: { preparing: false, preparationEndedAt: new Date(endedAt).toISOString() },
    });
  });

  it("agrees with isPreparing in every state it is asked in", async () => {
    const { sessionId, env } = setUp();
    const agree = async () => {
      const status = await preparationStatus(env.context, sessionId);
      const preparing = await isPreparing(env.context, sessionId);
      expect(status.ok && preparing.ok).toBe(true);
      if (status.ok && preparing.ok) expect(status.value.preparing).toBe(preparing.value);
    };
    await agree();
    await startJob(env.context, { sessionId, from: "read" });
    await agree();
    await cancel(env.context, sessionId);
    await agree();
  });

  it("writes nothing: the session's processing record is unchanged by the read", async () => {
    const { sessionId, env } = setUp();
    await startJob(env.context, { sessionId, from: "read" });
    await cancel(env.context, sessionId);
    const before = await env.store.readSession(sessionId);
    env.clock.advance(60_000);
    await preparationStatus(env.context, sessionId);
    const after = await env.store.readSession(sessionId);
    expect(after.ok && before.ok && after.value.processing).toEqual(
      before.ok && before.value.processing,
    );
  });

  it("answers STORE_UNAVAILABLE when the store read fails", async () => {
    const store = new InMemoryProcessingStore({
      clock: fakeClock(),
      hooks: { fault: (op) => op === "readSession" },
    });
    const { sessionId, env } = setUp(store);
    expect(codeOf(await preparationStatus(env.context, sessionId))).toBe("STORE_UNAVAILABLE");
  });

  it("refuses a malformed session ID with VALIDATION_FAILED", async () => {
    const { env } = setUp();
    expect(codeOf(await preparationStatus(env.context, "not-an-id"))).toBe("VALIDATION_FAILED");
  });

  it("is on the C9 facade and counted with the other operations", async () => {
    const unit = createCaseProcessing({ profile: "test" });
    try {
      const sessionId = newSession();
      expect(await unit.preparationStatus(sessionId)).toEqual({
        ok: true,
        value: { preparing: false },
      });
    } finally {
      await unit.shutdown();
    }
  });
});

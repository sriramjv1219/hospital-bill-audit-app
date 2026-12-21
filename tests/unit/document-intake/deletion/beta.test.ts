// Business-logic tests for the closed beta and its reference codes (code-generation Steps 56 and
// 59; W14, LC-10; BR8.5, BR8.6; NFR8.7; S23, S24): which originals are kept after the cut, the
// hand-over's tries, time limit and abort, codes kept until confirmed shown, and the launch
// configuration refusing the beta. Every byte, consent and code is made up.
import type { FileId, SessionId } from "@/contracts/types/ids";
import { BETA_HANDOVER_POLICY } from "@/contracts/server/retry/policies";
import { readIntakeConfig } from "@/units/document-intake";
import { realSleep, type Sleep } from "@/units/document-intake/boundary";
import {
  BETA_OFF,
  checkLaunchBeta,
  handOver,
  HANDOVER_TRY_MS,
  HandoversUnderWay,
  keepsOriginal,
} from "@/units/document-intake/deletion/beta";
import { originalKey } from "@/units/document-intake/files/keys";
import { captureLogs, type CapturedLogs } from "../../contracts/harness/logCapture";
import { okRun, SESSION, setUp, syntheticFile, type Harness } from "../uploads/harness";
import { betaOn, codeOf, FakeConsent, FakeSink } from "./betaFakes";

async function completed(h: Harness, seed = 1): Promise<FileId> {
  h.state.script = okRun(1);
  const fileId = await h.upload(syntheticFile("pdf", 4_000, seed));
  const done = await h.complete(fileId);
  if (!done.ok) throw new Error(`complete failed: ${done.error.code}`);
  return fileId;
}

let logs: CapturedLogs;
beforeEach(() => {
  logs = captureLogs();
});
afterEach(() => logs.stop());

describe("which originals the beta keeps after the cut (BR3.8, BR8.5)", () => {
  it("keeps none with the beta off", async () => {
    expect(await keepsOriginal(BETA_OFF, { sessionId: SESSION, passwordProtected: false })).toBe(
      false,
    );
  });

  it("keeps the original of an unprotected file of a consenting session", async () => {
    const beta = betaOn(new FakeSink(), [SESSION]);
    expect(await keepsOriginal(beta, { sessionId: SESSION, passwordProtected: false })).toBe(true);
    expect(await keepsOriginal(beta, { sessionId: SESSION, passwordProtected: true })).toBe(false);
  });

  it("deletes when the consent lookup fails, or when no sink is wired", async () => {
    const throwing = {
      enabled: true,
      sink: new FakeSink(),
      consent: { betaConsentFor: () => Promise.reject(new Error("down")) },
    };
    expect(await keepsOriginal(throwing, { sessionId: SESSION, passwordProtected: false })).toBe(
      false,
    );
    const noSink = { enabled: true, consent: new FakeConsent([SESSION]) };
    expect(await keepsOriginal(noSink, { sessionId: SESSION, passwordProtected: false })).toBe(
      false,
    );
  });

  it("keeps the joined original at completion only in the beta, deleting the chunks", async () => {
    const h = setUp({ beta: betaOn(new FakeSink(), [SESSION]) });
    await h.stage();
    const fileId = await completed(h);
    const keys = h.bytes.keysOf(SESSION, fileId);
    expect(keys).toContain(originalKey(SESSION, fileId));
    expect(keys.some((k) => k.includes("/c/"))).toBe(false);
  });
});

describe("the hand-over (LC-10)", () => {
  it("retries a retryable answer 3 times with the policy's waits", async () => {
    const sink = new FakeSink();
    sink.failWith("STORE_UNAVAILABLE");
    const h = setUp({ beta: betaOn(sink, [SESSION]) });
    await h.stage();
    const fileId = await completed(h);
    const before = h.clock.now();
    await h.service.releaseOriginal({ sessionId: SESSION, fileId });
    expect(sink.calls).toBe(1 + BETA_HANDOVER_POLICY.retries);
    const waits = BETA_HANDOVER_POLICY.backoffMs.reduce((a, b) => a + b, 0);
    expect(h.clock.now() - before).toBeGreaterThanOrEqual(waits);
  });

  it("gives each try 30 s, then fails with the alert when the sink never answers", async () => {
    const sink = new FakeSink();
    sink.answer = () => "hang";
    const h = setUp({ beta: betaOn(sink, [SESSION]) });
    await h.stage();
    const fileId = await completed(h);
    const before = h.clock.now();
    expect((await h.service.releaseOriginal({ sessionId: SESSION, fileId })).ok).toBe(true);
    expect(sink.calls).toBe(4);
    expect(h.clock.now() - before).toBeGreaterThanOrEqual(
      4 * BETA_HANDOVER_POLICY.attemptTimeoutMs,
    );
    expect(logs.alerts().map((a) => a.event)).toEqual(["alert.beta-handover-failed"]);
    expect(h.bytes.keysOf(SESSION, fileId)).toEqual([]);
  });

  it("abandons before a try once the session's deletion has started", async () => {
    const sink = new FakeSink();
    const h = setUp({ beta: betaOn(sink, [SESSION]) });
    await h.stage();
    const fileId = await completed(h);
    const file = await h.record(fileId);
    await h.store.withSessionLock(SESSION, {}, async (tx) => {
      await tx.markDeletionStarted(h.clock.now());
      return { ok: true as const, value: undefined };
    });
    const outcome = await handOver(
      {
        store: h.store,
        bytes: h.bytes,
        clock: h.clock,
        sleep: h.clock.sleep,
        beta: betaOn(sink, [SESSION]),
        handovers: new HandoversUnderWay(),
      },
      file!,
    );
    expect(outcome).toEqual({ kind: "abandoned" });
    expect(sink.calls).toBe(0);
  });

  it("fails without a call when the original cannot be read", async () => {
    const sink = new FakeSink();
    const h = setUp({ beta: betaOn(sink, [SESSION]) });
    await h.stage();
    const fileId = await completed(h);
    await h.bytes.inner.deleteKeys([originalKey(SESSION, fileId)]);
    expect((await h.service.releaseOriginal({ sessionId: SESSION, fileId })).ok).toBe(true);
    expect(sink.calls).toBe(0);
    expect(logs.alerts().map((a) => a.event)).toContain("alert.beta-handover-failed");
  });

  it("cancels every hand-over of one session and only that session", () => {
    const under = new HandoversUnderWay();
    const other = `ses_${"Q".repeat(22)}` as SessionId;
    const a = under.start(SESSION);
    const b = under.start(SESSION);
    const c = under.start(other);
    expect(under.size).toBe(3);
    expect(under.cancel(SESSION)).toBe(2);
    expect([a.signal.aborted, b.signal.aborted, c.signal.aborted]).toEqual([true, true, false]);
    under.finish(other, c);
    expect(under.size).toBe(0);
    expect(under.cancel(SESSION)).toBe(0);
  });
});

describe("the try timer is cleared when the try ends (Step 56)", () => {
  /** A sleep that records each 30 s try wait's signal; that wait never ends on its own. */
  function recordingSleep(inner: Sleep) {
    const trySignals: AbortSignal[] = [];
    const sleep: Sleep = (ms, signal) => {
      if (ms !== HANDOVER_TRY_MS) return inner(ms, signal);
      if (signal) trySignals.push(signal);
      return new Promise<void>((resolve) => signal?.addEventListener("abort", () => resolve()));
    };
    return { sleep, trySignals };
  }

  async function prepared(sink: FakeSink) {
    const h = setUp({ beta: betaOn(sink, [SESSION]) });
    await h.stage();
    const fileId = await completed(h);
    return { h, file: (await h.record(fileId))! };
  }

  it("aborts the try wait as soon as the sink answers", async () => {
    const sink = new FakeSink();
    const { h, file } = await prepared(sink);
    const { sleep, trySignals } = recordingSleep(h.clock.sleep);
    const outcome = await handOver(
      {
        store: h.store,
        bytes: h.bytes,
        clock: h.clock,
        sleep,
        beta: betaOn(sink, [SESSION]),
        handovers: new HandoversUnderWay(),
      },
      file,
    );
    expect(outcome).toMatchObject({ kind: "handed" });
    expect(trySignals).toHaveLength(1);
    expect(trySignals[0].aborted).toBe(true);
  });

  it("aborts the try wait when the deletion cancels the hand-over", async () => {
    const sink = new FakeSink();
    sink.answer = () => "hang";
    const { h, file } = await prepared(sink);
    const { sleep, trySignals } = recordingSleep(h.clock.sleep);
    const handovers = new HandoversUnderWay();
    const pending = handOver(
      {
        store: h.store,
        bytes: h.bytes,
        clock: h.clock,
        sleep,
        beta: betaOn(sink, [SESSION]),
        handovers,
      },
      file,
    );
    while (sink.calls === 0) await new Promise((resolve) => setImmediate(resolve));
    expect(trySignals).toHaveLength(1);
    expect(trySignals[0].aborted).toBe(false);
    expect(handovers.cancel(SESSION)).toBe(1);
    expect(await pending).toEqual({ kind: "abandoned" });
    expect(trySignals[0].aborted).toBe(true);
    expect(sink.calls).toBe(1);
  });

  describe("the real sleep", () => {
    beforeEach(() => jest.useFakeTimers());
    afterEach(() => jest.useRealTimers());

    it("clears its timer when its signal aborts", async () => {
      const controller = new AbortController();
      const waiting = realSleep(HANDOVER_TRY_MS, controller.signal);
      expect(jest.getTimerCount()).toBe(1);
      controller.abort();
      expect(jest.getTimerCount()).toBe(0);
      await expect(waiting).resolves.toBeUndefined();
    });

    it("sets no timer for a signal already aborted, and waits in full without one", async () => {
      const controller = new AbortController();
      controller.abort();
      await realSleep(HANDOVER_TRY_MS, controller.signal);
      expect(jest.getTimerCount()).toBe(0);
      let done = false;
      const waiting = realSleep(1_000).then(() => {
        done = true;
      });
      jest.advanceTimersByTime(999);
      await Promise.resolve();
      expect(done).toBe(false);
      jest.advanceTimersByTime(1);
      await waiting;
      expect(done).toBe(true);
      expect(jest.getTimerCount()).toBe(0);
    });
  });
});

describe("the reference codes (W14, S23)", () => {
  it("keeps a code when the first read of the codes is lost, until confirmed shown", async () => {
    const h = setUp({ beta: betaOn(new FakeSink(), [SESSION]) });
    await h.stage();
    const fileId = await completed(h);
    await h.service.releaseOriginal({ sessionId: SESSION, fileId });
    const first = await h.service.betaReferenceCodes(SESSION);
    expect(first).toEqual({ ok: true, value: { referenceCodes: [codeOf(1)] } });
    // The first answer never reached the family: the code is still there.
    expect(await h.service.betaReferenceCodes(SESSION)).toEqual(first);
    expect(
      (
        await h.service.confirmBetaReferenceCodesShown({
          sessionId: SESSION,
          referenceCodes: [codeOf(1)],
        })
      ).ok,
    ).toBe(true);
    expect(await h.service.betaReferenceCodes(SESSION)).toEqual({
      ok: true,
      value: { referenceCodes: [] },
    });
  });

  it("clears only the codes confirmed, oldest file first, and ignores unknown ones", async () => {
    const h = setUp({ beta: betaOn(new FakeSink(), [SESSION]) });
    await h.stage();
    const a = await completed(h, 1);
    const b = await completed(h, 2);
    await h.service.releaseOriginal({ sessionId: SESSION, fileId: a });
    await h.service.releaseOriginal({ sessionId: SESSION, fileId: b });
    expect(await h.service.betaReferenceCodes(SESSION)).toEqual({
      ok: true,
      value: { referenceCodes: [codeOf(1), codeOf(2)] },
    });
    const confirm = (codes: string[]) =>
      h.service.confirmBetaReferenceCodesShown({ sessionId: SESSION, referenceCodes: codes });
    expect((await confirm([codeOf(2), "UNKNOWN000"])).ok).toBe(true);
    expect((await confirm([codeOf(2)])).ok).toBe(true);
    expect(await h.service.betaReferenceCodes(SESSION)).toEqual({
      ok: true,
      value: { referenceCodes: [codeOf(1)] },
    });
  });

  it("answers no codes with the beta off, and refuses a malformed code", async () => {
    const h = setUp();
    await h.stage();
    expect(await h.service.betaReferenceCodes(SESSION)).toEqual({
      ok: true,
      value: { referenceCodes: [] },
    });
    const bad = await h.service.confirmBetaReferenceCodesShown({
      sessionId: SESSION,
      referenceCodes: ["short"],
    });
    expect(!bad.ok && bad.error.code).toBe("VALIDATION_FAILED");
  });

  it("goes with the session", async () => {
    const h = setUp({ beta: betaOn(new FakeSink(), [SESSION]) });
    await h.stage();
    const fileId = await completed(h);
    await h.service.releaseOriginal({ sessionId: SESSION, fileId });
    expect((await h.service.deleteSessionData(SESSION)).ok).toBe(true);
    expect(await h.service.betaReferenceCodes(SESSION)).toEqual({
      ok: true,
      value: { referenceCodes: [] },
    });
  });
});

describe("the launch configuration (BR8.6, NFR8.7)", () => {
  it("refuses the beta on, a sink or a consent lookup in the launch profile", () => {
    expect(checkLaunchBeta("launch", BETA_OFF).ok).toBe(true);
    expect(checkLaunchBeta("launch", { enabled: true }).ok).toBe(false);
    expect(checkLaunchBeta("launch", { enabled: false, sink: new FakeSink() }).ok).toBe(false);
    expect(checkLaunchBeta("launch", { enabled: false, consent: new FakeConsent([]) }).ok).toBe(
      false,
    );
    expect(checkLaunchBeta("test", betaOn(new FakeSink(), [SESSION])).ok).toBe(true);
  });

  it("refuses DOCUMENT_INTAKE_BETA=1 in the launch profile, naming only the variable", () => {
    const refused = readIntakeConfig({ DOCUMENT_INTAKE_BETA: "1" }, "launch");
    expect(!refused.ok && refused.error.reason).toContain("launch profile");
    expect(readIntakeConfig({ DOCUMENT_INTAKE_BETA: "1" }, "test")).toMatchObject({
      ok: true,
      value: { betaEnabled: true },
    });
    expect(readIntakeConfig({}, "launch")).toMatchObject({
      ok: true,
      value: { betaEnabled: false },
    });
  });
});

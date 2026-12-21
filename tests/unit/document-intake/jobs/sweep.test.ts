// Business-logic tests for the clean-up job (code-generation Steps 57, 58 and 59; W16; BR9.1 to
// BR9.4; NFR3.9, NFR14.7; R-04, R-12; S25, S26): ended sessions in batches of 200, the 24-hour cap
// in every state, stuck cuts by attempt, `cleanupPending` files, keys no record needs, expiry, the
// gauges, and no liveness wired. Synthetic files, a fake renderer and a moved clock only.
import type { Result } from "@/contracts/types/errors";
import type { FileId, SessionId } from "@/contracts/types/ids";
import type { SessionLiveness, SessionLivenessAnswer } from "@/contracts/types/interfaces/c6";
import { fail, ok } from "@/contracts/server/errors/result";
import { KEY_ROOT, partKey } from "@/units/document-intake/files/keys";
import {
  BYTE_CAP_MS,
  IntakeSweep,
  STUCK_CUT_MS,
  SWEEP_INTERVAL_SECONDS,
  SWEEP_JOB_NAME,
} from "@/units/document-intake/jobs/sweep";
import type { IntakeFile } from "@/units/document-intake/model/records";
import { captureLogs, type CapturedLogs } from "../../contracts/harness/logCapture";
import {
  okRun,
  OTHER_SESSION,
  SESSION,
  sessionOf,
  setUp,
  syntheticFile,
  type Harness,
} from "../uploads/harness";

/** A liveness that answers per session; any session not named is live. */
class FakeLiveness implements SessionLiveness {
  asked = 0;
  constructor(private readonly answers = new Map<SessionId, SessionLivenessAnswer>()) {}
  set(sessionId: SessionId, answer: SessionLivenessAnswer) {
    this.answers.set(sessionId, answer);
  }
  async isLive(sessionId: SessionId): Promise<Result<SessionLivenessAnswer>> {
    this.asked += 1;
    return ok(this.answers.get(sessionId) ?? "live");
  }
}

async function completed(h: Harness, seed = 1, pages = 2, sessionId = SESSION): Promise<FileId> {
  h.state.script = okRun(pages);
  const fileId = await h.upload(syntheticFile("pdf", 4_000, seed), { sessionId });
  const done = await h.complete(fileId, sessionId);
  if (!done.ok) throw new Error(`complete failed: ${done.error.code}`);
  return fileId;
}

async function patch(h: Harness, fileId: FileId, change: Partial<IntakeFile>, sessionId = SESSION) {
  await h.store.withSessionLock(sessionId, {}, async (tx) => {
    await tx.updateFile(fileId, change);
    return ok(undefined);
  });
}

const run = async (h: Harness) => {
  const result = await h.unit.sweep.run();
  if (!result.ok) throw new Error(`sweep failed: ${result.error.code}`);
  return result.value;
};

let logs: CapturedLogs;
beforeEach(() => {
  logs = captureLogs();
});
afterEach(() => logs.stop());

const sweepLine = () =>
  logs
    .lines()
    .filter((l) => l.event === "document-intake.sweep")
    .at(-1);
const gaugesLine = () =>
  logs
    .lines()
    .filter((l) => l.event === "document-intake.gauges")
    .at(-1);

describe("the job (BR9.1)", () => {
  it("is a ScheduledJob named document-intake-sweep, every 5 minutes", () => {
    const h = setUp();
    const job = h.unit.sweep.job();
    expect(job.name).toBe(SWEEP_JOB_NAME);
    expect(job.intervalSeconds).toBe(SWEEP_INTERVAL_SECONDS);
    expect(SWEEP_INTERVAL_SECONDS).toBe(300);
  });

  it("fails whole when the store cannot be read, so the runner raises its alert", async () => {
    const h = setUp();
    const sweep = new IntakeSweep({
      ...h.unit.deps,
      sweepStore: {
        sweepSessions: async () => fail("STORE_UNAVAILABLE", "synthetic"),
        sweepFiles: async () => ok([]),
        stateCounts: async () => ok({}),
      },
      deleteSession: (sid) => h.service.deleteSessionData(sid),
    });
    const result = await sweep.run();
    expect(!result.ok && result.error.code).toBe("STORE_UNAVAILABLE");
  });
});

describe("ended sessions (BR9.2)", () => {
  it("deletes 300 ended sessions over two runs of 200 and 100", async () => {
    const liveness = new FakeLiveness();
    const h = setUp({ liveness });
    const sessions = Array.from(
      { length: 300 },
      (_, i) => `ses_${String(i).padStart(22, "0")}` as SessionId,
    );
    for (const sid of sessions) {
      await h.stage(sid);
      liveness.set(sid, "ended");
    }
    await run(h);
    expect(sweepLine()).toMatchObject({ sessionsExamined: 200, sessionsDeleted: 200 });
    await run(h);
    expect(sweepLine()).toMatchObject({ sessionsExamined: 100, sessionsDeleted: 100 });
    const left = await h.unit.deps.store.read(sessions[299], async (r) => ok(await r.checklist()));
    expect(left.ok && left.value).toBeUndefined();
  });

  it("leaves every session when no liveness is wired, a live upload included (S26)", async () => {
    const h = setUp();
    await h.stage();
    const fileId = await h.upload(syntheticFile("pdf", 4_000));
    await run(h);
    expect(sweepLine()).toMatchObject({ sessionsExamined: 1, sessionsDeleted: 0 });
    expect((await h.record(fileId))?.uploadState).toBe("receiving");
    expect(h.bytes.keysOf(SESSION, fileId).length).toBeGreaterThan(0);
  });

  it("leaves a session the liveness cannot answer for, or that throws", async () => {
    const h = setUp({
      liveness: {
        isLive: async (sid) => {
          if (sid === SESSION) return ok("unavailable");
          throw new Error("synthetic liveness fault");
        },
      },
    });
    await h.stage(SESSION);
    await h.stage(OTHER_SESSION);
    await run(h);
    expect(sweepLine()).toMatchObject({ sessionsDeleted: 0 });
  });

  it("deletes an ended session's folder within one run after a crash mid-cut (S25)", async () => {
    const liveness = new FakeLiveness();
    const h = setUp({ liveness });
    await h.stage();
    const done = await completed(h, 1);
    const cut = await completed(h, 2);
    await patch(h, cut, { uploadState: "splitting", splitStartedAt: h.clock.now() });
    h.clock.time += STUCK_CUT_MS + 1_000;
    await run(h);
    expect((await h.record(cut))?.uploadState).toBe("receiving");
    liveness.set(SESSION, "ended");
    await run(h);
    expect(h.bytes.keysOf(SESSION)).toEqual([]);
    expect(await h.record(done)).toBeUndefined();
  });
});

describe("the 24-hour cap (BR9.3)", () => {
  it.each(["announced", "receiving", "complete", "locked"] as const)(
    "deletes the bytes of a %s file past the cap and refuses it TIMED_OUT",
    async (state) => {
      const h = setUp();
      await h.stage();
      const fileId = await completed(h);
      await patch(h, fileId, { uploadState: state, lastWriteAt: h.clock.now() });
      h.clock.time += BYTE_CAP_MS + 1_000;
      await run(h);
      const record = await h.record(fileId);
      expect(record?.uploadState).toBe("refused");
      expect(record?.refusalCode).toBe("TIMED_OUT");
      expect(h.bytes.keysOf(SESSION, fileId)).toEqual([]);
      const alert = logs.alerts().find((a) => a.event === "alert.document-intake.stale-original");
      expect(alert).toMatchObject({ count: 1, step: SWEEP_JOB_NAME });
      expect(gaugesLine()).toMatchObject({ filesPastCap: 1 });
    },
  );

  it("leaves a file one second inside the cap, raising nothing", async () => {
    const h = setUp();
    await h.stage();
    const fileId = await completed(h);
    h.clock.time += BYTE_CAP_MS - 1_000;
    await run(h);
    expect((await h.record(fileId))?.uploadState).toBe("complete");
    expect(logs.alerts()).toEqual([]);
    expect(gaugesLine()).toMatchObject({ filesPastCap: 0 });
  });

  it("leaves released, removed and refused files, which hold no bytes", async () => {
    const h = setUp();
    await h.stage();
    const released = await completed(h, 1);
    await h.service.releaseOriginal({ sessionId: SESSION, fileId: released });
    const removed = await completed(h, 2);
    await h.service.removeFile({ sessionId: SESSION, fileId: removed });
    h.clock.time += BYTE_CAP_MS + 1_000;
    await run(h);
    expect((await h.record(released))?.uploadState).toBe("released");
    expect((await h.record(removed))?.uploadState).toBe("removed");
    expect(sweepLine()).toMatchObject({ filesPastCap: 0 });
  });

  it("leaves a file of a session whose deletion has started to that deletion", async () => {
    const h = setUp();
    await h.stage();
    const fileId = await completed(h);
    await h.store.withSessionLock(SESSION, {}, async (tx) => {
      await tx.markDeletionStarted(h.clock.now());
      return ok(undefined);
    });
    h.clock.time += BYTE_CAP_MS + 1_000;
    await run(h);
    expect((await h.record(fileId))?.uploadState).toBe("complete");
  });
});

describe("stuck cuts and cleanupPending (BR9.4, R-04)", () => {
  it("resets a cut stuck over 2 minutes to receiving, keeping its attempt number", async () => {
    const h = setUp();
    await h.stage();
    const fileId = await completed(h);
    const before = await h.record(fileId);
    await patch(h, fileId, { uploadState: "splitting", splitStartedAt: h.clock.now() });
    h.clock.time += STUCK_CUT_MS + 1_000;
    await run(h);
    const after = await h.record(fileId);
    expect(after?.uploadState).toBe("receiving");
    expect(after?.splitAttempt).toBe(before?.splitAttempt);
    expect(await h.pagesOf(fileId)).toEqual([]);
    expect(h.bytes.keysOf(SESSION, fileId).some((k) => /\/a\d\//.test(k))).toBe(false);
    expect(sweepLine()).toMatchObject({ cutsReset: 1 });
  });

  it("leaves a cut that is younger than 2 minutes, or that holds a renderer permit", async () => {
    const h = setUp();
    await h.stage();
    const young = await completed(h, 1);
    await patch(h, young, { uploadState: "splitting", splitStartedAt: h.clock.now() });
    await run(h);
    expect((await h.record(young))?.uploadState).toBe("splitting");
    const held = await h.permits.acquire({ sessionId: SESSION, fileId: young });
    expect(held.ok).toBe(true);
    h.clock.time += STUCK_CUT_MS + 1_000;
    jest.spyOn(h.permits, "holdsPermit").mockResolvedValue(true);
    await run(h);
    expect((await h.record(young))?.uploadState).toBe("splitting");
  });

  it("marks cleanupPending when the attempt's keys cannot be deleted, then finishes it next run", async () => {
    const h = setUp();
    await h.stage();
    const fileId = await completed(h);
    const attempt = (await h.record(fileId))!.splitAttempt;
    await patch(h, fileId, { uploadState: "splitting", splitStartedAt: h.clock.now() });
    h.clock.time += STUCK_CUT_MS + 1_000;
    h.bytes.failNext("deleteKeys");
    await run(h);
    expect(await h.record(fileId)).toMatchObject({
      uploadState: "receiving",
      cleanupPending: true,
      splitAttempt: attempt,
    });
    await run(h);
    expect(await h.record(fileId)).toMatchObject({
      cleanupPending: false,
      splitAttempt: attempt - 1,
    });
    expect(h.bytes.keysOf(SESSION, fileId).some((k) => /\/a\d\//.test(k))).toBe(false);
    expect(sweepLine()).toMatchObject({ cleanupsDone: 1 });
  });

  it("keeps the committed attempt's parts when finishing cleanup on a complete file", async () => {
    const h = setUp();
    await h.stage();
    const fileId = await completed(h, 1, 1);
    const file = (await h.record(fileId))!;
    await h.bytes.inner.putChunk(
      partKey(SESSION, fileId, file.splitAttempt + 1, 1),
      Uint8Array.of(1),
    );
    await patch(h, fileId, { cleanupPending: true, splitAttempt: file.splitAttempt + 1 });
    await run(h);
    const after = (await h.record(fileId))!;
    expect(after.cleanupPending).toBe(false);
    // A complete file keeps its number and the parts of the attempt it committed.
    expect(after.splitAttempt).toBe(file.splitAttempt + 1);
    expect(h.bytes.keysOf(SESSION, fileId)).toEqual([
      partKey(SESSION, fileId, file.splitAttempt + 1, 1),
    ]);
  });
});

describe("keys no record needs, expiry and the gauges (W16 steps 3 to 5)", () => {
  it("deletes a released file's left-over original and a complete file's stray chunk", async () => {
    const h = setUp();
    await h.stage();
    const released = await completed(h, 1);
    await h.service.releaseOriginal({ sessionId: SESSION, fileId: released });
    await h.bytes.inner.putChunk(`${KEY_ROOT}/${SESSION}/${released}/o`, Uint8Array.of(1));
    const complete = await completed(h, 2);
    await h.bytes.inner.putChunk(`${KEY_ROOT}/${SESSION}/${complete}/c/0`, Uint8Array.of(2));
    await run(h);
    expect(h.bytes.keysOf(SESSION, released)).toEqual([]);
    expect(h.bytes.keysOf(SESSION, complete).some((k) => k.includes("/c/"))).toBe(false);
    expect(sweepLine()).toMatchObject({ strayKeysDeleted: 2 });
  });

  it("deletes a key with no record once it is past the cap or its session has ended", async () => {
    const liveness = new FakeLiveness();
    const h = setUp({ liveness });
    const fid = `fil_${"N".repeat(22)}`;
    const old = `${KEY_ROOT}/${sessionOf("O")}/${fid}/o`;
    const young = `${KEY_ROOT}/${sessionOf("Y")}/${fid}/o`;
    const ended = `${KEY_ROOT}/${sessionOf("E")}/${fid}/o`;
    for (const key of [old, young, ended]) await h.bytes.inner.putChunk(key, Uint8Array.of(3));
    h.bytes.inner.backdate(old, BYTE_CAP_MS + 1_000);
    liveness.set(sessionOf("E"), "ended");
    await run(h);
    expect([...h.bytes.inner.objects.keys()]).toEqual([young]);
  });

  it("keeps the keys of a live file, and reports bytes held and the oldest byte's age", async () => {
    const h = setUp({ quotaBytes: 5_000_000_000 });
    await h.stage();
    const fileId = await completed(h, 1, 1);
    const held = h.bytes.keysOf(SESSION, fileId);
    h.clock.time += 120_000;
    await run(h);
    expect(h.bytes.keysOf(SESSION, fileId)).toEqual(held);
    const bytes = held.reduce((n, k) => n + h.bytes.inner.objects.get(k)!.byteLength, 0);
    expect(gaugesLine()).toMatchObject({
      bytesHeld: bytes,
      oldestByteAgeS: 120,
      quotaBytes: 5_000_000_000,
    });
    expect(gaugesLine()?.sinceLastSweepS).toBeUndefined();
    h.clock.time += 300_000;
    await run(h);
    expect(gaugesLine()).toMatchObject({ sinceLastSweepS: 300 });
  });

  it("expires rate-count rows and arrival rows past their time", async () => {
    const h = setUp();
    await h.stage();
    await completed(h);
    await h.unit.rateCounter.count(SESSION);
    h.clock.time += 3 * 60_000;
    await run(h);
    expect((sweepLine()?.rowsExpired as number) ?? 0).toBeGreaterThanOrEqual(2);
    expect(h.unit.rateCounter.size).toBe(0);
  });

  it("logs files by state, and counts only: no ID in any line", async () => {
    const h = setUp();
    await h.stage();
    const fileId = await completed(h);
    await run(h);
    const states = logs.lines().filter((l) => l.event === "document-intake.files");
    expect(states.find((l) => l.intakeState === "complete")).toMatchObject({ count: 1 });
    expect(states.find((l) => l.intakeState === "splitting")).toMatchObject({ count: 0 });
    expect(logs.raw()).not.toContain(SESSION);
    expect(logs.raw()).not.toContain(fileId);
  });

  it("answers how much it dealt with", async () => {
    const h = setUp();
    await h.stage();
    const fileId = await completed(h);
    h.clock.time += BYTE_CAP_MS + 1_000;
    expect(await run(h)).toEqual({ processed: 1 });
    expect(fileId).toBeDefined();
  });
});

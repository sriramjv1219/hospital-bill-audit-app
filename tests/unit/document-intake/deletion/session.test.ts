// Business-logic tests for session deletion (code-generation Steps 56 and 59; W15; BR8.4, BR8.5;
// NFR8.3; security-design section 12; S24): files in every state, keys first and records last, the
// deletion mark refusing later writes, the 5 s wait for live writes, a hand-over under way, the
// listing of stray keys, and the late chunk as built (W15 kept as built: SESSION_INVALID while the
// deletion is under way, NOT_FOUND after it). Synthetic files and a fake renderer only.
import type { FileId } from "@/contracts/types/ids";
import { ok } from "@/contracts/server/errors/result";
import { sessionPrefix } from "@/units/document-intake/files/keys";
import { writeUnderWay, LIVE_CUT_MS } from "@/units/document-intake/deletion/session";
import { captureLogs, type CapturedLogs } from "../../contracts/harness/logCapture";
import {
  okRun,
  OTHER_SESSION,
  SESSION,
  setUp,
  syntheticFile,
  type Harness,
} from "../uploads/harness";
import { betaOn, FakeSink } from "./betaFakes";

async function completed(h: Harness, seed = 1, pages = 2): Promise<FileId> {
  h.state.script = okRun(pages);
  const fileId = await h.upload(syntheticFile("pdf", 4_000, seed));
  const done = await h.complete(fileId);
  if (!done.ok) throw new Error(`complete failed: ${done.error.code}`);
  return fileId;
}

const DELETED = { ok: true, value: { deleted: true } };

async function setState(
  h: Harness,
  fileId: FileId,
  patch: Partial<NonNullable<Awaited<ReturnType<Harness["record"]>>>>,
) {
  await h.store.withSessionLock(SESSION, {}, async (tx) => {
    await tx.updateFile(fileId, patch);
    return ok(undefined);
  });
}

let logs: CapturedLogs;
beforeEach(() => {
  logs = captureLogs();
});
afterEach(() => logs.stop());

describe("deleteSessionData (W15, BR8.4)", () => {
  it("deletes complete, locked, partial, splitting, released and refused files whole", async () => {
    const h = setUp();
    await h.stage();
    const complete = await completed(h, 1);
    const locked = await completed(h, 2);
    await setState(h, locked, { uploadState: "locked" });
    const partial = await h.announce(syntheticFile("pdf", 9_000_000, 3));
    if (!partial.ok) throw new Error("announce failed");
    await h.service.appendChunk({
      sessionId: SESSION,
      fileId: partial.value.fileId,
      offset: 0,
      bytes: syntheticFile("pdf", 9_000_000, 3).subarray(0, 4_194_304),
    });
    const splitting = await completed(h, 4);
    await setState(h, splitting, {
      uploadState: "splitting",
      splitStartedAt: h.clock.now() - LIVE_CUT_MS - 1,
    });
    const released = await completed(h, 5);
    await h.service.releaseOriginal({ sessionId: SESSION, fileId: released });
    expect(h.bytes.keysOf(SESSION).length).toBeGreaterThan(0);
    expect(complete).toBeDefined();
    expect(await h.service.deleteSessionData(SESSION)).toEqual(DELETED);
    expect(h.bytes.keysOf(SESSION)).toEqual([]);
    expect(await h.service.listFiles(SESSION)).toEqual({ ok: true, value: { files: [] } });
  });

  it("deletes every key before any record, the records in one step after", async () => {
    const h = setUp();
    await h.stage();
    const fileId = await completed(h);
    const seen: boolean[] = [];
    h.bytes.before = async (op) => {
      if (op === "deleteKeys") seen.push((await h.record(fileId)) !== undefined);
    };
    expect(await h.service.deleteSessionData(SESSION)).toEqual(DELETED);
    expect(seen.length).toBeGreaterThan(0);
    expect(seen.every(Boolean)).toBe(true);
    expect(await h.record(fileId)).toBeUndefined();
  });

  it("deletes a stray key the area lists under the session's folder", async () => {
    const h = setUp();
    await h.stage();
    await completed(h);
    await h.bytes.inner.putChunk(`${sessionPrefix(SESSION)}stray/o`, Uint8Array.of(7));
    expect(await h.service.deleteSessionData(SESSION)).toEqual(DELETED);
    expect(h.bytes.keysOf(SESSION)).toEqual([]);
  });

  it("deletes every known key where the area cannot be listed", async () => {
    const h = setUp();
    await h.stage();
    await completed(h);
    h.bytes.failNext("listObjects", "always");
    expect(await h.service.deleteSessionData(SESSION)).toEqual(DELETED);
    expect(h.bytes.keysOf(SESSION)).toEqual([]);
  });

  it("refuses writes after the mark: chunk, completion, release, codes and the probe mark", async () => {
    const h = setUp();
    await h.stage();
    const file = syntheticFile("pdf", 4_000);
    const fileId = await h.upload(file);
    const done = await completed(h, 2);
    h.bytes.failNext("deleteKeys");
    expect((await h.service.deleteSessionData(SESSION)).ok).toBe(false);
    const code = async (p: Promise<{ ok: boolean; error?: { code: string } }>) => {
      const r = await p;
      return r.ok ? "OK" : r.error!.code;
    };
    expect(
      await code(h.service.appendChunk({ sessionId: SESSION, fileId, offset: 0, bytes: file })),
    ).toBe("SESSION_INVALID");
    expect(await code(h.complete(fileId))).toBe("SESSION_INVALID");
    expect(await code(h.service.releaseOriginal({ sessionId: SESSION, fileId: done }))).toBe(
      "SESSION_INVALID",
    );
    expect(await code(h.service.betaReferenceCodes(SESSION))).toBe("SESSION_INVALID");
    expect(await code(h.service.markProbeSession(SESSION))).toBe("SESSION_INVALID");
  });

  it("answers a late chunk NOT_FOUND once the deletion has finished (W15 as built)", async () => {
    const h = setUp();
    await h.stage();
    const file = syntheticFile("pdf", 4_000);
    const fileId = await h.upload(file);
    expect(await h.service.deleteSessionData(SESSION)).toEqual(DELETED);
    const late = await h.service.appendChunk({
      sessionId: SESSION,
      fileId,
      offset: 0,
      bytes: file,
    });
    expect(!late.ok && late.error.code).toBe("NOT_FOUND");
    expect(h.bytes.keysOf(SESSION)).toEqual([]);
  });

  it("waits at most 5 s for a live chunk write, then deletes anyway", async () => {
    const h = setUp();
    await h.stage();
    const fileId = await h.upload(syntheticFile("pdf", 4_000));
    await setState(h, fileId, { chunkWriteStartedAt: h.clock.now() });
    const before = h.clock.now();
    expect(await h.service.deleteSessionData(SESSION)).toEqual(DELETED);
    expect(h.clock.now() - before).toBeGreaterThanOrEqual(5_000);
    expect(h.clock.now() - before).toBeLessThan(5_500);
  });

  it("does not wait when no write is under way", async () => {
    const h = setUp();
    await h.stage();
    await completed(h);
    const before = h.clock.now();
    expect(await h.service.deleteSessionData(SESSION)).toEqual(DELETED);
    expect(h.clock.now()).toBe(before);
  });

  it("counts a recent cut and a recent chunk as live writes, and old ones not", () => {
    const base = { uploadState: "splitting" as const, chunkWriteStartedAt: undefined };
    const now = 10_000_000;
    expect(writeUnderWay([{ ...base, splitStartedAt: now - 1_000 } as never], now)).toBe(true);
    expect(writeUnderWay([{ ...base, splitStartedAt: now - LIVE_CUT_MS } as never], now)).toBe(
      false,
    );
    expect(
      writeUnderWay(
        [{ uploadState: "receiving", chunkWriteStartedAt: now - 29_000 } as never],
        now,
      ),
    ).toBe(true);
    expect(
      writeUnderWay(
        [{ uploadState: "receiving", chunkWriteStartedAt: now - 31_000 } as never],
        now,
      ),
    ).toBe(false);
  });

  it("never waits for a beta hand-over under way, which stops with its alert (S24)", async () => {
    const sink = new FakeSink();
    const h = setUp({ beta: betaOn(sink, [SESSION]) });
    await h.stage();
    const fileId = await completed(h);
    let deletion: Promise<unknown> | undefined;
    sink.answer = () => {
      deletion = h.service.deleteSessionData(SESSION);
      return "hang";
    };
    const releasing = h.service.releaseOriginal({ sessionId: SESSION, fileId });
    await releasing;
    expect(await deletion).toEqual(DELETED);
    expect(h.bytes.keysOf(SESSION)).toEqual([]);
    expect(h.unit.deps.handovers?.size).toBe(0);
    const alerts = logs.alerts().map((a) => a.event);
    expect(alerts).toContain("alert.beta-handover-failed");
    const outcome = logs.lines().find((l) => l.event === "document-intake.beta-handover");
    expect(outcome?.intakeOutcome).toBe("abandoned");
  });

  it("drops the session's rate-count rows", async () => {
    const h = setUp();
    await h.stage();
    await h.unit.rateCounter.count(SESSION);
    await h.unit.rateCounter.count(OTHER_SESSION);
    expect(h.unit.rateCounter.size).toBe(2);
    expect(await h.service.deleteSessionData(SESSION)).toEqual(DELETED);
    expect(h.unit.rateCounter.size).toBe(1);
  });

  it("forgets the probe mark with the session", async () => {
    const h = setUp();
    expect((await h.service.markProbeSession(SESSION)).ok).toBe(true);
    await h.service.listFiles(SESSION);
    expect(logs.lines().at(-1)).toMatchObject({ intakeProbe: "yes" });
    expect(await h.service.deleteSessionData(SESSION)).toEqual(DELETED);
    await h.service.listFiles(SESSION);
    expect(logs.lines().at(-1)).toMatchObject({ intakeProbe: "no" });
  });

  it("answers deleted for an empty session and again for a deleted one", async () => {
    const h = setUp();
    expect(await h.service.deleteSessionData(SESSION)).toEqual(DELETED);
    await h.stage();
    await completed(h);
    expect(await h.service.deleteSessionData(SESSION)).toEqual(DELETED);
    expect(await h.service.deleteSessionData(SESSION)).toEqual(DELETED);
  });

  it("leaves another session's records and bytes alone", async () => {
    const h = setUp();
    await h.stage(SESSION);
    await h.stage(OTHER_SESSION);
    h.state.script = okRun(1);
    const other = await h.upload(syntheticFile("pdf", 4_000, 8), { sessionId: OTHER_SESSION });
    await completed(h, 9);
    expect(await h.service.deleteSessionData(SESSION)).toEqual(DELETED);
    expect(h.bytes.keysOf(OTHER_SESSION, other).length).toBeGreaterThan(0);
  });

  it("logs the session deletion with counts only", async () => {
    const h = setUp();
    await h.stage();
    const fileId = await completed(h);
    await h.service.deleteSessionData(SESSION);
    const line = logs
      .lines()
      .find((l) => l.event === "document-intake.deletion" && l.deletionKind === "session");
    expect(line).toMatchObject({ intakeOutcome: "confirmed" });
    expect(line?.count).toBeGreaterThan(0);
    expect(logs.raw()).not.toContain(SESSION);
    expect(logs.raw()).not.toContain(fileId);
  });
});

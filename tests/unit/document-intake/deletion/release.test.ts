// Business-logic tests for the release of originals (code-generation Steps 55 and 59; W10;
// BR8.1, BR8.5, BR3.10; NFR3.8): every byte of the file goes, the check that none remains, a byte
// store failing once, a second call, every state, and the closed beta's one hand-over. Synthetic
// files and a fake renderer only.
import type { FileId } from "@/contracts/types/ids";
import { filePrefix, originalKey } from "@/units/document-intake/files/keys";
import { captureLogs, type CapturedLogs } from "../../contracts/harness/logCapture";
import {
  okRun,
  setUp,
  SESSION,
  OTHER_SESSION,
  syntheticFile,
  type Harness,
} from "../uploads/harness";
import { betaOn, codeOf, FakeSink } from "./betaFakes";

async function completed(h: Harness, seed = 1, pages = 2): Promise<FileId> {
  h.state.script = okRun(pages);
  const fileId = await h.upload(syntheticFile("pdf", 4_000, seed));
  const done = await h.complete(fileId);
  if (!done.ok) throw new Error(`complete failed: ${done.error.code}`);
  return fileId;
}

const release = (h: Harness, fileId: FileId, sessionId = SESSION) =>
  h.service.releaseOriginal({ sessionId, fileId });

let logs: CapturedLogs;
beforeEach(() => {
  logs = captureLogs();
});
afterEach(() => logs.stop());

describe("releaseOriginal (W10, BR8.1)", () => {
  it("deletes every byte of a read file and marks it released", async () => {
    const h = setUp();
    await h.stage();
    const fileId = await completed(h);
    expect(h.bytes.keysOf(SESSION, fileId).length).toBeGreaterThan(0);
    expect(await release(h, fileId)).toEqual({ ok: true, value: { deleted: true } });
    expect(h.bytes.keysOf(SESSION, fileId)).toEqual([]);
    const record = await h.record(fileId);
    expect(record?.uploadState).toBe("released");
    expect(record?.originalDeletedAt).toBe(h.clock.now());
  });

  it("answers deleted again on a second call, changing nothing (BR3.10)", async () => {
    const h = setUp();
    await h.stage();
    const fileId = await completed(h);
    await release(h, fileId);
    const at = (await h.record(fileId))?.originalDeletedAt;
    h.clock.time += 60_000;
    expect(await release(h, fileId)).toEqual({ ok: true, value: { deleted: true } });
    expect((await h.record(fileId))?.originalDeletedAt).toBe(at);
  });

  it("answers STORE_UNAVAILABLE, unchanged, while the byte store fails once, then releases", async () => {
    const h = setUp();
    await h.stage();
    const fileId = await completed(h);
    h.bytes.failNext("deleteKeys");
    const failed = await release(h, fileId);
    expect(!failed.ok && failed.error.code).toBe("STORE_UNAVAILABLE");
    expect((await h.record(fileId))?.uploadState).toBe("complete");
    expect(await release(h, fileId)).toEqual({ ok: true, value: { deleted: true } });
    expect(h.bytes.keysOf(SESSION, fileId)).toEqual([]);
  });

  it("refuses to mark the file released while a byte is still listed under it", async () => {
    const h = setUp();
    await h.stage();
    const fileId = await completed(h);
    let put = false;
    h.bytes.before = async (op) => {
      if (op === "listObjects" && !put) {
        put = true;
        await h.bytes.inner.putChunk(`${filePrefix(SESSION, fileId)}stray`, Uint8Array.of(1));
      }
    };
    const failed = await release(h, fileId);
    expect(!failed.ok && failed.error.code).toBe("STORE_UNAVAILABLE");
    expect((await h.record(fileId))?.uploadState).toBe("complete");
  });

  it("checks by reading the keys back where the area cannot be listed", async () => {
    const h = setUp();
    await h.stage();
    const fileId = await completed(h);
    h.bytes.failNext("listObjects", "always");
    expect((await release(h, fileId)).ok).toBe(true);
    expect(h.bytes.calls).toContain("getStream");
    expect((await h.record(fileId))?.uploadState).toBe("released");
  });

  it("answers deleted at once for a refused or removed file", async () => {
    const h = setUp();
    await h.stage();
    const removed = await completed(h, 1);
    await h.service.removeFile({ sessionId: SESSION, fileId: removed });
    expect(await release(h, removed)).toEqual({ ok: true, value: { deleted: true } });
    const docx = syntheticFile("docx", 500, 7);
    const announced = await h.announce(docx);
    if (!announced.ok) throw new Error("announce failed");
    const refused = announced.value.fileId;
    const sent = await h.send(refused, docx);
    expect(!sent.ok && sent.error.code).toBe("UNSUPPORTED_FORMAT");
    expect((await h.record(refused))?.uploadState).toBe("refused");
    expect(await release(h, refused)).toEqual({ ok: true, value: { deleted: true } });
  });

  it("refuses a file that was never read with VALIDATION_FAILED", async () => {
    const h = setUp();
    await h.stage();
    const fileId = await h.upload(syntheticFile("pdf", 4_000));
    const answer = await release(h, fileId);
    expect(!answer.ok && answer.error.code).toBe("VALIDATION_FAILED");
    expect(h.bytes.keysOf(SESSION, fileId).length).toBeGreaterThan(0);
  });

  it("answers NOT_FOUND for an unknown file or another session's file", async () => {
    const h = setUp();
    await h.stage();
    await h.stage(OTHER_SESSION);
    const fileId = await completed(h);
    const other = await release(h, fileId, OTHER_SESSION);
    expect(!other.ok && other.error.code).toBe("NOT_FOUND");
    const unknown = await release(h, `fil_${"Z".repeat(22)}` as FileId);
    expect(!unknown.ok && unknown.error.code).toBe("NOT_FOUND");
  });

  it("answers SESSION_INVALID once the session's deletion has started", async () => {
    const h = setUp();
    await h.stage();
    const fileId = await completed(h);
    h.bytes.failNext("deleteKeys");
    await h.service.deleteSessionData(SESSION);
    const answer = await release(h, fileId);
    expect(!answer.ok && answer.error.code).toBe("SESSION_INVALID");
  });

  it("answers busy, unchanged, when a cut under way does not end within 5 s", async () => {
    const h = setUp();
    await h.stage();
    const fileId = await completed(h);
    await h.store.withSessionLock(SESSION, {}, async (tx) => {
      await tx.updateFile(fileId, { uploadState: "splitting", splitStartedAt: h.clock.now() });
      return { ok: true as const, value: undefined };
    });
    const answer = await release(h, fileId);
    expect(!answer.ok && answer.error.code).toBe("STORE_UNAVAILABLE");
    expect((await h.record(fileId))?.uploadState).toBe("splitting");
    expect(h.bytes.keysOf(SESSION, fileId).length).toBeGreaterThan(0);
  });

  it("leaves no byte after a failed read followed by a release (US2.9)", async () => {
    const h = setUp();
    await h.stage();
    const fileId = await completed(h, 3, 1);
    const pages = await h.pagesOf(fileId);
    const failed = await h.service.recordReadResults({
      sessionId: SESSION,
      pageId: pages[0].pageId,
      readState: "failed",
    });
    expect(failed.ok).toBe(true);
    expect((await release(h, fileId)).ok).toBe(true);
    expect(h.bytes.keysOf(SESSION)).toEqual([]);
  });

  it("logs a release deletion with counts only", async () => {
    const h = setUp();
    await h.stage();
    const fileId = await completed(h);
    await release(h, fileId);
    const line = logs.lines().find((l) => l.event === "document-intake.deletion");
    expect(line).toMatchObject({ deletionKind: "release", intakeOutcome: "confirmed" });
    expect(logs.raw()).not.toContain(fileId);
    expect(logs.raw()).not.toContain(SESSION);
  });
});

describe("releaseOriginal in the closed beta (BR8.5)", () => {
  it("hands the original over once, keeps its code, then deletes every byte", async () => {
    const sink = new FakeSink();
    const h = setUp({ beta: betaOn(sink, [SESSION]) });
    await h.stage();
    const fileId = await completed(h);
    expect(h.bytes.inner.objects.has(originalKey(SESSION, fileId))).toBe(true);
    expect((await release(h, fileId)).ok).toBe(true);
    expect(sink.calls).toBe(1);
    expect(sink.sizes).toEqual([4_000]);
    expect(h.bytes.keysOf(SESSION, fileId)).toEqual([]);
    expect(await h.service.betaReferenceCodes(SESSION)).toEqual({
      ok: true,
      value: { referenceCodes: [codeOf(1)] },
    });
    expect(logs.raw()).not.toContain(codeOf(1));
  });

  it("never hands over twice when the delete fails after the hand-over", async () => {
    const sink = new FakeSink();
    const h = setUp({ beta: betaOn(sink, [SESSION]) });
    await h.stage();
    const fileId = await completed(h);
    h.bytes.failNext("deleteKeys");
    expect((await release(h, fileId)).ok).toBe(false);
    expect((await release(h, fileId)).ok).toBe(true);
    expect(sink.calls).toBe(1);
  });

  it("deletes the original anyway when the hand-over fails, raising the alert", async () => {
    const sink = new FakeSink();
    sink.failWith("INTERNAL");
    const h = setUp({ beta: betaOn(sink, [SESSION]) });
    await h.stage();
    const fileId = await completed(h);
    expect((await release(h, fileId)).ok).toBe(true);
    expect(sink.calls).toBe(4);
    expect(h.bytes.keysOf(SESSION, fileId)).toEqual([]);
    expect(logs.alerts().map((a) => a.event)).toContain("alert.beta-handover-failed");
    expect(await h.service.betaReferenceCodes(SESSION)).toEqual({
      ok: true,
      value: { referenceCodes: [] },
    });
  });

  it("stops after one try on an answer the policy does not retry", async () => {
    const sink = new FakeSink();
    sink.failWith("VALIDATION_FAILED");
    const h = setUp({ beta: betaOn(sink, [SESSION]) });
    await h.stage();
    const fileId = await completed(h);
    expect((await release(h, fileId)).ok).toBe(true);
    expect(sink.calls).toBe(1);
  });

  it("hands nothing over for a session without beta consent", async () => {
    const sink = new FakeSink();
    const h = setUp({ beta: betaOn(sink, [OTHER_SESSION]) });
    await h.stage();
    const fileId = await completed(h);
    expect(h.bytes.inner.objects.has(originalKey(SESSION, fileId))).toBe(false);
    expect((await release(h, fileId)).ok).toBe(true);
    expect(sink.calls).toBe(0);
  });
});

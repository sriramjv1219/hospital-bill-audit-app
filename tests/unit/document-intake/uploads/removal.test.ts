// Business-logic tests for removal and session deletion, first form (code-generation Step 20;
// W7, W15; BR3.10, BR8.3, BR8.4; reliability-design sections 5 and 8). Synthetic bytes only.
import type { FileId } from "@/contracts/types/ids";
import { okRun, OTHER_SESSION, SESSION, setUp, syntheticFile, type Harness } from "./harness";

const remove = (h: Harness, fileId: FileId, sessionId = SESSION) =>
  h.service.removeFile({ sessionId, fileId });

async function completed(h: Harness, seed = 1, pages = 2) {
  h.state.script = okRun(pages);
  const fileId = await h.upload(syntheticFile("pdf", 4_000, seed));
  const done = await h.complete(fileId);
  if (!done.ok) throw new Error(`complete failed: ${done.error.code}`);
  return fileId;
}

describe("removeFile (W7, BR8.3)", () => {
  it.each(["announced", "receiving", "complete", "locked", "refused"] as const)(
    "removes a %s file and deletes every byte it holds",
    async (state) => {
      const h = setUp();
      await h.stage();
      const file = syntheticFile("pdf", 4_000);
      let fileId: FileId;
      if (state === "announced") {
        const a = await h.announce(file);
        if (!a.ok) throw new Error("announce failed");
        fileId = a.value.fileId;
      } else {
        fileId = await h.upload(file);
        if (state === "complete") await h.complete(fileId);
        if (state === "locked" || state === "refused") {
          h.state.script =
            state === "locked"
              ? (await import("./harness")).outcomeRun("encrypted")
              : (await import("./harness")).outcomeRun("damaged");
          await h.complete(fileId);
        }
      }
      expect((await h.record(fileId))?.uploadState).toBe(state);
      expect(await remove(h, fileId)).toEqual({ ok: true, value: { removed: true } });
      expect((await h.record(fileId))?.uploadState).toBe("removed");
      expect(h.bytes.keysOf(SESSION, fileId)).toEqual([]);
    },
  );

  it("answers success again on a second removal (BR3.10)", async () => {
    const h = setUp();
    await h.stage();
    const fileId = await completed(h);
    await remove(h, fileId);
    expect(await remove(h, fileId)).toEqual({ ok: true, value: { removed: true } });
  });

  it("frees its place in the 20-file count", async () => {
    const h = setUp();
    await h.stage();
    const ids: FileId[] = [];
    for (let i = 0; i < 20; i += 1) {
      const a = await h.announce(syntheticFile("pdf", 100, i + 1));
      if (a.ok) ids.push(a.value.fileId);
    }
    expect((await h.announce(syntheticFile("pdf", 100, 50))).ok).toBe(false);
    await remove(h, ids[0]);
    expect((await h.announce(syntheticFile("pdf", 100, 50))).ok).toBe(true);
  });

  it("frees its pages in the 60-page count", async () => {
    const h = setUp();
    await h.stage();
    const big = await completed(h, 1, 55);
    h.state.script = okRun(10);
    const next = await h.upload(syntheticFile("pdf", 4_000, 2));
    await remove(h, big);
    expect((await h.complete(next)).ok).toBe(true);
  });

  it("is left out of the listing once removed", async () => {
    const h = setUp();
    await h.stage();
    const fileId = await completed(h);
    await remove(h, fileId);
    expect(await h.service.listFiles(SESSION)).toEqual({ ok: true, value: { files: [] } });
  });

  it("retries a failed delete on the next call until every byte is gone", async () => {
    const h = setUp();
    await h.stage();
    const fileId = await completed(h);
    h.bytes.failNext("deleteKeys");
    const failed = await remove(h, fileId);
    expect(!failed.ok && failed.error.code).toBe("STORE_UNAVAILABLE");
    expect((await h.record(fileId))?.uploadState).toBe("removed");
    expect(h.bytes.keysOf(SESSION, fileId).length).toBeGreaterThan(0);
    expect((await remove(h, fileId)).ok).toBe(true);
    expect(h.bytes.keysOf(SESSION, fileId)).toEqual([]);
  });

  it("waits for a cut under way and then removes, within 5.5 s", async () => {
    const h = setUp();
    await h.stage();
    h.state.script = okRun(2);
    const fileId = await h.upload(syntheticFile("pdf", 4_000));
    let release!: () => void;
    const gate = new Promise<void>((r) => {
      release = r;
    });
    let reached!: () => void;
    const arrived = new Promise<void>((r) => {
      reached = r;
    });
    h.bytes.before = (op) => {
      if (op !== "putStream") return undefined;
      h.bytes.before = undefined;
      reached();
      return gate;
    };
    const cutting = h.complete(fileId);
    await arrived;
    const start = h.clock.now();
    const removing = remove(h, fileId);
    for (let i = 0; i < 5; i += 1) await new Promise((r) => setImmediate(r));
    release();
    expect(await removing).toEqual({ ok: true, value: { removed: true } });
    expect(h.clock.now() - start).toBeLessThanOrEqual(5_500);
    await cutting;
    expect((await h.record(fileId))?.uploadState).toBe("removed");
    expect(h.bytes.keysOf(SESSION, fileId)).toEqual([]);
  });

  it("answers busy within 5.5 s when the cut does not end, leaving the file to its cut", async () => {
    const h = setUp();
    await h.stage();
    const fileId = await h.upload(syntheticFile("pdf", 4_000));
    await h.store.withSessionLock(SESSION, {}, async (tx) => {
      await tx.updateFile(fileId, {
        uploadState: "splitting",
        splitAttempt: 1,
        splitStartedAt: h.clock.now(),
      });
      return { ok: true, value: undefined };
    });
    const start = h.clock.now();
    const answer = await remove(h, fileId);
    expect(!answer.ok && answer.error).toMatchObject({
      code: "STORE_UNAVAILABLE",
      reason: "cut under way",
    });
    expect(h.clock.now() - start).toBeLessThanOrEqual(5_500);
    expect((await h.record(fileId))?.uploadState).toBe("splitting");
  });

  it("answers NOT_FOUND for an unknown file or another session's file", async () => {
    const h = setUp();
    await h.stage();
    const fileId = await completed(h);
    const unknown = await remove(h, `fil_${"U".repeat(22)}` as FileId);
    expect(!unknown.ok && unknown.error.code).toBe("NOT_FOUND");
    const foreign = await remove(h, fileId, OTHER_SESSION);
    expect(!foreign.ok && foreign.error.code).toBe("NOT_FOUND");
    expect((await h.record(fileId))?.uploadState).toBe("complete");
  });

  it("drops the file-name match of a removed file, so nothing is kept in memory", async () => {
    const h = setUp();
    await h.stage();
    const a = await h.announce(syntheticFile("pdf", 300), { fileName: "Final Bill.pdf" });
    if (!a.ok) throw new Error("announce failed");
    expect(h.service.names.size).toBe(1);
    await remove(h, a.value.fileId);
    expect(h.service.names.size).toBe(0);
  });
});

describe("deleteSessionData, first form (W15, BR8.4)", () => {
  it("deletes every record and byte of a session with files in every state", async () => {
    const h = setUp();
    await h.stage();
    await completed(h, 1);
    await h.upload(syntheticFile("pdf", 4_000, 2));
    await h.announce(syntheticFile("pdf", 4_000, 3));
    expect(h.bytes.keysOf(SESSION).length).toBeGreaterThan(0);
    expect(await h.service.deleteSessionData(SESSION)).toEqual({
      ok: true,
      value: { deleted: true },
    });
    expect(h.bytes.keysOf(SESSION)).toEqual([]);
    expect(await h.service.listFiles(SESSION)).toEqual({ ok: true, value: { files: [] } });
    const checklist = await h.service.checklist(SESSION);
    expect(checklist.ok && checklist.value.billStage).toBeUndefined();
  });

  it("answers deleted for an empty or already-deleted session", async () => {
    const h = setUp();
    expect(await h.service.deleteSessionData(SESSION)).toEqual({
      ok: true,
      value: { deleted: true },
    });
    await h.stage();
    await h.service.deleteSessionData(SESSION);
    expect(await h.service.deleteSessionData(SESSION)).toEqual({
      ok: true,
      value: { deleted: true },
    });
  });

  it("keeps the records while a key delete fails, so the retry knows what is left", async () => {
    const h = setUp();
    await h.stage();
    const fileId = await completed(h);
    h.bytes.failNext("deleteKeys");
    const failed = await h.service.deleteSessionData(SESSION);
    expect(!failed.ok && failed.error.code).toBe("STORE_UNAVAILABLE");
    expect(await h.record(fileId)).toBeDefined();
    expect((await h.service.deleteSessionData(SESSION)).ok).toBe(true);
    expect(h.bytes.keysOf(SESSION)).toEqual([]);
  });

  it("refuses later chunks and completions with SESSION_INVALID once marked", async () => {
    const h = setUp();
    await h.stage();
    const file = syntheticFile("pdf", 4_000);
    const fileId = await h.upload(file);
    h.bytes.failNext("deleteKeys");
    await h.service.deleteSessionData(SESSION);
    const completing = await h.complete(fileId);
    expect(!completing.ok && completing.error.code).toBe("SESSION_INVALID");
    const announcing = await h.announce(syntheticFile("pdf", 10, 9));
    expect(!announcing.ok && announcing.error.code).toBe("SESSION_INVALID");
  });

  it("leaves other sessions alone", async () => {
    const h = setUp();
    await h.stage(SESSION);
    await h.stage(OTHER_SESSION);
    const other = await h.upload(syntheticFile("pdf", 4_000), { sessionId: OTHER_SESSION });
    await h.upload(syntheticFile("pdf", 4_000, 2));
    await h.service.deleteSessionData(SESSION);
    expect(h.bytes.keysOf(OTHER_SESSION, other).length).toBeGreaterThan(0);
    expect(await h.record(other, OTHER_SESSION)).toBeDefined();
  });

  it("declares exactly its registry entries", () => {
    const h = setUp();
    expect(h.service.listSessionKeyedEntities()).toEqual([
      "UploadedFile",
      "UploadedDocument",
      "IntakeRateCount",
      "DocumentChecklist",
    ]);
  });
});

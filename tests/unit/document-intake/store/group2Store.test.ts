// Step 32: the in-memory store's Group 2 writes, the same behaviour the PostgreSQL store gives in
// tests/db/document-intake/group2.test.ts: a page's reading fields, the bill-model results and the
// family's choices, each committed only with its transaction. Synthetic values only.
import type { FileId, PageId, SessionId } from "@/contracts/types/ids";
import { fail, ok } from "@/contracts/server/errors/result";
import { newId } from "@/contracts/server/ids/newId";
import { newFileRecord } from "@/units/document-intake/model/records";
import { InMemoryIntakeStore } from "@/units/document-intake/store/inMemoryStore";

const S = `ses_${"M".repeat(22)}` as SessionId;

async function withPage(store: InMemoryIntakeStore) {
  const file = newFileRecord({
    fileId: newId("FileId"),
    sessionId: S,
    groupingKey: "g1",
    announceSeq: 1,
    sizeBytes: 10,
    sha256: "b".repeat(64),
    chunkSize: 4_194_304,
    now: 1,
  });
  const pageId = newId("PageId");
  await store.withSessionLock(S, { create: true }, async (tx) => {
    await tx.insertFile(file);
    await tx.insertPages([
      {
        pageId,
        fileId: file.fileId,
        pageNumber: 1,
        readState: "waiting",
        reuploadRequested: false,
        reuploadSkipped: false,
      },
    ]);
    return ok(undefined);
  });
  return { fileId: file.fileId as FileId, pageId: pageId as PageId };
}

describe("the in-memory store's Group 2 writes", () => {
  it("changes a page's reading fields, removes a field set to undefined, and answers absent pages", async () => {
    const store = new InMemoryIntakeStore();
    const { pageId } = await withPage(store);
    const r = await store.withSessionLock(S, {}, async (tx) => {
      await tx.updatePage(pageId, { readState: "read", legibility: 0.4, contentFound: false });
      const cleared = await tx.updatePage(pageId, { legibility: undefined });
      const missing = await tx.updatePage(newId("PageId"), { readState: "failed" });
      return ok({ cleared, missing });
    });
    expect(r.ok && r.value.missing).toBeUndefined();
    expect(r.ok && r.value.cleared).toMatchObject({ readState: "read", contentFound: false });
    expect(r.ok && r.value.cleared).not.toHaveProperty("legibility");
  });

  it("replaces the bill-model lists on every call and stamps the time", async () => {
    const store = new InMemoryIntakeStore();
    const { fileId, pageId } = await withPage(store);
    const other = newId("PageId");
    await store.withSessionLock(S, {}, async (tx) => {
      await tx.setBillModelResults(
        {
          duplicatePages: [{ copyPageId: other, keptPageId: pageId }],
          summaryBillFileIds: [fileId],
        },
        10,
      );
      return ok(undefined);
    });
    await store.withSessionLock(S, {}, async (tx) => {
      await tx.setBillModelResults({ duplicatePages: [], summaryBillFileIds: [] }, 20);
      return ok(undefined);
    });
    const read = await store.read(S, async (r) => ok(await r.checklist()));
    expect(read.ok && read.value).toMatchObject({
      duplicatePages: [],
      summaryBillFileIds: [],
      lastBillModelAt: 20,
    });
  });

  it("creates the checklist row for a session that had none", async () => {
    const store = new InMemoryIntakeStore();
    const fresh = `ses_${"N".repeat(22)}` as SessionId;
    const r = await store.withSessionLock(fresh, {}, async (tx) =>
      ok(await tx.setBillModelResults({ duplicatePages: [], summaryBillFileIds: [] }, 5)),
    );
    expect(r.ok && r.value).toMatchObject({ sessionId: fresh, lastBillModelAt: 5 });
  });

  it("keeps nothing of a transaction that fails", async () => {
    const store = new InMemoryIntakeStore();
    const { fileId, pageId } = await withPage(store);
    const r = await store.withSessionLock(S, {}, async (tx) => {
      await tx.updatePage(pageId, { readState: "read" });
      await tx.updateFile(fileId, { keptByFamily: true, typeCorrectedByUser: true });
      await tx.setBillModelResults({ duplicatePages: [], summaryBillFileIds: [fileId] }, 9);
      return fail("VALIDATION_FAILED", "synthetic refusal");
    });
    expect(r.ok).toBe(false);
    const read = await store.read(S, async (reader) =>
      ok({
        page: (await reader.pages())[0],
        file: await reader.file(fileId),
        checklist: await reader.checklist(),
      }),
    );
    expect(read.ok && read.value.page.readState).toBe("waiting");
    expect(read.ok && read.value.file?.keptByFamily).toBe(false);
    expect(read.ok && read.value.checklist?.summaryBillFileIds).toEqual([]);
  });
});

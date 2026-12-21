// Step 45: the stores' Group 3 writes, the same behaviour the PostgreSQL store gives in
// tests/db/document-intake/group3.test.ts: a page's re-upload, order and title-match fields, a
// document's order used, the pending-replacement rule with a replacement being cut, and every
// write committed only with its transaction. Synthetic values only.
import type { Pool, PoolClient } from "pg";
import type { DocumentId, FileId, PageId, SessionId } from "@/contracts/types/ids";
import { fail, ok } from "@/contracts/server/errors/result";
import { newId } from "@/contracts/server/ids/newId";
import { newFileRecord, type IntakeFile } from "@/units/document-intake/model/records";
import { InMemoryIntakeStore } from "@/units/document-intake/store/inMemoryStore";
import { PgIntakeStore } from "@/units/document-intake/store/pg/pgStore";

const S = `ses_${"M".repeat(22)}` as SessionId;
const OTHER = `ses_${"N".repeat(22)}` as SessionId;

function record(seq: number, over: Partial<IntakeFile> = {}): IntakeFile {
  return {
    ...newFileRecord({
      fileId: newId("FileId"),
      sessionId: S,
      groupingKey: "g1",
      announceSeq: seq,
      sizeBytes: 10,
      sha256: String(seq).padStart(64, "c"),
      chunkSize: 4_194_304,
      now: 1,
    }),
    ...over,
  };
}

async function withDocument(store: InMemoryIntakeStore) {
  const documentId = newId("DocumentId") as DocumentId;
  const file = record(1, { documentId, uploadState: "complete", pageCount: 2 });
  const pageIds = [newId("PageId"), newId("PageId")] as PageId[];
  await store.withSessionLock(S, { create: true }, async (tx) => {
    await tx.insertDocument({
      documentId,
      sessionId: S,
      groupingKey: "g1",
      kind: "pdf",
      orderChanged: false,
    });
    await tx.insertFile(file);
    await tx.insertPages(
      pageIds.map((pageId, i) => ({
        pageId,
        fileId: file.fileId,
        pageNumber: i + 1,
        readState: "waiting" as const,
        reuploadRequested: false,
        reuploadSkipped: false,
      })),
    );
    return ok(undefined);
  });
  return { documentId, fileId: file.fileId as FileId, pageIds };
}

describe("the in-memory store's Group 3 writes", () => {
  it("changes a page's re-upload, order and match fields and reads them back", async () => {
    const store = new InMemoryIntakeStore();
    const { pageIds } = await withDocument(store);
    const written = await store.withSessionLock(S, {}, async (tx) =>
      ok(
        await tx.updatePage(pageIds[0], {
          reuploadRequested: true,
          detectedOrder: 2,
          titleType: "pharmacy-bill",
        }),
      ),
    );
    expect(written.ok && written.value).toMatchObject({
      reuploadRequested: true,
      reuploadSkipped: false,
      detectedOrder: 2,
      titleType: "pharmacy-bill",
    });
    const read = await store.read(S, async (r) => ok(await r.pages()));
    expect(read.ok && read.value[0].titleType).toBe("pharmacy-bill");
  });

  it("writes a document's order used, clears a field set to undefined, and answers absent ones", async () => {
    const store = new InMemoryIntakeStore();
    const { documentId, pageIds } = await withDocument(store);
    const r = await store.withSessionLock(S, {}, async (tx) => {
      const set = await tx.updateDocument(documentId, {
        pageOrder: [pageIds[1], pageIds[0]],
        orderChanged: true,
      });
      const cleared = await tx.updateDocument(documentId, { pageOrder: undefined });
      const missing = await tx.updateDocument(newId("DocumentId"), { orderChanged: true });
      return ok({ set, cleared, missing });
    });
    expect(r.ok && r.value.set).toMatchObject({
      pageOrder: [pageIds[1], pageIds[0]],
      orderChanged: true,
    });
    expect(r.ok && r.value.cleared).not.toHaveProperty("pageOrder");
    expect(r.ok && r.value.missing).toBeUndefined();
  });

  it("keeps nothing of a transaction that failed", async () => {
    const store = new InMemoryIntakeStore();
    const { documentId, pageIds } = await withDocument(store);
    const failed = await store.withSessionLock(S, {}, async (tx) => {
      await tx.updatePage(pageIds[0], { reuploadSkipped: true });
      await tx.updateDocument(documentId, { orderChanged: true });
      return fail("STORE_UNAVAILABLE", "synthetic");
    });
    expect(failed.ok).toBe(false);
    const read = await store.read(S, async (r) =>
      ok({ pages: await r.pages(), docs: await r.documents() }),
    );
    expect(read.ok && read.value.pages[0].reuploadSkipped).toBe(false);
    expect(read.ok && read.value.docs[0].orderChanged).toBe(false);
  });

  it("refuses a second pending replacement while the first is being cut", async () => {
    const store = new InMemoryIntakeStore();
    const { pageIds } = await withDocument(store);
    const r = await store.withSessionLock(S, {}, async (tx) => {
      const first = record(2, { replacesPageId: pageIds[1] });
      await tx.insertFile(first);
      await tx.updateFile(first.fileId, {
        uploadState: "splitting",
        splitAttempt: 1,
        splitStartedAt: 5,
      });
      const second = await tx.insertFile(record(3, { replacesPageId: pageIds[1] }));
      return ok({ firstId: first.fileId, second });
    });
    expect(r.ok && r.value.second).toEqual({ pendingReplacement: r.ok && r.value.firstId });
  });

  it("allows a new replacement once the earlier one was applied or refused", async () => {
    const store = new InMemoryIntakeStore();
    const { pageIds } = await withDocument(store);
    const r = await store.withSessionLock(S, {}, async (tx) => {
      const applied = record(2, {
        replacesPageId: pageIds[1],
        uploadState: "complete",
        replacementApplied: true,
      });
      await tx.insertFile(applied);
      const refused = record(3, {
        replacesPageId: pageIds[0],
        uploadState: "refused",
        refusalCode: "REPLACEMENT_NOT_ONE_PAGE",
      });
      await tx.insertFile(refused);
      return ok({
        afterApplied: await tx.insertFile(record(4, { replacesPageId: pageIds[1] })),
        afterRefused: await tx.insertFile(record(5, { replacesPageId: pageIds[0] })),
      });
    });
    expect(r.ok && "inserted" in r.value.afterApplied).toBe(true);
    expect(r.ok && "inserted" in r.value.afterRefused).toBe(true);
  });

  it("never lets another session see or change a page or document", async () => {
    const store = new InMemoryIntakeStore();
    const { documentId, pageIds } = await withDocument(store);
    const r = await store.withSessionLock(OTHER, { create: true }, async (tx) =>
      ok({
        page: await tx.updatePage(pageIds[0], { reuploadSkipped: true }),
        doc: await tx.updateDocument(documentId, { orderChanged: true }),
        pages: await tx.pages(),
      }),
    );
    expect(r.ok && r.value).toEqual({ page: undefined, doc: undefined, pages: [] });
  });
});

describe("the PostgreSQL store's document write with a scripted client", () => {
  function storeWith(handle: (text: string, values: unknown[]) => unknown) {
    const log: { text: string; values: unknown[] }[] = [];
    const client = {
      query: async (q: string | { text: string; values: unknown[] }, values: unknown[] = []) => {
        const text = typeof q === "string" ? q : q.text;
        const vals = typeof q === "string" ? values : q.values;
        log.push({ text: text.replace(/\s+/g, " ").trim(), values: vals });
        return (handle(text, vals) as object | undefined) ?? { rows: [], rowCount: 0 };
      },
      release: () => undefined,
    };
    const pool = {
      connect: async () => client as unknown as PoolClient,
      end: async () => undefined,
    };
    return {
      store: new PgIntakeStore({
        process: "web",
        pool: pool as unknown as Pool,
        connectionString: "x",
      }),
      log,
    };
  }
  const DOC = `doc_${"D".repeat(22)}` as DocumentId;
  const P1 = `pag_${"1".repeat(22)}` as PageId;
  const docRow = {
    document_id: DOC,
    session_id: S,
    grouping_key: "g1",
    kind: "photos",
    order_changed: true,
    page_order: [P1],
  };

  it("names the session, casts the order to text[] and maps the row back", async () => {
    const { store, log } = storeWith((t) =>
      t.includes("UPDATE document_intake.uploaded_document") ? { rows: [docRow] } : undefined,
    );
    const r = await store.withSessionLock(S, {}, async (tx) =>
      ok(await tx.updateDocument(DOC, { pageOrder: [P1], orderChanged: true })),
    );
    expect(r.ok && r.value).toEqual({
      documentId: DOC,
      sessionId: S,
      groupingKey: "g1",
      kind: "photos",
      pageOrder: [P1],
      orderChanged: true,
    });
    const update = log.find((l) => l.text.startsWith("UPDATE document_intake.uploaded_document"))!;
    expect(update.text).toContain("page_order = $3::text[]");
    expect(update.text).toContain("session_id = $1 AND document_id = $2");
    expect(update.values).toEqual([S, DOC, [P1], true]);
  });

  it("reads with an empty patch, answers an absent document and refuses an unknown field", async () => {
    const { store, log } = storeWith(() => undefined);
    const r = await store.withSessionLock(S, {}, async (tx) =>
      ok(await tx.updateDocument(DOC, {})),
    );
    expect(r.ok && r.value).toBeUndefined();
    expect(
      log.some((l) => l.text.startsWith("SELECT * FROM document_intake.uploaded_document")),
    ).toBe(true);
    const bad = await store.withSessionLock(S, {}, async (tx) =>
      ok(await tx.updateDocument(DOC, { groupingKey: "x" } as never)),
    );
    expect(!bad.ok && bad.error.code).toBe("STORE_UNAVAILABLE");
  });

  it("maps the Group 3 page columns, defaults included", async () => {
    const { store } = storeWith((t) =>
      t.includes("FROM document_intake.page")
        ? {
            rows: [
              {
                page_id: P1,
                file_id: `fil_${"F".repeat(22)}`,
                page_number: 1,
                read_state: "unreadable",
                reupload_requested: true,
                reupload_skipped: false,
                replaced_by_file_id: null,
                detected_order: 3,
                title_type: null,
              },
            ],
          }
        : undefined,
    );
    const r = await store.read(S, async (reader) => ok(await reader.pages()));
    expect(r.ok && r.value[0]).toEqual({
      pageId: P1,
      fileId: `fil_${"F".repeat(22)}`,
      pageNumber: 1,
      readState: "unreadable",
      reuploadRequested: true,
      reuploadSkipped: false,
      detectedOrder: 3,
    });
  });
});

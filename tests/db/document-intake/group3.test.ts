// Step 45: migration 0003 and the PostgreSQL store's Group 3 columns (BR4.3, BR4.4, BR6.3, BR7.1
// to BR7.4, BR7.7; NFR3.7). A database of its own, signed in as di_web. Synthetic values only.
import type { DocumentId, FileId, PageId, SessionId } from "@/contracts/types/ids";
import { ok } from "@/contracts/server/errors/result";
import { newId } from "@/contracts/server/ids/newId";
import { newFileRecord, type IntakeFile } from "@/units/document-intake/model/records";
import { recordReadResults, skipReupload } from "@/units/document-intake/reading/results";
import { readIntakeMigrations } from "@/units/document-intake/store/migrate";
import { createIntakePool } from "@/units/document-intake/store/pg/pool";
import { PgIntakeStore } from "@/units/document-intake/store/pg/pgStore";
import type { IntakeStore } from "@/units/document-intake/store/store";
import type { IntakeDeps } from "@/units/document-intake/uploads/context";
import { createDiTestDatabase, describeDb, sqlState, type DiTestDatabase } from "./diDbHarness";

jest.setTimeout(120_000);

function record(session: SessionId, seq: number, over: Partial<IntakeFile> = {}): IntakeFile {
  return {
    ...newFileRecord({
      fileId: newId("FileId"),
      sessionId: session,
      groupingKey: "g1",
      announceSeq: seq,
      sizeBytes: 100,
      sha256: (seq * 7919).toString(16).padStart(64, "b"),
      chunkSize: 4_194_304,
      now: Date.now(),
    }),
    ...over,
  };
}

/** A session with one document of `count` complete one-page files (photos) or one PDF. */
async function document(
  store: IntakeStore,
  session: SessionId,
  kind: "photos" | "pdf",
  count: number,
) {
  const documentId = newId("DocumentId") as DocumentId;
  const fileIds: FileId[] = [];
  const pageIds: PageId[] = [];
  const made = await store.withSessionLock(session, { create: true }, async (tx) => {
    await tx.setBillStage("at-discharge", Date.now());
    await tx.insertDocument({
      documentId,
      sessionId: session,
      groupingKey: "g1",
      kind,
      orderChanged: false,
    });
    const files = kind === "pdf" ? 1 : count;
    for (let i = 0; i < files; i += 1) {
      const file = record(session, await tx.takeAnnounceSeq());
      await tx.insertFile(file);
      await tx.updateFile(file.fileId, {
        documentId,
        format: kind === "pdf" ? "pdf" : "jpeg",
        uploadState: "complete",
        receivedBytes: 100,
        splitAttempt: 1,
        pageCount: kind === "pdf" ? count : 1,
      });
      const pages = Array.from({ length: kind === "pdf" ? count : 1 }, (_, k) => ({
        pageId: newId("PageId") as PageId,
        fileId: file.fileId,
        pageNumber: k + 1,
        readState: "waiting" as const,
        reuploadRequested: false,
        reuploadSkipped: false,
      }));
      await tx.insertPages(pages);
      fileIds.push(file.fileId);
      pageIds.push(...pages.map((p) => p.pageId));
    }
    return ok(undefined);
  });
  if (!made.ok) throw new Error(made.error.reason);
  return { documentId, fileIds, pageIds };
}

const depsOver = (store: IntakeStore): IntakeDeps =>
  ({ store, clock: { now: () => Date.now() } }) as unknown as IntakeDeps;

describeDb("document-intake migration 0003 and the Group 3 store", () => {
  let db: DiTestDatabase;
  let store: PgIntakeStore;

  beforeAll(async () => {
    db = await createDiTestDatabase();
    const pool = createIntakePool("web", {
      connectionString: await db.urlFor("di_web"),
      allowPlainConnection: true,
    });
    if (!pool.ok) throw new Error(pool.error.reason);
    store = new PgIntakeStore(pool.value);
  });
  afterAll(async () => {
    await store.close();
    await db.drop();
  });

  it("is the third migration, applied once, and adds the re-upload, order and match columns", async () => {
    expect(readIntakeMigrations().map((m) => m.name)).toContain("0003_reupload_and_order.sql");
    const applied = await db
      .admin()
      .query("SELECT name FROM document_intake.di_schema_migrations ORDER BY id");
    expect(applied.rows.map((r) => r.name).slice(0, 3)).toEqual([
      "0001_schema_and_grants.sql",
      "0002_types_and_reading.sql",
      "0003_reupload_and_order.sql",
    ]);
    const columns = await db.admin().query(`
      SELECT table_name, column_name FROM information_schema.columns
      WHERE table_schema = 'document_intake' ORDER BY table_name, column_name`);
    const names = columns.rows.map((r) => `${r.table_name}.${r.column_name}`);
    for (const column of [
      "page.reupload_requested",
      "page.reupload_skipped",
      "page.replaced_by_file_id",
      "page.detected_order",
      "page.title_type",
      "uploaded_document.page_order",
    ]) {
      expect(names).toContain(column);
    }
    // 0001's replacement column is not added twice, and nothing holds a title or any text.
    expect(names.filter((n) => n === "uploaded_file.replacement_applied")).toHaveLength(1);
    const banned = /\.(printed_title|title|file_name|media_type|password|page_text|text)$/;
    expect(names.filter((n) => banned.test(n))).toEqual([]);
    const second = await db.migrate();
    expect(second.applied).toEqual([]);
  });

  it("refuses a page both asked for and skipped, a bad order, a bad match and a long order", async () => {
    const pool = await db.as("di_web");
    const session = newId("SessionId");
    const { documentId, pageIds } = await document(store, session, "pdf", 2);
    const page = pageIds[0];
    expect(
      await sqlState(
        pool,
        `UPDATE document_intake.page SET reupload_requested = true, reupload_skipped = true
         WHERE page_id = $1`,
        [page],
      ),
    ).toBe("23514");
    expect(
      await sqlState(
        pool,
        "UPDATE document_intake.page SET detected_order = 61 WHERE page_id = $1",
        [page],
      ),
    ).toBe("23514");
    expect(
      await sqlState(
        pool,
        "UPDATE document_intake.page SET title_type = 'FINAL BILL' WHERE page_id = $1",
        [page],
      ),
    ).toBe("23514");
    const long = Array.from({ length: 61 }, () => newId("PageId"));
    expect(
      await sqlState(
        pool,
        "UPDATE document_intake.uploaded_document SET page_order = $2::text[] WHERE document_id = $1",
        [documentId, long],
      ),
    ).toBe("23514");
  });

  it("reads and writes the re-upload, order and match fields, scoped to the session", async () => {
    const session = newId("SessionId");
    const { documentId, fileIds, pageIds } = await document(store, session, "pdf", 3);
    const written = await store.withSessionLock(session, {}, async (tx) => {
      const pageOut = await tx.updatePage(pageIds[1], {
        reuploadRequested: true,
        detectedOrder: 2,
        titleType: "final-bill",
        printedPage: 2,
        printedTotal: 3,
      });
      const docOut = await tx.updateDocument(documentId, {
        pageOrder: [pageIds[2], pageIds[0], pageIds[1]],
        orderChanged: true,
      });
      return ok({ pageOut, docOut });
    });
    expect(written.ok && written.value.pageOut).toMatchObject({
      reuploadRequested: true,
      reuploadSkipped: false,
      detectedOrder: 2,
      titleType: "final-bill",
    });
    expect(written.ok && written.value.docOut).toMatchObject({
      pageOrder: [pageIds[2], pageIds[0], pageIds[1]],
      orderChanged: true,
    });
    // Another session's IDs find nothing.
    const other = await store.withSessionLock(newId("SessionId"), { create: true }, async (tx) =>
      ok({
        page: await tx.updatePage(pageIds[1], { reuploadSkipped: true }),
        doc: await tx.updateDocument(documentId, { orderChanged: false }),
      }),
    );
    expect(other.ok && other.value).toEqual({ page: undefined, doc: undefined });
    const replaced = await store.withSessionLock(session, {}, async (tx) => {
      const replacement = record(session, await tx.takeAnnounceSeq(), {
        replacesPageId: pageIds[1],
      });
      await tx.insertFile(replacement);
      return ok(await tx.updatePage(pageIds[1], { replacedByFileId: replacement.fileId }));
    });
    expect(replaced.ok && replaced.value?.replacedByFileId).toMatch(/^fil_/);
    expect(fileIds).toHaveLength(1);
  });

  it("refuses a second pending replacement while the first is being cut (NFR3.7)", async () => {
    const session = newId("SessionId");
    const { pageIds } = await document(store, session, "pdf", 2);
    const answers = await store.withSessionLock(session, {}, async (tx) => {
      await tx.updatePage(pageIds[1], { readState: "unreadable", reuploadRequested: true });
      const first = record(session, await tx.takeAnnounceSeq(), { replacesPageId: pageIds[1] });
      const inserted = await tx.insertFile(first);
      await tx.updateFile(first.fileId, {
        uploadState: "splitting",
        splitAttempt: 1,
        splitStartedAt: Date.now(),
      });
      const second = record(session, await tx.takeAnnounceSeq(), { replacesPageId: pageIds[1] });
      return ok({ inserted, second: await tx.insertFile(second), firstId: first.fileId });
    });
    expect(answers.ok).toBe(true);
    if (!answers.ok) return;
    expect("inserted" in answers.value.inserted).toBe(true);
    expect(answers.value.second).toEqual({ pendingReplacement: answers.value.firstId });
  });

  it("refuses a result after the file's release and changes nothing (BR7.1)", async () => {
    const session = newId("SessionId");
    const { fileIds, pageIds } = await document(store, session, "pdf", 1);
    const deps = depsOver(store);
    const first = await recordReadResults(deps, {
      sessionId: session,
      pageId: pageIds[0],
      readState: "read",
      legibility: 0.9,
    });
    expect(first.ok).toBe(true);
    await store.withSessionLock(session, {}, async (tx) => {
      await tx.updateFile(fileIds[0], { uploadState: "released", originalDeletedAt: Date.now() });
      return ok(undefined);
    });
    const late = await recordReadResults(deps, {
      sessionId: session,
      pageId: pageIds[0],
      readState: "unreadable",
      legibility: 0.1,
    });
    expect(!late.ok && late.error.code).toBe("VALIDATION_FAILED");
    const pages = await store.read(session, async (r) => ok(await r.pages()));
    expect(pages.ok && pages.value[0]).toMatchObject({
      readState: "read",
      legibility: expect.closeTo(0.9, 5),
      reuploadRequested: false,
    });
  });

  it("orders a shuffled photo document and refines its types in one transaction (S15, S2)", async () => {
    const session = newId("SessionId");
    const { documentId, fileIds, pageIds } = await document(store, session, "photos", 4);
    const deps = depsOver(store);
    const printed = [3, 1, 4, 2];
    for (const [i, pageId] of pageIds.entries()) {
      const answer = await recordReadResults(deps, {
        sessionId: session,
        pageId,
        readState: "read",
        legibility: 0.95,
        pageOfPage: { current: printed[i], total: 4 },
        contentFound: true,
        ...(i === 1 ? { printedTitle: "Interim Bill (synthetic)" } : {}),
      });
      expect(answer.ok).toBe(true);
    }
    const after = await store.read(session, async (r) =>
      ok({ docs: await r.documents(), files: await r.files(), pages: await r.pages() }),
    );
    if (!after.ok) throw new Error("no read");
    const doc = after.value.docs.find((d) => d.documentId === documentId)!;
    expect(doc.orderChanged).toBe(true);
    expect(doc.pageOrder).toEqual([pageIds[1], pageIds[3], pageIds[0], pageIds[2]]);
    for (const fileId of fileIds) {
      expect(after.value.files.find((f) => f.fileId === fileId)).toMatchObject({
        documentType: "interim-bill",
        typeSource: "printed-title",
      });
    }
    // Only the match is kept, never the title.
    const raw = await db
      .admin()
      .query("SELECT row_to_json(p)::text AS j FROM document_intake.page p");
    expect(raw.rows.map((r) => r.j).join("")).not.toContain("synthetic");
  });

  it("keeps a skip and clears the request (BR7.7)", async () => {
    const session = newId("SessionId");
    const { pageIds } = await document(store, session, "pdf", 1);
    const deps = depsOver(store);
    await recordReadResults(deps, { sessionId: session, pageId: pageIds[0], readState: "failed" });
    const skipped = await skipReupload(deps, { sessionId: session, pageId: pageIds[0] });
    expect(skipped.ok).toBe(true);
    const pages = await store.read(session, async (r) => ok(await r.pages()));
    expect(pages.ok && pages.value[0]).toMatchObject({
      readState: "failed",
      reuploadRequested: false,
      reuploadSkipped: true,
    });
  });
});

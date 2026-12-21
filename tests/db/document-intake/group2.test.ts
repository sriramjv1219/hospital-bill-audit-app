// Step 32: migration 0002 and the PostgreSQL store's Group 2 columns (BR6.4, BR6.5, BR7.1, BR7.6,
// BR10.3, BR11.1). A database of its own, signed in as di_web. Synthetic values only.
import type { DocumentId, FileId, PageId, SessionId } from "@/contracts/types/ids";
import { ok } from "@/contracts/server/errors/result";
import { newId } from "@/contracts/server/ids/newId";
import { newFileRecord, type IntakeFile } from "@/units/document-intake/model/records";
import { billModelInputs } from "@/units/document-intake/reading/billModelInputs";
import { createIntakePool } from "@/units/document-intake/store/pg/pool";
import { PgIntakeStore } from "@/units/document-intake/store/pg/pgStore";
import type { IntakeStore, IntakeTx } from "@/units/document-intake/store/store";
import { setDocumentType } from "@/units/document-intake/types/setDocumentType";
import type { IntakeDeps } from "@/units/document-intake/uploads/context";
import { createDiTestDatabase, describeDb, sqlState, type DiTestDatabase } from "./diDbHarness";

jest.setTimeout(120_000);

function record(session: SessionId, seq: number): IntakeFile {
  return newFileRecord({
    fileId: newId("FileId"),
    sessionId: session,
    groupingKey: "g1",
    announceSeq: seq,
    sizeBytes: 100,
    sha256: seq.toString(16).padStart(64, "a"),
    chunkSize: 4_194_304,
    now: Date.now(),
  });
}

/** A session with a photo document of `photos` complete photos, one page each. */
async function photoDocument(store: IntakeStore, session: SessionId, photos: number) {
  const documentId = newId("DocumentId");
  const fileIds: FileId[] = [];
  const pageIds: PageId[] = [];
  const made = await store.withSessionLock(session, { create: true }, async (tx) => {
    await tx.setBillStage("at-discharge", Date.now());
    await tx.insertDocument({
      documentId,
      sessionId: session,
      groupingKey: "g1",
      kind: "photos",
      orderChanged: false,
    });
    for (let i = 0; i < photos; i += 1) {
      const file = record(session, await tx.takeAnnounceSeq());
      await tx.insertFile(file);
      await tx.updateFile(file.fileId, {
        documentId,
        format: "jpeg",
        uploadState: "complete",
        receivedBytes: 100,
        pageCount: 1,
      });
      const pageId = newId("PageId");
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
      fileIds.push(file.fileId);
      pageIds.push(pageId);
    }
    return ok(undefined);
  });
  if (!made.ok) throw new Error(made.error.reason);
  return { documentId: documentId as DocumentId, fileIds, pageIds };
}

const depsOver = (store: IntakeStore): IntakeDeps =>
  ({ store, clock: { now: () => Date.now() } }) as unknown as IntakeDeps;

describeDb("document-intake migration 0002 and the Group 2 store", () => {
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

  it("adds the type, reading and bill-model columns with their defaults, and no text column", async () => {
    const columns = await db.admin().query(`
      SELECT table_name, column_name, column_default, data_type FROM information_schema.columns
      WHERE table_schema = 'document_intake' ORDER BY table_name, column_name`);
    const names = columns.rows.map((r) => `${r.table_name}.${r.column_name}`);
    for (const column of [
      "uploaded_file.type_corrected_by_user",
      "uploaded_file.not_a_hospital_document",
      "uploaded_file.kept_by_family",
      "page.read_state",
      "page.legibility",
      "page.printed_page",
      "page.printed_total",
      "page.content_found",
      "document_checklist.duplicate_pages",
      "document_checklist.summary_bill_file_ids",
      "document_checklist.last_bill_model_at",
    ]) {
      expect(names).toContain(column);
    }
    // 0001's columns are not added twice, and nothing holds a title, a name or a password.
    expect(names.filter((n) => n === "uploaded_file.document_type")).toHaveLength(1);
    const banned = /\.(printed_title|title|file_name|media_type|password|page_text|text)$/;
    expect(names.filter((n) => banned.test(n))).toEqual([]);
  });

  it("refuses a family mark without a family type, a bad read state and a non-array pair list", async () => {
    const pool = await db.as("di_web");
    const session = newId("SessionId");
    const { fileIds, pageIds } = await photoDocument(store, session, 1);
    expect(
      await sqlState(
        pool,
        "UPDATE document_intake.uploaded_file SET type_corrected_by_user = true WHERE file_id = $1",
        [fileIds[0]],
      ),
    ).toBe("23514");
    expect(
      await sqlState(
        pool,
        "UPDATE document_intake.page SET read_state = 'lost' WHERE page_id = $1",
        [pageIds[0]],
      ),
    ).toBe("23514");
    expect(
      await sqlState(
        pool,
        "UPDATE document_intake.document_checklist SET duplicate_pages = '{}'::jsonb WHERE session_id = $1",
        [session],
      ),
    ).toBe("23514");
  });

  it("round-trips the family's choices, a page's reading results and the bill-model results", async () => {
    const session = newId("SessionId");
    const { fileIds, pageIds } = await photoDocument(store, session, 2);
    const written = await store.withSessionLock(session, {}, async (tx) => {
      const file = await tx.updateFile(fileIds[0], {
        documentType: "final-bill",
        typeSource: "family",
        typeCorrectedByUser: true,
        notAHospitalDocument: true,
        keptByFamily: true,
      });
      const page = await tx.updatePage(pageIds[0], {
        readState: "read",
        legibility: 0.75,
        printedPage: 1,
        printedTotal: 2,
        contentFound: true,
      });
      const missing = await tx.updatePage(newId("PageId"), { readState: "read" });
      const checklist = await tx.setBillModelResults(
        {
          duplicatePages: [{ copyPageId: pageIds[1], keptPageId: pageIds[0] }],
          summaryBillFileIds: [fileIds[1]],
        },
        1_800_000_000_000,
      );
      return ok({ file, page, missing, checklist });
    });
    expect(written.ok).toBe(true);
    const read = await store.read(session, async (r) =>
      ok({
        file: await r.file(fileIds[0]),
        pages: await r.pages(),
        checklist: await r.checklist(),
      }),
    );
    if (!read.ok || !written.ok) throw new Error("store call failed");
    expect(written.value.missing).toBeUndefined();
    expect(read.value.file).toMatchObject({
      documentType: "final-bill",
      typeSource: "family",
      typeCorrectedByUser: true,
      notAHospitalDocument: true,
      keptByFamily: true,
    });
    expect(read.value.pages.find((p) => p.pageId === pageIds[0])).toMatchObject({
      readState: "read",
      legibility: 0.75,
      printedPage: 1,
      printedTotal: 2,
      contentFound: true,
    });
    expect(read.value.pages.find((p) => p.pageId === pageIds[1])).toMatchObject({
      readState: "waiting",
    });
    expect(read.value.checklist).toMatchObject({
      duplicatePages: [{ copyPageId: pageIds[1], keptPageId: pageIds[0] }],
      summaryBillFileIds: [fileIds[1]],
      lastBillModelAt: expect.anything(),
    });
  });

  it("types every photo of a document in one transaction for scope document (BR6.4)", async () => {
    const session = newId("SessionId");
    const { fileIds } = await photoDocument(store, session, 4);
    const set = await setDocumentType(depsOver(store), {
      sessionId: session,
      fileId: fileIds[2],
      documentType: "interim-bill",
    });
    expect(set).toEqual(ok(undefined));
    const read = await store.read(session, async (r) => ok(await r.files()));
    expect(read.ok && read.value.map((f) => [f.documentType, f.typeSource])).toEqual(
      fileIds.map(() => ["interim-bill", "family"]),
    );
  });

  it("rolls the whole correction back when one photo's write fails", async () => {
    const session = newId("SessionId");
    const { fileIds } = await photoDocument(store, session, 3);
    // A store whose third file write throws, as a lost connection would mid-transaction.
    const failing: IntakeStore = {
      read: (s, body) => store.read(s, body),
      close: () => store.close(),
      withSessionLock: (s, options, body) =>
        store.withSessionLock(s, options, (tx) => {
          let writes = 0;
          const wrapped: IntakeTx = {
            ...tx,
            updateFile: async (...args) => {
              writes += 1;
              if (writes === 3) throw new Error("synthetic connection loss");
              return tx.updateFile(...args);
            },
          };
          return body(wrapped);
        }),
    };
    const set = await setDocumentType(depsOver(failing), {
      sessionId: session,
      fileId: fileIds[0],
      documentType: "pharmacy-bill",
      scope: "document",
    });
    expect(set.ok).toBe(false);
    const read = await store.read(session, async (r) => ok(await r.files()));
    expect(read.ok && read.value.map((f) => f.typeSource)).toEqual(["none", "none", "none"]);
  });

  it("answers the bill-model inputs from the stored read states (BR11.1)", async () => {
    const session = newId("SessionId");
    const { documentId, fileIds, pageIds } = await photoDocument(store, session, 3);
    await store.withSessionLock(session, {}, async (tx) => {
      await tx.updatePage(pageIds[0], { readState: "read" });
      await tx.updatePage(pageIds[1], { readState: "read" });
      await tx.updatePage(pageIds[2], { readState: "failed" });
      await tx.updateFile(fileIds[1], { uploadState: "removed" });
      return ok(undefined);
    });
    const inputs = await billModelInputs(depsOver(store), session);
    expect(inputs).toEqual(
      ok({
        billStage: "at-discharge",
        documents: [
          { fileId: fileIds[0], documentId, documentType: "unclassified-bill", removed: false },
          { fileId: fileIds[1], documentId, documentType: "unclassified-bill", removed: true },
        ],
      }),
    );
  });
});

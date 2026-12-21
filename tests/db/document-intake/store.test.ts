// Step 10: the PostgreSQL record store (NFR3.3 to NFR3.5, NFR3.7, NFR7.15). A database of its own,
// signed in as di_web. Synthetic values only.
import type { Result } from "@/contracts/types/errors";
import type { FileId, PageId, SessionId } from "@/contracts/types/ids";
import { fail, ok } from "@/contracts/server/errors/result";
import { newId } from "@/contracts/server/ids/newId";
import { newFileRecord, type IntakeFile } from "@/units/document-intake/model/records";
import { createIntakePool } from "@/units/document-intake/store/pg/pool";
import { PgIntakeStore } from "@/units/document-intake/store/pg/pgStore";
import { LOCK_BUSY_REASON } from "@/units/document-intake/store/store";
import { createDiTestDatabase, describeDb, type DiTestDatabase } from "./diDbHarness";

jest.setTimeout(120_000);

const PAGE = `pag_${"P".repeat(22)}` as PageId;

function record(session: SessionId, seq: number, over: Partial<IntakeFile> = {}): IntakeFile {
  return {
    ...newFileRecord({
      fileId: newId("FileId"),
      sessionId: session,
      groupingKey: "g1",
      announceSeq: seq,
      sizeBytes: 100,
      sha256: "a".repeat(64),
      chunkSize: 4_194_304,
      now: Date.now(),
    }),
    ...over,
  };
}

describeDb("document-intake PostgreSQL store", () => {
  let db: DiTestDatabase;
  let storeA: PgIntakeStore;
  let storeB: PgIntakeStore;

  async function store(): Promise<PgIntakeStore> {
    const pool = createIntakePool("web", {
      connectionString: await db.urlFor("di_web"),
      allowPlainConnection: true,
    });
    if (!pool.ok) throw new Error(pool.error.reason);
    return new PgIntakeStore(pool.value);
  }

  beforeAll(async () => {
    db = await createDiTestDatabase();
    // Two stores with their own pools stand for two web processes.
    storeA = await store();
    storeB = await store();
  });
  afterAll(async () => {
    await storeA.close();
    await storeB.close();
    await db.drop();
  });

  it("refuses a connection string without verified TLS outside tests", () => {
    const pool = createIntakePool("web", { connectionString: "postgres://u:p@localhost/db" });
    expect(pool.ok ? "ok" : pool.error.code).toBe("VALIDATION_FAILED");
  });

  it("gives exactly one LIMIT_FILES to 21 parallel announcements across two processes", async () => {
    const session = newId("SessionId");
    await storeA.withSessionLock(session, { create: true }, async (tx) =>
      ok(await tx.setBillStage("at-discharge", Date.now())),
    );
    const announce = (s: PgIntakeStore): Promise<Result<FileId>> =>
      s.withSessionLock(session, {}, async (tx) => {
        const counted = (await tx.files()).length;
        if (counted >= 20) return fail("LIMIT_FILES", "full", 20);
        const file = record(session, await tx.takeAnnounceSeq());
        await tx.insertFile(file);
        return ok(file.fileId);
      });
    const answers = await Promise.all(
      Array.from({ length: 21 }, (_, i) => announce(i % 2 === 0 ? storeA : storeB)),
    );
    const refused = answers.filter((a) => !a.ok);
    expect(refused).toHaveLength(1);
    expect(refused[0].ok ? "" : refused[0].error.code).toBe("LIMIT_FILES");
    const files = await storeA.read(session, async (r) => ok(await r.files()));
    expect(files.ok && files.value.map((f) => f.announceSeq)).toEqual(
      Array.from({ length: 20 }, (_, i) => i + 1),
    );
  });

  it("answers busy at 5 s while another process holds the lock for 6 s", async () => {
    const session = newId("SessionId");
    await storeA.withSessionLock(session, { create: true }, async () => ok(undefined));
    let release!: () => void;
    const holding = new Promise<void>((r) => {
      release = r;
    });
    const held = storeA.withSessionLock(session, {}, async () => {
      await holding;
      return ok("held");
    });
    await new Promise((r) => setTimeout(r, 200));
    const started = Date.now();
    const waited = await storeB.withSessionLock(session, {}, async () => ok("never"));
    const took = Date.now() - started;
    setTimeout(release, 6_000 - 200 - took);
    expect(waited).toEqual(fail("STORE_UNAVAILABLE", LOCK_BUSY_REASON));
    expect(took).toBeGreaterThanOrEqual(4_800);
    expect(took).toBeLessThan(6_000);
    expect(await held).toEqual(ok("held"));
  });

  it("refuses a second pending replacement through the partial unique index", async () => {
    const session = newId("SessionId");
    const first = record(session, 1, { replacesPageId: PAGE });
    const second = record(session, 2, { replacesPageId: PAGE });
    const answers = await storeA.withSessionLock(session, { create: true }, async (tx) =>
      ok([await tx.insertFile(first), await tx.insertFile(second), (await tx.files()).length]),
    );
    expect(answers).toEqual(ok([{ inserted: first }, { pendingReplacement: first.fileId }, 1]));
    const admin = db.admin();
    await expect(
      admin.query(
        `INSERT INTO document_intake.uploaded_file (file_id, session_id, grouping_key, announce_seq,
           size_bytes, sha256, chunk_size, chunk_count, announced_at, last_write_at, replaces_page_id)
         VALUES ($1, $2, 'g1', 3, 100, $3, 4194304, 1, now(), now(), $4)`,
        [newId("FileId"), session, "a".repeat(64), PAGE],
      ),
    ).rejects.toMatchObject({ code: "23505", constraint: "one_pending_replacement" });
  });

  it("updates by state and split attempt, scoped to the session, and rolls back a failure", async () => {
    const session = newId("SessionId");
    const other = newId("SessionId");
    const file = record(session, 1);
    await storeA.withSessionLock(session, { create: true }, async (tx) =>
      ok(await tx.insertFile(file)),
    );
    const r = await storeA.withSessionLock(session, {}, async (tx) =>
      ok([
        await tx.updateFile(file.fileId, { uploadState: "splitting" }, { states: ["receiving"] }),
        await tx.updateFile(
          file.fileId,
          { uploadState: "receiving", receivedBytes: 100, lastWriteAt: 5 },
          { states: ["announced"], splitAttempt: 0 },
        ),
      ]),
    );
    expect(r.ok && r.value[0]).toBeUndefined();
    expect(r.ok && r.value[1]).toMatchObject({
      uploadState: "receiving",
      receivedBytes: 100,
      lastWriteAt: 5,
    });
    const foreign = await storeB.withSessionLock(other, { create: true }, async (tx) =>
      ok([
        await tx.file(file.fileId),
        await tx.updateFile(file.fileId, { uploadState: "removed" }),
      ]),
    );
    expect(foreign).toEqual(ok([undefined, undefined]));
    const failed = await storeA.withSessionLock(session, {}, async (tx) => {
      await tx.updateFile(file.fileId, { uploadState: "removed" });
      return fail("CHECKSUM_MISMATCH", "x");
    });
    expect(failed.ok).toBe(false);
    const after = await storeA.read(session, async (rd) =>
      ok((await rd.file(file.fileId))?.uploadState),
    );
    expect(after).toEqual(ok("receiving"));
  });

  it("stores the suggested type, its source and the clean-up mark (Step 17 columns of 0001)", async () => {
    const session = newId("SessionId");
    const file = record(session, 1);
    await storeA.withSessionLock(session, { create: true }, async (tx) =>
      ok(await tx.insertFile(file)),
    );
    const r = await storeA.withSessionLock(session, {}, async (tx) =>
      ok(
        await tx.updateFile(file.fileId, {
          documentType: "final-bill",
          typeSource: "pdf-words",
          cleanupPending: true,
        }),
      ),
    );
    expect(r.ok && r.value).toMatchObject({
      documentType: "final-bill",
      typeSource: "pdf-words",
      cleanupPending: true,
    });
    const read = await storeB.read(session, async (reader) => ok(await reader.file(file.fileId)));
    expect(read.ok && read.value).toMatchObject({
      documentType: "final-bill",
      typeSource: "pdf-words",
    });
    const bad = await storeA.withSessionLock(session, {}, async (tx) =>
      ok(await tx.updateFile(file.fileId, { typeSource: "guessed" as never })),
    );
    expect(bad).toEqual(fail("STORE_UNAVAILABLE", "store call failed"));
  });

  it("refuses a patch of a field whose column comes in a later migration", async () => {
    const session = newId("SessionId");
    const file = record(session, 1);
    await storeA.withSessionLock(session, { create: true }, async (tx) =>
      ok(await tx.insertFile(file)),
    );
    const r = await storeA.withSessionLock(session, {}, async (tx) =>
      ok(await tx.updateFile(file.fileId, { typeCorrectedByUser: true })),
    );
    expect(r).toEqual(fail("STORE_UNAVAILABLE", "store call failed"));
  });

  it("deletes every row of the session and keeps the first deletion time", async () => {
    const session = newId("SessionId");
    const file = record(session, 1);
    const documentId = newId("DocumentId");
    await storeA.withSessionLock(session, { create: true }, async (tx) => {
      await tx.insertFile(file);
      await tx.insertDocument({
        documentId,
        sessionId: session,
        groupingKey: "g1",
        kind: "pdf",
        orderChanged: false,
      });
      await tx.updateFile(file.fileId, { documentId });
      await tx.insertPages([
        {
          pageId: newId("PageId"),
          fileId: file.fileId,
          pageNumber: 1,
          readState: "waiting",
          reuploadRequested: false,
          reuploadSkipped: false,
        },
      ]);
      await tx.markDeletionStarted(1_000);
      await tx.markDeletionStarted(2_000);
      return ok(undefined);
    });
    const mark = await storeA.read(session, async (rd) =>
      ok((await rd.checklist())?.deletionStartedAt),
    );
    expect(mark).toEqual(ok(1_000));
    await storeA.withSessionLock(session, {}, async (tx) => {
      await tx.deleteSession();
      return ok(undefined);
    });
    const left = await db.admin().query(
      `SELECT (SELECT count(*) FROM document_intake.uploaded_file WHERE session_id = $1)
            + (SELECT count(*) FROM document_intake.page WHERE session_id = $1)
            + (SELECT count(*) FROM document_intake.uploaded_document WHERE session_id = $1)
            + (SELECT count(*) FROM document_intake.document_checklist WHERE session_id = $1) AS n`,
      [session],
    );
    expect(Number(left.rows[0].n)).toBe(0);
  });
});

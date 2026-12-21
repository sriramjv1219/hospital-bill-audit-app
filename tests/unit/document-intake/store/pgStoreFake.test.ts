// The PostgreSQL store's statement handling and error mapping (code-generation Step 10), checked
// against a scripted client so each failure branch is reached on demand. The real-database
// behaviour is covered by tests/db/document-intake/store.test.ts. Synthetic values only.
import type { Pool, PoolClient } from "pg";
import type { DocumentId, FileId, PageId, SessionId } from "@/contracts/types/ids";
import { fail, ok } from "@/contracts/server/errors/result";
import { newFileRecord, type IntakeFile } from "@/units/document-intake/model/records";
import { PgIntakeStore } from "@/units/document-intake/store/pg/pgStore";
import { LOCK_BUSY_REASON } from "@/units/document-intake/store/store";

const S = `ses_${"A".repeat(22)}` as SessionId;
const OTHER = `ses_${"B".repeat(22)}` as SessionId;
const F = `fil_${"F".repeat(22)}` as FileId;
const PAGE = `pag_${"P".repeat(22)}` as PageId;
const DOC = `doc_${"D".repeat(22)}` as DocumentId;

const file: IntakeFile = newFileRecord({
  fileId: F,
  sessionId: S,
  groupingKey: "g1",
  announceSeq: 0,
  sizeBytes: 100,
  sha256: "a".repeat(64),
  chunkSize: 4_194_304,
  now: 1_000,
});

const fileRow = {
  file_id: F,
  session_id: S,
  grouping_key: "g1",
  announce_seq: 0,
  document_id: null,
  size_bytes: 100,
  sha256: "a".repeat(64),
  format: "pdf",
  received_bytes: 100,
  state: "complete",
  refusal_code: null,
  split_started_at: null,
  password_protected: false,
  wrong_password_count: 0,
  page_count: 2,
  replaces_page_id: null,
  announced_at: 1_000,
  last_write_at: 2_000,
  original_deleted_at: null,
  split_attempt: 0,
  chunk_size: 4_194_304,
  chunk_count: 1,
  chunk_write_started_at: null,
  replacement_applied: false,
  document_type: "unclassified-bill",
  type_source: "none",
  cleanup_pending: false,
  // Migration 0002 (Group 2).
  type_corrected_by_user: false,
  not_a_hospital_document: false,
  kept_by_family: false,
};

type Handler = (text: string, values: unknown[]) => unknown;

class ScriptedClient {
  readonly log: string[] = [];
  released: boolean | undefined;
  constructor(private readonly handle: Handler) {}
  async query(q: string | { text: string; values: unknown[] }, values: unknown[] = []) {
    const text = typeof q === "string" ? q : q.text;
    const vals = typeof q === "string" ? values : q.values;
    this.log.push(text.replace(/\s+/g, " ").trim());
    const answer = this.handle(text, vals);
    if (answer instanceof Error) throw answer;
    return (answer as object | undefined) ?? { rows: [], rowCount: 0 };
  }
  release(broken?: boolean) {
    this.released = Boolean(broken);
  }
}

function storeWith(handle: Handler, connectFails = false) {
  const client = new ScriptedClient(handle);
  const pool = {
    connect: async () => {
      if (connectFails) throw new Error("no connection");
      return client as unknown as PoolClient;
    },
    end: jest.fn(async () => undefined),
  } as unknown as Pool;
  return {
    store: new PgIntakeStore({ process: "web", pool, connectionString: "x" }),
    client,
    pool,
  };
}

const sqlError = (code: string, constraint?: string) =>
  Object.assign(new Error("db"), { code, ...(constraint ? { constraint } : {}) });

describe("PgIntakeStore with a scripted client", () => {
  it("answers busy or unavailable when the connection or lock fails", async () => {
    const noConn = storeWith(() => undefined, true).store;
    expect(await noConn.withSessionLock(S, {}, async () => ok(1))).toEqual(
      fail("STORE_UNAVAILABLE", "store connection failed"),
    );
    expect(await noConn.read(S, async () => ok(1))).toEqual(
      fail("STORE_UNAVAILABLE", "store connection failed"),
    );

    for (const error of [sqlError("55P03"), sqlError("57014"), new Error("Query read timeout")]) {
      const { store, client } = storeWith((t) => (t.includes("FOR UPDATE") ? error : undefined));
      expect(await store.withSessionLock(S, {}, async () => ok(1))).toEqual(
        fail("STORE_UNAVAILABLE", LOCK_BUSY_REASON),
      );
      expect(client.log).toContain("ROLLBACK");
      expect(client.released).toBe(false);
    }
    const broken = storeWith((t) => (t.includes("FOR UPDATE") ? sqlError("08006") : undefined));
    expect(await broken.store.withSessionLock(S, {}, async () => ok(1))).toEqual(
      fail("STORE_UNAVAILABLE", "store call failed"),
    );
    expect(broken.client.released).toBe(true);
  });

  it("creates the checklist row when asked, commits a success and rolls back a failure", async () => {
    const { store, client } = storeWith(() => undefined);
    expect(await store.withSessionLock(S, { create: true }, async () => ok("done"))).toEqual(
      ok("done"),
    );
    expect(
      client.log.some((l) => l.startsWith("INSERT INTO document_intake.document_checklist")),
    ).toBe(true);
    expect(client.log.at(-1)).toBe("COMMIT");
    expect(await store.withSessionLock(S, {}, async () => fail("VALIDATION_FAILED", "no"))).toEqual(
      fail("VALIDATION_FAILED", "no"),
    );
    expect(client.log.at(-1)).toBe("ROLLBACK");
  });

  it("maps a thrown body to unavailable or busy, and marks a connection broken if rollback fails", async () => {
    const plain = storeWith(() => undefined).store;
    expect(
      await plain.withSessionLock(S, {}, async () => {
        throw new Error("boom");
      }),
    ).toEqual(fail("STORE_UNAVAILABLE", "store call failed"));
    expect(
      await plain.withSessionLock(S, {}, async () => {
        throw sqlError("55P03");
      }),
    ).toEqual(fail("STORE_UNAVAILABLE", LOCK_BUSY_REASON));
    let rolled = 0;
    const bad = storeWith((t) =>
      t === "ROLLBACK" && ++rolled > 0 ? new Error("gone") : undefined,
    );
    await bad.store.withSessionLock(S, {}, async () => {
      throw new Error("boom");
    });
    expect(bad.client.released).toBe(true);
  });

  it("reads rows in a read-only snapshot and maps them to records", async () => {
    const { store, client } = storeWith((t) => {
      if (t.includes("FROM document_intake.document_checklist"))
        return {
          rows: [
            { checklist_id: "dcl_x", session_id: S, bill_stage: null, deletion_started_at: 5 },
          ],
        };
      if (t.includes("FROM document_intake.uploaded_file")) return { rows: [fileRow] };
      if (t.includes("FROM document_intake.uploaded_document"))
        return {
          rows: [
            {
              document_id: DOC,
              session_id: S,
              grouping_key: "g1",
              kind: "pdf",
              order_changed: false,
            },
          ],
        };
      if (t.includes("FROM document_intake.page"))
        return { rows: [{ page_id: PAGE, file_id: F, page_number: 1, read_state: "waiting" }] };
      return undefined;
    });
    const r = await store.read(S, async (reader) => {
      const checklist = await reader.checklist();
      const files = await reader.files();
      const one = await reader.file(F);
      const docs = await reader.documents();
      const all = await reader.pages();
      const some = await reader.pages(F);
      return ok({ checklist, files, one, docs, all, some });
    });
    expect(client.log[0]).toBe("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value.checklist).toEqual({
      checklistId: "dcl_x",
      sessionId: S,
      summaryBillFileIds: [],
      duplicatePages: [],
      deletionStartedAt: 5,
    });
    expect(r.value.one).toMatchObject({
      fileId: F,
      uploadState: "complete",
      pageCount: 2,
      documentType: "unclassified-bill",
    });
    expect(r.value.one).not.toHaveProperty("documentId");
    expect(r.value.docs[0]).toEqual({
      documentId: DOC,
      sessionId: S,
      groupingKey: "g1",
      kind: "pdf",
      orderChanged: false,
    });
    expect(r.value.all[0]).toMatchObject({ pageId: PAGE, readState: "waiting" });
    expect(r.value.some).toHaveLength(1);
  });

  it("answers empty reads as undefined and a failed read as unavailable", async () => {
    const empty = storeWith(() => undefined).store;
    const r = await empty.read(S, async (reader) =>
      ok([await reader.checklist(), await reader.file(F)]),
    );
    expect(r).toEqual(ok([undefined, undefined]));
    const failing = storeWith((t) => (t.includes("SELECT") ? new Error("lost") : undefined));
    expect(await failing.store.read(S, async (reader) => ok(await reader.files()))).toEqual(
      fail("STORE_UNAVAILABLE", "store call failed"),
    );
    expect(failing.client.log.at(-1)).toBe("ROLLBACK");
  });

  it("writes through the transaction: stage, deletion mark, sequence, documents, pages, session delete", async () => {
    let pageRowCount = 1;
    const { store, client } = storeWith((t) => {
      if (t.includes("bill_stage = $3"))
        return {
          rows: [
            {
              checklist_id: "dcl_x",
              session_id: S,
              bill_stage: "at-discharge",
              bill_stage_set_at: 9,
            },
          ],
        };
      if (t.includes("next_announce_seq + 1")) return { rows: [{ seq: 3 }] };
      if (t.includes("INSERT INTO document_intake.page"))
        return { rows: [], rowCount: pageRowCount };
      return undefined;
    });
    const r = await store.withSessionLock(S, {}, async (tx) => {
      const checklist = await tx.setBillStage("at-discharge", 9);
      await tx.markDeletionStarted(10);
      const seq = await tx.takeAnnounceSeq();
      await tx.insertDocument({
        documentId: DOC,
        sessionId: S,
        groupingKey: "g1",
        kind: "pdf",
        orderChanged: false,
      });
      await tx.insertPages([
        {
          pageId: PAGE,
          fileId: F,
          pageNumber: 1,
          readState: "waiting",
          reuploadRequested: false,
          reuploadSkipped: false,
        },
      ]);
      await tx.deletePagesOf(F);
      await tx.deleteSession();
      return ok({ checklist, seq });
    });
    expect(r).toEqual(
      ok({
        checklist: expect.objectContaining({ billStage: "at-discharge", billStageSetAt: 9 }),
        seq: 3,
      }),
    );
    expect(client.log.filter((l) => l.startsWith("DELETE FROM document_intake.")).length).toBe(7);

    pageRowCount = 0;
    const unknownPage = await store.withSessionLock(S, {}, async (tx) => {
      await tx.insertPages([
        {
          pageId: PAGE,
          fileId: F,
          pageNumber: 1,
          readState: "waiting",
          reuploadRequested: false,
          reuploadSkipped: false,
        },
      ]);
      return ok(true);
    });
    expect(unknownPage).toEqual(fail("STORE_UNAVAILABLE", "store call failed"));
  });

  it("refuses records of another session and a sequence without a checklist", async () => {
    const { store } = storeWith(() => undefined);
    for (const body of [
      (tx: Parameters<Parameters<typeof store.withSessionLock>[2]>[0]) =>
        tx.insertFile({ ...file, sessionId: OTHER }),
      (tx: Parameters<Parameters<typeof store.withSessionLock>[2]>[0]) =>
        tx.insertDocument({
          documentId: DOC,
          sessionId: OTHER,
          groupingKey: "g",
          kind: "pdf",
          orderChanged: false,
        }),
      (tx: Parameters<Parameters<typeof store.withSessionLock>[2]>[0]) => tx.takeAnnounceSeq(),
    ]) {
      const r = await store.withSessionLock(S, {}, async (tx) => ok(await body(tx)));
      expect(r).toEqual(fail("STORE_UNAVAILABLE", "store call failed"));
    }
  });

  it("inserts a file, and answers the pending replacement on the one-pending constraint", async () => {
    const ok1 = storeWith(() => undefined);
    const inserted = await ok1.store.withSessionLock(S, {}, async (tx) =>
      ok(await tx.insertFile(file)),
    );
    expect(inserted).toEqual(ok({ inserted: file }));
    expect(ok1.client.log).toContain("RELEASE SAVEPOINT insert_file");

    const pending = `fil_${"Q".repeat(22)}`;
    const clash = storeWith((t) => {
      if (t.includes("INSERT INTO document_intake.uploaded_file"))
        return sqlError("23505", "one_pending_replacement");
      if (t.includes("replaces_page_id = $2")) return { rows: [{ file_id: pending }] };
      return undefined;
    });
    const answer = await clash.store.withSessionLock(S, {}, async (tx) =>
      ok(await tx.insertFile({ ...file, replacesPageId: PAGE })),
    );
    expect(answer).toEqual(ok({ pendingReplacement: pending }));
    expect(clash.client.log).toContain("ROLLBACK TO SAVEPOINT insert_file");

    const other = storeWith((t) =>
      t.includes("INSERT INTO document_intake.uploaded_file")
        ? sqlError("23505", "uploaded_file_pkey")
        : undefined,
    );
    expect(
      await other.store.withSessionLock(S, {}, async (tx) => ok(await tx.insertFile(file))),
    ).toEqual(fail("STORE_UNAVAILABLE", "store call failed"));
  });

  it("builds conditional updates, reads with an empty patch, and refuses later-migration fields", async () => {
    const seen: { text: string; values: unknown[] }[] = [];
    const { store } = storeWith((text, values) => {
      if (text.includes("uploaded_file")) {
        seen.push({ text, values });
        return { rows: seen.length === 3 ? [] : [fileRow] };
      }
      return undefined;
    });
    const r = await store.withSessionLock(S, {}, async (tx) => {
      const a = await tx.updateFile(
        F,
        { uploadState: "splitting", splitStartedAt: 50, refusalCode: undefined },
        { states: ["complete"], splitAttempt: 0 },
      );
      const b = await tx.updateFile(F, {});
      const c = await tx.updateFile(F, { receivedBytes: 10 });
      return ok([a?.fileId, b?.fileId, c]);
    });
    expect(r).toEqual(ok([F, F, undefined]));
    expect(seen[0].text).toContain(
      "UPDATE document_intake.uploaded_file SET state = $3, split_started_at = $4, refusal_code = $5",
    );
    expect(seen[0].text).toContain("state = ANY($6::text[])");
    expect(seen[0].text).toContain("split_attempt = $7");
    expect(seen[0].values).toEqual([S, F, "splitting", new Date(50), null, ["complete"], 0]);
    expect(seen[1].text).toContain("SELECT * FROM document_intake.uploaded_file");

    const refused = await store.withSessionLock(S, {}, async (tx) =>
      ok(await tx.updateFile(F, { betaReferenceCode: "SYN123" } as never)),
    );
    expect(refused).toEqual(fail("STORE_UNAVAILABLE", "store call failed"));
  });

  it("closes its pool", async () => {
    const { store, pool } = storeWith(() => undefined);
    await store.close();
    expect(pool.end).toHaveBeenCalled();
  });
});

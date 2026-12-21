import "server-only";
import type { PoolClient } from "pg";
import type { Result } from "@/contracts/types/errors";
import type { DocumentId, FileId, PageId, SessionId } from "@/contracts/types/ids";
import { fail } from "@/contracts/server/errors/result";
import { newId } from "@/contracts/server/ids/newId";
import type {
  IntakeChecklist,
  IntakeDocument,
  IntakeFile,
  IntakePage,
} from "@/units/document-intake/model/records";
import type { IntakePool } from "@/units/document-intake/store/pg/pool";
import {
  LOCK_BUSY_REASON,
  SESSION_LOCK_TIMEOUT_MS,
  type FileCondition,
  type FilePatch,
  type InsertFileAnswer,
  type IntakeReader,
  type IntakeStore,
  type IntakeTx,
} from "@/units/document-intake/store/store";

/*
 * The PostgreSQL record store (code-generation Step 9; reliability-design sections 3 to 7;
 * security-design section 9). Every statement names the session. The per-session lock is
 * `SELECT ... FOR UPDATE` on the checklist row with a 5 s lock timeout; a longer wait answers
 * STORE_UNAVAILABLE (outcome `busy`). Conditional updates name the state and the split attempt.
 * No raw database error leaves this module: a failed statement answers STORE_UNAVAILABLE.
 *
 * Migration 0001 holds the Group 1 columns, the suggested type and its source among them; 0002
 * adds the family's type choices, a page's reading results and the bill model's results; 0003 a
 * page's re-upload, order and title-match fields and a document's order used. Fields of Group 4
 * (deletion results) read as their defaults here; a patch that sets one is refused until the
 * migration that adds its column (0004) and its mapping are built.
 */

const FILE_COLUMNS: Readonly<Record<string, string>> = {
  documentId: "document_id",
  format: "format",
  receivedBytes: "received_bytes",
  uploadState: "state",
  refusalCode: "refusal_code",
  splitStartedAt: "split_started_at",
  splitAttempt: "split_attempt",
  passwordProtected: "password_protected",
  wrongPasswordCount: "wrong_password_count",
  pageCount: "page_count",
  replacementApplied: "replacement_applied",
  chunkWriteStartedAt: "chunk_write_started_at",
  lastWriteAt: "last_write_at",
  originalDeletedAt: "original_deleted_at",
  documentType: "document_type",
  typeSource: "type_source",
  cleanupPending: "cleanup_pending",
  typeCorrectedByUser: "type_corrected_by_user",
  notAHospitalDocument: "not_a_hospital_document",
  keptByFamily: "kept_by_family",
};
const PAGE_COLUMNS: Readonly<Record<string, string>> = {
  readState: "read_state",
  legibility: "legibility",
  printedPage: "printed_page",
  printedTotal: "printed_total",
  contentFound: "content_found",
  detectedOrder: "detected_order",
  reuploadRequested: "reupload_requested",
  replacedByFileId: "replaced_by_file_id",
  reuploadSkipped: "reupload_skipped",
  titleType: "title_type",
};
const DOCUMENT_COLUMNS: Readonly<Record<string, string>> = {
  pageOrder: "page_order",
  orderChanged: "order_changed",
};
const INSTANT_FIELDS = new Set([
  "splitStartedAt",
  "chunkWriteStartedAt",
  "lastWriteAt",
  "originalDeletedAt",
]);

type Row = Record<string, unknown>;

const optional = <T>(value: unknown): T | undefined =>
  value === null || value === undefined ? undefined : (value as T);

function fileFrom(row: Row): IntakeFile {
  const file: Record<string, unknown> = {
    fileId: row.file_id,
    sessionId: row.session_id,
    groupingKey: row.grouping_key,
    announceSeq: row.announce_seq,
    documentId: optional(row.document_id),
    sizeBytes: row.size_bytes,
    sha256: row.sha256,
    format: optional(row.format),
    receivedBytes: row.received_bytes,
    uploadState: row.state,
    refusalCode: optional(row.refusal_code),
    splitStartedAt: optional(row.split_started_at),
    passwordProtected: row.password_protected,
    wrongPasswordCount: row.wrong_password_count,
    pageCount: optional(row.page_count),
    documentType: row.document_type,
    typeSource: row.type_source,
    typeCorrectedByUser: row.type_corrected_by_user,
    notAHospitalDocument: row.not_a_hospital_document,
    keptByFamily: row.kept_by_family,
    replacesPageId: optional(row.replaces_page_id),
    announcedAt: row.announced_at,
    lastWriteAt: row.last_write_at,
    originalDeletedAt: optional(row.original_deleted_at),
    splitAttempt: row.split_attempt,
    chunkSize: row.chunk_size,
    chunkCount: row.chunk_count,
    chunkWriteStartedAt: optional(row.chunk_write_started_at),
    replacementApplied: row.replacement_applied,
    cleanupPending: row.cleanup_pending,
  };
  for (const key of Object.keys(file)) if (file[key] === undefined) delete file[key];
  return file as unknown as IntakeFile;
}

function checklistFrom(row: Row): IntakeChecklist {
  const checklist: Record<string, unknown> = {
    checklistId: row.checklist_id,
    sessionId: row.session_id,
    billStage: optional(row.bill_stage),
    billStageSetAt: optional(row.bill_stage_set_at),
    summaryBillFileIds: (row.summary_bill_file_ids as FileId[] | null) ?? [],
    duplicatePages: (row.duplicate_pages as IntakeChecklist["duplicatePages"] | null) ?? [],
    lastBillModelAt: optional(row.last_bill_model_at),
    deletionStartedAt: optional(row.deletion_started_at),
  };
  for (const key of Object.keys(checklist)) if (checklist[key] === undefined) delete checklist[key];
  return checklist as unknown as IntakeChecklist;
}

function documentFrom(row: Row): IntakeDocument {
  const pageOrder = optional<PageId[]>(row.page_order);
  return {
    documentId: row.document_id as DocumentId,
    sessionId: row.session_id as SessionId,
    groupingKey: row.grouping_key as string,
    kind: row.kind as IntakeDocument["kind"],
    ...(pageOrder ? { pageOrder } : {}),
    orderChanged: row.order_changed as boolean,
  };
}

function pageFrom(row: Row): IntakePage {
  const page: Record<string, unknown> = {
    pageId: row.page_id as PageId,
    fileId: row.file_id as FileId,
    pageNumber: row.page_number as number,
    readState: row.read_state,
    legibility: optional(row.legibility),
    printedPage: optional(row.printed_page),
    printedTotal: optional(row.printed_total),
    contentFound: optional(row.content_found),
    detectedOrder: optional(row.detected_order),
    reuploadRequested: row.reupload_requested,
    replacedByFileId: optional(row.replaced_by_file_id),
    reuploadSkipped: row.reupload_skipped,
    titleType: optional(row.title_type),
  };
  for (const key of Object.keys(page)) if (page[key] === undefined) delete page[key];
  return page as unknown as IntakePage;
}

const at = (ms: number | undefined) => (ms === undefined ? null : new Date(ms));

function sqlCode(error: unknown): string | undefined {
  return typeof error === "object" && error !== null && "code" in error
    ? String((error as { code: unknown }).code)
    : undefined;
}

function constraintOf(error: unknown): string | undefined {
  return typeof error === "object" && error !== null && "constraint" in error
    ? String((error as { constraint: unknown }).constraint)
    : undefined;
}

/** Errors answered as a busy lock: lock timeout, statement timeout, or the client's own limit. */
function isLockWaitError(error: unknown): boolean {
  const c = sqlCode(error);
  if (c === "55P03" || c === "57014") return true;
  return error instanceof Error && /timeout/i.test(error.message);
}

/** The PostgreSQL store over one process's pool. */
export class PgIntakeStore implements IntakeStore {
  constructor(private readonly db: IntakePool) {}

  async withSessionLock<T>(
    sessionId: SessionId,
    options: { readonly create?: boolean },
    body: (tx: IntakeTx) => Promise<Result<T>>,
  ): Promise<Result<T>> {
    let client: PoolClient;
    try {
      client = await this.db.pool.connect();
    } catch {
      return fail("STORE_UNAVAILABLE", "store connection failed");
    }
    let broken = false;
    try {
      await client.query("BEGIN");
      await client.query(`SET LOCAL lock_timeout = '${SESSION_LOCK_TIMEOUT_MS}ms'`);
      if (options.create) {
        await client.query(
          `INSERT INTO document_intake.document_checklist (checklist_id, session_id)
           VALUES ($1, $2) ON CONFLICT (session_id) DO NOTHING`,
          [newId("ChecklistId"), sessionId],
        );
      }
      try {
        await client.query({
          text: "SELECT 1 FROM document_intake.document_checklist WHERE session_id = $1 FOR UPDATE",
          values: [sessionId],
          query_timeout: SESSION_LOCK_TIMEOUT_MS + 1_000,
        } as never);
      } catch (error) {
        await client.query("ROLLBACK").catch(() => undefined);
        if (isLockWaitError(error)) return fail("STORE_UNAVAILABLE", LOCK_BUSY_REASON);
        broken = true;
        return fail("STORE_UNAVAILABLE", "store call failed");
      }
      const result = await body(this.tx(client, sessionId));
      await client.query(result.ok ? "COMMIT" : "ROLLBACK");
      return result;
    } catch (error) {
      await client.query("ROLLBACK").catch(() => {
        broken = true;
      });
      if (isLockWaitError(error)) return fail("STORE_UNAVAILABLE", LOCK_BUSY_REASON);
      return fail("STORE_UNAVAILABLE", "store call failed");
    } finally {
      client.release(broken);
    }
  }

  async read<T>(
    sessionId: SessionId,
    body: (reader: IntakeReader) => Promise<Result<T>>,
  ): Promise<Result<T>> {
    let client: PoolClient;
    try {
      client = await this.db.pool.connect();
    } catch {
      return fail("STORE_UNAVAILABLE", "store connection failed");
    }
    try {
      await client.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
      const result = await body(this.reader(client, sessionId));
      await client.query("COMMIT");
      return result;
    } catch {
      await client.query("ROLLBACK").catch(() => undefined);
      return fail("STORE_UNAVAILABLE", "store call failed");
    } finally {
      client.release();
    }
  }

  async close(): Promise<void> {
    await this.db.pool.end();
  }

  private reader(client: PoolClient, sessionId: SessionId): IntakeReader {
    return {
      sessionId,
      checklist: async () => {
        const r = await client.query(
          "SELECT * FROM document_intake.document_checklist WHERE session_id = $1",
          [sessionId],
        );
        return r.rows[0] ? checklistFrom(r.rows[0]) : undefined;
      },
      files: async () => {
        const r = await client.query(
          "SELECT * FROM document_intake.uploaded_file WHERE session_id = $1 ORDER BY announce_seq",
          [sessionId],
        );
        return r.rows.map(fileFrom);
      },
      file: async (fileId) => {
        const r = await client.query(
          "SELECT * FROM document_intake.uploaded_file WHERE session_id = $1 AND file_id = $2",
          [sessionId, fileId],
        );
        return r.rows[0] ? fileFrom(r.rows[0]) : undefined;
      },
      documents: async () => {
        const r = await client.query(
          "SELECT * FROM document_intake.uploaded_document WHERE session_id = $1 ORDER BY document_id",
          [sessionId],
        );
        return r.rows.map(documentFrom);
      },
      pages: async (fileId) => {
        const r =
          fileId === undefined
            ? await client.query(
                "SELECT * FROM document_intake.page WHERE session_id = $1 ORDER BY file_id, page_number",
                [sessionId],
              )
            : await client.query(
                `SELECT * FROM document_intake.page WHERE session_id = $1 AND file_id = $2
                 ORDER BY page_number`,
                [sessionId, fileId],
              );
        return r.rows.map(pageFrom);
      },
    };
  }

  private tx(client: PoolClient, sessionId: SessionId): IntakeTx {
    const reader = this.reader(client, sessionId);
    return {
      ...reader,
      setBillStage: async (stage, when) => {
        const r = await client.query(
          `INSERT INTO document_intake.document_checklist (checklist_id, session_id, bill_stage, bill_stage_set_at)
           VALUES ($1, $2, $3, $4)
           ON CONFLICT (session_id) DO UPDATE SET bill_stage = $3, bill_stage_set_at = $4
           RETURNING *`,
          [newId("ChecklistId"), sessionId, stage, at(when)],
        );
        return checklistFrom(r.rows[0]);
      },
      markDeletionStarted: async (when) => {
        await client.query(
          `INSERT INTO document_intake.document_checklist (checklist_id, session_id, deletion_started_at)
           VALUES ($1, $2, $3)
           ON CONFLICT (session_id) DO UPDATE
           SET deletion_started_at = COALESCE(document_checklist.deletion_started_at, $3)`,
          [newId("ChecklistId"), sessionId, at(when)],
        );
      },
      takeAnnounceSeq: async () => {
        const r = await client.query(
          `UPDATE document_intake.document_checklist SET next_announce_seq = next_announce_seq + 1
           WHERE session_id = $1 RETURNING next_announce_seq - 1 AS seq`,
          [sessionId],
        );
        if (!r.rows[0]) throw new Error("no checklist row to take a sequence number from");
        return r.rows[0].seq as number;
      },
      insertFile: async (file): Promise<InsertFileAnswer> => {
        if (file.sessionId !== sessionId) throw new Error("file of another session");
        await client.query("SAVEPOINT insert_file");
        try {
          await client.query(
            `INSERT INTO document_intake.uploaded_file (
               file_id, session_id, grouping_key, announce_seq, size_bytes, sha256, received_bytes,
               state, split_attempt, password_protected, wrong_password_count, replaces_page_id,
               replacement_applied, chunk_size, chunk_count, announced_at, last_write_at)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17)`,
            [
              file.fileId,
              sessionId,
              file.groupingKey,
              file.announceSeq,
              file.sizeBytes,
              file.sha256,
              file.receivedBytes,
              file.uploadState,
              file.splitAttempt,
              file.passwordProtected,
              file.wrongPasswordCount,
              file.replacesPageId ?? null,
              file.replacementApplied,
              file.chunkSize,
              file.chunkCount,
              at(file.announcedAt),
              at(file.lastWriteAt),
            ],
          );
          await client.query("RELEASE SAVEPOINT insert_file");
          return { inserted: file };
        } catch (error) {
          if (sqlCode(error) !== "23505" || constraintOf(error) !== "one_pending_replacement") {
            throw error;
          }
          await client.query("ROLLBACK TO SAVEPOINT insert_file");
          const r = await client.query(
            `SELECT file_id FROM document_intake.uploaded_file
             WHERE session_id = $1 AND replaces_page_id = $2 AND replacement_applied = false
               AND state IN ('announced', 'receiving', 'splitting', 'complete')`,
            [sessionId, file.replacesPageId],
          );
          return { pendingReplacement: r.rows[0].file_id as FileId };
        }
      },
      updateFile: async (fileId, patch: FilePatch, condition: FileCondition = {}) => {
        const sets: string[] = [];
        const values: unknown[] = [sessionId, fileId];
        for (const [key, value] of Object.entries(patch)) {
          const column = FILE_COLUMNS[key];
          if (!column) throw new Error(`the field ${key} has no column before its migration`);
          values.push(
            value === undefined ? null : INSTANT_FIELDS.has(key) ? at(value as number) : value,
          );
          sets.push(`${column} = $${values.length}`);
        }
        const where = ["session_id = $1", "file_id = $2"];
        if (condition.states) {
          values.push([...condition.states]);
          where.push(`state = ANY($${values.length}::text[])`);
        }
        if (condition.splitAttempt !== undefined) {
          values.push(condition.splitAttempt);
          where.push(`split_attempt = $${values.length}`);
        }
        const r = await client.query(
          sets.length > 0
            ? `UPDATE document_intake.uploaded_file SET ${sets.join(", ")} WHERE ${where.join(" AND ")} RETURNING *`
            : `SELECT * FROM document_intake.uploaded_file WHERE ${where.join(" AND ")}`,
          values,
        );
        return r.rows[0] ? fileFrom(r.rows[0]) : undefined;
      },
      insertDocument: async (document) => {
        if (document.sessionId !== sessionId) throw new Error("document of another session");
        await client.query(
          `INSERT INTO document_intake.uploaded_document (document_id, session_id, grouping_key, kind, order_changed)
           VALUES ($1, $2, $3, $4, $5)`,
          [
            document.documentId,
            sessionId,
            document.groupingKey,
            document.kind,
            document.orderChanged,
          ],
        );
      },
      updateDocument: async (documentId, patch) => {
        const sets: string[] = [];
        const values: unknown[] = [sessionId, documentId];
        for (const [key, value] of Object.entries(patch)) {
          const column = DOCUMENT_COLUMNS[key];
          if (!column) throw new Error(`the field ${key} has no column before its migration`);
          const isOrder = key === "pageOrder";
          values.push(value === undefined ? null : isOrder ? [...(value as PageId[])] : value);
          sets.push(`${column} = $${values.length}${isOrder ? "::text[]" : ""}`);
        }
        const r = await client.query(
          sets.length > 0
            ? `UPDATE document_intake.uploaded_document SET ${sets.join(", ")}
               WHERE session_id = $1 AND document_id = $2 RETURNING *`
            : `SELECT * FROM document_intake.uploaded_document
               WHERE session_id = $1 AND document_id = $2`,
          values,
        );
        return r.rows[0] ? documentFrom(r.rows[0]) : undefined;
      },
      insertPages: async (pages) => {
        for (const page of pages) {
          const r = await client.query(
            `INSERT INTO document_intake.page (page_id, session_id, file_id, page_number)
             SELECT $1, $2, $3, $4 WHERE EXISTS (
               SELECT 1 FROM document_intake.uploaded_file WHERE session_id = $2 AND file_id = $3)`,
            [page.pageId, sessionId, page.fileId, page.pageNumber],
          );
          if (r.rowCount !== 1) throw new Error("page of an unknown file");
        }
      },
      updatePage: async (pageId, patch) => {
        const sets: string[] = [];
        const values: unknown[] = [sessionId, pageId];
        for (const [key, value] of Object.entries(patch)) {
          const column = PAGE_COLUMNS[key];
          if (!column) throw new Error(`the field ${key} has no column before its migration`);
          values.push(value === undefined ? null : value);
          sets.push(`${column} = $${values.length}`);
        }
        const r = await client.query(
          sets.length > 0
            ? `UPDATE document_intake.page SET ${sets.join(", ")}
               WHERE session_id = $1 AND page_id = $2 RETURNING *`
            : "SELECT * FROM document_intake.page WHERE session_id = $1 AND page_id = $2",
          values,
        );
        return r.rows[0] ? pageFrom(r.rows[0]) : undefined;
      },
      setBillModelResults: async (results, when) => {
        const r = await client.query(
          `INSERT INTO document_intake.document_checklist
             (checklist_id, session_id, duplicate_pages, summary_bill_file_ids, last_bill_model_at)
           VALUES ($1, $2, $3::jsonb, $4::text[], $5)
           ON CONFLICT (session_id) DO UPDATE SET duplicate_pages = $3::jsonb,
             summary_bill_file_ids = $4::text[], last_bill_model_at = $5
           RETURNING *`,
          [
            newId("ChecklistId"),
            sessionId,
            JSON.stringify(
              results.duplicatePages.map((p) => ({
                copyPageId: p.copyPageId,
                keptPageId: p.keptPageId,
              })),
            ),
            [...results.summaryBillFileIds],
            at(when),
          ],
        );
        return checklistFrom(r.rows[0]);
      },
      deletePagesOf: async (fileId) => {
        await client.query(
          "DELETE FROM document_intake.page WHERE session_id = $1 AND file_id = $2",
          [sessionId, fileId],
        );
      },
      deleteSession: async () => {
        await client.query("DELETE FROM document_intake.page WHERE session_id = $1", [sessionId]);
        await client.query("DELETE FROM document_intake.uploaded_file WHERE session_id = $1", [
          sessionId,
        ]);
        await client.query("DELETE FROM document_intake.uploaded_document WHERE session_id = $1", [
          sessionId,
        ]);
        await client.query("DELETE FROM document_intake.intake_rate_count WHERE session_id = $1", [
          sessionId,
        ]);
        await client.query("DELETE FROM document_intake.renderer_ticket WHERE session_id = $1", [
          sessionId,
        ]);
        await client.query("DELETE FROM document_intake.document_checklist WHERE session_id = $1", [
          sessionId,
        ]);
      },
    };
  }
}

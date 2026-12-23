import "server-only";
import type { PoolClient } from "pg";
import type { Result } from "@/contracts/types/errors";
import type { ContributorConsentId, ExportId, TestBillId, UploadId } from "@/contracts/types/ids";
import { fail, okVoid } from "@/contracts/server/errors/result";
import type { TestSetRole } from "@/units/test-set-quality/config";
import {
  AnswerKeyRecord,
  BetaHandoverKeyRecord,
  BillFileRecord,
  ConsentRecord,
  DeletionEventRecord,
  ExportArchiveRecord,
  FileDeletionPendingRecord,
  LabelRecord,
  ReconciliationRecord,
  ResidencyDecisionRecord,
  TestBillRecord,
  UploadSessionRecord,
  WithdrawalRecord,
} from "@/units/test-set-quality/model/entities";
import {
  STORE_RETRY_DELAYS_MS,
  TransientStoreFault,
  withStoreRetry,
  type RetryTiming,
} from "@/units/test-set-quality/store/retry";
import type { TestSetPool } from "@/units/test-set-quality/store/pg/pool";
import { bolt26Over } from "@/units/test-set-quality/store/pg/pgBolt26";
import { draftsOver } from "@/units/test-set-quality/store/pg/pgDrafts";
import type { DraftTx } from "@/units/test-set-quality/store/inMemoryDrafts";
import type { Bolt26Tx } from "@/units/test-set-quality/store/inMemoryBolt26";
import {
  StoreRefusal,
  type RenderClaim,
  type TestSetStore,
  type TestSetTx,
} from "@/units/test-set-quality/store/store";

/*
 * The PostgreSQL test-set store (code-generation Step 10; reliability-design section 1; NFR3.8,
 * NFR7.2). One transaction per call on the pool of the role named, READ COMMITTED. Database errors
 * never leave this file: a named constraint becomes its refusal code, a lost connection or a
 * serialization failure is retried three times, and anything else is `STORE_UNAVAILABLE`.
 */

type Row = Record<string, unknown>;

/** The operations `txOver` implements itself; `bolt25Over` and `bolt26Over` add the rest. */
type Bolt24Tx = Pick<
  TestSetTx,
  | "decisionInForce"
  | "insertDecision"
  | "consent"
  | "consentByCode"
  | "insertConsent"
  | "deleteConsent"
  | "bill"
  | "insertBill"
  | "updateBill"
  | "deleteBill"
  | "listBills"
  | "inSetBills"
  | "insertAnswerKey"
  | "answerKey"
  | "billFiles"
  | "insertBillFile"
  | "deleteBillFiles"
  | "upload"
  | "insertUpload"
  | "updateUpload"
  | "openUploads"
  | "labels"
  | "putLabel"
  | "freezeLabels"
  | "reconciliation"
  | "insertReconciliation"
  | "insertDeletionEvent"
  | "deletionEvents"
>;

/** Unique constraints and the refusal each one means. */
const UNIQUE_REFUSALS: Readonly<Record<string, ConstructorParameters<typeof StoreRefusal>[0]>> = {
  ts_residency_one_in_force: "ALREADY_IN_FORCE",
  ts_consent_reference_code_key: "VALIDATION_FAILED",
  ts_consent_pkey: "VALIDATION_FAILED",
  ts_test_bill_pkey: "VALIDATION_FAILED",
  ts_bill_file_pkey: "VALIDATION_FAILED",
  ts_reconciliation_test_bill_id_key: "ALREADY_RECONCILED",
  ts_answer_key_pkey: "VALIDATION_FAILED",
  ts_upload_session_pkey: "VALIDATION_FAILED",
  ts_withdrawal_pkey: "VALIDATION_FAILED",
  ts_withdrawal_test_bill_id_key: "VALIDATION_FAILED",
  ts_export_archive_pkey: "VALIDATION_FAILED",
  // Bolt 26 (migration 0004).
  ts_accuracy_run_pkey: "VALIDATION_FAILED",
  ts_accuracy_run_run_id_key: "ALREADY_IMPORTED",
  ts_promotion_record_pkey: "VALIDATION_FAILED",
  ts_promotion_one_pending: "LIBRARY_BUSY",
  ts_accuracy_export_pkey: "VALIDATION_FAILED",
  // Label drafts (migration 0005; CN-IU3): a second create-only first save.
  ts_label_draft_bill_labeller_key: "DRAFT_STALE",
};

/** SQLSTATEs worth another try (reliability-design section 1). */
function isTransientCode(code: string | undefined): boolean {
  if (!code) return false;
  return code === "40001" || code === "40P01" || code.startsWith("08") || code === "57P01";
}

const NETWORK_ERRORS = new Set(["ECONNREFUSED", "ECONNRESET", "EPIPE", "ETIMEDOUT"]);

/** Turns a pg error into a refusal, a transient fault, or leaves it as an outage. */
function translate(error: unknown): unknown {
  if (error instanceof StoreRefusal || error instanceof TransientStoreFault) return error;
  const e = error as { code?: string; constraint?: string; message?: string };
  if (e?.code === "23505") {
    const code = (e.constraint ? UNIQUE_REFUSALS[e.constraint] : undefined) ?? "VALIDATION_FAILED";
    return new StoreRefusal(code, "unique rule");
  }
  if (e?.code === "23503") return new StoreRefusal("NOT_FOUND", "referenced row missing");
  if (e?.code === "P0001") return new StoreRefusal("ALREADY_RECONCILED", "labels are settled");
  if (e?.code === "23514" || e?.code === "22P02") {
    return new StoreRefusal("VALIDATION_FAILED", "row refused by a check");
  }
  if (isTransientCode(e?.code) || (e?.code && NETWORK_ERRORS.has(e.code))) {
    return new TransientStoreFault("transient database fault");
  }
  if (/Connection terminated|timeout exceeded when trying to connect/i.test(e?.message ?? "")) {
    return new TransientStoreFault("connection lost");
  }
  return error;
}

const opt = <T>(value: T | null | undefined): T | undefined => (value === null ? undefined : value);

function decisionOf(r: Row): ResidencyDecisionRecord {
  return ResidencyDecisionRecord.parse({
    decisionId: r.decision_id,
    decidedOn: r.decided_on,
    summary: r.summary,
    whereRecorded: r.where_recorded,
    recordedBy: r.recorded_by,
    recordedAt: r.recorded_at,
    origin: r.origin,
    withdrawnBy: opt(r.withdrawn_by),
    withdrawnAt: opt(r.withdrawn_at),
  });
}

function consentOf(r: Row): ConsentRecord {
  return ConsentRecord.parse({
    contributorConsentId: r.consent_id,
    consentKind: r.consent_kind,
    referenceCode: r.reference_code,
    givenOn: r.given_on,
    collectedBy: opt(r.collected_by),
    withdrawnAt: opt(r.withdrawn_at),
  });
}

function billOf(r: Row): TestBillRecord {
  return TestBillRecord.parse({
    testBillId: r.test_bill_id,
    source: r.source,
    state: r.state,
    contributorConsentId: opt(r.consent_id),
    coverage: {
      indianState: r.indian_state,
      hospitalType: r.hospital_type,
      procedureType: r.procedure_type,
      billType: r.bill_type,
      documentFormat: r.document_format,
      captureQuality: r.capture_quality,
      hasDischargeSummary: r.has_discharge_summary,
    },
    registeredBy: opt(r.registered_by),
    registeredAt: r.registered_at,
    redactedBy: opt(r.redacted_by),
    identifierCheckedBy: opt(r.identifier_checked_by),
    identifierCheckedAt: opt(r.identifier_checked_at),
    withdrawnAt: opt(r.withdrawn_at),
  });
}

function fileOf(r: Row): BillFileRecord {
  return BillFileRecord.parse({
    testBillId: r.test_bill_id,
    kind: r.kind,
    pageNumber: r.page_number,
    fileFormat: r.file_format,
    sha256: r.sha256,
    sizeBytes: r.size_bytes,
    storedAt: r.stored_at,
    deleteBy: opt(r.delete_by),
    pageCount: r.page_count,
    pagesRendered: r.pages_rendered,
    renderClaimedAt: opt(r.render_claimed_at),
    renderAttempts: r.render_attempts,
  });
}

function withdrawalOf(r: Row): WithdrawalRecord {
  return WithdrawalRecord.parse({
    withdrawalId: r.withdrawal_id,
    testBillId: r.test_bill_id,
    requestedBy: r.requested_by,
    processedBy: r.processed_by,
    withdrawnAt: r.withdrawn_at,
    contentDeletedAt: r.content_deleted_at,
    cachesClearedAt: opt(r.caches_cleared_at),
    backupExpiresAt: r.backup_expires_at,
    completedAt: opt(r.completed_at),
  });
}

function pendingOf(r: Row): FileDeletionPendingRecord {
  return FileDeletionPendingRecord.parse({
    key: r.key,
    withdrawalId: opt(r.withdrawal_id),
    testBillId: opt(r.test_bill_id),
    queuedAt: r.queued_at,
    attempts: r.attempts,
  });
}

function handoverKeyOf(r: Row): BetaHandoverKeyRecord {
  return BetaHandoverKeyRecord.parse({
    sha256: r.sha256,
    testBillId: r.test_bill_id,
    acceptedAt: r.accepted_at,
  });
}

function archiveOf(r: Row): ExportArchiveRecord {
  return ExportArchiveRecord.parse({
    exportId: r.export_id,
    state: r.state,
    createdBy: r.created_by,
    createdAt: r.created_at,
    generation: r.generation,
    claimedAt: opt(r.claimed_at),
    lastProgressAt: opt(r.last_progress_at),
    readyGeneration: opt(r.ready_generation),
    attempts: r.attempts,
    partsServed: r.parts_served,
    partCount: opt(r.part_count),
    sizeBytes: opt(
      r.size_bytes === null || r.size_bytes === undefined ? null : Number(r.size_bytes),
    ),
    sha256: opt(r.sha256),
    builtAt: opt(r.built_at),
    expiresAt: opt(r.expires_at),
    closedAt: opt(r.closed_at),
  });
}

/** The render columns the render role may read (security-design section 14). */
const RENDER_COLUMNS =
  "test_bill_id, file_format, page_count, pages_rendered, render_attempts, render_claimed_at";

function renderClaimOf(r: Row): RenderClaim {
  const f = BillFileRecord.pick({
    testBillId: true,
    fileFormat: true,
    pageCount: true,
    pagesRendered: true,
    renderAttempts: true,
    renderClaimedAt: true,
  }).parse({
    testBillId: r.test_bill_id,
    fileFormat: r.file_format,
    pageCount: r.page_count,
    pagesRendered: r.pages_rendered,
    renderAttempts: r.render_attempts,
    renderClaimedAt: opt(r.render_claimed_at),
  });
  return {
    testBillId: f.testBillId,
    fileFormat: f.fileFormat,
    pageCount: f.pageCount,
    pagesRendered: f.pagesRendered,
    renderAttempts: f.renderAttempts,
    ...(f.renderClaimedAt ? { renderClaimedAt: f.renderClaimedAt } : {}),
  };
}

/** The row count of a `DELETE ... RETURNING 1`. */
const counted = (rows: Row[]) => rows.length;

function uploadOf(r: Row): UploadSessionRecord {
  return UploadSessionRecord.parse({
    uploadId: r.upload_id,
    testBillId: r.test_bill_id,
    pageNumber: r.page_number,
    format: r.format,
    totalBytes: r.total_bytes,
    chunkCount: r.chunk_count,
    chunks: r.chunks,
    state: r.state,
    createdBy: r.created_by,
    createdAt: r.created_at,
    expiresAt: r.expires_at,
    closedAt: opt(r.closed_at),
  });
}

function labelOf(r: Row): LabelRecord {
  return LabelRecord.parse({
    labelId: r.label_id,
    testBillId: r.test_bill_id,
    labeller: r.labeller,
    labelledBill: r.labelled_bill,
    pageLines: r.page_lines,
    issueLabels: r.issue_labels,
    submittedAt: r.submitted_at,
    frozen: r.frozen,
  });
}

function reconciliationOf(r: Row): ReconciliationRecord {
  return ReconciliationRecord.parse({
    reconciliationId: r.reconciliation_id,
    testBillId: r.test_bill_id,
    settlements: r.settlements,
    reason: r.reason,
    reconciledBy: r.reconciled_by,
    reconciledAt: r.reconciled_at,
  });
}

function deletionEventOf(r: Row): DeletionEventRecord {
  return DeletionEventRecord.parse({
    eventId: r.event_id,
    testBillId: opt(r.test_bill_id),
    kind: r.kind,
    at: r.at,
  });
}

const BILL_COLUMNS = `test_bill_id, source, state, consent_id, indian_state, hospital_type,
  procedure_type, bill_type, document_format, capture_quality, has_discharge_summary,
  registered_by, registered_at, redacted_by, identifier_checked_by, identifier_checked_at,
  withdrawn_at`;

function billValues(b: TestBillRecord): unknown[] {
  return [
    b.testBillId,
    b.source,
    b.state,
    b.contributorConsentId ?? null,
    b.coverage.indianState,
    b.coverage.hospitalType,
    b.coverage.procedureType,
    b.coverage.billType,
    b.coverage.documentFormat,
    b.coverage.captureQuality,
    b.coverage.hasDischargeSummary,
    b.registeredBy ?? null,
    b.registeredAt,
    b.redactedBy ?? null,
    b.identifierCheckedBy ?? null,
    b.identifierCheckedAt ?? null,
    b.withdrawnAt ?? null,
  ];
}

function txOver(client: PoolClient): TestSetTx {
  const q = async (sql: string, values: unknown[] = []): Promise<Row[]> => {
    try {
      return (await client.query(sql, values)).rows as Row[];
    } catch (error) {
      throw translate(error);
    }
  };
  const lock = (forUpdate?: boolean) => (forUpdate ? " FOR UPDATE" : "");
  const bolt25 = bolt25Over(q);
  return {
    async decisionInForce() {
      const rows = await q(
        "SELECT * FROM test_set.ts_residency_decision WHERE withdrawn_at IS NULL",
      );
      return rows[0] ? decisionOf(rows[0]) : undefined;
    },
    async insertDecision(d) {
      await q(
        `INSERT INTO test_set.ts_residency_decision (decision_id, decided_on, summary,
           where_recorded, recorded_by, recorded_at, origin, withdrawn_by, withdrawn_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
        [
          d.decisionId,
          d.decidedOn,
          d.summary,
          d.whereRecorded,
          d.recordedBy,
          d.recordedAt,
          d.origin,
          d.withdrawnBy ?? null,
          d.withdrawnAt ?? null,
        ],
      );
    },
    async consent(id: ContributorConsentId) {
      const rows = await q("SELECT * FROM test_set.ts_consent WHERE consent_id = $1", [id]);
      return rows[0] ? consentOf(rows[0]) : undefined;
    },
    async consentByCode(code) {
      const rows = await q("SELECT * FROM test_set.ts_consent WHERE reference_code = $1", [code]);
      return rows[0] ? consentOf(rows[0]) : undefined;
    },
    async insertConsent(c) {
      await q(
        `INSERT INTO test_set.ts_consent (consent_id, consent_kind, reference_code, given_on,
           collected_by, withdrawn_at) VALUES ($1, $2, $3, $4, $5, $6)`,
        [
          c.contributorConsentId,
          c.consentKind,
          c.referenceCode,
          c.givenOn,
          c.collectedBy ?? null,
          c.withdrawnAt ?? null,
        ],
      );
    },
    async deleteConsent(id) {
      await q("DELETE FROM test_set.ts_consent WHERE consent_id = $1", [id]);
    },
    async bill(id: TestBillId, options) {
      const rows = await q(
        `SELECT * FROM test_set.ts_test_bill WHERE test_bill_id = $1${lock(options?.forUpdate)}`,
        [id],
      );
      return rows[0] ? billOf(rows[0]) : undefined;
    },
    async insertBill(b) {
      await q(
        `INSERT INTO test_set.ts_test_bill (${BILL_COLUMNS})
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17)`,
        billValues(b),
      );
    },
    async updateBill(b) {
      const rows = await q(
        `UPDATE test_set.ts_test_bill SET source = $2, state = $3, consent_id = $4,
           indian_state = $5, hospital_type = $6, procedure_type = $7, bill_type = $8,
           document_format = $9, capture_quality = $10, has_discharge_summary = $11,
           registered_by = $12, registered_at = $13, redacted_by = $14,
           identifier_checked_by = $15, identifier_checked_at = $16, withdrawn_at = $17
         WHERE test_bill_id = $1 RETURNING test_bill_id`,
        billValues(b),
      );
      if (rows.length === 0) throw new StoreRefusal("NOT_FOUND", "no such bill");
    },
    async deleteBill(id) {
      await q("DELETE FROM test_set.ts_test_bill WHERE test_bill_id = $1", [id]);
    },
    async listBills(after, limit, filter) {
      // The CN-IU7 filters run in the query, so a filtered page is still `limit` rows.
      const rows = await q(
        `SELECT * FROM test_set.ts_test_bill b WHERE ($1::text IS NULL OR b.test_bill_id > $1)
           AND ($3::text IS NULL OR b.state = $3)
           AND ($4::text[] IS NULL OR b.source = ANY($4::text[]))
           AND ($5::text IS NULL OR (($6::text = 'submitted') = EXISTS (
             SELECT 1 FROM test_set.ts_label l
             WHERE l.test_bill_id = b.test_bill_id AND l.labeller = $5)))
         ORDER BY b.test_bill_id LIMIT $2`,
        [
          after ?? null,
          limit,
          filter?.state ?? null,
          filter?.sources ? [...filter.sources] : null,
          filter?.ownLabel?.labeller ?? null,
          filter?.ownLabel?.is ?? null,
        ],
      );
      return rows.map(billOf);
    },
    async inSetBills() {
      const rows = await q("SELECT * FROM test_set.ts_test_bill WHERE state = 'in-set'");
      return rows.map(billOf);
    },
    async insertAnswerKey(k) {
      await q(
        `INSERT INTO test_set.ts_answer_key (test_bill_id, fingerprint, generator_version)
         VALUES ($1, $2, $3)`,
        [k.testBillId, k.fingerprint, k.generatorVersion],
      );
    },
    async answerKey(id) {
      const rows = await q("SELECT * FROM test_set.ts_answer_key WHERE test_bill_id = $1", [id]);
      return rows[0]
        ? AnswerKeyRecord.parse({
            testBillId: rows[0].test_bill_id,
            fingerprint: rows[0].fingerprint,
            generatorVersion: rows[0].generator_version,
          })
        : undefined;
    },
    async billFiles(id) {
      const rows = await q(
        "SELECT * FROM test_set.ts_bill_file WHERE test_bill_id = $1 ORDER BY page_number, kind",
        [id],
      );
      return rows.map(fileOf);
    },
    async insertBillFile(f) {
      await q(
        `INSERT INTO test_set.ts_bill_file (test_bill_id, kind, page_number, file_format, sha256,
           size_bytes, stored_at, delete_by, page_count, pages_rendered, render_claimed_at,
           render_attempts)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)`,
        [
          f.testBillId,
          f.kind,
          f.pageNumber,
          f.fileFormat,
          f.sha256,
          f.sizeBytes,
          f.storedAt,
          f.deleteBy ?? null,
          f.pageCount,
          f.pagesRendered,
          f.renderClaimedAt ?? null,
          f.renderAttempts,
        ],
      );
    },
    async deleteBillFiles(id, kind) {
      await q("DELETE FROM test_set.ts_bill_file WHERE test_bill_id = $1 AND kind = $2", [
        id,
        kind,
      ]);
    },
    async upload(id: UploadId, options) {
      const rows = await q(
        `SELECT * FROM test_set.ts_upload_session WHERE upload_id = $1${lock(options?.forUpdate)}`,
        [id],
      );
      return rows[0] ? uploadOf(rows[0]) : undefined;
    },
    async insertUpload(u) {
      await q(
        `INSERT INTO test_set.ts_upload_session (upload_id, test_bill_id, page_number, format,
           total_bytes, chunk_count, chunks, state, created_by, created_at, expires_at, closed_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8, $9, $10, $11, $12)`,
        [
          u.uploadId,
          u.testBillId,
          u.pageNumber,
          u.format,
          u.totalBytes,
          u.chunkCount,
          JSON.stringify(u.chunks),
          u.state,
          u.createdBy,
          u.createdAt,
          u.expiresAt,
          u.closedAt ?? null,
        ],
      );
    },
    async updateUpload(u) {
      const rows = await q(
        `UPDATE test_set.ts_upload_session SET chunks = $2::jsonb, state = $3, closed_at = $4
         WHERE upload_id = $1 RETURNING upload_id`,
        [u.uploadId, JSON.stringify(u.chunks), u.state, u.closedAt ?? null],
      );
      if (rows.length === 0) throw new StoreRefusal("NOT_FOUND", "no upload");
    },
    async openUploads(id) {
      const rows = await q(
        "SELECT * FROM test_set.ts_upload_session WHERE test_bill_id = $1 AND state = 'open'",
        [id],
      );
      return rows.map(uploadOf);
    },
    async labels(id) {
      const rows = await q(
        "SELECT * FROM test_set.ts_label WHERE test_bill_id = $1 ORDER BY submitted_at, label_id",
        [id],
      );
      return rows.map(labelOf);
    },
    async putLabel(l) {
      await q(
        `INSERT INTO test_set.ts_label (label_id, test_bill_id, labeller, labelled_bill,
           page_lines, issue_labels, submitted_at, frozen)
         VALUES ($1, $2, $3, $4::jsonb, $5::jsonb, $6::jsonb, $7, $8)
         ON CONFLICT (test_bill_id, labeller) DO UPDATE SET label_id = EXCLUDED.label_id,
           labelled_bill = EXCLUDED.labelled_bill, page_lines = EXCLUDED.page_lines,
           issue_labels = EXCLUDED.issue_labels, submitted_at = EXCLUDED.submitted_at,
           frozen = EXCLUDED.frozen`,
        [
          l.labelId,
          l.testBillId,
          l.labeller,
          JSON.stringify(l.labelledBill),
          JSON.stringify(l.pageLines),
          JSON.stringify(l.issueLabels),
          l.submittedAt,
          l.frozen,
        ],
      );
    },
    async freezeLabels(id) {
      await q("UPDATE test_set.ts_label SET frozen = true WHERE test_bill_id = $1", [id]);
    },
    async reconciliation(id) {
      const rows = await q("SELECT * FROM test_set.ts_reconciliation WHERE test_bill_id = $1", [
        id,
      ]);
      return rows[0] ? reconciliationOf(rows[0]) : undefined;
    },
    async insertReconciliation(r) {
      await q(
        `INSERT INTO test_set.ts_reconciliation (reconciliation_id, test_bill_id, settlements,
           reason, reconciled_by, reconciled_at) VALUES ($1, $2, $3::jsonb, $4, $5, $6)`,
        [
          r.reconciliationId,
          r.testBillId,
          JSON.stringify(r.settlements),
          r.reason,
          r.reconciledBy,
          r.reconciledAt,
        ],
      );
    },
    async insertDeletionEvent(e) {
      await q(
        "INSERT INTO test_set.ts_deletion_event (event_id, test_bill_id, kind, at) VALUES ($1, $2, $3, $4)",
        [e.eventId, e.testBillId ?? null, e.kind, e.at],
      );
    },
    async deletionEvents() {
      const rows = await q("SELECT * FROM test_set.ts_deletion_event ORDER BY at, event_id");
      return rows.map(deletionEventOf);
    },
    ...bolt25,
    ...bolt26Over(q, {
      archiveOf,
      billOf,
      billColumns: BILL_COLUMNS,
      insertArchive: bolt25.insertArchive,
    }),
    ...draftsOver(q),
  };
}

type Query = (sql: string, values?: unknown[]) => Promise<Row[]>;

/** The Bolt 25 operations; each statement stays inside the grants of the role that calls it. */
function bolt25Over(q: Query): Omit<TestSetTx, keyof Bolt24Tx | keyof Bolt26Tx | keyof DraftTx> {
  return {
    async withdrawal(testBillId) {
      const rows = await q("SELECT * FROM test_set.ts_withdrawal WHERE test_bill_id = $1", [
        testBillId,
      ]);
      return rows[0] ? withdrawalOf(rows[0]) : undefined;
    },
    async lockArchivesOfBill(testBillId) {
      const rows = await q(
        `SELECT a.* FROM test_set.ts_export_archive a
           JOIN test_set.ts_export_archive_bill b ON b.export_id = a.export_id
         WHERE b.test_bill_id = $1 ORDER BY a.export_id FOR UPDATE OF a`,
        [testBillId],
      );
      return rows.map(archiveOf);
    },
    async deleteBillContent(id) {
      await q("DELETE FROM test_set.ts_answer_key WHERE test_bill_id = $1", [id]);
      await q("DELETE FROM test_set.ts_bill_file WHERE test_bill_id = $1", [id]);
      await q("DELETE FROM test_set.ts_reconciliation WHERE test_bill_id = $1", [id]);
      await q("DELETE FROM test_set.ts_label WHERE test_bill_id = $1", [id]);
      await q("DELETE FROM test_set.ts_label_draft WHERE test_bill_id = $1", [id]);
    },
    async insertWithdrawal(w) {
      await q(
        `INSERT INTO test_set.ts_withdrawal (withdrawal_id, test_bill_id, requested_by,
           processed_by, withdrawn_at, content_deleted_at, caches_cleared_at, backup_expires_at,
           completed_at) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
        [
          w.withdrawalId,
          w.testBillId,
          w.requestedBy,
          w.processedBy,
          w.withdrawnAt,
          w.contentDeletedAt,
          w.cachesClearedAt ?? null,
          w.backupExpiresAt,
          w.completedAt ?? null,
        ],
      );
    },
    async openWithdrawals() {
      const rows = await q(
        `SELECT * FROM test_set.ts_withdrawal WHERE completed_at IS NULL
         ORDER BY withdrawn_at, withdrawal_id`,
      );
      return rows.map(withdrawalOf);
    },
    async withdrawals() {
      const rows = await q("SELECT * FROM test_set.ts_withdrawal ORDER BY test_bill_id");
      return rows.map(withdrawalOf);
    },
    async completeWithdrawal(id, times) {
      const rows = await q(
        `UPDATE test_set.ts_withdrawal SET
           caches_cleared_at = COALESCE($2::timestamptz, caches_cleared_at),
           completed_at = COALESCE($3::timestamptz, completed_at)
         WHERE withdrawal_id = $1 RETURNING withdrawal_id`,
        [id, times.cachesClearedAt ?? null, times.completedAt ?? null],
      );
      if (rows.length === 0) throw new StoreRefusal("NOT_FOUND", "no withdrawal");
    },
    async billsOfConsent(id) {
      const rows = await q(
        "SELECT * FROM test_set.ts_test_bill WHERE consent_id = $1 ORDER BY test_bill_id",
        [id],
      );
      return rows.map(billOf);
    },
    async withdrawConsent(id, at) {
      const rows = await q(
        `UPDATE test_set.ts_consent SET withdrawn_at = COALESCE(withdrawn_at, $2)
         WHERE consent_id = $1 RETURNING consent_id`,
        [id, at],
      );
      if (rows.length === 0) throw new StoreRefusal("NOT_FOUND", "no consent");
    },
    async billsInState(state) {
      const rows = await q(
        "SELECT * FROM test_set.ts_test_bill WHERE state = $1 ORDER BY test_bill_id",
        [state],
      );
      return rows.map(billOf);
    },
    async queueDeletions(rows) {
      for (const r of rows) {
        await q(
          `INSERT INTO test_set.ts_file_deletion_pending (key, withdrawal_id, test_bill_id,
             queued_at, attempts) VALUES ($1, $2, $3, $4, $5) ON CONFLICT (key) DO NOTHING`,
          [r.key, r.withdrawalId ?? null, r.testBillId ?? null, r.queuedAt, r.attempts],
        );
      }
    },
    async pendingDeletions(limit) {
      const rows = await q(
        "SELECT * FROM test_set.ts_file_deletion_pending ORDER BY queued_at, key LIMIT $1",
        [limit],
      );
      return rows.map(pendingOf);
    },
    async pendingOfWithdrawal(id) {
      const rows = await q(
        "SELECT * FROM test_set.ts_file_deletion_pending WHERE withdrawal_id = $1 ORDER BY key",
        [id],
      );
      return rows.map(pendingOf);
    },
    async raiseDeletionAttempts(keys) {
      if (keys.length === 0) return;
      await q(
        `UPDATE test_set.ts_file_deletion_pending SET attempts = attempts + 1
         WHERE key = ANY($1::text[])`,
        [[...keys]],
      );
    },
    async removeDeletions(keys) {
      if (keys.length === 0) return;
      await q("DELETE FROM test_set.ts_file_deletion_pending WHERE key = ANY($1::text[])", [
        [...keys],
      ]);
    },
    async claimHandoverKey(key, windowMs) {
      // One statement: the unique key makes a second identical claim wait for the first, then
      // see its row and leave it (reliability-design section 6).
      const claimed = await q(
        `INSERT INTO test_set.ts_beta_handover_key (sha256, test_bill_id, accepted_at)
         VALUES ($1, $2, $3)
         ON CONFLICT (sha256) DO UPDATE SET test_bill_id = EXCLUDED.test_bill_id,
           accepted_at = EXCLUDED.accepted_at
         WHERE test_set.ts_beta_handover_key.accepted_at
               <= EXCLUDED.accepted_at - ($4::bigint * interval '1 millisecond')
         RETURNING sha256`,
        [key.sha256, key.testBillId, key.acceptedAt, windowMs],
      );
      if (claimed.length > 0) return { claimed: true };
      const rows = await q("SELECT * FROM test_set.ts_beta_handover_key WHERE sha256 = $1", [
        key.sha256,
      ]);
      if (!rows[0]) throw new TransientStoreFault("hand-over key vanished");
      return { claimed: false, earlier: handoverKeyOf(rows[0]) };
    },
    async replaceHandoverKey(key) {
      await q(
        `INSERT INTO test_set.ts_beta_handover_key (sha256, test_bill_id, accepted_at)
         VALUES ($1, $2, $3)
         ON CONFLICT (sha256) DO UPDATE SET test_bill_id = EXCLUDED.test_bill_id,
           accepted_at = EXCLUDED.accepted_at`,
        [key.sha256, key.testBillId, key.acceptedAt],
      );
    },
    async deleteHandoverKeysBefore(before) {
      return counted(
        await q("DELETE FROM test_set.ts_beta_handover_key WHERE accepted_at <= $1 RETURNING 1", [
          before,
        ]),
      );
    },
    async insertArchive(a, bills) {
      await q(
        `INSERT INTO test_set.ts_export_archive (export_id, state, created_by, created_at,
           generation, claimed_at, last_progress_at, ready_generation, attempts, parts_served,
           part_count, size_bytes, sha256, built_at, expires_at, closed_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16)`,
        [
          a.exportId,
          a.state,
          a.createdBy,
          a.createdAt,
          a.generation,
          a.claimedAt ?? null,
          a.lastProgressAt ?? null,
          a.readyGeneration ?? null,
          a.attempts,
          a.partsServed,
          a.partCount ?? null,
          a.sizeBytes ?? null,
          a.sha256 ?? null,
          a.builtAt ?? null,
          a.expiresAt ?? null,
          a.closedAt ?? null,
        ],
      );
      for (const b of bills) {
        await q(
          "INSERT INTO test_set.ts_export_archive_bill (export_id, test_bill_id) VALUES ($1, $2)",
          [a.exportId, b],
        );
      }
    },
    async archive(id: ExportId) {
      const rows = await q("SELECT * FROM test_set.ts_export_archive WHERE export_id = $1", [id]);
      return rows[0] ? archiveOf(rows[0]) : undefined;
    },
    async closeArchive(id, state, closedAt) {
      const rows = await q(
        `UPDATE test_set.ts_export_archive SET state = $2, closed_at = $3
         WHERE export_id = $1 RETURNING export_id`,
        [id, state, closedAt],
      );
      if (rows.length === 0) throw new StoreRefusal("NOT_FOUND", "no archive");
    },
    async archivesExpiredBy(now) {
      const rows = await q(
        `SELECT * FROM test_set.ts_export_archive WHERE state = 'ready' AND expires_at <= $1
         ORDER BY export_id`,
        [now],
      );
      return rows.map(archiveOf);
    },
    async deleteClosedArchivesBefore(before) {
      return counted(
        await q(
          `DELETE FROM test_set.ts_export_archive WHERE closed_at IS NOT NULL AND closed_at <= $1
           RETURNING 1`,
          [before],
        ),
      );
    },
    async expiredOriginals(now) {
      const rows = await q(
        `SELECT f.* FROM test_set.ts_bill_file f
           JOIN test_set.ts_test_bill b ON b.test_bill_id = f.test_bill_id
         WHERE f.kind = 'quarantined-original' AND f.delete_by <= $1
           AND b.state = 'awaiting-redaction'
         ORDER BY f.delete_by, f.test_bill_id`,
        [now],
      );
      return rows.map(fileOf);
    },
    async uploadsExpiredBy(now) {
      const rows = await q(
        `SELECT * FROM test_set.ts_upload_session WHERE state = 'open' AND expires_at <= $1
         ORDER BY expires_at, upload_id`,
        [now],
      );
      return rows.map(uploadOf);
    },
    async closeUpload(id, state, closedAt) {
      const rows = await q(
        `UPDATE test_set.ts_upload_session SET state = $2, closed_at = $3
         WHERE upload_id = $1 RETURNING upload_id`,
        [id, state, closedAt],
      );
      if (rows.length === 0) throw new StoreRefusal("NOT_FOUND", "no upload");
    },
    async deleteClosedUploadsBefore(before) {
      return counted(
        await q(
          `DELETE FROM test_set.ts_upload_session WHERE state <> 'open' AND closed_at <= $1
           RETURNING 1`,
          [before],
        ),
      );
    },
    async sweepFacts(ids) {
      const bills = [...ids.testBillIds];
      const billRows = bills.length
        ? await q(
            "SELECT test_bill_id, state FROM test_set.ts_test_bill WHERE test_bill_id = ANY($1::text[])",
            [bills],
          )
        : [];
      const fileRows = bills.length
        ? await q(
            `SELECT test_bill_id, kind, page_number, file_format FROM test_set.ts_bill_file
             WHERE test_bill_id = ANY($1::text[])`,
            [bills],
          )
        : [];
      const uploadRows = ids.uploadIds.length
        ? await q(
            "SELECT upload_id, state FROM test_set.ts_upload_session WHERE upload_id = ANY($1::text[])",
            [[...ids.uploadIds]],
          )
        : [];
      const archiveRows = ids.exportIds.length
        ? await q("SELECT * FROM test_set.ts_export_archive WHERE export_id = ANY($1::text[])", [
            [...ids.exportIds],
          ])
        : [];
      return {
        bills: new Map(
          billRows.map((r) => [
            r.test_bill_id as TestBillId,
            TestBillRecord.shape.state.parse(r.state),
          ]),
        ),
        files: fileRows.map((r) =>
          BillFileRecord.pick({
            testBillId: true,
            kind: true,
            pageNumber: true,
            fileFormat: true,
          }).parse({
            testBillId: r.test_bill_id,
            kind: r.kind,
            pageNumber: r.page_number,
            fileFormat: r.file_format,
          }),
        ),
        uploads: new Map(
          uploadRows.map((r) => [
            r.upload_id as UploadId,
            UploadSessionRecord.shape.state.parse(r.state),
          ]),
        ),
        archives: new Map(
          archiveRows.map((r) => {
            const a = archiveOf(r);
            return [a.exportId, a];
          }),
        ),
      };
    },
    async quarantinePastDue(now) {
      const rows = await q(
        `SELECT count(*) AS n FROM test_set.ts_bill_file
         WHERE kind = 'quarantined-original' AND delete_by <= $1`,
        [now],
      );
      return Number(rows[0]?.n ?? 0);
    },
    async renderGaveUp(maxAttempts) {
      const rows = await q(
        `SELECT count(*) AS n FROM test_set.ts_bill_file
         WHERE kind = 'quarantined-original' AND render_attempts >= $1
           AND pages_rendered < page_count`,
        [maxAttempts],
      );
      return Number(rows[0]?.n ?? 0);
    },
    async claimRender(now, claimMs, maxAttempts) {
      // SKIP LOCKED: two render workers never claim the same original.
      const rows = await q(
        `UPDATE test_set.ts_bill_file SET render_claimed_at = $1,
           render_attempts = render_attempts + 1
         WHERE (test_bill_id, kind, page_number) = (
           SELECT test_bill_id, kind, page_number FROM test_set.ts_bill_file
           WHERE kind = 'quarantined-original' AND file_format = 'pdf'
             AND pages_rendered < page_count AND render_attempts < $3
             AND (render_claimed_at IS NULL
                  OR render_claimed_at <= $1::timestamptz - ($2::bigint * interval '1 millisecond'))
           ORDER BY stored_at, test_bill_id LIMIT 1 FOR UPDATE SKIP LOCKED)
         RETURNING ${RENDER_COLUMNS}`,
        [now, claimMs, maxAttempts],
      );
      return rows[0] ? renderClaimOf(rows[0]) : undefined;
    },
    async renderClaimOf(testBillId) {
      const rows = await q(
        `SELECT ${RENDER_COLUMNS} FROM test_set.ts_bill_file
         WHERE test_bill_id = $1 AND kind = 'quarantined-original' AND page_number = 1`,
        [testBillId],
      );
      return rows[0] ? renderClaimOf(rows[0]) : undefined;
    },
    async recordRendered(testBillId, pagesRendered, at) {
      const rows = await q(
        `UPDATE test_set.ts_bill_file
         SET pages_rendered = LEAST(page_count, GREATEST(pages_rendered, $2)),
             render_claimed_at = $3
         WHERE test_bill_id = $1 AND kind = 'quarantined-original' AND page_number = 1
         RETURNING test_bill_id`,
        [testBillId, pagesRendered, at],
      );
      return rows.length > 0;
    },
  };
}

/** Options of the PostgreSQL store. */
export interface PgStoreOptions {
  readonly retry?: RetryTiming;
}

/** The PostgreSQL test-set store over one pool per role this process holds. */
export class PgTestSetStore implements TestSetStore {
  constructor(
    private readonly pools: Readonly<Partial<Record<TestSetRole, TestSetPool>>>,
    private readonly options: PgStoreOptions = {},
  ) {}

  async transaction<T>(
    role: TestSetRole,
    fn: (tx: TestSetTx) => Promise<Result<T>>,
  ): Promise<Result<T>> {
    const held = this.pools[role];
    if (!held) return fail("STORE_UNAVAILABLE", "this process holds no such role");
    try {
      return await withStoreRetry(
        async () => {
          let client: PoolClient;
          try {
            client = await held.pool.connect();
          } catch (error) {
            throw translate(error);
          }
          let broken = false;
          try {
            await client.query("BEGIN ISOLATION LEVEL READ COMMITTED");
            const result = await fn(txOver(client));
            await client.query(result.ok ? "COMMIT" : "ROLLBACK");
            return result;
          } catch (error) {
            await client.query("ROLLBACK").catch(() => {
              broken = true;
            });
            throw translate(error);
          } finally {
            client.release(broken);
          }
        },
        (error) => error instanceof TransientStoreFault,
        { delays: STORE_RETRY_DELAYS_MS, ...this.options.retry },
      );
    } catch (error) {
      if (error instanceof StoreRefusal) return fail(error.code, error.message);
      return fail("STORE_UNAVAILABLE", "test-set store unavailable");
    }
  }

  async ping(): Promise<Result<void>> {
    const held = this.pools.app;
    if (!held) return fail("STORE_UNAVAILABLE", "no app role");
    try {
      await held.pool.query("SELECT 1");
      return okVoid();
    } catch {
      return fail("STORE_UNAVAILABLE", "test-set store unavailable");
    }
  }

  async close(): Promise<void> {
    await Promise.all(Object.values(this.pools).map((p) => p?.pool.end().catch(() => undefined)));
  }
}

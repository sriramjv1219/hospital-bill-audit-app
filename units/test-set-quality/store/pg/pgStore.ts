import "server-only";
import type { PoolClient } from "pg";
import type { Result } from "@/contracts/types/errors";
import type { ContributorConsentId, TestBillId, UploadId } from "@/contracts/types/ids";
import { fail, okVoid } from "@/contracts/server/errors/result";
import type { TestSetRole } from "@/units/test-set-quality/config";
import {
  AnswerKeyRecord,
  BillFileRecord,
  ConsentRecord,
  DeletionEventRecord,
  LabelRecord,
  ReconciliationRecord,
  ResidencyDecisionRecord,
  TestBillRecord,
  UploadSessionRecord,
} from "@/units/test-set-quality/model/entities";
import {
  STORE_RETRY_DELAYS_MS,
  TransientStoreFault,
  withStoreRetry,
  type RetryTiming,
} from "@/units/test-set-quality/store/retry";
import type { TestSetPool } from "@/units/test-set-quality/store/pg/pool";
import {
  StoreRefusal,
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
    collectedBy: r.collected_by,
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
  // The render columns arrive with migration 0003 (Bolt 25); until then a stored page counts as
  // fully rendered, since a redacted page's picture is written at upload completion.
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
    pagesRendered: r.pages_rendered ?? r.page_count,
    renderClaimedAt: opt(r.render_claimed_at),
    renderAttempts: r.render_attempts ?? 0,
  });
}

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
          c.collectedBy,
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
    async listBills(after, limit) {
      const rows = await q(
        `SELECT * FROM test_set.ts_test_bill WHERE ($1::text IS NULL OR test_bill_id > $1)
         ORDER BY test_bill_id LIMIT $2`,
        [after ?? null, limit],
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
           size_bytes, stored_at, delete_by, page_count)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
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
        ],
      );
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

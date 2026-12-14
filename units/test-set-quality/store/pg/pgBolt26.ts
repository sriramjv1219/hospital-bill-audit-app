import "server-only";
import type { ExportId, TestBillId } from "@/contracts/types/ids";
import type { ExportArchiveRecord, TestBillRecord } from "@/units/test-set-quality/model/entities";
import {
  AccuracyExportRecord,
  AccuracyRunRecord,
  PromotionRecord,
} from "@/units/test-set-quality/model/runs";
import type { Bolt26Tx } from "@/units/test-set-quality/store/inMemoryBolt26";
import { StoreRefusal, type TestSetTx } from "@/units/test-set-quality/store/store";

/*
 * The Bolt 26 operations of the PostgreSQL test-set store (code-generation Step 46; security-design
 * sections 6 and 8; infrastructure R-12 to R-14). Each statement stays inside the grants of the
 * role that calls it: runs and promotion records by the app role (settled by the job role too), the
 * export start and the part record by the app role, the claim and the final transaction by the
 * export role.
 */

type Row = Record<string, unknown>;
type Query = (sql: string, values?: unknown[]) => Promise<Row[]>;

/** What this file borrows from the main store file (its row readers and the archive insert). */
export interface PgBolt26Parts {
  readonly archiveOf: (r: Row) => ExportArchiveRecord;
  readonly billOf: (r: Row) => TestBillRecord;
  readonly billColumns: string;
  readonly insertArchive: TestSetTx["insertArchive"];
}

/** The advisory-lock key of the export claim: one claimer at a time across the worker processes. */
export const EXPORT_CLAIM_LOCK_KEY = 7_204_101;
/** The advisory-lock namespace of export starts: one start at a time per account. */
export const EXPORT_START_LOCK_SPACE = 7_204_102;

const opt = <T>(value: T | null | undefined): T | undefined => (value === null ? undefined : value);

function runOf(r: Row): AccuracyRunRecord {
  return AccuracyRunRecord.parse({
    accuracyRunId: r.accuracy_run_id,
    runId: r.run_id,
    fileSha256: r.file_sha256,
    ranAt: r.ran_at,
    readerName: r.reader_name,
    readerVersion: r.reader_version,
    promptOrModelVersion: r.prompt_or_model_version,
    ruleLibraryVersion: r.rule_library_version,
    referenceDataVersions: r.reference_data_versions,
    serviceApproved: r.service_approved,
    perBill: r.per_bill,
    lineAccuracyPdf: r.line_accuracy_pdf,
    lineAccuracyPhoto: r.line_accuracy_photo,
    perCheck: r.per_check,
    coverage: r.coverage,
    importedBy: r.imported_by,
    importedAt: r.imported_at,
  });
}

function promotionOf(r: Row): PromotionRecord {
  return PromotionRecord.parse({
    promotionId: r.promotion_id,
    checkId: r.check_id,
    accuracyRunId: r.accuracy_run_id,
    ruleLibraryVersion: r.rule_library_version,
    realBillsInRun: r.real_bills_in_run,
    checkClass: r.check_class,
    target: r.target,
    billsWithError: r.bills_with_error,
    billsWithout: r.bills_without,
    measuredPrecision: r.measured_precision,
    status: r.status,
    failedReason: opt(r.failed_reason),
    promotedBy: r.promoted_by,
    requestedAt: r.requested_at,
    settledAt: opt(r.settled_at),
  });
}

function accuracyExportOf(r: Row): AccuracyExportRecord {
  return AccuracyExportRecord.parse({
    exportId: r.export_id,
    testBillIds: r.test_bill_ids,
    sha256: r.sha256,
    exportedBy: r.exported_by,
    exportedAt: r.exported_at,
  });
}

const json = (value: unknown) => JSON.stringify(value);

/** The Bolt 26 operations over one transaction's client. */
export function bolt26Over(q: Query, parts: PgBolt26Parts): Bolt26Tx {
  const { archiveOf } = parts;
  return {
    async insertRun(run) {
      await q(
        `INSERT INTO test_set.ts_accuracy_run (accuracy_run_id, run_id, file_sha256, ran_at,
           reader_name, reader_version, prompt_or_model_version, rule_library_version,
           reference_data_versions, service_approved, per_bill, line_accuracy_pdf,
           line_accuracy_photo, per_check, coverage, imported_by, imported_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17)`,
        [
          run.accuracyRunId,
          run.runId,
          run.fileSha256,
          run.ranAt,
          run.readerName,
          run.readerVersion,
          run.promptOrModelVersion,
          run.ruleLibraryVersion,
          json(run.referenceDataVersions),
          run.serviceApproved,
          json(run.perBill),
          run.lineAccuracyPdf,
          run.lineAccuracyPhoto,
          json(run.perCheck),
          json(run.coverage),
          run.importedBy,
          run.importedAt,
        ],
      );
    },
    async run(id) {
      const rows = await q("SELECT * FROM test_set.ts_accuracy_run WHERE accuracy_run_id = $1", [
        id,
      ]);
      return rows[0] ? runOf(rows[0]) : undefined;
    },
    async runs() {
      const rows = await q(
        "SELECT * FROM test_set.ts_accuracy_run ORDER BY ran_at DESC, run_id DESC",
      );
      return rows.map(runOf);
    },
    async billsByIds(ids) {
      if (ids.length === 0) return [];
      const rows = await q(
        `SELECT ${parts.billColumns} FROM test_set.ts_test_bill
          WHERE test_bill_id = ANY($1::text[]) ORDER BY test_bill_id`,
        [[...ids]],
      );
      return rows.map(parts.billOf);
    },
    async withdrawnBillIds() {
      const rows = await q(
        "SELECT test_bill_id FROM test_set.ts_test_bill WHERE state = 'withdrawn' ORDER BY test_bill_id",
      );
      return rows.map((r) => r.test_bill_id as TestBillId);
    },
    async insertPromotion(p) {
      await q(
        `INSERT INTO test_set.ts_promotion_record (promotion_id, check_id, accuracy_run_id,
           rule_library_version, real_bills_in_run, check_class, target, bills_with_error,
           bills_without, measured_precision, status, failed_reason, promoted_by, requested_at,
           settled_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15)`,
        [
          p.promotionId,
          p.checkId,
          p.accuracyRunId,
          p.ruleLibraryVersion,
          p.realBillsInRun,
          p.checkClass,
          p.target,
          p.billsWithError,
          p.billsWithout,
          p.measuredPrecision,
          p.status,
          p.failedReason ?? null,
          p.promotedBy,
          p.requestedAt,
          p.settledAt ?? null,
        ],
      );
    },
    async promotion(id) {
      const rows = await q("SELECT * FROM test_set.ts_promotion_record WHERE promotion_id = $1", [
        id,
      ]);
      return rows[0] ? promotionOf(rows[0]) : undefined;
    },
    async promotions() {
      const rows = await q(
        "SELECT * FROM test_set.ts_promotion_record ORDER BY requested_at DESC, promotion_id DESC",
      );
      return rows.map(promotionOf);
    },
    async pendingPromotionOf(checkId) {
      const rows = await q(
        "SELECT * FROM test_set.ts_promotion_record WHERE check_id = $1 AND status = 'pending'",
        [checkId],
      );
      return rows[0] ? promotionOf(rows[0]) : undefined;
    },
    async pendingPromotionsBefore(before) {
      const rows = await q(
        `SELECT * FROM test_set.ts_promotion_record WHERE status = 'pending' AND requested_at <= $1
          ORDER BY requested_at, promotion_id`,
        [before],
      );
      return rows.map(promotionOf);
    },
    async settlePromotion(id, status, failedReason, settledAt) {
      const rows = await q(
        `UPDATE test_set.ts_promotion_record SET status = $2, failed_reason = $3, settled_at = $4
          WHERE promotion_id = $1 AND status = 'pending' RETURNING promotion_id`,
        [id, status, status === "failed" ? (failedReason ?? null) : null, settledAt],
      );
      return rows.length === 1;
    },
    async startArchive(archive, bills, now) {
      // One start at a time per account, so two at once cannot both find none in progress.
      await q("SELECT pg_advisory_xact_lock($1, hashtext($2))", [
        EXPORT_START_LOCK_SPACE,
        archive.createdBy,
      ]);
      const busy = await q(
        `SELECT 1 FROM test_set.ts_export_archive
          WHERE created_by = $1 AND (state = 'building' OR (state = 'ready' AND expires_at > $2))
          LIMIT 1`,
        [archive.createdBy, now],
      );
      if (busy.length > 0)
        throw new StoreRefusal("ALREADY_IN_FORCE", "an export of this account is in progress");
      await parts.insertArchive(archive, bills);
    },
    async archiveBillIds(id) {
      const rows = await q(
        "SELECT test_bill_id FROM test_set.ts_export_archive_bill WHERE export_id = $1 ORDER BY test_bill_id",
        [id],
      );
      return rows.map((r) => r.test_bill_id as TestBillId);
    },
    async claimArchive(now, stallMs, maxAttempts) {
      await q("SELECT pg_advisory_xact_lock($1)", [EXPORT_CLAIM_LOCK_KEY]);
      const cutoff = new Date(Date.parse(now) - stallMs).toISOString();
      const failed = await q(
        `UPDATE test_set.ts_export_archive SET state = 'failed', closed_at = $1
          WHERE state = 'building' AND claimed_at IS NOT NULL AND last_progress_at < $2
            AND attempts >= $3
          RETURNING export_id`,
        [now, cutoff, maxAttempts],
      );
      const claimed = await q(
        `UPDATE test_set.ts_export_archive
            SET generation = generation + 1, claimed_at = $1, last_progress_at = $1,
                attempts = attempts + 1
          WHERE export_id = (
            SELECT a.export_id FROM test_set.ts_export_archive a
             WHERE a.state = 'building'
               AND (a.claimed_at IS NULL OR a.last_progress_at < $2)
               AND a.attempts < $3
               AND NOT EXISTS (
                 SELECT 1 FROM test_set.ts_export_archive o
                  WHERE o.state = 'building' AND o.export_id <> a.export_id
                    AND o.claimed_at IS NOT NULL AND o.last_progress_at >= $2)
             ORDER BY a.created_at, a.export_id LIMIT 1
             FOR UPDATE SKIP LOCKED)
          RETURNING *`,
        [now, cutoff, maxAttempts],
      );
      return {
        ...(claimed[0] ? { claimed: archiveOf(claimed[0]) } : {}),
        failed: failed.map((r) => r.export_id as ExportId).sort(),
      };
    },
    async refreshArchive(id, generation, at) {
      const rows = await q(
        `UPDATE test_set.ts_export_archive SET last_progress_at = $3
          WHERE export_id = $1 AND state = 'building' AND generation = $2 RETURNING export_id`,
        [id, generation, at],
      );
      return rows.length === 1;
    },
    async lockArchive(id) {
      const rows = await q(
        "SELECT * FROM test_set.ts_export_archive WHERE export_id = $1 FOR UPDATE",
        [id],
      );
      return rows[0] ? archiveOf(rows[0]) : undefined;
    },
    async lockArchiveBills(id) {
      const rows = await q("SELECT * FROM test_set.ts_export_lock_bills($1)", [id]);
      return rows.map((r) => ({
        testBillId: r.test_bill_id as TestBillId,
        source: r.source as TestBillRecord["source"],
        state: r.state as TestBillRecord["state"],
      }));
    },
    async markArchiveReady(id, generation, built) {
      const rows = await q(
        `UPDATE test_set.ts_export_archive
            SET state = 'ready', ready_generation = $2, size_bytes = $3, part_count = $4,
                sha256 = $5, built_at = $6, expires_at = $7
          WHERE export_id = $1 AND state = 'building' AND generation = $2 RETURNING export_id`,
        [
          id,
          generation,
          built.sizeBytes,
          built.partCount,
          built.sha256,
          built.builtAt,
          built.expiresAt,
        ],
      );
      return rows.length === 1;
    },
    async markArchiveLost(id, generation, state, at) {
      const rows = await q(
        `UPDATE test_set.ts_export_archive SET state = $3, closed_at = $4
          WHERE export_id = $1 AND state = 'building' AND generation = $2 RETURNING export_id`,
        [id, generation, state, at],
      );
      return rows.length === 1;
    },
    async insertAccuracyExport(e) {
      await q(
        `INSERT INTO test_set.ts_accuracy_export (export_id, test_bill_ids, sha256, exported_by,
           exported_at) VALUES ($1, $2, $3, $4, $5)`,
        [e.exportId, json(e.testBillIds), e.sha256, e.exportedBy, e.exportedAt],
      );
    },
    async accuracyExports() {
      const rows = await q("SELECT * FROM test_set.ts_accuracy_export ORDER BY export_id");
      return rows.map(accuracyExportOf);
    },
    async recordPart(id, readyGeneration, part, at) {
      const rows = await q(
        `UPDATE test_set.ts_export_archive
            SET parts_served = test_set.ts_hex_with_part(parts_served, $3),
                state = CASE WHEN test_set.ts_hex_all_parts(
                          test_set.ts_hex_with_part(parts_served, $3), part_count)
                        THEN 'downloaded' ELSE state END,
                closed_at = CASE WHEN test_set.ts_hex_all_parts(
                              test_set.ts_hex_with_part(parts_served, $3), part_count)
                            THEN $4::timestamptz ELSE closed_at END
          WHERE export_id = $1 AND state = 'ready' AND ready_generation = $2
          RETURNING *`,
        [id, readyGeneration, part, at],
      );
      return rows[0] ? archiveOf(rows[0]) : undefined;
    },
  };
}

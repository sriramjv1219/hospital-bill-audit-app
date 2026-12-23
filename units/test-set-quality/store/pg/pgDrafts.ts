import "server-only";
import { LabelDraftRecord } from "@/units/test-set-quality/model/drafts";
import type { DraftTx } from "@/units/test-set-quality/store/inMemoryDrafts";

/*
 * The label-draft operations of the PostgreSQL test-set store (internal-ui CN-IU3; migration 0005;
 * security-design section 9; code-generation Step 10), and the labelling status of the test-bill
 * list (CN-IU7; Step 11), which reads only who submitted, never a label value. The create is a plain insert, so the unique
 * key `ts_label_draft_bill_labeller_key` turns a second first save into DRAFT_STALE (mapped in
 * `pgStore.ts`); an update changes the row only where the revision is the one the page read. The
 * app role makes every call but the sweep, which runs as the job role and reads only `saved_at`.
 * Deleting a bill removes its drafts by the foreign key's cascade; `deleteBillContent` deletes them.
 */

type Row = Record<string, unknown>;
type Query = (sql: string, values?: unknown[]) => Promise<Row[]>;

const DRAFT_COLUMNS = "test_bill_id, labeller, revision, draft, logged_for_session, saved_at";

function draftOf(r: Row): LabelDraftRecord {
  return LabelDraftRecord.parse({
    testBillId: r.test_bill_id,
    labeller: r.labeller,
    revision: r.revision,
    draft: r.draft,
    loggedForSession: r.logged_for_session,
    savedAt: r.saved_at instanceof Date ? r.saved_at.toISOString() : r.saved_at,
  });
}

/** The label-draft operations over one transaction's client. */
export function draftsOver(q: Query): DraftTx {
  // Each counted statement ends `RETURNING 1`, so no draft column is read back.
  const count = async (sql: string, values: unknown[]) => (await q(sql, values)).length;
  return {
    async labelDraft(testBillId, labeller) {
      const rows = await q(
        `SELECT ${DRAFT_COLUMNS} FROM test_set.ts_label_draft
         WHERE test_bill_id = $1 AND labeller = $2`,
        [testBillId, labeller],
      );
      return rows[0] ? draftOf(rows[0]) : undefined;
    },
    async insertLabelDraft(d) {
      await q(
        `INSERT INTO test_set.ts_label_draft (${DRAFT_COLUMNS})
         VALUES ($1, $2, $3, $4::jsonb, $5, $6)`,
        [
          d.testBillId,
          d.labeller,
          d.revision,
          JSON.stringify(d.draft),
          d.loggedForSession,
          d.savedAt,
        ],
      );
    },
    async updateLabelDraft(d, expectedRevision) {
      const changed = await count(
        `UPDATE test_set.ts_label_draft SET revision = $3, draft = $4::jsonb,
           logged_for_session = $5, saved_at = $6
         WHERE test_bill_id = $1 AND labeller = $2 AND revision = $7 RETURNING 1`,
        [
          d.testBillId,
          d.labeller,
          d.revision,
          JSON.stringify(d.draft),
          d.loggedForSession,
          d.savedAt,
          expectedRevision,
        ],
      );
      return changed === 1;
    },
    async deleteLabelDrafts(testBillId, labeller) {
      return labeller === undefined
        ? count("DELETE FROM test_set.ts_label_draft WHERE test_bill_id = $1 RETURNING 1", [
            testBillId,
          ])
        : count(
            "DELETE FROM test_set.ts_label_draft WHERE test_bill_id = $1 AND labeller = $2 RETURNING 1",
            [testBillId, labeller],
          );
    },
    async deleteLabelDraftsSavedBefore(instant) {
      return count("DELETE FROM test_set.ts_label_draft WHERE saved_at <= $1 RETURNING 1", [
        instant,
      ]);
    },
    async labelStatus(testBillIds, labeller) {
      const out = new Map<string, { ownSubmitted: boolean; otherSubmitted: boolean }>();
      if (testBillIds.length === 0) return out;
      const rows = await q(
        `SELECT test_bill_id, bool_or(labeller = $2) AS own, bool_or(labeller <> $2) AS other
         FROM test_set.ts_label WHERE test_bill_id = ANY($1::text[]) GROUP BY test_bill_id`,
        [[...testBillIds], labeller],
      );
      for (const r of rows) {
        out.set(String(r.test_bill_id), {
          ownSubmitted: r.own === true,
          otherSubmitted: r.other === true,
        });
      }
      return out;
    },
  };
}

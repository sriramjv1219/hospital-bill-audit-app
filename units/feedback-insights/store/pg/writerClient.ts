import "@/units/feedback-insights/boundary";
import type { Result } from "@/contracts/types/errors";
import { ok } from "@/contracts/server/errors/result";
import type { StoredCaseRecord } from "@/units/feedback-insights/model/record";
import type { GroupRow } from "@/units/feedback-insights/model/storeRows";
import type { RecordWriter } from "@/units/feedback-insights/store/recordStore";
import type { RecordPool } from "@/units/feedback-insights/store/pg/pool";

/** The group row as `store_record` reads it (snake case, as in `record_groups`). */
function groupJson(row: GroupRow) {
  return {
    record_id: row.recordId,
    finding_ref: row.findingRef,
    procedure: row.procedure,
    check_id: row.checkId,
    hospital_key: row.hospitalKey,
    city_key: row.cityKey,
    delete_by: row.deleteBy,
    rating: row.rating ?? null,
    reason: row.reason ?? null,
    record_first: row.recordFirst,
  };
}

/**
 * The writer client (security-design section 2): `store_record` and `increment_insurance_total`
 * only. Used only by `ConsentedRecordWriter` and `InsuranceCounter` (lint rule).
 */
export function createWriterClient(pool: RecordPool): RecordWriter {
  return {
    async storeRecord(record: StoredCaseRecord, groups: readonly GroupRow[]) {
      const result = await pool.query<{ inserted: boolean }>(
        "SELECT record_store.store_record($1::text, $2::timestamptz, $3::jsonb, $4::jsonb) AS inserted",
        [
          record.recordId,
          record.deleteBy,
          JSON.stringify(record),
          JSON.stringify(groups.map(groupJson)),
        ],
      );
      if (!result.ok) return result;
      return ok({ inserted: result.value[0]?.inserted === true });
    },
    async incrementInsuranceTotal(): Promise<Result<number>> {
      const result = await pool.query<{ total: number }>(
        "SELECT record_store.increment_insurance_total() AS total",
      );
      if (!result.ok) return result;
      return ok(Number(result.value[0]?.total));
    },
  };
}

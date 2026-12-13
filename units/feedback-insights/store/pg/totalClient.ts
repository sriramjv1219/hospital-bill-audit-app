import "@/units/feedback-insights/boundary";
import { ok } from "@/contracts/server/errors/result";
import type { TotalReader } from "@/units/feedback-insights/store/recordStore";
import type { RecordPool } from "@/units/feedback-insights/store/pg/pool";

/** The total-reader client: `insurance_total()` only (R-10). Used only by the monthly command. */
export function createTotalClient(pool: RecordPool): TotalReader {
  return {
    async insuranceTotal() {
      const result = await pool.query<{ total: number }>(
        "SELECT record_store.insurance_total() AS total",
      );
      if (!result.ok) return result;
      return ok(Number(result.value[0]?.total));
    },
  };
}

import "@/units/feedback-insights/boundary";
import type { Result } from "@/contracts/types/errors";
import { ok, okVoid } from "@/contracts/server/errors/result";
import type { DeletionRun } from "@/units/feedback-insights/model/storeRows";
import {
  invalidArgument,
  type RecordDeletion,
  type StoreSize,
  type TableUpkeep,
} from "@/units/feedback-insights/store/recordStore";
import type { RecordPool } from "@/units/feedback-insights/store/pg/pool";

const iso = (ms: number) => new Date(ms).toISOString();

/** The deletion client: the deletion job's and the gauges' functions only. Used only by DeletionJob. */
export function createDeletionClient(pool: RecordPool): RecordDeletion {
  const one = async (text: string, params: unknown[] = []): Promise<Result<number>> => {
    const result = await pool.query<{ n: number }>(text, params);
    if (!result.ok) return result;
    return ok(Number(result.value[0]?.n));
  };
  return {
    deleteDueRecords: (now, batch) =>
      one("SELECT record_store.delete_due_records($1::timestamptz, $2::integer) AS n", [
        iso(now),
        batch,
      ]),
    countDueRecords: async (now, graceSeconds) => {
      if (!Number.isFinite(graceSeconds)) return invalidArgument();
      return one(
        "SELECT record_store.count_due_records($1::timestamptz, make_interval(secs => $2::double precision)) AS n",
        [iso(now), graceSeconds],
      );
    },
    async storeSize(): Promise<Result<StoreSize>> {
      const result = await pool.query<{
        store_bytes: number;
        record_count: number;
        group_row_count: number;
      }>("SELECT * FROM record_store.record_store_size()");
      if (!result.ok) return result;
      const [row] = result.value;
      return ok({
        storeBytes: Number(row?.store_bytes),
        recordCount: Number(row?.record_count),
        groupRowCount: Number(row?.group_row_count),
      });
    },
    async upkeep(): Promise<Result<TableUpkeep[]>> {
      const result = await pool.query<{
        table_name: string;
        cleanup_age_hours: number | null;
        cleanup_on: boolean;
      }>("SELECT * FROM record_store.record_store_upkeep()");
      if (!result.ok) return result;
      return ok(
        result.value.map((r) => ({
          table: r.table_name,
          cleanupAgeHours: r.cleanup_age_hours === null ? null : Number(r.cleanup_age_hours),
          cleanupOn: r.cleanup_on,
        })),
      );
    },
    clockOffset: () => one("SELECT record_store.record_clock_offset() AS n"),
    async recordDeletionRun(run: DeletionRun): Promise<Result<void>> {
      const result = await pool.query(
        "SELECT record_store.record_deletion_run($1::timestamptz, $2::integer, $3::text)",
        [run.ranAt, run.recordsDeleted, run.status],
      );
      return result.ok ? okVoid() : result;
    },
    deleteOldRuns: (now) =>
      one("SELECT record_store.delete_old_runs($1::timestamptz) AS n", [iso(now)]),
  };
}

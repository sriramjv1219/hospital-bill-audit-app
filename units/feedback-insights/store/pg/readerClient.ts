import "@/units/feedback-insights/boundary";
import type { Result } from "@/contracts/types/errors";
import { ok } from "@/contracts/server/errors/result";
import type { RatingReason } from "@/contracts/server/vocabulary/feedback";
import type { GroupedCountRow, RecordReader } from "@/units/feedback-insights/store/recordStore";
import type { RecordPool } from "@/units/feedback-insights/store/pg/pool";

interface Row extends Record<string, unknown> {
  row_kind: "group" | "other" | "total";
  hospital_key: string | null;
  city_key: string | null;
  procedure: string | null;
  check_id: string | null;
  records: number | null;
  findings: number | null;
  helpful: number | null;
  not_helpful: number | null;
  wrong: number | null;
  unrated: number | null;
  reasons: Partial<Record<RatingReason, number>> | null;
}

function ratingsOf(row: Row) {
  return row.helpful === null
    ? null
    : {
        helpful: Number(row.helpful),
        notHelpful: Number(row.not_helpful),
        wrong: Number(row.wrong),
        unrated: Number(row.unrated),
      };
}

function toRow(row: Row): GroupedCountRow {
  if (row.row_kind === "group") {
    return {
      rowKind: "group",
      hospitalKey: String(row.hospital_key),
      cityKey: String(row.city_key),
      procedure: String(row.procedure),
      checkId: String(row.check_id),
      records: Number(row.records),
      findings: Number(row.findings),
      ratings: ratingsOf(row) ?? { helpful: 0, notHelpful: 0, wrong: 0, unrated: 0 },
      reasons: row.reasons ?? {},
    };
  }
  if (row.row_kind === "other") {
    return {
      rowKind: "other",
      records: row.records === null ? null : Number(row.records),
      findings: row.findings === null ? null : Number(row.findings),
      ratings: ratingsOf(row),
      reasons: row.reasons,
    };
  }
  return { rowKind: "total", records: row.records === null ? null : Number(row.records) };
}

/** The reader client: `grouped_counts(now)` only, with the 15 s limit (CN-34). */
export function createReaderClient(pool: RecordPool): RecordReader {
  return {
    async groupedCounts(now: number): Promise<Result<GroupedCountRow[]>> {
      const result = await pool.query<Row>(
        "SELECT * FROM record_store.grouped_counts($1::timestamptz)",
        [new Date(now).toISOString()],
      );
      if (!result.ok) return result;
      return ok(result.value.map(toRow));
    },
  };
}

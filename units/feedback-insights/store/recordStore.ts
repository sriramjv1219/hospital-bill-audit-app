import "@/units/feedback-insights/boundary";
import type { Result } from "@/contracts/types/errors";
import { fail } from "@/contracts/server/errors/result";
import type { RatingReason } from "@/contracts/server/vocabulary/feedback";
import type { StoredCaseRecord } from "@/units/feedback-insights/model/record";
import type { DeletionRun, GroupRow } from "@/units/feedback-insights/model/storeRows";

/*
 * The record store, one interface per role (security-design section 2), so a module holds only its
 * role's operations and the import-boundary lint rule keeps each client in its module. Every
 * operation answers a `Result`; nothing throws across this boundary.
 *
 * Failures:
 * - `STORE_UNAVAILABLE`: the store could not be reached or the call timed out;
 * - `INTERNAL` with reason `clock-out-of-bounds`: a time value outside the store's bounds (R-06);
 * - `VALIDATION_FAILED` with reason `invalid-argument`: an argument the store refuses (R-14).
 */

/** The reason of a refusal of a time value outside the store's bounds (R-06, R-18). */
export const CLOCK_OUT_OF_BOUNDS = "clock-out-of-bounds";
/** The reason of a refusal of an argument (R-14). */
export const INVALID_ARGUMENT = "invalid-argument";

/** The largest deletion batch (performance design section 4). */
export const MAX_DELETION_BATCH = 500;
/** How far `now` may be from the store's clock: 5 minutes either way (R-06). */
export const CLOCK_TOLERANCE_MS = 5 * 60 * 1000;
/** How long deletion-run history is kept (BR6.6). */
export const RUN_HISTORY_MS = 30 * 24 * 60 * 60 * 1000;

/** The failure for a time value outside the store's bounds. */
export function clockOutOfBounds() {
  return fail("INTERNAL", CLOCK_OUT_OF_BOUNDS);
}
/** The failure for a refused argument. */
export function invalidArgument() {
  return fail("VALIDATION_FAILED", INVALID_ARGUMENT);
}
/** True when a failure is the store's refusal of a time value (callers log `clock-out-of-bounds`). */
export function isClockOutOfBounds(result: Result<unknown>): boolean {
  return !result.ok && result.error.reason === CLOCK_OUT_OF_BOUNDS;
}

/** Per-rating finding counts of one quality-view row. */
export interface RatingCountsRow {
  readonly helpful: number;
  readonly notHelpful: number;
  readonly wrong: number;
  readonly unrated: number;
}

/**
 * One row the reader's `grouped_counts(now)` returns (R-02): a shown group of at least 5 records,
 * the one "Other" row, or the one total row. A `null` count is a hidden one ("fewer than 5" or
 * "hidden"); no row describes fewer than 5 records.
 */
export type GroupedCountRow =
  | {
      readonly rowKind: "group";
      readonly hospitalKey: string;
      readonly cityKey: string;
      readonly procedure: string;
      readonly checkId: string;
      readonly records: number;
      readonly findings: number;
      readonly ratings: RatingCountsRow;
      readonly reasons: Partial<Record<RatingReason, number>>;
    }
  | {
      readonly rowKind: "other";
      /** 0 when empty, `null` with 1 to 4 records, the count from 5. */
      readonly records: number | null;
      readonly findings: number | null;
      readonly ratings: RatingCountsRow | null;
      readonly reasons: Partial<Record<RatingReason, number>> | null;
    }
  | {
      readonly rowKind: "total";
      /** The unexpired record count, or `null` while "Other" holds 1 to 4 records. */
      readonly records: number | null;
    };

/** The store's size for the gauges (R-12). */
export interface StoreSize {
  readonly storeBytes: number;
  readonly recordCount: number;
  readonly groupRowCount: number;
}

/** When routine cleanup last ran on one record table, and whether it is on (NFR8.2). */
export interface TableUpkeep {
  readonly table: string;
  /** Hours since the last cleanup; `null` for a table never cleaned. */
  readonly cleanupAgeHours: number | null;
  readonly cleanupOn: boolean;
}

/** The writer role: the store attempt and the Insurance Check counter. */
export interface RecordWriter {
  /** Stores the record and its group rows only if the record ID is absent (BR5.9, BR5.10). */
  storeRecord(
    record: StoredCaseRecord,
    groups: readonly GroupRow[],
  ): Promise<Result<{ inserted: boolean }>>;
  /** Adds one to the Insurance Check total in one atomic step; answers the new total (BR3.3). */
  incrementInsuranceTotal(): Promise<Result<number>>;
}

/** The reader role: the quality view only. */
export interface RecordReader {
  /** The quality view as shown (BR7.1 to BR7.4): groups of 5 or more, Other and the total. */
  groupedCounts(now: number): Promise<Result<GroupedCountRow[]>>;
}

/** The deletion role: the deletion job and the gauges. */
export interface RecordDeletion {
  /** Deletes up to `batch` due records (deleteBy at or before `now`); answers how many. */
  deleteDueRecords(now: number, batch: number): Promise<Result<number>>;
  /** How many records are past their deleteBy by more than `graceSeconds`. */
  countDueRecords(now: number, graceSeconds: number): Promise<Result<number>>;
  storeSize(): Promise<Result<StoreSize>>;
  upkeep(): Promise<Result<TableUpkeep[]>>;
  /** The store's clock offset in seconds (0 in every hosted environment; Infra R-01). */
  clockOffset(): Promise<Result<number>>;
  recordDeletionRun(run: DeletionRun): Promise<Result<void>>;
  /** Removes run rows older than 30 days; answers how many. */
  deleteOldRuns(now: number): Promise<Result<number>>;
}

/** The total reader: the monthly Insurance Check total only (R-10). */
export interface TotalReader {
  insuranceTotal(): Promise<Result<number>>;
}

/** All four roles together, for the tests and the in-memory container wiring. */
export interface RecordStore extends RecordWriter, RecordReader, RecordDeletion, TotalReader {}

import "@/units/feedback-insights/boundary";
import { z } from "zod";
import { ids, instant } from "@/contracts/server/schemas/primitives";
import { RATINGS, RatingReason } from "@/contracts/server/vocabulary/feedback";
import { FindingRef, RecordId } from "@/units/feedback-insights/model/record";

/*
 * The record store's other rows (security-design section 2): the group rows the quality view
 * counts, and the deletion job's run history. Neither holds a session ID, and neither adds a time
 * that is not already in the record.
 */

/** What a missing hospital, city or procedure is grouped under (BR7.2). */
export const NOT_RECORDED = "(not recorded)";

/** A group key: lower-cased with spaces collapsed, or `(not recorded)` (BR7.2). */
const GroupKey = z.string().min(1).max(200);

/**
 * One group row: one per finding, per procedure of its record and per check ID of the finding,
 * with the check IDs first made unique (NFR Design R-03, R-04). `recordFirst` is true on exactly
 * one row per record, procedure and check ID: the row with the lowest finding ref (R-14).
 */
export const GroupRow = z.strictObject({
  recordId: RecordId,
  findingRef: FindingRef,
  procedure: GroupKey,
  checkId: ids.CheckId,
  hospitalKey: GroupKey,
  cityKey: GroupKey,
  deleteBy: instant,
  rating: z.enum(RATINGS).optional(),
  reason: RatingReason.optional(),
  recordFirst: z.boolean(),
});
/** One group row. */
export type GroupRow = z.output<typeof GroupRow>;

/** The result of one deletion run, counts only, kept 30 days (entities.md DeletionRun; BR6.6). */
export const DeletionRun = z.strictObject({
  ranAt: instant,
  recordsDeleted: z.int().min(0),
  status: z.enum(["succeeded", "failed"]),
});
/** The result of one deletion run. */
export type DeletionRun = z.output<typeof DeletionRun>;

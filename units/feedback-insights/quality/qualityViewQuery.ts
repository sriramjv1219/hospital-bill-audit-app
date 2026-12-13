import "@/units/feedback-insights/boundary";
import type { Result } from "@/contracts/types/errors";
import type { GroupedRatings as GroupedRatingsShape } from "@/contracts/types/shapes";
import { internal, ok } from "@/contracts/server/errors/result";
import { log } from "@/contracts/server/log/logger";
import { GroupedRatings, GROUPED_RATINGS_THRESHOLD } from "@/contracts/server/schemas/shapes";
import { ratingOfReason } from "@/contracts/server/vocabulary/feedback";
import type { FeedbackClock } from "@/units/feedback-insights/boundary";
import type {
  GroupedCountRow,
  RatingCountsRow,
  RecordReader,
} from "@/units/feedback-insights/store/recordStore";

/*
 * QualityViewQuery (functional spec W7 section 8; BR7.1 to BR7.5; CN-28, CN-34; NFR Design R-02,
 * R-15; plan Step 18). One `groupedCounts(now)` call with a 15 s limit and no retry. The store has
 * already applied the threshold of 5, the "Other" fold and the hidden total. This module turns its
 * rows into the strict `GroupedRatings` shape and folds the rows a second time in memory: every
 * count must agree, or the answer is INTERNAL with no partial counts. A time-out is INTERNAL too.
 * Each call logs one `feedback.call` line with its duration, and its error code when it failed.
 */

/** The quality view's limit (CN-34). */
export const QUALITY_VIEW_LIMIT_MS = 15_000;

/** What the query needs. */
export interface QualityViewQueryDeps {
  readonly reader: Pick<RecordReader, "groupedCounts">;
  readonly clock: FeedbackClock;
}

/** C12 `groupedRatings`. */
export interface QualityViewQuery {
  groupedRatings(): Promise<Result<GroupedRatingsShape>>;
}

const TIMED_OUT = Symbol("timed-out");

/** True when the counts of one group agree with each other (the in-memory second fold). */
function countsAgree(
  records: number,
  findings: number,
  ratings: RatingCountsRow,
  reasons: Readonly<Record<string, number | undefined>>,
): boolean {
  const rated = ratings.helpful + ratings.notHelpful + ratings.wrong + ratings.unrated;
  if (rated !== findings || records > findings) return false;
  let wrongReasons = 0;
  let notHelpfulReasons = 0;
  for (const [code, count] of Object.entries(reasons)) {
    if (count === undefined) continue;
    if (!Number.isInteger(count) || count < 1) return false;
    const rating = ratingOfReason(code);
    if (rating === "wrong") wrongReasons += count;
    else if (rating === "not-helpful") notHelpfulReasons += count;
    else return false;
  }
  return wrongReasons <= ratings.wrong && notHelpfulReasons <= ratings.notHelpful;
}

/** The store's rows as the quality view, or `undefined` when they do not fold consistently. */
export function foldRows(rows: readonly GroupedCountRow[]): GroupedRatingsShape | undefined {
  const others = rows.filter((r) => r.rowKind === "other");
  const totals = rows.filter((r) => r.rowKind === "total");
  if (others.length !== 1 || totals.length !== 1) return undefined;
  const other = others[0];
  const total = totals[0];
  const groups: GroupedRatingsShape["groups"] = [];
  const seen = new Set<string>();
  for (const row of rows) {
    if (row.rowKind !== "group") continue;
    if (row.records < GROUPED_RATINGS_THRESHOLD) return undefined;
    if (!countsAgree(row.records, row.findings, row.ratings, row.reasons)) return undefined;
    const key = JSON.stringify([row.hospitalKey, row.cityKey, row.procedure, row.checkId]);
    if (seen.has(key)) return undefined;
    seen.add(key);
    groups.push({
      hospital: row.hospitalKey,
      city: row.cityKey,
      procedure: row.procedure,
      checkId: row.checkId as GroupedRatingsShape["groups"][number]["checkId"],
      records: row.records,
      findings: row.findings,
      ratings: { ...row.ratings },
      reasons: { ...row.reasons },
    });
  }

  let otherShape: GroupedRatingsShape["other"];
  if (other.records === 0) {
    otherShape = { records: 0 };
  } else if (other.records === null) {
    otherShape = { records: "fewer than 5" };
  } else {
    if (other.findings === null || other.ratings === null || other.reasons === null) {
      return undefined;
    }
    if (!countsAgree(other.records, other.findings, other.ratings, other.reasons)) {
      return undefined;
    }
    otherShape = {
      records: other.records,
      findings: other.findings,
      ratings: { ...other.ratings },
      reasons: { ...other.reasons },
    };
  }

  // The total is hidden exactly while "Other" holds 1 to 4 records (BR7.3).
  const hidden = other.records === null;
  if (hidden !== (total.records === null)) return undefined;
  if (total.records !== null) {
    const largest = Math.max(0, other.records ?? 0, ...groups.map((g) => g.records));
    if (total.records < largest) return undefined;
  }

  const parsed = GroupedRatings.safeParse({
    threshold: GROUPED_RATINGS_THRESHOLD,
    totalRecords: total.records === null ? "hidden" : total.records,
    groups,
    other: otherShape,
  });
  return parsed.success ? parsed.data : undefined;
}

/** Creates the QualityViewQuery. */
export function createQualityViewQuery(deps: QualityViewQueryDeps): QualityViewQuery {
  const { reader, clock } = deps;

  async function query(): Promise<Result<GroupedRatingsShape>> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const limit = new Promise<typeof TIMED_OUT>((resolve) => {
      timer = setTimeout(() => resolve(TIMED_OUT), QUALITY_VIEW_LIMIT_MS);
      (timer as { unref?: () => void }).unref?.();
    });
    try {
      const rows = await Promise.race([reader.groupedCounts(clock.now()), limit]);
      if (rows === TIMED_OUT) return internal("quality view timed out");
      if (!rows.ok) return internal("quality view read failed");
      const view = foldRows(rows.value);
      return view === undefined ? internal("quality view counts disagree") : ok(view);
    } catch {
      return internal("quality view failed");
    } finally {
      clearTimeout(timer);
    }
  }

  return Object.freeze({
    async groupedRatings(): Promise<Result<GroupedRatingsShape>> {
      const started = Date.now();
      const result = await query();
      log("feedback.call", {
        feedbackOperation: "groupedRatings",
        durationMs: Date.now() - started,
        ...(result.ok ? {} : { code: result.error.code }),
      });
      return result;
    },
  });
}

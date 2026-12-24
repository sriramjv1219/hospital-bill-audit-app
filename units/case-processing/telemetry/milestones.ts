// The two session milestones in system time (observability-design section 2; NFR18.1 as revised by
// R-21; code-generation Step 25). `job.first-look` and `job.report-ready` are sent once per session,
// by the job end that first set `firstLookReadyAt` or `reportReadyAt`, with
// `durationMs = readyAt - createdAt - idleMs`: the session's first accepted start to the milestone,
// less the time the session had nothing queued, running or held (reading a report, deciding on
// Retry). `billKind` is `photo` once photographed pages were seen, otherwise `typed`. No ID at all.
import "@/units/case-processing/boundary";
import type { Millis } from "@/units/case-processing/boundary";
import { log } from "@/contracts/server/log/logger";
import type { BillKind, SessionProcessingRecord } from "@/units/case-processing/model/records";

/** Which milestones a job end set for the first time. */
export interface MilestonesSet {
  readonly firstLook: boolean;
  readonly report: boolean;
}

/** The session's bill kind on its milestones. */
export function billKindOf(processing: Pick<SessionProcessingRecord, "photoPagesSeen">): BillKind {
  return processing.photoPagesSeen ? "photo" : "typed";
}

/** The milestone's time in system time. */
export function milestoneMs(
  processing: Pick<SessionProcessingRecord, "createdAt" | "idleMs">,
  readyAt: Millis,
): number {
  return Math.max(0, readyAt - processing.createdAt - processing.idleMs);
}

/** Logs the milestones a job end set, from the session record as that end wrote it. */
export function logMilestones(
  processing: SessionProcessingRecord,
  set: MilestonesSet,
  readyAt: Millis,
): void {
  const billKind = billKindOf(processing);
  const durationMs = milestoneMs(processing, readyAt);
  if (set.firstLook) log("job.first-look", { durationMs, billKind });
  if (set.report) log("job.report-ready", { durationMs, billKind });
}

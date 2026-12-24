// The time limits of a run (BR3.2, BR3.6 to BR3.8; performance-design section 6; the contract
// time-limit table; review R-14; code-generation Step 7). Pure: every duration comes from the
// processing settings, already multiplied by the time scale, so the `test` profile's 1/10 reaches
// every limit, the 50 s `buildFindings` floor included.
import "@/units/case-processing/boundary";
import type { Millis } from "@/units/case-processing/boundary";
import type { ProcessingDurations } from "@/contracts/server/config/processingConfig";

/** The durations the limits read. */
export type LimitDurations = Pick<
  ProcessingDurations,
  | "readBudgetTyped"
  | "readBudgetPhoto"
  | "stepLimit"
  | "buildBudget"
  | "buildFindingsFloor"
  | "jobLimit"
>;

/** The read budget: 8 minutes with photographed pages, otherwise 4 (BR3.2; D-CD15). */
export function readBudgetMs(hasPhotoPages: boolean, d: LimitDurations): number {
  return hasPhotoPages ? d.readBudgetPhoto : d.readBudgetTyped;
}

/** When a step that started at `startedAt` passes its limit: bill-model and checks, 60 s (BR3.7). */
export function stepDeadline(startedAt: Millis, d: LimitDurations): Millis {
  return startedAt + d.stepLimit;
}

/** When the findings and report steps' shared budget ends, from the start of findings (BR3.7). */
export function buildDeadline(findingsStartedAt: Millis, d: LimitDurations): Millis {
  return findingsStartedAt + d.buildBudget;
}

/**
 * True when `buildFindings` may be called: at least the floor (50 s) of the shared budget is left
 * (BR3.6; findings-report security-design section 10). Exactly the floor left is enough.
 */
export function mayCallBuildFindings(
  findingsStartedAt: Millis,
  now: Millis,
  d: LimitDurations,
): boolean {
  return buildDeadline(findingsStartedAt, d) - now >= d.buildFindingsFloor;
}

/** When a job passes its 15 minutes of running time, counted from its first start (BR3.8). */
export function jobDeadline(startedAt: Millis, d: LimitDurations): Millis {
  return startedAt + d.jobLimit;
}

/** True once a job has run past its limit; time queued before the first start never counts. */
export function jobTimedOut(
  startedAt: Millis | undefined,
  now: Millis,
  d: LimitDurations,
): boolean {
  return startedAt !== undefined && now >= jobDeadline(startedAt, d);
}

/** The time left before `deadline`, never below zero. */
export function remainingMs(deadline: Millis, now: Millis): number {
  return Math.max(0, deadline - now);
}

import "@/units/findings-report/boundary";
import type { GrievanceStepKey } from "@/contracts/server/vocabulary/vocabulary";
import { log } from "@/contracts/server/log/logger";
import type { ReportContent } from "@/contracts/types/shapes";
import {
  LADDER_TEXT,
  NO_DEADLINE_TEXT,
  deadlineText,
} from "@/units/findings-report/wording/ladder";

/*
 * The escalation ladder (BR13.1; R-26): the six steps in their fixed order, each with its deadline
 * from the grievance timelines at the pinned rule version, or the plain fallback and a
 * `timeline-missing` event with the step key. A missing step never fails the build.
 */

type LadderStep = ReportContent["nextSteps"]["ladder"]["steps"][number];

/** One timeline as rules-access returns it (C13 `grievanceTimelines`). */
export interface Timeline {
  readonly step: string;
  readonly days: number;
}

/** Builds the ladder from the timelines. */
export function buildLadder(timelines: readonly Timeline[]): LadderStep[] {
  const days = new Map<string, number>();
  for (const t of timelines) if (!days.has(t.step)) days.set(t.step, t.days);
  return LADDER_TEXT.map((s) => {
    const d = days.get(s.step);
    if (d === undefined) log("timeline-missing", { stepKey: s.step satisfies GrievanceStepKey });
    return {
      step: s.step,
      whoText: s.whoText,
      deadlineText: d === undefined ? NO_DEADLINE_TEXT : deadlineText(d),
      ...(s.whenApplicable ? { whenApplicable: s.whenApplicable } : {}),
    };
  });
}

import "@/units/feedback-insights/boundary";
import { registerLogValueValidator } from "@/contracts/server/log/logger";

/*
 * The value checks for feedback-insights's log labels (observability-design section 1; change
 * notes CN-29 and CN-38). They are registered under this unit's name, so they sit beside
 * bill-analysis's reason codes and never replace them. A label is kept only when its value is one
 * of these fixed words, so no bill content, ID or free text reaches a log line (NFR8.1, NFR18.4).
 */

/** The reason codes this unit logs; one spelling each (NFR Design R-18, Infra R-08). */
export const FEEDBACK_REASON_CODES = [
  "extract-failed",
  "schema-failed",
  "write-failed",
  "deletion-failed",
  "clock-out-of-bounds",
] as const;
/** A reason code this unit logs. */
export type FeedbackReasonCode = (typeof FEEDBACK_REASON_CODES)[number];

/**
 * The operations a `feedback.call` line names (CN-38): the four family feedback calls and the
 * staff quality view.
 */
export const FEEDBACK_OPERATIONS = [
  "rateFinding",
  "clearRating",
  "recordPlan",
  "addInsuranceInterest",
  "groupedRatings",
] as const;
/** An operation a `feedback.call` line names. */
export type FeedbackOperation = (typeof FEEDBACK_OPERATIONS)[number];

/** Registers this unit's two label checks. Safe to call more than once. */
export function registerFeedbackInsightsLabels(): void {
  const reasons = new Set<string>(FEEDBACK_REASON_CODES);
  const operations = new Set<string>(FEEDBACK_OPERATIONS);
  registerLogValueValidator("feedback-insights", "reasonCode", (v) => reasons.has(v));
  registerLogValueValidator("feedback-insights", "feedbackOperation", (v) => operations.has(v));
}

import "@/units/feedback-insights/boundary";
import { z } from "zod";
import { ids, instant } from "@/contracts/server/schemas/primitives";
import {
  PlanChoice,
  RATINGS,
  RatingReason,
  reasonFitsRating,
} from "@/contracts/server/vocabulary/feedback";
import { RecordId } from "@/units/feedback-insights/model/record";

/*
 * The session-keyed rows of this unit (entities.md part 1; change note CN-25). Each is kept in the
 * guarded session store under the session and deleted with it (BR4.2). None keeps a time, apart
 * from the rate counter's window start, which lets it expire 2 minutes later (NFR Design R-11).
 */

/** The family's current rating of one finding (BR1.2 to BR1.4). */
export const FindingRating = z
  .strictObject({
    sessionId: ids.SessionId,
    findingId: ids.FindingId,
    rating: z.enum(RATINGS),
    fixedReason: RatingReason.optional(),
  })
  .refine(reasonFitsRating, {
    message: "the reason does not belong to the rating",
    path: ["fixedReason"],
  });
/** The family's current rating of one finding. */
export type FindingRating = z.output<typeof FindingRating>;

/** The family's current plan answer (BR2.1). */
export const PlanAnswer = z.strictObject({ sessionId: ids.SessionId, answer: PlanChoice });
/** The family's current plan answer. */
export type PlanAnswer = z.output<typeof PlanAnswer>;

/** Marks that the session is already counted in the Insurance Check total (BR3.2). */
export const InterestClickFlag = z.strictObject({ sessionId: ids.SessionId });
/** Marks that the session is already counted. */
export type InterestClickFlag = z.output<typeof InterestClickFlag>;

/** The record ID chosen for the session's consented record; the first attempt's ID wins (BR5.9). */
export const RecordWriteToken = z.strictObject({ sessionId: ids.SessionId, recordId: RecordId });
/** The record ID chosen for the session's consented record. */
export type RecordWriteToken = z.output<typeof RecordWriteToken>;

/** The feedback calls a session may make in one minute (NFR7.5). */
export const FEEDBACK_CALLS_PER_MINUTE = 60;
/** How long a rate counter is kept after its window starts (NFR Design R-11). */
export const RATE_COUNTER_TTL_MS = 2 * 60 * 1000;

/**
 * The session's feedback-call count for one fixed one-minute window (NFR7.5; R-11). It expires
 * 2 minutes after its window starts.
 */
export const FeedbackRateCount = z.strictObject({
  sessionId: ids.SessionId,
  windowStart: instant,
  count: z.int().min(1),
});
/** The session's feedback-call count for one minute. */
export type FeedbackRateCount = z.output<typeof FeedbackRateCount>;

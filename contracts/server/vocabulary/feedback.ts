import "server-only";
import { z } from "zod";

/*
 * The fixed feedback lists family-ui and feedback-insights share (change note CN-27; feedback-insights
 * entities.md PlanChoice and RatingReason; plan Q8 A). They live outside the check-logic digest: a
 * wording or list change in feedback is not a rules change. The stores and the API keep the codes;
 * the family screens show the labels, which are English for launch and never change a code.
 */

/** The three ratings of a finding (feedback-insights BR1.1). */
export const RATINGS = ["helpful", "not-helpful", "wrong"] as const;
/** A rating of a finding. */
export type RatingValue = (typeof RATINGS)[number];

/** The five answers to "What do you plan to do next?" (BR2.1), with their launch labels. */
export const PLAN_CHOICES = [
  { code: "talk-to-billing-desk", label: "Talk to the hospital's billing desk" },
  { code: "ask-family-or-adviser", label: "Ask a family member or adviser for help" },
  { code: "pay-as-billed", label: "Pay the bill as it is" },
  { code: "not-decided", label: "Not decided yet" },
  { code: "something-else", label: "Something else" },
] as const;

/** The five plan codes, in screen order. */
export const PLAN_CHOICE_CODES = [
  "talk-to-billing-desk",
  "ask-family-or-adviser",
  "pay-as-billed",
  "not-decided",
  "something-else",
] as const satisfies readonly (typeof PLAN_CHOICES)[number]["code"][];
/** A plan answer code (BR2.1). */
export const PlanChoice = z.enum(PLAN_CHOICE_CODES);
/** A plan answer code. */
export type PlanChoice = z.output<typeof PlanChoice>;

/** The nine optional reasons for a rating, each with the rating it belongs to (BR1.3). */
export const RATING_REASONS = [
  { code: "amount-wrong", rating: "wrong", label: "The amount is wrong" },
  { code: "not-on-my-bill", rating: "wrong", label: "This charge is not on my bill" },
  { code: "read-wrongly", rating: "wrong", label: "The bill was read wrongly" },
  { code: "hospital-explained", rating: "wrong", label: "The hospital already explained this" },
  { code: "wrong-other", rating: "wrong", label: "Something else" },
  { code: "hard-to-understand", rating: "not-helpful", label: "Hard to understand" },
  { code: "already-knew", rating: "not-helpful", label: "I already knew this" },
  { code: "too-small", rating: "not-helpful", label: "Too small to ask about" },
  { code: "not-helpful-other", rating: "not-helpful", label: "Something else" },
] as const satisfies readonly {
  code: string;
  rating: Exclude<RatingValue, "helpful">;
  label: string;
}[];

/** The nine reason codes, in screen order. */
export const RATING_REASON_CODES = [
  "amount-wrong",
  "not-on-my-bill",
  "read-wrongly",
  "hospital-explained",
  "wrong-other",
  "hard-to-understand",
  "already-knew",
  "too-small",
  "not-helpful-other",
] as const satisfies readonly (typeof RATING_REASONS)[number]["code"][];
/** A rating reason code (BR1.3). */
export const RatingReason = z.enum(RATING_REASON_CODES);
/** A rating reason code. */
export type RatingReason = z.output<typeof RatingReason>;

const REASON_RATING: ReadonlyMap<string, RatingValue> = new Map(
  RATING_REASONS.map((r) => [r.code, r.rating]),
);

/** The rating a reason code belongs to, or `undefined` for a code not on the list. */
export function ratingOfReason(code: string): RatingValue | undefined {
  return REASON_RATING.get(code);
}

/**
 * True when a rating and its optional reason fit together (BR1.3): no reason with `helpful`, and a
 * reason only with the rating it belongs to.
 */
export function reasonFitsRating(value: {
  readonly rating: RatingValue;
  readonly fixedReason?: string;
}): boolean {
  if (value.fixedReason === undefined) return true;
  return ratingOfReason(value.fixedReason) === value.rating;
}

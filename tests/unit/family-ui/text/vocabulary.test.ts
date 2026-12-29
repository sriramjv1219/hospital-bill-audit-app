// family-ui code generation Step 12 (BR9.7; CN-27; feedback-insights BR1.3, BR2.1): the plan
// choices and rating reasons the family screens offer equal the contracts codes, rating by rating.
// The contracts vocabulary is server-only; this test is the one place it is imported beside the
// catalogue.
import {
  PLAN_CHOICES,
  PLAN_CHOICE_CODES,
  RATING_REASONS,
  RATINGS,
} from "@/contracts/server/vocabulary/feedback";
import { FAMILY_VOCAB, hasText, TEXT, type TextKey } from "@/text/catalogue";

describe("the family plan choices", () => {
  it("are the five contracts codes in screen order", () => {
    expect([...FAMILY_VOCAB.plans]).toEqual([...PLAN_CHOICE_CODES]);
  });

  it.each(PLAN_CHOICES.map((p) => [p.code, p.label]))(
    "labels %s as the contracts label",
    (code, label) => {
      expect(TEXT[`family.vocab.plan.${code}` as TextKey]).toBe(label);
    },
  );

  it("has no plan label for a code the contracts do not know", () => {
    const keys = Object.keys(TEXT).filter((k) => k.startsWith("family.vocab.plan."));
    expect(keys.map((k) => k.slice("family.vocab.plan.".length)).sort()).toEqual(
      [...PLAN_CHOICE_CODES].sort(),
    );
  });
});

describe("the family rating reasons", () => {
  it.each(RATINGS.map((r) => [r]))(
    "offer exactly the contracts reasons of %s, in order",
    (rating) => {
      const expected = RATING_REASONS.filter((r) => r.rating === rating).map((r) => r.code);
      const offered =
        (FAMILY_VOCAB.ratingReasons as Record<string, readonly string[]>)[rating] ?? [];
      expect([...offered]).toEqual(expected);
    },
  );

  it.each(RATING_REASONS.map((r) => [r.code, r.label]))(
    "labels %s as the contracts label",
    (code, label) => {
      expect(TEXT[`family.vocab.rating-reason.${code}` as TextKey]).toBe(label);
    },
  );

  it("has no reason label for a code the contracts do not know, and a label per rating", () => {
    const keys = Object.keys(TEXT).filter((k) => k.startsWith("family.vocab.rating-reason."));
    expect(keys.length).toBe(RATING_REASONS.length);
    for (const rating of RATINGS) expect(hasText(`family.finding.rating.${rating}`)).toBe(true);
  });
});

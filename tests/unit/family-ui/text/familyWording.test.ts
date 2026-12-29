// family-ui code generation Step 12 (BR9.2, BR9.4; C10; session-privacy BR3.6): the wording guard
// over every family entry and the declaration texts.
import { TEXT, type TextKey } from "@/text/catalogue";

const FAMILY_KEYS = Object.keys(TEXT).filter(
  (k) => k.startsWith("family.") || k.startsWith("start."),
) as TextKey[];

/** The words no family text may use, in any form (BR9.4, AC5.10.1, AC5.10.3, AC5.10.5). */
const BLAMING = /\b(fraud\w*|scam\w*|cheat\w*|illegal\w*)\b/i;
/** Anything that encourages withholding a payment (C10). */
const WITHHOLDING =
  /\b(do not pay|don't pay|refuse to pay|withhold\w*|stop payment|delay(ing)? payment)\b/i;
/** The words the bereavement texts never use (BR9.2, session-privacy BR3.6). */
const BEREAVEMENT = /\b(deceased|death certificate|legal heir|proof)\b/i;

describe("the family wording guard", () => {
  it("covers every family section and the declaration keys", () => {
    expect(FAMILY_KEYS.length).toBeGreaterThan(300);
  });

  it.each(FAMILY_KEYS.map((k) => [k]))("%s uses no blaming or withholding wording", (key) => {
    const text = TEXT[key];
    expect(text).not.toMatch(BLAMING);
    expect(text).not.toMatch(WITHHOLDING);
    expect(text).not.toMatch(BEREAVEMENT);
  });

  it("catches each forbidden form (the guard is not a no-op)", () => {
    for (const bad of ["This is fraudulent", "a scam", "they cheated", "illegally charged"]) {
      expect(bad).toMatch(BLAMING);
    }
    for (const bad of ["Do not pay this", "withhold payment", "refuse to pay the bill"]) {
      expect(bad).toMatch(WITHHOLDING);
    }
    expect("Bring the death certificate").toMatch(BEREAVEMENT);
  });
});

describe("the declaration wording (CN-FU3; BR9.2)", () => {
  it.each([
    ["spouse", "My spouse has passed away and I have authority to act"],
    ["parent", "My parent has passed away and I have authority to act"],
    ["child", "My child has passed away and I have authority to act"],
    ["other-family", "My family member has passed away and I have authority to act"],
    ["authorised-representative", "The patient has passed away and I have authority to act"],
    ["professional", "The patient has passed away and I have authority to act"],
  ])("reads the passed-away statement for %s as Q5 A says", (relationship, text) => {
    expect(TEXT[`start.adult.passed-away.${relationship}` as TextKey]).toBe(text);
  });

  it("labels the seven relationships as answers to 'Whose bill is this?' (mockup M2)", () => {
    expect(TEXT["start.relationship"]).toBe("Whose bill is this?");
    expect(
      [
        "self",
        "spouse",
        "parent",
        "child",
        "other-family",
        "authorised-representative",
        "professional",
      ].map((r) => TEXT[`start.relationship.${r}` as TextKey]),
    ).toEqual([
      "Mine",
      "My spouse's",
      "My parent's",
      "My child's",
      "Another family member's",
      "I am an authorised representative",
      "I am a professional helping the family",
    ]);
  });

  it("follows the passed-away choice with the sorry line, which asks for no documents", () => {
    expect(TEXT["family.consent.sorry"]).toBe(
      "We're sorry for your loss. You only need to tick the box above; no documents are needed.",
    );
  });
});

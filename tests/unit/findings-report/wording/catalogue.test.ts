// The text catalogue (findings-report plan Step 10; TS-1 to TS-4; NFR17.1, NFR17.3; BR1.3,
// BR8.4, BR10.5, BR12.1 to BR12.5, BR13.1, BR13.3). Every entry parses, every check ID has a
// profile, the fixed text passes the guard and reads plainly, and disclaimers sit apart.
import { LETTER_TYPES } from "@/contracts/server/schemas/reportContent";
import { GRIEVANCE_STEP_KEYS } from "@/contracts/server/vocabulary/vocabulary";
import { CHECK_IDS } from "@/units/bill-analysis/checks/checkIds";
import { guardText } from "@/units/findings-report/guard/wordingGuard";
import { render } from "@/units/findings-report/guard/render";
import {
  CheckProfile,
  GlossaryTerm,
  GuidanceText,
  LetterTemplate,
  type Template,
} from "@/units/findings-report/model/catalogue";
import { LETTER_DISCLAIMER, REPORT_DISCLAIMERS } from "@/units/findings-report/wording/disclaimers";
import { GLOSSARY } from "@/units/findings-report/wording/glossary";
import { GUIDANCE, guidance } from "@/units/findings-report/wording/guidance";
import {
  LADDER_TEXT,
  NO_DEADLINE_TEXT,
  deadlineText,
} from "@/units/findings-report/wording/ladder";
import { LETTER_TEMPLATES } from "@/units/findings-report/wording/letters/templates";
import { CHECK_PROFILES, profileFor } from "@/units/findings-report/wording/profiles";
import { TIPS } from "@/units/findings-report/wording/tips";
import { readingEase } from "./readingEase";

const fixed = (t: Template) => t.filter((p): p is string => typeof p === "string").join("");

/** Fills every slot with a neutral sample so the guard sees the whole sentence shape. */
function sample(t: Template) {
  return render(t, {
    slots: {
      location: "Bill 1, page 1, line 1",
      description: "Gloves",
      hospital: "Hospital",
      amount: "₹100",
      billed: "₹100",
      expected: "₹50",
      difference: "₹50",
      reference: "As printed on the bill",
      lineCount: "2",
      settlingDocument: "The bill",
      date: "1 Jan 2026",
      billNumbers: "1",
      findingSentences: "A point.",
      familyName: "[Your name]",
      familyContact: "[Your phone]",
      patientName: "[Patient name]",
    },
  });
}

describe("catalogue schema (TS-1, TS-2)", () => {
  it("parses every profile, letter template, guidance text and glossary term", () => {
    for (const p of CHECK_PROFILES) expect(CheckProfile.safeParse(p).success).toBe(true);
    for (const l of LETTER_TEMPLATES) expect(LetterTemplate.safeParse(l).success).toBe(true);
    for (const g of GUIDANCE) expect(GuidanceText.safeParse(g).success).toBe(true);
    for (const t of GLOSSARY) expect(GlossaryTerm.safeParse(t).success).toBe(true);
  });

  it("has exactly one profile for every bill-analysis check ID (BR1.3)", () => {
    expect(CHECK_PROFILES.map((p) => p.checkId).sort()).toEqual([...CHECK_IDS].sort());
    for (const id of CHECK_IDS) expect(profileFor(id)?.checkId).toBe(id);
    expect(profileFor("chk_xxx-99")).toBeUndefined();
  });

  it("has one letter template per letter type, with unique IDs", () => {
    expect(LETTER_TEMPLATES.map((l) => l.letterType).sort()).toEqual([...LETTER_TYPES].sort());
    expect(new Set(LETTER_TEMPLATES.map((l) => l.templateId)).size).toBe(LETTER_TYPES.length);
  });

  it("has unique guidance and glossary IDs", () => {
    expect(new Set(GUIDANCE.map((g) => g.guidanceId)).size).toBe(GUIDANCE.length);
    expect(new Set(GLOSSARY.map((t) => t.termId)).size).toBe(GLOSSARY.length);
  });

  it("refuses a profile with a malformed check ID or an empty template", () => {
    const p = CHECK_PROFILES[0];
    expect(CheckProfile.safeParse({ ...p, checkId: "CAL-01" }).success).toBe(false);
    expect(CheckProfile.safeParse({ ...p, observation: [] }).success).toBe(false);
  });

  it("throws on an unknown guidance ID", () => {
    expect(() => guidance("no-such-guidance")).toThrow();
  });
});

describe("ladder text (BR13.1)", () => {
  it("covers the six step keys in order, with no insurer, TPA or HR step", () => {
    expect(LADDER_TEXT.map((s) => s.step)).toEqual([...GRIEVANCE_STEP_KEYS]);
    for (const s of LADDER_TEXT) expect(s.whoText).not.toMatch(/insur|tpa|\bhr\b/i);
  });

  it("has the deadline text and the fallback", () => {
    expect(deadlineText(1)).toBe("Expect a reply within 1 day");
    expect(deadlineText(30)).toBe("Expect a reply within 30 days");
    expect(NO_DEADLINE_TEXT).toBe(
      "No deadline is published for this step; ask when you can expect a reply",
    );
  });
});

describe("the catalogue's fixed text passes the guard (BR12.1 to BR12.5)", () => {
  it("every profile's observation and concern hedge, and the observation and letter sentence cite the location", () => {
    for (const p of CHECK_PROFILES) {
      const context = { findingClass: "worth-asking", confidence: "low", mustHedge: true } as const;
      const obs = sample(p.observation);
      expect([p.checkId, guardText(obs.checkText, { ...context, citation: "[location]" })]).toEqual(
        [p.checkId, []],
      );
      expect([p.checkId, guardText(fixed(p.concern), context)]).toEqual([p.checkId, []]);
      expect(guardText(sample(p.letterSentence).checkText, { citation: "[location]" })).toEqual([]);
      for (const t of [p.explanation, p.deskSentence, ...p.actions.map((a) => a.ask)]) {
        expect([p.checkId, guardText(sample(t).checkText)]).toEqual([p.checkId, []]);
      }
    }
  });

  it("every letter, guidance text, tip and ladder text has no banned word or withholding phrase", () => {
    const texts = [
      ...LETTER_TEMPLATES.flatMap((l) => [
        sample(l.body).checkText,
        sample(l.bereavedBody).checkText,
        l.title,
        l.disclaimer,
      ]),
      ...GUIDANCE.flatMap((g) => [g.text, g.bereaved ?? ""]),
      ...TIPS.flatMap((t) => [t.text, t.bereaved]),
      ...LADDER_TEXT.map((s) => s.whoText),
      ...GLOSSARY.map((t) => t.plainExplanation),
      NO_DEADLINE_TEXT,
    ].filter((t) => t.length > 0);
    for (const text of texts) expect([text, guardText(text)]).toEqual([text, []]);
  });

  it("holds no advertisement or referral link: any web address is a government site (BR12.11)", () => {
    const texts = [
      ...CHECK_PROFILES.flatMap((p) => [
        fixed(p.observation),
        fixed(p.concern),
        fixed(p.explanation),
        fixed(p.deskSentence),
        fixed(p.letterSentence),
        ...p.actions.map((a) => fixed(a.ask)),
      ]),
      ...LETTER_TEMPLATES.flatMap((l) => [fixed(l.body), fixed(l.bereavedBody), l.disclaimer]),
      ...GUIDANCE.flatMap((g) => [g.text, g.bereaved ?? ""]),
      ...TIPS.flatMap((t) => [t.text, t.bereaved]),
      ...LADDER_TEXT.map((s) => s.whoText),
      ...GLOSSARY.map((t) => t.plainExplanation),
      ...REPORT_DISCLAIMERS,
    ];
    const addresses = texts.flatMap((t) => t.match(/(?:https?:\/\/|www\.)[^\s)]+/gi) ?? []);
    expect(addresses.length).toBeGreaterThan(0);
    for (const a of addresses)
      expect([a, /\.(?:gov|nic)\.in(?:\/|[.,;:]?$)/i.test(a)]).toEqual([a, true]);
    for (const t of texts) {
      expect([
        t,
        /\b(?:sponsored|advertisement|promo code|referral|loan offer)\b/i.test(t),
      ]).toEqual([t, false]);
    }
  });

  it("no template leaves a slot unfilled when every slot has a value", () => {
    for (const p of CHECK_PROFILES) expect(sample(p.observation).missing).toEqual([]);
    for (const l of LETTER_TEMPLATES) expect(sample(l.body).missing).toEqual([]);
  });
});

describe("reading ease (TS-4; NFR17.1)", () => {
  it("scores every explanation template at 60 or more", () => {
    const low = CHECK_PROFILES.map((p) => [
      p.checkId,
      Math.round(readingEase(fixed(p.explanation))),
    ]).filter(([, score]) => (score as number) < 60);
    expect(low).toEqual([]);
  });

  it("scores the synthetic corpus at 60 or more", () => {
    const corpus = [
      ...CHECK_PROFILES.flatMap((p) => [fixed(p.concern), sample(p.observation).text]),
      ...GUIDANCE.map((g) => g.text),
      ...TIPS.map((t) => t.text),
    ].join(" ");
    expect(readingEase(corpus)).toBeGreaterThanOrEqual(60);
  });

  it("scores plain text high and dense text low, so the scorer discriminates", () => {
    expect(readingEase("We read your bill. Check each line.")).toBeGreaterThan(80);
    expect(
      readingEase(
        "Notwithstanding institutional reimbursement considerations, administrative documentation necessitates comprehensive verification.",
      ),
    ).toBeLessThan(30);
  });
});

describe("disclaimers (BR8.4, BR10.5)", () => {
  it("the report carries its disclaimers, including the not-advice statement", () => {
    expect(REPORT_DISCLAIMERS.length).toBeGreaterThan(0);
    expect(REPORT_DISCLAIMERS.join(" ")).toMatch(/not legal, medical or financial advice/);
  });

  it("every letter type carries the letter disclaimer outside its body", () => {
    for (const l of LETTER_TEMPLATES) {
      expect(l.disclaimer).toBe(LETTER_DISCLAIMER);
      expect(sample(l.body).text).not.toContain(l.disclaimer);
      expect(sample(l.bereavedBody).text).not.toContain(l.disclaimer);
    }
  });

  it("every letter has a bereaved body that differs from its body (BR13.3)", () => {
    for (const l of LETTER_TEMPLATES) {
      expect(sample(l.bereavedBody).text).not.toBe(sample(l.body).text);
      expect(sample(l.bereavedBody).text).toMatch(/passed away/);
    }
  });

  it("every tip has a bereaved form that never mentions the patient's future care", () => {
    for (const t of TIPS) {
      expect(t.bereaved).not.toBe(t.text);
      expect(t.bereaved).not.toMatch(/\b(recover|next stay|discharge|treatment plan)\b/i);
    }
  });
});

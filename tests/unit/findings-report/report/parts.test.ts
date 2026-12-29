// The ReportBuilder's parts: checks, ladder, glossary, letter offers and the first look
// (BR7, BR8.7, BR10.2, BR10.3, BR12.8, BR13.1; R-26) (findings-report plan Step 14).
import { GrievanceTimeline } from "@/contracts/server/schemas/snapshotContent";
import {
  buildChecksPart,
  plainReason,
  stillCheckingChecks,
} from "@/units/findings-report/report/checksPart";
import { Glosser } from "@/units/findings-report/report/glossary";
import { buildLadder } from "@/units/findings-report/report/ladder";
import {
  buildFirstLook,
  buildReportHead,
  largestCategories,
} from "@/units/findings-report/report/reportBuilder";
import { GLOSSARY } from "@/units/findings-report/wording/glossary";
import { NO_DEADLINE_TEXT, deadlineText } from "@/units/findings-report/wording/ladder";
import { chk, crn, snapshot } from "@/tests/fixtures/synthetic/findings-report/builders";
import {
  ALL_TIMELINES,
  breakdownExample,
  rs,
  s1Gloves,
  s4NoFindings,
  s21FirstLook,
} from "@/tests/fixtures/synthetic/findings-report/scenarios";
import {
  GENERATED_AT,
  buildScenario,
  runScenario,
} from "@/tests/unit/findings-report/build/runBuild";
import { ReportContent } from "@/contracts/server/schemas/reportContent";

describe("the checks part (BR8.7, BR8.9)", () => {
  it("maps each could-not-run reason to its plain reason", () => {
    expect(plainReason("missing-document")).toBe("needs-a-document");
    expect(plainReason("awaiting-confirmation")).toBe("waiting-for-confirmation");
    expect(plainReason("page-unreadable")).toBe("needs-more-details");
    expect(plainReason("units-not-comparable")).toBe("could-not-compare");
    expect(plainReason("not-applicable-at-stage")).toBe("not-at-this-stage");
    expect(plainReason("internal-error")).toBe("something-went-wrong");
    expect(plainReason(undefined)).toBe("something-went-wrong");
  });

  it("leaves off checks out, and puts a live check with no outcome under Something went wrong", () => {
    const snap = snapshot(["DUP-01", "CAL-01", "CAL-03"]);
    snap.checks[2] = { ...snap.checks[2], state: "off" };
    const part = buildChecksPart(snap, [{ checkId: chk("DUP-01"), status: "performed" }]);
    expect(part.performed).toHaveLength(1);
    expect(part.notRun).toEqual([
      expect.objectContaining({
        reason: "something-went-wrong",
        checks: [expect.objectContaining({ checkIdText: "chk_cal-01" })],
      }),
    ]);
    expect(stillCheckingChecks()).toEqual({ state: "still-checking", performed: [], notRun: [] });
  });
});

describe("the ladder (BR13.1; R-26)", () => {
  it("gives every step its deadline in the fixed order", () => {
    const ladder = buildLadder(ALL_TIMELINES);
    expect(ladder.map((s) => s.deadlineText)).toEqual(
      ALL_TIMELINES.map((t) => deadlineText(t.days)),
    );
    expect(deadlineText(1)).toBe("Expect a reply within 1 day");
  });

  it("gives the fallback for every step when no timeline is published", () => {
    expect(buildLadder([]).every((s) => s.deadlineText === NO_DEADLINE_TEXT)).toBe(true);
  });

  it("refuses a step outside the six keys at the schema (Step 5)", () => {
    expect(GrievanceTimeline.safeParse({ step: "ombudsman", days: 10 }).success).toBe(false);
    expect(GrievanceTimeline.safeParse({ step: "nppa", days: 30 }).success).toBe(true);
  });
});

describe("the glossary (BR12.8)", () => {
  const term = GLOSSARY[0];
  const form = term.forms[0];

  it("explains a term at its first use in a part only", () => {
    const g = new Glosser();
    const first = g.paragraph(`Ask about the ${form} here.`);
    expect(first.segments.find((s) => s.glossaryTermId)).toMatchObject({
      glossaryTermId: term.termId,
      inlineExplanation: term.plainExplanation,
    });
    const second = g.paragraph(`The ${form} again.`);
    expect(second.segments.some((s) => s.glossaryTermId)).toBe(false);
  });

  it("starts afresh in each part and keeps the text whole", () => {
    const text = `${form.toUpperCase()} and more`;
    const p = new Glosser().paragraph(text);
    expect(p.segments.map((s) => s.text).join("")).toBe(text);
    expect(new Glosser().from(p).segments.some((s) => s.glossaryTermId)).toBe(true);
    expect(new Glosser().paragraph("").segments).toEqual([{ text: " " }]);
  });
});

describe("the report head (W2)", () => {
  it("stamps the purpose and time and holds the reconciled total", async () => {
    const s = breakdownExample();
    const built = await buildScenario(s);
    const head = buildReportHead(built, {
      purpose: "full",
      snapshot: s.snapshot,
      timelines: [],
      generatedAt: GENERATED_AT,
    });
    expect(head.ok && head.value).toMatchObject({
      purpose: "full",
      generatedAt: GENERATED_AT,
      reconciledTotal: rs(8800),
      // The ₹500 RX-02 finding is above an NPPA ceiling (BR10.4).
      nppaPointer: true,
    });
  });

  it("offers a grievance letter whenever there is a finding, and no letter without one", async () => {
    const s = breakdownExample();
    const built = await buildScenario(s);
    const head = buildReportHead(built, {
      purpose: "full",
      snapshot: s.snapshot,
      timelines: [],
      generatedAt: GENERATED_AT,
    });
    expect(head.ok && head.value.letterOffers).toContain("grievance-escalation");
    const none = s4NoFindings();
    const empty = buildReportHead(await buildScenario(none), {
      purpose: "full",
      snapshot: none.snapshot,
      timelines: [],
      generatedAt: GENERATED_AT,
    });
    expect(empty.ok && empty.value.letterOffers).toEqual([]);
  });
});

describe("the first look (BR7.1 to BR7.4)", () => {
  it("counts flagged findings, orders topics and names the three largest categories", async () => {
    const s = s21FirstLook();
    const built = await buildScenario(s);
    const look = buildFirstLook(built, crn(1), 1, GENERATED_AT);
    expect(look).toMatchObject({
      count: 4,
      totalBilled: rs(100_000),
      advancesPaid: 0,
      revision: 1,
      builtAt: GENERATED_AT,
    });
    expect(look.topics[0]).toBe("Medical Consumables");
    expect(largestCategories(built.index)).toEqual([
      "Room & Boarding",
      "Medical Consumables",
      "Pharmacy (drugs)",
    ]);
  });
});

// family-ui code generation Step 8 (CN-FU7; AC3.4.3): a check that ran and has results waiting.
describe("the checks part and results waiting for confirmation (CN-FU7)", () => {
  const snap = () => snapshot(["DUP-01", "CAL-01"]);
  const waitingGroup = (part: ReturnType<typeof buildChecksPart>) =>
    part.notRun.find((g) => g.reason === "waiting-for-confirmation");

  it("lists a performed check with waiting results under performed and under waiting", () => {
    const part = buildChecksPart(snap(), [
      { checkId: chk("DUP-01"), status: "performed", awaitingConfirmation: true },
      { checkId: chk("CAL-01"), status: "performed" },
    ]);
    expect(part.performed).toHaveLength(2);
    expect(waitingGroup(part)?.checks).toEqual([
      expect.objectContaining({ checkIdText: "chk_dup-01" }),
    ]);
  });

  it("keeps a check with only waiting candidates under waiting only", () => {
    const part = buildChecksPart(snap(), [
      { checkId: chk("DUP-01"), status: "not-run", reasonNotRun: "awaiting-confirmation" },
      { checkId: chk("CAL-01"), status: "performed" },
    ]);
    expect(part.performed).toHaveLength(1);
    expect(waitingGroup(part)?.checks).toEqual([
      expect.objectContaining({ checkIdText: "chk_dup-01" }),
    ]);
  });

  it("lists nothing as waiting when no check waits", () => {
    const part = buildChecksPart(snap(), [
      { checkId: chk("DUP-01"), status: "performed" },
      { checkId: chk("CAL-01"), status: "performed" },
    ]);
    expect(waitingGroup(part)).toBeUndefined();
    expect(part.notRun).toEqual([]);
  });
});

describe("a whole report with a check also waiting (CN-FU7)", () => {
  it("assembles content that lists the check under performed and waiting, valid against C1", async () => {
    const base = s1Gloves();
    const s = {
      ...base,
      outcomes: base.outcomes.map((o) =>
        o.outcome === "finding" ? { ...o, note: "awaiting-confirmation" } : o,
      ),
    };
    const { content } = await runScenario(s);
    expect(ReportContent.safeParse(content).success).toBe(true);
    const waiting = content.checks.notRun.find((g) => g.reason === "waiting-for-confirmation");
    expect(waiting?.checks.length).toBeGreaterThan(0);
    const id = waiting!.checks[0]!.checkIdText ?? "";
    expect(id).not.toBe("");
    expect(content.checks.performed.some((p) => p.includes(id))).toBe(true);
  });
});

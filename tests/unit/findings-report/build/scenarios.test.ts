// Business scenarios S1 to S11 and S13 to S21 at build level (findings-report plan Step 14;
// functional-spec section 12). S12 is covered in Step 10; the read-side halves in Step 18.
import { ReportContent } from "@/contracts/server/schemas/reportContent";
import { clearLogValueValidators, registerLogValueValidator } from "@/contracts/server/log/logger";
import { registerFindingsReportLabels } from "@/units/findings-report/telemetry/labels";
import {
  CLASS_LABELS,
  NOT_RUN_LABELS,
  ROUTE_LABELS,
  TEXT,
} from "@/units/findings-report/wording/labels";
import { guidance } from "@/units/findings-report/wording/guidance";
import { NO_DEADLINE_TEXT } from "@/units/findings-report/wording/ladder";
import { TIPS } from "@/units/findings-report/wording/tips";
import { profileFor } from "@/units/findings-report/wording/profiles";
import { captureLogs } from "@/tests/unit/contracts/harness/logCapture";
import {
  allScenarios,
  rs,
  s1Gloves,
  s2DrugDays,
  s3IcuDuplicate,
  s4NoFindings,
  s5OnlyLow,
  s6AlreadyPaid,
  s7Bereaved,
  s8Correction,
  s9NoDischargeSummary,
  s10Shadow,
  s11TotalAbove,
  s13AboveMrp,
  s15ImplantCap,
  s16Confidence,
  s18NoTotal,
  s19MissingReference,
  s20NoStateTimeline,
  s21FirstLook,
} from "@/tests/fixtures/synthetic/findings-report/scenarios";
import { runScenario } from "@/tests/unit/findings-report/build/runBuild";

const text = (p: { segments: { text: string }[] }) => p.segments.map((s) => s.text).join("");

beforeAll(() => {
  // As at start-up: findings-report's labels, and the check-ID list bill-analysis registers.
  registerFindingsReportLabels();
  registerLogValueValidator("bill-analysis", "checkId", (v) => /^chk_[a-z]{2,3}-\d{2}$/.test(v));
});

afterAll(() => clearLogValueValidators());

describe("every scenario", () => {
  it.each(allScenarios().map((s) => [s.name, s] as const))(
    "%s builds content that passes the ReportContent schema",
    async (_name, s) => {
      const { content } = await runScenario(s);
      expect(ReportContent.safeParse(content).success).toBe(true);
    },
  );

  it.each(allScenarios().map((s) => [s.name, s] as const))(
    "%s: a read total gives four parts that add up to it, to the paisa",
    async (_name, s) => {
      const { head } = await runScenario(s);
      const b = head.breakdown;
      if (!b.totalRead) return;
      expect(b.likelyErrors + b.worthAsking + b.explained! + b.notAssessed).toBe(b.billTotal);
    },
  );
});

describe("S1 identical glove lines (AC4.10.1, AC4.10.3)", () => {
  it("is one Likely error finding with 12 evidence lines whose shares make its amount", async () => {
    const { built } = await runScenario(s1Gloves());
    expect(built.findings).toHaveLength(1);
    const f = built.findings[0];
    expect(f.findingClass).toBe("likely-error");
    const evidence = built.evidence.filter((e) => e.findingId === f.findingId);
    expect(evidence).toHaveLength(12);
    expect(evidence[0].share).toBe(0);
    expect(evidence.slice(1).every((e) => e.share === rs(150))).toBe(true);
    expect(f.affectedAmount).toBe(rs(1650));
    expect(evidence.reduce((s, e) => s + e.share, 0)).toBe(f.affectedAmount);
  });
});

describe("S2 a drug above its ceiling on three days (BR3.1)", () => {
  it("is one finding with three evidence lines, each with that day's own overcharge", async () => {
    const { built } = await runScenario(s2DrugDays());
    expect(built.findings).toHaveLength(1);
    expect(built.evidence.map((e) => e.share)).toEqual([rs(200), rs(200), rs(400)]);
    expect(built.findings[0].affectedAmount).toBe(rs(800));
    expect(built.findings[0].references[0]).toEqual({ source: "nppa-ceiling", version: "2026-11" });
  });
});

describe("S3 a duplicate ICU charge (AC4.13.2, AC4.13.5)", () => {
  it("routes to Complex and suggests asking the treating doctor or patient relations", async () => {
    const { built, content } = await runScenario(s3IcuDuplicate());
    const f = built.findings[0];
    expect(f.route).toBe("complex-professional-advice");
    expect(f.complexLabel).toBe(true);
    expect(text(f.potentialConcern)).toBe(guidance("complex"));
    expect(f.followUpActions[0]).toMatchObject({ whom: "patient-relations" });
    expect(text(f.followUpActions[0].ask)).toBe(TEXT.complexAsk);
    const view = content.findingsByCategory.groups[0].findings[0];
    expect(view.routeText).toBe(ROUTE_LABELS["complex-professional-advice"]);
    expect(content.nextSteps.complexNote).toBeDefined();
  });
});

describe("S4 no findings and nothing withheld (AC4.11.3)", () => {
  it("shows ₹0 flagged, reassures and lists the checks that could not run", async () => {
    const { head, content } = await runScenario(s4NoFindings());
    expect(head.breakdown).toMatchObject({ likelyErrors: 0, worthAsking: 0, reassure: true });
    const message = text(content.billBreakdown.message!);
    expect(message).toContain(guidance("no-findings"));
    expect(message).toContain(guidance("not-run-reason"));
    expect(content.checks.notRun.map((g) => g.reason)).toEqual(["needs-a-document"]);
    expect(content.checks.performed).toHaveLength(2);
  });
});

describe("S5 only low-confidence findings (AC4.12, AC4.11.6)", () => {
  it("folds them, leaves the Top 3 empty with plain text and counts them as Worth asking", async () => {
    const { head, content } = await runScenario(s5OnlyLow());
    expect(content.findingsByCategory.groups).toHaveLength(0);
    expect(content.findingsByCategory.folded.findings).toHaveLength(2);
    expect(content.findingsByCategory.folded.label).toBe(TEXT.foldedGroup(2));
    expect(content.summary.topThree).toEqual([]);
    expect(text(content.summary.headline!)).toContain(TEXT.topThreeEmpty);
    expect(head.breakdown.likelyErrors).toBe(0);
    expect(head.breakdown.worthAsking).toBe(rs(500));
  });
});

describe("S6 a case marked Already paid (AC5.6.5, AC5.8.3)", () => {
  it("offers the revised bill or refund letter first and says issues can be raised after payment", async () => {
    const { head, content } = await runScenario(s6AlreadyPaid());
    expect(head.letterOffers[0]).toBe("revised-bill-or-refund");
    expect(content.nextSteps.letters[0]).toMatchObject({
      letterType: "revised-bill-or-refund",
      order: 1,
    });
    expect(text(content.nextSteps.ladder.afterPaymentStatement)).toBe(guidance("after-payment"));
  });

  it("keeps the fixed letter order when the bill is not yet paid", async () => {
    const s = s6AlreadyPaid();
    const { head } = await runScenario({
      ...s,
      details: { ...s.details, billStage: "at-discharge" },
    });
    expect(head.letterOffers[0]).toBe("billing-query-list");
  });
});

describe("S7 the patient has passed away (AC5.9.3)", () => {
  it("phrases the tips for the family, and only when the audience says so", async () => {
    const bereaved = await runScenario(s7Bereaved(), { read: { patientDeceased: true } });
    const plain = await runScenario(s7Bereaved());
    expect(bereaved.content.nextSteps.nextTimeTips.map(text)).toEqual(TIPS.map((t) => t.bereaved));
    expect(plain.content.nextSteps.nextTimeTips.map(text)).toEqual(TIPS.map((t) => t.text));
  });
});

describe("S8 a line correction (BR2.5)", () => {
  it("gives the returning finding the same ID and drops the one that no longer appears", async () => {
    const { before, after } = s8Correction();
    const first = await runScenario(before);
    const second = await runScenario(after);
    expect(first.built.findings).toHaveLength(2);
    expect(second.built.findings).toHaveLength(1);
    const kept = second.built.findings[0].findingId;
    expect(first.built.findings.map((f) => f.findingId)).toContain(kept);
  });
});

describe("S9 the discharge summary is removed (AC4.14.2, AC4.14.5)", () => {
  it("lists the checks that need it under Needs a document you can add, with the document", async () => {
    const { content } = await runScenario(s9NoDischargeSummary());
    const group = content.checks.notRun.find((g) => g.reason === "needs-a-document")!;
    expect(group.label).toBe(NOT_RUN_LABELS["needs-a-document"]);
    expect(group.checks).toHaveLength(2);
    expect(group.checks.every((c) => c.documentType === "discharge-summary")).toBe(true);
  });
});

describe("S10 a launch check still in shadow (AC4.14.3)", () => {
  it("is listed as Not yet available and gives no finding", async () => {
    const { built, content } = await runScenario(s10Shadow());
    expect(built.findings).toHaveLength(0);
    const group = content.checks.notRun.find((g) => g.reason === "still-being-tested")!;
    expect(group.label).toBe("Not yet available");
    expect(group.checks.map((c) => c.checkIdText)).toEqual(["chk_dup-01"]);
    expect(content.checks.performed.join(" ")).not.toContain("chk_dup-01");
  });
});

describe("S11 a printed total ₹1,000 above the lines (BR5.3)", () => {
  it("raises Likely errors by ₹1,000, leaves Could not be assessed and counts it once", async () => {
    const { built, head } = await runScenario(s11TotalAbove());
    const calc = built.findings.find((f) => f.checkIds[0] === "chk_cal-03")!;
    expect(calc.unallocatedDifference).toBe(rs(1000));
    expect(head.breakdown).toMatchObject({
      likelyErrors: rs(6700),
      worthAsking: rs(3100),
      notAssessed: rs(4000),
      explained: rs(86_200),
    });
  });
});

describe("S13 the NPPA pointer (AC5.7.1, AC5.7.3)", () => {
  it("appears with a price finding above MRP and not without one", async () => {
    const withPrice = await runScenario(s13AboveMrp(true));
    const without = await runScenario(s13AboveMrp(false));
    expect(withPrice.head.nppaPointer).toBe(true);
    expect(withPrice.content.nextSteps.nppaPointer).toBeDefined();
    expect(without.head.nppaPointer).toBe(false);
    expect(without.content.nextSteps.nppaPointer).toBeUndefined();
  });
});

describe("S15 an implant above its device price cap (BR6.2)", () => {
  it("asks the hospital, carries no Complex label and shows the NPPA pointer", async () => {
    const { built, head } = await runScenario(s15ImplantCap());
    expect(built.findings[0]).toMatchObject({ route: "ask-the-hospital", complexLabel: false });
    expect(head.nppaPointer).toBe(true);
  });
});

describe("S16 a confidence change (BR2.2, BR2.5)", () => {
  it("keeps the finding ID", async () => {
    const medium = await runScenario(s16Confidence("medium"));
    const high = await runScenario(s16Confidence("high"));
    expect(medium.built.findings[0].confidence).toBe("medium");
    expect(high.built.findings[0].confidence).toBe("high");
    expect(high.built.findings[0].findingId).toBe(medium.built.findings[0].findingId);
  });
});

describe("S18 a bill whose total cannot be read (BR5.7; R-27, AC4.11.2 as refined)", () => {
  it("shows three parts, says the total could not be read and still builds", async () => {
    const { head, content } = await runScenario(s18NoTotal());
    expect(head.breakdown.totalRead).toBe(false);
    expect(head.breakdown.explained).toBeUndefined();
    expect(content.billBreakdown.rows.map((r) => r.part)).toEqual([
      "likely-errors",
      "worth-asking",
      "not-assessed",
    ]);
    expect(text(content.billBreakdown.message!)).toContain(guidance("total-not-read"));
    expect(head.breakdown).toMatchObject({ likelyErrors: rs(150), notAssessed: rs(700) });
  });
});

describe("S19 a finding missing its reference (BR1.2, BR5.5, BR8.7)", () => {
  it("is not shown, its check is under Something went wrong and its money is not assessed", async () => {
    const logs = captureLogs();
    try {
      const { built, head, content } = await runScenario(s19MissingReference());
      expect(built.findings).toHaveLength(0);
      expect(built.withheld).toEqual([
        expect.objectContaining({
          checkId: "chk_rx-02",
          reason: "missing-field",
          fieldName: "reference",
        }),
      ]);
      const wrong = content.checks.notRun.find((g) => g.reason === "something-went-wrong")!;
      expect(wrong.checks[0].plainName).toBe(
        TEXT.withheldCheck(profileFor("chk_rx-02")!.plainName),
      );
      expect(head.breakdown).toMatchObject({ notAssessed: rs(500), reassure: false });
      const message = text(content.billBreakdown.message!);
      expect(message).toContain(guidance("no-findings-withheld"));
      expect(message).not.toContain(guidance("no-findings"));
      const event = logs.lines().find((l) => l.event === "finding-withheld")!;
      expect(event).toMatchObject({ checkId: "chk_rx-02", fieldName: "reference" });
      expect(JSON.stringify(event)).not.toContain("PARACETAMOL");
    } finally {
      logs.stop();
    }
  });
});

describe("S20 no timeline for the State authority step (BR13.1; R-26)", () => {
  it("gives the fallback, logs timeline-missing with the step key, and builds", async () => {
    const logs = captureLogs();
    try {
      const { content } = await runScenario(s20NoStateTimeline());
      const steps = content.nextSteps.ladder.steps;
      expect(steps.map((s) => s.step)).toEqual([
        "billing-desk",
        "patient-relations",
        "medical-superintendent",
        "state-authority",
        "nppa",
        "consumer-commission",
      ]);
      expect(steps.find((s) => s.step === "state-authority")!.deadlineText).toBe(NO_DEADLINE_TEXT);
      expect(steps.find((s) => s.step === "billing-desk")!.deadlineText).not.toBe(NO_DEADLINE_TEXT);
      const missing = logs.lines().filter((l) => l.event === "timeline-missing");
      expect(missing).toEqual([expect.objectContaining({ stepKey: "state-authority" })]);
    } finally {
      logs.stop();
    }
  });
});

describe("S21 the first-look revision (BR8.5; R-08 build half)", () => {
  it("holds no class label, rupee amount or finding name in its still-checking parts", async () => {
    const { built, content } = await runScenario(s21FirstLook());
    expect(built.findings.length).toBeGreaterThan(0);
    const parts = {
      summary: content.summary,
      billBreakdown: content.billBreakdown,
      findingsByCategory: content.findingsByCategory,
      lineAppendix: content.lineAppendix,
      checks: content.checks,
      billingDeskSummary: content.billingDeskSummary,
      checklist: content.checklist,
      letters: content.nextSteps.letters,
    };
    const json = JSON.stringify(parts);
    expect(json).not.toContain("₹");
    for (const label of Object.values(CLASS_LABELS)) expect(json).not.toContain(label);
    for (const f of built.findings) expect(json).not.toContain(f.plainName);
    for (const part of [
      "summary",
      "billBreakdown",
      "findingsByCategory",
      "lineAppendix",
      "checks",
    ] as const) {
      expect(content[part].state).toBe("still-checking");
    }
    expect(content.nextSteps.state).toBe("still-checking");
    expect(content.nextSteps.letters).toEqual([]);
    expect(content.nextSteps.nppaPointer).toBeUndefined();
    expect(content.nextSteps.complexNote).toBeUndefined();
    expect(content.nextSteps.ladder.steps).toHaveLength(6);
    expect(content.nextSteps.nextTimeTips).toHaveLength(TIPS.length);
  });
});

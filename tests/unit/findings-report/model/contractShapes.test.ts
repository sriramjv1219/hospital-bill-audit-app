// The C11 contract shapes of change note CN-19 to CN-21 (findings-report plan Step 5).
import {
  BuildFindingsInput,
  BuildFindingsOutput,
  BuildReportInput,
  CheckWordingInput,
  GenerateLetterInput,
  ReportContentInput,
  SetMarkInput,
} from "@/contracts/server/schemas/operations";
import {
  ConsentedFinding,
  GeneratedLetter,
  LETTER_TYPES,
  ReportBillDetailsInput,
  ReportContent,
  WordingProblem,
} from "@/contracts/server/schemas/reportContent";
import { CheckResult, FirstLook } from "@/contracts/server/schemas/shapes";
import { GrievanceTimeline } from "@/contracts/server/schemas/snapshotContent";
import { GRIEVANCE_STEP_KEYS } from "@/contracts/server/vocabulary/vocabulary";
import {
  billDetails,
  chk,
  crn,
  idOf,
  lid,
  line,
  result,
  sid,
  snapshot,
} from "@/tests/fixtures/synthetic/findings-report/builders";

const ok = (schema: { safeParse(v: unknown): { success: boolean } }, v: unknown) =>
  schema.safeParse(v).success;

const run = { checkRunId: crn(1), purpose: "full", ruleLibraryVersion: "1.2026-12-02" };
const findingsInput = () => ({
  sessionId: sid(1),
  run,
  outcomes: [],
  snapshot: snapshot(["CAL-01"]),
  billDetails: billDetails([line(1, 15_000)]),
});

const para = { segments: [{ text: "Synthetic text." }] };
const ladder = { steps: [], afterPaymentStatement: para };
function content(): Record<string, unknown> {
  return {
    schemaVersion: 1,
    reportId: idOf("rep_", 1),
    revision: 1,
    purpose: "full",
    versions: {
      ruleLibraryVersion: "1.2026-12-02",
      referenceDataVersions: {},
      contentVersion: "text-2026.12.1",
      generatedAt: "2026-03-12T09:00:00Z",
      generatedAtText: "12 Mar 2026, 14:30 IST",
    },
    limitations: [para],
    summary: { state: "ready", scopeStatement: para, topThree: [] },
    billBreakdown: { state: "ready", rows: [] },
    findingsByCategory: {
      state: "ready",
      groups: [],
      folded: { label: "Other things you may ask about (0)", findings: [] },
    },
    lineAppendix: { state: "ready", rows: [] },
    checks: { state: "ready", performed: [], notRun: [] },
    nextSteps: { state: "ready", letters: [], ladder, nextTimeTips: [] },
    disclaimers: [para],
    billingDeskSummary: {
      state: "ready",
      source: "top-three",
      heading: "Billing Desk Summary",
      pleaseCorrect: [],
      pleaseExplain: [],
      moreCount: 0,
    },
    checklist: { items: [] },
  };
}

describe("buildFindings and buildReport inputs (CN-19, R-10)", () => {
  it("accepts a valid synthetic input and refuses an unknown field at every level", () => {
    expect(ok(BuildFindingsInput, findingsInput())).toBe(true);
    expect(ok(BuildFindingsInput, { ...findingsInput(), extra: 1 })).toBe(false);
    expect(ok(BuildFindingsInput, { ...findingsInput(), run: { ...run, extra: 1 } })).toBe(false);
    const details = findingsInput().billDetails;
    expect(
      ok(BuildFindingsInput, { ...findingsInput(), billDetails: { ...details, extra: 1 } }),
    ).toBe(false);
    expect(
      ok(BuildFindingsInput, {
        ...findingsInput(),
        billDetails: { ...details, lines: [{ ...details.lines[0], extra: 1 }] },
      }),
    ).toBe(false);
  });

  it("refuses an unknown purpose and a missing run or bill details", () => {
    expect(ok(BuildFindingsInput, { ...findingsInput(), run: { ...run, purpose: "half" } })).toBe(
      false,
    );
    const { run: _run, ...noRun } = findingsInput();
    void _run;
    expect(ok(BuildFindingsInput, noRun)).toBe(false);
    const { billDetails: _bd, ...noDetails } = findingsInput();
    void _bd;
    expect(ok(BuildFindingsInput, noDetails)).toBe(false);
  });

  it("takes 20,000 lines and refuses 20,001", () => {
    const many = Array.from({ length: 20_000 }, (_, i) => line(i + 1, 100));
    expect(ok(ReportBillDetailsInput, billDetails(many))).toBe(true);
    const tooMany = [...many, { ...line(20_000, 100), lineId: lid("x20001") }];
    expect(ok(ReportBillDetailsInput, billDetails(tooMany))).toBe(false);
  });

  it("refuses oversize text in a line and a hospital name over 200 characters", () => {
    expect(
      ok(
        ReportBillDetailsInput,
        billDetails([line(1, 1, { descriptionAsRead: "x".repeat(2001) })]),
      ),
    ).toBe(false);
    expect(
      ok(ReportBillDetailsInput, billDetails([line(1, 1)], { hospitalName: "x".repeat(201) })),
    ).toBe(false);
    // A credit line's net amount may be negative; the bill total may not.
    const credit = [line(1, 1_000), line(2, -500, { lineKind: "reversal" })];
    expect(ok(ReportBillDetailsInput, billDetails(credit))).toBe(true);
    expect(ok(ReportBillDetailsInput, billDetails(credit, { billTotal: -1 }))).toBe(false);
  });

  it("buildFindings answers its revision, and buildReport names it as a positive whole number", () => {
    expect(ok(BuildFindingsOutput, { findingIds: [], revision: 1 })).toBe(true);
    expect(ok(BuildFindingsOutput, { findingIds: [] })).toBe(false);
    const report = { sessionId: sid(1), checkRunId: crn(1), revision: 2, snapshot: snapshot([]) };
    expect(ok(BuildReportInput, report)).toBe(true);
    for (const revision of [0, -1, 1.5, "2"]) {
      expect(ok(BuildReportInput, { ...report, revision })).toBe(false);
    }
    const { checkRunId: _c, ...noRun } = report;
    void _c;
    expect(ok(BuildReportInput, noRun)).toBe(false);
  });
});

describe("FirstLook (R-24)", () => {
  it("still parses an old first look without the new fields", () => {
    expect(ok(FirstLook, { count: 2, topics: ["Pharmacy (drugs)"] })).toBe(true);
  });

  it("takes the bill's own figures and refuses a fourth category or a negative total", () => {
    const full = {
      count: 2,
      topics: [],
      totalBilled: 100_000,
      advancesPaid: 0,
      balanceDue: 100_000,
      largestCategories: ["Pharmacy (drugs)", "Laboratory", "Nursing"],
    };
    expect(ok(FirstLook, full)).toBe(true);
    expect(
      ok(FirstLook, { ...full, largestCategories: [...full.largestCategories, "Other"] }),
    ).toBe(false);
    expect(ok(FirstLook, { ...full, totalBilled: -1 })).toBe(false);
    expect(ok(FirstLook, { ...full, extra: 1 })).toBe(false);
  });
});

describe("reportContent, setMark, letters and checkWording inputs", () => {
  it("reportContent takes the audience and the dispute-pack flag only", () => {
    const input = {
      sessionId: sid(1),
      audience: { patientDeceased: false },
      includeDisputePack: true,
    };
    expect(ok(ReportContentInput, input)).toBe(true);
    expect(ok(ReportContentInput, { ...input, audience: { patientDeceased: false, x: 1 } })).toBe(
      false,
    );
    expect(ok(ReportContentInput, { sessionId: sid(1) })).toBe(false);
  });

  it("refuses an unknown mark", () => {
    const input = { sessionId: sid(1), findingId: idOf("fnd_", 1), mark: "will-ask" };
    expect(ok(SetMarkInput, input)).toBe(true);
    expect(ok(SetMarkInput, { ...input, mark: "maybe" })).toBe(false);
  });

  it("takes the five letter types, refuses another, and takes an optional audience", () => {
    expect(LETTER_TYPES).toHaveLength(5);
    for (const letterType of LETTER_TYPES) {
      expect(ok(GenerateLetterInput, { sessionId: sid(1), letterType })).toBe(true);
    }
    expect(ok(GenerateLetterInput, { sessionId: sid(1), letterType: "query" })).toBe(false);
    expect(
      ok(GenerateLetterInput, {
        sessionId: sid(1),
        letterType: "billing-query-list",
        audience: { patientDeceased: true },
      }),
    ).toBe(true);
  });

  it("checkWording keeps its 20,000-character maximum", () => {
    expect(ok(CheckWordingInput, { text: "x".repeat(20_000) })).toBe(true);
    expect(ok(CheckWordingInput, { text: "x".repeat(20_001) })).toBe(false);
  });

  it("a wording problem is a banned term or a withholding phrase with its position", () => {
    expect(ok(WordingProblem, { kind: "banned-term", term: "scam", start: 8, end: 12 })).toBe(true);
    expect(ok(WordingProblem, { kind: "missing-hedge", term: "x", start: 0, end: 1 })).toBe(false);
    expect(ok(WordingProblem, { kind: "banned-term", term: "scam", start: -1, end: 1 })).toBe(
      false,
    );
  });

  it("a generated letter keeps its disclaimer apart and refuses an unknown field", () => {
    const letter = {
      letterType: "billing-query-list",
      title: "Request",
      body: "Body.",
      disclaimer: "Disclaimer.",
      text: "Body.\n\nDisclaimer.",
      contentVersion: "text-2026.12.1",
    };
    expect(ok(GeneratedLetter, letter)).toBe(true);
    expect(ok(GeneratedLetter, { ...letter, extra: 1 })).toBe(false);
  });
});

describe("ReportContent (functional-spec section 14)", () => {
  it("accepts a valid synthetic report and refuses the stub kind or another schema version", () => {
    expect(ok(ReportContent, content())).toBe(true);
    expect(ok(ReportContent, { ...content(), schemaVersion: 2 })).toBe(false);
    expect(ok(ReportContent, { ...content(), kind: "stand-in-test-report" })).toBe(false);
  });

  it("refuses an unknown field inside a part, and more than 8 desk items", () => {
    const c = content();
    expect(ok(ReportContent, { ...c, summary: { ...(c.summary as object), x: 1 } })).toBe(false);
    const item = { findingId: idOf("fnd_", 1), text: "Bill 4521, line 3: please correct." };
    expect(
      ok(ReportContent, {
        ...c,
        billingDeskSummary: {
          ...(c.billingDeskSummary as object),
          pleaseCorrect: Array(5).fill(item),
          pleaseExplain: Array(4).fill(item),
        },
      }),
    ).toBe(false);
  });

  it("refuses an unknown ladder step", () => {
    const c = content();
    const step = { step: "insurer-grievance-cell", whoText: "x", deadlineText: "y" };
    expect(
      ok(ReportContent, {
        ...c,
        nextSteps: { ...(c.nextSteps as object), ladder: { ...ladder, steps: [step] } },
      }),
    ).toBe(false);
  });
});

describe("the consented extract (BR14.2) and lineShares (CN-20)", () => {
  it("holds IDs, classes and amounts only, never wording", () => {
    const finding = {
      findingId: idOf("fnd_", 1),
      checkIds: [chk("DUP-01")],
      category: "Medical Consumables",
      findingClass: "likely-error",
      confidence: "high",
      affectedAmount: 165_000,
      route: "ask-the-hospital",
      mark: "will-ask",
      lineIds: [lid(1)],
    };
    expect(ok(ConsentedFinding, finding)).toBe(true);
    expect(ok(ConsentedFinding, { ...finding, explanation: "text" })).toBe(false);
  });

  it("CheckResult takes line shares in paise keyed by line ID and refuses a negative share", () => {
    const r = result("DUP-01", [line(1, 15_000), line(2, 15_000)], { shares: [0, 15_000] });
    expect(ok(CheckResult, r)).toBe(true);
    expect(ok(CheckResult, { ...r, lineShares: { [lid(1)]: -1 } })).toBe(false);
    expect(ok(CheckResult, { ...r, lineShares: { "not-a-line": 1 } })).toBe(false);
  });
});

describe("GrievanceTimeline step keys (CN-21, R-26)", () => {
  it("takes each of the six keys and refuses an insurer step", () => {
    expect(GRIEVANCE_STEP_KEYS).toHaveLength(6);
    for (const step of GRIEVANCE_STEP_KEYS)
      expect(ok(GrievanceTimeline, { step, days: 7 })).toBe(true);
    for (const step of ["insurer-grievance-cell", "insurance-ombudsman", "Hospital"]) {
      expect(ok(GrievanceTimeline, { step, days: 7 })).toBe(false);
    }
  });
});

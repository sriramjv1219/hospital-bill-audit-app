// The FindingBuilder (W1 steps 3 to 7; BR1 to BR4, BR6; R-25) (findings-report plan Step 14).
import { clearLogValueValidators, registerLogValueValidator } from "@/contracts/server/log/logger";
import type { CheckProfile } from "@/units/findings-report/model/catalogue";
import { validateBuildInput } from "@/units/findings-report/build/findingBuilder";
import { registerFindingsReportLabels } from "@/units/findings-report/telemetry/labels";
import { profileFor } from "@/units/findings-report/wording/profiles";
import { TEXT } from "@/units/findings-report/wording/labels";
import {
  billDetails,
  crn,
  did,
  lid,
  line,
  outcome,
  result,
  sid,
  snapshot,
} from "@/tests/fixtures/synthetic/findings-report/builders";
import { rs, type Scenario } from "@/tests/fixtures/synthetic/findings-report/scenarios";
import { captureLogs } from "@/tests/unit/contracts/harness/logCapture";
import { REPORT_ID, buildScenario } from "@/tests/unit/findings-report/build/runBuild";

beforeAll(() => {
  registerFindingsReportLabels();
  registerLogValueValidator("bill-analysis", "checkId", (v) => /^chk_[a-z]{2,3}-\d{2}$/.test(v));
});
afterAll(() => clearLogValueValidators());

const gloves = () => [
  line(1, rs(150), { descriptionAsRead: "GLOVES STERILE" }),
  line(2, rs(150), { descriptionAsRead: "GLOVES STERILE" }),
];

function scenarioOf(outcomes: Scenario["outcomes"], lines = gloves(), codes?: string[]): Scenario {
  return {
    name: "unit",
    details: billDetails(lines),
    outcomes,
    snapshot: snapshot(codes ?? outcomes.map((o) => o.checkId.slice(4).toUpperCase())),
    purpose: "full",
    timelines: [],
  };
}

function inputOf(s: Scenario) {
  return {
    sessionId: sid(1),
    reportId: REPORT_ID,
    revision: 1,
    run: {
      checkRunId: crn(1),
      purpose: s.purpose,
      ruleLibraryVersion: s.snapshot.ruleLibraryVersion,
    },
    outcomes: s.outcomes,
    snapshot: s.snapshot,
    details: s.details,
  };
}

describe("validateBuildInput (BR1.4)", () => {
  const base = () =>
    scenarioOf([outcome("DUP-01", [result("DUP-01", gloves(), { shares: [0, rs(150)] })])]);

  it("accepts a consistent input", () => {
    expect(validateBuildInput(inputOf(base())).ok).toBe(true);
  });

  it("refuses a run whose rule version is not the snapshot's", () => {
    const input = inputOf(base());
    const r = validateBuildInput({
      ...input,
      run: { ...input.run, ruleLibraryVersion: "9.2026-01-01" },
    });
    expect(!r.ok && r.error.code).toBe("VALIDATION_FAILED");
  });

  it("refuses a line that appears twice", () => {
    const input = inputOf(base());
    const lines = [...input.details.lines, input.details.lines[0]];
    const r = validateBuildInput({ ...input, details: { ...input.details, lines } });
    expect(!r.ok && r.error.code).toBe("VALIDATION_FAILED");
  });

  it("refuses a line on a bill not in the bill details", () => {
    const input = inputOf(base());
    const lines = [{ ...input.details.lines[0], billDocumentId: did(9) }, input.details.lines[1]];
    const r = validateBuildInput({ ...input, details: { ...input.details, lines } });
    expect(!r.ok && r.error.code).toBe("VALIDATION_FAILED");
  });

  it("refuses an outcome or a share naming a line not in the bill details", () => {
    const stray = line(7, rs(10));
    const named = inputOf(
      scenarioOf([outcome("DUP-01", [result("DUP-01", [stray], { shares: [rs(10)] })])]),
    );
    expect(validateBuildInput(named).ok).toBe(false);
    const shared = inputOf(
      scenarioOf([
        outcome("DUP-01", [
          { ...result("DUP-01", gloves(), { shares: [0, rs(150)] }), lineShares: { [lid(7)]: 1 } },
        ]),
      ]),
    );
    expect(validateBuildInput(shared).ok).toBe(false);
  });
});

describe("buildFindingsFrom", () => {
  it("withholds the finding of a check with no profile (BR1.3)", async () => {
    const s = scenarioOf([
      outcome("DUP-01", [result("DUP-01", gloves(), { shares: [0, rs(150)] })]),
    ]);
    const built = await buildScenario(s, { profiles: () => undefined });
    expect(built.findings).toHaveLength(0);
    expect(built.withheld[0]).toMatchObject({ reason: "missing-profile", fieldName: "profile" });
    expect(built.withheldShares).toEqual([
      expect.objectContaining({ lineId: lid(2), share: rs(150) }),
    ]);
    expect(built.checks[0].status).toBe("withheld");
  });

  it("withholds a charge finding that came with no line shares, and logs only labels (R-25)", async () => {
    const logs = captureLogs();
    try {
      const s = scenarioOf([
        outcome("DUP-01", [result("DUP-01", gloves(), { affectedAmount: rs(150) })]),
      ]);
      const built = await buildScenario(s);
      expect(built.withheld[0]).toMatchObject({
        reason: "missing-line-shares",
        affectedAmount: rs(150),
        unallocatedDifference: rs(150),
      });
      const event = logs.lines().find((l) => l.event === "finding-withheld")!;
      expect(Object.keys(event).sort()).toEqual(["checkId", "event", "fieldName", "level", "time"]);
      expect(logs.raw()).not.toContain("GLOVES");
    } finally {
      logs.stop();
    }
  });

  it("accepts a totals finding with no line shares and no lines (BR3.1)", async () => {
    const s = scenarioOf([outcome("CAL-03", [result("CAL-03", [], { affectedAmount: rs(90) })])]);
    const built = await buildScenario(s);
    expect(built.findings).toHaveLength(1);
    expect(built.findings[0]).toMatchObject({
      unallocatedDifference: rs(90),
      affectedAmount: rs(90),
    });
    expect(built.findings[0].references).toEqual([
      { source: "bill-arithmetic", version: "as-printed" },
    ]);
  });

  it("withholds a finding with no line and no document as missing evidence", async () => {
    const s = scenarioOf([
      outcome("CAL-03", [result("CAL-03", [], { affectedAmount: rs(90), documentRefs: [] })]),
    ]);
    const built = await buildScenario(s);
    expect(built.withheld[0]).toMatchObject({ reason: "missing-field", fieldName: "evidence" });
  });

  it("withholds a finding whose profile needs a fact the result lacks (BR1.3)", async () => {
    const profile: CheckProfile = { ...profileFor("chk_dup-01")!, factsUsed: ["days"] };
    const s = scenarioOf([
      outcome("DUP-01", [result("DUP-01", gloves(), { shares: [0, rs(150)] })]),
    ]);
    const built = await buildScenario(s, { profiles: () => profile });
    expect(built.withheld[0]).toMatchObject({ reason: "missing-fact", fieldName: "days" });
  });

  it("withholds a finding whose wording the guard refuses (BR12.5)", async () => {
    const base = profileFor("chk_dup-01")!;
    const profile: CheckProfile = { ...base, concern: ["This may be a scam."] };
    const s = scenarioOf([
      outcome("DUP-01", [result("DUP-01", gloves(), { shares: [0, rs(150)] })]),
    ]);
    const built = await buildScenario(s, { profiles: () => profile });
    expect(built.withheld[0]).toMatchObject({ reason: "wording-failed", fieldName: "wording" });
  });

  it("keeps a guidance result as an Explained finding with no money (BR4.3)", async () => {
    const s = scenarioOf([
      outcome("DUP-01", [result("DUP-01", gloves(), { kind: "guidance", shares: [0, rs(150)] })]),
    ]);
    const built = await buildScenario(s);
    expect(built.findings[0]).toMatchObject({
      kind: "guidance",
      findingClass: "explained",
      route: "explained-no-billing-concern",
    });
    expect(built.evidence.every((e) => e.share === 0)).toBe(true);
  });

  it("merges two results about the same item into one finding with the strongest class", async () => {
    const lines = gloves();
    const s = scenarioOf([
      outcome("DUP-01", [
        result("DUP-01", lines, {
          shares: [0, rs(100)],
          suggestedClass: "worth-asking",
          confidence: "low",
        }),
        result("DUP-01", lines, { shares: [0, rs(150)], confidence: "medium" }),
      ]),
    ]);
    const built = await buildScenario(s);
    expect(built.findings).toHaveLength(1);
    expect(built.findings[0]).toMatchObject({
      findingClass: "likely-error",
      confidence: "medium",
      affectedAmount: rs(150),
    });
    expect(built.findings[0].resultKeys).toHaveLength(2);
  });

  it("sets effort from the check's setting, medium when absent (BR9.2)", async () => {
    const s = scenarioOf([
      outcome("DUP-01", [result("DUP-01", gloves(), { shares: [0, rs(150)] })]),
    ]);
    expect((await buildScenario(s)).findings[0].effort).toBe("medium");
    const low = {
      ...s,
      snapshot: {
        ...s.snapshot,
        checks: [{ ...s.snapshot.checks[0], thresholds: { effort: "low" } }],
      },
    };
    expect((await buildScenario(low)).findings[0].effort).toBe("low");
  });

  it("adds the settling document's action and its letter (BR6.5, BR10.2)", async () => {
    const s = scenarioOf([
      outcome("DUP-01", [
        result("DUP-01", gloves(), { shares: [0, rs(150)], settlingDocument: "itemised-bill" }),
      ]),
    ]);
    const f = (await buildScenario(s)).findings[0];
    expect(f.letterKinds).toContain("itemised-bill-request");
    const last = f.followUpActions[f.followUpActions.length - 1];
    expect(last.ask.segments[0].text).toBe(TEXT.askForDocument(TEXT.documentName("itemised-bill")));
  });

  it("routes a finding settled by the family's own receipt to You can sort this out", async () => {
    const s = scenarioOf([
      outcome("CAL-06", [
        result("CAL-06", [], { affectedAmount: rs(500), settlingDocument: "payment-receipt" }),
      ]),
    ]);
    const f = (await buildScenario(s)).findings[0];
    expect(f.route).toBe("you-can-sort-this-out");
    expect(f.followUpActions.at(-1)!.whom).toBe("family");
  });

  it("puts the category where most of the money is (BR2.6)", async () => {
    const lines = [
      line(1, rs(100), { descriptionAsRead: "KIT", category: "Medical Consumables" }),
      line(2, rs(900), { descriptionAsRead: "KIT", category: "Pharmacy (drugs)" }),
    ];
    const s = scenarioOf(
      [outcome("DUP-01", [result("DUP-01", lines, { shares: [rs(50), rs(900)] })])],
      lines,
    );
    expect((await buildScenario(s)).findings[0].category).toBe("Pharmacy (drugs)");
  });

  it("gives the same findings for the same input, whatever the session's clock (BR1.7)", async () => {
    const s = scenarioOf([
      outcome("DUP-01", [result("DUP-01", gloves(), { shares: [0, rs(150)] })]),
    ]);
    const a = await buildScenario(s);
    const b = await buildScenario(s);
    expect(b.findings).toEqual(a.findings);
    expect(b.evidence).toEqual(a.evidence);
  });
});

// family-ui code generation Step 8 (CN-FU7): a finding outcome noted as also waiting.
describe("the waiting flag on a performed check (CN-FU7)", () => {
  it("is set when a finding outcome carries the awaiting-confirmation note", async () => {
    const s = scenarioOf([
      outcome("DUP-01", [result("DUP-01", gloves(), { shares: [0, rs(150)] })], {
        note: "awaiting-confirmation",
      }),
    ]);
    const built = await buildScenario(s);
    expect(built.checks[0]).toMatchObject({ status: "performed", awaitingConfirmation: true });
  });

  it("is not set for a finding without the note, nor for another note", async () => {
    const plain = await buildScenario(
      scenarioOf([outcome("DUP-01", [result("DUP-01", gloves(), { shares: [0, rs(150)] })])]),
    );
    expect(plain.checks[0].awaitingConfirmation).toBeUndefined();
    const other = await buildScenario(
      scenarioOf([
        outcome("DUP-01", [result("DUP-01", gloves(), { shares: [0, rs(150)] })], {
          note: "no-package",
        }),
      ]),
    );
    expect(other.checks[0].awaitingConfirmation).toBeUndefined();
  });

  it("is not set for a no-finding outcome carrying the note", async () => {
    const built = await buildScenario(
      scenarioOf([outcome("DUP-01", [], { note: "awaiting-confirmation" })]),
    );
    expect(built.checks[0]).toEqual({ checkId: "chk_dup-01", status: "performed" });
  });
});

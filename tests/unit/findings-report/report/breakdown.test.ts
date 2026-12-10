// The Bill Breakdown builder (BR5.1 to BR5.7; R-25, R-27) and its INTERNAL assertion
// (findings-report plan Step 14).
import type { LineId } from "@/contracts/types/ids";
import { LineIndex } from "@/units/findings-report/build/lineIndex";
import type { MoneyFinding } from "@/units/findings-report/build/money/money";
import type { WithheldFinding } from "@/units/findings-report/model/stored";
import { buildBreakdown } from "@/units/findings-report/report/breakdown";
import { profileFor } from "@/units/findings-report/wording/profiles";
import {
  billDetails,
  chk,
  did,
  line,
  lid,
  outcome,
  result,
  snapshot,
} from "@/tests/fixtures/synthetic/findings-report/builders";
import { rs } from "@/tests/fixtures/synthetic/findings-report/scenarios";
import { buildScenario } from "@/tests/unit/findings-report/build/runBuild";

const shown = (
  findingClass: MoneyFinding["findingClass"],
  pairs: [LineId, number][],
  unallocated = 0,
  confidence: MoneyFinding["confidence"] = "high",
): MoneyFinding => ({ findingClass, confidence, shares: new Map(pairs), unallocated });

const withheld = (lines: LineId[], affected: number, unallocated = 0): WithheldFinding => ({
  checkId: chk("DUP-01"),
  groupKey: `withheld|${lines.join(",")}|${affected}`,
  reason: "missing-line-shares",
  fieldName: "lineShares",
  affectedAmount: affected,
  unallocatedDifference: unallocated,
  lineIds: lines,
});

const sum = (b: {
  likelyErrors: number;
  worthAsking: number;
  explained?: number;
  notAssessed: number;
}) => b.likelyErrors + b.worthAsking + (b.explained ?? 0) + b.notAssessed;

describe("buildBreakdown", () => {
  it("adds up to the bill total with nothing flagged and reassures", () => {
    const index = new LineIndex(billDetails([line(1, rs(1000)), line(2, rs(500))]));
    const b = buildBreakdown([], [], [], index);
    expect(b.ok && b.value).toMatchObject({ explained: rs(1500), notAssessed: 0, reassure: true });
  });

  it("R-25: a withheld finding with no line shares spreads over its lines in order", () => {
    const index = new LineIndex(
      billDetails([line(1, rs(100)), line(2, rs(100)), line(3, rs(800))]),
    );
    const b = buildBreakdown([], [withheld([lid(1), lid(2)], rs(150))], [], index);
    expect(b.ok).toBe(true);
    if (!b.ok) return;
    expect(b.value).toMatchObject({ notAssessed: rs(150), explained: rs(850), reassure: false });
    expect(sum(b.value)).toBe(rs(1000));
  });

  it("R-25: a withheld totals finding goes under Could not be assessed, capped at the gap", () => {
    const index = new LineIndex(
      billDetails([line(1, rs(900))], { billTotal: rs(1000), unassessedAmount: 0 }),
    );
    const b = buildBreakdown([], [withheld([], rs(300), rs(300))], [], index);
    expect(b.ok).toBe(true);
    if (!b.ok) return;
    // Gap ₹100: only ₹100 of the ₹300 can be the total's difference.
    expect(b.value).toMatchObject({ notAssessed: rs(100), explained: rs(900) });
    expect(sum(b.value)).toBe(rs(1000));
  });

  it("R-25 end to end: a withheld no-share finding and a withheld totals finding still add up", async () => {
    const lines = [
      line(1, rs(150), { descriptionAsRead: "GLOVES" }),
      line(2, rs(150), { descriptionAsRead: "GLOVES" }),
      line(3, rs(700)),
    ];
    const details = billDetails(lines, { billTotal: rs(1200) });
    const outcomes = [
      outcome("DUP-01", [result("DUP-01", lines.slice(0, 2), { affectedAmount: rs(150) })]),
      outcome("CAL-03", [result("CAL-03", [], { affectedAmount: rs(200) })]),
    ];
    const built = await buildScenario(
      {
        name: "R-25",
        details,
        outcomes,
        snapshot: snapshot(["DUP-01", "CAL-03"]),
        purpose: "full",
        timelines: [],
      },
      { profiles: (id) => (id === "chk_cal-03" ? undefined : profileFor(id)) },
    );
    expect(built.withheld.map((w) => w.reason).sort()).toEqual([
      "missing-line-shares",
      "missing-profile",
    ]);
    const b = buildBreakdown([], built.withheld, built.withheldShares, built.index);
    expect(b.ok).toBe(true);
    if (!b.ok) return;
    // ₹150 on the glove lines plus ₹200 of the ₹200 gap.
    expect(b.value.notAssessed).toBe(rs(350));
    expect(sum(b.value)).toBe(rs(1200));
  });

  it("counts withheld money already on a shown finding's line once (BR5.2)", () => {
    const index = new LineIndex(billDetails([line(1, rs(1000))]));
    const b = buildBreakdown(
      [shown("likely-error", [[lid(1), rs(400)]])],
      [withheld([lid(1)], rs(600))],
      [],
      index,
    );
    expect(b.ok && b.value).toMatchObject({
      likelyErrors: rs(400),
      notAssessed: rs(200),
      explained: rs(400),
    });
  });

  it("BR5.7 (R-27, AC4.11.2 as refined): no total read gives three parts", () => {
    const details = { ...billDetails([line(1, rs(1000))]), unassessedAmount: rs(50) };
    delete details.billTotal;
    const index = new LineIndex(details);
    const b = buildBreakdown([shown("worth-asking", [[lid(1), rs(100)]], rs(20))], [], [], index);
    expect(b.ok && b.value).toEqual({
      totalRead: false,
      likelyErrors: 0,
      worthAsking: rs(120),
      notAssessed: rs(50),
      reassure: false,
      creditNote: false,
    });
  });

  it("counts a low-confidence Likely error under Worth asking (AC4.11.6)", () => {
    const index = new LineIndex(billDetails([line(1, rs(1000))]));
    const b = buildBreakdown([shown("likely-error", [[lid(1), rs(800)]], 0, "low")], [], [], index);
    expect(b.ok && b.value).toMatchObject({ likelyErrors: 0, worthAsking: rs(800) });
  });

  it("BR5.4: a credit shortfall comes off Worth asking first and adds the credit note", () => {
    const index = new LineIndex(
      billDetails([line(1, rs(1000)), line(2, rs(-600), { lineKind: "reversal" })], {
        billTotal: rs(400),
      }),
    );
    const b = buildBreakdown(
      [shown("likely-error", [[lid(1), rs(300)]]), shown("worth-asking", [[lid(1), rs(500)]])],
      [],
      [],
      index,
    );
    expect(b.ok).toBe(true);
    if (!b.ok) return;
    // Explained would be ₹400 - ₹500 = -₹100: ₹100 comes off Worth asking.
    expect(b.value).toMatchObject({
      likelyErrors: rs(300),
      worthAsking: rs(100),
      explained: 0,
      creditNote: true,
    });
    expect(sum(b.value)).toBe(rs(400));
  });

  it("a printed total below its lines lowers Explained", () => {
    const index = new LineIndex(billDetails([line(1, rs(1000))], { billTotal: rs(900) }));
    const b = buildBreakdown([shown("likely-error", [[lid(1), rs(100)]])], [], [], index);
    expect(b.ok && b.value).toMatchObject({ likelyErrors: rs(100), explained: rs(800) });
  });

  it("returns INTERNAL when line money is above the read lines", () => {
    const index = new LineIndex(billDetails([line(1, rs(10))], { billTotal: rs(10) }));
    const b = buildBreakdown([shown("likely-error", [[lid(1), rs(50)]])], [], [], index);
    expect(b.ok).toBe(false);
    if (!b.ok) expect(b.error.code).toBe("INTERNAL");
  });

  describe("a checked bill outside the case total (code review R-03; BR5.3)", () => {
    /** Bill 4521 is in the case total (₹1,000); interim bill 4400 was checked but is not (₹1,500). */
    function twoBills(extra: Parameters<typeof billDetails>[1] = {}) {
      const base = billDetails([
        line(1, rs(1000)),
        line(2, rs(1500), { billDocumentId: did(2), lineKey: "bill-4400:1" }),
      ]);
      return new LineIndex({
        ...base,
        billTotal: rs(1000),
        balanceDue: rs(1000),
        billDocuments: [
          ...base.billDocuments,
          {
            billDocumentId: did(2),
            billKey: "4400",
            kind: "interim-bill",
            billNumber: "4400",
            billDate: "2026-03-10",
            inCaseTotal: false,
          },
        ],
        ...extra,
      });
    }

    it("keeps a flagged line on that bill out of the parts, so Explained is not understated", () => {
      const index = twoBills();
      const b = buildBreakdown([shown("likely-error", [[lid(2), rs(600)]])], [], [], index);
      expect(b.ok && b.value).toMatchObject({
        likelyErrors: 0,
        worthAsking: 0,
        explained: rs(1000),
        notAssessed: 0,
        creditNote: false,
      });
      if (b.ok) expect(sum(b.value)).toBe(rs(1000));
    });

    it("gives no credit note for money that was never in the bill total", () => {
      const index = twoBills();
      // ₹1,500 flagged on the interim bill: counted, it would drive Explained below zero.
      const b = buildBreakdown([shown("worth-asking", [[lid(2), rs(1500)]])], [], [], index);
      expect(b.ok && b.value).toMatchObject({ worthAsking: 0, explained: rs(1000) });
      expect(b.ok && b.value.creditNote).toBe(false);
    });

    it("still counts the case-total bill's flagged line, and a withheld one on the other bill is left out", () => {
      const index = twoBills();
      const b = buildBreakdown(
        [shown("likely-error", [[lid(1), rs(200)]]), shown("worth-asking", [[lid(2), rs(300)]])],
        [withheld([lid(2)], rs(400))],
        [],
        index,
      );
      expect(b.ok && b.value).toMatchObject({
        likelyErrors: rs(200),
        worthAsking: 0,
        explained: rs(800),
        notAssessed: 0,
      });
      if (b.ok) expect(sum(b.value)).toBe(rs(1000));
    });

    it("leaves that bill's flagged money out of the three parts when no total was read (BR5.7)", () => {
      const index = twoBills();
      const details = { ...index.details };
      delete details.billTotal;
      const b = buildBreakdown(
        [shown("likely-error", [[lid(1), rs(100)]]), shown("likely-error", [[lid(2), rs(700)]])],
        [],
        [],
        new LineIndex(details),
      );
      expect(b.ok && b.value).toMatchObject({ totalRead: false, likelyErrors: rs(100) });
    });
  });

  it("returns INTERNAL when a credit shortfall cannot be balanced", () => {
    const index = new LineIndex(billDetails([line(1, rs(100))], { billTotal: 0 }));
    const b = buildBreakdown(
      [],
      [],
      [],
      new LineIndex({ ...index.details, unassessedAmount: rs(500) }),
    );
    expect(b.ok).toBe(false);
    if (!b.ok) expect(b.error.code).toBe("INTERNAL");
  });
});

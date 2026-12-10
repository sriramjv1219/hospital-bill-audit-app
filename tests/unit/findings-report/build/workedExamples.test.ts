// The worked examples of functional-spec section 11, to the paisa (findings-report plan Step 14).
import { reconcileLines } from "@/units/findings-report/build/money/money";
import { lid } from "@/tests/fixtures/synthetic/findings-report/builders";
import {
  breakdownExample,
  countedOnceDuplicateFirst,
  countedOncePriceFirst,
  rs,
  s1Gloves,
  s2DrugDays,
} from "@/tests/fixtures/synthetic/findings-report/scenarios";
import { runScenario } from "@/tests/unit/findings-report/build/runBuild";

describe("placing money on lines (BR3.1)", () => {
  it("puts ₹0 on the first glove line and ₹150 on each of the 11 repeats, ₹1,650 in all", async () => {
    const { built } = await runScenario(s1Gloves());
    const shares = built.evidence.map((e) => e.share);
    expect(shares).toEqual([0, ...Array.from({ length: 11 }, () => rs(150))]);
    expect(shares.reduce((a, b) => a + b, 0)).toBe(rs(1650));
  });

  it("gives each drug day its own overcharge, and no share above its line", async () => {
    const s = s2DrugDays();
    const { built } = await runScenario(s);
    for (const e of built.evidence) {
      const net = s.details.lines.find((l) => l.lineId === e.lineId)!.netAmount;
      expect(e.share).toBeLessThanOrEqual(net);
    }
    expect(built.evidence.map((e) => e.share)).toEqual([rs(200), rs(200), rs(400)]);
  });
});

describe("one rupee counted once (BR3.3)", () => {
  it("a ₹2,000 duplicate before a ₹300 price share: ₹2,000 Likely error, ₹0 Worth asking", async () => {
    const { head } = await runScenario(countedOnceDuplicateFirst());
    expect(head.breakdown.likelyErrors).toBe(rs(2000));
    expect(head.breakdown.worthAsking).toBe(0);
    expect(head.reconciledTotal).toBe(rs(2000));
  });

  it("a ₹300 price share before a ₹2,000 stay share: ₹300 Likely error, ₹1,700 Worth asking", async () => {
    const { built, head } = await runScenario(countedOncePriceFirst());
    expect(built.findings).toHaveLength(2);
    expect(head.breakdown.likelyErrors).toBe(rs(300));
    expect(head.breakdown.worthAsking).toBe(rs(1700));
    expect(head.reconciledTotal).toBe(rs(2000));
  });

  it("reconciles the same two cases directly", () => {
    const line = lid(1);
    const shares = (n: number) => new Map([[line, n]]);
    const first = reconcileLines([
      {
        findingClass: "worth-asking",
        confidence: "medium",
        shares: shares(rs(300)),
        unallocated: 0,
      },
      {
        findingClass: "likely-error",
        confidence: "high",
        shares: shares(rs(2000)),
        unallocated: 0,
      },
    ]);
    expect(first.byClass).toEqual({ "likely-error": rs(2000), "worth-asking": 0 });
    const second = reconcileLines([
      {
        findingClass: "worth-asking",
        confidence: "medium",
        shares: shares(rs(2000)),
        unallocated: 0,
      },
      { findingClass: "likely-error", confidence: "high", shares: shares(rs(300)), unallocated: 0 },
    ]);
    expect(second.byClass).toEqual({ "likely-error": rs(300), "worth-asking": rs(1700) });
    expect(second.total).toBe(rs(2000));
  });
});

describe("the Bill Breakdown (BR5)", () => {
  it("splits ₹1,00,000 into ₹5,700, ₹3,100, ₹87,200 and ₹4,000", async () => {
    const { head } = await runScenario(breakdownExample());
    expect(head.breakdown).toEqual({
      totalRead: true,
      billTotal: rs(100_000),
      likelyErrors: rs(5700),
      worthAsking: rs(3100),
      explained: rs(87_200),
      notAssessed: rs(4000),
      reassure: false,
      creditNote: false,
    });
  });

  it("puts a printed total ₹1,000 above its lines under Likely errors, once", async () => {
    const { head } = await runScenario(breakdownExample({ totalAbove: true }));
    expect(head.breakdown).toMatchObject({
      likelyErrors: rs(6700),
      worthAsking: rs(3100),
      notAssessed: rs(4000),
      explained: rs(86_200),
    });
    expect(head.reconciledTotal).toBe(rs(9800));
  });

  it("moves a withheld ₹500 Worth asking finding under Could not be assessed (BR5.2; R-27)", async () => {
    const { built, head, content } = await runScenario(
      breakdownExample({ withholdReference: true }),
    );
    expect(built.withheld).toHaveLength(1);
    expect(head.breakdown).toMatchObject({
      likelyErrors: rs(5700),
      worthAsking: rs(2600),
      notAssessed: rs(4500),
      explained: rs(87_200),
    });
    const wrong = content.checks.notRun.find((g) => g.reason === "something-went-wrong")!;
    expect(wrong.checks.map((c) => c.checkIdText)).toEqual(["chk_rx-02"]);
    expect(content.checks.performed.join(" ")).not.toContain("chk_rx-02");
  });

  it("shows the parts as rupee rows that read the same as the numbers", async () => {
    const { content } = await runScenario(breakdownExample());
    expect(content.billBreakdown.rows.map((r) => [r.part, r.amountText])).toEqual([
      ["likely-errors", "₹5,700"],
      ["worth-asking", "₹3,100"],
      ["explained", "₹87,200"],
      ["not-assessed", "₹4,000"],
    ]);
  });
});

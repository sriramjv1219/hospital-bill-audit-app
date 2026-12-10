// Grouping, money on lines, classing and routing (BR2, BR3.1, BR4, BR6, BR9.2) (plan Step 14).
import type { CheckId } from "@/contracts/types/ids";
import {
  classRank,
  compareFindings,
  confidenceRank,
  isFolded,
  mergedClass,
} from "@/units/findings-report/build/classing/classing";
import {
  candidateOf,
  descriptionKey,
  group,
  groupKeyOf,
} from "@/units/findings-report/build/grouping/grouping";
import { LineIndex } from "@/units/findings-report/build/lineIndex";
import { moneyClass, sharesOf } from "@/units/findings-report/build/money/money";
import { defaultReferenceSource } from "@/units/findings-report/build/routing/checkTraits";
import {
  effortOf,
  lettersForDocument,
  routeOf,
} from "@/units/findings-report/build/routing/routing";
import type { GroupedFinding } from "@/units/findings-report/build/types";
import {
  billDetails,
  chk,
  lid,
  line,
  result,
  snapshot,
} from "@/tests/fixtures/synthetic/findings-report/builders";
import { rs } from "@/tests/fixtures/synthetic/findings-report/scenarios";

const lines = [
  line(1, rs(500), { descriptionAsRead: "Gloves, Sterile 7.5" }),
  line(2, rs(500), { descriptionAsRead: "GLOVES STERILE 7.5" }),
  line(3, rs(-200), { descriptionAsRead: "REVERSAL", lineKind: "reversal" }),
];
const index = new LineIndex(billDetails(lines));

describe("grouping (BR2.1 to BR2.3)", () => {
  it("keys an item by its description without case, spaces or punctuation", () => {
    expect(descriptionKey("Gloves, Sterile 7.5")).toBe(descriptionKey("GLOVES STERILE 7.5"));
    expect(descriptionKey("--")).toBe("");
  });

  it("builds the group key from check, bill and item, preferring a reference item key", () => {
    const r = result("RX-02", [lines[0]], {
      shares: [1],
      reference: { list: "nppa-ceiling", version: "2026-11", itemKey: "PCM-1" },
    });
    expect(groupKeyOf(chk("RX-02"), r, index)).toBe("chk_rx-02|4521|PCM-1");
    const plain = result("DUP-01", [lines[1]], { shares: [1] });
    expect(groupKeyOf(chk("DUP-01"), plain, index)).toBe("chk_dup-01|4521|glovessterile75");
  });

  it("falls back to the result key when there is no line or no item", () => {
    const none = result("CAL-03", [], { affectedAmount: 5 });
    expect(groupKeyOf(chk("CAL-03"), none, index)).toBe(`chk_cal-03|result|${none.resultKey}`);
    const blank = new LineIndex(billDetails([line(1, 10, { descriptionAsRead: "**" })]));
    const r = result("DUP-01", [blank.details.lines[0]], { shares: [1] });
    expect(groupKeyOf(chk("DUP-01"), r, blank)).toBe(`chk_dup-01|result|${r.resultKey}`);
  });

  it("merges by key with each line's largest share and the unallocated money added", () => {
    const a = candidateOf(
      chk("DUP-01"),
      result("DUP-01", [lines[0], lines[1]], { shares: [0, rs(300)] }),
      index,
    );
    const b = candidateOf(
      chk("DUP-01"),
      result("DUP-01", [lines[1]], { shares: [rs(500)] }),
      index,
    );
    const [g] = group([a, b], index);
    expect(g.shares.get(lid(2))).toBe(rs(500));
    expect(g.affectedAmount).toBe(rs(500));
    expect(g.lineIds).toEqual([lid(1), lid(2)]);
  });

  it("takes the strongest class and the lowest confidence within it (BR2.3)", () => {
    expect(
      mergedClass([
        { findingClass: "worth-asking", confidence: "low" },
        { findingClass: "likely-error", confidence: "high" },
        { findingClass: "likely-error", confidence: "medium" },
      ]),
    ).toEqual({ findingClass: "likely-error", confidence: "medium" });
  });
});

describe("money on lines (BR3.1)", () => {
  it("caps a share at its line's net amount and puts the excess in the unallocated part", () => {
    const r = result("DUP-01", [lines[0]], { shares: [rs(800)] });
    const { shares, unallocated } = sharesOf(r, [lid(1)], index);
    expect(shares.get(lid(1))).toBe(rs(500));
    expect(unallocated).toBe(rs(300));
  });

  it("gives a credit line a share of ₹0", () => {
    const r = result("DUP-01", [lines[2]], { shares: [rs(100)] });
    expect(sharesOf(r, [lid(3)], index).shares.get(lid(3))).toBe(0);
  });

  it("cuts back shares that pass the result's amount, from the last line", () => {
    const r = {
      ...result("DUP-01", [lines[0], lines[1]], { shares: [rs(400), rs(400)] }),
      affectedAmount: rs(500),
    };
    const { shares, unallocated } = sharesOf(r, [lid(1), lid(2)], index);
    expect([shares.get(lid(1)), shares.get(lid(2))]).toEqual([rs(400), rs(100)]);
    expect(unallocated).toBe(0);
  });

  it("gives a guidance result ₹0 on every line", () => {
    const r = result("DUP-01", [lines[0]], { shares: [rs(100)], kind: "guidance" });
    expect(sharesOf(r, [lid(1)], index)).toEqual({
      shares: new Map([[lid(1), 0]]),
      unallocated: 0,
    });
  });

  it("counts a low-confidence Likely error as Worth asking", () => {
    expect(moneyClass("likely-error", "low")).toBe("worth-asking");
    expect(moneyClass("likely-error", "medium")).toBe("likely-error");
    expect(moneyClass("explained", "low")).toBe("explained");
  });
});

describe("classing (BR4.1, BR4.4)", () => {
  it("orders class, then the larger amount, then plain name, then ID", () => {
    const f = (
      findingClass: "likely-error" | "worth-asking",
      amount: number,
      name: string,
      id: string,
    ) => ({
      findingClass,
      affectedAmount: amount,
      plainName: name,
      findingId: id,
    });
    const sorted = [
      f("worth-asking", 900, "A", "1"),
      f("likely-error", 100, "B", "2"),
      f("likely-error", 100, "A", "4"),
      f("likely-error", 100, "A", "3"),
      f("likely-error", 300, "Z", "5"),
    ].sort(compareFindings);
    expect(sorted.map((x) => x.findingId)).toEqual(["5", "3", "4", "2", "1"]);
  });

  it("ranks classes and confidences and folds only low confidence", () => {
    expect([classRank("likely-error"), classRank("worth-asking"), classRank("explained")]).toEqual([
      0, 1, 2,
    ]);
    expect(confidenceRank("low")).toBeGreaterThan(confidenceRank("high"));
    expect([isFolded("low"), isFolded("medium")]).toEqual([true, false]);
  });
});

describe("routing (BR6.1 to BR6.5, BR9.2)", () => {
  const finding = (checkId: string, extra: Partial<GroupedFinding> = {}): GroupedFinding => ({
    ...candidateOf(checkId as CheckId, result("DUP-01", [lines[0]], { shares: [rs(100)] }), index),
    resultKeys: ["k"],
    references: [],
    affectedAmount: rs(100),
    ...extra,
  });
  const labelling = { complexCategories: ["ICU/HDU"], medicalNecessityIsComplex: true };

  it("asks the hospital by default", () => {
    expect(routeOf(finding("chk_dup-01"), "Other", labelling)).toEqual({
      route: "ask-the-hospital",
      complexLabel: false,
    });
  });

  it("makes a sensitive category, a necessity check or a large amount Complex", () => {
    expect(routeOf(finding("chk_dup-01"), "ICU/HDU", labelling).complexLabel).toBe(true);
    expect(routeOf(finding("chk_cln-01"), "Other", labelling).complexLabel).toBe(true);
    expect(
      routeOf(finding("chk_cln-01"), "Other", { ...labelling, medicalNecessityIsComplex: false })
        .complexLabel,
    ).toBe(false);
    expect(
      routeOf(finding("chk_dup-01"), "Other", { ...labelling, complexValueThreshold: rs(100) })
        .complexLabel,
    ).toBe(true);
  });

  it("keeps a price breach with the billing desk in a sensitive category", () => {
    expect(routeOf(finding("chk_imp-02"), "ICU/HDU", labelling).route).toBe("ask-the-hospital");
  });

  it("routes guidance to Explained and the family's own document to the family", () => {
    expect(routeOf(finding("chk_dup-01", { kind: "guidance" }), "Other", labelling).route).toBe(
      "explained-no-billing-concern",
    );
    expect(
      routeOf(finding("chk_dup-01", { whoToAsk: "you-can-sort-this-out" }), "Other", labelling)
        .route,
    ).toBe("you-can-sort-this-out");
  });

  it("reads effort from the check's setting and maps settling documents to letters", () => {
    const snap = snapshot(["DUP-01"]);
    snap.checks[0].thresholds = { effort: "high" };
    expect(effortOf("chk_dup-01", snap)).toBe("high");
    expect(effortOf("chk_cal-01", snap)).toBe("medium");
    expect(lettersForDocument("implant-invoice")).toEqual(["implant-package-request"]);
    expect(lettersForDocument("package-letter-or-estimate")).toEqual(["implant-package-request"]);
    expect(lettersForDocument("discharge-summary")).toEqual([]);
    expect(defaultReferenceSource("chk_doc-03")).toBe("hospital-document");
    expect(defaultReferenceSource("chk_cal-01")).toBe("bill-arithmetic");
  });
});

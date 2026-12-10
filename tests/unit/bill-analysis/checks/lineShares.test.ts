// findings-report plan Step 12: bill-analysis `lineShares` (C10, CN-20; BR3.1; Functional Design
// R-11). One synthetic scenario per result type; each result's affected amount equals its shares
// plus its unallocated difference, to the paisa, and a share above its line's net is capped.
// Synthetic bills only.
import type { CheckResult } from "@/contracts/types/shapes";
import type { BillLine, BillModel } from "@/units/bill-analysis/model/billModel";
import { lineSharesOf } from "@/units/bill-analysis/checks/context";
import { finalBill, modelOf, outcomeOf, run, type LineSpec } from "./factory";

/** Each share by the line's position in the model (0-based), for readable assertions. */
function sharesByIndex(model: BillModel, result: CheckResult): Record<number, number> {
  const out: Record<number, number> = {};
  for (const [lineId, share] of Object.entries(result.lineShares ?? {})) {
    out[model.lines.findIndex((l) => l.lineId === lineId)] = share as number;
  }
  return out;
}

/** The finding's money: shares plus the unallocated difference equal the affected amount. */
function money(result: CheckResult) {
  const shared = Object.values(result.lineShares ?? {}).reduce<number>(
    (s, v) => s + (v as number),
    0,
  );
  return { shared, unallocated: result.affectedAmount - shared };
}

/** Every share is between ₹0 and its line's net, and the shares never pass the affected amount. */
function expectBounded(model: BillModel, result: CheckResult) {
  const net = new Map(model.lines.map((l) => [l.lineId, l.netAmount.value ?? 0]));
  for (const [lineId, share] of Object.entries(result.lineShares ?? {})) {
    expect(share).toBeGreaterThanOrEqual(0);
    expect(share).toBeLessThanOrEqual(Math.max(0, net.get(lineId as never) ?? 0));
  }
  const { shared, unallocated } = money(result);
  expect(shared + unallocated).toBe(result.affectedAmount);
  expect(unallocated).toBeGreaterThanOrEqual(0);
}

const room = (extra: Partial<LineSpec> = {}): LineSpec => ({
  description: "Room charges general ward",
  category: "Room & Boarding",
  date: "2026-11-02",
  qty: 1,
  rate: 250_000,
  net: 250_000,
  ...extra,
});

const tablet = (extra: Partial<LineSpec> = {}): LineSpec => ({
  description: "Paracetamol 500 mg tablet",
  category: "Pharmacy (drugs)",
  entry: "drug-paracetamol-500-tab",
  drug: { genericName: "paracetamol", strength: "500 mg", dosageForm: "tablet", packSize: 10 },
  unit: "tab",
  qty: 10,
  rate: 200,
  net: 2_000,
  batch: "SYN-B1",
  mrp: 200,
  ...extra,
});

describe("line shares per result type (BR3.1; CN-20)", () => {
  it("DUP: the first line carries ₹0 and each repeat its own net", () => {
    const model = modelOf({ docs: [finalBill([room(), room(), room()])] });
    const [result] = outcomeOf(model, "DUP-01").results;
    expect(sharesByIndex(model, result)).toEqual({ 0: 0, 1: 250_000, 2: 250_000 });
    expect(money(result)).toEqual({ shared: 500_000, unallocated: 0 });
    expectBounded(model, result);
  });

  it("price check: each line its own overcharge above the lowest rate (RX-03)", () => {
    const model = modelOf({
      docs: [finalBill([tablet(), tablet({ rate: 250, qty: 4, net: 1_000 })])],
    });
    const [result] = outcomeOf(model, "RX-03").results;
    expect(result.affectedAmount).toBe(200);
    expect(sharesByIndex(model, result)).toEqual({ 0: 0, 1: 200 });
    expect(money(result).unallocated).toBe(0);
  });

  it("CAL-01: the named line carries the difference", () => {
    const model = modelOf({
      docs: [finalBill([{ description: "Room", qty: 3, rate: 250_000, net: 800_000 }])],
    });
    const [result] = outcomeOf(model, "CAL-01").results;
    expect(sharesByIndex(model, result)).toEqual({ 0: 50_000 });
    expect(money(result)).toEqual({ shared: 50_000, unallocated: 0 });
  });

  it("CAL-02: a section subtotal difference has no shares; it is all unallocated (R-11)", () => {
    const doc = finalBill(
      [
        { description: "Synthetic tablet", section: "Pharmacy", net: 2_000 },
        { description: "Synthetic syrup", section: "Pharmacy", net: 22_000 },
      ],
      { subtotals: [{ section: "Pharmacy", amount: 30_000 }] },
    );
    const model = modelOf({ docs: [doc] });
    const [result] = outcomeOf(model, "CAL-02").results;
    expect(result.lineShares).toBeUndefined();
    expect(money(result)).toEqual({ shared: 0, unallocated: 6_000 });
  });

  it("CAL-03: a bill-total difference has no shares; it is all unallocated (R-11)", () => {
    const lines: LineSpec[] = [
      { description: "Room", gross: 500_000, net: 480_000 },
      { description: "Consultation", net: 120_000 },
    ];
    const model = modelOf({ docs: [finalBill(lines, { grossTotal: 650_000 })] });
    const [result] = outcomeOf(model, "CAL-03").results;
    expect(result.lineShares).toBeUndefined();
    expect(money(result)).toEqual({ shared: 0, unallocated: 30_000 });
  });

  it("CAL-04: line discounts spread over the named lines, each up to its net", () => {
    const doc = finalBill(
      [
        { net: 9_000, gross: 10_000, discount: 1_000 },
        { net: 9_000, gross: 10_000, discount: 1_000 },
      ],
      { discounts: 5_000 },
    );
    const model = modelOf({ docs: [doc] });
    const [result] = outcomeOf(model, "CAL-04").results;
    expect(result.affectedAmount).toBe(3_000);
    expect(sharesByIndex(model, result)).toEqual({ 0: 3_000, 1: 0 });
    expectBounded(model, result);
  });

  it("CAL-04 stated rate, CAL-06 and CAL-07 name no line: no shares, all unallocated", () => {
    const rate = modelOf({
      docs: [
        finalBill([{ net: 1 }], { grossTotal: 1_000_000, discounts: 50_000, discountRate: 10 }),
      ],
    });
    const [r4] = outcomeOf(rate, "CAL-04").results;
    expect(r4.lineShares).toBeUndefined();
    const balance = modelOf({
      docs: [
        finalBill([{ net: 1 }], {
          netTotal: 1_000_000,
          advances: 300_000,
          patientPayable: 800_000,
        }),
      ],
    });
    const [r7] = outcomeOf(balance, "CAL-07").results;
    expect(r7.lineShares).toBeUndefined();
    expect(money(r7)).toEqual({ shared: 0, unallocated: 100_000 });
    const credits = modelOf({
      docs: [finalBill([{ net: 1 }], { advances: 1_000_000 }, { billDate: "2026-11-04" })],
      receipts: [
        { amount: 1_000_000, date: "2026-11-01" },
        { amount: 2_000_000, date: "2026-11-02" },
      ],
    });
    const [r6] = outcomeOf(credits, "CAL-06").results;
    expect(r6.lineShares).toBeUndefined();
    expect(money(r6).unallocated).toBe(r6.affectedAmount);
  });

  it("PKG-01: the package line carries the amount above the package price", () => {
    const model = modelOf({
      terms: { priceKind: "fixed", price: 15_000_000 },
      docs: [
        finalBill([{ description: "Appendectomy package", category: "Package", net: 16_000_000 }]),
      ],
    });
    const [result] = outcomeOf(model, "PKG-01").results;
    expect(sharesByIndex(model, result)).toEqual({ 0: 1_000_000 });
    expect(money(result).unallocated).toBe(0);
  });

  it("every result of a mixed bill keeps its shares within bounds", () => {
    const model = modelOf({
      docs: [
        finalBill([room(), room(), tablet(), tablet({ rate: 250, qty: 4, net: 1_000 })], {
          grossTotal: 9_999_999,
        }),
      ],
    });
    const results = run(model).all.flatMap((o) => o.results);
    expect(results.length).toBeGreaterThan(1);
    for (const r of results) expectBounded(model, r);
  });
});

describe("lineSharesOf (R-11: a share above net is capped)", () => {
  const model = modelOf({
    docs: [finalBill([{ net: 100 }, { net: 300 }, { net: -50, kind: "reversal" }])],
  });
  const [a, b, credit] = model.lines as BillLine[];

  it("caps a share above its line's net and leaves the excess unallocated", () => {
    expect(lineSharesOf([a], BigInt(500), [[a, BigInt(500)]])).toEqual({ [a.lineId]: 100 });
  });

  it("never lets the shares pass the affected amount", () => {
    expect(
      lineSharesOf([a, b], BigInt(250), [
        [a, BigInt(100)],
        [b, BigInt(300)],
      ]),
    ).toEqual({ [a.lineId]: 100, [b.lineId]: 150 });
  });

  it("gives ₹0 to a negative share or a credit line, and ignores a line not in the result or seen twice", () => {
    expect(
      lineSharesOf([a, credit], BigInt(100), [
        [a, BigInt(-5)],
        [credit, BigInt(50)],
        [b, BigInt(100)],
        [a, BigInt(100)],
      ]),
    ).toEqual({ [a.lineId]: 0, [credit.lineId]: 0 });
  });

  it("spreads the amount in line order by default, and gives none for 'none' or no lines", () => {
    expect(lineSharesOf([a, b], BigInt(250), undefined)).toEqual({
      [a.lineId]: 100,
      [b.lineId]: 150,
    });
    expect(lineSharesOf([a, b], BigInt(250), "none")).toBeUndefined();
    expect(lineSharesOf([], BigInt(250), undefined)).toBeUndefined();
  });
});

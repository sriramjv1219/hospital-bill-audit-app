// Step 25: the calculation checks CAL-01 to CAL-07 (BR7.1 to BR7.6; BR6.5, BR6.8, BR3.8). Both
// sides of the calculation tolerance (100 paise), every could-not-run input, and the waiting rule
// for values to confirm. Synthetic bills only.
import { finalBill, modelOf, outcomeOf, summary, type LineSpec } from "./factory";

const roomLine = (extra: Partial<LineSpec> = {}): LineSpec => ({
  description: "Room charges general ward",
  category: "Room & Boarding",
  qty: 3,
  rate: 250_000,
  net: 750_000,
  ...extra,
});

describe("CAL-01 line amount (BR7.1)", () => {
  it("finds no difference on a correct line and a Likely error on a wrong one (AC4.1.1)", () => {
    expect(summary(outcomeOf(modelOf({ docs: [finalBill([roomLine()])] }), "CAL-01"))).toBe(
      "no-finding",
    );
    const wrong = outcomeOf(modelOf({ docs: [finalBill([roomLine({ net: 800_000 })])] }), "CAL-01");
    expect(summary(wrong)).toBe("finding:1");
    expect(wrong.results[0]).toMatchObject({
      suggestedClass: "likely-error",
      confidence: "high",
      whoToAsk: "ask-the-hospital",
      billed: 800_000,
      expected: 750_000,
      difference: 50_000,
      affectedAmount: 50_000,
    });
    expect(wrong.results[0].lineRefs).toHaveLength(1);
  });

  it("is silent at exactly the tolerance and reports one paisa over it (BR6.8, AC4.1.9)", () => {
    // 3 x 33.33 = 99.99 billed as 100.00 differs by 1 paisa: no finding.
    const third = roomLine({ qty: 3, rate: 3_333, net: 10_000 });
    expect(summary(outcomeOf(modelOf({ docs: [finalBill([third])] }), "CAL-01"))).toBe(
      "no-finding",
    );
    const atLimit = roomLine({ net: 750_100 });
    expect(summary(outcomeOf(modelOf({ docs: [finalBill([atLimit])] }), "CAL-01"))).toBe(
      "no-finding",
    );
    const over = roomLine({ net: 750_101 });
    expect(summary(outcomeOf(modelOf({ docs: [finalBill([over])] }), "CAL-01"))).toBe("finding:1");
  });

  it("compares gross - discount + tax with net, and quantity x rate with gross when printed", () => {
    const line = roomLine({ gross: 750_000, discount: 50_000, tax: 10_000, net: 700_000 });
    const o = outcomeOf(modelOf({ docs: [finalBill([line])] }), "CAL-01");
    expect(o.results.map((r) => r.facts.comparison)).toEqual(["gross-less-discount-plus-tax"]);
    expect(o.results[0]).toMatchObject({ billed: 700_000, expected: 710_000 });
  });

  it("waits when the differing comparison uses a low or unparsed value (BR6.5, S2, AC3.4.3)", () => {
    const low = roomLine({ net: { low: 800_000 } });
    expect(summary(outcomeOf(modelOf({ docs: [finalBill([low])] }), "CAL-01"))).toBe(
      "could-not-run:awaiting-confirmation",
    );
    const unparsed = roomLine({ net: { unparsed: "7,5OO.00" } });
    expect(summary(outcomeOf(modelOf({ docs: [finalBill([unparsed])] }), "CAL-01"))).toBe(
      "could-not-run:awaiting-confirmation",
    );
    // A low value that agrees gives nothing to wait for.
    const agrees = roomLine({ rate: { low: 250_000 } });
    expect(summary(outcomeOf(modelOf({ docs: [finalBill([agrees])] }), "CAL-01"))).toBe(
      "no-finding",
    );
  });

  it("could not run without quantities and rates, or without a bill", () => {
    const noRate = { description: "Consultation fee", net: 120_000 };
    expect(summary(outcomeOf(modelOf({ docs: [finalBill([noRate])] }), "CAL-01"))).toBe(
      "could-not-run:missing-data:quantity-and-rate",
    );
    expect(summary(outcomeOf(modelOf({ docs: [] }), "CAL-01"))).toBe(
      "could-not-run:missing-document:bill",
    );
    const unread = [{ fileId: undefined, state: "failed" as const, pageNumber: 1 }];
    const model = modelOf({ docs: [] });
    expect(
      summary(outcomeOf(model, "CAL-01", { pages: [{ ...unread[0], fileId: "fil_x" as never }] })),
    ).toBe("could-not-run:page-unreadable:bill");
  });
});

describe("CAL-02 section subtotals (BR7.2)", () => {
  const pharmacy = (net: number, extra: Partial<LineSpec> = {}): LineSpec => ({
    description: "Synthetic tablet",
    section: "Pharmacy",
    net,
    ...extra,
  });

  it("passes a subtotal that adds up and reports one that does not (S3, AC4.1.2)", () => {
    const ok = finalBill([pharmacy(2_000), pharmacy(22_000)], {
      subtotals: [{ section: "Pharmacy", amount: 24_000 }],
    });
    expect(summary(outcomeOf(modelOf({ docs: [ok] }), "CAL-02"))).toBe("no-finding");
    const bad = finalBill([pharmacy(2_000), pharmacy(22_000)], {
      subtotals: [{ section: "Pharmacy", amount: 30_000 }],
    });
    const o = outcomeOf(modelOf({ docs: [bad] }), "CAL-02");
    expect(summary(o)).toBe("finding:1");
    expect(o.results[0]).toMatchObject({ billed: 30_000, expected: 24_000, affectedAmount: 6_000 });
    expect(o.results[0].facts).toMatchObject({ sectionIndex: "1", subtotalPage: "1" });
    expect(o.results[0].lineRefs).toHaveLength(2);
  });

  it("is silent within the tolerance and reports just over it", () => {
    const at = finalBill([pharmacy(2_000)], {
      subtotals: [{ section: "Pharmacy", amount: 2_100 }],
    });
    const over = finalBill([pharmacy(2_000)], {
      subtotals: [{ section: "Pharmacy", amount: 2_101 }],
    });
    expect(summary(outcomeOf(modelOf({ docs: [at] }), "CAL-02"))).toBe("no-finding");
    expect(summary(outcomeOf(modelOf({ docs: [over] }), "CAL-02"))).toBe("finding:1");
  });

  it("waits on a low line amount (S2 first run) and could not run with an unread line (BR3.8, BR6.7)", () => {
    const low = finalBill([pharmacy(2_000, { net: { low: 8_000 } }), pharmacy(22_000)], {
      subtotals: [{ section: "Pharmacy", amount: 24_000 }],
    });
    expect(summary(outcomeOf(modelOf({ docs: [low] }), "CAL-02"))).toBe(
      "could-not-run:awaiting-confirmation",
    );
    const unread = finalBill([pharmacy(2_000)], {
      subtotals: [{ section: "Pharmacy", amount: 9_999 }],
    });
    const model = modelOf({ docs: [{ ...unread, unread: [{ billSection: "Pharmacy" }] }] });
    expect(summary(outcomeOf(model, "CAL-02"))).toBe("could-not-run:missing-data:unread-line");
  });

  it("could not run without subtotals, or when a page of the bill failed", () => {
    expect(summary(outcomeOf(modelOf({ docs: [finalBill([pharmacy(1)])] }), "CAL-02"))).toBe(
      "could-not-run:missing-data:section-subtotals",
    );
    const model = modelOf({
      docs: [finalBill([pharmacy(1)], { subtotals: [{ section: "Pharmacy", amount: 5 }] })],
    });
    const pages = [
      { fileId: model.billDocuments[0].fileIds[0], pageNumber: 2, state: "failed" as const },
    ];
    expect(summary(outcomeOf(model, "CAL-02", { pages }))).toBe(
      "could-not-run:page-unreadable:bill-page",
    );
  });
});

describe("CAL-03 grand total (BR7.3; R-12)", () => {
  const lines: LineSpec[] = [
    { description: "Room", gross: 500_000, net: 480_000 },
    { description: "Consultation", net: 120_000 },
  ];

  it("passes on either the gross or the net basis, and reports when neither matches (AC4.1.3)", () => {
    for (const total of [620_000, 600_000]) {
      const m = modelOf({ docs: [finalBill(lines, { grossTotal: total })] });
      expect(summary(outcomeOf(m, "CAL-03"))).toBe("no-finding");
    }
    const o = outcomeOf(modelOf({ docs: [finalBill(lines, { grossTotal: 650_000 })] }), "CAL-03");
    expect(summary(o)).toBe("finding:1");
    expect(o.results[0].facts).toMatchObject({
      basis: "lines-gross",
      grossBasisDifference: "-30000",
      netBasisDifference: "-50000",
    });
    // One basis for every amount field: the one closest to the printed total (R-06, BR6.10).
    expect(o.results[0]).toMatchObject({
      billed: 650_000,
      expected: 620_000,
      difference: 30_000,
      affectedAmount: 30_000,
    });
  });

  it("adds round-off, uses subtotals when printed, and takes a net-only total after discounts", () => {
    const rounded = finalBill(lines, { grossTotal: 620_050, roundOff: 50 });
    expect(summary(outcomeOf(modelOf({ docs: [rounded] }), "CAL-03"))).toBe("no-finding");
    const subtotals = finalBill(lines, {
      grossTotal: 700_000,
      subtotals: [
        { section: "A", amount: 500_000 },
        { section: "B", amount: 120_000 },
      ],
    });
    const o = outcomeOf(modelOf({ docs: [subtotals] }), "CAL-03");
    expect(o.results[0].facts.basis).toBe("subtotals");
    const net = finalBill(lines, { netTotal: 580_000, discounts: 40_000 });
    expect(summary(outcomeOf(modelOf({ docs: [net] }), "CAL-03"))).toBe("no-finding");
  });

  it("could not run for a bill with an unread line (S13), without a total, and waits on a low total", () => {
    const s13 = modelOf({
      docs: [{ ...finalBill(lines, { grossTotal: 999_999 }), unread: [{ amountText: "1,200" }] }],
    });
    expect(summary(outcomeOf(s13, "CAL-03"))).toBe("could-not-run:missing-data:unread-line");
    expect(summary(outcomeOf(modelOf({ docs: [finalBill(lines)] }), "CAL-03"))).toBe(
      "could-not-run:missing-data:bill-total",
    );
    const low = modelOf({ docs: [finalBill(lines, { grossTotal: { low: 650_000 } })] });
    expect(summary(outcomeOf(low, "CAL-03"))).toBe("could-not-run:awaiting-confirmation");
  });
});

describe("CAL-04 discounts (BR7.4)", () => {
  it("checks a stated rate on the gross total, both sides of the tolerance (AC4.1.4)", () => {
    const at = finalBill([{ net: 1 }], {
      grossTotal: 1_000_000,
      discounts: 100_100,
      discountRate: 10,
    });
    expect(summary(outcomeOf(modelOf({ docs: [at] }), "CAL-04"))).toBe("no-finding");
    const over = finalBill([{ net: 1 }], {
      grossTotal: 1_000_000,
      discounts: 50_000,
      discountRate: 10,
    });
    const o = outcomeOf(modelOf({ docs: [over] }), "CAL-04");
    expect(o.results[0]).toMatchObject({ billed: 50_000, expected: 100_000 });
    expect(o.results[0].facts.discountRate).toBe("10");
  });

  it("compares line discounts with the total discount", () => {
    const doc = finalBill(
      [
        { net: 9_000, gross: 10_000, discount: 1_000 },
        { net: 9_000, gross: 10_000, discount: 1_000 },
      ],
      { discounts: 5_000 },
    );
    const o = outcomeOf(modelOf({ docs: [doc] }), "CAL-04");
    expect(o.results[0].facts.comparison).toBe("line-discounts");
    expect(o.results[0].lineRefs).toHaveLength(2);
  });

  it("could not run with no discount, no base, or nothing to compare", () => {
    expect(summary(outcomeOf(modelOf({ docs: [finalBill([{ net: 1 }])] }), "CAL-04"))).toBe(
      "could-not-run:missing-data:discount",
    );
    const noBase = finalBill([{ net: 1 }], { discounts: 1_000, discountRate: 10 });
    expect(summary(outcomeOf(modelOf({ docs: [noBase] }), "CAL-04"))).toBe(
      "could-not-run:missing-data:discount-base",
    );
    const nothing = finalBill([{ net: 1 }], { discounts: 1_000 });
    expect(summary(outcomeOf(modelOf({ docs: [nothing] }), "CAL-04"))).toBe(
      "could-not-run:missing-data:discount-rate-or-line-discounts",
    );
  });
});

describe("CAL-06 credits (BR7.5)", () => {
  const bill = (totals = {}) => finalBill([{ net: 1 }], totals, { billDate: "2026-11-04" });

  it("matches receipts to credits by equal amount, then in date order", () => {
    const m = modelOf({
      docs: [bill({ advances: 3_000_000, amountPaid: 500_000 })],
      receipts: [
        { amount: 1_000_000, date: "2026-11-01" },
        { amount: 2_000_000, date: "2026-11-02" },
        { amount: 500_000, date: "2026-11-03", kind: "payment" },
      ],
    });
    expect(summary(outcomeOf(m, "CAL-06"))).toBe("no-finding");
  });

  it("names an uncredited receipt (AC4.1.5), and ignores refunds and later receipts", () => {
    const m = modelOf({
      docs: [bill({ advances: 1_000_000 })],
      receipts: [
        { amount: 1_000_000, date: "2026-11-01" },
        { amount: 2_000_000, date: "2026-11-02" },
        { amount: 900_000, date: "2026-11-02", kind: "refund" },
        { amount: 700_000, date: "2026-11-09" },
      ],
    });
    const o = outcomeOf(m, "CAL-06");
    expect(summary(o)).toBe("finding:1");
    expect(o.results[0]).toMatchObject({
      affectedAmount: 2_000_000,
      reference: { list: "receipt" },
    });
    expect(o.results[0].facts).toMatchObject({
      unmatchedReceipts: "1",
      receiptDates: "2026-11-02",
    });
  });

  it("is silent within the tolerance, could not run without receipts, waits on a low amount", () => {
    const within = modelOf({
      docs: [bill({ advances: 1_000_000 })],
      receipts: [{ amount: 1_000_100 }],
    });
    expect(summary(outcomeOf(within, "CAL-06"))).toBe("no-finding");
    expect(summary(outcomeOf(modelOf({ docs: [bill()] }), "CAL-06"))).toBe(
      "could-not-run:missing-document:payment-receipt",
    );
    const low = modelOf({ docs: [bill()], receipts: [{ amount: { low: 50_000 } }] });
    expect(summary(outcomeOf(low, "CAL-06"))).toBe("could-not-run:awaiting-confirmation");
    expect(summary(outcomeOf(modelOf({ docs: [] }), "CAL-06"))).toBe(
      "could-not-run:missing-document:bill",
    );
  });
});

describe("CAL-07 balance due (BR7.6)", () => {
  it("passes a correct balance, reports a wrong one, and allows a negative refund due (AC4.1.6)", () => {
    const ok = finalBill([{ net: 1 }], {
      netTotal: 1_000_000,
      advances: 300_000,
      amountPaid: 100_000,
      insurerApproved: 400_000,
      patientPayable: 200_000,
    });
    expect(summary(outcomeOf(modelOf({ docs: [ok] }), "CAL-07"))).toBe("no-finding");
    const wrong = finalBill([{ net: 1 }], {
      netTotal: 1_000_000,
      advances: 300_000,
      patientPayable: 800_000,
    });
    const o = outcomeOf(modelOf({ docs: [wrong] }), "CAL-07");
    expect(o.results[0]).toMatchObject({ billed: 800_000, expected: 700_000 });
    const refund = finalBill([{ net: 1 }], {
      netTotal: 100_000,
      advances: 300_000,
      patientPayable: -150_000,
    });
    const r = outcomeOf(modelOf({ docs: [refund] }), "CAL-07");
    expect(r.results[0]).toMatchObject({
      billed: -150_000,
      expected: -200_000,
      affectedAmount: 50_000,
    });
  });

  it("uses gross - discounts + round-off when no net total is printed", () => {
    const doc = finalBill([{ net: 1 }], {
      grossTotal: 1_000_000,
      discounts: 100_000,
      roundOff: 50,
      patientPayable: 900_050,
    });
    expect(summary(outcomeOf(modelOf({ docs: [doc] }), "CAL-07"))).toBe("no-finding");
  });

  it("could not run without a balance or a total, and waits on a low balance", () => {
    expect(summary(outcomeOf(modelOf({ docs: [finalBill([{ net: 1 }])] }), "CAL-07"))).toBe(
      "could-not-run:missing-data:balance-due",
    );
    const onlyBalance = finalBill([{ net: 1 }], { patientPayable: 1_000 });
    expect(summary(outcomeOf(modelOf({ docs: [onlyBalance] }), "CAL-07"))).toBe(
      "could-not-run:missing-data:bill-total",
    );
    const low = finalBill([{ net: 1 }], { netTotal: 1_000, patientPayable: { low: 9_999 } });
    expect(summary(outcomeOf(modelOf({ docs: [low] }), "CAL-07"))).toBe(
      "could-not-run:awaiting-confirmation",
    );
  });
});

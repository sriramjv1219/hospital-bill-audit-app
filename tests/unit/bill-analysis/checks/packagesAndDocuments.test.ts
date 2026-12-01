// Step 25: the package checks PKG-01 to PKG-03 with the four combinations of BR13.3 (S6), the
// document checks DOC-01 to DOC-08 as guidance (BR14.1 to BR14.8), and the shadow CLN-01 and
// CON-03 (BR15.1, BR15.2). Synthetic bills and invented reference values only.
import {
  finalBill,
  modelOf,
  outcomeOf,
  snapshotWith,
  summary,
  STAY,
  type LineSpec,
} from "./factory";

const pkgLine = (net: number): LineSpec => ({
  description: "Appendectomy package",
  category: "Package",
  net,
});

describe("PKG-01 package rate (BR13.1, BR13.2; Q7 A; S6)", () => {
  it("is a Likely error when a fixed price differs (AC4.7.1), silent within the tolerance", () => {
    const m = modelOf({
      terms: { priceKind: "fixed", price: 15_000_000 },
      docs: [finalBill([pkgLine(16_000_000)])],
    });
    const o = outcomeOf(m, "PKG-01");
    expect(o.results[0]).toMatchObject({
      suggestedClass: "likely-error",
      confidence: "high",
      billed: 16_000_000,
      expected: 15_000_000,
      affectedAmount: 1_000_000,
      reference: { list: "package-terms" },
    });
    const near = modelOf({
      terms: { price: 15_000_000 },
      docs: [finalBill([pkgLine(15_000_100)])],
    });
    expect(summary(outcomeOf(near, "PKG-01"))).toBe("no-finding");
  });

  it("asks about a bill above an estimate's upper figure (₹1,95,000 against ₹1,50,000 to ₹1,80,000)", () => {
    const terms = { priceKind: "estimate-range" as const, price: 15_000_000, high: 18_000_000 };
    const above = outcomeOf(modelOf({ terms, docs: [finalBill([pkgLine(19_500_000)])] }), "PKG-01");
    expect(above.results[0]).toMatchObject({
      suggestedClass: "worth-asking",
      confidence: "medium",
      affectedAmount: 1_500_000,
    });
    const inside = outcomeOf(
      modelOf({ terms, docs: [finalBill([pkgLine(17_000_000)])] }),
      "PKG-01",
    );
    expect(summary(inside)).toBe("no-finding");
  });

  it("has an outcome for every combination of package line and package document (BR13.3, AC4.7.3)", () => {
    const terms = { price: 1_000 };
    expect(summary(outcomeOf(modelOf({ docs: [finalBill([pkgLine(1)])] }), "PKG-01"))).toBe(
      "could-not-run:missing-document:package-letter-or-estimate",
    );
    expect(summary(outcomeOf(modelOf({ terms, docs: [finalBill([{ net: 1 }])] }), "PKG-01"))).toBe(
      "could-not-run:missing-data:package-charge-on-bill",
    );
    const neither = outcomeOf(modelOf({ docs: [finalBill([{ net: 1 }])] }), "PKG-01");
    expect(neither).toMatchObject({ outcome: "no-finding", note: "no-package" });
    const notStated = modelOf({
      terms: { priceKind: "not-stated" },
      docs: [finalBill([pkgLine(1)])],
    });
    expect(summary(outcomeOf(notStated, "PKG-01"))).toBe(
      "could-not-run:missing-data:package-price",
    );
  });

  it("waits on a low package amount", () => {
    const m = modelOf({
      terms: { price: 1_000 },
      docs: [finalBill([{ ...pkgLine(1), net: { low: 9_999 } }])],
    });
    expect(summary(outcomeOf(m, "PKG-01"))).toBe("could-not-run:awaiting-confirmation");
  });
});

describe("PKG-02 and PKG-03, shadow (BR13.4, BR13.5)", () => {
  it("PKG-02 asks about an itemised line the terms include, and needs inclusions (AC4.7.2)", () => {
    const lines = [
      pkgLine(1),
      {
        description: "OT charges",
        entry: "service-ot",
        category: "OT & Procedure" as const,
        net: 300_000,
      },
    ];
    const m = modelOf({
      terms: { price: 1, include: ["Operation theatre charges"] },
      docs: [finalBill(lines)],
    });
    const o = outcomeOf(m, "PKG-02");
    expect(o).toMatchObject({ stateAtRun: "shadow", outcome: "finding" });
    expect(o.results[0].affectedAmount).toBe(300_000);
    const none = modelOf({ terms: { price: 1 }, docs: [finalBill(lines)] });
    expect(summary(outcomeOf(none, "PKG-02"))).toBe(
      "could-not-run:missing-document:package-letter",
    );
  });

  it("PKG-03 asks about room days beyond the package days, with the convention", () => {
    const bed: LineSpec = {
      category: "Room & Boarding",
      unit: "day",
      qty: 4,
      rate: 250_000,
      net: 1_000_000,
    };
    const m = modelOf({
      case: STAY,
      terms: { price: 1, days: 2 },
      docs: [finalBill([pkgLine(1), bed])],
    });
    const o = outcomeOf(m, "PKG-03");
    expect(o.results[0].facts).toMatchObject({
      packageDays: "2",
      daysOfStay: "4",
      convention: "calendar-days-inclusive",
    });
    expect(o.results[0].affectedAmount).toBe(500_000);
    const within = modelOf({
      case: STAY,
      terms: { price: 1, days: 5 },
      docs: [finalBill([pkgLine(1), bed])],
    });
    expect(summary(outcomeOf(within, "PKG-03"))).toBe("no-finding");
    const noDays = modelOf({
      case: STAY,
      terms: { price: 1 },
      docs: [finalBill([pkgLine(1), bed])],
    });
    expect(summary(outcomeOf(noDays, "PKG-03"))).toBe("could-not-run:missing-data:package-days");
  });
});

describe("document checks give guidance, never an amount (BR14.1)", () => {
  const drug: LineSpec = {
    description: "Synthetic tablet",
    category: "Pharmacy (drugs)",
    net: 1_000,
  };

  it("DOC-01: a summary bill, and lines without dates, quantities or a doctor (BR14.2, AC4.8.2)", () => {
    const summaryBill = outcomeOf(
      modelOf({ docs: [finalBill([], {}, { summary: true })] }),
      "DOC-01",
    );
    expect(summaryBill.results[0]).toMatchObject({
      kind: "guidance",
      affectedAmount: 0,
      settlingDocument: "itemised-bill",
    });
    const lines = [{ net: 1 }, { net: 1, feeType: "surgeon" as const, date: "2026-11-01", qty: 1 }];
    const o = outcomeOf(modelOf({ docs: [finalBill(lines)] }), "DOC-01");
    expect(o.results.map((r) => r.facts.missing).sort()).toEqual([
      "doctor",
      "quantity",
      "service-date",
    ]);
    const complete = [{ net: 1, date: "2026-11-01", qty: 1 }];
    expect(summary(outcomeOf(modelOf({ docs: [finalBill(complete)] }), "DOC-01"))).toBe(
      "no-finding",
    );
  });

  it("DOC-02: a missing page by its numbering, for the family to sort out, and a carry-forward gap (BR14.3)", () => {
    const m = modelOf({
      docs: [finalBill([{ net: 1 }], { grossTotal: 10_000, carryForwards: [9_000] })],
    });
    const fileId = m.billDocuments[0].fileIds[0];
    const pages = [1, 2, 4].map((n) => ({
      fileId,
      pageNumber: n,
      state: n === 4 ? ("failed" as const) : ("read" as const),
      pageOfPage: { current: n, total: 7 },
    }));
    const o = outcomeOf(m, "DOC-02", { pages });
    const missing = o.results.find((r) => r.facts.missingPages);
    expect(missing).toMatchObject({ whoToAsk: "you-can-sort-this-out", affectedAmount: 0 });
    expect(missing?.facts.missingPages).toBe("3,5,6,7");
    expect(o.results.some((r) => r.facts.comparison === "page-carry-forward")).toBe(true);
  });

  it("DOC-03 and DOC-04 report the model's mismatch issues, and need a second document (BR14.4, AC3.7.1, AC3.7.2)", () => {
    const issue = (kind: "identity-mismatch" | "date-mismatch", field: string) => ({
      issueId: `${kind}:${field}`,
      kind,
      fileIds: [],
      lineIds: [],
      fields: [field],
      resolved: false,
    });
    const m = modelOf({
      summary: true,
      docs: [finalBill([{ net: 1 }])],
      issues: [issue("identity-mismatch", "patientName"), issue("date-mismatch", "admissionDate")],
    });
    expect(outcomeOf(m, "DOC-03").results[0].facts.field).toBe("patientName");
    expect(outcomeOf(m, "DOC-04").results[0]).toMatchObject({
      suggestedClass: "worth-asking",
      kind: "guidance",
    });
    const alone = modelOf({ docs: [finalBill([{ net: 1 }])] });
    expect(summary(outcomeOf(alone, "DOC-03"))).toBe(
      "could-not-run:missing-document:discharge-summary",
    );
    expect(summary(outcomeOf(alone, "DOC-04"))).toBe(
      "could-not-run:missing-document:discharge-summary",
    );
    const resolved = modelOf({
      summary: true,
      docs: [finalBill([{ net: 1 }])],
      issues: [{ ...issue("date-mismatch", "x"), resolved: true }],
    });
    expect(summary(outcomeOf(resolved, "DOC-04"))).toBe("no-finding");
  });

  it("DOC-05 asks for the implant invoice; DOC-06 lists drug lines missing batch, MRP or quantity (BR14.5, BR14.6, AC4.8.1, AC4.8.3)", () => {
    const implant: LineSpec = { category: "Implants & Devices", net: 100 };
    expect(
      outcomeOf(modelOf({ docs: [finalBill([implant])] }), "DOC-05").results[0].settlingDocument,
    ).toBe("implant-invoice");
    expect(
      summary(outcomeOf(modelOf({ docs: [finalBill([implant])], evidence: [{}] }), "DOC-05")),
    ).toBe("no-finding");
    const o = outcomeOf(
      modelOf({ docs: [finalBill([drug, { ...drug, batch: "B1", mrp: 10, qty: 1 }])] }),
      "DOC-06",
    );
    expect(o.results.map((r) => r.facts.missing).sort()).toEqual(["batch", "mrp", "quantity"]);
    expect(o.results.every((r) => r.lineRefs.length === 1)).toBe(true);
  });

  it("DOC-07: names each missing part; unreported signatures are not checked, not missing (BR14.7)", () => {
    const m = modelOf({
      summary: { diagnosis: [], signaturesPresent: "not-reported" },
      docs: [finalBill([{ net: 1 }])],
    });
    const o = outcomeOf(m, "DOC-07");
    expect(o.results.map((r) => r.facts.missing)).toEqual(["diagnosis"]);
    expect(o.results[0].facts.signatures).toBe("not-checked");
    const complete = outcomeOf(
      modelOf({ summary: { signaturesPresent: "not-reported" }, docs: [finalBill([{ net: 1 }])] }),
      "DOC-07",
    );
    expect(complete).toMatchObject({ outcome: "no-finding", note: "signatures-not-checked" });
    expect(summary(outcomeOf(modelOf({ docs: [finalBill([{ net: 1 }])] }), "DOC-07"))).toBe(
      "could-not-run:missing-document:discharge-summary",
    );
  });

  it("DOC-08: receipts not matching, and an amount paid with no receipt", () => {
    const mismatch = modelOf({
      docs: [finalBill([{ net: 1 }], { advances: 500_000 })],
      receipts: [{ amount: 300_000 }],
    });
    expect(outcomeOf(mismatch, "DOC-08").results[0]).toMatchObject({
      kind: "guidance",
      affectedAmount: 0,
    });
    const noReceipt = modelOf({ docs: [finalBill([{ net: 1 }], { amountPaid: 100_000 })] });
    expect(outcomeOf(noReceipt, "DOC-08").results[0].settlingDocument).toBe("payment-receipt");
    const matching = modelOf({
      docs: [finalBill([{ net: 1 }], { advances: 500_000 })],
      receipts: [{ amount: 500_050 }],
    });
    expect(summary(outcomeOf(matching, "DOC-08"))).toBe("no-finding");
    expect(outcomeOf(modelOf({ docs: [finalBill([{ net: 1 }])] }), "DOC-08").note).toBe(
      "no-payments",
    );
  });
});

describe("CLN-01 and CON-03, shadow (BR15.1, BR15.2; Q8 A)", () => {
  const hysterectomy: LineSpec = {
    description: "Hysterectomy",
    category: "OT & Procedure",
    entry: "service-hysterectomy",
    net: 5_000_000,
  };

  it("CLN-01 asks, at low confidence, about an item restricted to another gender", () => {
    const m = modelOf({ case: { patientGender: "male" }, docs: [finalBill([hysterectomy])] });
    const o = outcomeOf(m, "CLN-01");
    expect(o).toMatchObject({ stateAtRun: "shadow" });
    expect(o.results[0]).toMatchObject({ suggestedClass: "worth-asking", confidence: "low" });
    const fits = modelOf({ case: { patientGender: "female" }, docs: [finalBill([hysterectomy])] });
    expect(summary(outcomeOf(fits, "CLN-01"))).toBe("no-finding");
  });

  it("CLN-01 could not run without the patient's profile or any restriction loaded", () => {
    expect(summary(outcomeOf(modelOf({ docs: [finalBill([hysterectomy])] }), "CLN-01"))).toBe(
      "could-not-run:missing-data:patient-age-band-or-gender",
    );
    const none = snapshotWith(undefined, (s) => {
      (s.referenceItems as Record<string, unknown>).itemProfileRestrictions = {};
    });
    const m = modelOf({ case: { patientGender: "male" }, docs: [finalBill([{ net: 1 }])] });
    expect(summary(outcomeOf(m, "CLN-01", { snapshot: none }))).toBe(
      "could-not-run:no-reference-data:item-profile-restrictions",
    );
  });

  it("CON-03 asks about a consumable above its typical daily quantity, and needs ranges", () => {
    const cannula = (qty: number): LineSpec => ({
      category: "Medical Consumables",
      entry: "consumable-iv-cannula-20g",
      qty,
      rate: 15_000,
      net: qty * 15_000,
    });
    // Typical at most 2 a day; a 4-day stay allows 8.
    expect(
      summary(outcomeOf(modelOf({ case: STAY, docs: [finalBill([cannula(8)])] }), "CON-03")),
    ).toBe("no-finding");
    const o = outcomeOf(modelOf({ case: STAY, docs: [finalBill([cannula(9)])] }), "CON-03");
    expect(o.results[0]).toMatchObject({ confidence: "low", affectedAmount: 15_000 });
    const none = snapshotWith(undefined, (s) => {
      (s.referenceItems as Record<string, unknown>).typicalConsumableQuantities = {};
    });
    expect(
      summary(
        outcomeOf(modelOf({ case: STAY, docs: [finalBill([cannula(9)])] }), "CON-03", {
          snapshot: none,
        }),
      ),
    ).toBe("could-not-run:no-reference-data:typical-consumable-quantities");
  });
});

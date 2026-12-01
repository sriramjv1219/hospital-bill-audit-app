// Step 25: the stay and room checks LOS-01, LOS-03, RM-02 (BR9.1 to BR10.1) and the price checks
// RX-01, RX-02, RX-03, CON-04, IMP-02 (BR11.1 to BR12.2; BR6.8 price tolerance 0; BR6.12).
// Synthetic bills and invented reference values only.
import {
  finalBill,
  modelOf,
  outcomeOf,
  snapshotWith,
  summary,
  STAY,
  type LineSpec,
} from "./factory";

const bed = (extra: Partial<LineSpec> = {}): LineSpec => ({
  description: "Room charges general ward",
  category: "Room & Boarding",
  roomCategory: "general ward",
  unit: "day",
  date: "2026-11-01",
  qty: 1,
  rate: 250_000,
  net: 250_000,
  ...extra,
});

describe("LOS-01 room days against the stay (BR9.1, BR9.2)", () => {
  it("counts calendar days including both ends: 23:30 to 00:30 is 2 days (S10, AC4.3.1, AC4.3.4)", () => {
    const m = modelOf({
      case: {
        admissionDate: "2026-11-01",
        dischargeDate: "2026-11-02",
        admissionTime: "2026-11-01T18:00:00Z",
        dischargeTime: "2026-11-01T19:00:00Z",
      },
      docs: [finalBill([bed({ qty: 3, net: 750_000 })])],
    });
    const o = outcomeOf(m, "LOS-01");
    expect(o.results[0]).toMatchObject({ suggestedClass: "likely-error", affectedAmount: 250_000 });
    expect(o.results[0].facts).toMatchObject({
      daysBilled: "3",
      daysOfStay: "2",
      convention: "calendar-days-inclusive",
      admissionTime: "2026-11-01T18:00:00Z",
    });
  });

  it("gives nothing when the days match (AC4.3.3), and counts a no-unit line only at the room rate", () => {
    const m = modelOf({ case: STAY, docs: [finalBill([bed({ qty: 4, net: 1_000_000 })])] });
    expect(summary(outcomeOf(m, "LOS-01"))).toBe("no-finding");
    const noUnit = modelOf({
      case: STAY,
      docs: [
        finalBill([
          bed({ qty: 4, net: 1_000_000 }),
          bed({ unit: undefined, qty: 1, net: 250_000 }),
        ]),
      ],
    });
    expect(summary(outcomeOf(noUnit, "LOS-01"))).toBe("finding:1");
    const lone = modelOf({
      case: STAY,
      docs: [finalBill([bed({ unit: undefined, qty: 9, net: 2_250_000 })])],
    });
    expect(summary(outcomeOf(lone, "LOS-01"))).toBe("no-finding");
  });

  it("still in hospital, counts the stay to the bill date", () => {
    const m = modelOf({
      case: { admissionDate: "2026-11-01", billStage: "still-in-hospital" },
      docs: [finalBill([bed({ qty: 3, net: 750_000 })], {}, { billDate: "2026-11-02" })],
    });
    expect(outcomeOf(m, "LOS-01").results[0].facts).toMatchObject({
      stillInHospital: "yes",
      stayTo: "2026-11-02",
    });
  });

  it("could not run without dates, and waits on a low admission date", () => {
    expect(summary(outcomeOf(modelOf({ docs: [finalBill([bed()])] }), "LOS-01"))).toBe(
      "could-not-run:missing-data:admission-date",
    );
    const noEnd = modelOf({ case: { admissionDate: "2026-11-01" }, docs: [finalBill([bed()])] });
    expect(summary(outcomeOf(noEnd, "LOS-01"))).toBe("could-not-run:missing-data:discharge-date");
    const low = modelOf({
      case: { ...STAY, admissionDate: { low: "2026-11-01" } },
      docs: [finalBill([bed()])],
    });
    expect(summary(outcomeOf(low, "LOS-01"))).toBe("could-not-run:awaiting-confirmation");
  });
});

describe("LOS-03 out-of-window charges (BR9.3)", () => {
  it("reports a charge before admission and one after discharge (AC4.3.2)", () => {
    const m = modelOf({
      case: STAY,
      docs: [finalBill([bed({ date: "2026-10-31" }), bed({ date: "2026-11-05" }), bed()])],
    });
    const o = outcomeOf(m, "LOS-03");
    expect(o.results.map((r) => r.facts.side).sort()).toEqual([
      "after-discharge",
      "before-admission",
    ]);
  });

  it("still in hospital checks only the before-admission side; undated lines are not judged", () => {
    const m = modelOf({
      case: { ...STAY, billStage: "still-in-hospital" },
      docs: [finalBill([bed({ date: "2026-11-09" }), bed({ date: undefined })])],
    });
    expect(summary(outcomeOf(m, "LOS-03"))).toBe("no-finding");
  });

  it("could not run without the admission date, and waits on a low line date", () => {
    expect(summary(outcomeOf(modelOf({ docs: [finalBill([bed()])] }), "LOS-03"))).toBe(
      "could-not-run:missing-data:admission-date",
    );
    const low = modelOf({ case: STAY, docs: [finalBill([bed({ date: { low: "2026-10-01" } })])] });
    expect(summary(outcomeOf(low, "LOS-03"))).toBe("could-not-run:awaiting-confirmation");
  });
});

describe("RM-02 room rate consistency (BR10.1)", () => {
  it("reports a rate change within one category (AC4.4.1), not a category change (AC4.4.2)", () => {
    const changed = modelOf({
      docs: [finalBill([bed(), bed({ date: "2026-11-02", rate: 300_000, net: 300_000 })])],
    });
    const o = outcomeOf(changed, "RM-02");
    expect(o.results[0]).toMatchObject({
      billed: 300_000,
      expected: 250_000,
      affectedAmount: 50_000,
    });
    expect(o.results[0].facts).toMatchObject({
      roomCategory: "general-ward",
      rates: "250000,300000",
    });
    const moved = modelOf({
      docs: [finalBill([bed(), bed({ roomCategory: "private", rate: 500_000, net: 500_000 })])],
    });
    expect(summary(outcomeOf(moved, "RM-02"))).toBe("no-finding");
  });

  it("reports even one paisa of difference (price tolerance 0), waits on a low rate", () => {
    const paisa = modelOf({ docs: [finalBill([bed(), bed({ rate: 250_001, net: 250_001 })])] });
    expect(summary(outcomeOf(paisa, "RM-02"))).toBe("finding:1");
    const low = modelOf({ docs: [finalBill([bed(), bed({ rate: { low: 300_000 } })])] });
    expect(summary(outcomeOf(low, "RM-02"))).toBe("could-not-run:awaiting-confirmation");
  });

  it("could not run for bed lines whose room category is unknown", () => {
    const m = modelOf({ docs: [finalBill([bed({ roomCategory: undefined })])] });
    expect(summary(outcomeOf(m, "RM-02"))).toBe("could-not-run:missing-data:room-category");
  });
});

const tablet = (extra: Partial<LineSpec> = {}): LineSpec => ({
  description: "Paracetamol 500 mg tablet",
  category: "Pharmacy (drugs)",
  entry: "drug-paracetamol-500-tab",
  drug: {
    genericName: "paracetamol",
    strength: "500 mg",
    dosageForm: "tablet",
    packSize: 10,
    ceilingKey: "nppa-paracetamol-500-tab",
  },
  unit: "tab",
  qty: 10,
  rate: 200,
  net: 2_000,
  batch: "SYN-B1",
  mrp: 200,
  ...extra,
});

describe("RX-01 above MRP (BR11.1, BR11.2)", () => {
  it("is silent at the MRP (AC4.5.5) and reports one paisa above it, citing only the printed MRP (AC4.5.1, AC4.5.4)", () => {
    expect(summary(outcomeOf(modelOf({ docs: [finalBill([tablet()])] }), "RX-01"))).toBe(
      "no-finding",
    );
    const o = outcomeOf(modelOf({ docs: [finalBill([tablet({ rate: 201 })])] }), "RX-01");
    expect(o.results[0]).toMatchObject({
      affectedAmount: 10,
      reference: { list: "printed-mrp", version: "as-printed", value: 200 },
    });
  });

  it("could not run with no MRP printed (DOC-06 reports it), waits on a low rate", () => {
    const noMrp = modelOf({ docs: [finalBill([tablet({ mrp: undefined })])] });
    expect(summary(outcomeOf(noMrp, "RX-01"))).toBe("could-not-run:missing-data:mrp");
    const low = modelOf({ docs: [finalBill([tablet({ rate: { low: 900 } })])] });
    expect(summary(outcomeOf(low, "RX-01"))).toBe("could-not-run:awaiting-confirmation");
    expect(outcomeOf(modelOf({ docs: [finalBill([bed()])] }), "RX-01").note).toBe("no-lines");
  });
});

describe("RX-02 above the NPPA ceiling plus GST (BR11.3; R-15; S15)", () => {
  // Synthetic ceiling 180 paise per tablet, GST 12%: 201.6, rounded once.
  it("compares per tablet, and per strip with the ceiling times the pack size (AC4.5.2)", () => {
    expect(
      summary(outcomeOf(modelOf({ docs: [finalBill([tablet({ rate: 202 })])] }), "RX-02")),
    ).toBe("no-finding");
    const over = outcomeOf(modelOf({ docs: [finalBill([tablet({ rate: 203 })])] }), "RX-02");
    expect(over.results[0]).toMatchObject({
      expected: 202,
      reference: {
        list: "nppa-ceiling",
        version: "fixture-1",
        itemKey: "nppa-paracetamol-500-tab",
        value: 202,
      },
    });
    const strip = tablet({ unit: "strip", qty: 1, rate: 2_017, net: 2_017 });
    const s = outcomeOf(modelOf({ docs: [finalBill([strip])] }), "RX-02");
    expect(s.results[0]).toMatchObject({ expected: 2_016, affectedAmount: 1 });
    expect(s.results[0].facts).toMatchObject({ billedPer: "pack", packSize: "10" });
  });

  it("never guesses a pack size or a unit: could not run, units not comparable", () => {
    const unknownSize = tablet({
      unit: "strip",
      drug: { genericName: "paracetamol", ceilingKey: "nppa-paracetamol-500-tab" },
    });
    expect(summary(outcomeOf(modelOf({ docs: [finalBill([unknownSize])] }), "RX-02"))).toBe(
      "could-not-run:units-not-comparable:pack-size-or-unit",
    );
    const noUnit = tablet({ unit: undefined, rate: 999 });
    expect(summary(outcomeOf(modelOf({ docs: [finalBill([noUnit])] }), "RX-02"))).toBe(
      "could-not-run:units-not-comparable:pack-size-or-unit",
    );
  });

  it("could not run without the ceiling list or the GST rate", () => {
    const m = modelOf({ docs: [finalBill([tablet({ rate: 999 })])] });
    const noList = snapshotWith(undefined, (s) => {
      (s.referenceItems as Record<string, unknown>).nppaCeilings = {};
    });
    expect(summary(outcomeOf(m, "RX-02", { snapshot: noList }))).toBe(
      "could-not-run:no-reference-data:nppa-ceiling-list",
    );
    const noGst = snapshotWith(undefined, (s) => {
      delete (s.referenceItems as { analysisSettings: Record<string, unknown> }).analysisSettings
        .gstOnCeilingPrices;
    });
    expect(summary(outcomeOf(m, "RX-02", { snapshot: noGst }))).toBe(
      "could-not-run:no-reference-data:gst-rate",
    );
  });
});

describe("RX-03 rate inconsistency (BR11.4)", () => {
  it("reports the same drug at different rates (AC4.5.3), not a strip beside a tablet", () => {
    const m = modelOf({ docs: [finalBill([tablet(), tablet({ rate: 250, qty: 4, net: 1_000 })])] });
    const o = outcomeOf(m, "RX-03");
    expect(o.results[0]).toMatchObject({ billed: 250, expected: 200, affectedAmount: 200 });
    const mixed = modelOf({
      docs: [finalBill([tablet(), tablet({ unit: "strip", rate: 2_000 })])],
    });
    expect(summary(outcomeOf(mixed, "RX-03"))).toBe("no-finding");
  });

  it("waits on a low rate and notes a bill with no drug lines", () => {
    const low = modelOf({ docs: [finalBill([tablet(), tablet({ rate: { low: 250 } })])] });
    expect(summary(outcomeOf(low, "RX-03"))).toBe("could-not-run:awaiting-confirmation");
    expect(outcomeOf(modelOf({ docs: [finalBill([bed()])] }), "RX-03").note).toBe("no-lines");
  });
});

describe("CON-04 consumables above MRP (BR12.1)", () => {
  const cannula = (rate: number): LineSpec => ({
    description: "IV cannula 20G",
    category: "Medical Consumables",
    entry: "consumable-iv-cannula-20g",
    qty: 2,
    rate,
    mrp: 15_000,
    net: rate * 2,
  });
  it("is silent at the MRP (AC4.6.4), reports above it (AC4.6.1)", () => {
    expect(summary(outcomeOf(modelOf({ docs: [finalBill([cannula(15_000)])] }), "CON-04"))).toBe(
      "no-finding",
    );
    const o = outcomeOf(modelOf({ docs: [finalBill([cannula(16_000)])] }), "CON-04");
    expect(o.results[0].affectedAmount).toBe(2_000);
  });
  it("could not run without an MRP", () => {
    const m = modelOf({ docs: [finalBill([{ ...cannula(1), mrp: undefined }])] });
    expect(summary(outcomeOf(m, "CON-04"))).toBe("could-not-run:missing-data:mrp");
  });
});

describe("IMP-02 implant price cap (BR12.2)", () => {
  const stent = (rate: number): LineSpec => ({
    description: "DES stent",
    category: "Implants & Devices",
    entry: "implant-des",
    implant: { deviceKind: "coronary-stent", capKey: "nppa-des" },
    qty: 1,
    rate,
    net: rate,
  });
  it("compares a stent with the device cap plus GST (AC4.6.2), at the limit no finding", () => {
    // Synthetic cap 30,000.00 plus 12% GST = 33,600.00.
    expect(summary(outcomeOf(modelOf({ docs: [finalBill([stent(3_360_000)])] }), "IMP-02"))).toBe(
      "no-finding",
    );
    const o = outcomeOf(modelOf({ docs: [finalBill([stent(3_400_000)])] }), "IMP-02");
    expect(o.results[0]).toMatchObject({
      affectedAmount: 40_000,
      reference: { list: "nppa-device-cap", itemKey: "nppa-des", value: 3_360_000 },
    });
  });

  it("compares another implant with its invoice MRP, and could not run without one (AC4.6.3)", () => {
    const plate: LineSpec = {
      description: "Bone plate",
      category: "Implants & Devices",
      rate: 900_000,
      net: 900_000,
    };
    const withInvoice = modelOf({ docs: [finalBill([plate])], evidence: [{ mrp: 800_000 }] });
    expect(outcomeOf(withInvoice, "IMP-02").results[0].reference?.list).toBe("printed-mrp");
    expect(summary(outcomeOf(modelOf({ docs: [finalBill([plate])] }), "IMP-02"))).toBe(
      "could-not-run:missing-document:implant-invoice-or-sticker",
    );
  });

  it("could not run without the cap list, and never cites any other list (BR6.12, AC4.6.5)", () => {
    const noCaps = snapshotWith(undefined, (s) => {
      (s.referenceItems as Record<string, unknown>).deviceCaps = {};
    });
    expect(
      summary(
        outcomeOf(modelOf({ docs: [finalBill([stent(9_999_999)])] }), "IMP-02", {
          snapshot: noCaps,
        }),
      ),
    ).toBe("could-not-run:no-reference-data:nppa-device-cap-list");
  });
});

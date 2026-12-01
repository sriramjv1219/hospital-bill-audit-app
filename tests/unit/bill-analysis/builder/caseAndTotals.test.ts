// Step 20: W2 steps 8 to 11 - supporting records (BR3.12), case details (BR3.9, BR3.10), the
// primary bill and stage (BR3.4, BR3.5, R-14), carried-in bills, the case total and the unassessed
// amount (BR3.6 to BR3.8, R-12), with scenarios S4, S5, S13, S14, S16 and S17. Synthetic only.
import { ageBandOf } from "@/units/bill-analysis/builder/ageBand";
import { genderOf } from "@/units/bill-analysis/builder/caseDetails";
import { placeBills } from "@/units/bill-analysis/builder/primary";
import { billTotalOf } from "@/units/bill-analysis/builder/totals";
import { HOSPITAL_HEADER, lineNamed, Scenario, type PageSpec, type V } from "./scenario";

const line = (description: string, net: V, extra: Record<string, V> = {}) => ({
  description,
  net,
  ...extra,
});

describe("case details (BR3.9, BR3.10; US3.1)", () => {
  it("pre-fills the details from the primary bill with their confidence (S1 details)", async () => {
    const s = await Scenario.create();
    await s.readFixture("final-bill-p1", "final-bill");
    await s.readFixture("final-bill-p2", "final-bill");
    await s.readFixture("discharge-summary", "discharge-summary");
    const model = await s.built("at-discharge");
    const c = model.case;
    expect([
      c.hospitalName?.value,
      c.hospitalCity?.value,
      c.admissionDate?.value,
      c.dischargeDate?.value,
    ]).toEqual(["Sample Care Hospital (synthetic)", "Bengaluru", "2026-11-01", "2026-11-04"]);
    expect(c.admissionTime?.value).toBe("2026-11-01T05:00:00Z");
    expect(c.paymentMode).toMatchObject({
      value: "cashless",
      source: "read",
      confirmed: false,
      confidence: 1,
    });
    expect(c.insurerOrTpa?.value).toBe("Example Health Insurance (synthetic)");
    expect(c.treatmentType).toBeUndefined();
    expect(c.patientAgeBand).toBe("30-39");
    expect(c.patientGender).toBe("female");
    expect(c.detailsConfirmed).toBe(false);
    expect(c.billStage).toBe("at-discharge");
    expect(model.consistencyIssues).toEqual([]);
  });

  it("falls back to another bill, then the discharge summary, and leaves an absent field empty (AC3.1.3)", async () => {
    const s = await Scenario.create();
    await s.page({
      documentType: "final-bill",
      header: { billNumber: "SYN-9001" },
      lines: [line("Consultation fee", "1.00")],
    });
    await s.page({
      documentType: "pharmacy-bill",
      header: { hospitalName: "Synthetic Pharmacy" },
      lines: [line("Paracetamol 500 mg tablet", "2.00")],
    });
    await s.page({
      documentType: "discharge-summary",
      summary: { admissionDate: "01-Nov-2026", dischargeDate: "04 Nov 2026" },
    });
    const c = (await s.built()).case;
    expect(c.hospitalName?.value).toBe("Synthetic Pharmacy");
    expect(c.admissionDate?.value).toBe("2026-11-01");
    expect(c.dischargeDate?.value).toBe("2026-11-04");
    expect(c.hospitalCity).toBeUndefined();
    expect(c.paymentMode).toBeUndefined();
  });

  it("sets treatment type and payment mode only from explicit words; a TPA with an approved amount is cashless", async () => {
    const s = await Scenario.create();
    await s.page({
      documentType: "final-bill",
      header: {
        billNumber: "SYN-9002",
        admissionType: "Emergency admission",
        paymentMode: "UPI",
        insurerOrTpa: "Example TPA (synthetic)",
      },
      lines: [line("Consultation fee", "1.00")],
      totals: { insurerApproved: "40,000.00" },
    });
    const c = (await s.built()).case;
    expect(c.treatmentType?.value).toBe("emergency");
    expect(c.paymentMode).toMatchObject({ value: "cashless", source: "derived" });
  });

  it("keeps a low or unparsed date held but without a value, and a low gender out (BR2.5, BR3.10)", async () => {
    const s = await Scenario.create();
    await s.page({
      documentType: "final-bill",
      header: {
        billNumber: "SYN-9003",
        admissionDate: "31/02/2026",
        dischargeDate: ["04/11/2026", 0.6],
        patientGender: ["F", 0.5],
        patientAge: ["34", 0.5],
      },
      lines: [line("Consultation fee", "1.00")],
    });
    const c = (await s.built()).case;
    expect(c.admissionDate?.value).toBeUndefined();
    expect(c.admissionDate?.confidence).toBeLessThan(0.85);
    expect(c.dischargeDate).toMatchObject({ value: "2026-11-04", confidence: 0.6 });
    expect(c.patientGender).toBeUndefined();
    expect(c.patientAgeBand).toBeUndefined();
  });

  it("derives 10-year age bands and the three genders only", () => {
    expect(["34", "30", "39 Yrs", "0", "6 months", "10 days", "120"].map(ageBandOf)).toEqual([
      "30-39",
      "30-39",
      "30-39",
      "0-9",
      "0-9",
      "0-9",
      "120-129",
    ]);
    expect(ageBandOf("121")).toBeUndefined();
    expect(ageBandOf("adult")).toBeUndefined();
    expect(["F", "female", "Male", "m", "Other", "TG", "unknown"].map(genderOf)).toEqual([
      "female",
      "female",
      "male",
      "male",
      "other",
      "other",
      undefined,
    ]);
  });
});

describe("primary bill and bill stage (BR3.4, BR3.5, R-14)", () => {
  const final = { documentType: "final-bill", role: "primary-hospital" as const };
  const interim = (billDate: string) => ({
    documentType: "interim-bill",
    role: "interim-hospital" as const,
    billDate,
  });
  const pharmacy = { documentType: "pharmacy-bill", role: "pharmacy" as const };

  it.each([
    ["at-discharge", false],
    ["already-paid", false],
    ["still-in-hospital", true],
    [undefined, false],
  ] as const)(
    "with a final bill and stage %p: final primary, interims reference-only, mismatch %p",
    (stage, mismatch) => {
      const placed = placeBills([interim("2026-11-02"), final, pharmacy], stage);
      expect(placed.primaryIndex).toBe(1);
      expect(placed.placements).toEqual([
        { role: "interim-hospital", checked: false, inCaseTotal: false },
        { role: "primary-hospital", checked: true, inCaseTotal: true },
        { role: "pharmacy", checked: true, inCaseTotal: true },
      ]);
      expect(placed.billStageMismatch).toBe(mismatch);
    },
  );

  it("with only interim bills: the latest is primary and checked, the others unchecked; at discharge it is a mismatch (S14)", () => {
    const placed = placeBills([interim("2026-11-03"), interim("2026-11-01")], "at-discharge");
    expect(placed.primaryIndex).toBe(0);
    expect(placed.placements.map((p) => [p.role, p.checked, p.inCaseTotal])).toEqual([
      ["primary-hospital", true, true],
      ["interim-hospital", false, false],
    ]);
    expect(placed.billStageMismatch).toBe(true);
    expect(placeBills([interim("2026-11-01")], "still-in-hospital").billStageMismatch).toBe(false);
    expect(placeBills([interim("2026-11-01")], undefined).billStageMismatch).toBe(false);
  });

  it("with no final or interim bill: no primary bill and no case total", async () => {
    expect(placeBills([pharmacy], "at-discharge").primaryIndex).toBeUndefined();
    const s = await Scenario.create();
    await s.page({
      documentType: "pharmacy-bill",
      lines: [line("Paracetamol 500 mg tablet", "20.00")],
      totals: { patientPayable: "20.00" },
    });
    const model = await s.built();
    expect(model.case.caseTotal).toBeUndefined();
    expect(model.billDocuments[0]).toMatchObject({ role: "pharmacy", checked: true });
  });

  it("raises the stage mismatch on the case and as an issue, never changing the primary bill (S14)", async () => {
    const s = await Scenario.create();
    await s.page({
      documentType: "interim-bill",
      header: { billNumber: "SYN-INT-1", billDate: "02/11/2026" },
      lines: [line("Room charges, general ward", "2,500.00")],
      totals: { grossTotal: "2,500.00" },
    });
    await s.page({
      documentType: "interim-bill",
      header: { billNumber: "SYN-INT-2", billDate: "03/11/2026" },
      lines: [line("Room charges, general ward", "5,000.00")],
      totals: { grossTotal: "5,000.00" },
    });
    const model = await s.built("at-discharge");
    expect(model.case.billStageMismatch).toBe(true);
    expect(model.consistencyIssues.map((i) => i.kind)).toContain("bill-stage-mismatch");
    const [first, second] = model.billDocuments;
    expect([first.checked, second.role, second.checked]).toEqual([false, "primary-hospital", true]);
    expect(model.case.caseTotal).toBe(500_000);
  });

  it("with no stage given, interim bills beside a final bill are reference-only and no mismatch is flagged (R-14)", async () => {
    const s = await Scenario.create();
    await s.readFixture("scan-interim-bill", "interim-bill");
    await s.readFixture("final-bill-p1", "final-bill");
    await s.readFixture("final-bill-p2", "final-bill");
    const model = await s.built();
    expect(model.case.billStage).toBeUndefined();
    expect(model.case.billStageMismatch).toBe(false);
    expect(model.billDocuments.find((d) => d.documentType === "interim-bill")).toMatchObject({
      checked: false,
      inCaseTotal: false,
    });
    expect(model.case.caseTotal).toBe(5_000_000);
  });
});

describe("bill totals, carried-in bills and the case total (BR3.6, BR3.7)", () => {
  it("takes the net total, else gross less discounts plus round-off, else payable plus credits", () => {
    const v = (value: number) => ({ value, printed: "", confidence: 1, confirmed: false });
    const none = { sectionSubtotals: [], pageCarryForwards: [] };
    expect(billTotalOf({ ...none, netTotal: v(900), grossTotal: v(1000) })).toBe(900);
    expect(billTotalOf({ ...none, grossTotal: v(1000), discounts: v(100), roundOff: v(-5) })).toBe(
      895,
    );
    expect(
      billTotalOf({ ...none, patientPayable: v(300), advances: v(200), amountPaid: v(100) }),
    ).toBe(600);
    expect(billTotalOf(none)).toBeUndefined();
  });

  it("carries a pharmacy bill in by a final-bill line and leaves it out of the case total (S5)", async () => {
    const s = await Scenario.create();
    await s.readFixture("scan-interim-bill", "interim-bill");
    await s.page({
      documentType: "interim-bill",
      header: { billNumber: "SYN-INT-0400", billDate: "01/11/2026" },
      lines: [line("Room charges, general ward", "2,500.00")],
      totals: { patientPayable: "2,500.00" },
    });
    await s.readFixture("photo-pharmacy-bill", "pharmacy-bill");
    await s.page({
      documentType: "final-bill",
      header: { ...HOSPITAL_HEADER, billNumber: "SYN-1101", billDate: "04/11/2026" },
      lines: [
        line("Room charges, general ward", "7,500.00"),
        line("Pharmacy as per bill SYN-PH-0077", "291.00"),
        line("Consultation fee", "2,400.00"),
      ],
      totals: { grossTotal: "10,191.00", patientPayable: "10,191.00" },
    });
    await s.readFixture("payment-receipt", "payment-receipt");
    const model = await s.built("at-discharge");
    const pharmacy = model.billDocuments.find((d) => d.role === "pharmacy")!;
    const carry = lineNamed(model, "Pharmacy as per bill SYN-PH-0077");
    expect(carry.lineKind).toBe("carry-in");
    expect(pharmacy).toMatchObject({
      carriedInByLineId: carry.lineId,
      inCaseTotal: false,
      checked: true,
    });
    expect(
      model.billDocuments
        .filter((d) => d.documentType === "interim-bill")
        .every((d) => !d.checked && !d.inCaseTotal),
    ).toBe(true);
    expect(model.case.caseTotal).toBe(1_019_100);
    expect(model.paymentReceipts).toHaveLength(1);
    // The pharmacy bill's smudged line is unread money of a checked bill (S5, S4).
    expect(pharmacy.unassessedAmount).toBe(14_000);
  });

  it("adds a separate bill that is not carried in to the case total", async () => {
    const s = await Scenario.create();
    await s.page({
      documentType: "final-bill",
      header: { billNumber: "SYN-1201" },
      lines: [line("Consultation fee", "1,000.00")],
      totals: { netTotal: "1,000.00" },
    });
    await s.page({
      documentType: "pharmacy-bill",
      header: { billNumber: "SYN-PH-1201" },
      lines: [line("Paracetamol 500 mg tablet", "20.00")],
      totals: { netTotal: "20.00" },
    });
    const model = await s.built();
    expect(model.case.caseTotal).toBe(102_000);
    expect(model.billDocuments[1].carriedInByLineId).toBeUndefined();
  });

  it("does not carry a bill in when the amounts differ by more than the tolerance", async () => {
    const s = await Scenario.create();
    await s.page({
      documentType: "final-bill",
      header: { billNumber: "SYN-1301" },
      lines: [line("Pharmacy as per bill", "300.00")],
      totals: { netTotal: "300.00" },
    });
    await s.page({
      documentType: "pharmacy-bill",
      header: { billNumber: "SYN-PH-1301" },
      lines: [line("Paracetamol 500 mg tablet", "298.00")],
      totals: { netTotal: "298.00" },
    });
    const model = await s.built();
    expect(lineNamed(model, "Pharmacy as per bill").lineKind).toBe("charge");
    expect(model.case.caseTotal).toBe(59_800);
  });
});

describe("unassessed amount (BR3.8; R-12; S4, S13, S16, S17)", () => {
  async function build(spec: Partial<PageSpec>) {
    const s = await Scenario.create();
    await s.page({
      documentType: "final-bill",
      header: { ...HOSPITAL_HEADER, billNumber: "SYN-U" },
      ...spec,
    });
    return s.built();
  }

  it("is 0 with no unread line, whatever the gap to the total (a gap is a calculation matter)", async () => {
    const model = await build({
      lines: [line("Consultation fee", "1,000.00")],
      totals: { grossTotal: "1,500.00" },
    });
    expect(model.case.unassessedAmount).toBe(0);
    expect(model.billDocuments[0].totalBasis).toBe("none");
  });

  it("is the line's readable amount for a Devanagari line (S4)", async () => {
    const s = await Scenario.create();
    await s.readFixture("final-bill-devanagari", "final-bill");
    const model = await s.built();
    expect(model.unreadLines).toMatchObject([{ reason: "non-latin-script", amount: 120_000 }]);
    expect(model.case.unassessedAmount).toBe(120_000);
    expect(model.lines.some((l) => /[ऀ-ॿ]/.test(l.originalDescription))).toBe(false);
  });

  it("measures before the bill-level discount when the unread amount cannot be read (S13)", async () => {
    const model = await build({
      lines: [line("Room charges, general ward", "30,000.00"), line("Surgeon fee", "18,800.00")],
      unread: [{}],
      totals: { grossTotal: "50,000.00", billDiscount: "2,000.00", netTotal: "48,000.00" },
    });
    expect(model.case.unassessedAmount).toBe(120_000);
    const netOnly = await build({
      lines: [line("Room charges, general ward", "30,000.00"), line("Surgeon fee", "18,800.00")],
      unread: [{}],
      totals: { billDiscount: "2,000.00", netTotal: "48,000.00" },
    });
    expect(netOnly.case.unassessedAmount).toBe(120_000);
  });

  it.each([
    ["line-level discount (S16)", { gross: "10,000.00", discount: "1,000.00", net: "9,000.00" }],
    ["line-level tax (S17)", { gross: "10,000.00", tax: "500.00", net: "10,500.00" }],
  ])(
    "matches the gross basis with a %s, with and without an unread line (R-12)",
    async (_name, cells) => {
      const lines = [
        { description: "Operation theatre charges", ...cells },
        line("Consultation fee", "5,000.00"),
      ];
      const clean = await build({ lines, totals: { grossTotal: "15,000.00" } });
      expect(clean.billDocuments[0].totalBasis).toBe("gross");
      expect(clean.consistencyIssues.filter((i) => i.kind === "possible-misread")).toEqual([]);
      const withUnread = await build({ lines, unread: [{}], totals: { grossTotal: "16,200.00" } });
      expect(withUnread.case.unassessedAmount).toBe(120_000);
      const readable = await build({
        lines,
        unread: [{ amountText: "1,200.00" }],
        totals: { grossTotal: "16,200.00" },
      });
      expect(readable.case.unassessedAmount).toBe(120_000);
    },
  );

  it("matches the net basis when the gross total is printed after line discounts (R-12)", async () => {
    const model = await build({
      lines: [
        {
          description: "Operation theatre charges",
          gross: "10,000.00",
          discount: "1,000.00",
          net: "9,000.00",
        },
        line("Consultation fee", "5,000.00"),
      ],
      totals: { grossTotal: "14,000.00" },
    });
    expect(model.billDocuments[0].totalBasis).toBe("net");
  });

  it("counts only the readable amounts when the bill prints no total", async () => {
    const model = await build({
      lines: [line("Consultation fee", "1.00")],
      unread: [{ amountText: "5.00" }, {}],
    });
    expect(model.case.unassessedAmount).toBe(500);
  });
});

describe("supporting records (BR3.12; US3.11)", () => {
  it("builds the clinical summary, the receipts and a ranged estimate from their own documents", async () => {
    const s = await Scenario.create();
    await s.readFixture("photo-discharge-summary", "discharge-summary");
    await s.readFixture("payment-receipt", "payment-receipt");
    await s.readFixture("package-estimate", "estimate");
    const model = await s.built();
    const cs = model.clinicalSummary!;
    expect(cs.diagnosis.map((d) => d.value)).toEqual(["Acute appendicitis (synthetic)"]);
    expect(cs.procedures.map((d) => d.value)).toEqual(["Laparoscopic appendectomy"]);
    expect([cs.admissionDate?.value, cs.dischargeDate?.value, cs.signaturesPresent]).toEqual([
      "2026-11-01",
      "2026-11-04",
      "yes",
    ]);
    expect(model.paymentReceipts[0]).toMatchObject({
      receiptNumber: "SYN-R-5001",
      kind: "payment",
      amount: { value: 2_000_000 },
      date: { value: "2026-11-02" },
    });
    expect(model.packageTerms).toMatchObject({
      sourceDocument: "estimate",
      priceKind: "estimate-range",
      packagePrice: { value: 15_000_000 },
      priceHigh: { value: 18_000_000 },
    });
  });

  it("prefers a package letter to an estimate; a single stated price is fixed, an approximate one is not", async () => {
    const s = await Scenario.create();
    await s.page({
      documentType: "estimate",
      header: { packageName: "Synthetic package", estimateKind: "Approximate cost" },
      totals: { packagePrice: "1,00,000.00" },
    });
    await s.page({
      documentType: "package-letter",
      header: { packageName: "Synthetic package" },
      totals: { packagePrice: "90,000.00", packageDays: "3" },
      summary: { inclusion: "Room rent", exclusion: "Implants" },
    });
    const terms = (await s.built()).packageTerms!;
    expect(terms).toMatchObject({
      sourceDocument: "package-letter",
      priceKind: "fixed",
      packagePrice: { value: 9_000_000 },
      packageDays: { value: 3 },
    });
    expect(terms.inclusions.map((i) => i.value)).toEqual(["Room rent"]);
    expect(terms.exclusions.map((i) => i.value)).toEqual(["Implants"]);
    const t = await Scenario.create();
    await t.page({
      documentType: "estimate",
      header: { estimateKind: "Approximate cost" },
      totals: { packagePrice: "1,00,000.00" },
    });
    expect((await t.built()).packageTerms?.priceKind).toBe("estimate-approximate");
  });

  it("takes package wording from the bill only when no letter or estimate exists; none without wording", async () => {
    const s = await Scenario.create();
    await s.page({
      documentType: "final-bill",
      header: { billNumber: "SYN-P1", packageName: "Synthetic package", packagePrice: "75,000.00" },
      lines: [line("Synthetic package", "75,000.00")],
    });
    expect((await s.built()).packageTerms).toMatchObject({
      sourceDocument: "bill",
      priceKind: "fixed",
    });
    const t = await Scenario.create();
    await t.page({
      documentType: "final-bill",
      header: { billNumber: "SYN-P2" },
      lines: [line("Laparoscopic appendectomy package", "75,000.00")],
    });
    expect((await t.built()).packageTerms).toBeUndefined();
  });

  it("records receipt kinds and periods in the summary, and signatures as not reported when silent", async () => {
    const s = await Scenario.create();
    await s.page({
      documentType: "payment-receipt",
      header: { receiptKind: "Advance deposit" },
      totals: { amount: "5,000.00" },
    });
    await s.page({ documentType: "payment-receipt", totals: { refund: "500.00" } });
    await s.page({ documentType: "payment-receipt", header: { receiptNumber: "R-0" } });
    await s.page({
      documentType: "discharge-summary",
      summary: {
        icuPeriod: "01/11/2026 to 02/11/2026",
        wardFrom: "02/11/2026",
        investigation: "CBC",
        procedureDate: "02/11/2026",
      },
    });
    const model = await s.built();
    expect(model.paymentReceipts.map((r) => r.kind)).toEqual(["advance", "refund"]);
    const cs = model.clinicalSummary!;
    expect(cs.icuPeriods.map((p) => [p.from.value, p.to?.value])).toEqual([
      ["2026-11-01", "2026-11-02"],
    ]);
    expect(cs.wardPeriods.map((p) => [p.from.value, p.to])).toEqual([["2026-11-02", undefined]]);
    expect(cs.notedInvestigations).toEqual(["CBC"]);
    expect(cs.signaturesPresent).toBe("not-reported");
  });
});

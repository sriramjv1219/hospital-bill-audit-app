// Step 20: scenarios S2, S5, S11 and S14 run with and without an unread line (S4, S13, S16 and S17
// are in caseAndTotals.test.ts). An unread line never reaches a line, is counted once in the
// unassessed amount of its checked bill only, and stops the section and total arithmetic that
// would hold it (BR1.4, BR3.8, BR5.1). Synthetic bills only.
import { HOSPITAL_HEADER, lineNamed, Scenario, type PageSpec, type V } from "./scenario";

const line = (description: string, net: V, extra: Record<string, V> = {}) => ({
  description,
  net,
  ...extra,
});
const UNREAD = [{ amountText: "1,200.00" }];

describe.each([
  ["without", []],
  ["with", UNREAD],
] as const)("scenarios %s an unread line", (variant, unread) => {
  const extra = variant === "with" ? 120_000 : 0;

  it("S2: a low amount gives a CAL-01 misread; CAL-02 only when no unread line sits in its section", async () => {
    const s = await Scenario.create();
    await s.page({
      documentType: "final-bill",
      header: { ...HOSPITAL_HEADER, billNumber: "SYN-V-S2" },
      lines: [
        { description: "Pharmacy" },
        line("Paracetamol 500 mg tablet", ["80.00", 0.6], { quantity: "10", rate: "2.00" }),
        line("Ceftriaxone 1 g injection", "220.00"),
        line("Sub total", "240.00"),
      ],
      unread: [...unread],
    });
    const model = await s.built();
    const checks = model.consistencyIssues
      .filter((i) => i.kind === "possible-misread")
      .map((i) => i.checkId);
    expect(checks).toEqual(variant === "with" ? ["chk_cal-01"] : ["chk_cal-01", "chk_cal-02"]);
    expect(model.case.unassessedAmount).toBe(extra);
    expect(model.unreadLines.map((u) => u.billSection)).toEqual(
      variant === "with" ? ["Pharmacy"] : [],
    );
  });

  it("S5: the carried-in pharmacy bill stays out of the case total; its unread money is its own", async () => {
    const s = await Scenario.create();
    await s.page({
      documentType: "final-bill",
      header: { ...HOSPITAL_HEADER, billNumber: "SYN-V-S5", billDate: "04/11/2026" },
      lines: [
        line("Room charges, general ward", "7,500.00"),
        line("Pharmacy as per bill SYN-PH-V5", "1,351.00"),
      ],
      totals: { grossTotal: "8,851.00" },
    });
    await s.page({
      documentType: "interim-bill",
      header: { billNumber: "SYN-INT-V5", billDate: "02/11/2026" },
      lines: [line("Room charges, general ward", "2,500.00")],
      totals: { grossTotal: "2,500.00" },
      unread: [...unread],
    });
    const pharmacy: PageSpec = {
      documentType: "pharmacy-bill",
      header: { billNumber: "SYN-PH-V5" },
      lines: [line("Pantoprazole 40 mg tablet", variant === "with" ? "151.00" : "1,351.00")],
      totals: { patientPayable: "1,351.00" },
      unread: [...unread],
    };
    await s.page(pharmacy);
    const model = await s.built("at-discharge");
    const doc = model.billDocuments.find((d) => d.role === "pharmacy")!;
    expect(doc.inCaseTotal).toBe(false);
    expect(lineNamed(model, "Pharmacy as per bill SYN-PH-V5").lineKind).toBe("carry-in");
    expect(model.case.caseTotal).toBe(885_100);
    expect(doc.unassessedAmount).toBe(extra);
    // The reference-only interim bill's unread line is never counted.
    expect(model.case.unassessedAmount).toBe(extra);
  });

  it("S11: a page uploaded twice is built once and its unread line counted once", async () => {
    const s = await Scenario.create();
    const spec: PageSpec = {
      documentType: "final-bill",
      header: { ...HOSPITAL_HEADER, billNumber: "SYN-V-S11" },
      lines: [line("Room charges, general ward", "2,500.00"), line("Consultation fee", "1,200.00")],
      totals: { grossTotal: variant === "with" ? "4,900.00" : "3,700.00" },
      unread: [...unread],
    };
    await s.page(spec);
    await s.page(spec);
    const model = await s.built();
    expect(model.lines).toHaveLength(2);
    expect(model.unreadLines).toHaveLength(unread.length);
    expect(model.case.unassessedAmount).toBe(extra);
    expect(model.consistencyIssues.filter((i) => i.kind === "duplicate-page")).toHaveLength(1);
  });

  it("S14: only interim bills at discharge; the latest is checked and only its unread money counts", async () => {
    const s = await Scenario.create();
    await s.page({
      documentType: "interim-bill",
      header: { billNumber: "SYN-V-I1", billDate: "02/11/2026" },
      lines: [line("Room charges, general ward", "2,500.00")],
      unread: [{ amountText: "999.00" }],
    });
    await s.page({
      documentType: "interim-bill",
      header: { billNumber: "SYN-V-I2", billDate: "03/11/2026" },
      lines: [line("Room charges, general ward", "5,000.00")],
      unread: [...unread],
    });
    const model = await s.built("at-discharge");
    expect(model.case.billStageMismatch).toBe(true);
    expect(model.billDocuments.map((d) => [d.role, d.checked])).toEqual([
      ["interim-hospital", false],
      ["primary-hospital", true],
    ]);
    expect(model.case.unassessedAmount).toBe(extra);
  });
});

// Step 20: W2 steps 2 to 6 - pages in order, duplicate pages (BR1.6), documents (BR3.3), lines,
// sections, totals rows and values (BR1.4, BR1.5, BR3.2, BR4.1). Synthetic bills only.
import { newId } from "@/contracts/server/ids/newId";
import { billRoleOf } from "@/units/bill-analysis/builder/documents";
import { HOSPITAL_HEADER, lineNamed, Scenario, type V } from "./scenario";

const row = (description: string, net: V, extra: Record<string, V> = {}) => ({
  description,
  net,
  ...extra,
});

describe("duplicate pages (BR1.6)", () => {
  it("builds an exact copy of a page once and raises one duplicate-page issue naming both files (S11)", async () => {
    const s = await Scenario.create();
    const spec = {
      documentType: "final-bill",
      header: { ...HOSPITAL_HEADER, billNumber: "SYN-5001" },
      lines: [row("Room charges, general ward", "2,500.00"), row("Consultation fee", "1,200.00")],
      totals: { grossTotal: "3,700.00" },
    };
    const first = await s.page(spec);
    const copy = await s.page(spec);
    const model = await s.built();
    expect(model.lines).toHaveLength(2);
    const issues = model.consistencyIssues.filter((i) => i.kind === "duplicate-page");
    expect(issues).toHaveLength(1);
    expect(issues[0].fileIds).toEqual([first.fileId, copy.fileId]);
    expect(issues[0].issueId).toBe(`duplicate-page:${copy.pageId}`);
  });

  it("finds a near copy photographed twice with small reading differences (S11)", async () => {
    const s = await Scenario.create();
    const lines = Array.from({ length: 10 }, (_, i) =>
      row(`Synthetic service ${i}`, `${100 + i}.00`),
    );
    const header = { ...HOSPITAL_HEADER, billNumber: "SYN-5002" };
    await s.page({
      documentType: "final-bill",
      header,
      lines,
      pageOfPage: { current: 1, total: 1 },
    });
    const blurred = [...lines];
    blurred[3] = row("Synthetlc service 3", "103.00");
    await s.page({
      documentType: "final-bill",
      header: { ...header, hospitalCity: "Bengalurn" },
      lines: blurred,
      pageOfPage: { current: 1, total: 1 },
    });
    const model = await s.built();
    expect(model.lines).toHaveLength(10);
    expect(model.consistencyIssues.filter((i) => i.kind === "duplicate-page")).toHaveLength(1);
  });

  it("keeps two different pages of one bill, and a page whose rows mostly differ", async () => {
    const s = await Scenario.create();
    const header = { ...HOSPITAL_HEADER, billNumber: "SYN-5003" };
    const a = Array.from({ length: 10 }, (_, i) => row(`Service A${i}`, "10.00"));
    const b = a.map((r, i) => (i < 8 ? row(`Service B${i}`, "10.00") : r));
    await s.page({ documentType: "final-bill", header, lines: a });
    await s.page({ documentType: "final-bill", header, lines: b });
    const model = await s.built();
    expect(model.lines).toHaveLength(20);
    expect(model.consistencyIssues.some((i) => i.kind === "duplicate-page")).toBe(false);
  });

  it("keeps the page read first, whatever the order of the files", async () => {
    const s = await Scenario.create();
    const spec = {
      documentType: "final-bill",
      header: { ...HOSPITAL_HEADER, billNumber: "SYN-5004" },
      lines: [row("Room charges, general ward", "2,500.00")],
    };
    const later = await s.page({ ...spec, readAt: "2026-11-30T11:00:00Z" });
    const earlier = await s.page({ ...spec, readAt: "2026-11-30T10:00:00Z" });
    const model = await s.built();
    expect(model.lines[0].sourceFileId).toBe(earlier.fileId);
    expect(model.consistencyIssues[0].fileIds).toEqual([earlier.fileId, later.fileId]);
  });
});

describe("documents (BR3.3)", () => {
  it("gives each document type its role, and supporting types no bill", () => {
    expect(billRoleOf("final-bill")).toBe("primary-hospital");
    expect(billRoleOf("interim-bill")).toBe("interim-hospital");
    expect(billRoleOf("pharmacy-bill")).toBe("pharmacy");
    expect(billRoleOf("summary-bill")).toBe("other-bill");
    expect(billRoleOf("ambulance-bill")).toBe("other-bill");
    expect(billRoleOf("discharge-summary")).toBeUndefined();
    expect(billRoleOf("not-a-hospital-document")).toBeUndefined();
  });

  it("joins files sharing a bill number, keeps unnumbered files apart and builds nothing from other documents", async () => {
    const s = await Scenario.create();
    const p1 = await s.page({
      documentType: "final-bill",
      header: { ...HOSPITAL_HEADER, billNumber: "SYN 6001" },
      lines: [row("Room charges, general ward", "100.00")],
      pageOfPage: { current: 1, total: 2 },
    });
    const p2 = await s.page({
      documentType: "final-bill",
      header: { billNumber: "syn-6001" },
      lines: [row("Consultation fee", "200.00")],
      pageOfPage: { current: 2, total: 2 },
    });
    await s.page({
      documentType: "pharmacy-bill",
      lines: [row("Paracetamol 500 mg tablet", "20.00")],
    });
    await s.page({
      documentType: "pharmacy-bill",
      lines: [row("Pantoprazole 40 mg tablet", "85.00")],
    });
    await s.page({ documentType: "investigation-report", lines: [row("Haemoglobin", "13.2")] });
    await s.page({ documentType: "not-a-hospital-document", lines: [row("Grocery", "99.00")] });
    const model = await s.built();
    expect(model.billDocuments.map((d) => d.documentType)).toEqual([
      "final-bill",
      "pharmacy-bill",
      "pharmacy-bill",
    ]);
    expect(model.billDocuments[0].fileIds).toEqual([p1.fileId, p2.fileId]);
    expect(model.lines.map((l) => l.originalDescription)).toEqual([
      "Room charges, general ward",
      "Consultation fee",
      "Paracetamol 500 mg tablet",
      "Pantoprazole 40 mg tablet",
    ]);
  });

  it("orders a document's pages by their printed page numbers when every page prints one", async () => {
    const s = await Scenario.create();
    const header = { ...HOSPITAL_HEADER, billNumber: "SYN-6002" };
    await s.page({
      documentType: "final-bill",
      header,
      lines: [row("Second page line", "2.00")],
      pageOfPage: { current: 2, total: 2 },
    });
    await s.page({
      documentType: "final-bill",
      header,
      lines: [row("First page line", "1.00")],
      pageOfPage: { current: 1, total: 2 },
    });
    const model = await s.built();
    expect(model.lines.map((l) => [l.originalDescription, l.order])).toEqual([
      ["First page line", 0],
      ["Second page line", 1],
    ]);
  });
});

describe("lines, sections and totals rows (BR1.4, BR1.5, BR4.1)", () => {
  it("skips repeated headings, takes sections, sends subtotal and total rows to the totals", async () => {
    const s = await Scenario.create();
    await s.page({
      documentType: "final-bill",
      header: { ...HOSPITAL_HEADER, billNumber: "SYN-7001" },
      lines: [
        { code: "Code", description: "Description", quantity: "Qty", rate: "Rate", net: "Amount" },
        { description: "Pharmacy" },
        row("Paracetamol 500 mg tablet", "20.00", { quantity: "10", rate: "2.00", code: "PH101" }),
        row("Sub Total", "20.00"),
        { description: "Room Charges" },
        row("Bed charges general ward", "2,500.00"),
        row("Round off", "-0.40"),
        row("Pharmacy return (reversal)", "-10.00"),
        row("Brought forward from page 1", "100.00"),
        row("Grand Total", "2,509.60"),
        row("Net Payable", "2,509.60"),
      ],
    });
    const model = await s.built();
    const [doc] = model.billDocuments;
    expect(model.lines.map((l) => [l.originalDescription, l.billSection, l.lineKind])).toEqual([
      ["Paracetamol 500 mg tablet", "Pharmacy", "charge"],
      ["Bed charges general ward", "Room Charges", "charge"],
      ["Round off", "Room Charges", "round-off"],
      ["Pharmacy return (reversal)", "Room Charges", "reversal"],
    ]);
    expect(lineNamed(model, "Round off").category).toBe("Discounts/Adjustments");
    expect(doc.totals.sectionSubtotals).toMatchObject([
      { section: "Pharmacy", amount: { value: 2000 } },
    ]);
    expect(doc.totals.grossTotal?.value).toBe(250_960);
    expect(doc.totals.patientPayable?.value).toBe(250_960);
    expect(doc.totals.pageCarryForwards.map((v) => v.value)).toEqual([10_000]);
  });

  it("merges a line split by a page break into one line keyed by its first row (BR1.5)", async () => {
    const s = await Scenario.create();
    const header = { ...HOSPITAL_HEADER, billNumber: "SYN-7002" };
    await s.page({
      documentType: "final-bill",
      header,
      pageOfPage: { current: 1, total: 2 },
      lines: [row("Consultation fee", "1,200.00"), { description: "Operation theatre charges" }],
    });
    await s.page({
      documentType: "final-bill",
      header,
      pageOfPage: { current: 2, total: 2 },
      lines: [
        { description: "Description", net: "Amount" },
        { quantity: "1", rate: "25,000.00", net: "25,000.00" },
        row("Surgeon fee", "15,000.00"),
      ],
    });
    const model = await s.built();
    expect(
      model.lines.map((l) => [l.originalDescription, l.netAmount.value, l.sourcePage, l.order]),
    ).toEqual([
      ["Consultation fee", 120_000, 1, 0],
      ["Operation theatre charges", 2_500_000, 1, 1],
      ["Surgeon fee", 1_500_000, 1, 2],
    ]);
    const merged = lineNamed(model, "Operation theatre charges");
    expect(merged.lineKey).toMatch(/^SYN-7002\|p1\|/);
    expect(merged.quantity?.value).toBe(1);
    expect(merged.matchStatus).toBe("name");
  });

  it("takes a heading at the foot of a page as the next page's section when that page does not continue it", async () => {
    const s = await Scenario.create();
    const header = { ...HOSPITAL_HEADER, billNumber: "SYN-7003" };
    await s.page({
      documentType: "final-bill",
      header,
      pageOfPage: { current: 1, total: 2 },
      lines: [row("Consultation fee", "1.00"), { description: "Laboratory" }],
    });
    await s.page({
      documentType: "final-bill",
      header,
      pageOfPage: { current: 2, total: 2 },
      lines: [row("Complete blood count", "450.00")],
    });
    const model = await s.built();
    expect(lineNamed(model, "Complete blood count").billSection).toBe("Laboratory");
    expect(model.lines).toHaveLength(2);
  });

  it("lists Indian-script lines and money with no description as unread, never as lines (BR1.4)", async () => {
    const s = await Scenario.create();
    await s.page({
      documentType: "final-bill",
      header: { ...HOSPITAL_HEADER, billNumber: "SYN-7004" },
      lines: [
        row("Room charges, general ward", "2,500.00"),
        row("कमरा शुल्क", "1,200.00"),
        { net: "300.00" },
        { description: "Dressing", quantity: "2" },
      ],
      unread: [{ amountText: "140.00" }, { reason: "reader-reported" }],
    });
    const model = await s.built();
    expect(model.lines.map((l) => l.originalDescription)).toEqual(["Room charges, general ward"]);
    expect(model.unreadLines.map((u) => [u.reason, u.amount])).toEqual([
      ["non-latin-script", 120_000],
      ["illegible", 30_000],
      ["illegible", undefined],
      ["illegible", 14_000],
      ["reader-reported", undefined],
    ]);
    expect(JSON.stringify(model.lines)).not.toContain("कमरा");
  });

  it("parses each value with its low-confidence mark and keeps the original description word for word (BR2, BR4.2)", async () => {
    const s = await Scenario.create();
    await s.page({
      documentType: "final-bill",
      header: { ...HOSPITAL_HEADER, billNumber: "SYN-7005" },
      lines: [
        {
          code: "PH103",
          description: "Ceftriaxone 1 g injection",
          date: "02/11/2026",
          time: "23:30",
          quantity: ["4", 0.8],
          rate: "55.00",
          gross: "220.00",
          discount: "-20.00",
          tax: "10.00",
          net: "210.00",
          mrp: "60.00",
        },
        row("Consultation fee", ["12,00", 0.99]),
      ],
    });
    const model = await s.built();
    const drug = lineNamed(model, "Ceftriaxone 1 g injection");
    expect(drug.serviceDate?.value).toBe("2026-11-02");
    expect(drug.serviceTime?.value).toBe("2026-11-02T18:00:00Z");
    expect(drug.quantity).toEqual({ value: 4, printed: "4", confidence: 0.8, confirmed: false });
    expect([
      drug.unitRate?.value,
      drug.grossAmount?.value,
      drug.discount?.value,
      drug.tax?.value,
      drug.mrp?.value,
    ]).toEqual([5500, 22_000, 2000, 1000, 6000]);
    expect(drug.toConfirm).toBe(true);
    expect(drug.confidence).toBe(0.8);
    const fee = lineNamed(model, "Consultation fee");
    expect(fee.netAmount.value).toBeUndefined();
    expect(fee.netAmount.confidence).toBeLessThan(0.85);
    expect(fee.toConfirm).toBe(true);
  });

  it("gives every line the same lineKey on a rebuild of the same readings (BR3.2)", async () => {
    const s = await Scenario.create();
    await s.readFixture("final-bill-p1", "final-bill");
    await s.readFixture("final-bill-p2", "final-bill");
    const first = await s.built();
    const second = await s.built();
    expect(second.lines.map((l) => [l.lineKey, l.lineId])).toEqual(
      first.lines.map((l) => [l.lineKey, l.lineId]),
    );
    expect(new Set(first.lines.map((l) => l.lineKey)).size).toBe(first.lines.length);
    expect(first.lines[0].lineKey.startsWith("SYN-1001|p1|")).toBe(true);
  });

  it("uses the file ID in the lineKey when no bill number is read", async () => {
    const s = await Scenario.create();
    const fileId = newId("FileId");
    await s.page({
      documentType: "pharmacy-bill",
      fileId,
      lines: [row("Paracetamol 500 mg tablet", "20.00"), row("Paracetamol 500 mg tablet", "20.00")],
    });
    const model = await s.built();
    expect(model.lines.every((l) => l.lineKey.startsWith(`${fileId}|p1|`))).toBe(true);
    expect(new Set(model.lines.map((l) => l.lineKey)).size).toBe(2);
  });
});

describe("lines to confirm (BR2.7)", () => {
  it("holds a line with a low description or one low amount, and not a settled line", async () => {
    const s = await Scenario.create();
    await s.page({
      documentType: "final-bill",
      header: { ...HOSPITAL_HEADER, billNumber: "SYN-BR27" },
      lines: [
        { description: ["Synthetic smudged item", 0.5], net: "100.00" },
        row("Consultation fee", ["1,200.00", 0.6]),
        row("Room charges, general ward", "2,500.00"),
      ],
    });
    const model = await s.built();
    expect(lineNamed(model, "Synthetic smudged item").toConfirm).toBe(true);
    expect(lineNamed(model, "Consultation fee").toConfirm).toBe(true);
    expect(lineNamed(model, "Room charges, general ward").toConfirm).toBe(false);
  });
});

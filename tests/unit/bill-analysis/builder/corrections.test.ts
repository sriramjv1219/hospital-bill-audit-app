// Step 20: W3 confirming case details (BR2.6, BR3.11; US3.1, US3.4) and W4 fixing or confirming a
// line (BR5.2, BR5.5 to BR5.8; US3.5; S2 second part, S9). Synthetic bills only.
import { newId } from "@/contracts/server/ids/newId";
import { parseCorrection, parsePaiseText } from "@/units/bill-analysis/builder/lineState";
import { linesViewOf } from "@/units/bill-analysis/views/views";
import { HOSPITAL_HEADER, lineNamed, Scenario, type V } from "./scenario";

const code = (r: { ok: boolean; error?: { code: string } }) => (r.ok ? "OK" : r.error!.code);
const line = (description: string, net: V, extra: Record<string, V> = {}) => ({
  description,
  net,
  ...extra,
});

async function finalBill() {
  const s = await Scenario.create();
  await s.readFixture("final-bill-p1", "final-bill");
  await s.readFixture("final-bill-p2", "final-bill");
  return s;
}

describe("confirming case details (W3; BR2.6, BR3.11)", () => {
  it("confirms unchanged values as read and changed values as the family's, with confidence 1", async () => {
    const s = await finalBill();
    await s.built();
    expect(
      code(
        await s.confirmCase({
          hospitalName: "Sample Care Hospital (synthetic)",
          hospitalCity: "Mysuru",
        }),
      ),
    ).toBe("OK");
    const c = (await s.model()).case;
    expect(c.hospitalName).toMatchObject({
      value: "Sample Care Hospital (synthetic)",
      source: "read",
      confirmed: true,
      confidence: 1,
    });
    expect(c.hospitalCity).toMatchObject({
      value: "Mysuru",
      source: "family",
      confirmed: true,
      confidence: 1,
    });
    expect(c.detailsConfirmed).toBe(true);
  });

  it("holds the details unconfirmed while a gate field is low, and a low time never holds them (R-13)", async () => {
    const s = await Scenario.create();
    await s.page({
      documentType: "final-bill",
      header: {
        ...HOSPITAL_HEADER,
        billNumber: "SYN-C1",
        admissionDate: ["01/11/2026", 0.6],
        admissionTime: ["10:30", 0.3],
      },
      lines: [line("Consultation fee", "1.00")],
    });
    await s.built();
    expect(code(await s.confirmCase({ hospitalName: "Sample Care Hospital (synthetic)" }))).toBe(
      "OK",
    );
    expect((await s.model()).case.detailsConfirmed).toBe(false);
    expect(code(await s.confirmCase({ admissionDate: "2026-11-01" }))).toBe("OK");
    const c = (await s.model()).case;
    expect(c.admissionDate).toMatchObject({ source: "read", confirmed: true });
    expect(c.admissionTime?.confirmed).toBe(false);
    expect(c.detailsConfirmed).toBe(true);
  });

  it("lets an empty gate field stay empty without blocking the confirmation", async () => {
    const s = await Scenario.create();
    await s.page({
      documentType: "final-bill",
      header: { billNumber: "SYN-C2" },
      lines: [line("Consultation fee", "1.00")],
    });
    await s.built();
    expect(code(await s.confirmCase({ treatmentType: "planned" }))).toBe("OK");
    const c = (await s.model()).case;
    expect(c.detailsConfirmed).toBe(true);
    expect(c.hospitalName).toBeUndefined();
    expect(c.treatmentType).toMatchObject({ value: "planned", source: "family" });
  });

  it("stores a changed bill stage, which the next rebuild uses; a newer intake answer then wins (AC3.1.4)", async () => {
    const s = await Scenario.create();
    await s.page({
      documentType: "interim-bill",
      header: { billNumber: "SYN-I1" },
      lines: [line("Room charges, general ward", "100.00")],
    });
    expect((await s.built("at-discharge")).case.billStageMismatch).toBe(true);
    expect(code(await s.confirmCase({ billStage: "still-in-hospital" }))).toBe("OK");
    expect((await s.model()).case.billStage).toBe("still-in-hospital");
    const rebuilt = await s.built("at-discharge");
    expect([rebuilt.case.billStage, rebuilt.case.billStageMismatch]).toEqual([
      "still-in-hospital",
      false,
    ]);
    const newer = await s.built("already-paid");
    expect([newer.case.billStage, newer.case.billStageMismatch]).toEqual(["already-paid", true]);
  });

  it("re-applies the confirmation on a rebuild and refuses without a case or after deletion", async () => {
    const s = await finalBill();
    expect(code(await s.confirmCase({ hospitalCity: "Mysuru" }))).toBe("NOT_FOUND");
    await s.built();
    await s.confirmCase({ hospitalCity: "Mysuru" });
    await s.confirmCase({ paymentMode: "reimbursement" });
    const rebuilt = await s.built();
    expect([
      rebuilt.case.hospitalCity?.value,
      rebuilt.case.paymentMode?.value,
      rebuilt.case.detailsConfirmed,
    ]).toEqual(["Mysuru", "reimbursement", true]);
    await s.parts.store.closeSession(s.sessionId);
    expect(code(await s.confirmCase({ hospitalCity: "X" }))).toBe("SESSION_INVALID");
  });
});

describe("fixing or confirming a line (W4; BR5.5 to BR5.8)", () => {
  it("records a correction with old and new value, marks the line corrected and confirmed (S9, AC3.5.3)", async () => {
    const s = await finalBill();
    const room = lineNamed(await s.built(), "Room charges, general ward");
    const result = await s.correct(room.lineId, "netAmount", "700000");
    expect(code(result)).toBe("OK");
    const model = await s.model();
    const fixed = lineNamed(model, "Room charges, general ward");
    expect(fixed.netAmount).toEqual({
      value: 700_000,
      printed: "7,500.00",
      confidence: 1,
      confirmed: true,
    });
    expect([fixed.correctedByUser, fixed.confirmed, fixed.toConfirm]).toEqual([true, true, false]);
    expect(model.lineCorrections).toEqual([
      expect.objectContaining({
        field: "netAmount",
        oldValue: "750000",
        newValue: "700000",
        kind: "correction",
        correctedAt: "2026-11-30T12:00:00Z",
        lineKey: room.lineKey,
      }),
    ]);
    expect(result.ok && model.lineCorrections[0].correctionId).toBe(
      result.ok && result.value.correctionId,
    );
    expect(model.case.caseTotal).toBe(5_000_000);
  });

  it("records an unchanged value as a confirmation that does not mark the line corrected (BR5.6)", async () => {
    const s = await finalBill();
    const room = lineNamed(await s.built(), "Room charges, general ward");
    expect(code(await s.correct(room.lineId, "quantity", "3.000"))).toBe("OK");
    const model = await s.model();
    expect(lineNamed(model, "Room charges, general ward")).toMatchObject({
      correctedByUser: false,
      confirmed: true,
      quantity: { value: 3, confirmed: true },
    });
    expect(model.lineCorrections[0].kind).toBe("confirmation");
  });

  it("changes nothing for a value that does not parse, or a field outside the contract (BR5.5, BR5.8)", async () => {
    const s = await finalBill();
    const before = await s.built();
    const room = lineNamed(before, "Room charges, general ward");
    for (const [field, value] of [
      ["netAmount", "seven thousand"],
      ["grossAmount", "-500"],
      // CN-FU6: printed amounts are refused; only whole paise in decimal text is taken.
      ["netAmount", "1,840"],
      ["netAmount", "1840.00"],
      ["netAmount", "₹7,000.00"],
      ["unitRate", "1.250"],
      ["serviceDate", "31/02/2026"],
      ["quantity", "2.0001"],
      ["category", "Food"],
      ["description", "   "],
    ]) {
      expect(code(await s.correct(room.lineId, field, value))).toBe("VALIDATION_FAILED");
    }
    expect(code(parseCorrection("quantity", "2 tabs"))).toBe("VALIDATION_FAILED");
    expect(await s.model()).toEqual(before);
  });

  it("answers NOT_FOUND for a line of another session or no line at all, and SESSION_INVALID after deletion", async () => {
    const a = await finalBill();
    const b = await finalBill();
    const theirs = (await b.built()).lines[0];
    await a.built();
    expect(code(await a.correct(theirs.lineId, "netAmount", "100"))).toBe("NOT_FOUND");
    expect(code(await a.correct(newId("LineId"), "netAmount", "100"))).toBe("NOT_FOUND");
    const fresh = await Scenario.create();
    expect(code(await fresh.correct(theirs.lineId, "netAmount", "100"))).toBe("NOT_FOUND");
    expect((await b.model()).lines[0]).toEqual(theirs);
    await a.parts.store.closeSession(a.sessionId);
    expect(code(await a.correct(theirs.lineId, "netAmount", "100"))).toBe("SESSION_INVALID");
  });

  it("re-matches a line after a description fix, keeping the original text word for word (BR4.2, BR5.7)", async () => {
    const s = await Scenario.create();
    await s.page({
      documentType: "final-bill",
      header: { ...HOSPITAL_HEADER, billNumber: "SYN-L1" },
      lines: [line("Surgen fe", "15,000.00")],
    });
    const before = await s.built();
    expect(before.lines[0].matchStatus).toBe("unmatched");
    expect(code(await s.correct(before.lines[0].lineId, "description", "Surgeon fee"))).toBe("OK");
    const after = (await s.model()).lines[0];
    expect([
      after.originalDescription,
      after.familyDescription,
      after.standardDescription,
      after.category,
      after.matchStatus,
      after.feeType,
    ]).toEqual(["Surgen fe", "Surgeon fee", "Surgeon fee", "Professional Fees", "name", "surgeon"]);
    const unmatched = (await s.model()).consistencyIssues.find((i) => i.kind === "unmatched-line");
    expect(unmatched?.resolved).toBe(true);
  });

  it("keeps the family's category after a later description fix (BR5.7)", async () => {
    const s = await Scenario.create();
    await s.page({
      documentType: "final-bill",
      header: { ...HOSPITAL_HEADER, billNumber: "SYN-L2" },
      lines: [line("Surgen fe", "15,000.00")],
    });
    const id = (await s.built()).lines[0].lineId;
    expect(code(await s.correct(id, "category", "OT & Procedure"))).toBe("OK");
    expect((await s.model()).lines[0]).toMatchObject({
      category: "OT & Procedure",
      matchStatus: "family",
    });
    expect(code(await s.correct(id, "description", "Surgeon fee"))).toBe("OK");
    const after = (await s.model()).lines[0];
    expect([after.category, after.matchStatus, after.standardDescription]).toEqual([
      "OT & Procedure",
      "family",
      undefined,
    ]);
    const rebuilt = (await s.built()).lines[0];
    expect([rebuilt.category, rebuilt.matchStatus, rebuilt.familyDescription]).toEqual([
      "OT & Procedure",
      "family",
      "Surgeon fee",
    ]);
  });

  it("keeps the catalogue entry on a category fix only when its category is the family's", async () => {
    const s = await finalBill();
    const fee = lineNamed(await s.built(), "Consultation fee");
    await s.correct(fee.lineId, "category", "Professional Fees");
    expect(lineNamed(await s.model(), "Consultation fee")).toMatchObject({
      catalogueEntryId: "fee-consultation",
      matchStatus: "family",
    });
    await s.correct(fee.lineId, "category", "Nursing");
    const after = lineNamed(await s.model(), "Consultation fee");
    expect([after.catalogueEntryId, after.standardDescription, after.category]).toEqual([
      undefined,
      undefined,
      "Nursing",
    ]);
  });

  it("resolves a possible misread once its value is confirmed, and judges the arithmetic again (S2, BR5.2)", async () => {
    const s = await Scenario.create();
    await s.page({
      documentType: "final-bill",
      header: { ...HOSPITAL_HEADER, billNumber: "SYN-S2B" },
      lines: [
        { description: "Pharmacy" },
        line("Paracetamol 500 mg tablet", ["80.00", 0.6], { quantity: "10", rate: "2.00" }),
        line("Ceftriaxone 1 g injection", "220.00"),
        line("Sub total", "240.00"),
      ],
    });
    const model = await s.built();
    const paracetamol = lineNamed(model, "Paracetamol 500 mg tablet");
    expect(
      model.consistencyIssues.filter((i) => i.kind === "possible-misread" && !i.resolved),
    ).toHaveLength(2);
    expect(code(await s.correct(paracetamol.lineId, "netAmount", "2000"))).toBe("OK");
    const after = await s.model();
    expect(
      after.consistencyIssues.filter((i) => i.kind === "possible-misread").map((i) => i.resolved),
    ).toEqual([true, true]);
    expect(lineNamed(after, "Paracetamol 500 mg tablet").toConfirm).toBe(false);
    const rebuilt = await s.built();
    expect(
      rebuilt.consistencyIssues.filter((i) => i.kind === "possible-misread" && !i.resolved),
    ).toEqual([]);
  });

  it("keeps a misread resolved when the confirmed value still does not add up: CAL judges it then", async () => {
    const s = await Scenario.create();
    await s.page({
      documentType: "final-bill",
      header: { ...HOSPITAL_HEADER, billNumber: "SYN-S2C" },
      lines: [line("Paracetamol 500 mg tablet", ["80.00", 0.6], { quantity: "10", rate: "2.00" })],
    });
    const id = (await s.built()).lines[0].lineId;
    expect(code(await s.correct(id, "netAmount", "8000"))).toBe("OK");
    const model = await s.model();
    expect(model.lineCorrections[0].kind).toBe("confirmation");
    expect(model.consistencyIssues.filter((i) => i.kind === "possible-misread")).toEqual([
      expect.objectContaining({ resolved: true }),
    ]);
  });

  it("corrects the service date and every money field with its own sign rule", async () => {
    const s = await Scenario.create();
    await s.page({
      documentType: "final-bill",
      header: { ...HOSPITAL_HEADER, billNumber: "SYN-L3" },
      lines: [
        {
          description: "Ceftriaxone 1 g injection",
          date: ["01/11/2026", 0.5],
          quantity: "4",
          rate: "55.00",
          gross: "220.00",
          discount: "0.00",
          tax: "0.00",
          net: "220.00",
        },
      ],
    });
    const id = (await s.built()).lines[0].lineId;
    for (const [field, value] of [
      ["serviceDate", "02/11/2026"],
      ["unitRate", "5000"],
      ["grossAmount", "20000"],
      ["discount", "1000"],
      ["tax", "500"],
      ["netAmount", "19500"],
    ]) {
      expect(code(await s.correct(id, field, value))).toBe("OK");
    }
    const after = (await s.model()).lines[0];
    expect([
      after.serviceDate?.value,
      after.unitRate?.value,
      after.grossAmount?.value,
      after.discount?.value,
      after.tax?.value,
      after.netAmount.value,
    ]).toEqual(["2026-11-02", 5000, 20_000, 1000, 500, 19_500]);
    expect(after.toConfirm).toBe(false);
    expect(code(await s.correct(id, "netAmount", "-19500"))).toBe("OK");
    expect((await s.model()).lines[0].netAmount.value).toBe(-19_500);
  });

  it("queues concurrent fixes of one session so none is lost", async () => {
    const s = await finalBill();
    const model = await s.built();
    const results = await Promise.all(
      model.lines.map((l, i) => s.correct(l.lineId, "netAmount", String((i + 1) * 100))),
    );
    expect(results.map(code).every((c) => c === "OK")).toBe(true);
    const after = await s.model();
    expect(after.lineCorrections).toHaveLength(model.lines.length);
    expect(after.lines.map((l) => l.netAmount.value)).toEqual(
      model.lines.map((_, i) => (i + 1) * 100),
    );
  });

  it("leaves the match until the next rebuild when this process holds no catalogue maps for the version", async () => {
    const s = await Scenario.create();
    await s.page({
      documentType: "final-bill",
      header: { ...HOSPITAL_HEADER, billNumber: "SYN-L4" },
      lines: [line("Surgen fe", "15,000.00")],
    });
    const id = (await s.built()).lines[0].lineId;
    (s as unknown as { catalogues: unknown }).catalogues = {
      get: () => undefined,
      indexFor: s.catalogues.indexFor.bind(s.catalogues),
    };
    expect(code(await s.correct(id, "description", "Surgeon fee"))).toBe("OK");
    expect((await s.model()).lines[0]).toMatchObject({
      familyDescription: "Surgeon fee",
      matchStatus: "unmatched",
    });
    expect((await s.built()).lines[0]).toMatchObject({
      matchStatus: "name",
      category: "Professional Fees",
    });
  });
});

describe("money corrections in paise (CN-FU6, OQ-FU11; C1 LineCorrection)", () => {
  async function oneLine(net: V = "220.00") {
    const s = await Scenario.create();
    await s.page({
      documentType: "final-bill",
      header: { ...HOSPITAL_HEADER, billNumber: "SYN-P1" },
      lines: [
        {
          description: "Ceftriaxone 1 g injection",
          quantity: "4",
          rate: "55.00",
          gross: "220.00",
          discount: "0.00",
          tax: "0.00",
          net,
        },
      ],
    });
    return { s, id: (await s.built()).lines[0].lineId };
  }

  it('stores "184000" for the net amount as 184,000 paise, shown as "1840.00"', async () => {
    const { s, id } = await oneLine();
    expect(code(await s.correct(id, "netAmount", "184000"))).toBe("OK");
    const model = await s.model();
    expect(model.lines[0].netAmount.value).toBe(184_000);
    expect(linesViewOf(model).lines[0].netAmount.value).toBe("1840.00");
  });

  it('refuses "1,840", "1840.00" and "1.250" for every money field', async () => {
    const { s, id } = await oneLine();
    for (const field of ["unitRate", "grossAmount", "discount", "tax", "netAmount"]) {
      for (const value of ["1,840", "1840.00", "1.250", "", " 100", "1e5", "+100"]) {
        expect(code(await s.correct(id, field, value))).toBe("VALIDATION_FAILED");
      }
    }
    expect((await s.model()).lineCorrections).toEqual([]);
  });

  it('accepts "-15000" for the net amount only', async () => {
    const { s, id } = await oneLine();
    for (const field of ["unitRate", "grossAmount", "discount", "tax"]) {
      expect(code(await s.correct(id, field, "-15000"))).toBe("VALIDATION_FAILED");
    }
    expect(code(await s.correct(id, "netAmount", "-15000"))).toBe("OK");
    expect((await s.model()).lines[0].netAmount.value).toBe(-15_000);
  });

  it("records a confirmation in paise equal to the current value as a confirmation", async () => {
    const { s, id } = await oneLine();
    expect(code(await s.correct(id, "netAmount", "22000"))).toBe("OK");
    const model = await s.model();
    expect(model.lineCorrections[0]).toMatchObject({
      kind: "confirmation",
      oldValue: "22000",
      newValue: "22000",
    });
    expect(model.lines[0].correctedByUser).toBe(false);
  });

  it("re-applies a paise correction unchanged on a rebuild", async () => {
    const { s, id } = await oneLine();
    expect(code(await s.correct(id, "netAmount", "184000"))).toBe("OK");
    const rebuilt = await s.built();
    expect(rebuilt.lines[0].netAmount).toMatchObject({ value: 184_000, confirmed: true });
    expect(rebuilt.lineCorrections).toHaveLength(1);
    expect(rebuilt.lineCorrections[0].newValue).toBe("184000");
  });

  it("gives an amount read with no printed text the amount as written, not the paise text", async () => {
    const { s, id } = await oneLine(["", 0.3]);
    expect(code(await s.correct(id, "netAmount", "184000"))).toBe("OK");
    const net = (await s.model()).lines[0].netAmount;
    expect(net.value).toBe(184_000);
    expect(net.printed).not.toBe("184000");
  });

  it("bounds the magnitude at PAISE_BOUND and keeps whole numbers only", () => {
    expect(parsePaiseText("100000000000", false)).toBe(100_000_000_000);
    expect(parsePaiseText("100000000001", false)).toBeUndefined();
    expect(parsePaiseText("-100000000001", true)).toBeUndefined();
    expect(parsePaiseText("-0", true)).toBe(0);
    expect(parsePaiseText("0", false)).toBe(0);
    expect(parsePaiseText("12.5", false)).toBeUndefined();
    expect(parsePaiseText("99999999999999999999", false)).toBeUndefined();
  });
});

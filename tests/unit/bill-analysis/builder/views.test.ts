// Step 20: W7 - viewCase, viewLines and the consented extract (BR16.3, BR16.4; AC3.1.3, AC3.4.1,
// AC3.5.1, AC3.6.1, AC3.6.3), and the data inventory of the six restricted values (NFR8.3; BR1.7).
// Synthetic bills only, with the canary page for the inventory.
import { newId } from "@/contracts/server/ids/newId";
import { CaseView, LinesView, LineView } from "@/contracts/server/schemas/shapes";
import { normaliseName, normaliseUhid } from "@/units/bill-analysis/checks/document/doc03";
import { FIXTURE_SNAPSHOT } from "@/units/bill-analysis/fixtures/snapshot";
import {
  consentedExtract,
  consentedExtractOf,
  viewCase,
  viewLines,
} from "@/units/bill-analysis/views/views";
import { CANARIES } from "../helpers";
import { HOSPITAL_HEADER, lineNamed, Scenario } from "./scenario";

const code = (r: { ok: boolean; error?: { code: string } }) => (r.ok ? "OK" : r.error!.code);

describe("views (W7)", () => {
  it("viewCase gives each detail with its confidence and leaves an empty one out (AC3.1.3)", async () => {
    const s = await Scenario.create();
    await s.page({
      documentType: "final-bill",
      header: { ...HOSPITAL_HEADER, billNumber: "SYN-V1", admissionDate: ["01/11/2026", 0.7] },
      lines: [{ description: "Consultation fee", net: "1.00" }],
    });
    await s.built("at-discharge");
    const view = await viewCase(s.repository, s.sessionId);
    expect(view.ok && CaseView.safeParse(view.value).success).toBe(true);
    expect(view.ok && view.value).toEqual({
      hospitalName: {
        value: "Sample Care Hospital (synthetic)",
        confidence: 0.95,
        confirmed: false,
      },
      hospitalCity: { value: "Bengaluru", confidence: 0.95, confirmed: false },
      admissionDate: { value: "2026-11-01", confidence: 0.7, confirmed: false },
      billStage: "at-discharge",
      billStageMismatch: false,
      detailsConfirmed: false,
    });
  });

  it("viewLines gives original and standard descriptions, amounts with confidence, the lines to confirm and the corrected flag (BR16.3)", async () => {
    const s = await Scenario.create();
    await s.page({
      documentType: "final-bill",
      header: { ...HOSPITAL_HEADER, billNumber: "SYN-V2" },
      lines: [
        {
          code: "PH101",
          description: "PCM 500 tab",
          date: "02/11/2026",
          quantity: "10",
          rate: "2.00",
          net: ["20.00", 0.6],
        },
        { description: "Consultation fee", net: "12,00" },
      ],
    });
    const model = await s.built();
    await s.correct(lineNamed(model, "Consultation fee").lineId, "netAmount", "1,200.00");
    const view = await viewLines(s.repository, s.sessionId);
    if (!view.ok) throw new Error("no view");
    expect(LinesView.safeParse(view.value).success).toBe(true);
    const [pcm, fee] = view.value.lines;
    expect(pcm).toEqual({
      lineId: lineNamed(model, "PCM 500 tab").lineId,
      sourcePage: 1,
      originalDescription: "PCM 500 tab",
      standardDescription: "Paracetamol 500 mg tablet",
      matchStatus: "code",
      category: "Pharmacy (drugs)",
      lineKind: "charge",
      serviceDate: { value: "2026-11-02", confidence: 0.95, confirmed: false },
      quantity: { value: "10", confidence: 0.95, confirmed: false },
      unitRate: { value: "2.00", confidence: 0.95, confirmed: false },
      netAmount: { value: "20.00", confidence: 0.6, confirmed: false },
      confirmed: false,
      toConfirm: true,
      correctedByUser: false,
    });
    expect(fee).toMatchObject({
      netAmount: { value: "1200.00", confidence: 1, confirmed: true },
      correctedByUser: true,
      toConfirm: false,
    });
    expect(view.value.toConfirm).toEqual([pcm.lineId]);
    expect(view.value.unreadLines).toEqual([]);
  });

  it("shows an unparsed value as printed with its low confidence", async () => {
    const s = await Scenario.create();
    await s.page({
      documentType: "final-bill",
      header: { billNumber: "SYN-V3" },
      lines: [{ description: "Consultation fee", net: "12,00" }],
    });
    await s.built();
    const view = await viewLines(s.repository, s.sessionId);
    expect(view.ok && view.value.lines[0].netAmount).toEqual({
      value: "12,00",
      confidence: 0.84,
      confirmed: false,
    });
  });

  it("lists the unread lines of the checked bills only, with page and reason (S4, AC3.6.1)", async () => {
    const s = await Scenario.create();
    await s.readFixture("final-bill-devanagari", "final-bill");
    await s.page({
      documentType: "interim-bill",
      header: { billNumber: "SYN-V4" },
      lines: [{ description: "Room charges, general ward", net: "1.00" }],
      unread: [{ amountText: "5.00" }],
    });
    await s.built("at-discharge");
    const view = await viewLines(s.repository, s.sessionId);
    if (!view.ok) throw new Error("no view");
    expect(view.value.unreadLines).toEqual([{ sourcePage: 1, reason: "non-latin-script" }]);
    expect(view.value.lines.map((l) => l.originalDescription)).toEqual([
      "Room charges, twin sharing",
      "Consultation fee",
    ]);
    for (const l of view.value.lines) expect(LineView.safeParse(l).success).toBe(true);
  });

  it("answers NOT_FOUND for a session with no case, for all three", async () => {
    const s = await Scenario.create();
    const other = newId("SessionId");
    expect(code(await viewCase(s.repository, other))).toBe("NOT_FOUND");
    expect(code(await viewLines(s.repository, other))).toBe("NOT_FOUND");
    expect(code(await consentedExtract(s.repository, other))).toBe("NOT_FOUND");
  });
});

describe("consented extract and data inventory (BR16.4; NFR8.3)", () => {
  const RESTRICTED = [
    CANARIES.patientName,
    CANARIES.uhid,
    CANARIES.phone,
    CANARIES.address,
    CANARIES.policyNumber,
    CANARIES.age,
  ];

  async function canarySession() {
    const s = await Scenario.create();
    await s.readFixture("canary-bill", "final-bill");
    await s.page({
      documentType: "discharge-summary",
      header: {
        patientName: CANARIES.patientName,
        uhid: CANARIES.uhid,
        patientAge: CANARIES.age,
        phone: CANARIES.phone,
        address: CANARIES.address,
        policyNumber: CANARIES.policyNumber,
      },
      summary: {
        diagnosis: "Acute appendicitis (synthetic)",
        procedure: "Laparoscopic appendectomy",
        admissionDate: "01/11/2026",
      },
    });
    const built = await s.build();
    return { s, built };
  }

  it("gives the case with its age band and gender, the lines and, with no term lists, the clinical summary as counts (CN-30)", async () => {
    const { s } = await canarySession();
    const extract = await consentedExtract(s.repository, s.sessionId);
    if (!extract.ok) throw new Error("no extract");
    expect(CaseView.safeParse(extract.value.case).success).toBe(true);
    expect(extract.value.case.patientAgeBand).toBe("60-69");
    expect(extract.value.lines.map((l) => l.originalDescription)).toEqual([
      CANARIES.lineDescription,
    ]);
    // The fixture snapshot publishes no term lists, so every value read counts as not on the list,
    // and the text as read never leaves the unit (feedback-insights BR5.14).
    expect(extract.value.clinicalSummary).toEqual({
      procedures: [],
      diagnoses: [],
      proceduresNotOnList: 1,
      diagnosesNotOnList: 1,
    });
    expect(JSON.stringify(extract.value.clinicalSummary)).not.toContain("appendic");
    const caseView = await viewCase(s.repository, s.sessionId);
    expect(caseView.ok && caseView.value.patientAgeBand).toBeUndefined();
  });

  it("matches the clinical summary against the build snapshot's term lists (CN-30, CN-31)", async () => {
    const s = await Scenario.create();
    await s.page({
      documentType: "discharge-summary",
      header: { patientName: CANARIES.patientName },
      summary: { diagnosis: "DENGUE  fever.", procedure: "Ramesh Kumar - Dengue fever" },
    });
    const items = FIXTURE_SNAPSHOT.referenceItems as Record<string, unknown>;
    const snapshot = {
      ...FIXTURE_SNAPSHOT,
      referenceItems: {
        ...items,
        diagnosisTerms: [{ key: "dengue-fever", name: "Dengue fever", synonyms: ["DF"] }],
        procedureTerms: [{ key: "appendicectomy", name: "Appendicectomy", synonyms: [] }],
      },
    };
    const model = await s.built(undefined, snapshot);
    expect(model.clinicalTerms).toEqual({
      procedures: [],
      diagnoses: ["Dengue fever"],
      proceduresNotOnList: 1,
      diagnosesNotOnList: 0,
    });
    const extract = await consentedExtract(s.repository, s.sessionId);
    expect(extract.ok && extract.value.clinicalSummary).toEqual(model.clinicalTerms);
    expect(JSON.stringify(extract)).not.toContain("Ramesh");
  });

  it("counts every value read as not on the list for a model stored before CN-30", async () => {
    const { s } = await canarySession();
    const model = await s.model();
    const { clinicalTerms, ...older } = model;
    expect(clinicalTerms).toBeDefined();
    expect(consentedExtractOf(older as typeof model).clinicalSummary).toEqual({
      procedures: [],
      diagnoses: [],
      proceduresNotOnList: 1,
      diagnosesNotOnList: 1,
    });
  });

  it("keeps none of the six restricted values outside the page readings (NFR8.3)", async () => {
    const { s, built } = await canarySession();
    const model = await s.model();
    const outputs = [
      model,
      built,
      await viewCase(s.repository, s.sessionId),
      await viewLines(s.repository, s.sessionId),
      await consentedExtract(s.repository, s.sessionId),
    ];
    const text = JSON.stringify(outputs);
    for (const value of RESTRICTED) expect(text).not.toContain(value);
    expect(text).not.toMatch(/"(patientName|uhid|ipNumber|phone|address|policyNumber|patientAge)"/);
    expect(model.case.patientAgeBand).toBe("60-69");
    // The readings still hold them, sealed: the only place they are kept (BR1.7).
    const readings = await s.parts.store.listPageReadings(s.sessionId);
    const stored = JSON.stringify(readings);
    for (const value of RESTRICTED) expect(stored).not.toContain(value);
    expect(stored).toContain('"sealed"');
  });

  it("normalises names and UHIDs before comparing them (BR5.3)", () => {
    expect(normaliseName("Mrs. Test  P. Patient-Alpha")).toBe("testpatientalpha");
    expect(normaliseName("SHRI TEST PATIENT ALPHA")).toBe("testpatientalpha");
    expect(normaliseUhid("syn uh-000101")).toBe("SYNUH000101");
    expect(normaliseUhid("000101")).toBe("101");
  });
});

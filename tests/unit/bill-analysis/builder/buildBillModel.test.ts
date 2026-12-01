// Step 20: W2 as a whole - consistency (BR5.1 to BR5.4; S2 first part; US3.7), rebuilds that keep
// the family's work (BR3.1, BR3.2), determinism, failures that keep the previous model, events,
// and the NFR1.2 timing on a 60-page, 2,000-line synthetic bill. Every bill is synthetic.
import type { RuleSnapshot } from "@/contracts/types/shapes";
import { FIXTURE_SNAPSHOT } from "@/units/bill-analysis/fixtures/snapshot";
import { buildBillModel } from "@/units/bill-analysis/builder/buildBillModel";
import { CatalogueCache } from "@/units/bill-analysis/builder/catalogueCache";
import { quantityTimesRate, roundDiv } from "@/units/bill-analysis/builder/consistency";
import type { KeyRing } from "@/units/bill-analysis/vault/keyRing";
import { captureLogs } from "../../contracts/harness/logCapture";
import { CANARY_VALUES } from "../helpers";
import { HOSPITAL_HEADER, lineNamed, Scenario, type V } from "./scenario";

const code = (r: { ok: boolean; error?: { code: string } }) => (r.ok ? "OK" : r.error!.code);
const line = (description: string, net: V, extra: Record<string, V> = {}) => ({
  description,
  net,
  ...extra,
});
const PATIENT = {
  patientName: "Test Patient Alpha",
  patientAge: "34",
  patientGender: "Female",
  uhid: "SYN-UH-000101",
};

describe("consistency (BR5.1 to BR5.4)", () => {
  it("raises a possible misread, not a finding, when a low amount breaks a subtotal (S2, AC3.4.2)", async () => {
    const s = await Scenario.create();
    await s.page({
      documentType: "final-bill",
      header: { ...HOSPITAL_HEADER, billNumber: "SYN-S2" },
      lines: [
        { description: "Pharmacy" },
        line("Paracetamol 500 mg tablet", ["80.00", 0.6], { quantity: "10", rate: "2.00" }),
        line("Ceftriaxone 1 g injection", "220.00"),
        line("Sub total", "240.00"),
      ],
      totals: { grossTotal: "240.00" },
    });
    const result = await s.build();
    expect(code(result)).toBe("OK");
    const model = await s.model();
    const misreads = model.consistencyIssues.filter((i) => i.kind === "possible-misread");
    const paracetamol = lineNamed(model, "Paracetamol 500 mg tablet");
    // CAL-03 adds the printed subtotal, which matches the total, so only CAL-01 and CAL-02 fail.
    expect(misreads.map((i) => i.checkId)).toEqual(["chk_cal-01", "chk_cal-02"]);
    for (const issue of misreads) {
      expect(issue.lineIds).toEqual([paracetamol.lineId]);
      expect(issue.fields).toContain("netAmount");
      expect(JSON.stringify(issue)).not.toContain("80.00");
    }
    expect(paracetamol.toConfirm).toBe(true);
    expect(result.ok && result.value.consistencyIssues.map((i) => i.kind)).toEqual(
      Array(2).fill("possible-misread"),
    );
  });

  it("raises nothing for a high-confidence subtotal that does not add up: that is CAL-02's finding (S3, AC3.4.4)", async () => {
    const s = await Scenario.create();
    await s.page({
      documentType: "final-bill",
      header: { ...HOSPITAL_HEADER, billNumber: "SYN-S3" },
      lines: [
        { description: "Pharmacy" },
        line("Paracetamol 500 mg tablet", "20.00"),
        line("Sub total", "240.00"),
      ],
    });
    const model = await s.built();
    expect(model.consistencyIssues).toEqual([]);
    expect(model.lines.every((l) => !l.toConfirm)).toBe(true);
  });

  it("names both documents when the UHID differs, and none when the identity matches after normalising (US3.7)", async () => {
    const s = await Scenario.create();
    const bill = await s.page({
      documentType: "final-bill",
      header: { ...HOSPITAL_HEADER, billNumber: "SYN-ID", ...PATIENT },
      lines: [line("Consultation fee", "1.00")],
    });
    const summary = await s.page({
      documentType: "discharge-summary",
      header: {
        patientName: "Mrs. Test Patient-Alpha",
        patientAge: "34 Yrs",
        patientGender: "F",
        uhid: "SYN-UH-000102",
      },
    });
    const model = await s.built();
    const identity = model.consistencyIssues.filter((i) => i.kind === "identity-mismatch");
    expect(identity).toEqual([
      expect.objectContaining({
        checkId: "chk_doc-03",
        fields: ["uhid"],
        fileIds: [bill.fileId, summary.fileId],
      }),
    ]);
    expect(JSON.stringify(model)).not.toContain("SYN-UH-000102");
  });

  it("does not compare an identity value read below its low line", async () => {
    const s = await Scenario.create();
    await s.page({
      documentType: "final-bill",
      header: { billNumber: "SYN-ID2", ...PATIENT },
      lines: [line("Consultation fee", "1.00")],
    });
    await s.page({
      documentType: "discharge-summary",
      header: { patientName: ["Someone Else", 0.4], patientAge: ["43", 0.5] },
    });
    const model = await s.built();
    expect(model.consistencyIssues.filter((i) => i.kind === "identity-mismatch")).toEqual([]);
  });

  it("raises a date mismatch between the bill and the summary, and compares times only when both are settled (BR5.4, R-13)", async () => {
    const s = await Scenario.create();
    const bill = await s.page({
      documentType: "final-bill",
      header: {
        billNumber: "SYN-DT",
        admissionDate: "01/11/2026",
        admissionTime: "10:30",
        dischargeDate: "04/11/2026",
        dischargeTime: ["11:00", 0.5],
      },
      lines: [line("Consultation fee", "1.00")],
    });
    const summary = await s.page({
      documentType: "discharge-summary",
      summary: {
        admissionDate: "02/11/2026",
        admissionTime: "10:30",
        dischargeDate: "04/11/2026",
        dischargeTime: "18:00",
      },
    });
    const model = await s.built();
    const dates = model.consistencyIssues.filter((i) => i.kind === "date-mismatch");
    expect(dates).toEqual([
      expect.objectContaining({
        checkId: "chk_doc-04",
        fields: ["admissionDate"],
        fileIds: [bill.fileId, summary.fileId],
      }),
      expect.objectContaining({ fields: ["admissionTime"] }),
    ]);
  });

  it("rounds quantity times rate half away from zero, once, on big integers (BR7.1)", () => {
    expect(quantityTimesRate(3, 250_000)).toBe(BigInt(750_000));
    expect(quantityTimesRate(0.5, 3)).toBe(BigInt(2));
    expect(quantityTimesRate(1.333, 100)).toBe(BigInt(133));
    expect(roundDiv(BigInt(-5), BigInt(2))).toBe(BigInt(-3));
    expect(roundDiv(BigInt(5), BigInt(-2))).toBe(BigInt(-3));
  });
});

describe("rebuilds (BR3.1, BR3.2)", () => {
  it("keeps the case ID, the line IDs and every correction, and records the snapshot's versions", async () => {
    const s = await Scenario.create();
    await s.readFixture("final-bill-p1", "final-bill");
    await s.readFixture("final-bill-p2", "final-bill");
    const first = await s.built();
    const room = lineNamed(first, "Room charges, general ward");
    expect(code(await s.correct(room.lineId, "netAmount", "7,000.00"))).toBe("OK");
    const rebuilt = await s.built();
    expect(rebuilt.case.caseId).toBe(first.case.caseId);
    expect(rebuilt.billDocuments.map((d) => d.billDocumentId)).toEqual(
      first.billDocuments.map((d) => d.billDocumentId),
    );
    const again = lineNamed(rebuilt, "Room charges, general ward");
    expect([
      again.lineId,
      again.netAmount.value,
      again.correctedByUser,
      again.netAmount.confirmed,
    ]).toEqual([room.lineId, 700_000, true, true]);
    expect(rebuilt.lineCorrections).toHaveLength(1);
    expect(rebuilt.case.ruleLibraryVersion).toBe("fixture-1");
    expect(rebuilt.case.referenceDataVersions).toEqual(FIXTURE_SNAPSHOT.referenceDataVersions);
  });

  it("drops a correction whose line no longer exists", async () => {
    const s = await Scenario.create();
    const page = await s.page({
      documentType: "final-bill",
      header: { billNumber: "SYN-RB" },
      lines: [line("Consultation fee", "1.00")],
    });
    const model = await s.built();
    expect(code(await s.correct(model.lines[0].lineId, "netAmount", "2.00"))).toBe("OK");
    await s.parts.store.putPageReading({ ...page.record, lineRows: [] });
    const rebuilt = await s.built();
    expect(rebuilt.lines).toEqual([]);
    expect(rebuilt.lineCorrections).toEqual([]);
  });

  it("gives a byte-identical model for the same readings, corrections, snapshot and clock", async () => {
    const s = await Scenario.create();
    for (const [id, type] of [
      ["final-bill-p1", "final-bill"],
      ["final-bill-p2", "final-bill"],
      ["discharge-summary", "discharge-summary"],
      ["payment-receipt", "payment-receipt"],
      ["package-estimate", "estimate"],
      ["photo-pharmacy-bill", "pharmacy-bill"],
      ["final-bill-devanagari", "final-bill"],
    ]) {
      await s.readFixture(id, type);
    }
    const first = JSON.stringify(await s.built("at-discharge"));
    const second = JSON.stringify(await s.built("at-discharge"));
    expect(second).toBe(first);
  });

  it("refuses a build once deletion has started, and a snapshot whose catalogue is unreadable", async () => {
    const s = await Scenario.create();
    await s.readFixture("final-bill-p1", "final-bill");
    const bad = { ...FIXTURE_SNAPSHOT, catalogue: { schemaVersion: 9 } } as RuleSnapshot;
    expect(code(await s.build(undefined, bad))).toBe("VALIDATION_FAILED");
    await s.parts.store.closeSession(s.sessionId);
    expect(code(await s.build())).toBe("SESSION_INVALID");
  });

  it("keeps the previous model and answers INTERNAL when the build faults part way (FR7.3)", async () => {
    const s = await Scenario.create();
    await s.page({
      documentType: "final-bill",
      header: { billNumber: "SYN-F", patientAge: "34" },
      lines: [line("Consultation fee", "1.00")],
    });
    const before = await s.built();
    const logs = captureLogs();
    try {
      const faulty = {
        find: () => {
          throw new Error("key ring fault");
        },
      } as unknown as KeyRing;
      const result = await buildBillModel(
        { store: s.parts.store, repository: s.repository, ring: faulty, now: s.now },
        { sessionId: s.sessionId, snapshot: FIXTURE_SNAPSHOT },
      );
      expect(code(result)).toBe("INTERNAL");
      expect(logs.raw()).not.toContain("key ring fault");
    } finally {
      logs.stop();
    }
    expect(await s.model()).toEqual(before);
  });

  it("answers the open issues only, and builds an empty model for a session with no read page", async () => {
    const s = await Scenario.create();
    const result = await s.build();
    expect(result.ok && result.value.consistencyIssues).toEqual([]);
    const model = await s.model();
    expect([model.lines, model.billDocuments, model.case.caseTotal]).toEqual([[], [], undefined]);
  });
});

describe("events and logs (NFR8.1)", () => {
  it("emits the three bill-model events with counts only, and no bill content", async () => {
    const s = await Scenario.create();
    await s.readFixture("canary-bill", "final-bill");
    const logs = captureLogs();
    try {
      expect(code(await s.build())).toBe("OK");
      const events = logs.lines().map((l) => [l.event, l.count]);
      expect(events).toEqual([
        ["bill_model.build", 1],
        ["bill_model.lines", 1],
        ["bill_model.unmatched", 1],
      ]);
      for (const canary of CANARY_VALUES) expect(logs.raw()).not.toContain(canary);
    } finally {
      logs.stop();
    }
  });
});

describe("speed (NFR1.2)", () => {
  jest.setTimeout(60_000);

  it("builds a 60-page, 2,000-line synthetic bill within 10 s", async () => {
    const s = await Scenario.create();
    const header = { ...HOSPITAL_HEADER, billNumber: "SYN-BIG", ...PATIENT };
    const codes = ["RM001", "PH101", "CN001", "LB201", "PH102", "OT001", "SG001", "PH103"];
    for (let page = 1; page <= 60; page += 1) {
      const count = page <= 20 ? 34 : 33;
      await s.page({
        documentType: "final-bill",
        header: page === 1 ? header : { billNumber: "SYN-BIG" },
        pageOfPage: { current: page, total: 60 },
        pageNumber: 1,
        lines: Array.from({ length: count }, (_, i) => ({
          code: codes[(page + i) % codes.length],
          description: `Synthetic service ${page}-${i}`,
          date: "02/11/2026",
          quantity: "2",
          rate: "125.50",
          net: "251.00",
        })),
        totals: page === 60 ? { grossTotal: "5,02,000.00" } : {},
      });
    }
    const started = performance.now();
    const model = await s.built();
    const elapsed = performance.now() - started;
    expect(model.lines).toHaveLength(2000);
    expect(model.billDocuments).toHaveLength(1);
    expect(model.billDocuments[0].totalBasis).toBe("gross");
    // Recorded for the code summary (NFR1.2): the measured build time in milliseconds.
    process.stdout.write(
      `NFR1.2 bill model build: 60 pages, 2000 lines, ${Math.round(elapsed)} ms\n`,
    );
    expect(elapsed).toBeLessThan(10_000);
  });
});

describe("catalogue cache", () => {
  it("indexes a snapshot version once, and keeps at most eight versions", () => {
    const cache = new CatalogueCache();
    const first = cache.indexFor(FIXTURE_SNAPSHOT);
    const again = cache.indexFor(FIXTURE_SNAPSHOT);
    expect(first.ok && again.ok && first.value === again.value).toBe(true);
    for (let i = 0; i < 9; i += 1) {
      cache.indexFor({ ...FIXTURE_SNAPSHOT, ruleLibraryVersion: `v-${i}` } as RuleSnapshot);
    }
    expect(cache.get("fixture-1")).toBeUndefined();
    expect(cache.get("v-8")).toBeDefined();
    expect(
      code(
        cache.indexFor({
          ...FIXTURE_SNAPSHOT,
          ruleLibraryVersion: "bad",
          catalogue: { x: 1 },
        } as RuleSnapshot),
      ),
    ).toBe("VALIDATION_FAILED");
  });
});

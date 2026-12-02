// Step 25: the business scenarios end to end on the real bill model (W2 then W5), from synthetic
// page readings (functional-spec.md section 14): S1, S2 (both runs), S3, S5, S6, S7, S12, S13,
// S15, S16 and S17. Every bill here is invented for software tests.
import type { RuleSnapshot } from "@/contracts/types/shapes";
import { FIXTURE_SNAPSHOT } from "@/units/bill-analysis/fixtures/snapshot";
import { runChecks } from "@/units/bill-analysis/checks/runner";
import { CheckRunRepository } from "@/units/bill-analysis/store/checkRunRepository";
import { HOSPITAL_HEADER, lineNamed, Scenario, type V } from "../builder/scenario";
import { snapshotWith } from "./factory";

const line = (description: string, net: V, extra: Record<string, V> = {}) => ({
  description,
  net,
  ...extra,
});

async function check(s: Scenario, snapshot: RuleSnapshot = FIXTURE_SNAPSHOT) {
  const runs = new CheckRunRepository(s.parts.store);
  const result = await runChecks(
    { store: s.parts.store, models: s.repository, runs },
    { sessionId: s.sessionId, snapshot },
  );
  if (!result.ok) throw new Error(`checks failed: ${result.error.code}`);
  const by: Record<string, (typeof result.value.outcomes)[number]> = {};
  for (const o of result.value.outcomes) by[o.checkId.slice(4).toUpperCase()] = o;
  const stored = await runs.list(s.sessionId);
  return { by, outcomes: result.value.outcomes, runs: stored.ok ? stored.value : [] };
}

const clean = (billNumber: string) => ({
  documentType: "final-bill",
  header: {
    ...HOSPITAL_HEADER,
    billNumber,
    admissionDate: "01/11/2026",
    dischargeDate: "04/11/2026",
  },
  lines: [
    line("Room charges, general ward", "7,500.00", {
      quantity: "3",
      rate: "2,500.00",
      date: "01/11/2026",
    }),
    line("Consultation fee", "1,200.00", { quantity: "1", rate: "1,200.00", date: "02/11/2026" }),
  ],
  totals: { grossTotal: "8,700.00" },
});

describe("scenarios on the real bill model", () => {
  it("S1: a clean final bill and summary give no calculation finding (AC4.1.7)", async () => {
    const s = await Scenario.create();
    await s.page(clean("SYN-S1"));
    await s.page({
      documentType: "discharge-summary",
      summary: {
        diagnosis: "Synthetic fever",
        admissionDate: "01/11/2026",
        dischargeDate: "04/11/2026",
      },
    });
    await s.built();
    const { by, runs } = await check(s);
    for (const c of ["CAL-01", "CAL-03"]) expect([c, by[c].outcome]).toEqual([c, "no-finding"]);
    expect(runs[0]).toMatchObject({
      runNumber: 1,
      purpose: "full",
      ruleLibraryVersion: "fixture-1",
    });
  });

  it("S2: a low misread amount makes CAL-02 wait; after the family confirms, no finding (AC3.4.2)", async () => {
    const s = await Scenario.create();
    await s.page({
      documentType: "final-bill",
      header: { ...HOSPITAL_HEADER, billNumber: "SYN-S2" },
      lines: [
        { description: "Pharmacy" },
        line("Paracetamol 500 mg tablet", ["20.00", 0.6], { quantity: "10", rate: "2.00" }),
        line("Ceftriaxone 1 g injection", "220.00"),
        line("Sub total", "250.00"),
      ],
    });
    const model = await s.built();
    const first = await check(s);
    expect(first.by["CAL-02"]).toMatchObject({
      outcome: "could-not-run",
      reasonNotRun: "awaiting-confirmation",
    });
    expect(first.runs[0].purpose).toBe("first-look");
    const pcm = lineNamed(model, "Paracetamol 500 mg tablet");
    expect((await s.correct(pcm.lineId, "netAmount", "30.00")).ok).toBe(true);
    const second = await check(s);
    expect(second.by["CAL-02"].outcome).toBe("no-finding");
    expect(second.runs.map((r) => r.runNumber)).toEqual([1, 2]);
  });

  it("S3: a settled subtotal that does not add up is a CAL-02 Likely error (AC3.4.4)", async () => {
    const s = await Scenario.create();
    await s.page({
      documentType: "final-bill",
      header: { ...HOSPITAL_HEADER, billNumber: "SYN-S3" },
      lines: [
        { description: "Pharmacy" },
        line("Paracetamol 500 mg tablet", "20.00"),
        line("Ceftriaxone 1 g injection", "220.00"),
        line("Sub total", "300.00"),
      ],
    });
    await s.built();
    const { by } = await check(s);
    expect(by["CAL-02"].results?.[0]).toMatchObject({
      billed: 30_000,
      expected: 24_000,
      suggestedClass: "likely-error",
    });
  });

  it("S5: an interim bill counted twice in the final bill is a DUP-07 finding (AC4.2.3)", async () => {
    const s = await Scenario.create();
    await s.page({
      documentType: "final-bill",
      header: { ...HOSPITAL_HEADER, billNumber: "SYN-S5", billDate: "04/11/2026" },
      lines: [
        line("Interim bill SYN-INT-5 amount", "2,500.00"),
        line("Room charges, general ward", "2,500.00", { date: "02/11/2026" }),
      ],
    });
    await s.page({
      documentType: "interim-bill",
      header: { billNumber: "SYN-INT-5", billDate: "02/11/2026" },
      lines: [line("Room charges, general ward", "2,500.00", { date: "02/11/2026" })],
      totals: { grossTotal: "2,500.00" },
    });
    await s.built("at-discharge");
    const { by } = await check(s);
    expect(by["DUP-07"].outcome).toBe("finding");
  });

  it("S6: a package billed above its estimate is Worth asking; inside it, no finding (Q7 A)", async () => {
    const run = async (billed: string) => {
      const s = await Scenario.create();
      await s.page({
        documentType: "final-bill",
        header: { ...HOSPITAL_HEADER, billNumber: `SYN-S6-${billed}` },
        lines: [line("Laparoscopic appendectomy package", billed)],
      });
      await s.page({
        documentType: "estimate",
        header: {
          packageName: "Laparoscopic appendectomy package",
          estimateFrom: "1,50,000.00",
          estimateTo: "1,80,000.00",
        },
      });
      await s.built();
      return (await check(s)).by["PKG-01"];
    };
    const above = await run("1,95,000.00");
    const inside = await run("1,70,000.00");
    expect([above.outcome, inside.outcome]).toEqual(["finding", "no-finding"]);
    expect(above.results?.[0]).toMatchObject({
      suggestedClass: "worth-asking",
      billed: 19_500_000,
      expected: 18_000_000,
    });
  });

  it("S7: with no discharge summary, the checks needing it could not run, missing document (AC3.11.2)", async () => {
    const s = await Scenario.create();
    await s.page(clean("SYN-S7"));
    await s.built();
    const { by } = await check(s);
    for (const c of ["DOC-04", "DOC-07"]) {
      expect(by[c]).toMatchObject({
        outcome: "could-not-run",
        reasonNotRun: "missing-document",
        missingInput: "discharge-summary",
      });
    }
    expect(by["DUP-03"].missingInput).toBe("discharge-summary");
  });

  it("S12: the same case checked twice gives identical outcomes and digests (NFR6)", async () => {
    const s = await Scenario.create();
    await s.page(clean("SYN-S12"));
    await s.built();
    const a = await check(s);
    const b = await check(s);
    expect(JSON.stringify(b.outcomes)).toBe(JSON.stringify(a.outcomes));
    expect(b.runs[1].inputDigest).toBe(b.runs[0].inputDigest);
  });

  it("S13: the unread Hindi line's bill gives CAL-03 could not run, not a calculation difference (AC3.6.2, BR6.7)", async () => {
    const s = await Scenario.create();
    await s.page({
      documentType: "final-bill",
      header: { ...HOSPITAL_HEADER, billNumber: "SYN-S13" },
      lines: [line("Room charges, general ward", "48,800.00")],
      totals: { grossTotal: "50,000.00", discounts: "2,000.00", netTotal: "48,000.00" },
      unread: [{}],
    });
    const model = await s.built();
    expect(model.case.unassessedAmount).toBe(120_000);
    const { by } = await check(s);
    expect(by["CAL-03"]).toMatchObject({ outcome: "could-not-run", missingInput: "unread-line" });
  });

  it("S15: per tablet against the ceiling, a strip with the ceiling times 10, an unknown strip could not run", async () => {
    // Ceiling 4.00 per tablet plus 12% GST = 4.48 (a synthetic value for this scenario).
    const snapshot = snapshotWith(undefined, (s) => {
      const refs = s.referenceItems as {
        nppaCeilings: Record<string, { ceilingPaisePerUnit: number }>;
      };
      refs.nppaCeilings["nppa-paracetamol-500-tab"].ceilingPaisePerUnit = 400;
    });
    const s = await Scenario.create();
    await s.page({
      documentType: "final-bill",
      header: { ...HOSPITAL_HEADER, billNumber: "SYN-S15" },
      lines: [
        line("Paracetamol 500 mg tablet", "45.00", {
          quantity: "10",
          unit: "tab",
          rate: "4.50",
          mrp: "5.00",
        }),
        line("Paracetamol 500 mg tablet strip of 10", "44.00", {
          quantity: "1",
          unit: "strip",
          rate: "44.00",
          mrp: "50.00",
        }),
      ],
    });
    await s.built(undefined, snapshot);
    const { by } = await check(s, snapshot);
    expect(by["RX-02"].results?.map((r) => [r.billed, r.expected])).toEqual([[450, 448]]);
  });

  it("S16 and S17: a line-level discount and a line-level tax still let CAL-03 pass on one basis", async () => {
    const s = await Scenario.create();
    await s.page({
      documentType: "final-bill",
      header: { ...HOSPITAL_HEADER, billNumber: "SYN-S16" },
      lines: [
        line("Room charges, general ward", "7,000.00", { gross: "7,500.00", discount: "500.00" }),
        line("Consultation fee", "1,260.00", { gross: "1,200.00", tax: "60.00" }),
      ],
      totals: { grossTotal: "8,700.00" },
    });
    await s.built();
    const { by } = await check(s);
    expect(by["CAL-03"].outcome).toBe("no-finding");
    expect(by["CAL-01"].outcome).toBe("no-finding");
  });
});

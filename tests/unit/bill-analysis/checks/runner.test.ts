// Step 25: the check runner (W5, W6; BR6.1 to BR6.14; NFR5.1, NFR6.1, NFR8.1, NFR1.2). States
// from the snapshot only; a faulting check leaves the rest running; byte-identical outcomes for
// the same input; exact arithmetic; the evidence every finding carries; labelled bills; the log
// scan; and the 2,000-line timing. Synthetic bills and invented reference values only.
import fc from "fast-check";
import { newId } from "@/contracts/server/ids/newId";
import { CheckOutcome } from "@/contracts/server/schemas/shapes";
import { FIXTURE_SNAPSHOT } from "@/units/bill-analysis/fixtures/snapshot";
import { CHECK_CODES, checkIdOf } from "@/units/bill-analysis/checks/checkIds";
import { times, resultKey, tenThousandths } from "@/units/bill-analysis/checks/context";
import { withGst } from "@/units/bill-analysis/checks/price/prices";
import { CHECKS } from "@/units/bill-analysis/checks/registry";
import {
  inputDigest,
  modelOfLabelled,
  pageFactsOf,
  purposeOf,
  runChecksOnLabelled,
  runnableChecks,
  checkInputOf,
} from "@/units/bill-analysis/checks/runner";
import { readSnapshotContent } from "@/units/bill-analysis/model/snapshotContent";
import { registerBillAnalysisLabels } from "@/units/bill-analysis/telemetry/labels";
import { loadApprovedReaders } from "@/units/bill-analysis/reading/approvedReaders";
import { captureLogs } from "../../contracts/harness/logCapture";
import { CANARY_VALUES } from "../helpers";
import {
  finalBill,
  modelOf,
  run,
  snapshotWith,
  STAY,
  type LineSpec,
  type ModelSpec,
} from "./factory";

const code = (r: { ok: boolean; error?: { code: string } }) => (r.ok ? "OK" : r.error!.code);
const content = () => {
  const c = readSnapshotContent(FIXTURE_SNAPSHOT);
  if (!c.ok) throw new Error("fixture unreadable");
  return c.value;
};

/** A bill that makes most check families find something. */
const BUSY: ModelSpec = {
  case: { ...STAY, patientGender: "male" },
  summary: { diagnosis: [] },
  terms: { priceKind: "fixed", price: 1_000_000, include: ["Operation theatre charges"], days: 2 },
  receipts: [{ amount: 9_000_000, date: "2026-11-02" }],
  docs: [
    finalBill(
      [
        {
          description: "Room",
          category: "Room & Boarding",
          roomCategory: "general ward",
          unit: "day",
          date: "2026-11-01",
          qty: 3,
          rate: 250_000,
          net: 750_000,
        },
        {
          description: "Room",
          category: "Room & Boarding",
          roomCategory: "general ward",
          unit: "day",
          date: "2026-11-04",
          qty: 2,
          rate: 300_000,
          net: 700_000,
        },
        {
          description: "Consultation",
          entry: "fee-consultation",
          feeType: "consultant-visit",
          doctor: "Dr Synthetic",
          date: "2026-11-02",
          net: 120_000,
        },
        {
          description: "Consultation",
          entry: "fee-consultation",
          feeType: "consultant-visit",
          doctor: "Dr Synthetic",
          date: "2026-11-02",
          net: 120_000,
        },
        {
          description: "PCM",
          category: "Pharmacy (drugs)",
          entry: "drug-paracetamol-500-tab",
          drug: {
            genericName: "paracetamol",
            packSize: 10,
            ceilingKey: "nppa-paracetamol-500-tab",
          },
          unit: "tab",
          qty: 10,
          rate: 300,
          mrp: 250,
          net: 3_000,
        },
        {
          description: "PCM",
          category: "Pharmacy (drugs)",
          entry: "drug-paracetamol-500-tab",
          drug: {
            genericName: "paracetamol",
            packSize: 10,
            ceilingKey: "nppa-paracetamol-500-tab",
          },
          unit: "tab",
          qty: 10,
          rate: 200,
          mrp: 250,
          net: 2_000,
        },
        {
          description: "Cannula",
          category: "Medical Consumables",
          entry: "consumable-iv-cannula-20g",
          qty: 20,
          rate: 16_000,
          mrp: 15_000,
          net: 320_000,
        },
        {
          description: "DES stent",
          category: "Implants & Devices",
          entry: "implant-des",
          implant: { deviceKind: "coronary-stent", capKey: "nppa-des" },
          qty: 1,
          rate: 4_000_000,
          net: 4_000_000,
        },
        {
          description: "OT",
          category: "OT & Procedure",
          entry: "service-ot",
          date: "2026-11-02",
          net: 300_000,
        },
        {
          description: "Hysterectomy",
          category: "OT & Procedure",
          entry: "service-hysterectomy",
          date: "2026-10-30",
          net: 100_000,
        },
        { description: "Package", category: "Package", net: 1_200_000 },
        {
          description: "CBC",
          category: "Laboratory",
          entry: "lab-cbc",
          date: "2026-11-01",
          net: 40_000,
        },
        {
          description: "CBC",
          category: "Laboratory",
          entry: "lab-cbc",
          date: "2026-11-02",
          net: 40_000,
        },
      ],
      { grossTotal: 99_999_999, patientPayable: 1, netTotal: 100 },
      { billDate: "2026-11-04" },
    ),
  ],
};

describe("states from the snapshot only (BR6.1 to BR6.3; AC8.3.3; NFR4.2)", () => {
  it("runs a calculation check set to shadow and marks it shadow, so nothing of it is shown (AC4.1.8)", () => {
    const snapshot = snapshotWith(undefined, (s) => {
      const checks = s.checks as { checkId: string; state: string }[];
      checks.find((c) => c.checkId === "chk_cal-03")!.state = "shadow";
    });
    const o = run(modelOf(BUSY), { snapshot })["CAL-03"];
    expect(o).toMatchObject({ stateAtRun: "shadow", outcome: "finding" });
  });

  it("runs live and shadow checks, marks shadow outcomes (BR6.2, AC8.3.1), and records nothing for off or absent ones (AC8.3.2)", () => {
    const snapshot = snapshotWith(undefined, (s) => {
      const checks = s.checks as { checkId: string; state: string }[];
      checks.find((c) => c.checkId === "chk_cal-01")!.state = "off";
      s.checks = checks.filter((c) => c.checkId !== "chk_cal-02");
      (s.checks as unknown[]).push({ checkId: "chk_new-01", state: "live", thresholds: {} });
    });
    const outcomes = run(modelOf(BUSY), { snapshot }).all;
    expect(outcomes).toHaveLength(31);
    expect(outcomes.map((o) => o.checkId)).not.toContain("chk_cal-01");
    expect(outcomes.map((o) => o.checkId)).not.toContain("chk_cal-02");
    expect(outcomes.find((o) => o.checkId === "chk_dup-03")?.stateAtRun).toBe("shadow");
    expect(outcomes.filter((o) => o.stateAtRun === "shadow")).toHaveLength(7);
    expect(runnableChecks([])).toEqual([]);
  });

  it("runs every one of the 33 checks on the fixture snapshot, in check ID order", () => {
    const outcomes = run(modelOf(BUSY)).all;
    expect(outcomes).toHaveLength(33);
    const ids = outcomes.map((o) => o.checkId);
    expect([...ids].sort()).toEqual(ids);
    expect(new Set(ids)).toEqual(new Set(CHECK_CODES.map(checkIdOf)));
    for (const o of outcomes) expect(CheckOutcome.safeParse(o).success).toBe(true);
  });

  it("finds something in every launch family on a busy synthetic bill", () => {
    const outcomes = run(modelOf(BUSY));
    for (const c of [
      "CAL-03",
      "DUP-01",
      "LOS-01",
      "LOS-03",
      "RM-02",
      "RX-01",
      "RX-02",
      "RX-03",
      "CON-04",
      "IMP-02",
      "PKG-01",
      "DOC-07",
    ]) {
      expect([c, outcomes[c].outcome]).toEqual([c, "finding"]);
    }
  });
});

describe("a faulting check (BR6.13)", () => {
  it("records could not run - internal error, logged with the check ID only, and the rest run", () => {
    const logs = captureLogs();
    const planted = {
      ...CHECKS,
      "CAL-01": () => {
        throw new Error(`fault ${CANARY_VALUES[0]}`);
      },
    };
    const outcomes = run(modelOf(BUSY), { registry: planted });
    logs.stop();
    expect(outcomes["CAL-01"]).toMatchObject({
      outcome: "could-not-run",
      reasonNotRun: "internal-error",
      results: [],
    });
    expect(outcomes.all).toHaveLength(33);
    expect(outcomes["CAL-03"].outcome).toBe("finding");
    expect(logs.raw()).not.toContain(CANARY_VALUES[0]);
    expect(logs.lines().some((l) => l.event === "unit.fault" && l.code === "INTERNAL")).toBe(true);
  });
});

describe("reproducibility and exact arithmetic (BR6.11; NFR6.1)", () => {
  it("gives byte-identical outcomes and the same digest for the same model, run twice (S12)", () => {
    const model = modelOf(BUSY);
    const first = JSON.stringify(run(model).all);
    const second = JSON.stringify(run(structuredClone(model)).all);
    expect(second).toBe(first);
    const input = checkInputOf(model, content(), FIXTURE_SNAPSHOT, []);
    expect(inputDigest(input)).toBe(
      inputDigest(checkInputOf(structuredClone(model), content(), FIXTURE_SNAPSHOT, [])),
    );
    const changed = structuredClone(model);
    changed.lines[0].netAmount.value = 1;
    expect(inputDigest(checkInputOf(changed, content(), FIXTURE_SNAPSHOT, []))).not.toBe(
      inputDigest(input),
    );
  });

  it("keys results by check and lines, never by text: same input, same key, so marks survive a re-run (AC3.5.4)", () => {
    expect(resultKey("CAL-01", ["a", "b"])).toBe(resultKey("CAL-01", ["a", "b"]));
    expect(resultKey("CAL-01", ["a", "b"])).not.toBe(resultKey("CAL-02", ["a", "b"]));
    expect(resultKey("CAL-01", ["a"])).toMatch(/^CAL-01:[0-9a-f]{32}$/);
  });

  it("computes quantity x rate exactly, rounded once half away from zero (property test)", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 0, max: 100_000_000 }),
        fc.integer({ min: 0, max: 10_000_000 }),
        (q, rate) => {
          // q thousandths of a unit times rate paise, against the exact rational.
          const exact = BigInt(q) * BigInt(rate);
          const expected = (exact * BigInt(2) + BigInt(1000)) / BigInt(2000);
          expect(times(q / 1000, BigInt(rate))).toBe(expected);
        },
      ),
      { seed: 20261201, numRuns: 500 },
    );
  });

  it("adds GST to a ceiling exactly and rounds once (property test; R-15)", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 1, max: 10_000_000 }),
        fc.integer({ min: 0, max: 2_800 }),
        fc.integer({ min: 1, max: 100 }),
        (ceiling, bp, pack) => {
          const exact = BigInt(ceiling) * BigInt(10_000 + bp) * BigInt(pack);
          const expected = (exact * BigInt(2) + BigInt(10_000)) / BigInt(20_000);
          expect(withGst(BigInt(ceiling), BigInt(bp), pack)).toBe(expected);
        },
      ),
      { seed: 20261201, numRuns: 500 },
    );
    expect(tenThousandths(0.12)).toBe(BigInt(1200));
    expect(tenThousandths(0.123456)).toBeUndefined();
  });
});

describe("evidence on every finding (BR6.9, BR6.10; NFR5.1)", () => {
  it("cites lines with page and position, or documents, and a versioned reference for prices", () => {
    const outcomes = run(modelOf(BUSY)).all.filter((o) => o.outcome === "finding");
    expect(outcomes.length).toBeGreaterThan(15);
    const priced = new Set(["chk_rx-01", "chk_rx-02", "chk_con-04", "chk_imp-02", "chk_pkg-01"]);
    for (const outcome of outcomes) {
      for (const r of outcome.results) {
        expect(r.lineRefs.length + r.documentRefs.length).toBeGreaterThan(0);
        for (const ref of r.lineRefs) {
          expect(ref.page).toBeGreaterThanOrEqual(1);
          expect(ref.position.box).toBeDefined();
        }
        expect(r.resultKey.startsWith(outcome.checkId.slice(4).toUpperCase())).toBe(true);
        expect(r.affectedAmount).toBeGreaterThanOrEqual(0);
        if (r.kind === "guidance") expect(r.affectedAmount).toBe(0);
        if (priced.has(outcome.checkId)) {
          expect(r.reference?.version).toMatch(/^(fixture-1|as-printed)$/);
          expect(["printed-mrp", "nppa-ceiling", "nppa-device-cap", "package-terms"]).toContain(
            r.reference?.list,
          );
        }
      }
    }
  });
});

describe("run purpose and page facts (BR6.6; BR6.4)", () => {
  it("is first-look while a checked line is to confirm, full once none is; times never hold it", () => {
    const model = modelOf({
      docs: [finalBill([{ net: 1 }])],
      case: { admissionTime: { low: "2026-11-01T04:00:00Z" } },
    });
    expect(purposeOf(model, content())).toBe("full");
    model.lines[0].toConfirm = true;
    expect(purposeOf(model, content())).toBe("first-look");
    const lowGate = modelOf({
      docs: [finalBill([{ net: 1 }])],
      case: { admissionDate: { low: "2026-11-01" } },
    });
    expect(purposeOf(lowGate, content())).toBe("first-look");
  });

  it("orders page facts by file and page", () => {
    const record = (fileId: string, pageNumber: number) =>
      ({ fileId, pageNumber, state: "read", readAt: "x" }) as never;
    expect(
      pageFactsOf([record("fil_b", 2), record("fil_a", 3), record("fil_b", 1)]).map(
        (p) => `${p.fileId}${p.pageNumber}`,
      ),
    ).toEqual(["fil_a3", "fil_b1", "fil_b2"]);
  });
});

describe("runChecksOnLabelled (W6; BR6.14)", () => {
  const labelled = () => {
    const model = modelOf(BUSY);
    const lines = (id: string) =>
      model.lines
        .filter((l) => l.billDocumentId === id)
        .map((l) => {
          const { caseId: _c, billDocumentId: _b, ...rest } = l;
          void _c;
          void _b;
          return rest;
        });
    const {
      caseId: _ci,
      sessionId: _s,
      ruleLibraryVersion: _r,
      referenceDataVersions: _v,
      builtAt: _t,
      ...caseRest
    } = model.case;
    void [_ci, _s, _r, _v, _t];
    const strip = <T extends { caseId?: unknown }>(x: T) => {
      const { caseId: _x, ...rest } = x;
      void _x;
      return rest;
    };
    return {
      schemaVersion: 1,
      testBillId: newId("TestBillId"),
      case: caseRest,
      billDocuments: model.billDocuments.map((d) => ({
        ...strip(d),
        lines: lines(d.billDocumentId),
      })),
      paymentReceipts: model.paymentReceipts.map(strip),
      clinicalSummary: strip(model.clinicalSummary!),
      packageTerms: strip(model.packageTerms!),
      implantEvidence: [],
    };
  };

  it("runs every check, shadow included, on a labelled bill with every value confirmed", () => {
    const bill = labelled();
    (bill.case as Record<string, unknown>).admissionDate = {
      value: "2026-11-01",
      confidence: 0.5,
      source: "read",
      confirmed: true,
    };
    (bill.case as Record<string, unknown>).dischargeDate = {
      value: "2026-11-04",
      confidence: 0.5,
      source: "read",
      confirmed: true,
    };
    const result = runChecksOnLabelled({ labelledBill: bill, snapshot: FIXTURE_SNAPSHOT });
    expect(code(result)).toBe("OK");
    if (!result.ok) return;
    expect(result.value).toHaveLength(33);
    expect(result.value.filter((o) => o.stateAtRun === "shadow")).toHaveLength(7);
    expect(result.value.find((o) => o.checkId === "chk_los-01")?.outcome).toBe("finding");
  });

  it("refuses an unknown version first, then any field outside the shape", () => {
    expect(
      code(runChecksOnLabelled({ labelledBill: { schemaVersion: 9 }, snapshot: FIXTURE_SNAPSHOT })),
    ).toBe("SCHEMA_VERSION_UNKNOWN");
    expect(code(runChecksOnLabelled({ labelledBill: {}, snapshot: FIXTURE_SNAPSHOT }))).toBe(
      "SCHEMA_VERSION_UNKNOWN",
    );
    expect(
      code(
        runChecksOnLabelled({
          labelledBill: { ...labelled(), patientName: "x" },
          snapshot: FIXTURE_SNAPSHOT,
        }),
      ),
    ).toBe("VALIDATION_FAILED");
    const badSnapshot = snapshotWith(undefined, (s) => {
      s.catalogue = { nope: 1 };
    });
    expect(code(runChecksOnLabelled({ labelledBill: labelled(), snapshot: badSnapshot }))).toBe(
      "VALIDATION_FAILED",
    );
  });

  it("marks every value confirmed in the in-memory model, so nothing waits", () => {
    const parsedModel = modelOfLabelled(
      { ...labelled(), billDocuments: labelled().billDocuments } as never,
      content(),
    );
    expect(parsedModel.lines.every((l) => l.netAmount.confirmed && !l.toConfirm)).toBe(true);
  });
});

describe("log scan over the check paths (NFR8.1)", () => {
  it("never writes a line description, doctor or canary from a bill to a log or a result", () => {
    const approved = loadApprovedReaders();
    if (approved.ok) registerBillAnalysisLabels(approved.value);
    const logs = captureLogs();
    const canaryLines: LineSpec[] = CANARY_VALUES.map((value, i) => ({
      description: value,
      doctor: value,
      feeType: "consultant-visit",
      section: value,
      date: "2026-11-02",
      qty: 1,
      rate: 1_000 + i,
      net: 9_999,
    }));
    const model = modelOf({
      ...BUSY,
      docs: [
        finalBill([...canaryLines, ...canaryLines], {
          subtotals: [{ section: CANARY_VALUES[0], amount: 1 }],
        }),
      ],
    });
    const faulty = {
      ...CHECKS,
      "RX-01": () => {
        throw new Error(CANARY_VALUES.join(" "));
      },
    };
    const outcomes = run(model, { registry: faulty }).all;
    runChecksOnLabelled({
      labelledBill: { schemaVersion: 1, x: CANARY_VALUES[1] },
      snapshot: FIXTURE_SNAPSHOT,
    });
    logs.stop();
    const written = logs.raw() + JSON.stringify(outcomes);
    for (const canary of CANARY_VALUES) expect(written).not.toContain(canary);
  });
});

describe("speed (NFR1.2)", () => {
  jest.setTimeout(60_000);

  it("checks a 60-page, 2,000-line synthetic case within 5 s", () => {
    const entries = [
      "room-general-ward",
      "drug-paracetamol-500-tab",
      "fee-consultation",
      "lab-cbc",
      "consumable-iv-cannula-20g",
      "service-ot",
    ];
    const lines: LineSpec[] = Array.from({ length: 2000 }, (_, i) => ({
      description: `Synthetic service ${i}`,
      entry: entries[i % entries.length],
      category: (
        [
          "Room & Boarding",
          "Pharmacy (drugs)",
          "Professional Fees",
          "Laboratory",
          "Medical Consumables",
          "OT & Procedure",
        ] as const
      )[i % 6],
      date: `2026-11-0${1 + (i % 4)}`,
      qty: 2,
      rate: 12_550,
      mrp: 13_000,
      unit: i % 6 === 0 ? "day" : "tab",
      roomCategory: "general ward",
      net: 25_100,
      section: `Section ${i % 20}`,
    }));
    const model = modelOf({
      case: STAY,
      summary: true,
      docs: [
        finalBill(lines, {
          grossTotal: 50_200_000,
          subtotals: Array.from({ length: 20 }, (_, s) => ({
            section: `Section ${s}`,
            amount: 2_510_000,
          })),
        }),
      ],
    });
    const started = performance.now();
    const outcomes = run(model).all;
    const elapsed = performance.now() - started;
    expect(outcomes).toHaveLength(33);
    // Recorded for the code summary and the CI log (NFR1.2): the measured check time.
    process.stdout.write(
      `NFR1.2 check run: 60 pages, 2000 lines, 33 checks, ${Math.round(elapsed)} ms\n`,
    );
    expect(elapsed).toBeLessThan(5_000);
  });
});

// Fixes after the Group 3 review: RX-02 units against the ceiling's own unit (BR11.3), bounded
// facts and the runner's own shape check (BR6.13), DUP-07's carry-forward line and partial
// listing (BR8.3), DUP-03's sliding window (BR8.4) and IMP-02 on a line total (BR12.2).
// Synthetic bills and invented reference values only.
import { newId } from "@/contracts/server/ids/newId";
import { CheckResult } from "@/contracts/server/schemas/shapes";
import { FIXTURE_SNAPSHOT } from "@/units/bill-analysis/fixtures/snapshot";
import { runChecks } from "@/units/bill-analysis/checks/runner";
import { CHECKS } from "@/units/bill-analysis/checks/registry";
import { FACT_LIST_MAX } from "@/units/bill-analysis/checks/context";
import type { BillModel } from "@/units/bill-analysis/model/billModel";
import { BillModelRepository } from "@/units/bill-analysis/store/billModelRepository";
import { CheckRunRepository } from "@/units/bill-analysis/store/checkRunRepository";
import { InMemoryBillAnalysisStore } from "@/units/bill-analysis/store/inMemoryStore";
import { readRecord } from "../data/records";
import { finalBill, modelOf, outcomeOf, run, summary, type LineSpec } from "./factory";

const code = (r: { ok: boolean; error?: { code: string } }) => (r.ok ? "OK" : r.error!.code);

/** Stores a model, adds page readings, runs the checks through `runChecks` and reads the run back. */
async function storedRun(model: BillModel, pages: ReturnType<typeof readRecord>[] = []) {
  const store = new InMemoryBillAnalysisStore();
  const models = new BillModelRepository(store);
  const runs = new CheckRunRepository(store);
  const sessionId = model.case.sessionId;
  const saved = await models.save(sessionId, model);
  if (!saved.ok) throw new Error(`model not saved: ${saved.error.reason}`);
  for (const page of pages) await store.putPageReading({ ...page, sessionId });
  const result = await runChecks(
    { store, models, runs },
    { sessionId, snapshot: FIXTURE_SNAPSHOT },
  );
  const stored = await runs.list(sessionId);
  return { result, stored: stored.ok ? stored.value : [] };
}

describe("RX-02 compares a single unit only with a ceiling set per that unit (R-01, BR11.3)", () => {
  const drug = (unit: string, ceilingKey: string, rate: number): LineSpec => ({
    description: "Synthetic scheduled formulation",
    category: "Pharmacy (drugs)",
    drug: { genericName: "synthetic", ceilingKey },
    unit,
    qty: 1,
    rate,
    net: rate,
  });

  it("refuses a vial against a tablet ceiling, and ml against a vial ceiling", () => {
    const vial = modelOf({ docs: [finalBill([drug("vial", "nppa-paracetamol-500-tab", 9_999)])] });
    expect(summary(outcomeOf(vial, "RX-02"))).toBe(
      "could-not-run:units-not-comparable:ceiling-unit",
    );
    const ml = modelOf({ docs: [finalBill([drug("ml", "nppa-ceftriaxone-1g-inj", 9_999)])] });
    expect(summary(outcomeOf(ml, "RX-02"))).toBe("could-not-run:units-not-comparable:ceiling-unit");
  });

  it("compares a vial with a vial ceiling: 50.00 plus 12% is 56.00", () => {
    const at = modelOf({ docs: [finalBill([drug("vials", "nppa-ceftriaxone-1g-inj", 5_600)])] });
    expect(summary(outcomeOf(at, "RX-02"))).toBe("no-finding");
    const over = modelOf({ docs: [finalBill([drug("vial", "nppa-ceftriaxone-1g-inj", 5_601)])] });
    expect(outcomeOf(over, "RX-02").results[0]).toMatchObject({
      expected: 5_600,
      affectedAmount: 1,
    });
  });

  it("refuses a unit that names nothing, such as each", () => {
    const each = modelOf({ docs: [finalBill([drug("each", "nppa-paracetamol-500-tab", 9_999)])] });
    expect(summary(outcomeOf(each, "RX-02"))).toBe(
      "could-not-run:units-not-comparable:pack-size-or-unit",
    );
  });
});

describe("bounded facts and the runner's shape check (R-02, BR6.13)", () => {
  it("lists at most the first 40 missing pages of an 800-page total, with the count, and stores the run", async () => {
    const model = modelOf({ docs: [finalBill([{ net: 1, date: "2026-11-01", qty: 1 }])] });
    const page = {
      ...readRecord(model.case.sessionId),
      fileId: model.billDocuments[0].fileIds[0],
      pageOfPage: { current: 1, total: 800 },
    };
    const { result, stored } = await storedRun(model, [page]);
    expect(code(result)).toBe("OK");
    expect(stored).toHaveLength(1);
    const doc02 = stored[0].outcomes.find((o) => o.checkId === "chk_doc-02")!;
    expect(doc02.outcome).toBe("finding");
    const facts = doc02.results[0].facts;
    expect(facts.missingPages.split(",")).toHaveLength(FACT_LIST_MAX);
    expect(facts.missingPageCount).toBe("799");
    expect(stored[0].outcomes).toHaveLength(33);
  });

  it("keeps the 250 bed lines of one room category in one valid RM-02 result, and stores the run", async () => {
    const beds: LineSpec[] = Array.from({ length: 250 }, (_, i) => ({
      description: "Room charges general ward",
      category: "Room & Boarding",
      roomCategory: "general ward",
      unit: "day",
      date: new Date(Date.UTC(2026, 0, 1 + i)).toISOString().slice(0, 10),
      qty: 1,
      rate: i % 2 === 0 ? 250_000 : 300_000,
      net: i % 2 === 0 ? 250_000 : 300_000,
    }));
    const model = modelOf({ docs: [finalBill(beds)] });
    const { result, stored } = await storedRun(model);
    expect(code(result)).toBe("OK");
    const rm02 = stored[0].outcomes.find((o) => o.checkId === "chk_rm-02")!;
    expect(rm02.outcome).toBe("finding");
    const r = rm02.results[0];
    expect(CheckResult.safeParse(r).success).toBe(true);
    expect(r.facts.lines).toBe("250");
    expect(r.facts.dates.split(",")).toHaveLength(FACT_LIST_MAX);
    expect(r.facts.distinctRates).toBe("250000,300000");
    expect(r.lineRefs).toHaveLength(250);
  });

  it("records a check whose result breaks the shape as internal error, and the others still stand", () => {
    const planted = {
      ...CHECKS,
      "CAL-01": ((_context, out) =>
        out.add({
          key: ["planted"],
          suggestedClass: "likely-error",
          confidence: "high",
          documents: [newId("FileId")],
          facts: { tooLong: "1".repeat(3_000) },
        })) as (typeof CHECKS)["CAL-01"],
    };
    const model = modelOf({
      docs: [finalBill([{ net: 800_000, qty: 3, rate: 250_000 }], { grossTotal: 1 })],
    });
    const outcomes = run(model, { registry: planted });
    expect(outcomes["CAL-01"]).toMatchObject({
      outcome: "could-not-run",
      reasonNotRun: "internal-error",
      results: [],
    });
    expect(outcomes.all).toHaveLength(33);
    expect(outcomes["CAL-03"].outcome).toBe("finding");
  });
});

describe("DUP-07 carry-forward lines and partial listings (R-03, BR8.3)", () => {
  const room = (date: string, net = 125_000): LineSpec => ({
    description: "Room charges general ward",
    category: "Room & Boarding",
    date,
    net,
  });
  const interim = (lines: LineSpec[], total = 250_000) => ({
    role: "interim-hospital" as const,
    key: "interim-9",
    billNumber: "SYN-INT-9",
    lines,
    totals: { grossTotal: total },
  });

  it("needs a line that names the interim bill or says it is brought forward, not an amount alone", () => {
    const plain = modelOf({
      docs: [
        finalBill([
          { description: "Consultation fee", net: 250_000 },
          { description: "Surgeon fee", net: 250_000 },
        ]),
        interim([room("2026-11-02"), room("2026-11-03")]),
      ],
    });
    expect(summary(outcomeOf(plain, "DUP-07"))).toBe("no-finding");
    const byNumber = modelOf({
      docs: [
        finalBill([
          { description: "SYN-INT-9 balance", net: 250_000 },
          { description: "Bill b/f", net: 250_000 },
        ]),
        interim([room("2026-11-02"), room("2026-11-03")]),
      ],
    });
    expect(outcomeOf(byNumber, "DUP-07").results[0]).toMatchObject({
      suggestedClass: "likely-error",
      facts: { pattern: "carried-forward-twice" },
    });
  });

  it("is Worth asking (Medium) when only some interim lines are listed again", () => {
    const m = modelOf({
      docs: [
        finalBill([{ description: "Previous bill amount", net: 250_000 }, room("2026-11-02")]),
        interim([room("2026-11-02"), room("2026-11-03")]),
      ],
    });
    const r = outcomeOf(m, "DUP-07").results[0];
    expect(r).toMatchObject({
      suggestedClass: "worth-asking",
      confidence: "medium",
      affectedAmount: 125_000,
      facts: { pattern: "carried-forward-and-partly-listed", listedAgain: "1", interimLines: "2" },
    });
  });
});

describe("DUP-03 examines every pair inside the window (R-04, BR8.4)", () => {
  it("finds days 1 and 3, and days 3 and 5, with a 3-day window", () => {
    const cbc = (date: string): LineSpec => ({
      description: "CBC",
      category: "Laboratory",
      entry: "lab-cbc",
      date,
      net: 40_000,
    });
    const m = modelOf({
      summary: true,
      docs: [finalBill([cbc("2026-11-01"), cbc("2026-11-03"), cbc("2026-11-05")])],
    });
    const o = outcomeOf(m, "DUP-03");
    expect(o.results.map((r) => r.facts.days).sort()).toEqual([
      "2026-11-01,2026-11-03",
      "2026-11-03,2026-11-05",
    ]);
  });
});

describe("IMP-02 on a line total (R-05, BR12.2)", () => {
  // Synthetic cap 30,000.00 plus 12% GST = 33,600.00 per stent.
  const stents = (net: number, qty?: number): LineSpec => ({
    description: "DES stent",
    category: "Implants & Devices",
    entry: "implant-des",
    implant: { deviceKind: "coronary-stent", capKey: "nppa-des" },
    ...(qty !== undefined ? { qty } : {}),
    net,
  });

  it("compares two stents' total with twice the limit", () => {
    expect(
      summary(outcomeOf(modelOf({ docs: [finalBill([stents(6_720_000, 2)])] }), "IMP-02")),
    ).toBe("no-finding");
    const over = outcomeOf(modelOf({ docs: [finalBill([stents(6_800_000, 2)])] }), "IMP-02");
    expect(over.results[0]).toMatchObject({
      billed: 6_800_000,
      expected: 6_720_000,
      affectedAmount: 80_000,
      facts: { priceField: "netAmount", quantity: "2" },
    });
  });

  it("could not run with neither a unit rate nor a quantity", () => {
    expect(summary(outcomeOf(modelOf({ docs: [finalBill([stents(6_800_000)])] }), "IMP-02"))).toBe(
      "could-not-run:missing-data:unit-rate-or-quantity",
    );
  });
});

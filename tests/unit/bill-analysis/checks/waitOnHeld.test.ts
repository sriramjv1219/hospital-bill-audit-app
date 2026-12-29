// family-ui code generation Step 7 (CN-FU7, OQ-FU10; NFR4.1; Functional Design R-13): a result that
// cites, shares or reads a line still to confirm waits instead of using the unconfirmed value, and
// appears with the confirmed amount once the family confirms. Each case below has a confident value
// where the check already tests one and a low, unconfirmed value elsewhere on the line. The test
// factory never works out `toConfirm`, so `held` does it as the bill-model build does (BR2.7).
// Synthetic bills only.
import type { BillLine, BillModel, ValueRead } from "@/units/bill-analysis/model/billModel";
import { refreshLine } from "@/units/bill-analysis/builder/lineState";
import { readSnapshotContent } from "@/units/bill-analysis/model/snapshotContent";
import { FIXTURE_SNAPSHOT } from "@/units/bill-analysis/fixtures/snapshot";
import { CheckContext, lineSharesOf, OutcomeBuilder } from "@/units/bill-analysis/checks/context";
import { checkInputOf } from "@/units/bill-analysis/checks/runner";
import type { CheckCode } from "@/units/bill-analysis/checks/checkIds";
import { finalBill, modelOf, outcomeOf, summary, STAY, type LineSpec } from "./factory";

/** The model with each line's `toConfirm` worked out as the bill-model build does. */
const held = (m: BillModel): BillModel => ({
  ...m,
  lines: m.lines.map((l) => refreshLine(l, m.settings, false)),
});

const VALUE_FIELDS = [
  "serviceDate",
  "quantity",
  "unitRate",
  "grossAmount",
  "discount",
  "tax",
  "netAmount",
  "mrp",
] as const;

/** The model after the family confirmed every value as read (BR2.6): nothing is left to confirm. */
const confirmed = (m: BillModel): BillModel => ({
  ...m,
  lines: m.lines.map((l) => {
    const next: Record<string, unknown> = { ...l, descriptionConfirmed: true };
    for (const field of VALUE_FIELDS) {
      const value = l[field] as ValueRead<unknown> | undefined;
      if (value) next[field] = { ...value, confidence: 1, confirmed: true };
    }
    return refreshLine(next as unknown as BillLine, m.settings, true);
  }),
});

const WAITING = "could-not-run:awaiting-confirmation";

/** Runs one check on the held model and on the confirmed one. */
function beforeAndAfter(spec: Parameters<typeof modelOf>[0], code: CheckCode) {
  const model = held(modelOf(spec));
  expect(model.lines.some((l) => l.toConfirm)).toBe(true);
  return { before: outcomeOf(model, code), after: outcomeOf(confirmed(model), code) };
}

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
const injection = (extra: Partial<LineSpec> = {}): LineSpec => ({
  description: "Ceftriaxone 1 g injection",
  category: "Pharmacy (drugs)",
  entry: "drug-ceftriaxone-1g-inj",
  date: "2026-11-02",
  qty: 1,
  rate: 6_000,
  net: 6_000,
  ...extra,
});
const pkgLine: LineSpec = { description: "Appendectomy package", category: "Package", net: 1 };

describe("each NFR4.1 check waits on a held line, then reports the confirmed amount", () => {
  it("LOS-01: room days beyond the stay, with a held description", () => {
    const { before, after } = beforeAndAfter(
      { case: STAY, docs: [finalBill([bed({ qty: 5, net: 1_250_000, lowDescription: true })])] },
      "LOS-01",
    );
    expect(summary(before)).toBe(WAITING);
    expect(after.results[0].affectedAmount).toBe(250_000);
  });

  it("LOS-03: a charge before admission, with a held net amount", () => {
    const { before, after } = beforeAndAfter(
      { case: STAY, docs: [finalBill([bed({ date: "2026-10-31", net: { low: 240_000 } })])] },
      "LOS-03",
    );
    expect(summary(before)).toBe(WAITING);
    expect(after.results[0].affectedAmount).toBe(240_000);
  });

  it("RM-02: a rate change in one room category, with a held description", () => {
    const { before, after } = beforeAndAfter(
      {
        docs: [
          finalBill([
            bed(),
            bed({ date: "2026-11-02", rate: 300_000, net: 300_000, lowDescription: true }),
          ]),
        ],
      },
      "RM-02",
    );
    expect(summary(before)).toBe(WAITING);
    expect(after.results[0].affectedAmount).toBe(50_000);
  });

  it("PKG-02: an itemised line the package includes, with a held net amount", () => {
    const ot: LineSpec = {
      description: "OT charges",
      entry: "service-ot",
      category: "OT & Procedure",
      net: { low: 290_000 },
    };
    const { before, after } = beforeAndAfter(
      {
        terms: { price: 1, include: ["Operation theatre charges"] },
        docs: [finalBill([pkgLine, ot])],
      },
      "PKG-02",
    );
    expect(summary(before)).toBe(WAITING);
    expect(after.results[0].affectedAmount).toBe(290_000);
  });

  it("PKG-03: room days beyond the package days, with a held net amount", () => {
    const room: LineSpec = {
      category: "Room & Boarding",
      unit: "day",
      qty: 4,
      rate: 250_000,
      net: { low: 1_000_000 },
    };
    const { before, after } = beforeAndAfter(
      { case: STAY, terms: { price: 1, days: 2 }, docs: [finalBill([pkgLine, room])] },
      "PKG-03",
    );
    expect(summary(before)).toBe(WAITING);
    expect(after.results[0].affectedAmount).toBe(500_000);
  });

  it("DUP-01: a repeated injection, with a held description on the repeat", () => {
    const { before, after } = beforeAndAfter(
      { docs: [finalBill([injection(), injection({ lowDescription: true })])] },
      "DUP-01",
    );
    expect(summary(before)).toBe(WAITING);
    expect(after.results[0].affectedAmount).toBe(6_000);
  });

  it("DUP-03: a repeated investigation, with a held net amount", () => {
    const cbc = (date: string, net: LineSpec["net"] = 40_000): LineSpec => ({
      description: "CBC",
      category: "Laboratory",
      entry: "lab-cbc",
      date,
      net,
    });
    const { before, after } = beforeAndAfter(
      { summary: true, docs: [finalBill([cbc("2026-11-01"), cbc("2026-11-03", { low: 45_000 })])] },
      "DUP-03",
    );
    expect(summary(before)).toBe(WAITING);
    expect(after.results[0].affectedAmount).toBe(45_000);
  });

  it("DUP-05: an itemised service inside a package, with a held net amount", () => {
    const pkg: LineSpec = { ...pkgLine, date: STAY.admissionDate, net: 9_000_000 };
    const lab: LineSpec = {
      description: "CBC",
      category: "Laboratory",
      date: "2026-11-02",
      net: { low: 40_000 },
    };
    const { before, after } = beforeAndAfter(
      { case: STAY, docs: [finalBill([pkg, lab])] },
      "DUP-05",
    );
    expect(summary(before)).toBe(WAITING);
    expect(after.results[0].affectedAmount).toBe(40_000);
  });

  it("DUP-05: an item whose date is still to confirm waits, even when read outside the period", () => {
    const pkg: LineSpec = { ...pkgLine, date: STAY.admissionDate, net: 9_000_000 };
    const lab: LineSpec = {
      description: "CBC",
      category: "Laboratory",
      date: { low: "2026-12-20" },
      net: 40_000,
    };
    const xray: LineSpec = {
      description: "X-ray",
      category: "Radiology & Imaging",
      date: "2026-11-02",
      net: 90_000,
    };
    const o = outcomeOf(
      held(modelOf({ case: STAY, docs: [finalBill([pkg, lab, xray])] })),
      "DUP-05",
    );
    expect(o).toMatchObject({ outcome: "finding", note: "awaiting-confirmation" });
    expect(o.results[0].affectedAmount).toBe(90_000);
  });

  it("DUP-07: an interim bill carried forward and listed again, with a held listed line", () => {
    const room = (date: string, extra: Partial<LineSpec> = {}): LineSpec => ({
      description: "Room charges general ward",
      category: "Room & Boarding",
      date,
      qty: 1,
      rate: 125_000,
      net: 125_000,
      ...extra,
    });
    const carry: LineSpec = { description: "Interim bill amount", net: 250_000 };
    const spec = {
      case: { billStage: "at-discharge" as const },
      docs: [
        finalBill([carry, room("2026-11-02"), room("2026-11-03", { lowDescription: true })]),
        {
          role: "interim-hospital" as const,
          key: "interim-1",
          lines: [room("2026-11-02"), room("2026-11-03")],
          totals: { grossTotal: 250_000 },
        },
      ],
    };
    const { before, after } = beforeAndAfter(spec, "DUP-07");
    expect(summary(before)).toBe(WAITING);
    expect(after.results[0]).toMatchObject({ affectedAmount: 250_000 });
    expect(after.results[0].facts.pattern).toBe("carried-forward-and-listed");
  });

  it("DUP-07: a second carry line still to confirm holds the interim bill back", () => {
    const carry = (net: LineSpec["net"]): LineSpec => ({ description: "Interim bill amount", net });
    const spec = {
      docs: [
        finalBill([carry(250_000), carry({ low: 250_000 })]),
        {
          role: "interim-hospital" as const,
          key: "interim-1",
          lines: [] as LineSpec[],
          totals: { grossTotal: 250_000 },
        },
      ],
    };
    const { before, after } = beforeAndAfter(spec, "DUP-07");
    expect(summary(before)).toBe(WAITING);
    expect(after.results[0].facts.pattern).toBe("carried-forward-twice");
  });

  it("CLN-01: an item restricted to another gender, with a held net amount", () => {
    const hysterectomy: LineSpec = {
      description: "Hysterectomy",
      category: "OT & Procedure",
      entry: "service-hysterectomy",
      net: { low: 4_900_000 },
    };
    const { before, after } = beforeAndAfter(
      { case: { patientGender: "male" }, docs: [finalBill([hysterectomy])] },
      "CLN-01",
    );
    expect(summary(before)).toBe(WAITING);
    expect(after.results[0].affectedAmount).toBe(4_900_000);
  });

  it("CON-03: a consumable above its typical quantity, with a held description", () => {
    const cannula: LineSpec = {
      category: "Medical Consumables",
      entry: "consumable-iv-cannula-20g",
      qty: 9,
      rate: 15_000,
      net: 135_000,
      lowDescription: true,
    };
    const { before, after } = beforeAndAfter(
      { case: STAY, docs: [finalBill([cannula])] },
      "CON-03",
    );
    expect(summary(before)).toBe(WAITING);
    expect(after.results[0].affectedAmount).toBe(15_000);
  });
});

describe("cases the per-check review found", () => {
  it("LOS-01: a held bed line that is not counted still holds the result (its rate was read)", () => {
    const counted = bed({ qty: 5, net: 1_250_000 });
    const other = bed({ unit: "nos", qty: 1, net: 250_000, lowDescription: true });
    const model = held(modelOf({ case: STAY, docs: [finalBill([counted, other])] }));
    expect(summary(outcomeOf(model, "LOS-01"))).toBe(WAITING);
    expect(summary(outcomeOf(confirmed(model), "LOS-01"))).toBe("finding:1");
  });

  it("CAL-03: a held round-off line read for the bill total holds the result back", () => {
    const lines: LineSpec[] = [
      { description: "Consultation", net: 100_000 },
      { description: "Round off", kind: "round-off", net: 50, lowDescription: true },
    ];
    const model = held(modelOf({ docs: [finalBill(lines, { grossTotal: 120_000 })] }));
    expect(summary(outcomeOf(model, "CAL-03"))).toBe(WAITING);
    expect(summary(outcomeOf(confirmed(model), "CAL-03"))).toBe("finding:1");
  });
});

describe("OutcomeBuilder.add (CN-FU7)", () => {
  const content = readSnapshotContent(FIXTURE_SNAPSHOT);
  if (!content.ok) throw new Error("fixture snapshot");
  const model = held(
    modelOf({ docs: [finalBill([injection(), injection({ lowDescription: true, rate: 7_000 })])] }),
  );
  const [ok, low] = model.lines;
  const builder = () =>
    new OutcomeBuilder(
      "CAL-01",
      new CheckContext(checkInputOf(model, content.value, FIXTURE_SNAPSHOT, [])),
    );
  const base = { key: ["k"], suggestedClass: "worth-asking", confidence: "medium" } as const;

  it("adds a result whose lines are all confirmed", () => {
    const out = builder();
    out.add({ ...base, lines: [ok!], affected: BigInt(100) });
    expect([out.results.length, out.awaiting]).toEqual([1, 0]);
  });

  it("refuses a result citing a held line, and counts it as waiting", () => {
    const out = builder();
    out.add({ ...base, lines: [ok!, low!], affected: BigInt(100) });
    expect([out.results.length, out.awaiting]).toEqual([0, 1]);
  });

  it("refuses a result that only shares or only reads a held line", () => {
    const shares = builder();
    shares.add({ ...base, lines: [ok!], shares: [[low!, BigInt(5)]], affected: BigInt(5) });
    expect([shares.results.length, shares.awaiting]).toEqual([0, 1]);
    const reads = builder();
    reads.add({ ...base, lines: [ok!], reads: [low!], affected: BigInt(5) });
    expect([reads.results.length, reads.awaiting]).toEqual([0, 1]);
  });

  it("adds guidance that lists a held line, with no amount and no shares", () => {
    const out = builder();
    out.add({ ...base, kind: "guidance", lines: [ok!, low!], affected: BigInt(100) });
    expect(out.results).toHaveLength(1);
    expect(out.results[0]).toMatchObject({ affectedAmount: 0 });
    expect(out.results[0].lineShares).toBeUndefined();
    expect(out.awaiting).toBe(0);
  });

  it("never gives a share from a waiting line: such a result is not added at all", () => {
    const out = builder();
    out.add({ ...base, lines: [low!], affected: BigInt(6_000) });
    expect(out.results).toEqual([]);
    // The share computation itself would have given the held line a share.
    expect(lineSharesOf([low!], BigInt(6_000), undefined)).toEqual({ [low!.lineId]: 6_000 });
  });

  it("keeps the shares rule for an empty shares list", () => {
    const out = builder();
    out.add({ ...base, lines: [ok!], shares: [], affected: BigInt(1) });
    expect(out.results).toHaveLength(1);
  });
});

describe("guidance and the outcome note", () => {
  it("DOC-01 lists all three undated lines when one of them is held", () => {
    const undated = (extra: Partial<LineSpec> = {}): LineSpec => ({
      description: "Dressing",
      qty: 1,
      net: 10_000,
      ...extra,
    });
    const model = held(
      modelOf({ docs: [finalBill([undated(), undated({ lowDescription: true }), undated()])] }),
    );
    const o = outcomeOf(model, "DOC-01");
    const dates = o.results.find((r) => r.facts.missing === "service-date");
    expect(dates?.lineRefs).toHaveLength(3);
  });

  it("one finding and one waiting candidate give a finding with the note", () => {
    const model = held(
      modelOf({
        case: STAY,
        docs: [
          finalBill([
            bed({ date: "2026-10-31" }),
            bed({ date: "2026-11-05", net: { low: 250_000 } }),
          ]),
        ],
      }),
    );
    const o = outcomeOf(model, "LOS-03");
    expect(o).toMatchObject({ outcome: "finding", note: "awaiting-confirmation" });
    expect(o.results).toHaveLength(1);
    expect(outcomeOf(confirmed(model), "LOS-03").note).toBeUndefined();
  });
});

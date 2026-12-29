// Step 25: the duplicate checks DUP-01, DUP-06, DUP-07 and shadow DUP-03, DUP-04, DUP-05
// (BR8.1 to BR8.6; Q6 A). Synthetic bills only.
import type { BillModel } from "@/units/bill-analysis/model/billModel";
import { refreshLine } from "@/units/bill-analysis/builder/lineState";
import {
  finalBill,
  modelOf,
  outcomeOf,
  snapshotWith,
  summary,
  STAY,
  type LineSpec,
} from "./factory";

const day = "2026-11-02";
const room = (extra: Partial<LineSpec> = {}): LineSpec => ({
  description: "Room charges general ward",
  category: "Room & Boarding",
  date: day,
  qty: 1,
  rate: 250_000,
  net: 250_000,
  ...extra,
});
const injection = (extra: Partial<LineSpec> = {}): LineSpec => ({
  description: "Ceftriaxone 1 g injection",
  category: "Pharmacy (drugs)",
  entry: "drug-ceftriaxone-1g-inj",
  date: day,
  qty: 1,
  rate: 6_000,
  net: 6_000,
  ...extra,
});

describe("DUP-01 exact duplicates (BR8.1; Q6 A)", () => {
  it("is a Likely error for a once-a-day item repeated (AC4.2.1)", () => {
    const consult = {
      description: "Consultation",
      entry: "fee-consultation",
      date: day,
      net: 120_000,
    };
    const o = outcomeOf(modelOf({ docs: [finalBill([consult, consult])] }), "DUP-01");
    expect(o.results[0]).toMatchObject({
      suggestedClass: "likely-error",
      confidence: "high",
      affectedAmount: 120_000,
    });
    expect(o.results[0].facts.basis).toBe("once-a-day");
  });

  it("is Worth asking for two doses of one injection, Likely error with the same code and time", () => {
    const o = outcomeOf(modelOf({ docs: [finalBill([injection(), injection()])] }), "DUP-01");
    expect(o.results[0]).toMatchObject({ suggestedClass: "worth-asking", confidence: "medium" });
    const coded = injection({ code: "PH103", time: "2026-11-02T04:30:00Z" });
    const same = outcomeOf(modelOf({ docs: [finalBill([coded, coded])] }), "DUP-01");
    expect(same.results[0].facts.basis).toBe("same-code-and-time");
    expect(same.results[0].suggestedClass).toBe("likely-error");
  });

  it("counts every repeat after the first once, and a reversal cancels one repeat", () => {
    const three = outcomeOf(modelOf({ docs: [finalBill([room(), room(), room()])] }), "DUP-01");
    expect(three.results[0]).toMatchObject({ affectedAmount: 500_000 });
    expect(three.results[0].lineRefs).toHaveLength(3);
    const reversed = modelOf({
      docs: [
        finalBill([
          room(),
          room(),
          room({ net: -250_000, kind: "reversal", rate: undefined, qty: undefined }),
        ]),
      ],
    });
    expect(summary(outcomeOf(reversed, "DUP-01"))).toBe("no-finding");
  });

  it("does not group lines that differ in date, quantity, rate or amount", () => {
    const lines = [room(), room({ date: "2026-11-03" }), room({ qty: 2, net: 500_000 })];
    expect(summary(outcomeOf(modelOf({ docs: [finalBill(lines)] }), "DUP-01"))).toBe("no-finding");
  });

  it("waits when a repeat uses a low value, and could not run without dates or an itemised bill", () => {
    const low = modelOf({ docs: [finalBill([room(), room({ net: { low: 250_000 } })])] });
    expect(summary(outcomeOf(low, "DUP-01"))).toBe("could-not-run:awaiting-confirmation");
    const undated = modelOf({ docs: [finalBill([room({ date: undefined })])] });
    expect(summary(outcomeOf(undated, "DUP-01"))).toBe("could-not-run:missing-data:service-date");
    const summaryOnly = modelOf({ docs: [finalBill([], {}, { summary: true })] });
    expect(summary(outcomeOf(summaryOnly, "DUP-01"))).toBe(
      "could-not-run:missing-document:itemised-bill",
    );
  });
});

describe("DUP-06 cross-bill duplicates (BR8.2)", () => {
  const pharmacyBill = (lines: LineSpec[], inCaseTotal = true) => ({
    role: "pharmacy" as const,
    key: "pharmacy",
    lines,
    inCaseTotal,
  });

  it("finds the same item on the hospital bill and a separate pharmacy bill (AC4.2.2)", () => {
    const o = outcomeOf(
      modelOf({ docs: [finalBill([injection()]), pharmacyBill([injection({ rate: undefined })])] }),
      "DUP-06",
    );
    expect(summary(o)).toBe("finding:1");
    expect(o.results[0].lineRefs).toHaveLength(2);
    expect(o.results[0].affectedAmount).toBe(6_000);
  });

  it("does not compare a carried-in pharmacy bill, and notes when there is none", () => {
    const carried = outcomeOf(
      modelOf({ docs: [finalBill([injection()]), pharmacyBill([injection()], false)] }),
      "DUP-06",
    );
    expect(carried).toMatchObject({ outcome: "no-finding", note: "pharmacy-bill-carried-in" });
    const none = outcomeOf(modelOf({ docs: [finalBill([injection()])] }), "DUP-06");
    expect(none).toMatchObject({ outcome: "no-finding", note: "no-pharmacy-bill" });
  });

  it("finds nothing for different dates, waits on a low amount, and needs a primary bill", () => {
    const other = modelOf({
      docs: [finalBill([injection()]), pharmacyBill([injection({ date: "2026-11-05" })])],
    });
    expect(summary(outcomeOf(other, "DUP-06"))).toBe("no-finding");
    const low = modelOf({
      docs: [finalBill([injection()]), pharmacyBill([injection({ net: { low: 6_000 } })])],
    });
    expect(summary(outcomeOf(low, "DUP-06"))).toBe("could-not-run:awaiting-confirmation");
    expect(summary(outcomeOf(modelOf({ docs: [] }), "DUP-06"))).toBe(
      "could-not-run:missing-document:bill",
    );
  });
});

describe("DUP-07 interim carry-forward (BR8.3; S5)", () => {
  const interim = (total = 250_000, lines: LineSpec[] = [room()]) => ({
    role: "interim-hospital" as const,
    key: "interim-1",
    lines,
    totals: { grossTotal: total },
  });
  const carry = (net = 250_000): LineSpec => ({ description: "Interim bill amount", net });
  const half = (date = day) => room({ date, rate: 125_000, net: 125_000 });

  it("finds an interim bill carried forward and also listed line by line", () => {
    const m = modelOf({
      case: { billStage: "at-discharge" },
      docs: [
        finalBill([carry(), half(), half("2026-11-03")]),
        interim(250_000, [half(), half("2026-11-03")]),
      ],
    });
    const o = outcomeOf(m, "DUP-07");
    expect(summary(o)).toBe("finding:1");
    expect(o.results[0].facts.pattern).toBe("carried-forward-and-listed");
    expect(o.results[0].affectedAmount).toBe(250_000);
  });

  it("finds an interim total carried forward twice, within the tolerance", () => {
    const m = modelOf({ docs: [finalBill([carry(250_050), carry(249_950)]), interim()] });
    expect(outcomeOf(m, "DUP-07").results[0].facts.pattern).toBe("carried-forward-twice");
    const once = modelOf({ docs: [finalBill([carry(250_101)]), interim()] });
    expect(summary(outcomeOf(once, "DUP-07"))).toBe("no-finding");
  });

  it("does not apply while in hospital, and notes a case with no interim bill", () => {
    const inHospital = modelOf({
      case: { billStage: "still-in-hospital" },
      docs: [finalBill([carry()]), interim()],
    });
    expect(summary(outcomeOf(inHospital, "DUP-07"))).toBe("could-not-run:not-applicable-at-stage");
    const none = outcomeOf(modelOf({ docs: [finalBill([carry()])] }), "DUP-07");
    expect(none.note).toBe("no-interim-bill");
  });

  it("could not run without a final bill or the interim total, and waits on a low carry line", () => {
    const interimOnly = modelOf({
      docs: [{ ...finalBill([carry()]), type: "interim-bill" }, interim()],
    });
    expect(summary(outcomeOf(interimOnly, "DUP-07"))).toBe(
      "could-not-run:missing-document:final-bill",
    );
    const noTotal = modelOf({ docs: [finalBill([carry()]), { ...interim(), totals: {} }] });
    expect(summary(outcomeOf(noTotal, "DUP-07"))).toBe(
      "could-not-run:missing-data:interim-bill-total",
    );
    const low = modelOf({
      docs: [
        finalBill([carry(), carry()].map((l) => ({ ...l, net: { low: 250_000 } }))),
        interim(),
      ],
    });
    expect(summary(outcomeOf(low, "DUP-07"))).toBe("could-not-run:awaiting-confirmation");
  });
});

describe("DUP-03 repeated investigations, shadow (BR8.4)", () => {
  const cbc = (date: string): LineSpec => ({
    description: "CBC",
    category: "Laboratory",
    entry: "lab-cbc",
    date,
    net: 40_000,
  });

  it("is Worth asking for the same test on two days in the window with no note (AC4.2.6)", () => {
    const m = modelOf({ summary: true, docs: [finalBill([cbc("2026-11-01"), cbc("2026-11-03")])] });
    const o = outcomeOf(m, "DUP-03");
    expect(o).toMatchObject({ stateAtRun: "shadow", outcome: "finding" });
    expect(o.results[0]).toMatchObject({ suggestedClass: "worth-asking", affectedAmount: 40_000 });
  });

  it("gives nothing when the summary notes it (AC4.2.4) or the days are outside the window", () => {
    const noted = modelOf({
      summary: { notedInvestigations: ["Complete blood count"] },
      docs: [finalBill([cbc("2026-11-01"), cbc("2026-11-02")])],
    });
    expect(summary(outcomeOf(noted, "DUP-03"))).toBe("no-finding");
    const apart = modelOf({
      summary: true,
      docs: [finalBill([cbc("2026-11-01"), cbc("2026-11-04")])],
    });
    expect(summary(outcomeOf(apart, "DUP-03"))).toBe("no-finding");
  });

  it("could not run without the window setting or the discharge summary (S7)", () => {
    const m = modelOf({ docs: [finalBill([cbc("2026-11-01"), cbc("2026-11-02")])] });
    expect(summary(outcomeOf(m, "DUP-03"))).toBe(
      "could-not-run:missing-document:discharge-summary",
    );
    const noWindow = snapshotWith(undefined, (s) => {
      delete (s.referenceItems as { analysisSettings: Record<string, unknown> }).analysisSettings
        .repeatInvestigationWindowDays;
    });
    expect(summary(outcomeOf(m, "DUP-03", { snapshot: noWindow }))).toBe(
      "could-not-run:no-reference-data:repeat-investigation-window",
    );
  });
});

describe("DUP-04 professional visits, shadow (BR8.5)", () => {
  const visit = (extra: Partial<LineSpec> = {}): LineSpec => ({
    description: "Consultation",
    category: "Professional Fees",
    feeType: "consultant-visit",
    doctor: "Dr Synthetic One",
    date: day,
    net: 120_000,
    ...extra,
  });

  it("is Worth asking above the daily number (AC4.2.5), counting the extra visits", () => {
    const o = outcomeOf(
      modelOf({ docs: [finalBill([visit(), visit({ qty: 2, net: 240_000 })])] }),
      "DUP-04",
    );
    expect(o.results[0]).toMatchObject({ suggestedClass: "worth-asking", affectedAmount: 240_000 });
    expect(o.results[0].facts.visits).toBe("3");
  });

  it("gives nothing for different doctors or days, and could not run without the setting", () => {
    const lines = [visit(), visit({ doctor: "Dr Synthetic Two" }), visit({ date: "2026-11-03" })];
    const m = modelOf({ docs: [finalBill(lines)] });
    expect(summary(outcomeOf(m, "DUP-04"))).toBe("no-finding");
    const none = snapshotWith(undefined, (s) => {
      delete (s.referenceItems as { analysisSettings: Record<string, unknown> }).analysisSettings
        .maxConsultantVisitsPerDay;
    });
    expect(summary(outcomeOf(m, "DUP-04", { snapshot: none }))).toBe(
      "could-not-run:no-reference-data:max-consultant-visits",
    );
  });

  it("waits when a visit over the number has a low date", () => {
    const m = modelOf({ docs: [finalBill([visit(), visit({ date: { low: day } })])] });
    expect(summary(outcomeOf(m, "DUP-04"))).toBe("could-not-run:awaiting-confirmation");
  });
});

describe("DUP-05 package and itemised, shadow (BR8.6)", () => {
  const pkg: LineSpec = {
    description: "Appendectomy package",
    category: "Package",
    date: STAY.admissionDate,
    net: 9_000_000,
  };
  const lab: LineSpec = {
    description: "CBC",
    category: "Laboratory",
    date: "2026-11-02",
    net: 40_000,
  };

  it("is Worth asking for itemised services inside the stay beside a package line", () => {
    const m = modelOf({ case: STAY, docs: [finalBill([pkg, lab])] });
    const o = outcomeOf(m, "DUP-05");
    expect(o.results[0]).toMatchObject({ affectedAmount: 40_000 });
    expect(o.results[0].facts.itemisedSections).toBe("laboratory");
  });

  it("leaves out excluded categories and services outside the package days", () => {
    const excluded = modelOf({
      case: STAY,
      terms: { exclude: ["Laboratory"], price: 1 },
      docs: [finalBill([pkg, lab])],
    });
    expect(summary(outcomeOf(excluded, "DUP-05"))).toBe("no-finding");
    const short = modelOf({
      case: STAY,
      terms: { days: 1, price: 1 },
      docs: [finalBill([pkg, lab])],
    });
    expect(summary(outcomeOf(short, "DUP-05"))).toBe("no-finding");
  });

  it("notes no package, and could not run without the admission date", () => {
    expect(outcomeOf(modelOf({ docs: [finalBill([lab])] }), "DUP-05").note).toBe("no-package");
    expect(summary(outcomeOf(modelOf({ docs: [finalBill([pkg, lab])] }), "DUP-05"))).toBe(
      "could-not-run:missing-data:admission-date",
    );
  });
});

// family-ui code generation Step 7 (CN-FU7; NFR Requirements R-10): DUP-01 waits on a reversal of
// the same item still to confirm, before the cancel and the exit for fewer than two lines. The
// factory never works out `toConfirm`, so `held` does it as the bill-model build does (BR2.7).
describe("DUP-01 and reversals still to confirm (CN-FU7, R-10)", () => {
  const held = (m: BillModel): BillModel => ({
    ...m,
    lines: m.lines.map((l) => refreshLine(l, m.settings, false)),
  });
  const reversal = (net: LineSpec["net"] = -250_000, extra: Partial<LineSpec> = {}) =>
    room({ net, kind: "reversal", rate: undefined, qty: undefined, ...extra });

  it("waits on two repeats and one unconfirmed reversal, then cancels once it is confirmed", () => {
    const lines = [room(), room(), reversal({ low: -250_000 })];
    expect(summary(outcomeOf(held(modelOf({ docs: [finalBill(lines)] })), "DUP-01"))).toBe(
      "could-not-run:awaiting-confirmation",
    );
    const sure = [room(), room(), reversal()];
    expect(summary(outcomeOf(held(modelOf({ docs: [finalBill(sure)] })), "DUP-01"))).toBe(
      "no-finding",
    );
  });

  it("waits on three repeats and one unconfirmed reversal", () => {
    const lines = [room(), room(), room(), reversal({ low: -250_000 })];
    expect(summary(outcomeOf(held(modelOf({ docs: [finalBill(lines)] })), "DUP-01"))).toBe(
      "could-not-run:awaiting-confirmation",
    );
  });

  it("waits on a reversal of the same item whose read amount does not cancel", () => {
    const lines = [room(), room(), reversal({ low: -25_000 })];
    expect(summary(outcomeOf(held(modelOf({ docs: [finalBill(lines)] })), "DUP-01"))).toBe(
      "could-not-run:awaiting-confirmation",
    );
  });

  it("does not wait for one unrepeated line beside an unconfirmed reversal", () => {
    const lines = [room(), reversal({ low: -250_000 })];
    expect(summary(outcomeOf(held(modelOf({ docs: [finalBill(lines)] })), "DUP-01"))).toBe(
      "no-finding",
    );
  });

  it("cancels in the first of two groups only with one confirmed reversal", () => {
    const later = (extra: Partial<LineSpec> = {}) => room({ date: "2026-11-03", ...extra });
    const lines = [room(), room(), later(), later(), reversal()];
    const o = outcomeOf(held(modelOf({ docs: [finalBill(lines)] })), "DUP-01");
    expect(summary(o)).toBe("finding:1");
    expect(o.results[0].facts.serviceDate).toBe("2026-11-03");
  });

  it("does not wait on an unconfirmed reversal of another item", () => {
    const lines = [room(), room(), injection({ net: { low: -6_000 }, kind: "reversal" })];
    const o = outcomeOf(held(modelOf({ docs: [finalBill(lines)] })), "DUP-01");
    expect(summary(o)).toBe("finding:1");
    expect(o.note).toBeUndefined();
  });
});

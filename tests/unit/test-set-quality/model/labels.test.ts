import type { TestBillId } from "@/contracts/types/ids";
import { CHECK_DECLARATIONS } from "@/contracts/server/declarations/checkDeclarations";
import { testSetLineId } from "@/contracts/server/ids/testSetLineId";
import { LabelEnvelope } from "@/contracts/server/schemas/operations";
import { parseLabelledBill } from "@/units/bill-analysis";
import {
  applySettlements,
  differences,
  fillLineIds,
  normaliseText,
  type FilledLabel,
} from "@/units/test-set-quality/model/labels";
import { envelopeFor, pagesOf } from "../fixtures/envelopes";

const BILL = "tbl_AAAAAAAAAAAAAAAAAAAAAA" as TestBillId;
const declaredChecks = new Set(CHECK_DECLARATIONS.map((d) => d.checkId));

function fill(envelope = envelopeFor(BILL)) {
  return fillLineIds({
    testBillId: BILL,
    envelope: LabelEnvelope.parse(envelope),
    pages: pagesOf(),
    declaredChecks,
    validate: parseLabelledBill,
  });
}

function filled(envelope = envelopeFor(BILL)): FilledLabel {
  const answer = fill(envelope);
  if (!answer.ok) throw new Error(answer.error.reason);
  return answer.value;
}

describe("fillLineIds (R-12, BR4.6, BR4.7)", () => {
  it("fills every line ID from its position, then passes the strict check", () => {
    const label = filled();
    const lines = (
      label.labelledBill.billDocuments as { lines: { lineId: string; at?: unknown }[] }[]
    )[0]!.lines;
    expect(lines[0]!.lineId).toBe(testSetLineId(BILL, 1, 1));
    expect(lines.every((l) => l.at === undefined)).toBe(true);
    expect(label.pageLines[0]!.lines[0]!.lineId).toBe(testSetLineId(BILL, 1, 1));
  });

  it("gives two labellers the same line ID for the same position (S23)", () => {
    expect(filled().pageLines).toEqual(filled().pageLines);
  });

  it("refuses two bill lines with the same position", () => {
    const envelope = envelopeFor(BILL);
    const lines = (envelope.labelledBill.billDocuments as { lines: { at: unknown }[] }[])[0]!.lines;
    lines[1]!.at = lines[0]!.at;
    const answer = fill(envelope);
    expect(answer.ok).toBe(false);
    if (!answer.ok) expect(answer.error.reason).toContain("lines[1].at");
  });

  it("refuses a line that brings its own lineId", () => {
    const envelope = envelopeFor(BILL);
    const lines = (
      envelope.labelledBill.billDocuments as { lines: Record<string, unknown>[] }[]
    )[0]!.lines;
    lines[0]!.lineId = testSetLineId(BILL, 1, 1);
    const answer = fill(envelope);
    expect(answer.ok).toBe(false);
    if (!answer.ok) expect(answer.error.reason).toContain("lineId");
  });

  it("refuses a position that is not in the page lines", () => {
    const envelope = envelopeFor(BILL);
    const lines = (envelope.labelledBill.billDocuments as { lines: { at: unknown }[] }[])[0]!.lines;
    lines[0]!.at = { page: 1, line: 999 };
    expect(fill(envelope).ok).toBe(false);
  });

  it("refuses page lines that miss a page of the bill or list one twice", () => {
    const envelope = envelopeFor(BILL);
    expect(
      fill({ ...envelope, pageLines: [...envelope.pageLines, envelope.pageLines[0]!] }).ok,
    ).toBe(false);
    const answer = fillLineIds({
      testBillId: BILL,
      envelope: LabelEnvelope.parse(envelope),
      pages: [...pagesOf(), 99],
      declaredChecks,
      validate: parseLabelledBill,
    });
    expect(answer.ok).toBe(false);
  });

  it("refuses another bill's ID, an undeclared check and a repeated check", () => {
    const envelope = envelopeFor(BILL);
    expect(
      fill({
        ...envelope,
        labelledBill: { ...envelope.labelledBill, testBillId: "tbl_BBBBBBBBBBBBBBBBBBBBBB" },
      }).ok,
    ).toBe(false);
    expect(
      fill({ ...envelope, issueLabels: [{ checkId: "chk_not-declared", lines: [] }] }).ok,
    ).toBe(false);
    const one = { checkId: [...declaredChecks][0]!, lines: [{ page: 1, line: 1 }] };
    expect(fill({ ...envelope, issueLabels: [one, one] }).ok).toBe(false);
  });

  it("passes on the strict check's refusal after the IDs are filled", () => {
    const envelope = envelopeFor(BILL);
    (envelope.labelledBill as Record<string, unknown>).extra = 1;
    const answer = fill(envelope);
    expect(answer.ok).toBe(false);
    if (!answer.ok) expect(answer.error.code).toBe("VALIDATION_FAILED");
  });
});

describe("differences (BR5.1, NFR6.1)", () => {
  it("finds none between identical labels", () => {
    expect(differences(filled(), filled())).toEqual([]);
  });

  it("compares text after normalisation", () => {
    expect(normaliseText("  Rs. 1,200 /- ")).toBe(normaliseText("rs 1200"));
    const a = filled();
    const b = structuredClone(a);
    (b.pageLines[0]!.lines[0]!.cells as { text: string }[])[0]!.text =
      `  ${a.pageLines[0]!.lines[0]!.cells[0]!.text.toUpperCase()}.`;
    expect(differences(a, b)).toEqual([]);
  });

  it("lists page lines, then cells, then bill paths, then issues, the same every time", () => {
    const a = filled();
    const b = structuredClone(a) as FilledLabel & { pageLines: { lines: unknown[] }[] };
    (b.pageLines[0]!.lines[0] as { cells: { text: string }[] }).cells[1]!.text = "99";
    (b.pageLines[0]!.lines as unknown[]).push({
      lineId: testSetLineId(BILL, 1, 99),
      cells: [],
      features: [],
    });
    const doc = (b.labelledBill.billDocuments as { billNumber: string }[])[0]!;
    doc.billNumber = "DIFFERENT-1";
    (b as unknown as { issueLabels: unknown[] }).issueLabels = [];
    const list = differences(a, b);
    const kinds = list.map((d) => d.kind);
    expect(kinds.indexOf("cell")).toBeLessThan(kinds.indexOf("labelled-bill"));
    expect(kinds).toContain("page-line");
    expect(list.find((d) => d.kind === "labelled-bill")?.differenceKey).toBe(
      "bill:billDocuments[0].billNumber",
    );
    if (a.issueLabels.length > 0) expect(kinds[kinds.length - 1]).toBe("issue");
    expect(differences(a, b)).toEqual(list);
  });
});

describe("applySettlements (BR5.2, BR11.3)", () => {
  function pair() {
    const a = filled();
    const b = structuredClone(a);
    (b.pageLines[0]!.lines[0]!.cells as { text: string }[])[1]!.text = "7";
    (b.labelledBill.billDocuments as { billNumber: string }[])[0]!.billNumber = "B-2";
    return { a, b, keys: differences(a, b).map((d) => d.differenceKey) };
  }

  it("refuses while any difference is unsettled, naming it (S6)", () => {
    const { a, b, keys } = pair();
    const answer = applySettlements({
      testBillId: BILL,
      first: a,
      second: b,
      settlements: [{ differenceKey: keys[0]!, resolution: "first-label", reason: "checked" }],
      validate: parseLabelledBill,
    });
    expect(answer.ok).toBe(false);
    if (!answer.ok && "problems" in answer)
      expect(answer.problems.map((p) => p.key)).toEqual([keys[1]]);
  });

  it("refuses a settlement that names no difference", () => {
    const { a, b, keys } = pair();
    const answer = applySettlements({
      testBillId: BILL,
      first: a,
      second: b,
      settlements: [
        ...keys.map((k) => ({ differenceKey: k, resolution: "first-label" as const, reason: "r" })),
        { differenceKey: "cell:9:9:x", resolution: "first-label", reason: "r" },
      ],
      validate: parseLabelledBill,
    });
    expect(answer.ok).toBe(false);
  });

  it("applies the second label and a new value, leaving nothing unresolved", () => {
    const { a, b, keys } = pair();
    const answer = applySettlements({
      testBillId: BILL,
      first: a,
      second: b,
      settlements: [
        { differenceKey: keys[0]!, resolution: "second-label", reason: "second is right" },
        {
          differenceKey: keys[1]!,
          resolution: "new-value",
          value: JSON.stringify("B-3"),
          reason: "printed",
        },
      ],
      validate: parseLabelledBill,
    });
    expect(answer.ok).toBe(true);
    if (answer.ok) {
      expect(
        answer.value.pageLines[0]!.lines[0]!.cells.find((c) => c.field === "quantity")?.text,
      ).toBe("7");
      expect(
        (answer.value.labelledBill.billDocuments as { billNumber: string }[])[0]!.billNumber,
      ).toBe("B-3");
    }
  });

  it("refuses a new-value settlement without a value", () => {
    const { a, b, keys } = pair();
    const answer = applySettlements({
      testBillId: BILL,
      first: a,
      second: b,
      settlements: keys.map((k) => ({
        differenceKey: k,
        resolution: "new-value" as const,
        reason: "r",
      })),
      validate: parseLabelledBill,
    });
    expect(answer.ok).toBe(false);
  });

  it("checks the result strictly again", () => {
    const { a, b, keys } = pair();
    const answer = applySettlements({
      testBillId: BILL,
      first: a,
      second: b,
      settlements: [
        { differenceKey: keys[0]!, resolution: "first-label", reason: "r" },
        {
          differenceKey: keys[1]!,
          resolution: "new-value",
          value: "12",
          reason: "a number is not a bill number",
        },
      ],
      validate: parseLabelledBill,
    });
    expect(answer.ok).toBe(false);
  });
});

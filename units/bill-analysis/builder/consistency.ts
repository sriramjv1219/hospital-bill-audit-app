import "server-only";
import type { CheckId, FileId } from "@/contracts/types/ids";
import type {
  BillDocument,
  BillLine,
  CaseRecord,
  ClinicalSummary,
  ConsistencyIssueRecord,
  UnreadLineRecord,
  ValueRead,
} from "@/units/bill-analysis/model/billModel";
import type { AnalysisSettings } from "@/units/bill-analysis/model/settings";
import { checkIdOf, type CheckCode } from "@/units/bill-analysis/checks/checkIds";
import { grossOf, lineSums, roundOffOf } from "@/units/bill-analysis/builder/totals";
import { isLow, lowLine, type ValueKind } from "@/units/bill-analysis/parse/values";

/*
 * W2 step 13: consistency (BR5.1 to BR5.4) and the issues the model raises about itself (BR3.5,
 * BR4.6). The arithmetic pre-test runs the CAL-01 to CAL-03 comparisons on the values as read: a
 * difference beyond the calculation tolerance that involves a low, unconfirmed value is a
 * possible misread for the family to confirm, never a billing error (BR5.1). A difference on
 * settled values raises nothing here; the CAL check reports it (Group 3).
 */

/** A consistency issue before it is given the case ID. */
export type IssueDraft = Omit<ConsistencyIssueRecord, "caseId">;

const ZERO = BigInt(0);
const TWO = BigInt(2);
const THOUSAND = BigInt(1000);
const magnitude = (n: bigint) => (n < ZERO ? -n : n);

/** n / d rounded half away from zero, on big integers (contracts BR2.5, once at the end). */
export function roundDiv(n: bigint, d: bigint): bigint {
  const negative = n < ZERO !== d < ZERO;
  const q = (magnitude(n) * TWO + magnitude(d)) / (magnitude(d) * TWO);
  return negative ? -q : q;
}

/** round(quantity x rate) in paise, exactly (BR7.1; TS-4). */
export function quantityTimesRate(quantity: number, ratePaise: number): bigint {
  const thousandths = BigInt(Math.round(quantity * 1000));
  return roundDiv(thousandths * BigInt(ratePaise), THOUSAND);
}

/** One value a comparison uses, with where it sits. */
interface Used {
  readonly value: ValueRead<unknown>;
  readonly kind: ValueKind;
  readonly field: string;
  readonly line?: BillLine;
}

const checkId = (code: CheckCode) => checkIdOf(code) as CheckId;

function misread(
  code: CheckCode,
  key: string,
  fileIds: readonly FileId[],
  used: readonly Used[],
  settings: AnalysisSettings,
): IssueDraft | undefined {
  const low = used.filter((u) => isLow(u.value, u.kind, settings));
  if (low.length === 0) return undefined;
  const lineIds = [...new Set(low.flatMap((u) => (u.line ? [u.line.lineId] : [])))];
  return {
    issueId: `possible-misread:${code}:${key}`,
    kind: "possible-misread",
    checkId: checkId(code),
    fileIds: [...new Set(fileIds)],
    lineIds,
    fields: [...new Set(low.map((u) => u.field))].slice(0, 64),
    resolved: false,
  };
}

const lineValue = (
  line: BillLine,
  field: "netAmount" | "grossAmount" | "discount" | "tax" | "quantity" | "unitRate",
): Used | undefined => {
  const value = line[field] as ValueRead<unknown> | undefined;
  return value
    ? { value, kind: field === "quantity" ? "quantity" : "money", field, line }
    : undefined;
};

/** CAL-01 on one line: quantity x rate, and gross - discount + tax (BR7.1). */
function lineArithmetic(
  line: BillLine,
  doc: BillDocument,
  settings: AnalysisSettings,
): IssueDraft[] {
  if (line.lineKind === "round-off") return [];
  const tolerance = BigInt(settings.calculationTolerancePaise);
  const out: IssueDraft[] = [];
  const { quantity, unitRate, grossAmount, discount, tax, netAmount } = line;
  if (quantity?.value !== undefined && unitRate?.value !== undefined) {
    const target = grossAmount ?? (!discount && !tax ? netAmount : undefined);
    if (target?.value !== undefined) {
      const expected = quantityTimesRate(quantity.value, unitRate.value);
      if (magnitude(expected - BigInt(target.value)) > tolerance) {
        const used = [
          lineValue(line, "quantity")!,
          lineValue(line, "unitRate")!,
          lineValue(line, target === grossAmount ? "grossAmount" : "netAmount")!,
        ];
        const issue = misread("CAL-01", `${line.lineKey}:rate`, doc.fileIds, used, settings);
        if (issue) out.push(issue);
      }
    }
  }
  if (grossAmount?.value !== undefined && netAmount.value !== undefined && (discount || tax)) {
    if ((discount && discount.value === undefined) || (tax && tax.value === undefined)) return out;
    const expected =
      BigInt(grossAmount.value) - BigInt(discount?.value ?? 0) + BigInt(tax?.value ?? 0);
    if (magnitude(expected - BigInt(netAmount.value)) > tolerance) {
      const used = (["grossAmount", "discount", "tax", "netAmount"] as const).flatMap((f) => {
        const u = lineValue(line, f);
        return u ? [u] : [];
      });
      const issue = misread("CAL-01", `${line.lineKey}:net`, doc.fileIds, used, settings);
      if (issue) out.push(issue);
    }
  }
  return out;
}

/** CAL-02 on each section subtotal of a bill with no unread line in that section (BR7.2). */
function sectionArithmetic(
  doc: BillDocument,
  lines: readonly BillLine[],
  unread: readonly UnreadLineRecord[],
  settings: AnalysisSettings,
): IssueDraft[] {
  const out: IssueDraft[] = [];
  const tolerance = BigInt(settings.calculationTolerancePaise);
  for (const subtotal of doc.totals.sectionSubtotals) {
    if (subtotal.amount.value === undefined) continue;
    if (unread.some((u) => u.billSection === subtotal.section)) continue;
    const under = lines.filter(
      (l) => l.billSection === subtotal.section && l.lineKind !== "round-off",
    );
    if (under.length === 0 || under.some((l) => l.netAmount.value === undefined)) continue;
    const sum = under.reduce((s, l) => s + BigInt(l.netAmount.value!), ZERO);
    if (magnitude(sum - BigInt(subtotal.amount.value)) <= tolerance) continue;
    const used: Used[] = [
      { value: subtotal.amount, kind: "money", field: "sectionSubtotal" },
      ...under.map((l) => lineValue(l, "netAmount")!),
    ];
    const issue = misread(
      "CAL-02",
      `${doc.documentKey}|${subtotal.section}`,
      doc.fileIds,
      used,
      settings,
    );
    if (issue) out.push(issue);
  }
  return out;
}

/**
 * CAL-03 on a bill with no unread line (BR7.3; R-12): the section subtotals, else the line gross
 * or the line net amounts, plus round-off, against the gross total (or, when the bill prints only
 * a net total, those sums less bill discounts against it). Either basis matching passes.
 */
function totalArithmetic(
  doc: BillDocument,
  lines: readonly BillLine[],
  unread: readonly UnreadLineRecord[],
  settings: AnalysisSettings,
): IssueDraft[] {
  if (unread.length > 0) return [];
  const { totals } = doc;
  const target = totals.grossTotal ?? totals.netTotal;
  if (target?.value === undefined) return [];
  const afterDiscount = totals.grossTotal === undefined;
  if (afterDiscount && totals.discounts && totals.discounts.value === undefined) return [];
  if (totals.roundOff && totals.roundOff.value === undefined) return [];
  const tolerance = BigInt(settings.calculationTolerancePaise);
  const adjust =
    roundOffOf(totals, lines) - (afterDiscount ? BigInt(totals.discounts?.value ?? 0) : ZERO);
  const subtotals = totals.sectionSubtotals;
  let sums: bigint[];
  let used: Used[];
  if (subtotals.length > 0) {
    if (subtotals.some((s) => s.amount.value === undefined)) return [];
    sums = [subtotals.reduce((s, t) => s + BigInt(t.amount.value!), ZERO)];
    used = subtotals.map((s) => ({
      value: s.amount,
      kind: "money" as const,
      field: "sectionSubtotal",
    }));
  } else {
    const both = lineSums(lines);
    if (!both || lines.length === 0) return [];
    sums = [both.gross, both.net];
    used = lines.flatMap((l) => {
      const out = [lineValue(l, "netAmount")!];
      const gross = lineValue(l, "grossAmount");
      if (gross && grossOf(l) !== l.netAmount.value) out.push(gross);
      return out;
    });
  }
  const passes = sums.some((sum) => magnitude(sum + adjust - BigInt(target.value!)) <= tolerance);
  if (passes) return [];
  used.push({ value: target, kind: "money", field: afterDiscount ? "netTotal" : "grossTotal" });
  if (totals.roundOff) used.push({ value: totals.roundOff, kind: "money", field: "roundOff" });
  if (afterDiscount && totals.discounts)
    used.push({ value: totals.discounts, kind: "money", field: "discounts" });
  const issue = misread("CAL-03", doc.documentKey, doc.fileIds, used, settings);
  return issue ? [issue] : [];
}

/** The arithmetic pre-test over the checked bills (BR5.1). */
export function arithmeticIssues(
  documents: readonly BillDocument[],
  lines: readonly BillLine[],
  unread: readonly UnreadLineRecord[],
  settings: AnalysisSettings,
): IssueDraft[] {
  const out: IssueDraft[] = [];
  for (const doc of documents) {
    if (!doc.checked) continue;
    const own = lines.filter((l) => l.billDocumentId === doc.billDocumentId);
    const ownUnread = unread.filter((u) => u.billDocumentId === doc.billDocumentId);
    for (const line of own) out.push(...lineArithmetic(line, doc, settings));
    out.push(...sectionArithmetic(doc, own, ownUnread, settings));
    out.push(...totalArithmetic(doc, own, ownUnread, settings));
  }
  return out;
}

/**
 * Admission and discharge dates between the bills and the discharge summary (BR5.4): a difference
 * with both dates at or above the low line is a date mismatch naming both files. Times are
 * compared only when both are printed and neither is low; a low time is never compared (R-13).
 */
export function dateIssues(
  caseRecord: Pick<
    CaseRecord,
    "admissionDate" | "dischargeDate" | "admissionTime" | "dischargeTime"
  >,
  summary: ClinicalSummary | undefined,
  settings: AnalysisSettings,
): IssueDraft[] {
  if (!summary) return [];
  const out: IssueDraft[] = [];
  const line = lowLine("date", settings);
  for (const field of [
    "admissionDate",
    "dischargeDate",
    "admissionTime",
    "dischargeTime",
  ] as const) {
    const bill = caseRecord[field];
    const printed = summary[field];
    if (!bill || bill.source !== "read" || bill.value === undefined || !bill.sourceFileId) continue;
    if (!printed || printed.value === undefined) continue;
    if (bill.confidence < line || printed.confidence < line) continue;
    if (bill.sourceFileId === summary.sourceFileId || bill.value === printed.value) continue;
    out.push({
      issueId: `date-mismatch:${field}`,
      kind: "date-mismatch",
      checkId: checkId("DOC-04"),
      fileIds: [bill.sourceFileId, summary.sourceFileId],
      lineIds: [],
      fields: [field],
      resolved: false,
    });
  }
  return out;
}

/** A bill-stage-mismatch issue naming the bills, when the stage does not fit them (BR3.5). */
export function stageIssue(mismatch: boolean, documents: readonly BillDocument[]): IssueDraft[] {
  if (!mismatch) return [];
  return [
    {
      issueId: "bill-stage-mismatch",
      kind: "bill-stage-mismatch",
      fileIds: [...new Set(documents.flatMap((d) => d.fileIds))],
      lineIds: [],
      fields: ["billStage"],
      resolved: false,
    },
  ];
}

/** An unmatched-line issue for each checked line left unmatched, so the family can fix it (BR4.6). */
export function unmatchedIssues(
  documents: readonly BillDocument[],
  lines: readonly BillLine[],
): IssueDraft[] {
  const checked = new Set(documents.filter((d) => d.checked).map((d) => d.billDocumentId));
  return lines
    .filter((l) => checked.has(l.billDocumentId) && l.matchStatus === "unmatched")
    .map((l) => ({
      issueId: `unmatched-line:${l.lineKey}`,
      kind: "unmatched-line" as const,
      fileIds: [l.sourceFileId],
      lineIds: [l.lineId],
      fields: ["category"],
      resolved: false,
    }));
}

/**
 * Carries earlier possible-misread issues that are no longer raised as resolved (BR5.2): once the
 * values an issue names are confirmed or corrected, it is resolved and the arithmetic is judged
 * again on the confirmed values. An issue about a line that no longer exists is dropped.
 */
export function carryResolved(
  previous: readonly ConsistencyIssueRecord[],
  current: readonly IssueDraft[],
  lines: readonly BillLine[],
): IssueDraft[] {
  const raised = new Set(current.map((i) => i.issueId));
  const lineIds = new Set(lines.map((l) => l.lineId));
  return previous
    .filter((i) => i.kind === "possible-misread" && !raised.has(i.issueId))
    .filter((i) => i.lineIds.every((id) => lineIds.has(id)))
    .map((issue) => {
      const rest = { ...issue } as Partial<ConsistencyIssueRecord>;
      delete rest.caseId;
      return { ...(rest as IssueDraft), resolved: true };
    });
}

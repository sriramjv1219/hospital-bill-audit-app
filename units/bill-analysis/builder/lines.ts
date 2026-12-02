import "server-only";
import type { FileId } from "@/contracts/types/ids";
import type { Position, ReadLine, ReadValue } from "@/contracts/types/shapes";
import type {
  BillTotals,
  SectionSubtotal,
  UnreadLineRecord,
  ValueRead,
} from "@/units/bill-analysis/model/billModel";
import type { AnalysisSettings } from "@/units/bill-analysis/model/settings";
import type { DocumentGroup } from "@/units/bill-analysis/builder/documents";
import { headerText, type PageInBuild } from "@/units/bill-analysis/builder/pages";
import { parseAmount } from "@/units/bill-analysis/parse/amounts";
import { parseDate } from "@/units/bill-analysis/parse/dates";
import { normaliseText } from "@/units/bill-analysis/parse/normalise";
import { rowHasIndianScript } from "@/units/bill-analysis/parse/scripts";
import {
  dateValue,
  moneyValue,
  percentValue,
  quantityValue,
  timeValue,
} from "@/units/bill-analysis/parse/values";
import { parseQuantity } from "@/units/bill-analysis/parse/quantities";

/*
 * W2 steps 5 and 6: lines and values (BR1.4, BR1.5, BR2.1 to BR2.5, BR3.2, BR4.1). Rows are walked
 * in page order: repeated table headings are skipped, a row split by a page break is merged,
 * section headings become `billSection`, subtotal and total rows go to the bill's totals, and
 * every other row with a description and an amount becomes a line with a stable `lineKey`.
 */

/** The cell field names a reading may use for each value (the design's field names, C3). */
const CELLS = {
  description: ["description", "particulars", "item"],
  net: ["net", "amount", "netAmount"],
  gross: ["gross", "grossAmount"],
  discount: ["discount"],
  tax: ["tax", "gst"],
  quantity: ["quantity", "qty"],
  rate: ["rate", "unitRate"],
  mrp: ["mrp"],
  date: ["date", "serviceDate"],
  time: ["time", "serviceTime"],
  unit: ["unit"],
  code: ["code", "itemCode"],
  doctor: ["doctor"],
  make: ["make"],
  model: ["model"],
  batch: ["batch", "lot"],
} as const;

type CellName = keyof typeof CELLS;

/** The cell of a row holding a value, by the value's field names. */
export function cellOf(row: ReadLine, name: CellName): ReadValue | undefined {
  const fields = CELLS[name] as readonly string[];
  return row.cells.find((c) => fields.includes(c.field) && c.text.trim().length > 0);
}

/** Words a repeated column heading row is made of (BR1.5). */
const HEADING_WORDS = new Set([
  "code",
  "item code",
  "description",
  "particulars",
  "item",
  "service",
  "qty",
  "quantity",
  "rate",
  "unit rate",
  "amount",
  "amount rs",
  "net",
  "net amount",
  "gross",
  "discount",
  "tax",
  "gst",
  "date",
  "time",
  "unit",
  "mrp",
  "batch",
  "doctor",
  "sl no",
  "s no",
  "sr no",
]);

const SUBTOTAL = /^(?:sub ?total|section total|total for)\b/;
const CARRY = /\b(?:carried forward|brought forward|c f|b f|page total)\b/;
const ROUND_OFF = /^(?:round(?:ing)? ?off|rounded off|round off adjustment)\b/;
const REVERSAL =
  /\b(?:reversal|reversed|return|returned|refund|cancel|cancelled|canceled|credit note)\b/;

/** A total row's wording and the bill total it gives (BR4.1). */
/** Optional words after a total's wording: a currency or "payable". */
const TAIL = "(?: rs| inr| payable)?$";
/** A total row's wording and the bill total it gives (BR4.1); the whole description must match. */
const TOTAL_WORDINGS: readonly [RegExp, TotalField][] = (
  [
    [
      "net payable|amount due|balance due|balance payable|amount payable|patient payable",
      "patientPayable",
    ],
    ["net total|net amount|bill amount|net bill amount", "netTotal"],
    ["grand total|gross total|total amount|bill total|total", "grossTotal"],
    ["less advance|advance|advances|advance paid|deposit|less deposit", "advances"],
    ["amount paid|paid|amount received|less paid", "amountPaid"],
    ["insurer approved|tpa approved|approved amount|insurance approved", "insurerApproved"],
  ] as const
).map(([words, field]) => [new RegExp(`^(?:${words})${TAIL}`), field]);

/** The single-value bill totals. */
type TotalField =
  | "grossTotal"
  | "discounts"
  | "taxes"
  | "roundOff"
  | "netTotal"
  | "advances"
  | "insurerApproved"
  | "amountPaid"
  | "patientPayable";

/** The reading's `totals` field names for each bill total. */
const TOTAL_FIELDS: Readonly<Record<string, TotalField | "discountRate" | "carryForward">> = {
  grossTotal: "grossTotal",
  total: "grossTotal",
  grandTotal: "grossTotal",
  discounts: "discounts",
  discount: "discounts",
  billDiscount: "discounts",
  discountRate: "discountRate",
  taxes: "taxes",
  tax: "taxes",
  gst: "taxes",
  roundOff: "roundOff",
  netTotal: "netTotal",
  billTotal: "netTotal",
  netAmount: "netTotal",
  advances: "advances",
  advance: "advances",
  deposit: "advances",
  insurerApproved: "insurerApproved",
  tpaApproved: "insurerApproved",
  amountPaid: "amountPaid",
  paid: "amountPaid",
  patientPayable: "patientPayable",
  netPayable: "patientPayable",
  balanceDue: "patientPayable",
  amountDue: "patientPayable",
  pageTotal: "carryForward",
  carriedForward: "carryForward",
  broughtForward: "carryForward",
};

const SIGNED_TOTALS: ReadonlySet<TotalField> = new Set([
  "grossTotal",
  "roundOff",
  "patientPayable",
]);

/** A line before it is matched to the catalogue and given its IDs. */
export interface LineDraft {
  readonly lineKey: string;
  readonly order: number;
  readonly sourceFileId: FileId;
  readonly sourcePage: number;
  readonly sourcePosition: Position;
  readonly lineKind: "charge" | "reversal" | "round-off";
  readonly originalDescription: string;
  readonly descriptionConfidence: number;
  readonly hospitalCode?: string;
  readonly billSection?: string;
  readonly serviceDate?: ValueRead<string>;
  readonly serviceTime?: ValueRead<string>;
  readonly quantity?: ValueRead<number>;
  readonly unit?: string;
  readonly unitRate?: ValueRead<number>;
  readonly grossAmount?: ValueRead<number>;
  readonly discount?: ValueRead<number>;
  readonly tax?: ValueRead<number>;
  readonly netAmount: ValueRead<number>;
  readonly mrp?: ValueRead<number>;
  /** The batch or lot cell of the line, as printed (DOC-06, BR14.6). */
  readonly batch?: string;
  readonly doctor?: string;
  /** Make, model and batch printed on the line, for implants (BR4.9). */
  readonly printedImplant: { make?: string; model?: string; batch?: string };
}

/** An unread line of a bill document, before the document has its ID. */
export type UnreadDraft = Omit<UnreadLineRecord, "billDocumentId">;

/** A bill document's lines, totals and unread lines. */
export interface DocumentDraft {
  readonly group: DocumentGroup;
  readonly lines: LineDraft[];
  readonly unread: UnreadDraft[];
  readonly totals: BillTotals;
  readonly billDate?: string;
  readonly periodFrom?: string;
  readonly periodTo?: string;
  readonly isSummaryBill: boolean;
}

const hasDigits = (value: ReadValue | undefined) => value !== undefined && /\d/.test(value.text);

/** True when every cell of the row is a column heading word (a repeated table heading). */
function isHeadingRow(row: ReadLine): boolean {
  const texts = row.cells.map((c) => normaliseText(c.text)).filter((t) => t.length > 0);
  return texts.length > 0 && texts.every((t) => HEADING_WORDS.has(t));
}

/** True when the row holds an amount (its net, gross, rate or quantity cell holds digits). */
function hasAmount(row: ReadLine): boolean {
  return (
    hasDigits(cellOf(row, "net")) ||
    hasDigits(cellOf(row, "gross")) ||
    hasDigits(cellOf(row, "rate")) ||
    hasDigits(cellOf(row, "quantity"))
  );
}

/** The amount cell of a row as printed: its net, else its gross amount. */
function amountCell(row: ReadLine): ReadValue | undefined {
  return cellOf(row, "net") ?? cellOf(row, "gross");
}

/** The section in effect at a vertical position on a page, from the walk's section marks. */
function sectionAt(marks: readonly { y: number; section?: string }[], y: number) {
  let section: string | undefined;
  for (const mark of marks) {
    if (mark.y > y) break;
    section = mark.section;
  }
  return section;
}

const twoDecimals = (n: number) => Math.round(n * 100);

/** The doctor's name as printed after "Dr" in a description (BR4.10). */
function doctorIn(description: string): string | undefined {
  const match = /\bdr\.?\s+([A-Za-z][A-Za-z .'-]{0,120})/i.exec(description);
  let name = match?.[1] ?? "";
  while (name.length > 0 && " .,-".includes(name.at(-1)!)) name = name.slice(0, -1);
  name = name.trim();
  return name ? `Dr. ${name}` : undefined;
}

/** Make, model and batch from a line's cells or its description words (BR4.9). */
function printedImplant(row: ReadLine, description: string): LineDraft["printedImplant"] {
  const fromWords = (word: string) =>
    new RegExp(`\\b${word}\\s*(?:[:#-]\\s*)?([A-Za-z0-9][A-Za-z0-9/._-]{0,60})`, "i").exec(
      description,
    )?.[1];
  const make = cellOf(row, "make")?.text.trim() ?? fromWords("make");
  const model = cellOf(row, "model")?.text.trim() ?? fromWords("model");
  const batch = cellOf(row, "batch")?.text.trim() ?? fromWords("batch") ?? fromWords("lot");
  return {
    ...(make ? { make } : {}),
    ...(model ? { model } : {}),
    ...(batch ? { batch } : {}),
  };
}

/**
 * Builds the lines, totals and unread lines of one bill document (W2 steps 5 and 6; BR1.4, BR1.5,
 * BR3.2, BR4.1). `lineKey` is the bill number (else the file ID), the printed page and the
 * rounded box position of the line's first row, so a rebuild of the same reading gives the same
 * key (BR3.2).
 */
export function buildDocumentLines(
  group: DocumentGroup,
  settings: AnalysisSettings,
): DocumentDraft {
  const lines: LineDraft[] = [];
  const unread: UnreadDraft[] = [];
  const subtotals: SectionSubtotal[] = [];
  const carry: ValueRead<number>[] = [];
  const single: Partial<Record<TotalField, ValueRead<number>>> = {};
  let discountRate: ValueRead<number> | undefined;
  const keys = new Set<string>();
  let section: string | undefined;
  let pending: { row: ReadLine; page: PageInBuild } | undefined;

  const keyFor = (page: PageInBuild, position: Position) => {
    const owner = group.billNumber ?? page.record.fileId;
    const base = `${owner}|p${page.printedPage}|${twoDecimals(position.box.x)}:${twoDecimals(position.box.y)}`;
    let key = base;
    for (let n = 2; keys.has(key); n += 1) key = `${base}#${n}`;
    keys.add(key);
    return key;
  };

  const addUnread = (
    page: PageInBuild,
    position: Position,
    reason: UnreadDraft["reason"],
    amountText: string | undefined,
    billSection: string | undefined,
  ) => {
    const amount = amountText === undefined ? undefined : parseAmount(amountText);
    unread.push({
      fileId: page.record.fileId,
      sourcePage: page.record.pageNumber,
      position,
      reason,
      ...(amountText !== undefined ? { amountText } : {}),
      ...(amount?.kind === "value" ? { amount: amount.paise } : {}),
      ...(billSection ? { billSection } : {}),
    });
  };

  const addLine = (page: PageInBuild, row: ReadLine, first: ReadLine, firstPage: PageInBuild) => {
    const descriptionCell = cellOf(first, "description")!;
    const description = descriptionCell.text;
    const normalised = normaliseText(description);
    const amount = amountCell(row)!;
    const net = moneyValue(amount, settings, { signed: true });
    const dateCell = cellOf(row, "date");
    const serviceDate = dateCell ? dateValue(dateCell, settings) : undefined;
    const timeCell = cellOf(row, "time");
    const quantityCell = cellOf(row, "quantity");
    const unitText =
      cellOf(row, "unit")?.text.trim() ?? (quantityCell && parseQuantity(quantityCell.text)?.unit);
    const grossCell = cellOf(row, "gross");
    const discountCell = cellOf(row, "discount");
    const taxCell = cellOf(row, "tax");
    const rateCell = cellOf(row, "rate");
    const mrpCell = cellOf(row, "mrp");
    const batchText = cellOf(row, "batch")?.text.trim();
    const codeText = cellOf(row, "code")?.text.trim() ?? cellOf(first, "code")?.text.trim();
    const doctor = cellOf(row, "doctor")?.text.trim() ?? doctorIn(description);
    const kind: LineDraft["lineKind"] = ROUND_OFF.test(normalised)
      ? "round-off"
      : (net.value !== undefined && net.value < 0) || REVERSAL.test(normalised)
        ? "reversal"
        : "charge";
    lines.push({
      lineKey: keyFor(firstPage, first.position),
      order: lines.length,
      sourceFileId: firstPage.record.fileId,
      sourcePage: firstPage.record.pageNumber,
      sourcePosition: first.position,
      lineKind: kind,
      originalDescription: description,
      descriptionConfidence: descriptionCell.confidence,
      ...(codeText ? { hospitalCode: codeText.slice(0, 64) } : {}),
      ...(section ? { billSection: section.slice(0, 200) } : {}),
      ...(serviceDate ? { serviceDate } : {}),
      ...(timeCell ? { serviceTime: timeValue(timeCell, serviceDate?.value, settings) } : {}),
      ...(quantityCell ? { quantity: quantityValue(quantityCell, settings) } : {}),
      ...(unitText ? { unit: unitText.slice(0, 64) } : {}),
      ...(rateCell ? { unitRate: moneyValue(rateCell, settings) } : {}),
      ...(grossCell && grossCell !== amount
        ? { grossAmount: moneyValue(grossCell, settings) }
        : {}),
      ...(discountCell
        ? { discount: moneyValue(discountCell, settings, { subtracted: true }) }
        : {}),
      ...(taxCell ? { tax: moneyValue(taxCell, settings) } : {}),
      netAmount: net,
      ...(mrpCell ? { mrp: moneyValue(mrpCell, settings) } : {}),
      ...(batchText ? { batch: batchText.slice(0, 200) } : {}),
      ...(doctor ? { doctor: doctor.slice(0, 200) } : {}),
      printedImplant: printedImplant(row, description),
    });
  };

  /** A subtotal, total or carried-forward row: true when it went to the totals (BR4.1). */
  const takeTotalRow = (row: ReadLine, normalised: string): boolean => {
    const amount = amountCell(row);
    if (!amount) return false;
    if (SUBTOTAL.test(normalised)) {
      const named = normalised.replace(SUBTOTAL, "").trim();
      const name = section ?? (named.length > 0 ? named : "unnamed section");
      subtotals.push({
        section: name.slice(0, 200),
        amount: moneyValue(amount, settings, { signed: true }),
        position: row.position,
      });
      return true;
    }
    if (CARRY.test(normalised)) {
      carry.push(moneyValue(amount, settings));
      return true;
    }
    for (const [wording, field] of TOTAL_WORDINGS) {
      if (wording.test(normalised)) {
        single[field] = moneyValue(amount, settings, { signed: SIGNED_TOTALS.has(field) });
        return true;
      }
    }
    return false;
  };

  group.pages.forEach((page, pageIndex) => {
    const marks: { y: number; section?: string }[] = [{ y: -1, section }];
    const rows = page.record.lineRows;
    let firstRow = true;
    rows.forEach((row, rowIndex) => {
      if (isHeadingRow(row)) return; // a repeated table heading is not a line (BR1.5)
      const descriptionCell = cellOf(row, "description");
      const description = descriptionCell?.text.trim() ?? "";
      const normalised = normaliseText(description);
      const isFirst = firstRow;
      firstRow = false;
      const continues = isFirst && description.length === 0 && hasAmount(row);
      if (pending && !continues) {
        // The previous page ended on a heading that this page does not continue: a section.
        section = cellOf(pending.row, "description")!.text.trim();
        pending = undefined;
        marks.push({ y: -1, section });
      }
      if (rowHasIndianScript(row.cells.map((c) => c.text))) {
        addUnread(page, row.position, "non-latin-script", amountCell(row)?.text, section);
        return;
      }
      if (description.length > 0 && takeTotalRow(row, normalised)) return;
      if (description.length > 0 && !hasAmount(row)) {
        const last = rowIndex === rows.length - 1 && pageIndex < group.pages.length - 1;
        if (last) {
          pending = { row, page };
          return;
        }
        section = description;
        marks.push({ y: row.position.box.y, section });
        return;
      }
      if (description.length === 0 && hasAmount(row)) {
        if (continues && pending) {
          // A line split by the page break: captured once, keyed by its first row (BR1.5).
          const first = pending;
          pending = undefined;
          if (amountCell(row)) addLine(page, row, first.row, first.page);
          return;
        }
        // Money with no description cannot be a line; it is listed as unread so it is not lost.
        addUnread(page, row.position, "illegible", amountCell(row)?.text, section);
        return;
      }
      if (description.length === 0) return;
      if (!amountCell(row)) {
        // A rate or quantity but no amount: kept as unread money rather than guessed.
        addUnread(page, row.position, "illegible", undefined, section);
        return;
      }
      marks.push({ y: row.position.box.y, section });
      addLine(page, row, row, page);
    });
    for (const u of page.record.unreadLines) {
      addUnread(page, u.position, u.reason, u.amountText, sectionAt(marks, u.position.box.y));
    }
    for (const value of page.record.totals) {
      const field = Object.hasOwn(TOTAL_FIELDS, value.field)
        ? TOTAL_FIELDS[value.field]
        : undefined;
      if (field === "carryForward") carry.push(moneyValue(value, settings));
      else if (field === "discountRate") discountRate = percentValue(value, settings);
      else if (field) {
        single[field] = moneyValue(value, settings, {
          signed: SIGNED_TOTALS.has(field),
          subtracted: field === "discounts",
        });
      }
    }
  });
  // A heading still pending here ended the document with nothing under it: it holds no money.

  const totals: BillTotals = {
    sectionSubtotals: subtotals,
    ...single,
    ...(discountRate ? { discountRateStated: discountRate } : {}),
    pageCarryForwards: carry,
  };

  const header = (field: string) => {
    for (const page of group.pages) {
      const value = headerText(page.record, field);
      if (value) return value.text;
    }
    return undefined;
  };
  const billDate = header("billDate");
  const period = header("billPeriod");
  const periodParts = period?.replace(/\s+/g, " ").split(/ (?:to|-) /i);
  const periodFrom = header("periodFrom") ?? periodParts?.[0];
  const periodTo = header("periodTo") ?? periodParts?.[1];
  const dates = {
    billDate: billDate ? parseDate(billDate) : undefined,
    periodFrom: periodFrom ? parseDate(periodFrom) : undefined,
    periodTo: periodTo ? parseDate(periodTo) : undefined,
  };
  return {
    group,
    lines,
    unread,
    totals,
    ...(dates.billDate ? { billDate: dates.billDate } : {}),
    ...(dates.periodFrom ? { periodFrom: dates.periodFrom } : {}),
    ...(dates.periodTo ? { periodTo: dates.periodTo } : {}),
    isSummaryBill:
      group.documentType === "summary-bill" || (lines.length === 0 && subtotals.length > 0),
  };
}

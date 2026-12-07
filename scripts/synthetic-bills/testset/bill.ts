/**
 * Makes every file of one synthetic test bill from its `generator-inputs.json` alone (accuracy-runner
 * security-design.md sections 2.1 and 2.3; TS-6): the pages, the answer key with feature tags, the
 * LabelledBill with its planted issue labels, the coverage labels and the inputs file itself. It reads
 * no clock, no system font, no locale and no file: the same inputs always give the same bytes, which
 * is what lets the runner prove a bill is synthetic by regenerating it.
 */
import { canonicalJsonBytes } from "../../lib/canonical-json";
import {
  columns,
  header,
  line,
  pageMarker,
  rowTop,
  title,
  total,
  type PageSpec,
  type RowSpec,
} from "../layout";
import { PAGE_HEIGHT_PT, PAGE_WIDTH_PT } from "../pdf";
import { renderPage } from "../render";
import { HOSPITAL, stableId, type GeneratorInputs, type InputLine } from "./inputs";

/** The file names of a bill folder (security-design.md section 2.1). */
export const BILL_FILE_NAMES = {
  inputs: "generator-inputs.json",
  answerKey: "answer-key.json",
  labelledBill: "labelled-bill.json",
  coverage: "coverage.json",
} as const;

/** The features a line can carry (AC9.4.6). Handwritten notes cannot be drawn yet: never tagged. */
export type Feature =
  "lakh-crore-grouping" | "table-across-pages" | "handwritten-note" | "drug-line";

const LAKH_PAISE = 10_000_000;

/** Rupees and paise as an Indian bill prints them: `1,50,000.00`, `2,500.00`, `20.00`. */
export function formatInr(paise: number): string {
  const sign = paise < 0 ? "-" : "";
  const abs = Math.abs(paise);
  const rupees = String(Math.floor(abs / 100));
  const decimals = String(abs % 100).padStart(2, "0");
  const last3 = rupees.slice(-3);
  const rest = rupees.slice(0, -3);
  const grouped = rest ? `${rest.replace(/\B(?=(\d{2})+(?!\d))/g, ",")},${last3}` : last3;
  return `${sign}${grouped}.${decimals}`;
}

/** The page file of page `n` (1-based) of a bill. */
export function pageFile(inputs: GeneratorInputs, n: number): string {
  return `pages/page-${String(n).padStart(2, "0")}.${inputs.format === "pdf" ? "pdf" : "png"}`;
}

const BANNER = "SYNTHETIC TEST BILL - NOT A REAL BILL - MADE UP FOR SOFTWARE TESTS";

/** The rows printed before the table on a page. */
function headRows(inputs: GeneratorInputs, page: number): RowSpec[] {
  const rows = [title(BANNER), header(["billNumber", "Bill No", inputs.bill.billNumber])];
  if (page === 1) {
    rows.push(
      header(["hospitalName", "Hospital", HOSPITAL.name], ["hospitalCity", "City", HOSPITAL.city]),
      header(
        ["admissionDate", "Admission", inputs.bill.admissionDate],
        ["dischargeDate", "Discharge", inputs.bill.dischargeDate],
      ),
    );
  }
  rows.push(columns());
  return rows;
}

function lineRow(l: InputLine): RowSpec {
  return line(
    l.code,
    l.description,
    String(l.quantity),
    formatInr(l.ratePaise),
    formatInr(l.netPaise),
  );
}

/** The page spec of page `n` (1-based): drawn by the same renderer as the bill-analysis fixtures. */
export function pageSpec(inputs: GeneratorInputs, n: number): PageSpec {
  const count = inputs.pages.length;
  const rows = [...headRows(inputs, n), ...inputs.pages[n - 1].lines.map(lineRow)];
  if (n === count) {
    rows.push(total("grossTotal", "Gross Total", formatInr(inputs.bill.grossTotalPaise)));
    const due = inputs.bill.balanceDuePaise;
    if (due !== undefined) rows.push(total("patientPayable", "Balance Due", formatInr(due)));
  }
  if (count > 1) rows.push(pageMarker(n, count));
  const base = {
    id: `${inputs.testBillId}-p${n}`,
    fileName: pageFile(inputs, n).slice("pages/".length),
    documentType: "final-bill",
    rows,
    ...(count > 1 ? { pageOfPage: { current: n, total: count } } : {}),
  };
  if (inputs.format === "pdf") return { ...base, format: "pdf-text", legibility: 1, confidence: 1 };
  const capture = inputs.capture!;
  return {
    ...base,
    format: "photo",
    image: { ...capture, seed: (inputs.seed + n * 7919) >>> 0 },
    legibility: inputs.captureQuality === "good" ? 0.86 : 0.5,
    confidence: inputs.captureQuality === "good" ? 0.91 : 0.6,
  };
}

/** The row index of line `i` (0-based) on page `n`, for its position on the page. */
function rowIndexOf(inputs: GeneratorInputs, n: number, i: number): number {
  return headRows(inputs, n).length + i;
}

function featuresOf(inputs: GeneratorInputs, n: number, l: InputLine): Feature[] {
  const out: Feature[] = [];
  if (l.netPaise >= LAKH_PAISE || l.ratePaise >= LAKH_PAISE) out.push("lakh-crore-grouping");
  if (n > 1) out.push("table-across-pages");
  if (l.category === "Pharmacy (drugs)") out.push("drug-line");
  return out;
}

/** `answer-key.json`: the expected lines and cells, page by page, each with its features. */
export function answerKeyOf(inputs: GeneratorInputs) {
  return {
    schemaVersion: 1,
    testBillId: inputs.testBillId,
    pages: inputs.pages.map((page, p) => ({
      pageNumber: p + 1,
      file: pageFile(inputs, p + 1),
      lines: page.lines.map((l) => ({
        cells: lineRow(l).cells.map((c) => ({ field: c.field, text: c.text })),
        features: featuresOf(inputs, p + 1, l),
      })),
    })),
  };
}

/** `coverage.json`. */
export function coverageOf(inputs: GeneratorInputs) {
  return {
    schemaVersion: 1,
    testBillId: inputs.testBillId,
    ...inputs.coverage,
    format: inputs.format,
    captureQuality: inputs.captureQuality,
  };
}

const round4 = (v: number) => Math.round(v * 10_000) / 10_000;

/** The ID of line `i` (0-based) on page `n` of the bill. */
export function lineIdOf(inputs: GeneratorInputs, n: number, i: number): string {
  return stableId("lin_", inputs.testBillId, "line", n, i);
}

/** A value read and confirmed: every LabelledBill value is confirmed (BR6.14). */
const read = <T>(value: T, printed: string) => ({ value, printed, confidence: 1, confirmed: true });
const caseField = (value: string) => ({ value, confidence: 1, source: "read", confirmed: true });

/**
 * `labelled-bill.json`: the LabelledBill (bill-analysis entities.md) of the confirmed bill, with no
 * session and no patient identifiers, and the planted issue labels beside it (NFR4.2, NFR4.3).
 */
export function labelledBillOf(inputs: GeneratorInputs) {
  const fileIds = inputs.pages.map((_, p) => stableId("fil_", inputs.testBillId, "page", p + 1));
  let order = 0;
  const lines = inputs.pages.flatMap((page, p) =>
    page.lines.map((l, i) => {
      const top = rowTop(rowIndexOf(inputs, p + 1, i)) - 9;
      return {
        lineId: lineIdOf(inputs, p + 1, i),
        lineKey: `final-bill:p${p + 1}:l${i + 1}`,
        order: order++,
        sourceFileId: fileIds[p],
        sourcePage: 1,
        sourcePosition: {
          page: 1,
          box: {
            x: round4(36 / PAGE_WIDTH_PT),
            y: round4(top / PAGE_HEIGHT_PT),
            w: round4((PAGE_WIDTH_PT - 72) / PAGE_WIDTH_PT),
            h: round4(11.25 / PAGE_HEIGHT_PT),
          },
        },
        lineKind: "charge",
        originalDescription: l.description,
        descriptionConfidence: 1,
        descriptionConfirmed: true,
        matchStatus: "unmatched",
        category: l.category,
        hospitalCode: l.code,
        serviceDate: read(l.serviceDate, l.serviceDate),
        quantity: read(l.quantity, String(l.quantity)),
        ...(l.category === "Room & Boarding" ? { unit: "day" } : {}),
        unitRate: read(l.ratePaise, formatInr(l.ratePaise)),
        netAmount: read(l.netPaise, formatInr(l.netPaise)),
        confidence: 1,
        toConfirm: false,
        confirmed: true,
        correctedByUser: false,
      };
    }),
  );
  const labelledBill = {
    schemaVersion: 1,
    testBillId: inputs.testBillId,
    case: {
      hospitalName: caseField(HOSPITAL.name),
      hospitalCity: caseField(HOSPITAL.city),
      admissionDate: caseField(inputs.bill.admissionDate),
      dischargeDate: caseField(inputs.bill.dischargeDate),
      billStage: "at-discharge",
      detailsConfirmed: true,
      billStageMismatch: false,
      unassessedAmount: 0,
    },
    billDocuments: [
      {
        billDocumentId: stableId("bdc_", inputs.testBillId, "final-bill"),
        documentKey: "final-bill",
        documentType: "final-bill",
        fileIds,
        role: "primary-hospital",
        isSummaryBill: false,
        billNumber: inputs.bill.billNumber,
        billDate: inputs.bill.dischargeDate,
        checked: true,
        inCaseTotal: true,
        unassessedAmount: 0,
        totalBasis: "gross",
        totals: {
          sectionSubtotals: [],
          grossTotal: read(inputs.bill.grossTotalPaise, formatInr(inputs.bill.grossTotalPaise)),
          ...(inputs.bill.balanceDuePaise !== undefined
            ? {
                patientPayable: read(
                  inputs.bill.balanceDuePaise,
                  formatInr(inputs.bill.balanceDuePaise),
                ),
              }
            : {}),
          pageCarryForwards: [],
        },
        lines,
      },
    ],
    paymentReceipts: [],
    implantEvidence: [],
  };
  const issueLabels = [...inputs.plantedIssues]
    .sort((a, b) => (a.checkId < b.checkId ? -1 : 1))
    .map((issue) => ({
      checkId: issue.checkId,
      lineIds: issue.lines.map((at) => lineIdOf(inputs, at.page, at.line - 1)).sort(),
    }));
  return { schemaVersion: 1, testBillId: inputs.testBillId, labelledBill, issueLabels };
}

/**
 * Every file of the bill, by its path in the bill folder (security-design.md section 2.1). JSON files
 * are canonical (sorted keys), so the bytes depend on the values only.
 */
export function billFiles(inputs: GeneratorInputs): Map<string, Uint8Array> {
  const files = new Map<string, Uint8Array>();
  for (let n = 1; n <= inputs.pages.length; n += 1) {
    files.set(pageFile(inputs, n), renderPage(pageSpec(inputs, n)));
  }
  files.set(BILL_FILE_NAMES.answerKey, canonicalJsonBytes(answerKeyOf(inputs)));
  files.set(BILL_FILE_NAMES.labelledBill, canonicalJsonBytes(labelledBillOf(inputs)));
  files.set(BILL_FILE_NAMES.coverage, canonicalJsonBytes(coverageOf(inputs)));
  files.set(BILL_FILE_NAMES.inputs, canonicalJsonBytes(inputs));
  return new Map([...files.entries()].sort(([a], [b]) => (a < b ? -1 : 1)));
}

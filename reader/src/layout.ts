/**
 * From positioned text to a reader-neutral PageReading (C3): tokens are grouped into rows by
 * their vertical position and into cells by horizontal gaps; a row of column headings starts an
 * itemised table; `Label: value` cells become header or discharge-summary fields; a row whose
 * first cell is a totals label becomes a total. Values are kept exactly as printed (BR9.3).
 * Used for both the PDF text layer and OCR words.
 */

/** One piece of text with its box in page units (points for PDF, pixels for images); y grows down. */
export interface Token {
  readonly text: string;
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
  readonly confidence: number;
}

export interface Box {
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
}

export interface ReadValueOut {
  field: string;
  text: string;
  confidence: number;
  position: { page: number; box: Box };
}

export interface LayoutResult {
  pageOfPage?: { current: number; total: number };
  headerFields: ReadValueOut[];
  lineItems: { cells: ReadValueOut[]; position: { page: number; box: Box } }[];
  totals: ReadValueOut[];
  dischargeSummaryFields: ReadValueOut[];
  unreadLines: { position: { page: number; box: Box }; reason: string }[];
  /**
   * The heading printed at the top of the page (CN-DI1): the plain text rows above the first
   * field, table, total or page marker, joined, at most 80 characters. Set on page 1 only.
   */
  printedTitle?: string;
  /** Whether any field, table line, total or page marker of a hospital document was found. */
  contentFound: boolean;
}

/** The longest printed title a reading carries (CN-DI1). */
export const MAX_TITLE_CHARS = 80;

/**
 * Joins heading rows into a title of at most 80 characters: whole rows while they fit, else the
 * first row cut at 80. Rows without a letter are left out.
 */
export function titleOf(rows: readonly string[]): string | undefined {
  const lettered = rows.map((r) => r.replace(/\s+/g, " ").trim()).filter((r) => /\p{L}/u.test(r));
  if (lettered.length === 0) return undefined;
  let title = lettered[0].slice(0, MAX_TITLE_CHARS).trim();
  for (const row of lettered.slice(1)) {
    const next = `${title} ${row}`;
    if (next.length > MAX_TITLE_CHARS) break;
    title = next;
  }
  return title.length > 0 ? title : undefined;
}

const normalise = (label: string) => label.toLowerCase().replace(/\s+/g, " ").trim();

/** Printed header labels and the field each one fills. */
export const HEADER_LABELS: Readonly<Record<string, string>> = {
  hospital: "hospitalName",
  city: "hospitalCity",
  "bill no": "billNumber",
  "bill date": "billDate",
  "bill type": "billType",
  admission: "admissionDate",
  "adm. time": "admissionTime",
  discharge: "dischargeDate",
  "dis. time": "dischargeTime",
  "patient name": "patientName",
  age: "patientAge",
  gender: "patientGender",
  uhid: "uhid",
  "ip no": "ipNumber",
  phone: "phone",
  address: "address",
  "policy no": "policyNumber",
  "insurer/tpa": "insurerOrTpa",
  "payment mode": "paymentMode",
  treatment: "treatmentType",
  "receipt no": "receiptNumber",
  "receipt date": "receiptDate",
  package: "packageName",
  "estimate type": "estimateKind",
};

/** Printed discharge-summary labels. */
export const SUMMARY_LABELS: Readonly<Record<string, string>> = {
  "admission date": "admissionDate",
  "discharge date": "dischargeDate",
  diagnosis: "diagnosis",
  procedure: "procedure",
  condition: "conditionAtDischarge",
  signed: "signature",
};

/** Printed column headings of an itemised table. */
export const COLUMN_LABELS: Readonly<Record<string, string>> = {
  code: "code",
  date: "date",
  description: "description",
  particulars: "description",
  qty: "quantity",
  quantity: "quantity",
  rate: "rate",
  gross: "gross",
  "disc.": "discount",
  gst: "tax",
  amount: "net",
  "net amount": "net",
};

/** Printed totals labels. */
export const TOTAL_LABELS: Readonly<Record<string, string>> = {
  "gross total": "grossTotal",
  discount: "billDiscount",
  "round off": "roundOff",
  "net payable": "patientPayable",
  "total payable": "patientPayable",
  "amount paid": "amountPaid",
  "advance paid": "advancePaid",
  "section total": "sectionSubtotal",
  "estimate from": "estimateFrom",
  "estimate to": "estimateTo",
  "package price": "packagePrice",
};

const AMOUNT = /^-?[\d,]+(?:\.\d{1,2})?$/;
const LABELLED = /^([^:]{1,40}):\s*(.+)$/;
const PAGE_MARKER = /^page\s+(\d{1,4})\s+of\s+(\d{1,4})$/i;

interface Cell {
  readonly text: string;
  readonly box: Box;
  readonly confidence: number;
}

function median(values: readonly number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted.length === 0 ? 0 : sorted[Math.floor(sorted.length / 2)];
}

/**
 * Groups tokens into rows (top to bottom), each row's tokens left to right. A token joins the
 * row whose last token is level with it, so a row that drifts across a slightly askew photo is
 * still one row.
 */
export function rowsOf(tokens: readonly Token[]): Token[][] {
  const visible = tokens.filter((t) => t.text.trim().length > 0);
  const lineHeight = median(visible.map((t) => t.h)) || 1;
  const mid = (t: Token) => t.y + t.h / 2;
  const rows: Token[][] = [];
  for (const token of [...visible].sort((a, b) => a.x - b.x || mid(a) - mid(b))) {
    let best: Token[] | undefined;
    let bestDistance = lineHeight * 0.6;
    for (const row of rows) {
      const last = row[row.length - 1];
      const distance = Math.abs(mid(last) - mid(token));
      if (last.x + last.w <= token.x + lineHeight * 0.5 && distance <= bestDistance) {
        best = row;
        bestDistance = distance;
      }
    }
    if (best) best.push(token);
    else rows.push([token]);
  }
  return rows.sort((a, b) => mid(a[0]) - mid(b[0]) || a[0].x - b[0].x);
}

/** Joins a row's tokens into cells wherever the gap is under 1.4 text heights. */
export function cellsOf(row: readonly Token[]): Cell[] {
  const height = median(row.map((t) => t.h)) || 1;
  const cells: { tokens: Token[] }[] = [];
  for (const token of row) {
    const last = cells[cells.length - 1]?.tokens.at(-1);
    if (last && token.x - (last.x + last.w) < height * 1.4)
      cells[cells.length - 1].tokens.push(token);
    else cells.push({ tokens: [token] });
  }
  return cells.map(({ tokens }) => {
    const left = Math.min(...tokens.map((t) => t.x));
    const top = Math.min(...tokens.map((t) => t.y));
    const right = Math.max(...tokens.map((t) => t.x + t.w));
    const bottom = Math.max(...tokens.map((t) => t.y + t.h));
    return {
      text: tokens.map((t) => t.text.trim()).join(" "),
      box: { x: left, y: top, w: right - left, h: bottom - top },
      confidence: Math.min(...tokens.map((t) => t.confidence)),
    };
  });
}

const round4 = (value: number) => Math.round(value * 10_000) / 10_000;

/** Lays a page's tokens out as a reading; `width` and `height` are the page size in token units. */
export function layoutPage(
  tokens: readonly Token[],
  page: { width: number; height: number; pageNumber: number; unreadBelow?: number },
): LayoutResult {
  const clamp = (v: number) => Math.min(1, Math.max(0, v));
  const toPosition = (box: Box) => ({
    page: page.pageNumber,
    box: {
      x: round4(clamp(box.x / page.width)),
      y: round4(clamp(box.y / page.height)),
      w: round4(clamp(box.w / page.width)),
      h: round4(clamp(box.h / page.height)),
    },
  });
  const value = (field: string, text: string, cell: Cell): ReadValueOut => ({
    field,
    text,
    confidence: round4(cell.confidence),
    position: toPosition(cell.box),
  });
  const rowBox = (cells: readonly Cell[]): Box => {
    const left = Math.min(...cells.map((c) => c.box.x));
    const top = Math.min(...cells.map((c) => c.box.y));
    const right = Math.max(...cells.map((c) => c.box.x + c.box.w));
    const bottom = Math.max(...cells.map((c) => c.box.y + c.box.h));
    return { x: left, y: top, w: right - left, h: bottom - top };
  };

  const result: LayoutResult = {
    headerFields: [],
    lineItems: [],
    totals: [],
    dischargeSummaryFields: [],
    unreadLines: [],
    contentFound: false,
  };
  let columns: { field: string; x: number }[] | undefined;
  // The heading block: plain rows before anything structured is met (CN-DI1).
  const heading: string[] = [];
  let inHeading = true;
  const structured = () => {
    inHeading = false;
  };

  for (const row of rowsOf(tokens)) {
    const cells = cellsOf(row);
    const headings = cells.map((c) => COLUMN_LABELS[normalise(c.text)]);
    if (headings.filter(Boolean).length >= 3) {
      structured();
      columns = cells.flatMap((c, i) => (headings[i] ? [{ field: headings[i], x: c.box.x }] : []));
      continue;
    }
    const marker = cells.length === 1 ? PAGE_MARKER.exec(cells[0].text.trim()) : null;
    if (marker) {
      structured();
      result.pageOfPage = { current: Number(marker[1]), total: Number(marker[2]) };
      continue;
    }
    const totalField = TOTAL_LABELS[normalise(cells[0].text)];
    const lastCell = cells[cells.length - 1];
    if (totalField && cells.length >= 2 && AMOUNT.test(lastCell.text)) {
      structured();
      result.totals.push(value(totalField, lastCell.text, lastCell));
      continue;
    }
    const labelled = cells.map((c) => LABELLED.exec(c.text));
    if (labelled.some(Boolean) && labelled.every((m, i) => m || cells[i].text.trim() === "")) {
      structured();
      labelled.forEach((match, i) => {
        if (!match) return;
        const label = normalise(match[1]);
        const field = HEADER_LABELS[label] ?? SUMMARY_LABELS[label];
        if (!field) return;
        const target = HEADER_LABELS[label] ? result.headerFields : result.dischargeSummaryFields;
        target.push(value(field, match[2].trim(), cells[i]));
      });
      continue;
    }
    if (columns && cells.length >= 2 && cells.some((c) => AMOUNT.test(c.text))) {
      structured();
      const box = rowBox(cells);
      const meanConfidence = cells.reduce((sum, c) => sum + c.confidence, 0) / cells.length;
      if (page.unreadBelow !== undefined && meanConfidence < page.unreadBelow) {
        result.unreadLines.push({ position: toPosition(box), reason: "illegible" });
        continue;
      }
      const tolerance = median(cells.map((c) => c.box.h));
      const lineCells = cells.map((cell) => {
        const column =
          [...columns!].reverse().find((col) => col.x <= cell.box.x + tolerance) ?? columns![0];
        return value(column.field, cell.text, cell);
      });
      result.lineItems.push({ cells: lineCells, position: toPosition(box) });
      continue;
    }
    if (inHeading) heading.push(cells.map((c) => c.text).join(" "));
  }
  result.contentFound =
    result.headerFields.length > 0 ||
    result.dischargeSummaryFields.length > 0 ||
    result.lineItems.length > 0 ||
    result.totals.length > 0 ||
    result.unreadLines.length > 0 ||
    result.pageOfPage !== undefined;
  if (page.pageNumber === 1) {
    const title = titleOf(heading);
    if (title) result.printedTitle = title;
  }
  return result;
}

/**
 * The page model the generator draws from: rows of cells at fixed column positions. The same
 * model is drawn as a text PDF, a photo-like image or a scanned image, and gives the page's
 * recorded reading and its answer key, so all three always agree. Every value is invented.
 */

/** What a row is, which decides where its cells go in the reading. */
export type RowKind =
  "title" | "header" | "summary" | "columns" | "line" | "total" | "page-of-page" | "unread";

/** One cell: `label` is printed before the value as `Label: value` on header and summary rows. */
export interface CellSpec {
  readonly field: string;
  readonly text: string;
  /** Left edge in points from the left of an A4 page. */
  readonly x: number;
  readonly label?: string;
}

export interface RowSpec {
  readonly kind: RowKind;
  readonly cells: readonly CellSpec[];
}

/** How a page is produced. */
export type PageFormat = "pdf-text" | "photo" | "scan";

/** Photo or scan settings for an image page. */
export interface ImageSettings {
  readonly skewDegrees: number;
  readonly specks: number;
  readonly dropout: number;
  readonly seed: number;
}

/** One synthetic page. */
export interface PageSpec {
  readonly id: string;
  readonly fileName: string;
  readonly documentType: string;
  readonly format: PageFormat;
  readonly rows: readonly RowSpec[];
  readonly pageOfPage?: { readonly current: number; readonly total: number };
  readonly image?: ImageSettings;
  /** The legibility the recording reports: 1 for a text layer, the reader's figure otherwise. */
  readonly legibility: number;
  /** The confidence of every value in the recording. */
  readonly confidence: number;
  /** Where the page is written: the fixture folder or the probe folder of the unit. */
  readonly destination?: "fixtures" | "probe";
}

/** Text size in points of every cell. */
export const TEXT_SIZE_PT = 9;
/** First row's top, and the step between rows, in points. */
export const FIRST_ROW_PT = 50;
export const ROW_STEP_PT = 18;

/** The columns of an itemised table, in points from the left edge. */
export const COLUMN_X = {
  code: 36,
  description: 92,
  quantity: 340,
  rate: 392,
  net: 482,
} as const;

/** The printed column headings, in column order. */
export const COLUMN_HEADINGS: readonly CellSpec[] = [
  { field: "code", text: "Code", x: COLUMN_X.code },
  { field: "description", text: "Description", x: COLUMN_X.description },
  { field: "quantity", text: "Qty", x: COLUMN_X.quantity },
  { field: "rate", text: "Rate", x: COLUMN_X.rate },
  { field: "net", text: "Amount", x: COLUMN_X.net },
];

/** The text a cell prints. */
export function printed(cell: CellSpec): string {
  return cell.label ? `${cell.label}: ${cell.text}` : cell.text;
}

/** The top of row `index` in points. */
export function rowTop(index: number): number {
  return FIRST_ROW_PT + index * ROW_STEP_PT;
}

export const title = (text: string): RowSpec => ({
  kind: "title",
  cells: [{ field: "title", text, x: 36 }],
});

/** A header row of up to two `Label: value` cells. */
export const header = (...pairs: [field: string, label: string, value: string][]): RowSpec => ({
  kind: "header",
  cells: pairs.map(([field, label, text], i) => ({ field, label, text, x: i === 0 ? 36 : 318 })),
});

/** A discharge-summary row: one `Label: value` cell. */
export const summary = (field: string, label: string, text: string): RowSpec => ({
  kind: "summary",
  cells: [{ field, label, text, x: 36 }],
});

export const columns = (): RowSpec => ({ kind: "columns", cells: COLUMN_HEADINGS });

/** One itemised line; empty values are not printed. */
export const line = (
  code: string,
  description: string,
  quantity: string,
  rate: string,
  net: string,
): RowSpec => ({
  kind: "line",
  cells: (
    [
      ["code", code],
      ["description", description],
      ["quantity", quantity],
      ["rate", rate],
      ["net", net],
    ] as const
  )
    .filter(([, text]) => text !== "")
    .map(([field, text]) => ({ field, text, x: COLUMN_X[field] })),
});

/** A totals row: its label under the rate column and its amount under the amount column. */
export const total = (field: string, label: string, amount: string): RowSpec => ({
  kind: "total",
  cells: [
    { field: "label", text: label, x: 300 },
    { field, text: amount, x: COLUMN_X.net },
  ],
});

/** A line the reader is expected to report as unread (smudged on a photo). */
export const unread = (description: string, amount: string): RowSpec => ({
  kind: "unread",
  cells: [
    { field: "description", text: description, x: COLUMN_X.description },
    { field: "net", text: amount, x: COLUMN_X.net },
  ],
});

export const pageMarker = (current: number, totalPages: number): RowSpec => ({
  kind: "page-of-page",
  cells: [{ field: "pageOfPage", text: `Page ${current} of ${totalPages}`, x: 482 }],
});

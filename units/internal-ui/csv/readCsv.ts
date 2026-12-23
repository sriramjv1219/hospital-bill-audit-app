/*
 * The CSV reader (internal-ui security-design section 7; W6 step 4; S5; code-generation Step 22): an
 * RFC 4180 reader written as a finite-state machine over characters, with no regular expression over
 * the whole file and no backtracking. Rows are counted by the machine itself, so a quoted cell with
 * line breaks is one row, and reading stops with a refusal as soon as data row 2,001 begins. The
 * file's size is checked from `File.size` before it is read.
 */

/** The largest file read: 4 MiB. */
export const MAX_CSV_BYTES = 4 * 1024 * 1024;

/** The most data rows of one change set (the API's limit). */
export const MAX_DATA_ROWS = 2_000;

/** Why a file was refused before its rows were checked. */
export type CsvRefusal =
  | { readonly kind: "too-big" }
  | { readonly kind: "too-many" }
  | { readonly kind: "bad-quote"; readonly line: number }
  | { readonly kind: "empty" };

/** The reader's answer: every row's cells, the header first. */
export type CsvRead =
  | { readonly ok: true; readonly rows: readonly (readonly string[])[] }
  | { readonly ok: false; readonly refusal: CsvRefusal };

/** Refuses a file over 4 MiB from its size alone, before anything is read. */
export function checkFileSize(size: number): CsvRefusal | undefined {
  return size > MAX_CSV_BYTES ? { kind: "too-big" } : undefined;
}

type State = "start" | "plain" | "quoted" | "quote-in-quoted";

/**
 * Reads `text` into rows. `maxDataRows` rows after the header are allowed; the first character of
 * the row after them stops the reader. A leading byte-order mark is dropped; a final line break
 * makes no empty row.
 */
export function readCsv(text: string, maxDataRows: number = MAX_DATA_ROWS): CsvRead {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let state: State = "start";
  let rowOpen = false;
  const start = text.charCodeAt(0) === 0xfeff ? 1 : 0;

  const endCell = () => {
    row.push(cell);
    cell = "";
  };
  const endRow = () => {
    endCell();
    rows.push(row);
    row = [];
    rowOpen = false;
    state = "start";
  };

  for (let i = start; i < text.length; i += 1) {
    const ch = text[i]!;
    if (!rowOpen) {
      // A blank line between rows is no row.
      if (ch === "\n" || ch === "\r") continue;
      // A new row begins with this character: refuse before reading it when one too many.
      if (rows.length >= maxDataRows + 1) return { ok: false, refusal: { kind: "too-many" } };
      rowOpen = true;
    }
    switch (state) {
      case "start":
        if (ch === '"') {
          state = "quoted";
          break;
        }
        state = "plain";
      // falls through: the character starts a plain cell
      case "plain":
        if (ch === ",") {
          endCell();
          state = "start";
        } else if (ch === "\n" || ch === "\r") {
          if (ch === "\r" && text[i + 1] === "\n") i += 1;
          endRow();
        } else {
          cell += ch;
        }
        break;
      case "quoted":
        if (ch === '"') state = "quote-in-quoted";
        else cell += ch;
        break;
      case "quote-in-quoted":
        if (ch === '"') {
          cell += '"';
          state = "quoted";
        } else if (ch === ",") {
          endCell();
          state = "start";
        } else if (ch === "\n" || ch === "\r") {
          if (ch === "\r" && text[i + 1] === "\n") i += 1;
          endRow();
        } else {
          // Text after a closing quote is not RFC 4180; keep it, as spreadsheets do.
          cell += ch;
          state = "plain";
        }
        break;
    }
  }
  if (state === "quoted")
    return { ok: false, refusal: { kind: "bad-quote", line: rows.length + 1 } };
  if (rowOpen) endRow();
  if (rows.length <= 1) return { ok: false, refusal: { kind: "empty" } };
  if (rows.length > maxDataRows + 1) return { ok: false, refusal: { kind: "too-many" } };
  return { ok: true, rows };
}

/** One cell as written to a downloaded CSV: formula-safe (security-design section 8) and quoted. */
export function csvCell(value: string): string {
  const safe = /^[=+\-@\t\r]/.test(value) ? `'${value}` : value;
  return /[",\r\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
}

/** Rows as CSV text with CRLF line ends. */
export function toCsv(rows: readonly (readonly string[])[]): string {
  return rows.map((r) => r.map(csvCell).join(",")).join("\r\n") + "\r\n";
}

import { bodyBytes, MAX_CHANGE_SET_BYTES, type Edit } from "@/units/internal-ui/library/edits";
import {
  convertReasonText,
  fieldLabel,
  fieldProblemText,
  problemColumn,
  problemsOf,
} from "@/units/internal-ui/library/problems";
import { tf } from "@/text/catalogue";
import { rowToEdit, type CellProblem } from "@/units/internal-ui/csv/rowToEdit";
import { headerMatches, templateFor } from "@/units/internal-ui/csv/template";

/*
 * Checking a read CSV file in the browser before anything is sent (internal-ui W6 steps 3 to 5;
 * security-design section 7, R-10; performance-design section 6; S5, S6, S18; code-generation Step
 * 22). The rows are checked in slices of 250 rows or 40 ms, whichever comes first, giving the page
 * back between slices with `scheduler.yield()` (or `setTimeout(0)` where it is missing) so typing
 * and the progress line stay live. An AbortSignal stops the work. At most 100 problems are kept.
 */

/** Rows per slice. */
export const SLICE_ROWS = 250;
/** The longest slice, in milliseconds. */
export const SLICE_MS = 40;
/** The most problems listed. */
export const MAX_PROBLEMS = 100;

/** One problem line to show. */
export interface ProblemLine {
  readonly line: number;
  readonly text: string;
}

/** The check's answer. */
export type RowsChecked =
  | { readonly kind: "ready"; readonly edits: readonly Edit[] }
  | { readonly kind: "problems"; readonly lines: readonly ProblemLine[]; readonly more: boolean }
  | { readonly kind: "refused"; readonly text: string }
  | { readonly kind: "aborted" };

/** What the slicer needs from its surroundings; tests pass fakes. */
export interface SliceDeps {
  readonly now?: () => number;
  readonly yieldNow?: () => Promise<void>;
}

/** Gives the page back for a moment. */
export function yieldToPage(): Promise<void> {
  const scheduler = (globalThis as { scheduler?: { yield?: () => Promise<void> } }).scheduler;
  if (scheduler && typeof scheduler.yield === "function") return scheduler.yield();
  return new Promise((resolve) => setTimeout(resolve, 0));
}

const OWN_WORDS: ReadonlySet<string> = new Set(["not-allowed", "word", "key"]);

/** A cell problem in words: "Line 38, column reviewDate: Review date is required." */
export function cellProblemText(p: CellProblem): string {
  if (p.column === undefined) {
    return tf(p.reason === "required" ? "internal.csv.line-missing" : "internal.csv.line-refused", {
      line: p.line,
    });
  }
  const problem = OWN_WORDS.has(p.reason)
    ? `${fieldLabel(p.column)} ${convertReasonText(p.reason)}.`
    : fieldProblemText(p.column, p.reason);
  return tf("internal.csv.cell", { line: p.line, column: p.column, problem });
}

/**
 * Checks every data row of `rows` (header first) as edits of `list`, reporting progress after each
 * slice. The change set's body, with its why and source, must fit in 4,194,304 bytes.
 */
export async function checkRows(
  list: string,
  rows: readonly (readonly string[])[],
  options: {
    readonly why: string;
    readonly source: string;
    readonly signal?: AbortSignal;
    readonly onProgress?: (done: number, total: number) => void;
  } & SliceDeps,
): Promise<RowsChecked> {
  const now = options.now ?? (() => performance.now());
  const yieldNow = options.yieldNow ?? yieldToPage;
  const header = rows[0] ?? [];
  if (!headerMatches(list, header))
    return { kind: "refused", text: tf("internal.csv.bad-header", {}) };
  const width = templateFor(list).length;
  const total = rows.length - 1;
  const edits: Edit[] = [];
  const lines: ProblemLine[] = [];
  let more = false;
  const firstLineOf = new Map<string, number>();
  const add = (line: ProblemLine) => {
    if (lines.length < MAX_PROBLEMS) lines.push(line);
    else more = true;
  };
  let sliceStart = now();
  let inSlice = 0;
  for (let i = 1; i < rows.length; i += 1) {
    if (options.signal?.aborted) return { kind: "aborted" };
    const line = i + 1;
    const cells = rows[i]!;
    if (cells.length !== width) {
      add({ line, text: tf("internal.csv.cell-count", { line, got: cells.length, want: width }) });
    } else {
      const answer = rowToEdit(list, cells, line);
      if (!answer.ok) {
        for (const p of answer.problems) add({ line, text: cellProblemText(p) });
      } else {
        const first = firstLineOf.get(answer.edit.targetKey);
        if (first !== undefined) {
          add({ line, text: tf("internal.csv.duplicate", { line, first }) });
        } else {
          firstLineOf.set(answer.edit.targetKey, line);
          edits.push(answer.edit);
        }
      }
    }
    inSlice += 1;
    if (inSlice >= SLICE_ROWS || now() - sliceStart >= SLICE_MS) {
      options.onProgress?.(i, total);
      await yieldNow();
      if (options.signal?.aborted) return { kind: "aborted" };
      sliceStart = now();
      inSlice = 0;
    }
  }
  options.onProgress?.(total, total);
  if (lines.length > 0) return { kind: "problems", lines, more };
  if (bodyBytes({ edits, why: options.why, source: options.source }) > MAX_CHANGE_SET_BYTES) {
    return { kind: "refused", text: tf("internal.csv.body-too-big", {}) };
  }
  return { kind: "ready", edits };
}

/**
 * The API's problems as CSV lines (security-design section 7, R-10): an edit's `position` is line
 * `position + 2` (line 1 is the header, position 0 the first data row); the field maps to a column
 * by `problemColumn`, or names the line only. A problem with no position names no line and is shown
 * as line 1's. At most 100 are kept.
 */
export function problemsToCells(
  list: string,
  problems: readonly Record<string, unknown>[] | undefined,
): { readonly lines: readonly ProblemLine[]; readonly more: boolean } {
  const all = problemsOf(problems);
  const lines = all.slice(0, MAX_PROBLEMS).map((p) => {
    const line = p.position !== undefined ? p.position + 2 : 1;
    const column = problemColumn(p.field, list);
    const missing = p.reason === "missing" || p.reason === "required";
    return {
      line,
      text: cellProblemText({
        line,
        ...(column !== undefined ? { column } : {}),
        reason: missing ? "required" : "value",
      }),
    };
  });
  return { lines, more: all.length > MAX_PROBLEMS };
}

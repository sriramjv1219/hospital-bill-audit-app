// Line and value accuracy of a reading against its answer key (the reader trial, NFR Requirements
// R-11). Lines are matched one to one with `matchPage` (accuracy-runner TS-5, the same rule the
// accuracy runner scores with): a key line is read correctly when a read line holds exactly its
// non-empty cells, and each read line counts for one key line only. A value is read correctly when
// the field holds exactly the key's text.
//
// Since TS-5 the trial's line figures may go down against earlier tables: a read line with surplus
// cells no longer counts, and two identical key lines read once score one of two.
import type { AnswerKey } from "../synthetic-bills/render";

type Values = { field: string; text: string }[];
interface Reading {
  headerFields?: Values;
  dischargeSummaryFields?: Values;
  totals?: Values;
  lineItems?: { cells: Values }[];
}

const asMap = (values: Values = []) => Object.fromEntries(values.map((v) => [v.field, v.text]));

/** Correct and total counts for lines and for values on one page. */
export interface Accuracy {
  readonly lines: { correct: number; total: number };
  readonly values: { correct: number; total: number };
}

/**
 * The trial's line and value accuracy of one page (NFR Requirements R-11; lines one to one, TS-5).
 */
export function accuracyOf(reading: Reading | undefined, key: AnswerKey): Accuracy {
  const readLines = (reading?.lineItems ?? []).map((l) => asMap(l.cells));
  const lines = matchPage(
    key.lines.map((line) => Object.entries(line).map(([field, text]) => ({ field, text }))),
    (reading?.lineItems ?? []).map((l) => l.cells),
  );
  let valueCorrect = 0;
  let valueTotal = 0;
  for (const line of key.lines) {
    const best = Math.max(
      0,
      ...readLines.map((r) => Object.entries(line).filter(([f, t]) => r[f] === t).length),
    );
    valueCorrect += best;
    valueTotal += Object.keys(line).length;
  }
  const groups: [Record<string, string>, Values | undefined][] = [
    [key.header, reading?.headerFields],
    [key.dischargeSummary, reading?.dischargeSummaryFields],
    [key.totals, reading?.totals],
  ];
  for (const [expected, read] of groups) {
    const got = asMap(read);
    for (const [field, text] of Object.entries(expected)) {
      valueTotal += 1;
      if (got[field] === text) valueCorrect += 1;
    }
  }
  return {
    lines: { correct: lines.correct, total: lines.total },
    values: { correct: valueCorrect, total: valueTotal },
  };
}

// ---------- One-to-one line matching (accuracy-runner security-design.md section 4.1; TS-5) ----------

/** One line: its cells, each a field name and its text. */
export type LineCells = readonly { readonly field: string; readonly text: string }[];

/**
 * A line's key: the canonical JSON of its `[field, text]` pairs sorted by field, with empty cells
 * dropped. The key holds the field names, so swapped cells never match and two different lines never
 * share a key.
 */
export function lineKey(cells: LineCells): string {
  const pairs = cells
    .filter((c) => c.text !== "")
    .map((c) => [c.field, c.text] as const)
    .sort(([a, ta], [b, tb]) => (a < b ? -1 : a > b ? 1 : ta < tb ? -1 : ta > tb ? 1 : 0));
  return JSON.stringify(pairs);
}

/** The result of matching one page: matched labelled lines and the indexes of the unmatched lines. */
export interface PageMatch {
  readonly correct: number;
  readonly total: number;
  readonly extra: number;
  /** Indexes of the labelled lines no read line matched, in labelled order. */
  readonly missedIndexes: readonly number[];
  /** Indexes of the read lines that matched no labelled line, in read order. */
  readonly extraIndexes: readonly number[];
}

/**
 * Matches one page's read lines to its labelled lines one to one: each read line can match one
 * labelled line only, so two identical labelled lines read once score one of two. A read line that
 * matches none is an extra line; it does not change the score. Neither input is changed.
 */
export function matchPage(labelled: readonly LineCells[], read: readonly LineCells[]): PageMatch {
  const pool = new Map<string, number[]>();
  read.forEach((line, i) => {
    const key = lineKey(line);
    pool.set(key, [...(pool.get(key) ?? []), i]);
  });
  const missedIndexes: number[] = [];
  let correct = 0;
  labelled.forEach((line, i) => {
    const free = pool.get(lineKey(line));
    if (free && free.length > 0) {
      free.shift();
      correct += 1;
    } else {
      missedIndexes.push(i);
    }
  });
  const extraIndexes = [...pool.values()].flat().sort((a, b) => a - b);
  return {
    correct,
    total: labelled.length,
    extra: extraIndexes.length,
    missedIndexes,
    extraIndexes,
  };
}

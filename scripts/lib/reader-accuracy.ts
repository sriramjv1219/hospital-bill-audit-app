// Line and value accuracy of a reading against its answer key (the reader trial, NFR Requirements
// R-11): a line is read correctly when every cell of the key's line is read exactly; a value is
// read correctly when the field holds exactly the key's text.
import type { AnswerKey } from "../synthetic-bills/render";

type Values = { field: string; text: string }[];
interface Reading {
  headerFields?: Values;
  dischargeSummaryFields?: Values;
  totals?: Values;
  lineItems?: { cells: Values }[];
}

const asMap = (values: Values = []) => Object.fromEntries(values.map((v) => [v.field, v.text]));

export interface Accuracy {
  readonly lines: { correct: number; total: number };
  readonly values: { correct: number; total: number };
}

export function accuracyOf(reading: Reading | undefined, key: AnswerKey): Accuracy {
  const readLines = (reading?.lineItems ?? []).map((l) => asMap(l.cells));
  let lineCorrect = 0;
  let valueCorrect = 0;
  let valueTotal = 0;
  for (const line of key.lines) {
    if (readLines.some((r) => Object.entries(line).every(([f, t]) => r[f] === t))) lineCorrect += 1;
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
    lines: { correct: lineCorrect, total: key.lines.length },
    values: { correct: valueCorrect, total: valueTotal },
  };
}

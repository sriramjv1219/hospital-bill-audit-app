import { matchPage, type LineCells } from "@/scripts/lib/reader-accuracy";
import type { AnswerKeyFile } from "../model/billFiles";
import { FEATURES, type Feature } from "../model/common";

/*
 * Reading accuracy of one bill (security-design.md section 4.1; plan Step 7). Each page's read lines
 * are matched one to one to its labelled lines with the shared `matchPage`; extra lines are counted
 * but never change the score. The answer key is only read, never changed.
 */

/** The lines read from one bill, page by page in page order. */
export type ReadPages = readonly (readonly LineCells[])[];

/** One line for the detailed report: its page and cells. */
export interface ReportLine {
  readonly page: number;
  readonly cells: { field: string; text: string }[];
}

/** Correct and total labelled lines behind one figure. */
export interface Tally {
  readonly correct: number;
  readonly total: number;
}

/** One bill's line score, matched one to one (TS-5): counts, extra lines and per-feature tallies (AC9.4.6). */
export interface BillLineScore extends Tally {
  readonly extra: number;
  readonly missedLines: readonly ReportLine[];
  readonly extraLines: readonly ReportLine[];
  /** Correct and total labelled lines per Indian bill feature and drug lines (AC9.4.6). */
  readonly features: Readonly<Record<Feature, Tally>>;
}

const copyCells = (cells: LineCells) => cells.map((c) => ({ field: c.field, text: c.text }));

/** The number of labelled lines of a bill. */
export function labelledLineCount(answerKey: AnswerKeyFile): number {
  return answerKey.pages.reduce((sum, page) => sum + page.lines.length, 0);
}

/** Scores one bill's reading against its answer key. A page with no reading counts as read empty. */
export function scoreBillLines(answerKey: AnswerKeyFile, read: ReadPages): BillLineScore {
  const features = Object.fromEntries(FEATURES.map((f) => [f, { correct: 0, total: 0 }])) as Record<
    Feature,
    { correct: number; total: number }
  >;
  const missedLines: ReportLine[] = [];
  const extraLines: ReportLine[] = [];
  let correct = 0;
  let total = 0;
  answerKey.pages.forEach((page, p) => {
    const readLines = read[p] ?? [];
    const match = matchPage(
      page.lines.map((l) => l.cells),
      readLines,
    );
    correct += match.correct;
    total += match.total;
    const missed = new Set(match.missedIndexes);
    page.lines.forEach((line, i) => {
      for (const feature of line.features) {
        features[feature].total += 1;
        if (!missed.has(i)) features[feature].correct += 1;
      }
      if (missed.has(i)) missedLines.push({ page: page.pageNumber, cells: copyCells(line.cells) });
    });
    for (const i of match.extraIndexes) {
      extraLines.push({ page: page.pageNumber, cells: copyCells(readLines[i]) });
    }
  });
  return { correct, total, extra: extraLines.length, missedLines, extraLines, features };
}

/** `correct / total`, or 0 when nothing is behind it (section 4.3). */
export function fractionOf(tally: Tally): number {
  return tally.total === 0 ? 0 : tally.correct / tally.total;
}

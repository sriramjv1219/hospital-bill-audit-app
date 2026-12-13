// Label envelopes (FD review-02 R-12; test-set-quality code-generation Step 17) made from the synthetic test-set generator: the LabelledBill of
// a made-up bill with every `lineId` removed and its position put in `at`, its page lines and its
// planted issue labels by position. Synthetic data only.
import { CHECK_DECLARATIONS } from "../../contracts/server/declarations/checkDeclarations";
import { labelledBillOf } from "../synthetic-bills/testset/bill";
import { inputsFor } from "../synthetic-bills/testset/inputs";
import type { TestBillId } from "../../contracts/types/ids";

/** A synthetic bill's generator inputs, with its own test bill ID. */
export function syntheticInputs(index = 0, seed = 24) {
  return inputsFor(seed, index);
}

/** A label envelope (FD review-02 R-12): positions, no line IDs. */
export type Envelope = {
  schemaVersion: 1;
  labelledBill: Record<string, unknown>;
  pageLines: {
    pageNumber: number;
    lines: { cells: { field: string; text: string }[]; features: string[] }[];
  }[];
  issueLabels: { checkId: string; lines: { page: number; line: number }[] }[];
};

/**
 * The envelope of synthetic bill `index`, relabelled to `testBillId`. Each page's lines become page
 * lines with a description, quantity and amount cell; each bill line gets its `at` position.
 */
export function envelopeFor(testBillId: TestBillId, index = 0, seed = 24): Envelope {
  const inputs = syntheticInputs(index, seed);
  const made = labelledBillOf(inputs);
  const bill = structuredClone(made.labelledBill) as unknown as {
    testBillId: string;
    billDocuments: { lines: Record<string, unknown>[] }[];
  };
  bill.testBillId = testBillId;
  let n = 0;
  const positions: { page: number; line: number }[] = [];
  inputs.pages.forEach((page, p) =>
    page.lines.forEach((_, i) => positions.push({ page: p + 1, line: i + 1 })),
  );
  for (const doc of bill.billDocuments) {
    for (const line of doc.lines) {
      delete line.lineId;
      line.at = positions[n];
      n += 1;
    }
  }
  const declared = new Set(CHECK_DECLARATIONS.map((d) => d.checkId));
  return {
    schemaVersion: 1,
    labelledBill: bill as unknown as Record<string, unknown>,
    pageLines: inputs.pages.map((page, p) => ({
      pageNumber: p + 1,
      lines: page.lines.map((l) => ({
        cells: [
          { field: "description", text: l.description },
          { field: "quantity", text: String(l.quantity) },
          { field: "netAmount", text: String(l.netPaise) },
        ],
        features: [],
      })),
    })),
    issueLabels: inputs.plantedIssues
      .filter((issue) => declared.has(issue.checkId))
      .map((issue) => ({ checkId: issue.checkId, lines: issue.lines.map((at) => ({ ...at })) })),
  };
}

/** The page numbers of synthetic bill `index`. */
export function pagesOf(index = 0, seed = 24): number[] {
  return syntheticInputs(index, seed).pages.map((_, p) => p + 1);
}

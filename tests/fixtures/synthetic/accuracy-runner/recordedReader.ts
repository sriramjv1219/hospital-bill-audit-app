// The recorded-output reader for the accuracy runner's in-process tests (plan Step 10; unit-test
// instructions "Mocking and stubbing"). Its answers are recorded readings of the synthetic pages,
// keyed by the SHA-256 of the page bytes, made from each bill's own answer key by
// `recordingsFor(inputs)`: every line read as labelled, except that a poor photo's last line on
// each page is misread (its amount changed), so the figures are not all 1. It runs behind
// bill-analysis's reader gateway on the code-test tier, as `recorded-output` version 1. Every value
// is made up for software tests.
import { createHash } from "node:crypto";
import type { Result } from "@/contracts/types/errors";
import { fail, ok } from "@/contracts/server/errors/result";
import { answerKeyOf, billFiles, pageFile } from "@/scripts/synthetic-bills/testset/bill";
import type { GeneratorInputs } from "@/scripts/synthetic-bills/testset/inputs";

const at = { page: 1, box: { x: 0.1, y: 0.1, w: 0.8, h: 0.02 } };

export interface Recording {
  readonly reading?: Record<string, unknown>;
  readonly fail?: "READ_REJECTED" | "SERVICE_UNAVAILABLE";
}

const sha = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");

/** The recordings of every page of the given bills. */
export function recordingsFor(bills: readonly GeneratorInputs[]): Map<string, Recording> {
  const out = new Map<string, Recording>();
  for (const inputs of bills) {
    const files = billFiles(inputs);
    const key = answerKeyOf(inputs);
    key.pages.forEach((page, p) => {
      const lines = page.lines.map((line, i) => {
        const misread = inputs.captureQuality === "poor" && i === page.lines.length - 1;
        return {
          cells: line.cells.map((c) => ({
            field: c.field,
            text: misread && c.field === "net" ? `${c.text}9` : c.text,
            confidence: 0.9,
            position: at,
          })),
          position: at,
        };
      });
      out.set(sha(files.get(pageFile(inputs, p + 1))!), {
        reading: {
          readerName: "recorded-output",
          readerVersion: "1",
          pageNumber: p + 1,
          legibility: 0.97,
          headerFields: [
            { field: "billNumber", text: inputs.bill.billNumber, confidence: 0.9, position: at },
          ],
          lineItems: lines,
          totals: [],
          dischargeSummaryFields: [],
          unreadLines: [],
        },
      });
    });
  }
  return out;
}

/** The recorded-output engine: answers from `recordings`; any other page is refused. */
export function recordedEngine(recordings: ReadonlyMap<string, Recording>) {
  const calls: string[] = [];
  return {
    name: "recorded-output",
    calls,
    async readPage(input: { pageImage: Uint8Array; pageNumber: number }): Promise<Result<unknown>> {
      const digest = sha(input.pageImage);
      calls.push(digest);
      const recording = recordings.get(digest);
      if (!recording) return fail("READ_REJECTED", "no recording");
      if (recording.fail) return fail(recording.fail, "recorded failure");
      return ok({ ...recording.reading, pageNumber: input.pageNumber });
    },
  };
}

// Page bytes by fixture ID for the reading tests: the generated synthetic set plus the two
// walking-skeleton fixtures. A minimal synthetic reading for engines that answer by hand.
import { readFile } from "node:fs/promises";
import path from "node:path";
import type { PageReading } from "@/contracts/types/shapes";
import { pageBytes as generated, REPO_ROOT } from "../helpers";

export async function pageBytes(id: string): Promise<Uint8Array> {
  if (id === "skeleton-bill" || id === "skeleton-bill-fail") {
    return new Uint8Array(
      await readFile(path.join(REPO_ROOT, `tests/fixtures/synthetic/${id}.pdf`)),
    );
  }
  return generated(id);
}

const position = { page: 1, box: { x: 0.1, y: 0.1, w: 0.2, h: 0.02 } };

export function readFixtureLike(readerName = "recorded-output"): PageReading {
  return {
    readerName,
    readerVersion: "1",
    pageNumber: 1,
    legibility: 0.95,
    headerFields: [{ field: "billNumber", text: "SYN-9", confidence: 0.95, position }],
    lineItems: [{ cells: [{ field: "net", text: "10.00", confidence: 0.95, position }], position }],
    totals: [],
    dischargeSummaryFields: [],
    unreadLines: [],
  };
}

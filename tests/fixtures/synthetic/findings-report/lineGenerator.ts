// SYNTHETIC - NOT REAL DATA. A large made-up bill for the size and timing checks (findings-report
// plan Steps 23 and 26; TS-8, NFR1.1, NFR11.1): `lineCount` invented lines across the usual
// categories, with a duplicate-charge finding on every `findingEvery`-th pair of lines, so the
// report carries many findings, evidence rows and appendix rows. Every name and number is invented.
import type { LineDigest } from "@/contracts/types/shapes";
import {
  billDetails,
  line,
  outcome,
  result,
  snapshot,
} from "@/tests/fixtures/synthetic/findings-report/builders";
import {
  ALL_TIMELINES,
  rs,
  type Scenario,
} from "@/tests/fixtures/synthetic/findings-report/scenarios";

const CATEGORIES = [
  "Medical Consumables",
  "Pharmacy (drugs)",
  "Room & Boarding",
  "Laboratory",
  "OT & Procedure",
  "Professional Fees",
] as const;

const ITEMS = [
  "GLOVES STERILE 7.5",
  "PARACETAMOL 500MG TAB",
  "WARD BED CHARGES",
  "COMPLETE BLOOD COUNT",
  "IV CANNULATION",
  "CONSULTANT VISIT",
] as const;

export interface LargeBillOptions {
  /** How many lines the bill has. */
  readonly lineCount: number;
  /** One finding per this many lines (each finding covers two identical lines). */
  readonly findingEvery?: number;
}

/** A synthetic bill of `lineCount` lines and its duplicate-charge findings. */
export function largeBill({ lineCount, findingEvery = 20 }: LargeBillOptions): Scenario {
  const lines: LineDigest[] = [];
  for (let n = 1; n <= lineCount; n += 1) {
    const kind = n % CATEGORIES.length;
    // Each finding's second line repeats the first line's description and amount.
    const pairStart = n % findingEvery === 0 ? n - 1 : n;
    const itemKind = pairStart % CATEGORIES.length;
    lines.push(
      line(n, rs(100 + (pairStart % 37) * 25), {
        descriptionAsRead: `${ITEMS[itemKind]} ${pairStart}`,
        category: CATEGORIES[n % findingEvery === 0 ? itemKind : kind],
        serviceDate: `2026-03-${String(1 + (Math.floor((pairStart - 1) / 100) % 28)).padStart(2, "0")}`,
      }),
    );
  }
  const results = [];
  for (let n = findingEvery; n <= lineCount; n += findingEvery) {
    const pair = [lines[n - 2], lines[n - 1]];
    results.push(result("DUP-01", pair, { shares: [0, pair[1].netAmount] }));
  }
  return {
    name: `large bill of ${lineCount} lines`,
    details: billDetails(lines),
    outcomes: [outcome("DUP-01", results)],
    snapshot: snapshot(["DUP-01"]),
    purpose: "full",
    timelines: ALL_TIMELINES,
  };
}

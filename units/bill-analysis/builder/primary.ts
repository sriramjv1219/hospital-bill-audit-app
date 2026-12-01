import "server-only";
import type { BillStage } from "@/contracts/types/shapes";
import type { BillRole } from "@/units/bill-analysis/model/billModel";

/*
 * W2 step 10: the primary bill and the bill stage (BR3.4, BR3.5; Functional Design R-14).
 */

/** What step 10 needs of a bill document. */
export interface BillForPlacement {
  readonly documentType: string;
  readonly role: BillRole;
  readonly billDate?: string;
  readonly periodTo?: string;
}

/** Where a bill document stands in the case. */
export interface Placement {
  readonly role: BillRole;
  readonly checked: boolean;
  readonly inCaseTotal: boolean;
}

/** The latest of some bills: by bill date, else period end, else the later in intake order. */
function latest(indexes: readonly number[], bills: readonly BillForPlacement[]): number {
  const dateOf = (i: number) => bills[i].billDate ?? bills[i].periodTo ?? "";
  return indexes.reduce((best, i) => (dateOf(i) >= dateOf(best) ? i : best));
}

/**
 * Chooses the one primary bill in a fixed order (BR3.4): a final bill whatever the stage answer,
 * else the latest interim bill, else none. Interim bills beside a final bill are reference-only:
 * unchecked and out of the case total, also when no stage was given (R-14); beside a primary
 * interim bill the other interim bills are unchecked too (nothing carries over, FR4.10).
 * Pharmacy and other bills are checked in every stage. A second final bill is kept as another
 * bill. `billStageMismatch` is set when the stage answer does not fit the bills (BR3.5); it never
 * changes the choice, and an absent stage is never a mismatch (R-14).
 */
export function placeBills(
  bills: readonly BillForPlacement[],
  billStage: BillStage | undefined,
): { placements: Placement[]; primaryIndex?: number; billStageMismatch: boolean } {
  const finals = bills.flatMap((b, i) => (b.documentType === "final-bill" ? [i] : []));
  const interims = bills.flatMap((b, i) => (b.role === "interim-hospital" ? [i] : []));
  const primaryIndex =
    finals.length > 0
      ? latest(finals, bills)
      : interims.length > 0
        ? latest(interims, bills)
        : undefined;
  const placements = bills.map((bill, i): Placement => {
    if (i === primaryIndex) return { role: "primary-hospital", checked: true, inCaseTotal: true };
    if (bill.role === "interim-hospital") {
      return { role: "interim-hospital", checked: false, inCaseTotal: false };
    }
    if (bill.role === "primary-hospital") {
      return { role: "other-bill", checked: true, inCaseTotal: true };
    }
    return { role: bill.role, checked: true, inCaseTotal: true };
  });
  const hasFinal = finals.length > 0;
  const billStageMismatch =
    billStage === "still-in-hospital"
      ? hasFinal
      : billStage === "at-discharge" || billStage === "already-paid"
        ? !hasFinal
        : false;
  return { placements, ...(primaryIndex !== undefined ? { primaryIndex } : {}), billStageMismatch };
}

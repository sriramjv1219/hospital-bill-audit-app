import "@/units/findings-report/boundary";
import type { ReferenceSource } from "@/units/findings-report/build/types";

/*
 * What each check is, for routing and money (entities.md CheckProfile `priceBreach` and
 * `medicalNecessity`; BR3.1, BR6.2, BR10.4). Kept apart from the wording so a wording change never
 * moves a finding's route, and these files sit in the classing digest (cicd-pipeline section 2).
 * The medical-necessity list is a proposal for the founder to confirm through the rule library.
 */

/** The price checks: MRP, NPPA ceiling and device cap. They turn on the NPPA pointer (BR10.4). */
export const PRICE_BREACH_CHECKS: ReadonlySet<string> = new Set([
  "chk_rx-01",
  "chk_rx-02",
  "chk_con-04",
  "chk_imp-02",
]);

/**
 * The documents only the family holds, so the route is "You can sort this out" (BR6.5). Kept here,
 * in the digest, because it moves a finding's route (code review R-02); the wording re-exports it.
 */
export const FAMILY_DOCUMENTS: readonly string[] = ["payment-receipt"];

/** Checks about whether an item was needed: Complex when the rule data says so (BR6.2). */
export const MEDICAL_NECESSITY_CHECKS: ReadonlySet<string> = new Set(["chk_cln-01", "chk_con-03"]);

/**
 * Checks about the bill's own totals, whose money may sit on no line: their unallocated
 * difference is expected (BR3.1, BR5.3).
 */
export const TOTALS_CHECKS: ReadonlySet<string> = new Set([
  "chk_cal-02",
  "chk_cal-03",
  "chk_cal-04",
  "chk_cal-06",
  "chk_cal-07",
]);

/**
 * Checks that must cite a reference list (a price or a package); a result of one of these with no
 * reference is withheld (BR1.2, S19).
 */
export const REFERENCE_REQUIRED_CHECKS: ReadonlySet<string> = new Set([
  "chk_rx-01",
  "chk_rx-02",
  "chk_con-04",
  "chk_imp-02",
  "chk_pkg-01",
]);

/** The reference a check cites when it needs no reference list: the bill's arithmetic or a document. */
export function defaultReferenceSource(checkId: string): ReferenceSource {
  return checkId.startsWith("chk_doc-") || checkId === "chk_cln-01"
    ? "hospital-document"
    : "bill-arithmetic";
}

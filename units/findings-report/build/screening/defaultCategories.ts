import "@/units/findings-report/boundary";
import type { Category } from "@/contracts/server/vocabulary/vocabulary";

/*
 * Each check's default category (BR2.6; entities.md CheckProfile `defaultCategory`): the category
 * a finding takes when none of its lines carries money, such as a finding about the bill as a
 * whole. It moves a finding's category and so its route (BR6.2), which the accuracy runner scores,
 * so it is rules code inside the check-logic digest (NFR16.1), not wording (founder decision 1 of
 * plan Step 29). The check profiles read their `defaultCategory` from here, so a wording-only
 * profile edit is not a rules change. One entry per bill-analysis check ID.
 */
export const DEFAULT_CATEGORIES: Readonly<Record<string, Category>> = {
  // calculation
  "chk_cal-01": "Other",
  "chk_cal-02": "Other",
  "chk_cal-03": "Other",
  "chk_cal-04": "Discounts/Adjustments",
  "chk_cal-06": "Administrative & Registration",
  "chk_cal-07": "Administrative & Registration",
  // duplicates
  "chk_dup-01": "Other",
  "chk_dup-03": "Laboratory",
  "chk_dup-04": "Professional Fees",
  "chk_dup-05": "Package",
  "chk_dup-06": "Pharmacy (drugs)",
  "chk_dup-07": "Administrative & Registration",
  // length of stay and room
  "chk_los-01": "Room & Boarding",
  "chk_los-03": "Other",
  "chk_rm-02": "Room & Boarding",
  // prices
  "chk_rx-01": "Pharmacy (drugs)",
  "chk_rx-02": "Pharmacy (drugs)",
  "chk_rx-03": "Pharmacy (drugs)",
  "chk_con-03": "Medical Consumables",
  "chk_con-04": "Medical Consumables",
  "chk_imp-02": "Implants & Devices",
  // packages
  "chk_pkg-01": "Package",
  "chk_pkg-02": "Package",
  "chk_pkg-03": "Package",
  // documents
  "chk_doc-01": "Administrative & Registration",
  "chk_doc-02": "Administrative & Registration",
  "chk_doc-03": "Administrative & Registration",
  "chk_doc-04": "Administrative & Registration",
  "chk_doc-05": "Implants & Devices",
  "chk_doc-06": "Pharmacy (drugs)",
  "chk_doc-07": "Administrative & Registration",
  "chk_doc-08": "Administrative & Registration",
  // clinical fit
  "chk_cln-01": "Other",
};

/** The check's default category, or `undefined` for a check this unit does not know. */
export function defaultCategoryOf(checkId: string): Category | undefined {
  return Object.prototype.hasOwnProperty.call(DEFAULT_CATEGORIES, checkId)
    ? DEFAULT_CATEGORIES[checkId]
    : undefined;
}

import { z } from "zod";

/*
 * The browser-safe part of the shared vocabulary (change note CN-IU6; internal-ui security-design
 * section 16). It moved here from `contracts/server/vocabulary/vocabulary.ts` with no change of
 * meaning, so the internal pages build their edit forms and CSV templates from the same lists the
 * server checks against. No `server-only` import: this file is loaded in the browser too. The old
 * file re-exports every name, so every existing import keeps working.
 *
 * This file defines `CATEGORIES`, whose order breaks ties between categories, so it is listed in
 * the check-logic digest (`scripts/lib/logic-digest.mjs`, NFR Design R-12).
 */

/** The 21 standard categories, in the PRD's order (DP-17; FR6.7; entities.md Category). */
export const CATEGORIES = [
  "Room & Boarding",
  "ICU/HDU",
  "Nursing",
  "Professional Fees",
  "OT & Procedure",
  "Anaesthesia",
  "Pharmacy (drugs)",
  "Medical Consumables",
  "Implants & Devices",
  "Laboratory",
  "Radiology & Imaging",
  "Other Diagnostics",
  "Blood & Blood Products",
  "Physiotherapy & Allied",
  "Diet & Nutrition",
  "Package",
  "Administrative & Registration",
  "Non-medical/Personal",
  "Taxes",
  "Discounts/Adjustments",
  "Other",
] as const;
/** One of the 21 standard categories (BR4.6). */
export const Category = z.enum(CATEGORIES);
/** A standard category. */
export type Category = z.output<typeof Category>;

/** The device kinds an implant line may carry (entities.md ImplantDetails). */
export const DEVICE_KINDS = ["coronary-stent", "knee-implant", "other-implant"] as const;

/** The professional-fee types (BR4.10). */
export const FEE_TYPES = [
  "surgeon",
  "assistant-surgeon",
  "anaesthetist",
  "consultant-visit",
  "specialist-referral",
  "other-fee",
] as const;
/** A professional-fee type. */
export type FeeType = (typeof FEE_TYPES)[number];

/** The kinds of standard-catalogue entry (rules-access entities.md CatalogueEntry). */
export const CATALOGUE_KINDS = [
  "drug",
  "consumable",
  "implant",
  "fee",
  "room",
  "service",
  "investigation",
  "administrative",
  "other",
] as const;
/** A catalogue entry kind. */
export type CatalogueKind = (typeof CATALOGUE_KINDS)[number];

/** The reference lists the library stores (rules-access entities.md ReferenceItem.list). */
export const REFERENCE_LISTS = [
  "nppa-ceiling",
  "nppa-device-cap",
  "gst-rate",
  "irdai-list-ii",
  "irdai-list-iii",
  "irdai-list-iv",
  "grievance-timeline",
  "item-profile-restriction",
  "typical-consumable-quantity",
  "abbreviation",
  "keyword-rule",
  "analysis-setting",
  // Change note CN-31 (feedback-insights CN-FI8): the known procedure and diagnosis terms the
  // consented extract matches against (feedback-insights BR5.14), built from public sources (D22).
  "procedure-term",
  "diagnosis-term",
] as const;
/** A stored reference list name. */
export type ReferenceListName = (typeof REFERENCE_LISTS)[number];

/**
 * The six escalation-ladder steps, in ladder order (change note CN-21; findings-report BR13.1,
 * R-26). `GrievanceTimeline.step` and the report's ladder use the same keys; an insurer, TPA or HR
 * step is never one of them (AC4.9.3).
 */
export const GRIEVANCE_STEP_KEYS = [
  "billing-desk",
  "patient-relations",
  "medical-superintendent",
  "state-authority",
  "nppa",
  "consumer-commission",
] as const;
/** One of the six escalation-ladder step keys. */
export const GrievanceStepKey = z.enum(GRIEVANCE_STEP_KEYS);
/** An escalation-ladder step key. */
export type GrievanceStepKey = z.output<typeof GrievanceStepKey>;

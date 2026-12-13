import "server-only";
import { z } from "zod";

/*
 * The shared vocabulary both bill-analysis and rules-access agree on (rules-access functional
 * design entities.md SharedVocabulary; change note CN-13). It moved here from bill-analysis with no
 * change of meaning, so rules-access validates against the same lists the reader uses and
 * bill-analysis imports them from the contracts unit.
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

/** What a drug line is (entities.md DrugIdentity; BR4.7). */
export const DrugIdentity = z.strictObject({
  genericName: z.string().min(1).max(200),
  strength: z.string().min(1).max(100).optional(),
  dosageForm: z.string().min(1).max(100).optional(),
  brand: z.string().min(1).max(200).optional(),
  packSize: z.number().positive().max(100_000).optional(),
  ceilingKey: z.string().min(1).max(64).optional(),
});
/** A drug identity. */
export type DrugIdentity = z.output<typeof DrugIdentity>;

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

/** The list names a snapshot's `referenceDataVersions` is keyed by (rules.md BR5.4). */
export const SNAPSHOT_LIST_NAMES = [
  "nppa-ceiling",
  "nppa-device-cap",
  "gst-rate",
  "irdai-lists",
  "grievance-timeline",
  "item-profile-restriction",
  "typical-consumable-quantity",
  "abbreviation",
  "keyword-rule",
  "analysis-setting",
  "catalogue",
] as const;
/** A snapshot list name. */
export type SnapshotListName = (typeof SNAPSHOT_LIST_NAMES)[number];

/** The staff roles (FR15.2). */
export const STAFF_ROLES = ["ops", "domain-admin", "support"] as const;

/** The fixed access-log actions (rules-access entities.md AccessLogEntry.action; BR11.5). */
export const ACCESS_LOG_ACTIONS = [
  "read",
  "write",
  "list",
  "export",
  "sign-in",
  "sign-in-refused",
  "sign-out",
  "account-added",
  "roles-changed",
  "account-deactivated",
  "account-activated",
  "subject-replaced",
  "role-denied",
] as const;
/** An access-log action. */
export type AccessLogAction = (typeof ACCESS_LOG_ACTIONS)[number];

/** The fixed access-log target types (rules-access entities.md AccessLogEntry.targetType). */
export const ACCESS_LOG_TARGET_TYPES = [
  "test-bill",
  "label",
  "reconciliation",
  "answer-key",
  "accuracy-run",
  "withdrawal",
  "staff-account",
  "staff-session",
  "rule-snapshot",
  "access-log",
  "other",
] as const;
/** An access-log target type. */
export type AccessLogTargetType = (typeof ACCESS_LOG_TARGET_TYPES)[number];

/**
 * Where an access-log entry came from (change note CN-15; rules-access security-design section 2):
 * the internal tools on the web, or a builder command run on the builder's own machine.
 */
export const ACCESS_LOG_CHANNELS = ["web", "command"] as const;
/** An access-log channel. */
export type AccessLogChannel = (typeof ACCESS_LOG_CHANNELS)[number];

/**
 * The fixed markers an access-log entry may carry (change note CN-16; rules-access security-design
 * section 10): `anonymised` on the `account-deactivated` entry written when a deactivated account's
 * display name and identity subject are replaced (NFR8.3). A marker is a fixed word, never free text.
 */
export const ACCESS_LOG_MARKERS = ["anonymised"] as const;
/** An access-log marker. */
export type AccessLogMarker = (typeof ACCESS_LOG_MARKERS)[number];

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

import "server-only";
import { z } from "zod";

/*
 * The shared vocabulary both bill-analysis and rules-access agree on (rules-access functional
 * design entities.md SharedVocabulary; change note CN-13). It moved here from bill-analysis with no
 * change of meaning, so rules-access validates against the same lists the reader uses and
 * bill-analysis imports them from the contracts unit.
 */

export {
  CATEGORIES,
  Category,
  DEVICE_KINDS,
  FEE_TYPES,
  type FeeType,
  CATALOGUE_KINDS,
  type CatalogueKind,
  REFERENCE_LISTS,
  type ReferenceListName,
  GRIEVANCE_STEP_KEYS,
  GrievanceStepKey,
} from "@/contracts/shared/library/vocabulary";

/*
 * The categories, kinds, fee types, reference lists and ladder step keys moved to the browser-safe
 * `contracts/shared/library/vocabulary.ts` (change note CN-IU6) and are re-exported above, so every
 * importer keeps importing them from here, unchanged.
 */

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

/*
 * The access-log actions and target types moved to `accessLog.ts` (test-set-quality code-generation
 * Q6 A), outside the check-logic digest, so a later addition to either list never changes the digest.
 * Every importer keeps importing them from here, unchanged.
 */
export {
  ACCESS_LOG_ACTIONS,
  ACCESS_LOG_TARGET_TYPES,
  type AccessLogAction,
  type AccessLogTargetType,
} from "@/contracts/server/vocabulary/accessLog";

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

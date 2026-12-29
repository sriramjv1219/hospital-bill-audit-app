import "server-only";
import { z } from "zod";
import {
  BetaReferenceCode,
  calendarDate,
  ids,
  MAX_BETA_REFERENCE_CODES,
  sha256Hex,
  versionLabel,
} from "@/contracts/server/schemas/primitives";
import { BillStage, DocumentType } from "@/contracts/server/schemas/shapes";
import { STAFF_ROLES } from "@/contracts/server/vocabulary/vocabulary";
import {
  PlanChoice,
  RATINGS,
  RatingReason,
  reasonFitsRating,
} from "@/contracts/server/vocabulary/feedback";

/*
 * Request bodies for the C1 family routes and the C2 internal routes that take a body
 * (contract-summary.md). Every body is a strict object: an unknown field is refused with
 * VALIDATION_FAILED (NFR7.2).
 */

/** Who the user is to the patient (C1 Relationship). */
export const Relationship = z.enum([
  "self",
  "spouse",
  "parent",
  "child",
  "other-family",
  "authorised-representative",
  "professional",
]);

/**
 * `POST /api/session` (session-privacy CN-SP11): an empty object or no body; `replaceExisting` true
 * for "Start a new check", which discards the cookie's session first.
 */
export const StartSessionBody = z.strictObject({ replaceExisting: z.boolean().optional() });

/**
 * `POST /api/consent` (FR1.2, FR1.3, FR1.11; session-privacy CN-SP4): the notice and the processing
 * consent, with the text-catalogue version IDs of the notice and the consent wording shown. The
 * beta answer is its own route (`POST /api/beta-consent`, CN-SP7).
 */
export const ConsentBody = z.strictObject({
  noticeShown: z.boolean(),
  processingConsent: z.boolean(),
  noticeVersion: versionLabel,
  consentWordingVersion: versionLabel,
});

/**
 * The one declaration an uploader makes for an adult patient (session-privacy Q1 A; BR3.5): the
 * patient agrees, the patient cannot decide and the uploader has authority, or the patient has
 * passed away and the uploader has authority to act.
 */
export const AdultDeclaration = z.enum([
  "patient-agrees",
  "patient-cannot-decide",
  "patient-has-passed-away",
]);

/**
 * `POST /api/declaration` (FR1.5 to FR1.7; session-privacy CN-SP3): the relationship, the
 * authorisation to share and, for anyone but the patient, the age answer with either the guardian
 * declaration (under 18) or exactly one adult declaration (18 or over). A field of another path is
 * refused by session-privacy with VALIDATION_FAILED (BR3.2).
 */
export const DeclarationBody = z.strictObject({
  relationship: Relationship,
  authorisedToShare: z.boolean(),
  patientIsMinor: z.boolean().optional(),
  guardianDeclared: z.boolean().optional(),
  adultDeclaration: AdultDeclaration.optional(),
});

/** `POST /api/beta-consent` (session-privacy CN-SP7): agree or decline, with the beta text's version ID. */
export const BetaConsentBody = z.strictObject({
  agree: z.boolean(),
  betaTextVersion: versionLabel,
});

/** `POST /api/storage-consent` (FR1.4). */
export const StorageConsentBody = z.strictObject({ keep: z.boolean() });

/** `PUT /api/case/bill-stage` (US2.11). */
export const BillStageBody = z.strictObject({ billStage: BillStage });

/**
 * `POST /api/beta/reference-codes/shown`: the closed-beta reference codes family-ui showed
 * (document-intake W14, BR8.5; CN-DI2). Only these are cleared.
 */
export const BetaCodesShownBody = z.strictObject({
  referenceCodes: z.array(BetaReferenceCode).min(1).max(MAX_BETA_REFERENCE_CODES),
});

/**
 * `POST /api/uploads`: announce a file. `sizeBytes` has no schema maximum; over
 * 25,000,000 bytes gives LIMIT_FILE_SIZE from document-intake (D-CD16).
 */
export const AnnounceUploadBody = z.strictObject({
  fileName: z.string().min(1).max(255),
  sizeBytes: z.int().min(1),
  sha256: sha256Hex,
  mediaType: z
    .string()
    .min(3)
    .max(100)
    .regex(/^[a-z0-9.+-]+\/[a-z0-9.+-]+$/),
  /** Photos of one camera run or picker choice share it (document-intake BR4.1, CN-DI2). */
  groupingKey: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/),
  /** Set when the file replaces one page (document-intake BR7.4, CN-DI2). */
  replacesPageId: ids.PageId.optional(),
});

/** `POST /api/uploads/{fileId}/password` (FR4.9): used once, never stored or logged. */
export const PasswordBody = z.strictObject({ password: z.string().min(1).max(1024) });

/**
 * `PUT /api/uploads/{fileId}/type` (FR4.5; document-intake BR6.1, BR6.4, CN-DI2): a type from the
 * fixed list and, optionally, where it applies (`document` by default for a photo, `file` for a
 * PDF).
 */
export const DocumentTypeBody = z.strictObject({
  documentType: DocumentType,
  scope: z.enum(["document", "file"]).optional(),
});

/** `PUT /api/case`: only the fields the user confirms or corrects (C1 CaseConfirmation). */
export const CaseConfirmationBody = z.strictObject({
  hospitalName: z.string().min(1).max(200).optional(),
  hospitalCity: z.string().min(1).max(100).optional(),
  admissionDate: calendarDate.optional(),
  dischargeDate: calendarDate.optional(),
  treatmentType: z.enum(["planned", "emergency"]).optional(),
  paymentMode: z.enum(["cashless", "reimbursement", "self-pay"]).optional(),
  insurerOrTpa: z.string().min(1).max(200).optional(),
  billStage: BillStage.optional(),
});

/**
 * `PATCH /api/lines/{lineId}` (C1 LineCorrection). Money values are whole paise in a decimal
 * string ("184000" is Rs 1,840; CN-FU6); `mrp` can be confirmed or corrected too (CN-FU8).
 */
export const LineCorrectionBody = z.strictObject({
  field: z.enum([
    "description",
    "serviceDate",
    "quantity",
    "unitRate",
    "grossAmount",
    "discount",
    "tax",
    "netAmount",
    "mrp",
    "category",
  ]),
  newValue: z.string().min(1).max(500),
});

/** `PUT /api/findings/{findingId}/mark` (FR11.1). */
export const MarkBody = z.strictObject({ mark: z.enum(["will-ask", "not-pursuing"]) });

/**
 * The fields of a rating (FR12.1; change note CN-27): one of the three ratings and an optional
 * RatingReason code. Without the reason check, so operation inputs can extend it.
 */
export const RatingBodyFields = z.strictObject({
  rating: z.enum(RATINGS),
  fixedReason: RatingReason.optional(),
});

/** The reason check of a rating (BR1.3): no reason with `helpful`, a reason of the rating only. */
export const RATING_REASON_CHECK: { message: string; path: PropertyKey[] } = {
  message: "the reason does not belong to the rating",
  path: ["fixedReason"],
};

/**
 * `PUT /api/findings/{findingId}/rating` (FR12.1; CN-27): a reason with `helpful`, or a reason of
 * another rating, is refused with VALIDATION_FAILED (feedback-insights BR1.3).
 */
export const RatingBody = RatingBodyFields.refine(reasonFitsRating, RATING_REASON_CHECK);

/** `PUT /api/plan` (FR12.2): one of the five PlanChoice codes (change note CN-27; BR2.1). */
export const PlanBody = z.strictObject({ answer: PlanChoice });

// ---------- C2 internal routes ----------

/**
 * `PUT /internal/api/rules/checks/{checkId}/state` ("switch now", CN-16; BR4.5, BR4.6): live is
 * refused here (ADR-006), and the typed reason is required.
 */
export const CheckStateBody = z.strictObject({
  state: z.enum(["shadow", "off"]),
  reason: z.string().min(1).max(300),
});

// ---------- C2 rule changes (change note CN-16, rules-access Bolt 13) ----------

/** What a change edits: a check, a reference item, a catalogue entry or the labelling settings. */
export const EditTargetType = z.enum([
  "check",
  "reference-item",
  "catalogue-entry",
  "labelling-settings",
]);
/** One edit inside a change set (rules-access entities.md ItemEdit). */
export const ItemEditInput = z.strictObject({
  targetType: EditTargetType,
  targetKey: z.string().min(1).max(200),
  operation: z.enum(["add", "replace", "end"]),
  beforeRevision: z.int().min(1).optional(),
  after: z.record(z.string(), z.unknown()).optional(),
  endOn: calendarDate.optional(),
});
/**
 * The most edits one change set sent through a C2 route may hold: the most the web approval takes
 * (rules-access BR2.1). A larger set goes through the builder's large-import command.
 */
export const MAX_ROUTE_EDITS = 2000;

const changeSetFields = {
  why: z.string().min(1).max(1000),
  source: z.string().min(1).max(500),
};

/**
 * The body of the C2 routes that propose a change to one kind of item (`/rules/reference-items`,
 * `/rules/catalogue-entries`, `/rules/labelling-settings`; FR14.2, BR2.1): every edit names that kind.
 */
export function changeSetBodyFor(targetType: z.infer<typeof EditTargetType>) {
  return z.strictObject({
    edits: z
      .array(ItemEditInput.extend({ targetType: z.literal(targetType) }))
      .min(1)
      .max(MAX_ROUTE_EDITS),
    ...changeSetFields,
  });
}

/** `POST /internal/api/rules/changes`: a change set of any item kinds, an edit or an import (BR2.1). */
export const ProposeChangeBody = z.strictObject({
  edits: z.array(ItemEditInput).min(1).max(MAX_ROUTE_EDITS),
  ...changeSetFields,
  kind: z.enum(["edit", "import"]).optional(),
});

/** `POST /internal/api/rules/changes/{changeId}/approve`: the reason is required for self-approval (BR3.3). */
export const ApproveChangeBody = z.strictObject({
  selfApprovalReason: z.string().min(1).max(300).optional(),
});

/** `POST /internal/api/promotions` (FR16.12). */
export const PromotionBody = z.strictObject({
  checkId: ids.CheckId,
  accuracyRunId: ids.AccuracyRunId,
});

// ---------- C2 staff accounts (change note CN-15, rules-access Bolt 12) ----------
// The caller's staff ID and session come from the `hbc_staff` cookie, never from the body. A staff ID
// is never a URL path segment (its kind is not `inUrlPath`), so the account routes name the account in
// the body.

/** A staff role (FR15.2). */
const StaffRoleBody = z.enum(STAFF_ROLES);
/** One to three roles, each at most once (BR9.5). */
const RolesBody = z
  .array(StaffRoleBody)
  .min(1)
  .max(3)
  .refine((roles) => new Set(roles).size === roles.length, { message: "a role is listed twice" });

/** `POST /internal/api/accounts` (BR9.4, BR9.5). */
export const AddAccountBody = z.strictObject({
  displayName: z.string().min(1).max(100),
  issuer: z.string().min(1).max(256),
  subject: z.string().min(1).max(256),
  roles: RolesBody,
});

/** `PUT /internal/api/accounts/roles` (BR9.4, BR9.5, BR9.7). */
export const SetRolesBody = z.strictObject({ accountId: ids.StaffId, roles: RolesBody });

/** `POST /internal/api/accounts/deactivate` and `/accounts/activate` (BR9.4, BR9.6, BR9.7). */
export const AccountRefBody = z.strictObject({ accountId: ids.StaffId });

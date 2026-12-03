import "server-only";
import { z } from "zod";
import { calendarDate, ids, sha256Hex } from "@/contracts/server/schemas/primitives";
import { BillStage } from "@/contracts/server/schemas/shapes";
import { STAFF_ROLES } from "@/contracts/server/vocabulary/vocabulary";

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

/** `POST /api/session`: no fields; an empty object or no body. */
export const StartSessionBody = z.strictObject({});

/** `POST /api/consent` (FR1.2, FR1.3, FR1.11). */
export const ConsentBody = z.strictObject({
  noticeShown: z.boolean(),
  processingConsent: z.boolean(),
  betaConsent: z.boolean().optional(),
});

/** `POST /api/declaration` (FR1.5 to FR1.7). */
export const DeclarationBody = z.strictObject({
  relationship: Relationship,
  authorisedToShare: z.boolean(),
  patientIsMinor: z.boolean().optional(),
  guardianDeclared: z.boolean().optional(),
  adultConsentOrAuthorityDeclared: z.boolean().optional(),
  patientDeceased: z.boolean().optional(),
});

/** `POST /api/storage-consent` (FR1.4). */
export const StorageConsentBody = z.strictObject({ keep: z.boolean() });

/** `PUT /api/case/bill-stage` (US2.11). */
export const BillStageBody = z.strictObject({ billStage: BillStage });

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
});

/** `POST /api/uploads/{fileId}/password` (FR4.9): used once, never stored or logged. */
export const PasswordBody = z.strictObject({ password: z.string().min(1).max(1024) });

/** `PUT /api/uploads/{fileId}/type` (FR4.5). */
export const DocumentTypeBody = z.strictObject({ documentType: z.string().min(1).max(64) });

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

/** `PATCH /api/lines/{lineId}` (C1 LineCorrection). */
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
    "category",
  ]),
  newValue: z.string().min(1).max(500),
});

/** `PUT /api/findings/{findingId}/mark` (FR11.1). */
export const MarkBody = z.strictObject({ mark: z.enum(["will-ask", "not-pursuing"]) });

/** `PUT /api/findings/{findingId}/rating` (FR12.1). */
export const RatingBody = z.strictObject({
  rating: z.enum(["helpful", "not-helpful", "wrong"]),
  fixedReason: z.string().min(1).max(64).optional(),
});

/** `PUT /api/plan` (FR12.2); the fixed choices are set in feedback-insights' design. */
export const PlanBody = z.strictObject({ answer: z.string().min(1).max(64) });

// ---------- C2 internal routes ----------

/** `PUT /internal/api/rules/checks/{checkId}/state`: live is refused here (ADR-006). */
export const CheckStateBody = z.strictObject({ state: z.enum(["shadow", "off"]) });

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

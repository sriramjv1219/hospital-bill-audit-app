import "server-only";
import { z } from "zod";
import {
  calendarDate,
  ids,
  instant,
  sha256Hex,
  versionLabel,
} from "@/contracts/server/schemas/primitives";
import {
  ReferenceCode,
  SettlementInput,
  TestBillCoverage,
} from "@/contracts/server/schemas/operations";
import {
  BILL_FEATURES,
  CELL_FIELD_PATTERN,
  CELL_TEXT_MAX,
  DELETION_EVENT_KINDS,
  TEST_BILL_SOURCES,
  TEST_BILL_STATES,
} from "@/contracts/server/vocabulary/testSet";

/*
 * The stored records of the test set (functional-design entities.md; security-design section 14;
 * code-generation Step 5). Strict zod schemas: the in-memory and PostgreSQL stores both hand out
 * exactly these shapes, and a row that does not match is a store fault, never passed on. None of
 * them holds a session ID, a beta consent ID, a name, a phone number or an address (BR3.1, BR3.3).
 */

/** A record ID of a kind with no contracts ID kind: a fixed prefix plus 22 random characters. */
const recordId = (prefix: string) => z.string().regex(new RegExp(`^${prefix}[A-Za-z0-9_-]{22}$`));

/** A test bill (entities.md TestBill). */
export const TestBillRecord = z.strictObject({
  testBillId: ids.TestBillId,
  source: z.enum(TEST_BILL_SOURCES),
  state: z.enum(TEST_BILL_STATES),
  contributorConsentId: ids.ContributorConsentId.optional(),
  coverage: TestBillCoverage,
  registeredBy: ids.StaffId.optional(),
  registeredAt: instant,
  redactedBy: ids.StaffId.optional(),
  identifierCheckedBy: ids.StaffId.optional(),
  identifierCheckedAt: instant.optional(),
  withdrawnAt: instant.optional(),
});
/** A test bill. */
export type TestBillRecord = z.output<typeof TestBillRecord>;

/** A contributor's consent (entities.md ContributorConsent): no contact details, no form scan. */
export const ConsentRecord = z.strictObject({
  contributorConsentId: ids.ContributorConsentId,
  consentKind: z.enum(["personal-network-written", "beta"]),
  referenceCode: ReferenceCode,
  givenOn: calendarDate,
  collectedBy: ids.StaffId,
  withdrawnAt: instant.optional(),
});
/** A contributor consent. */
export type ConsentRecord = z.output<typeof ConsentRecord>;

/** A synthetic bill's answer-key link (entities.md AnswerKey): the fingerprint only. */
export const AnswerKeyRecord = z.strictObject({
  testBillId: ids.TestBillId,
  fingerprint: sha256Hex,
  generatorVersion: versionLabel,
});
/** An answer-key link. */
export type AnswerKeyRecord = z.output<typeof AnswerKeyRecord>;

/** The origins a residency decision may have (NFR7.12): staff, or the test set-up code. */
export const DECISION_ORIGINS = ["staff", "test-setup"] as const;

/** The founder's residency decision (entities.md ResidencyDecision; BR10). */
export const ResidencyDecisionRecord = z.strictObject({
  decisionId: recordId("rsd_"),
  decidedOn: calendarDate,
  summary: z.string().min(1).max(500),
  whereRecorded: z.string().min(1).max(500),
  recordedBy: ids.StaffId,
  recordedAt: instant,
  origin: z.enum(DECISION_ORIGINS),
  withdrawnBy: ids.StaffId.optional(),
  withdrawnAt: instant.optional(),
});
/** A residency decision. */
export type ResidencyDecisionRecord = z.output<typeof ResidencyDecisionRecord>;

/** The kinds of bill file (entities.md BillFile). */
export const BILL_FILE_KINDS = ["redacted", "quarantined-original"] as const;
/** The stored file formats: redacted pages are PDF or PNG; an original may also be JPEG. */
export const FILE_FORMATS = ["pdf", "png", "jpeg"] as const;
/** A stored file format. */
export type FileFormat = (typeof FILE_FORMATS)[number];

/** One page file of a test bill (entities.md BillFile; security-design section 14). */
export const BillFileRecord = z.strictObject({
  testBillId: ids.TestBillId,
  kind: z.enum(BILL_FILE_KINDS),
  pageNumber: z.int().min(1).max(1000),
  fileFormat: z.enum(FILE_FORMATS),
  sha256: sha256Hex,
  sizeBytes: z.int().min(1).max(25_000_000),
  storedAt: instant,
  deleteBy: instant.optional(),
  /** Pages of a PDF original (1 for a redacted page, an image or a one-page PDF). */
  pageCount: z.int().min(1).max(60),
  pagesRendered: z.int().min(0).max(60),
  renderClaimedAt: instant.optional(),
  renderAttempts: z.int().min(0).max(1000),
});
/** A bill file. */
export type BillFileRecord = z.output<typeof BillFileRecord>;

/** The states of an upload session (CN-TQ1). */
export const UPLOAD_STATES = ["open", "completed", "abandoned", "withdrawn"] as const;

/** One redacted-page upload in 4 MiB chunks (security-design section 14 UploadSession; CN-TQ1). */
export const UploadSessionRecord = z.strictObject({
  uploadId: ids.UploadId,
  testBillId: ids.TestBillId,
  pageNumber: z.int().min(1).max(60),
  format: z.enum(["pdf", "png"]),
  totalBytes: z.int().min(1).max(25_000_000),
  chunkCount: z.int().min(1).max(6),
  /** The length of each received chunk, by chunk number. */
  chunks: z.record(z.string().regex(/^[1-6]$/), z.int().min(1).max(4_194_304)),
  state: z.enum(UPLOAD_STATES),
  createdBy: ids.StaffId,
  createdAt: instant,
  expiresAt: instant,
  closedAt: instant.optional(),
});
/** An upload session. */
export type UploadSessionRecord = z.output<typeof UploadSessionRecord>;

/** One stored page line (entities.md PageLine): its unit-set line ID, cells and features. */
export const StoredPageLine = z.strictObject({
  lineId: ids.LineId,
  cells: z
    .array(
      z.strictObject({
        field: z.string().regex(CELL_FIELD_PATTERN),
        text: z.string().max(CELL_TEXT_MAX),
      }),
    )
    .max(64),
  features: z.array(z.enum(BILL_FEATURES)).max(16),
});
/** One stored page of lines. */
export const StoredPageLines = z.strictObject({
  pageNumber: z.int().min(1).max(1000),
  lines: z.array(StoredPageLine).max(2000),
});
/** Stored page lines. */
export type StoredPageLines = z.output<typeof StoredPageLines>;

/** One stored issue label (entities.md IssueLabel): by unit-set line IDs. */
export const StoredIssueLabel = z.strictObject({
  checkId: ids.CheckId,
  lineIds: z.array(ids.LineId).max(20_000),
});
/** A stored issue label. */
export type StoredIssueLabel = z.output<typeof StoredIssueLabel>;

/** One labeller's label (entities.md Label). */
export const LabelRecord = z.strictObject({
  labelId: recordId("lbl_"),
  testBillId: ids.TestBillId,
  labeller: ids.StaffId,
  labelledBill: z.record(z.string(), z.unknown()),
  pageLines: z.array(StoredPageLines).min(1).max(1000),
  issueLabels: z.array(StoredIssueLabel).max(64),
  submittedAt: instant,
  frozen: z.boolean(),
});
/** A label. */
export type LabelRecord = z.output<typeof LabelRecord>;

/** How the two labels became one (entities.md Reconciliation), with the reconciled label. */
export const ReconciliationRecord = z.strictObject({
  reconciliationId: recordId("rec_"),
  testBillId: ids.TestBillId,
  settlements: z.array(SettlementInput).max(50_000),
  reason: z.string().min(1).max(2000),
  reconciledBy: ids.StaffId,
  reconciledAt: instant,
});
/** A reconciliation. */
export type ReconciliationRecord = z.output<typeof ReconciliationRecord>;

/** A deletion that was recorded and is never deleted (BR2.3, BR11.6; FD review-02 R-13). */
export const DeletionEventRecord = z.strictObject({
  eventId: recordId("del_"),
  testBillId: ids.TestBillId.optional(),
  kind: z.enum(DELETION_EVENT_KINDS),
  at: instant,
});
/** A deletion event. */
export type DeletionEventRecord = z.output<typeof DeletionEventRecord>;

/** The prefixes of the record IDs this unit makes, for the store's own checks. */
export const RECORD_ID_PREFIXES = {
  decision: "rsd_",
  label: "lbl_",
  reconciliation: "rec_",
  deletionEvent: "del_",
} as const;

import "server-only";
import { z } from "zod";
import { fraction, ids, instant, paise, versionLabel } from "@/contracts/server/schemas/primitives";
import { Category } from "@/contracts/server/vocabulary/vocabulary";
import { RatingReason } from "@/contracts/server/vocabulary/feedback";

/*
 * Shared shapes from entities.md (C3, C5, C6). Each is declared once as a strict zod
 * schema; its TypeScript type is derived from it in contracts/types (TS-1, NFR7.2).
 * Unknown fields are refused at every depth.
 */

const shortText = z.string().min(1).max(200);

/** Map of reference list name to version (FR8.17). */
export const referenceDataVersions = z.record(versionLabel, versionLabel);

/** A box on a page, each side a fraction of the page size (C3 Position). */
export const Position = z.strictObject({
  page: z.int().min(1).max(1000),
  box: z.strictObject({ x: fraction, y: fraction, w: fraction, h: fraction }),
});

/** One value as printed, with its confidence (C3 ReadValue; values never converted, BR9.3). */
export const ReadValue = z.strictObject({
  field: z.string().min(1).max(64),
  text: z.string().max(2000),
  confidence: fraction,
  position: Position,
});

/** One table line as printed (C3 ReadLine). */
export const ReadLine = z.strictObject({
  cells: z.array(ReadValue).max(64),
  position: Position,
});

/** The reader-neutral result for one page (C3 PageReading). */
export const PageReading = z.strictObject({
  readerName: versionLabel,
  readerVersion: versionLabel,
  pageNumber: z.int().min(1).max(1000),
  pageOfPage: z
    .strictObject({ current: z.int().min(1).optional(), total: z.int().min(1).optional() })
    .optional(),
  legibility: fraction,
  headerFields: z.array(ReadValue).max(200),
  lineItems: z.array(ReadLine).max(2000),
  totals: z.array(ReadValue).max(200),
  dischargeSummaryFields: z.array(ReadValue).max(200),
  unreadLines: z.array(z.strictObject({ position: Position, reason: shortText })).max(2000),
  /**
   * The title printed at the top of the page, as read, at most 80 characters (CN-DI1). Used once
   * by document-intake for the type and dropped (document-intake BR1.2, BR6.3).
   */
  printedTitle: z.string().min(1).max(80).optional(),
  /** Whether the reader found anything of a hospital document on the page (CN-DI1; BR6.5). */
  contentFound: z.boolean().optional(),
});

/** A check's state and thresholds as pinned in a snapshot (C6 CheckSetting). */
export const CheckSetting = z.strictObject({
  checkId: ids.CheckId,
  state: z.enum(["live", "shadow", "off"]),
  thresholds: z.record(z.string(), z.unknown()),
});

/** Which findings count as Complex (C6 LabellingSettings). */
export const LabellingSettings = z.strictObject({
  complexCategories: z.array(z.string().min(1).max(64)),
  medicalNecessityIsComplex: z.boolean(),
  complexValueThreshold: paise("LabellingSettings.complexValueThreshold").optional(),
});

/** The pinned rule-library content for one run; immutable once published (C6, BR8.2). */
export const RuleSnapshot = z.strictObject({
  schemaVersion: z.int().min(1),
  ruleLibraryVersion: versionLabel,
  referenceDataVersions,
  checks: z.array(CheckSetting),
  referenceItems: z.record(z.string(), z.unknown()),
  catalogue: z.record(z.string(), z.unknown()),
  labellingSettings: LabellingSettings,
});

/** What session-privacy records while a session is ENDING (BR5.10). */
export const EndingProgress = z.strictObject({
  reason: z.enum(["finished", "idle", "discarded"]),
  jobCancelled: z.boolean(),
  consentedRecordStep: z.enum(["pending", "stored", "dropped", "not-needed"]),
  ownersConfirmed: z.array(z.string().min(1).max(64)),
  endingSince: instant,
});

/** What each owner keeps once deletion of a session has started (BR5.9). */
export const ClosedSessionMarker = z.strictObject({
  sessionId: ids.SessionId,
  closedAt: instant,
});

const wholeCount = z.int().min(0);
const countsByLabel = z.record(z.string().min(1).max(64), wholeCount);

/**
 * The accuracy runner's result file (C5): IDs and scores only; any unlisted field at any
 * depth is refused with `UNLISTED_FIELD` by the version-first reader (BR4.1, BR4.2, NFR16.1).
 */
export const AccuracyRunResult = z.strictObject({
  schemaVersion: z.int().min(1),
  runId: z.string().min(1).max(64),
  ranAt: instant,
  readerName: versionLabel,
  readerVersion: versionLabel,
  promptOrModelVersion: versionLabel,
  ruleLibraryVersion: versionLabel,
  referenceDataVersions,
  serviceApproved: z.boolean(),
  perBill: z.array(
    z.strictObject({
      testBillId: ids.TestBillId,
      lineAccuracy: fraction,
      format: z.enum(["pdf", "photo"]),
    }),
  ),
  lineAccuracyPdf: fraction,
  lineAccuracyPhoto: fraction,
  perCheck: z.array(
    z.strictObject({
      checkId: ids.CheckId,
      billsWithError: wholeCount,
      billsWithout: wholeCount,
      precision: fraction,
      missedIssueRate: fraction,
    }),
  ),
  coverage: z.strictObject({
    byState: countsByLabel,
    byHospitalType: countsByLabel,
    byProcedure: countsByLabel,
    byFormat: countsByLabel,
    byCaptureQuality: countsByLabel,
  }),
});

// ---------- C1 response shapes used by the skeleton ----------

/** C1 job progress, polled every 3 seconds (D-CD2). `failedPages` is an additive field. */
export const Progress = z.strictObject({
  jobState: z.enum(["queued", "running", "completed", "failed", "timed-out", "cancelled"]),
  steps: z.array(
    z.strictObject({
      step: z.enum(["read", "bill-model", "checks", "findings", "report"]),
      state: z.enum(["pending", "running", "done", "failed"]),
    }),
  ),
  reportReady: z.boolean(),
  tooLong: z.boolean(),
  firstLookReady: z.boolean(),
  /** Pages that could not be read; the page shows as failed in progress (READ_FAILED handling). */
  failedPages: wholeCount,
});

/** When the family is checking: the answer to "When are you checking?" (US2.11). */
export const BillStage = z.enum(["still-in-hospital", "at-discharge", "already-paid"]);

/**
 * The fixed list of document types (document-intake entities.md "DocumentType", change note
 * CN-DI2). The values match bill-analysis's document roles (bill-analysis BR3.3);
 * `unclassified-bill` is a hospital bill whose type is not yet known.
 */
export const DOCUMENT_TYPES = [
  "final-bill",
  "interim-bill",
  "summary-bill",
  "pharmacy-bill",
  "consumable-bill",
  "unclassified-bill",
  "implant-invoice",
  "implant-sticker",
  "estimate",
  "package-letter",
  "discharge-summary",
  "payment-receipt",
  "investigation-report",
  "not-a-hospital-document",
] as const;

/** One document type (CN-DI2). */
export const DocumentType = z.enum(DOCUMENT_TYPES);

/**
 * The item codes of the document checklist: the document types plus three combined items
 * (document-intake BR10.1, CN-DI2).
 */
export const CHECKLIST_ITEM_CODES = [
  ...DOCUMENT_TYPES,
  "itemised-bill",
  "estimate-or-package-letter",
  "implant-invoice-or-sticker",
] as const;

/** One checklist item code (BR10.1, CN-DI2). */
export const ChecklistItemCode = z.enum(CHECKLIST_ITEM_CODES);

/** The kinds of page prompt (document-intake BR7.5; CN-DI2 adds `read-failed` and `confirm-type`). */
export const PAGE_PROMPT_KINDS = [
  "missing-page",
  "duplicate-page",
  "out-of-order",
  "unreadable",
  "read-failed",
  "not-a-hospital-document",
  "confirm-type",
  "summary-bill",
] as const;

/**
 * One page prompt (document-intake W13 step 4, BR7.5; CN-DI2). Every prompt names its document.
 * Where a prompt is about one file or one page it names them too, and `pageNumber` is the page's
 * position in its document ("Page 4 of the pharmacy bill"). A missing-page prompt carries the
 * printed numbers that never arrived, and an out-of-order prompt the printed numbers in the order
 * used. No text from the file is ever carried (BR1.2).
 */
export const PagePrompt = z.strictObject({
  documentId: ids.DocumentId,
  fileId: ids.FileId.optional(),
  pageId: ids.PageId.optional(),
  pageNumber: z.int().min(1).optional(),
  prompt: z.enum(PAGE_PROMPT_KINDS),
  missingPageNumbers: z.array(z.int().min(1).max(1000)).min(1).max(1000).optional(),
  orderUsed: z.array(z.int().min(1).max(1000)).min(1).max(1000).optional(),
});

/**
 * C1 document checklist (FR4.6, FR4.7, FR4.10). Change note CN-DI2 makes `present`, `missing`
 * and `optional` item codes, adds the bill stage the checklist was built for (BR1.4), and gives
 * each page prompt its document, its page and the prompt's own numbers.
 */
export const Checklist = z.strictObject({
  billStage: BillStage.optional(),
  present: z.array(ChecklistItemCode),
  missing: z.array(ChecklistItemCode),
  optional: z.array(ChecklistItemCode),
  pagePrompts: z.array(PagePrompt),
});

/**
 * C1 first look: a count and topics only, no class label or finding amount (D-US14). Change note
 * CN-19 adds, all optional, the bill's own figures (findings-report BR7.4, R-24): its total, the
 * advances paid, the balance due and the three largest categories by amount read.
 */
export const FirstLook = z.strictObject({
  count: wholeCount,
  topics: z.array(z.string().max(64)),
  totalBilled: paise("FirstLook.totalBilled").optional(),
  advancesPaid: paise("FirstLook.advancesPaid").optional(),
  balanceDue: paise("FirstLook.balanceDue").optional(),
  largestCategories: z.array(Category).max(3).optional(),
});

/** C1 value as shown to the user, with its confidence. */
export const ConfidentValue = z.strictObject({
  value: z.string().max(2000),
  confidence: fraction,
  confirmed: z.boolean(),
});

/** A patient's age as a 10-year band such as `30-39`; the age itself is never kept (FR2.6). */
export const AgeBand = z.string().regex(/^\d{1,3}-\d{1,3}$/);

/**
 * C1 case details for confirmation (FR3.2). Owned by bill-analysis. Change note CN-8 adds, all
 * optional: `admissionTime` and `dischargeTime` (comparison values outside the confirmation gate,
 * BR3.11) and `detailsConfirmed`; `patientAgeBand` and `patientGender` are set only in the
 * consented extract (BR16.4), never in the family's case view. An empty field is left out, so
 * the screen asks the family to fill it in (AC3.1.3).
 */
export const CaseView = z.strictObject({
  hospitalName: ConfidentValue.optional(),
  hospitalCity: ConfidentValue.optional(),
  admissionDate: ConfidentValue.optional(),
  admissionTime: ConfidentValue.optional(),
  dischargeDate: ConfidentValue.optional(),
  dischargeTime: ConfidentValue.optional(),
  treatmentType: ConfidentValue.optional(),
  paymentMode: ConfidentValue.optional(),
  insurerOrTpa: ConfidentValue.optional(),
  billStage: BillStage.optional(),
  billStageMismatch: z.boolean(),
  detailsConfirmed: z.boolean().optional(),
  patientAgeBand: AgeBand.optional(),
  patientGender: z.enum(["female", "male", "other"]).optional(),
});

/**
 * C1 line as read. Owned by bill-analysis. Change note CN-8 adds, all optional: the standard
 * description and match status, the line's other values with their confidence, the line kind,
 * whether it is still to confirm and whether the family corrected it (BR16.3; AC3.5.1, AC3.5.3).
 * Amounts are in rupees with two decimals, dates as ISO calendar dates; a value that did not
 * parse is given as printed with its low confidence. Change note CN-FU8 adds `mrp` and `heldBy`,
 * which the consented extract leaves out (NFR8.7).
 */
/**
 * The fields that can hold a line to confirm (CN-FU8; family-ui Functional Design R-15): the
 * description, the date, the quantity, the money values and the MRP.
 */
export const LINE_HELD_FIELDS = [
  "description",
  "serviceDate",
  "quantity",
  "unitRate",
  "grossAmount",
  "discount",
  "tax",
  "netAmount",
  "mrp",
] as const;

/**
 * One field holding a line (CN-FU8): `needsValue` is true when the field has no value to confirm
 * (empty, not parsed or ambiguous), so the family must type one; false when the value as read can
 * simply be confirmed ("This is right").
 */
export const LineHeldField = z.strictObject({
  field: z.enum(LINE_HELD_FIELDS),
  needsValue: z.boolean(),
});

export const LineView = z.strictObject({
  lineId: ids.LineId,
  sourcePage: z.int().min(1),
  originalDescription: z.string().max(2000),
  standardDescription: z.string().max(2000).optional(),
  matchStatus: z.enum(["code", "name", "keyword", "unmatched", "family"]).optional(),
  category: z.string().min(1).max(64),
  lineKind: z.enum(["charge", "reversal", "round-off", "carry-in"]).optional(),
  serviceDate: ConfidentValue.optional(),
  quantity: ConfidentValue.optional(),
  unitRate: ConfidentValue.optional(),
  grossAmount: ConfidentValue.optional(),
  discount: ConfidentValue.optional(),
  tax: ConfidentValue.optional(),
  netAmount: ConfidentValue,
  /** The printed MRP, which can hold a line and be confirmed (CN-FU8). */
  mrp: ConfidentValue.optional(),
  confirmed: z.boolean(),
  toConfirm: z.boolean().optional(),
  correctedByUser: z.boolean().optional(),
  /** Which fields hold the line, present while it is to confirm (CN-FU8; R-15). */
  heldBy: z.array(LineHeldField).max(LINE_HELD_FIELDS.length).optional(),
});

/** C1 `GET /lines` body. Owned by bill-analysis; minimal skeleton shape. */
export const LinesView = z.strictObject({
  lines: z.array(LineView),
  unreadLines: z.array(z.strictObject({ sourcePage: z.int().min(1), reason: shortText })),
  toConfirm: z.array(ids.LineId),
});

// ---------- Provider-owned shapes, minimal for the skeleton ----------

/**
 * The result of reading one page. Owned by bill-analysis (U4). Change note CN-8 extends it
 * additively: `state` gains `unreadable` (BR1.3), and the result carries the page's legibility,
 * its printed page-of-page marker and the reader's name and version (BR1.1). Values read from
 * the page are kept by bill-analysis and never returned here.
 */
export const ExtractionResult = z.strictObject({
  extractionId: ids.ExtractionId,
  pageId: ids.PageId,
  state: z.enum(["read", "failed", "unreadable"]),
  lineCount: wholeCount,
  legibility: fraction.optional(),
  pageOfPage: z
    .strictObject({ current: z.int().min(1).optional(), total: z.int().min(1).optional() })
    .optional(),
  readerName: versionLabel.optional(),
  readerVersion: versionLabel.optional(),
  /**
   * Change note CN-DI1: the title printed at the top of page 1 of a file (page 1 only, at most 80
   * characters) and whether the page showed anything of a hospital document. A narrow exception
   * to "values read are never returned": document-intake uses the title once and drops it
   * (document-intake BR1.2, BR6.3, BR6.5). bill-analysis never stores the title.
   */
  printedTitle: z.string().min(1).max(80).optional(),
  contentFound: z.boolean().optional(),
});

/** Why a check could not run (bill-analysis entities.md CheckOutcome `reasonNotRun`; BR6.4). */
export const CHECK_REASONS_NOT_RUN = [
  "missing-document",
  "missing-data",
  "page-unreadable",
  "awaiting-confirmation",
  "no-reference-data",
  "units-not-comparable",
  "not-applicable-at-stage",
  "internal-error",
] as const;

/** The only lists a price or package result may cite as its reason (bill-analysis BR6.12). */
export const REFERENCE_LISTS = [
  "printed-mrp",
  "nppa-ceiling",
  "nppa-device-cap",
  "irdai-lists",
  "package-terms",
  "receipt",
] as const;

/** A key such as `discharge-summary` or `implant-invoice`: lower case, digits and hyphens. */
const checkKey = z
  .string()
  .min(1)
  .max(64)
  .regex(/^[a-z0-9][a-z0-9.-]*$/);
/** A reference item key such as an NPPA ceiling key or a catalogue entry ID. */
const itemKey = z
  .string()
  .min(1)
  .max(64)
  .regex(/^[A-Za-z0-9._-]+$/);
/** A fact's name, such as `daysBilled`. */
const factName = z.string().regex(/^[a-z][A-Za-z0-9]{0,39}$/);
/**
 * A fact's value: a number, a date, an instant or a key, or a comma-separated list of them;
 * never bill text (bill-analysis entities.md CheckResult `facts`; NFR17.1).
 */
const factValue = z
  .string()
  .min(1)
  .max(2000)
  .regex(/^[A-Za-z0-9._:,+-]+$/);

/** The line a result is about, with its page and position (bill-analysis entities.md LineRef). */
export const LineRef = z.strictObject({
  lineId: ids.LineId,
  billDocumentId: ids.BillDocumentId,
  page: z.int().min(1).max(1000),
  position: Position,
});

/**
 * The reference behind a price or package result (bill-analysis entities.md ReferenceUsed).
 * `version` is the snapshot's reference-data version, or `as-printed` for printed MRP and the
 * hospital's own documents.
 */
export const ReferenceUsed = z.strictObject({
  list: z.enum(REFERENCE_LISTS),
  version: versionLabel,
  itemKey: itemKey.optional(),
  value: paise("ReferenceUsed.value").optional(),
});

/**
 * One thing a check found (bill-analysis entities.md CheckResult; FR8.12, NFR5). Change note
 * CN-12. Only keys, numbers and IDs: no field carries bill text or wording for the family, which
 * findings-report builds from `facts` (NFR17.1). `difference` is the absolute difference.
 */
export const CheckResult = z.strictObject({
  resultKey: z.string().regex(/^[A-Z]{2,3}-\d{2}:[0-9a-f]{32}$/),
  kind: z.enum(["finding", "guidance"]),
  suggestedClass: z.enum(["likely-error", "worth-asking", "explained"]),
  confidence: z.enum(["high", "medium", "low"]),
  whoToAsk: z.enum(["ask-the-hospital", "you-can-sort-this-out", "explained"]),
  lineRefs: z.array(LineRef).max(20_000),
  documentRefs: z.array(ids.FileId).max(1000),
  billed: paise("CheckResult.billed").optional(),
  expected: paise("CheckResult.expected").optional(),
  difference: paise("CheckResult.difference").optional(),
  affectedAmount: paise("CheckResult.affectedAmount"),
  reference: ReferenceUsed.optional(),
  facts: z
    .record(factName, factValue)
    .refine((facts) => Object.keys(facts).length <= 32, { message: "at most 32 facts" }),
  settlingDocument: checkKey.optional(),
  /**
   * The share of `affectedAmount` each line carries, line ID to paise (change note CN-20;
   * findings-report BR3.1). No share is above its line's net amount; the part no line carries is
   * the result's unallocated difference.
   */
  lineShares: z
    .record(ids.LineId, paise("CheckResult.lineShares"))
    .refine((shares) => Object.keys(shares).length <= 20_000, { message: "at most 20,000 shares" })
    .optional(),
});

/**
 * One check's outcome for a run. Owned by bill-analysis (U4). Change note CN-8 adds, all
 * optional, the fields the real checks fill (entities.md CheckOutcome): `stateAtRun` (shadow
 * outcomes never reach the family, BR6.2), `reasonNotRun` and `missingInput` when it could not
 * run (BR6.4), and its `results` when it found something. `note` is kept from the skeleton shape.
 */
export const CheckOutcome = z.strictObject({
  checkId: ids.CheckId,
  outcome: z.enum(["finding", "no-finding", "could-not-run"]),
  note: z.string().max(64).optional(),
  stateAtRun: z.enum(["live", "shadow"]).optional(),
  reasonNotRun: z.enum(CHECK_REASONS_NOT_RUN).optional(),
  missingInput: checkKey.optional(),
  results: z.array(CheckResult).max(20_000).optional(),
});

/**
 * The report content rendered on the device and in the PDF (ADR-007) is `ReportContent` in
 * `reportContent.ts` (change note CN-19), re-exported here with the other findings-report shapes.
 */
export {
  GeneratedLetter,
  ReportBillDetailsInput,
  ReportContent,
  WordingProblem,
} from "@/contracts/server/schemas/reportContent";

/**
 * A consistency issue in the bill model. Owned by bill-analysis (U4). Change note CN-8 adds, all
 * optional: a deterministic `issueId`, the check it belongs to, the documents and lines it names,
 * the field names to confirm or compare (never their values) and whether it is resolved.
 */
export const ConsistencyIssue = z.strictObject({
  kind: z.string().min(1).max(64),
  issueId: z.string().min(1).max(400).optional(),
  checkId: ids.CheckId.optional(),
  fileIds: z.array(ids.FileId).max(1000).optional(),
  lineIds: z.array(ids.LineId).max(20_000).optional(),
  fields: z.array(z.string().min(1).max(64)).max(64).optional(),
  resolved: z.boolean().optional(),
});

/**
 * The clinical summary of bill-analysis's consented extract (C10 `consentedExtract`, change note
 * CN-30): the standard names of the procedures and diagnoses that matched the snapshot's
 * `procedure-term` and `diagnosis-term` lists, at most 10 each without duplicates, and how many
 * read matched no listed term. Never a string as read (feedback-insights BR5.14).
 */
export const ConsentedClinicalSummary = z.strictObject({
  procedures: z.array(shortText).max(10),
  diagnoses: z.array(shortText).max(10),
  proceduresNotOnList: z.int().min(0).max(10_000),
  diagnosesNotOnList: z.int().min(0).max(10_000),
});

/** The quality view's threshold: no group of fewer records is shown (feedback-insights BR7.3). */
export const GROUPED_RATINGS_THRESHOLD = 5;

const groupCount = z.int().min(0);
/** Findings per rating in one group (BR7.4). */
const RatingCounts = z.strictObject({
  helpful: groupCount,
  notHelpful: groupCount,
  wrong: groupCount,
  unrated: groupCount,
});
/** Findings per reason code in one group (BR7.4); a reason with no finding is left out. */
const ReasonCounts = z.partialRecord(RatingReason, groupCount);
/** A hospital or city key: lower-cased with spaces collapsed, or `(not recorded)` (BR7.2). */
const groupKey = z.string().min(1).max(200);

/** One shown group of the quality view: at least 5 records (BR7.2 to BR7.4). */
export const RatingGroup = z.strictObject({
  hospital: groupKey,
  city: groupKey,
  procedure: groupKey,
  checkId: ids.CheckId,
  records: z.int().min(GROUPED_RATINGS_THRESHOLD),
  findings: z.int().min(1),
  ratings: RatingCounts,
  reasons: ReasonCounts,
});

/**
 * The quality view (C12 `groupedRatings`, change note CN-28; feedback-insights functional-spec
 * section 8, BR7.3 and BR7.4): counts only, never a record ID, line, amount, day of stay, age band,
 * gender or plan answer. Groups of fewer than 5 records are folded into `other`, which shows its
 * counts only when it holds at least 5 distinct records; the total is `hidden` while `other` holds 1
 * to 4 records, so subtracting the shown groups cannot reveal a small count.
 */
export const GroupedRatings = z.strictObject({
  threshold: z.literal(GROUPED_RATINGS_THRESHOLD),
  totalRecords: z.union([z.int().min(0), z.literal("hidden")]),
  groups: z.array(RatingGroup),
  other: z.union([
    z.strictObject({ records: z.literal(0) }),
    z.strictObject({ records: z.literal("fewer than 5") }),
    z.strictObject({
      records: z.int().min(GROUPED_RATINGS_THRESHOLD),
      findings: z.int().min(1),
      ratings: RatingCounts,
      reasons: ReasonCounts,
    }),
  ]),
});

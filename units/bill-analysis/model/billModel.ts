import "server-only";
import { z } from "zod";
import type { MoneyField } from "@/contracts/server/money/policy";
import {
  calendarDate,
  fraction,
  ids,
  instant,
  paise,
  quantity,
  versionLabel,
} from "@/contracts/server/schemas/primitives";
import { CaseConfirmationBody } from "@/contracts/server/schemas/requests";
import { AnalysisSettings } from "@/units/bill-analysis/model/settings";
import {
  AgeBand,
  BillStage,
  Position,
  referenceDataVersions,
} from "@/contracts/server/schemas/shapes";

/*
 * The bill-model part of the bill-analysis entity model (entities.md Part 2). Strict zod shapes:
 * an unknown field at any depth is refused (NFR7.4). Money is whole paise (TS-4; contracts
 * BR2.1 to BR2.3), dates are ISO calendar dates and times UTC instants (BR2.3). The model holds
 * no patient name, UHID or IP number, phone, address, policy number or exact age (BR1.7, NFR8.3).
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

const printed = z.string().max(2000);

/**
 * A value as read (entities.md ValueRead): the parsed value, absent when the printed text did not
 * parse unambiguously (BR2.1 to BR2.4), the text as printed, the reader's confidence (set below
 * the low line when parsing was ambiguous, BR2.2) and whether the family confirmed it (BR2.6).
 */
function valueRead<T extends z.ZodType>(value: T) {
  return z.strictObject({
    value: value.optional(),
    printed,
    confidence: fraction,
    confirmed: z.boolean(),
  });
}

/** A money value as read, in whole paise, signed only where the money field policy allows. */
export const moneyRead = (field: MoneyField) => valueRead(paise(field));
/** A quantity as read: non-negative, at most three decimals (BR2.4). */
export const QuantityRead = valueRead(quantity);
/** A calendar date as read, day first (BR2.3). */
export const DateRead = valueRead(calendarDate);
/** A time as read in IST, stored as a UTC instant on its date (BR2.3). */
export const TimeRead = valueRead(instant);
/** A text value as read. */
export const TextRead = valueRead(z.string().max(2000));
/** A stated percentage, 0 to 100, at most two decimals. */
export const PercentRead = valueRead(z.number().min(0).max(100));

/** A value as read, whatever its kind. */
export interface ValueRead<T> {
  value?: T;
  printed: string;
  confidence: number;
  confirmed: boolean;
}

/** Where a case detail came from (entities.md CaseField). */
export const CASE_FIELD_SOURCES = ["read", "family", "derived"] as const;

/** One case detail with its source and whether it is settled (entities.md CaseField). */
export const CaseField = z.strictObject({
  value: z.string().max(2000).optional(),
  confidence: fraction,
  source: z.enum(CASE_FIELD_SOURCES),
  sourceFileId: ids.FileId.optional(),
  confirmed: z.boolean(),
});
/** A case detail. */
export type CaseField = z.output<typeof CaseField>;

/** The case details pre-filled from the documents (BR3.9). */
export const CASE_DETAIL_FIELDS = [
  "hospitalName",
  "hospitalCity",
  "admissionDate",
  "admissionTime",
  "dischargeDate",
  "dischargeTime",
  "treatmentType",
  "paymentMode",
  "insurerOrTpa",
] as const;
/** A case detail field. */
export type CaseDetailField = (typeof CASE_DETAIL_FIELDS)[number];

/** The gate fields: those the family can submit (BR3.11; the CaseConfirmationBody fields). */
export const GATE_FIELDS = [
  "hospitalName",
  "hospitalCity",
  "admissionDate",
  "dischargeDate",
  "treatmentType",
  "paymentMode",
  "insurerOrTpa",
] as const;
/** A gate field. */
export type GateField = (typeof GATE_FIELDS)[number];

/** Patient genders kept on the case (BR3.10). */
export const GENDERS = ["female", "male", "other"] as const;

/** The one case of a session (entities.md Case). */
export const CaseRecord = z.strictObject({
  caseId: ids.CaseId,
  sessionId: ids.SessionId,
  hospitalName: CaseField.optional(),
  hospitalCity: CaseField.optional(),
  admissionDate: CaseField.optional(),
  admissionTime: CaseField.optional(),
  dischargeDate: CaseField.optional(),
  dischargeTime: CaseField.optional(),
  treatmentType: CaseField.optional(),
  paymentMode: CaseField.optional(),
  insurerOrTpa: CaseField.optional(),
  billStage: BillStage.optional(),
  patientAgeBand: AgeBand.optional(),
  patientGender: z.enum(GENDERS).optional(),
  detailsConfirmed: z.boolean(),
  billStageMismatch: z.boolean(),
  caseTotal: paise("Case.caseTotal").optional(),
  unassessedAmount: paise("Case.unassessedAmount"),
  ruleLibraryVersion: versionLabel,
  referenceDataVersions,
  builtAt: instant,
});
/** The case. */
export type CaseRecord = z.output<typeof CaseRecord>;

/** The roles of a bill document (BR3.3). */
export const BILL_ROLES = [
  "primary-hospital",
  "interim-hospital",
  "pharmacy",
  "other-bill",
] as const;
/** A bill document's role. */
export type BillRole = (typeof BILL_ROLES)[number];

/** A section subtotal as printed (entities.md SectionSubtotal). */
export const SectionSubtotal = z.strictObject({
  section: z.string().min(1).max(200),
  amount: moneyRead("BillTotals.sectionSubtotals"),
  position: Position,
});
/** A section subtotal. */
export type SectionSubtotal = z.output<typeof SectionSubtotal>;

/** The printed totals of one bill document (entities.md BillTotals). */
export const BillTotals = z.strictObject({
  sectionSubtotals: z.array(SectionSubtotal).max(2000),
  grossTotal: moneyRead("BillTotals.grossTotal").optional(),
  discounts: moneyRead("BillTotals.discounts").optional(),
  discountRateStated: PercentRead.optional(),
  taxes: moneyRead("BillTotals.taxes").optional(),
  roundOff: moneyRead("BillTotals.roundOff").optional(),
  netTotal: moneyRead("BillTotals.netTotal").optional(),
  advances: moneyRead("BillTotals.advances").optional(),
  insurerApproved: moneyRead("BillTotals.insurerApproved").optional(),
  amountPaid: moneyRead("BillTotals.amountPaid").optional(),
  patientPayable: moneyRead("BillTotals.patientPayable").optional(),
  pageCarryForwards: z.array(moneyRead("BillTotals.pageCarryForwards")).max(1000),
});
/** A bill document's printed totals. */
export type BillTotals = z.output<typeof BillTotals>;

/** Which line sums a printed bill total matched (Functional Design R-12). */
export const TOTAL_BASES = ["gross", "net", "none"] as const;

/** One bill within the case (entities.md BillDocument); its totals are kept with it. */
export const BillDocument = z.strictObject({
  billDocumentId: ids.BillDocumentId,
  caseId: ids.CaseId,
  /** Stable across rebuilds: the document type and bill number, else the first file (BR3.3). */
  documentKey: z.string().min(1).max(400),
  documentType: z.string().min(1).max(64),
  fileIds: z.array(ids.FileId).min(1).max(1000),
  role: z.enum(BILL_ROLES),
  isSummaryBill: z.boolean(),
  billNumber: z.string().min(1).max(200).optional(),
  billDate: calendarDate.optional(),
  periodFrom: calendarDate.optional(),
  periodTo: calendarDate.optional(),
  checked: z.boolean(),
  inCaseTotal: z.boolean(),
  carriedInByLineId: ids.LineId.optional(),
  unassessedAmount: paise("BillDocument.unassessedAmount"),
  totalBasis: z.enum(TOTAL_BASES),
  totals: BillTotals,
});
/** A bill document. */
export type BillDocument = z.output<typeof BillDocument>;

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

/** The device kinds an implant line may carry (entities.md ImplantDetails). */
export const DEVICE_KINDS = ["coronary-stent", "knee-implant", "other-implant"] as const;

/** What an implant line is, only as printed (entities.md ImplantDetails; BR4.9). */
export const ImplantDetails = z.strictObject({
  deviceKind: z.enum(DEVICE_KINDS).optional(),
  make: z.string().min(1).max(200).optional(),
  model: z.string().min(1).max(200).optional(),
  batch: z.string().min(1).max(200).optional(),
  capKey: z.string().min(1).max(64).optional(),
});
/** Implant details. */
export type ImplantDetails = z.output<typeof ImplantDetails>;

/** How a line was matched to the catalogue (BR4.3, BR5.7). */
export const MATCH_STATUSES = ["code", "name", "keyword", "unmatched", "family"] as const;
/** A line's kind (BR4.1, BR3.7). */
export const LINE_KINDS = ["charge", "reversal", "round-off", "carry-in"] as const;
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

/**
 * One charge line as read (entities.md BillLine). `originalDescription` is the printed text word
 * for word (BR4.2); a family's description fix is kept in `familyDescription` and used for
 * matching. `descriptionConfidence` and `descriptionConfirmed` let BR2.7 judge the description.
 */
export const BillLine = z.strictObject({
  lineId: ids.LineId,
  caseId: ids.CaseId,
  billDocumentId: ids.BillDocumentId,
  lineKey: z.string().min(1).max(400),
  order: z.int().min(0),
  sourceFileId: ids.FileId,
  sourcePage: z.int().min(1).max(1000),
  sourcePosition: Position,
  lineKind: z.enum(LINE_KINDS),
  originalDescription: z.string().max(2000),
  descriptionConfidence: fraction,
  descriptionConfirmed: z.boolean(),
  familyDescription: z.string().min(1).max(500).optional(),
  standardDescription: z.string().min(1).max(2000).optional(),
  catalogueEntryId: z.string().min(1).max(64).optional(),
  matchStatus: z.enum(MATCH_STATUSES),
  category: Category,
  inclusionTag: z.enum(["room", "procedure", "treatment"]).optional(),
  irdaiList: z.enum(["II", "III", "IV"]).optional(),
  hospitalCode: z.string().min(1).max(64).optional(),
  billSection: z.string().min(1).max(200).optional(),
  serviceDate: DateRead.optional(),
  serviceTime: TimeRead.optional(),
  quantity: QuantityRead.optional(),
  unit: z.string().min(1).max(64).optional(),
  unitRate: moneyRead("BillLine.unitRate").optional(),
  grossAmount: moneyRead("BillLine.grossAmount").optional(),
  discount: moneyRead("BillLine.discount").optional(),
  tax: moneyRead("BillLine.tax").optional(),
  netAmount: moneyRead("BillLine.netAmount"),
  mrp: moneyRead("BillLine.mrp").optional(),
  /** The batch or lot printed on the line, kept so DOC-06 can tell it is there (BR14.6). */
  batch: z.string().min(1).max(200).optional(),
  roomCategory: z.string().min(1).max(200).optional(),
  drugIdentity: DrugIdentity.optional(),
  implantDetails: ImplantDetails.optional(),
  feeType: z.enum(FEE_TYPES).optional(),
  doctor: z.string().min(1).max(200).optional(),
  confidence: fraction,
  toConfirm: z.boolean(),
  confirmed: z.boolean(),
  correctedByUser: z.boolean(),
});
/** A bill line. */
export type BillLine = z.output<typeof BillLine>;

/** A line that could not be read, kept out of every check (BR1.4; FR5.6). */
export const UnreadLineRecord = z.strictObject({
  fileId: ids.FileId,
  billDocumentId: ids.BillDocumentId.optional(),
  sourcePage: z.int().min(1).max(1000),
  position: Position,
  reason: z.enum(["non-latin-script", "illegible", "reader-reported"]),
  amountText: z.string().max(2000).optional(),
  amount: paise("UnreadLine.amount").optional(),
  billSection: z.string().min(1).max(200).optional(),
});
/** An unread line in the model. */
export type UnreadLineRecord = z.output<typeof UnreadLineRecord>;

/** Receipt kinds (entities.md PaymentReceipt). */
export const RECEIPT_KINDS = ["advance", "deposit", "payment", "refund", "unknown"] as const;

/** One payment receipt (entities.md PaymentReceipt), keyed by its file and position. */
export const PaymentReceipt = z.strictObject({
  caseId: ids.CaseId,
  fileId: ids.FileId,
  position: Position,
  receiptNumber: z.string().min(1).max(200).optional(),
  date: DateRead.optional(),
  amount: moneyRead("PaymentReceipt.amount"),
  kind: z.enum(RECEIPT_KINDS),
});
/** A payment receipt. */
export type PaymentReceipt = z.output<typeof PaymentReceipt>;

/** A period from one date to another (entities.md DatePeriod). */
export const DatePeriod = z.strictObject({ from: DateRead, to: DateRead.optional() });

/** What the discharge summary says (entities.md ClinicalSummary; FR5.4). */
export const ClinicalSummary = z.strictObject({
  caseId: ids.CaseId,
  sourceFileId: ids.FileId,
  diagnosis: z.array(TextRead).max(200),
  procedures: z.array(TextRead).max(200),
  procedureDates: z.array(DateRead).max(200),
  icuPeriods: z.array(DatePeriod).max(100),
  wardPeriods: z.array(DatePeriod).max(100),
  implantsUsed: z.array(TextRead).max(100),
  conditionAtDischarge: TextRead.optional(),
  dischargeMedicines: z.array(TextRead).max(200),
  admissionDate: DateRead.optional(),
  dischargeDate: DateRead.optional(),
  admissionTime: TimeRead.optional(),
  dischargeTime: TimeRead.optional(),
  doctorsNamed: z.array(z.string().min(1).max(200)).max(100),
  notedInvestigations: z.array(z.string().min(1).max(200)).max(200),
  signaturesPresent: z.enum(["yes", "no", "not-reported"]),
});
/** A clinical summary. */
export type ClinicalSummary = z.output<typeof ClinicalSummary>;

/** The kinds of package price (BR3.12; Q7 A). */
export const PRICE_KINDS = [
  "fixed",
  "estimate-range",
  "estimate-approximate",
  "not-stated",
] as const;

/** The package as the hospital itself states it (entities.md PackageTerms; ADR-011). */
export const PackageTerms = z.strictObject({
  caseId: ids.CaseId,
  sourceDocument: z.enum(["package-letter", "estimate", "bill"]),
  sourceFileId: ids.FileId,
  packageName: TextRead.optional(),
  priceKind: z.enum(PRICE_KINDS),
  packagePrice: moneyRead("PackageTerms.packagePrice").optional(),
  priceHigh: moneyRead("PackageTerms.priceHigh").optional(),
  packageDays: QuantityRead.optional(),
  inclusions: z.array(TextRead).max(500),
  exclusions: z.array(TextRead).max(500),
});
/** Package terms. */
export type PackageTerms = z.output<typeof PackageTerms>;

/** An implant invoice or sticker (entities.md ImplantEvidence), keyed by its file and position. */
export const ImplantEvidence = z.strictObject({
  caseId: ids.CaseId,
  fileId: ids.FileId,
  position: Position,
  kind: z.enum(["invoice", "sticker"]),
  make: TextRead.optional(),
  model: TextRead.optional(),
  batch: TextRead.optional(),
  mrp: moneyRead("ImplantEvidence.mrp").optional(),
});
/** Implant evidence. */
export type ImplantEvidence = z.output<typeof ImplantEvidence>;

/** The line fields the family can correct (C1 LineCorrection; BR5.8). */
export const CORRECTABLE_FIELDS = [
  "description",
  "serviceDate",
  "quantity",
  "unitRate",
  "grossAmount",
  "discount",
  "tax",
  "netAmount",
  "category",
] as const;
/** A correctable line field. */
export type CorrectableField = (typeof CORRECTABLE_FIELDS)[number];

/** A change the family made to a line, or a confirmation of a value as read (entities.md LineCorrection). */
export const LineCorrection = z.strictObject({
  correctionId: ids.CorrectionId,
  lineId: ids.LineId,
  lineKey: z.string().min(1).max(400),
  field: z.enum(CORRECTABLE_FIELDS),
  oldValue: z.string().max(2000),
  newValue: z.string().min(1).max(500),
  kind: z.enum(["correction", "confirmation"]),
  correctedAt: instant,
});
/** A line correction. */
export type LineCorrection = z.output<typeof LineCorrection>;

/** The kinds of consistency issue (entities.md ConsistencyIssue). */
export const ISSUE_KINDS = [
  "possible-misread",
  "identity-mismatch",
  "date-mismatch",
  "bill-stage-mismatch",
  "duplicate-page",
  "unmatched-line",
] as const;
/** A consistency issue kind. */
export type IssueKind = (typeof ISSUE_KINDS)[number];

/** Something the family should check (entities.md ConsistencyIssue); names fields, never values. */
export const ConsistencyIssueRecord = z.strictObject({
  issueId: z.string().min(1).max(400),
  caseId: ids.CaseId,
  kind: z.enum(ISSUE_KINDS),
  checkId: ids.CheckId.optional(),
  fileIds: z.array(ids.FileId).max(1000),
  lineIds: z.array(ids.LineId).max(20_000),
  fields: z.array(z.string().min(1).max(64)).max(64),
  resolved: z.boolean(),
});
/** A consistency issue. */
export type ConsistencyIssueRecord = z.output<typeof ConsistencyIssueRecord>;

/** The family's last case-details submission, kept so a rebuild re-applies it (BR3.1, BR3.11). */
export const CaseConfirmationRecord = z.strictObject({
  fields: CaseConfirmationBody,
  submittedAt: instant,
});
/** A stored case confirmation. */
export type CaseConfirmationRecord = z.output<typeof CaseConfirmationRecord>;

/** The schema version of the stored bill model. */
export const BILL_MODEL_SCHEMA_VERSION = 1;

/** The most lines one bill model may hold (60 pages of 2,000 rows each is far above any bill). */
export const MAX_MODEL_LINES = 50_000;

/**
 * The bill model, stored whole per session in one write (security-design.md section 5): the
 * case, its bill documents with their totals, the lines, the unread lines, the supporting
 * records, the consistency issues and the family's confirmations and corrections, which a
 * rebuild re-applies by key (BR3.1, BR3.2). `inputBillStage` is the stage the last build was
 * given, so a newer answer from document-intake can be told from the family's own change;
 * `settings` are the snapshot's analysis settings the model was built with.
 */
export const BillModel = z
  .strictObject({
    schemaVersion: z.literal(BILL_MODEL_SCHEMA_VERSION),
    kind: z.literal("bill-model"),
    case: CaseRecord,
    billDocuments: z.array(BillDocument).max(1000),
    lines: z.array(BillLine).max(MAX_MODEL_LINES),
    unreadLines: z.array(UnreadLineRecord).max(MAX_MODEL_LINES),
    paymentReceipts: z.array(PaymentReceipt).max(1000),
    clinicalSummary: ClinicalSummary.optional(),
    packageTerms: PackageTerms.optional(),
    implantEvidence: z.array(ImplantEvidence).max(1000),
    consistencyIssues: z.array(ConsistencyIssueRecord).max(MAX_MODEL_LINES),
    lineCorrections: z.array(LineCorrection).max(10_000),
    caseConfirmation: CaseConfirmationRecord.optional(),
    inputBillStage: BillStage.optional(),
    /** The snapshot's analysis settings the model was built with, so a fix is judged the same way. */
    settings: AnalysisSettings,
  })
  .superRefine((model, ctx) => {
    const keys = new Set<string>();
    const lineIds = new Set<string>();
    for (const line of model.lines) {
      if (keys.has(line.lineKey) || lineIds.has(line.lineId)) {
        ctx.addIssue({ code: "custom", message: "every line has its own lineKey and lineId" });
        return;
      }
      keys.add(line.lineKey);
      lineIds.add(line.lineId);
    }
    const documents = new Set(model.billDocuments.map((d) => d.billDocumentId));
    if (model.lines.some((line) => !documents.has(line.billDocumentId))) {
      ctx.addIssue({ code: "custom", message: "every line belongs to a bill document" });
    }
    if (model.billDocuments.filter((d) => d.role === "primary-hospital").length > 1) {
      ctx.addIssue({ code: "custom", message: "at most one primary bill (BR3.4)" });
    }
  });
/** The stored bill model. */
export type BillModel = z.output<typeof BillModel>;

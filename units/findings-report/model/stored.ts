import "@/units/findings-report/boundary";
import { z } from "zod";
import {
  ids,
  instant,
  paise,
  sha256Hex,
  versionLabel,
} from "@/contracts/server/schemas/primitives";
import {
  BillDocumentRef,
  ChecksPart,
  FINDING_MARKS,
  FINDING_ROUTES,
  LETTER_TYPES,
  LadderStep,
  LineDigest,
  Paragraph,
  RUN_PURPOSES,
  UnreadLineDigest,
} from "@/contracts/server/schemas/reportContent";
import { Category } from "@/contracts/server/vocabulary/vocabulary";

/*
 * The documents findings-report stores (entities.md Part 1; security-design sections 1 and 10).
 * Every stored document is a strict zod schema carrying `schemaVersion` 1 (R-19): a reader refuses
 * any other version, so a stored document always says which shape it is. Each document is stored
 * under its session's key only (NFR7.1).
 */

/** The only stored schema version this code reads (R-19). */
export const STORED_SCHEMA_VERSION = 1;
const version = z.literal(STORED_SCHEMA_VERSION);
const revisionNumber = z.int().min(1);
const shortText = (max: number) => z.string().min(1).max(max);

/** The finding classes (BR4.3). */
export const FINDING_CLASSES = ["likely-error", "worth-asking", "explained"] as const;
/** The confidence levels (BR4.3). */
export const CONFIDENCES = ["high", "medium", "low"] as const;
/** Who a follow-up action goes to; never an insurer, TPA or HR (AC4.9.3). */
export const FOLLOW_UP_WHOM = [
  "billing-desk",
  "patient-relations",
  "medical-superintendent",
  "family",
] as const;
/** The effort a check's follow-up takes (BR9.2). */
export const EFFORTS = ["low", "medium", "high"] as const;
/** The reference sources a finding may cite (entities.md RegulatoryReference). */
export const REFERENCE_SOURCES = [
  "printed-mrp",
  "nppa-ceiling",
  "nppa-device-cap",
  "irdai-lists",
  "package-terms",
  "receipt",
  "bill-arithmetic",
  "hospital-document",
] as const;
/** Why a finding was withheld (entities.md WithheldFinding). */
export const WITHHELD_REASONS = [
  "missing-field",
  "missing-profile",
  "missing-fact",
  "missing-line-shares",
  "wording-failed",
] as const;

// ---------- the pointer, the revision header and its chunks ----------

/**
 * The session's revision pointer (security-design section 10, refinement 4): `latestStarted` is
 * the highest revision number any build opened, `current` the one served. A build may write only
 * while it holds `latestStarted`, and may publish only over an older `current` (R-01).
 */
export const RevisionPointer = z.strictObject({
  schemaVersion: version,
  reportId: ids.ReportId,
  latestStarted: z.int().min(1),
  current: revisionNumber.optional(),
});

/** The parts a revision's chunks hold, in write order. */
export const CHUNK_PARTS = [
  "findings",
  "evidence",
  "withheld",
  "withheld-shares",
  "bill-head",
  "bill-lines",
  "bill-unread",
  "report-head",
] as const;
/** A chunk part. */
export type ChunkPart = (typeof CHUNK_PARTS)[number];

/** One chunk the header lists: its part and position (R-12). */
export const ChunkRef = z.strictObject({
  part: z.enum(CHUNK_PARTS),
  index: z.int().min(0),
  items: z.int().min(0),
});

/** The header of one revision, written after its chunks (security-design section 10). */
export const RevisionHeader = z.strictObject({
  schemaVersion: version,
  revision: revisionNumber,
  reportId: ids.ReportId,
  state: z.enum(["building", "complete"]),
  checkRunId: ids.CheckRunId,
  purpose: z.enum(RUN_PURPOSES),
  startedAt: instant,
  deadlineAt: instant,
  ruleLibraryVersion: versionLabel,
  referenceDataVersions: z.record(versionLabel, versionLabel),
  contentVersion: versionLabel,
  outcomesDigest: sha256Hex,
  chunks: z.array(ChunkRef).max(10_000),
  lineCount: z.int().min(0),
  findingCount: z.int().min(0),
  withheldCount: z.int().min(0),
});

// ---------- the items each part holds ----------

/** One follow-up action, worded (entities.md FollowUpAction). */
export const StoredFollowUp = z.strictObject({
  ask: Paragraph,
  whom: z.enum(FOLLOW_UP_WHOM),
  attach: z.array(shortText(200)).max(10),
  byWhen: shortText(200).optional(),
});

/** The reference behind a finding (entities.md RegulatoryReference). */
export const StoredReference = z.strictObject({
  source: z.enum(REFERENCE_SOURCES),
  version: shortText(64),
  value: paise("RegulatoryReference.value").optional(),
});

/**
 * One finding (entities.md Finding), stored without its evidence lines, which the `evidence` part
 * holds, so no single item grows with the number of lines (R-12).
 */
export const StoredFinding = z.strictObject({
  findingId: ids.FindingId,
  reportId: ids.ReportId,
  revision: revisionNumber,
  checkRunId: ids.CheckRunId,
  runPurpose: z.enum(RUN_PURPOSES),
  groupKey: shortText(400),
  resultKeys: z.array(shortText(64)).min(1).max(20_000),
  checkIds: z.array(ids.CheckId).min(1).max(20),
  kind: z.enum(["finding", "guidance"]),
  plainName: shortText(120),
  category: Category,
  findingClass: z.enum(FINDING_CLASSES),
  confidence: z.enum(CONFIDENCES),
  affectedAmount: paise("Finding.affectedAmount"),
  unallocatedDifference: paise("Finding.unallocatedDifference"),
  documentRefs: z.array(ids.FileId).max(1000),
  references: z.array(StoredReference).min(1).max(10),
  route: z.enum(FINDING_ROUTES),
  complexLabel: z.boolean(),
  folded: z.boolean(),
  priceBreach: z.boolean(),
  settlingDocument: shortText(64).optional(),
  effort: z.enum(EFFORTS),
  explanation: Paragraph,
  observation: Paragraph,
  potentialConcern: Paragraph,
  followUpActions: z.array(StoredFollowUp).min(1).max(10),
  letterKinds: z.array(z.enum(LETTER_TYPES)).max(LETTER_TYPES.length),
  letterSentence: shortText(1000),
  deskSentence: shortText(220),
  ruleLibraryVersion: versionLabel,
  referenceDataVersion: versionLabel.optional(),
});

/** One evidence line's share of a finding's money (entities.md EvidenceLine, by line ID). */
export const StoredEvidence = z.strictObject({
  findingId: ids.FindingId,
  lineId: ids.LineId,
  share: paise("EvidenceLine.share"),
});

/** A finding that could not be shown (entities.md WithheldFinding; R-25). */
export const WithheldFinding = z.strictObject({
  checkId: ids.CheckId,
  groupKey: shortText(400),
  reason: z.enum(WITHHELD_REASONS),
  fieldName: shortText(64).optional(),
  /** The money the withheld finding touched: its shares plus its unallocated difference (R-25). */
  affectedAmount: paise("WithheldFinding.affectedAmount"),
  unallocatedDifference: paise("WithheldFinding.unallocatedDifference"),
  /** The lines it named, in order, for spreading when it carried no shares (R-25). */
  lineIds: z.array(ids.LineId).max(20_000),
});

/** One line share of a withheld finding (entities.md WithheldFinding `lineShares`). */
export const WithheldShare = z.strictObject({
  groupKey: shortText(400),
  lineId: ids.LineId,
  share: paise("WithheldFinding.lineShares"),
});

/** The bill details copy without its lines (entities.md ReportBillDetails). */
export const ReportBillHead = z.strictObject({
  hospitalName: shortText(200).optional(),
  billStage: z.enum(["still-in-hospital", "at-discharge", "already-paid"]).optional(),
  billTotal: paise("ReportBillDetails.billTotal").optional(),
  advancesPaid: paise("ReportBillDetails.advancesPaid").optional(),
  balanceDue: paise("ReportBillDetails.balanceDue").optional(),
  unassessedAmount: paise("ReportBillDetails.unassessedAmount"),
  billDocuments: z.array(BillDocumentRef).max(1000),
});

/** The Bill Breakdown as numbers, worded at each read (BR5). */
export const StoredBreakdown = z.strictObject({
  totalRead: z.boolean(),
  billTotal: paise("BillBreakdown.billTotal").optional(),
  likelyErrors: paise("BillBreakdown.likelyErrors"),
  worthAsking: paise("BillBreakdown.worthAsking"),
  explained: paise("BillBreakdown.explained").optional(),
  notAssessed: paise("BillBreakdown.notAssessed"),
  /** Whether the reassuring message may show (BR5.5): nothing to correct or ask, nothing withheld. */
  reassure: z.boolean(),
  /** Whether a credit shortfall was taken from the classes (BR5.6). */
  creditNote: z.boolean(),
});

/**
 * The report parts the build fixes (W2): mark-neutral and audience-neutral, so the read side only
 * applies the marks and the audience (BR11.4, BR13.3).
 */
export const ReportHead = z.strictObject({
  purpose: z.enum(RUN_PURPOSES),
  generatedAt: instant,
  breakdown: StoredBreakdown,
  reconciledTotal: paise("Report.reconciledTotal"),
  checks: ChecksPart,
  ladder: z.array(LadderStep).max(6),
  letterOffers: z.array(z.enum(LETTER_TYPES)).max(LETTER_TYPES.length),
  nppaPointer: z.boolean(),
  complexNote: z.boolean(),
});

/** One stored chunk: an ordered slice of one part (R-12). */
export const RevisionChunk = z.discriminatedUnion("part", [
  z.strictObject({
    schemaVersion: version,
    part: z.literal("findings"),
    items: z.array(StoredFinding),
  }),
  z.strictObject({
    schemaVersion: version,
    part: z.literal("evidence"),
    items: z.array(StoredEvidence),
  }),
  z.strictObject({
    schemaVersion: version,
    part: z.literal("withheld"),
    items: z.array(WithheldFinding),
  }),
  z.strictObject({
    schemaVersion: version,
    part: z.literal("withheld-shares"),
    items: z.array(WithheldShare),
  }),
  z.strictObject({
    schemaVersion: version,
    part: z.literal("bill-head"),
    items: z.array(ReportBillHead),
  }),
  z.strictObject({
    schemaVersion: version,
    part: z.literal("bill-lines"),
    items: z.array(LineDigest),
  }),
  z.strictObject({
    schemaVersion: version,
    part: z.literal("bill-unread"),
    items: z.array(UnreadLineDigest),
  }),
  z.strictObject({
    schemaVersion: version,
    part: z.literal("report-head"),
    items: z.array(ReportHead),
  }),
]);

// ---------- per-session documents outside a revision ----------

/** The first look for the latest first-look run (entities.md FirstLookSummary; BR7). */
export const FirstLookSummary = z.strictObject({
  schemaVersion: version,
  checkRunId: ids.CheckRunId,
  revision: revisionNumber,
  count: z.int().min(0),
  topics: z.array(Category).max(21),
  totalBilled: paise("FirstLook.totalBilled").optional(),
  advancesPaid: paise("FirstLook.advancesPaid").optional(),
  balanceDue: paise("FirstLook.balanceDue").optional(),
  largestCategories: z.array(Category).max(3),
  builtAt: instant,
});

/** One family mark (entities.md FindingMark). */
export const StoredMark = z.strictObject({ mark: z.enum(FINDING_MARKS), markedAt: instant });

/** The session's marks, replaced whole on every change (W5). */
export const MarksDocument = z.strictObject({
  schemaVersion: version,
  marks: z.record(ids.FindingId, StoredMark),
});

/** The types of the stored shapes. */
export type RevisionPointer = z.output<typeof RevisionPointer>;
export type ChunkRef = z.output<typeof ChunkRef>;
export type RevisionHeader = z.output<typeof RevisionHeader>;
export type StoredFollowUp = z.output<typeof StoredFollowUp>;
export type StoredReference = z.output<typeof StoredReference>;
export type StoredFinding = z.output<typeof StoredFinding>;
export type StoredEvidence = z.output<typeof StoredEvidence>;
export type WithheldFinding = z.output<typeof WithheldFinding>;
export type WithheldShare = z.output<typeof WithheldShare>;
export type ReportBillHead = z.output<typeof ReportBillHead>;
export type StoredBreakdown = z.output<typeof StoredBreakdown>;
export type ReportHead = z.output<typeof ReportHead>;
export type RevisionChunk = z.output<typeof RevisionChunk>;
export type FirstLookSummary = z.output<typeof FirstLookSummary>;
export type StoredMark = z.output<typeof StoredMark>;
export type MarksDocument = z.output<typeof MarksDocument>;
export type FindingClass = (typeof FINDING_CLASSES)[number];
export type Confidence = (typeof CONFIDENCES)[number];
export type FindingRoute = (typeof FINDING_ROUTES)[number];
export type Effort = (typeof EFFORTS)[number];
export type WithheldReason = (typeof WITHHELD_REASONS)[number];

import "server-only";
import { z } from "zod";
import {
  calendarDate,
  ids,
  instant,
  paise,
  versionLabel,
} from "@/contracts/server/schemas/primitives";
import { Category, GrievanceStepKey } from "@/contracts/server/vocabulary/vocabulary";

/*
 * The findings-report shapes of C11 and C1 (change note CN-19; findings-report functional-spec
 * sections 14 and 15, entities.md Parts 1 and 2). Each is a strict zod schema: an unknown field
 * at any depth is VALIDATION_FAILED (NFR7.1, NFR7.2). The types are derived in contracts/types.
 */

const wholeCount = z.int().min(0);
const shortText = (max: number) => z.string().min(1).max(max);
/** A text-catalogue or glossary key: lower case, digits and hyphens. */
const catalogueKey = z
  .string()
  .min(1)
  .max(64)
  .regex(/^[a-z0-9][a-z0-9.-]*$/);

/** The most lines a bill may carry into a report (functional-spec section 15; NFR12.1). */
export const MAX_REPORT_LINES = 20_000;

// ---------- the bill details a build is given (ReportBillDetails input) ----------

/** The kinds of bill document as printed (entities.md BillDocumentRef). */
export const BILL_DOCUMENT_KINDS = [
  "final-bill",
  "interim-bill",
  "summary-bill",
  "pharmacy-bill",
  "other-bill",
] as const;

/** One bill document of the case, as printed (entities.md BillDocumentRef). */
export const BillDocumentRef = z.strictObject({
  billDocumentId: ids.BillDocumentId,
  billKey: shortText(64),
  kind: z.enum(BILL_DOCUMENT_KINDS),
  billNumber: shortText(64).optional(),
  billDate: calendarDate.optional(),
  inCaseTotal: z.boolean(),
});

/** One line as read (entities.md LineDigest). */
export const LineDigest = z.strictObject({
  lineId: ids.LineId,
  lineKey: shortText(128),
  billDocumentId: ids.BillDocumentId,
  page: z.int().min(1).max(1000),
  lineNumber: z.int().min(1).max(MAX_REPORT_LINES),
  descriptionAsRead: z.string().max(2000),
  standardDescription: z.string().max(2000).optional(),
  catalogueEntryKey: shortText(64).optional(),
  category: Category,
  lineKind: z.enum(["charge", "reversal", "round-off", "carry-in"]),
  serviceDate: calendarDate.optional(),
  netAmount: paise("BillLine.netAmount"),
});

/** The reasons a line could not be read (entities.md UnreadLineDigest). */
export const UNREAD_LINE_REASONS = ["non-latin-script", "illegible", "reader-reported"] as const;

/** A line that could not be read (entities.md UnreadLineDigest). */
export const UnreadLineDigest = z.strictObject({
  billDocumentId: ids.BillDocumentId.optional(),
  page: z.int().min(1).max(1000),
  reason: z.enum(UNREAD_LINE_REASONS),
});

/**
 * The bill details a build is given, from bill-analysis's `reportDetails` view (C10, CN-20) through
 * case-processing. Patient name, UHID and the other identifiers are never in it (NFR8.4).
 */
export const ReportBillDetailsInput = z.strictObject({
  hospitalName: shortText(200).optional(),
  billStage: z.enum(["still-in-hospital", "at-discharge", "already-paid"]).optional(),
  billTotal: paise("ReportBillDetails.billTotal").optional(),
  advancesPaid: paise("ReportBillDetails.advancesPaid").optional(),
  balanceDue: paise("ReportBillDetails.balanceDue").optional(),
  unassessedAmount: paise("ReportBillDetails.unassessedAmount"),
  billDocuments: z.array(BillDocumentRef).max(1000),
  lines: z.array(LineDigest).max(MAX_REPORT_LINES),
  unreadLines: z.array(UnreadLineDigest).max(MAX_REPORT_LINES),
});

/** The purposes of a check run (entities.md ReportRevision `purpose`). */
export const RUN_PURPOSES = ["first-look", "full"] as const;
/** The purpose of a check run. */
export const RunPurpose = z.enum(RUN_PURPOSES);

// ---------- text ----------

/** One piece of final wording; a glossary term carries its inline explanation (AC5.5.1). */
export const TextSegment = z.strictObject({
  text: z.string().min(1).max(4000),
  glossaryTermId: catalogueKey.optional(),
  inlineExplanation: z.string().min(1).max(200).optional(),
});

/** Final wording as a list of segments (entities.md Paragraph). */
export const Paragraph = z.strictObject({ segments: z.array(TextSegment).min(1).max(200) });

/** Whether a report part is ready, or still checking during the first look (AC5.2.6). */
export const PartState = z.enum(["ready", "still-checking"]);

// ---------- letters ----------

/** The five letter types, in no particular order (entities.md LetterType; BR10.2). */
export const LETTER_TYPES = [
  "itemised-bill-request",
  "billing-query-list",
  "implant-package-request",
  "revised-bill-or-refund",
  "grievance-escalation",
] as const;
/** A letter type (change note CN-19). */
export const LetterType = z.enum(LETTER_TYPES);

/** A letter as `generateLetter` returns it; never stored (ADR-007; entities.md GeneratedLetter). */
export const GeneratedLetter = z.strictObject({
  letterType: LetterType,
  title: shortText(200),
  body: z.string().min(1).max(20_000),
  disclaimer: z.string().min(1).max(2000),
  text: z.string().min(1).max(22_100),
  contentVersion: versionLabel,
});

/** Who the report is for; given with every call, never stored (BR11.4, BR13.3). */
export const Audience = z.strictObject({ patientDeceased: z.boolean() });

/**
 * One problem the device-side `checkWording` found (change note CN-19): a banned word or a
 * withholding phrase, with its position in the text. The text itself is never stored or sent.
 */
export const WordingProblem = z.strictObject({
  kind: z.enum(["banned-term", "withholding-phrase"]),
  term: z.string().min(1).max(200),
  start: z.int().min(0),
  end: z.int().min(0),
});

// ---------- ReportContent (functional-spec section 14) ----------

/** The versions a report was built with (entities.md VersionStamp). */
export const VersionStamp = z.strictObject({
  ruleLibraryVersion: versionLabel,
  referenceDataVersions: z.record(versionLabel, versionLabel),
  contentVersion: versionLabel,
  generatedAt: instant,
  generatedAtText: shortText(64),
});

/** One of the Top 3 (entities.md TopItem). */
export const TopItem = z.strictObject({
  rank: z.int().min(1).max(3),
  findingId: ids.FindingId,
  plainName: shortText(120),
  amountText: shortText(64),
  whatToDo: Paragraph,
});

/** The summary part (entities.md SummaryPart). */
export const SummaryPart = z.strictObject({
  state: PartState,
  headline: Paragraph.optional(),
  scopeStatement: Paragraph,
  topThree: z.array(TopItem).max(3),
  reconciledTotalText: shortText(400).optional(),
});

/** The four parts of the Bill Breakdown (entities.md BreakdownRow). */
export const BREAKDOWN_PARTS = [
  "likely-errors",
  "worth-asking",
  "explained",
  "not-assessed",
] as const;

/** One Bill Breakdown row as text (AC4.11.4). */
export const BreakdownRow = z.strictObject({
  part: z.enum(BREAKDOWN_PARTS),
  label: shortText(120),
  amountText: shortText(64),
});

/** The Bill Breakdown part (entities.md BillBreakdownPart; BR5). */
export const BillBreakdownPart = z.strictObject({
  state: PartState,
  totalRead: z.boolean().optional(),
  billTotal: paise("BillBreakdown.billTotal").optional(),
  likelyErrors: paise("BillBreakdown.likelyErrors").optional(),
  worthAsking: paise("BillBreakdown.worthAsking").optional(),
  explained: paise("BillBreakdown.explained").optional(),
  notAssessed: paise("BillBreakdown.notAssessed").optional(),
  rows: z.array(BreakdownRow).max(4),
  message: Paragraph.optional(),
});

/** One evidence line as shown (entities.md EvidenceView). */
export const EvidenceView = z.strictObject({
  lineId: ids.LineId.optional(),
  locationText: shortText(400),
  textAsRead: z.string().max(2000).optional(),
  amountText: shortText(64).optional(),
  referenceText: shortText(400),
});

/** One follow-up action as shown (entities.md FollowUpActionView). */
export const FollowUpActionView = z.strictObject({
  ask: Paragraph,
  whomText: shortText(120),
  attachText: shortText(400).optional(),
  byWhenText: shortText(200).optional(),
});

/** The marks a family can set on a finding (FR11.1). */
export const FINDING_MARKS = ["will-ask", "not-pursuing"] as const;
/** A finding mark. */
export const FindingMarkValue = z.enum(FINDING_MARKS);

/** A finding as shown (entities.md FindingView). */
export const FindingView = z.strictObject({
  findingId: ids.FindingId,
  plainName: shortText(120),
  checkIdText: shortText(64),
  categoryText: shortText(64),
  classText: z.enum(["Likely error", "Worth asking", "Explained"]),
  confidenceText: z.enum(["High", "Medium", "Low"]),
  amountText: shortText(64),
  evidence: z.array(EvidenceView).max(MAX_REPORT_LINES),
  routeText: z.enum([
    "Ask the hospital",
    "Explained — no billing concern",
    "Complex — consider professional advice",
    "You can sort this out",
  ]),
  explanation: Paragraph,
  observation: Paragraph,
  potentialConcern: Paragraph,
  followUpActions: z.array(FollowUpActionView).min(1).max(20),
  mark: FindingMarkValue.optional(),
});

/** One category of findings (entities.md CategoryGroup). */
export const CategoryGroup = z.strictObject({
  category: Category,
  findings: z.array(FindingView),
});

/** "Other things you may ask about (n)" (entities.md FoldedGroup). */
export const FoldedGroup = z.strictObject({
  label: shortText(120),
  findings: z.array(FindingView),
});

/** The findings part (entities.md FindingsPart). */
export const FindingsPart = z.strictObject({
  state: PartState,
  groups: z.array(CategoryGroup).max(21),
  folded: FoldedGroup,
});

/** One line appendix row (entities.md AppendixRow). */
export const AppendixRow = z.strictObject({
  locationText: shortText(400),
  textAsRead: z.string().max(2000).optional(),
  categoryText: shortText(64),
  amountText: shortText(64).optional(),
  explanation: Paragraph.optional(),
  findingRefs: z.array(shortText(200)).max(100),
  unread: z.boolean(),
});

/** The line appendix part (entities.md AppendixPart). */
export const AppendixPart = z.strictObject({
  state: PartState,
  rows: z.array(AppendixRow).max(2 * MAX_REPORT_LINES),
});

/** The plain reasons a check did not run (entities.md NotRunGroup). */
export const NOT_RUN_REASONS = [
  "needs-a-document",
  "still-being-tested",
  "waiting-for-confirmation",
  "needs-more-details",
  "could-not-compare",
  "not-at-this-stage",
  "something-went-wrong",
] as const;

/** One check that did not run (entities.md NotRunCheck). */
export const NotRunCheck = z.strictObject({
  plainName: shortText(120),
  checkIdText: shortText(64).optional(),
  documentType: shortText(64).optional(),
});

/** Checks that did not run, grouped by plain reason (entities.md NotRunGroup). */
export const NotRunGroup = z.strictObject({
  reason: z.enum(NOT_RUN_REASONS),
  label: shortText(120),
  checks: z.array(NotRunCheck).max(200),
});

/** The checks part (entities.md ChecksPart). */
export const ChecksPart = z.strictObject({
  state: PartState,
  performed: z.array(shortText(200)).max(200),
  notRun: z.array(NotRunGroup).max(NOT_RUN_REASONS.length),
});

/** One letter offered, in the order to use them (entities.md LetterOffer). */
export const LetterOffer = z.strictObject({
  letterType: LetterType,
  title: shortText(200),
  order: z.int().min(1).max(LETTER_TYPES.length),
});

/** One step of the escalation ladder (entities.md LadderStep). */
export const LadderStep = z.strictObject({
  step: GrievanceStepKey,
  whoText: shortText(200),
  deadlineText: shortText(400),
  whenApplicable: shortText(200).optional(),
});

/** The escalation ladder (entities.md EscalationLadder). */
export const EscalationLadder = z.strictObject({
  steps: z.array(LadderStep).max(6),
  afterPaymentStatement: Paragraph,
});

/** The next steps part (entities.md NextStepsPart). */
export const NextStepsPart = z.strictObject({
  state: PartState,
  letters: z.array(LetterOffer).max(LETTER_TYPES.length),
  nppaPointer: Paragraph.optional(),
  ladder: EscalationLadder,
  nextTimeTips: z.array(Paragraph).max(40),
  complexNote: Paragraph.optional(),
});

/** One Billing Desk Summary item (entities.md DeskItem). */
export const DeskItem = z.strictObject({ findingId: ids.FindingId, text: shortText(220) });

/** The one-page Billing Desk Summary (entities.md DeskSummary; BR9.3). */
export const DeskSummary = z
  .strictObject({
    state: PartState,
    source: z.enum(["will-ask", "top-three"]),
    heading: shortText(200),
    pleaseCorrect: z.array(DeskItem).max(8),
    pleaseExplain: z.array(DeskItem).max(8),
    moreCount: wholeCount,
    moreText: shortText(200).optional(),
    chooseText: shortText(200).optional(),
  })
  .refine((d) => d.pleaseCorrect.length + d.pleaseExplain.length <= 8, {
    message: "at most 8 desk items",
  });

/** One Will ask checklist item (entities.md ChecklistItem). */
export const ReportChecklistItem = z.strictObject({
  findingId: ids.FindingId,
  plainName: shortText(120),
  amountText: shortText(64),
});

/** The Will ask checklist (entities.md Checklist; named apart from C1's document checklist). */
export const ReportChecklist = z.strictObject({
  items: z.array(ReportChecklistItem),
  emptyText: shortText(200).optional(),
});

/** The dispute pack, present only when asked for (entities.md DisputePack; FR11.2). */
export const DisputePack = z.strictObject({
  evidenceIndex: z.array(EvidenceView),
  letters: z.array(GeneratedLetter).max(LETTER_TYPES.length),
  ladder: EscalationLadder,
});

/**
 * Everything the report screen and the on-device PDF draw, as final wording (change note CN-19;
 * functional-spec section 14). `schemaVersion` 1 is the first versioned shape; the skeleton stub
 * carried none and is told apart by its kind `stand-in-test-report`.
 */
export const ReportContent = z.strictObject({
  schemaVersion: z.literal(1),
  reportId: ids.ReportId,
  revision: z.int().min(1),
  purpose: RunPurpose,
  versions: VersionStamp,
  limitations: z.array(Paragraph).min(1).max(20),
  summary: SummaryPart,
  billBreakdown: BillBreakdownPart,
  findingsByCategory: FindingsPart,
  lineAppendix: AppendixPart,
  checks: ChecksPart,
  nextSteps: NextStepsPart,
  disclaimers: z.array(Paragraph).min(1).max(20),
  billingDeskSummary: DeskSummary,
  checklist: ReportChecklist,
  disputePack: DisputePack.optional(),
});

// ---------- the consented extract (BR14.2) ----------

/** The routes a finding may take (entities.md Finding `route`; BR6). */
export const FINDING_ROUTES = [
  "ask-the-hospital",
  "explained-no-billing-concern",
  "complex-professional-advice",
  "you-can-sort-this-out",
] as const;

/**
 * One finding as feedback-insights receives it at close with storage consent (BR14.2): IDs,
 * categories, classes, confidence, amounts, routes, marks and line IDs only; never wording or line
 * text.
 */
export const ConsentedFinding = z.strictObject({
  findingId: ids.FindingId,
  checkIds: z.array(ids.CheckId).min(1).max(20),
  category: Category,
  findingClass: z.enum(["likely-error", "worth-asking", "explained"]),
  confidence: z.enum(["high", "medium", "low"]),
  affectedAmount: paise("Finding.affectedAmount"),
  route: z.enum(FINDING_ROUTES),
  mark: FindingMarkValue.optional(),
  lineIds: z.array(ids.LineId).max(MAX_REPORT_LINES),
});

/** The consented extract (C11 `consentedExtract`). */
export const ConsentedExtract = z.strictObject({ findings: z.array(ConsentedFinding) });

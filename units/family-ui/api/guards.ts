// The answer guards (NFR7.10; BR7.1; FD R-14; security design section 6). Hand-written, client
// side: each checks only the fields the screens branch on, and exports the enum lists it accepts.
// tests/unit/family-ui/api/guards.test.ts keeps every list equal to the server schema's options,
// so a new server value fails the merge until a screen handles it. Guards report nothing: a failed
// guard is the generic error in `api()`.
import type {
  CaseView,
  Checklist,
  FirstLook,
  GeneratedLetter,
  LinesView,
  Progress,
  ReportContent,
} from "@/contracts/types/shapes";

// ---------- the enum lists the screens branch on ----------

/** `Progress.jobState`. */
export const JOB_STATES = [
  "queued",
  "running",
  "completed",
  "failed",
  "timed-out",
  "cancelled",
] as const;
/** `Progress.steps[].step`. */
export const PROGRESS_STEPS = ["read", "bill-model", "checks", "findings", "report"] as const;
/** `Progress.steps[].state`. */
export const STEP_STATES = ["pending", "running", "done", "failed"] as const;
/** `ListedFile.uploadState`. */
export const UPLOAD_STATES = [
  "announced",
  "receiving",
  "locked",
  "splitting",
  "complete",
  "refused",
  "removed",
  "released",
] as const;
/** `ReportContent.purpose`. */
export const RUN_PURPOSES = ["first-look", "full"] as const;
/** The `state` of every report part. */
export const PART_STATES = ["ready", "still-checking"] as const;
/** `FindingView.classText`: the finding classes the filter and the labels use. */
export const FINDING_CLASSES = ["Likely error", "Worth asking", "Explained"] as const;
/** `FindingView.mark`. */
export const FINDING_MARKS = ["will-ask", "not-pursuing"] as const;
/** `LineView.heldBy[].field` (CN-FU8). */
export const HELD_FIELDS = [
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
/** `CaseView.billStage` and `Checklist.billStage`. */
export const BILL_STAGES = ["still-in-hospital", "at-discharge", "already-paid"] as const;
/** `ListedFile.documentType`: the types the upload screen offers under "Change" (CN-DI2). */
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
/** `Checklist.present`, `missing` and `optional`: the types plus three combined items. */
export const CHECKLIST_ITEM_CODES = [
  ...DOCUMENT_TYPES,
  "itemised-bill",
  "estimate-or-package-letter",
  "implant-invoice-or-sticker",
] as const;
/** `GeneratedLetter.letterType`. */
export const LETTER_TYPES = [
  "itemised-bill-request",
  "billing-query-list",
  "implant-package-request",
  "revised-bill-or-refund",
  "grievance-escalation",
] as const;
/** `Checklist.pagePrompts[].prompt`. */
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

/** The report parts that carry a `state` (W16 step 3). */
export const REPORT_PARTS = [
  "summary",
  "billBreakdown",
  "findingsByCategory",
  "lineAppendix",
  "checks",
  "nextSteps",
  "billingDeskSummary",
] as const;

// ---------- small checks ----------

type Obj = Record<string, unknown>;

function isObj(value: unknown): value is Obj {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isStr(value: unknown): value is string {
  return typeof value === "string";
}

function isBool(value: unknown): value is boolean {
  return typeof value === "boolean";
}

function isWhole(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 0;
}

function oneOf<T extends string>(list: readonly T[], value: unknown): value is T {
  return typeof value === "string" && (list as readonly string[]).includes(value);
}

function arrayOf(value: unknown, item: (v: unknown) => boolean): value is unknown[] {
  return Array.isArray(value) && value.every(item);
}

function optional(value: unknown, check: (v: unknown) => boolean): boolean {
  return value === undefined || check(value);
}

/** True when `value` has exactly these keys (for the two small session answers). */
function exactKeys(value: Obj, keys: readonly string[]): boolean {
  const own = Object.keys(value);
  return own.length === keys.length && keys.every((k) => own.includes(k));
}

// ---------- the guards ----------

/** A C1 error body: `{ code, message }`. */
export function isErrorBody(value: unknown): value is { code: string; message: string } {
  return isObj(value) && isStr(value.code) && isStr(value.message);
}

/** `GET /progress`: the job state, the three flags, the failed pages and the steps. */
export function isProgress(value: unknown): value is Progress {
  return (
    isObj(value) &&
    oneOf(JOB_STATES, value.jobState) &&
    isBool(value.reportReady) &&
    isBool(value.firstLookReady) &&
    isBool(value.tooLong) &&
    isWhole(value.failedPages) &&
    arrayOf(
      value.steps,
      (s) => isObj(s) && oneOf(PROGRESS_STEPS, s.step) && oneOf(STEP_STATES, s.state),
    )
  );
}

function isFinding(value: unknown): boolean {
  return (
    isObj(value) &&
    isStr(value.findingId) &&
    oneOf(FINDING_CLASSES, value.classText) &&
    optional(value.mark, (m) => oneOf(FINDING_MARKS, m))
  );
}

/** `GET /report`: revision, purpose, every part with its state, and the findings' class and mark. */
export function isReportContent(value: unknown): value is ReportContent {
  if (!isObj(value)) return false;
  if (!(Number.isInteger(value.revision) && (value.revision as number) >= 1)) return false;
  if (!oneOf(RUN_PURPOSES, value.purpose)) return false;
  for (const part of REPORT_PARTS) {
    const p = value[part];
    if (!isObj(p) || !oneOf(PART_STATES, p.state)) return false;
  }
  const findings = value.findingsByCategory as Obj;
  const groups = findings.groups;
  const folded = findings.folded;
  return (
    arrayOf(groups, (g) => isObj(g) && arrayOf(g.findings, isFinding)) &&
    isObj(folded) &&
    arrayOf(folded.findings, isFinding)
  );
}

function isConfident(value: unknown): boolean {
  return isObj(value) && isStr(value.value) && optional(value.confirmed, isBool);
}

const CASE_FIELDS = [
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

/** `GET /case`: the mismatch flag, the stay answer and each shown value. */
export function isCaseView(value: unknown): value is CaseView {
  return (
    isObj(value) &&
    isBool(value.billStageMismatch) &&
    optional(value.billStage, (s) => oneOf(BILL_STAGES, s)) &&
    optional(value.detailsConfirmed, isBool) &&
    CASE_FIELDS.every((f) => optional(value[f], isConfident))
  );
}

function isLine(value: unknown): boolean {
  return (
    isObj(value) &&
    isStr(value.lineId) &&
    isBool(value.toConfirm) &&
    isBool(value.correctedByUser) &&
    optional(value.heldBy, (h) =>
      arrayOf(h, (x) => isObj(x) && oneOf(HELD_FIELDS, x.field) && isBool(x.needsValue)),
    )
  );
}

/** `GET /lines`: each line's ID, its held fields, and the lines to confirm and not read. */
export function isLinesView(value: unknown): value is LinesView {
  return (
    isObj(value) &&
    arrayOf(value.lines, isLine) &&
    arrayOf(value.toConfirm, isStr) &&
    arrayOf(value.unreadLines, (u) => isObj(u) && isWhole(u.sourcePage) && isStr(u.reason))
  );
}

/** One listed file: the fields the upload screen draws a row from (W7, BR4.7). */
export interface GuardedFile {
  readonly fileId: string;
  readonly uploadState: (typeof UPLOAD_STATES)[number];
  readonly sizeBytes: number;
  readonly documentType: string;
  readonly documentId?: string;
  readonly pageCount?: number;
  readonly attemptsLeft?: number;
  readonly refusalCode?: string;
  readonly [field: string]: unknown;
}

function isListedFile(f: unknown): boolean {
  return (
    isObj(f) &&
    isStr(f.fileId) &&
    oneOf(UPLOAD_STATES, f.uploadState) &&
    isWhole(f.sizeBytes) &&
    isStr(f.documentType) &&
    optional(f.documentId, isStr) &&
    optional(f.pageCount, isWhole) &&
    optional(f.attemptsLeft, isWhole) &&
    optional(f.refusalCode, isStr)
  );
}

/** `GET /uploads`: each file's ID, upload state, size, type, pages, attempts and refusal. */
export function isFileListing(value: unknown): value is { files: GuardedFile[] } {
  return isObj(value) && arrayOf(value.files, isListedFile);
}

/** `POST /uploads`: the file ID the server gave the announced file, and the chunk size. */
export function isAnnounced(value: unknown): value is { fileId: string; chunkSize: number } {
  return isObj(value) && isStr(value.fileId) && isWhole(value.chunkSize) && value.chunkSize > 0;
}

/** `GET /first-look`: the count and the topics. */
export function isFirstLook(value: unknown): value is FirstLook {
  return isObj(value) && isWhole(value.count) && arrayOf(value.topics, isStr);
}

/** `GET /letters/{letterType}`: the type and the four texts. */
export function isGeneratedLetter(value: unknown): value is GeneratedLetter {
  return (
    isObj(value) &&
    oneOf(LETTER_TYPES, value.letterType) &&
    isStr(value.title) &&
    isStr(value.body) &&
    isStr(value.disclaimer) &&
    isStr(value.text)
  );
}

/** `GET /checklist`: the three item lists, the stay answer and the page prompts. */
export function isChecklist(value: unknown): value is Checklist {
  return (
    isObj(value) &&
    optional(value.billStage, (s) => oneOf(BILL_STAGES, s)) &&
    arrayOf(value.present, isStr) &&
    arrayOf(value.missing, isStr) &&
    arrayOf(value.optional, isStr) &&
    arrayOf(value.pagePrompts, (p) => isObj(p) && oneOf(PAGE_PROMPT_KINDS, p.prompt))
  );
}

/** `GET /session/status`: the warning, the pause and the whole idle seconds. */
export function isIdleStatus(
  value: unknown,
): value is { idleSeconds: number; warn: boolean; paused: boolean } {
  return isObj(value) && isBool(value.warn) && isBool(value.paused) && isWhole(value.idleSeconds);
}

/** `POST /session`: an empty answer, or exactly `{ previousDeleted }`. */
export function isStartedResponse(
  value: unknown,
): value is undefined | { previousDeleted: boolean } {
  return (
    value === undefined ||
    (isObj(value) && exactKeys(value, ["previousDeleted"]) && isBool(value.previousDeleted))
  );
}

/** `POST /session/finish` and `DELETE /session`: exactly `{ deleted }`. */
export function isEndedResponse(value: unknown): value is { deleted: boolean } {
  return isObj(value) && exactKeys(value, ["deleted"]) && isBool(value.deleted);
}

/** `GET /beta/reference-codes`: the codes to show. */
export function isReferenceCodes(value: unknown): value is { referenceCodes: string[] } {
  return isObj(value) && arrayOf(value.referenceCodes, isStr);
}

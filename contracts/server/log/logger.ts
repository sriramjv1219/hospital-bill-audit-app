import "server-only";
import pino, { type DestinationStream, type Logger } from "pino";
import type { ErrorCode } from "@/contracts/types/errors";
import type {
  AccessLogId,
  ChangeId,
  CheckRunId,
  JobId,
  ReportId,
  StaffId,
  TestBillId,
  UploadId,
} from "@/contracts/types/ids";
import type { IdKind } from "@/contracts/types/ids";
import { isErrorCode } from "@/contracts/server/errors/registry";
import { ID_KIND_NAMES, idPattern } from "@/contracts/server/ids/kinds";
import {
  ALERT_EVENTS,
  LOG_EVENTS,
  LOG_STEPS,
  type AlertEvent,
  type LogEvent,
  type LogLevel,
  type LogStep,
} from "@/contracts/server/log/events";

/**
 * The fields a log line may carry (NFR8.1; security-design.md section 5). Anything else is
 * dropped before writing, and so is a value of the wrong form.
 */
export interface LogFields {
  code?: ErrorCode;
  step?: LogStep;
  durationMs?: number;
  count?: number;
  ruleLibraryVersion?: string;
  correlationId?: string;
  jobId?: JobId;
  checkRunId?: CheckRunId;
  reportId?: ReportId;
  staffId?: StaffId;
  testBillId?: TestBillId;
  changeId?: ChangeId;
  /** A check ID; kept only when the registered value check accepts it (CN-9). */
  checkId?: string;
  /** A reason code; kept only when the registered value check accepts it (CN-9). */
  reasonCode?: string;
  /** A reader name; kept only when the registered value check accepts it (CN-9). */
  readerName?: string;
  /** A reader version; kept only when the registered value check accepts it (CN-9). */
  readerVersion?: string;
  /** How a library change came about (CN-13); kept only when the registered value check accepts it. */
  changeKind?: string;
  /** The access-log entry an audit copy carries (CN-15). */
  accessLogId?: AccessLogId;
  /** When the access-log entry was written, a UTC instant (CN-15; audit copy only). */
  entryAt?: string;
  /** An access-log action (CN-15); kept only when the registered value check accepts it. */
  accessAction?: string;
  /** An access-log target type (CN-15); kept only when the registered value check accepts it. */
  accessTargetType?: string;
  /** An access-log target: an ID or a snapshot label (CN-15); kept only when its check accepts it. */
  accessTargetId?: string;
  /** An access-log outcome (CN-15); kept only when the registered value check accepts it. */
  accessOutcome?: string;
  /** An access-log channel (CN-15); kept only when the registered value check accepts it. */
  accessChannel?: string;
  /** An access-log marker (CN-16): only `anonymised`; kept only when the registered check accepts it. */
  accessMarker?: string;
  /** A figure between 0 and 1, such as an accuracy or a precision (CN-17). */
  fraction?: number;
  /** The name of an accuracy figure (CN-17); kept only when the registered value check accepts it. */
  figure?: string;
  /** An accuracy run ID (CN-17); kept only when the registered value check accepts it. */
  runId?: string;
  /** A SHA-256 fingerprint, 64 lowercase hex characters (CN-17). */
  sha256?: string;
  /** An absolute file path on the builder's machine, of plain characters only (CN-17). */
  filePath?: string;
  /** How many bill lines a report build read (CN-23). */
  lineCount?: number;
  /** How many findings a report build made (CN-23). */
  findingCount?: number;
  /** How many findings a report build withheld (CN-23). */
  withheldCount?: number;
  /** A report revision number (CN-23). */
  revision?: number;
  /** A finding field or fact name (CN-23); kept only when the registered value check accepts it. */
  fieldName?: string;
  /** A letter template ID (CN-23); kept only when the registered value check accepts it. */
  templateId?: string;
  /** An escalation-ladder step key (CN-23); kept only when the registered value check accepts it. */
  stepKey?: string;
  /** A check run's purpose (CN-23); kept only when the registered value check accepts it. */
  runPurpose?: string;
  /** A letter type (CN-23); kept only when the registered value check accepts it. */
  letterType?: string;
  /** A feedback-insights operation (CN-38); kept only when the registered value check accepts it. */
  feedbackOperation?: string;
  /** Records past their delete-by time by more than 5 minutes (CN-38, `record-store.gauges`). */
  pastDue5m?: number;
  /** Records past their delete-by time by more than 1 hour (CN-38). */
  pastDue1h?: number;
  /** Consented records held (CN-38). */
  recordCount?: number;
  /** Rating group rows held (CN-38). */
  groupRowCount?: number;
  /** The record store's size in bytes (CN-38). */
  storeBytes?: number;
  /** Hours since the record store's last upkeep (CN-38). */
  cleanupAgeHours?: number;
  /**
   * The record store's clock offset in whole seconds (CN-38). The only signed number field: the
   * offset may be behind or ahead, within the bound `record_clock` enforces.
   */
  clockOffsetSeconds?: number;
  /** A test-set upload session (CN-48). */
  uploadId?: UploadId;
  /** A test-set operation name (CN-48); kept only when the registered value check accepts it. */
  testSetOperation?: string;
  /** A test-set outcome or state, such as a render outcome (CN-48); kept only when checked. */
  testSetOutcome?: string;
  /** Items a test-set job run looked at (CN-48, Bolt 25; BR11.6). */
  itemsExamined?: number;
  /** Items a test-set job run changed (CN-48, Bolt 25; BR11.6). */
  itemsChanged?: number;
  /** Items a test-set job run failed on (CN-48, Bolt 25; BR11.6). */
  itemsFailed?: number;
  /** Quarantined originals past their delete-by time (`test_set_quarantine_past_due`). */
  quarantinePastDue?: number;
  /** Originals the render job stopped trying (`test_set_render_gave_up`). */
  renderGaveUp?: number;
  /** Withdrawals not yet complete (`test_set_withdrawals_open`). */
  withdrawalsOpen?: number;
  /** Age in seconds of the oldest open withdrawal (`test_set_withdrawal_oldest_age_s`). */
  withdrawalOldestAgeS?: number;
  /** Renderer permits held now (CN-DI2, `document_intake_renderer_permits_held`). */
  permitsHeld?: number;
  /** How long a cut waited for its renderer permit, in ms (CN-DI2). */
  permitWaitMs?: number;
  /** Pages a renderer answered (CN-DI2). */
  pageCount?: number;
  /** Parts a cut wrote (CN-DI2). */
  partCount?: number;
  /** A document-intake operation (CN-DI2); kept only when the registered value check accepts it. */
  intakeOperation?: string;
  /** A document-intake outcome (CN-DI2); kept only when the registered value check accepts it. */
  intakeOutcome?: string;
  /** `yes` when the call waited for a cut under way (CN-DI2); kept only when checked. */
  intakeWaited?: string;
  /** `yes` when a completion arrived in a burst (CN-DI2); kept only when checked. */
  intakeBurst?: string;
  /** An intake renderer mode (CN-DI2); kept only when the registered value check accepts it. */
  rendererMode?: string;
  /** An intake renderer outcome (CN-DI2); kept only when the registered value check accepts it. */
  rendererOutcome?: string;
  /** Why an intake call answered busy (CN-DI2); kept only when checked. */
  busyReason?: string;
  /** Why a started cut was put back (CN-DI2); kept only when checked. */
  revertReason?: string;
  /** What a deletion was for (CN-DI2); kept only when checked. */
  deletionKind?: string;
  /** Whether a document-intake call came from the external probe (R-06): `yes` or `no`; checked. */
  intakeProbe?: string;
  /** A document-intake upload state, for the files-by-state gauge (CN-DI2); checked. */
  intakeState?: string;
  /** Sessions the clean-up job deleted in one run (document-intake, CN-DI2). */
  sessionsDeleted?: number;
  /** Sessions the clean-up job asked about in one run (CN-DI2). */
  sessionsExamined?: number;
  /** Files refused TIMED_OUT at the 24-hour cap in one run (CN-DI2). */
  filesPastCap?: number;
  /** Stuck cuts reset in one run (CN-DI2). */
  cutsReset?: number;
  /** Files whose `cleanupPending` was finished in one run (R-04; CN-DI2). */
  cleanupsDone?: number;
  /** Keys deleted because no record needs them any more, in one run (CN-DI2). */
  strayKeysDeleted?: number;
  /** Rate-count rows, renderer tickets and arrival rows expired in one run (CN-DI2). */
  rowsExpired?: number;
  /** Age of the oldest byte held, in seconds (CN-DI2, `document_intake_oldest_byte_age_seconds`). */
  oldestByteAgeS?: number;
  /** Bytes held in the intake area (CN-DI2, `document_intake_bytes_held`). */
  bytesHeld?: number;
  /** The intake area's planned quota in bytes, for the 80% alert (CN-DI2). */
  quotaBytes?: number;
  /** Seconds since the previous successful sweep run of this process (CN-DI2). */
  sinceLastSweepS?: number;
  /** `typed` or `photo` on a session milestone (CN-CP5); kept only when the registered check accepts it. */
  billKind?: string;
  /** `first`, `follow-up` or `retry` on a job end (CN-CP5); kept only when checked. */
  jobKind?: string;
  /** A job's start point, `read`, `bill-model` or `checks` (CN-CP5); kept only when checked. */
  fromStep?: string;
  /**
   * Why a session ended (session-privacy CN-SP13): `finished`, `idle` or `discarded` only, from the
   * contracts' own closed list; any other value, such as a called unit's reason text, is dropped.
   */
  reason?: (typeof SESSION_END_REASONS)[number];
  /** Calls of a minute that answered INTERNAL or STORE_UNAVAILABLE, or owner calls that failed. */
  failed?: number;
  /** Sessions a sweep run worked on (session-privacy `session.sweep`). */
  processed?: number;
}

/** The values the `reason` field takes (session-privacy CN-SP13; D-CD13). */
export const SESSION_END_REASONS = ["finished", "idle", "discarded"] as const;
const END_REASON_SET: ReadonlySet<string> = new Set(SESSION_END_REASONS);

/** The whole-number count fields beside `count` (CN-23, CN-38). */
const COUNT_FIELDS = [
  "lineCount",
  "findingCount",
  "withheldCount",
  "revision",
  // feedback-insights `record-store.gauges` (CN-38).
  "pastDue5m",
  "pastDue1h",
  "recordCount",
  "groupRowCount",
  "storeBytes",
  "cleanupAgeHours",
  // test-set-quality job runs and gauges (CN-48, Bolt 25).
  "itemsExamined",
  "itemsChanged",
  "itemsFailed",
  "quarantinePastDue",
  "renderGaveUp",
  "withdrawalsOpen",
  "withdrawalOldestAgeS",
  // document-intake (CN-DI2): permits held, permit wait, pages and parts of a cut.
  "permitsHeld",
  "permitWaitMs",
  "pageCount",
  "partCount",
  // document-intake Group 4 (CN-DI2): the clean-up job's counts and the health gauges.
  "sessionsDeleted",
  "sessionsExamined",
  "filesPastCap",
  "cutsReset",
  "cleanupsDone",
  "strayKeysDeleted",
  "rowsExpired",
  "oldestByteAgeS",
  "bytesHeld",
  "quotaBytes",
  "sinceLastSweepS",
  // session-privacy (CN-SP13; observability-design sections 1 and 2; R-10): failed calls or owner
  // calls, and the sessions a sweep run worked on.
  "failed",
  "processed",
] as const;

/**
 * The largest clock offset a log line keeps, in seconds either way (CN-38): the bound the record
 * store's `record_clock` table itself enforces.
 */
const MAX_CLOCK_OFFSET_SECONDS = 40_000_000;

/**
 * The label fields whose values a provider unit checks (change note CN-9). The contracts
 * unit never imports a provider: the provider registers its own value check here at start-up
 * (bill-analysis registers its approved-reader list, its check IDs and its reason codes). A
 * label with no registered check is always dropped (NFR8.1).
 */
export const VALIDATED_LABELS = [
  "checkId",
  "reasonCode",
  "readerName",
  "readerVersion",
  "changeKind",
  "accessAction",
  "accessTargetType",
  "accessTargetId",
  "accessOutcome",
  "accessChannel",
  "accessMarker",
  "figure",
  "runId",
  // findings-report (CN-23).
  "fieldName",
  "templateId",
  "stepKey",
  "runPurpose",
  "letterType",
  // feedback-insights (CN-38).
  "feedbackOperation",
  // test-set-quality (CN-48).
  "testSetOperation",
  "testSetOutcome",
  // document-intake (CN-DI2; observability-design section 3).
  "intakeOperation",
  "intakeOutcome",
  "intakeWaited",
  "intakeBurst",
  "rendererMode",
  "rendererOutcome",
  "busyReason",
  "revertReason",
  "deletionKind",
  // document-intake Group 4 (CN-DI2; R-06): the probe label and the files-by-state gauge.
  "intakeProbe",
  "intakeState",
  // case-processing (CN-CP5; observability-design section 5).
  "billKind",
  "jobKind",
  "fromStep",
] as const;
/** A label field whose value a provider unit checks (CN-9). */
export type ValidatedLabel = (typeof VALIDATED_LABELS)[number];

/** The units that register value checks (CN-29). */
export const LOG_VALUE_UNITS = [
  "bill-analysis",
  "findings-report",
  "rules-access",
  "accuracy-runner",
  "feedback-insights",
  "test-set-quality",
  "document-intake",
  // case-processing (CN-CP5): reasonCode, billKind, jobKind and fromStep.
  "case-processing",
] as const;
/** A unit that registers value checks (CN-29). */
export type LogValueUnit = (typeof LOG_VALUE_UNITS)[number];

/** Per label, one check per registering unit (CN-29). */
const labelValidators = new Map<ValidatedLabel, Map<LogValueUnit, (value: string) => boolean>>();
const LABEL_PATTERN = /^[A-Za-z0-9._+-]{1,64}$/;

/**
 * Registers `unit`'s value check for one label field (CN-9, CN-29). Each unit keeps its own
 * check per label, and a value passes if any registered check for that label accepts it, so two
 * units that log the same label (bill-analysis's and feedback-insights's reason codes) never
 * overwrite each other. Registering again replaces only that unit's check. The value must also be
 * a short label (letters, digits, `.`, `_`, `+`, `-`, at most 64 characters), whatever the checks
 * say.
 */
export function registerLogValueValidator(
  unit: LogValueUnit,
  label: ValidatedLabel,
  accepts: (value: string) => boolean,
): void {
  let checks = labelValidators.get(label);
  if (!checks) {
    checks = new Map();
    labelValidators.set(label, checks);
  }
  checks.set(unit, accepts);
}

/** Removes every registered value check (tests). */
export function clearLogValueValidators(): void {
  labelValidators.clear();
}

function acceptedLabel(label: ValidatedLabel, value: unknown): value is string {
  if (typeof value !== "string" || !LABEL_PATTERN.test(value)) return false;
  const checks = labelValidators.get(label);
  if (!checks) return false;
  for (const accepts of checks.values()) {
    try {
      if (accepts(value) === true) return true;
    } catch {
      // A check that throws accepts nothing; another unit's check may still accept the value.
    }
  }
  return false;
}

/** Record-ID fields allowed in logs: non-session kinds, plus JobId (security-design.md). */
const ID_FIELDS: Record<string, IdKind> = {
  jobId: "JobId",
  checkRunId: "CheckRunId",
  reportId: "ReportId",
  staffId: "StaffId",
  testBillId: "TestBillId",
  changeId: "ChangeId",
  accessLogId: "AccessLogId",
  uploadId: "UploadId",
};

const ANY_ID_PATTERNS = ID_KIND_NAMES.map(idPattern);
const CORRELATION_PATTERN = /^req_[A-Za-z0-9_-]{22}$/;
const VERSION_PATTERN = /^[A-Za-z0-9._-]{1,64}$/;
/** An absolute path of plain characters (CN-17): no quotes, controls or other punctuation. */
const FILE_PATH_PATTERN = /^\/[A-Za-z0-9 ._/-]{1,1023}$/;
/** A SHA-256 fingerprint (CN-17). */
const SHA256_PATTERN = /^[0-9a-f]{64}$/;
/** A UTC instant with millisecond precision, as the store writes it (CN-15). */
const INSTANT_PATTERN = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?Z$/;
const STEP_SET: ReadonlySet<string> = new Set(LOG_STEPS);

function isCount(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0;
}

function looksLikeAnyId(value: string): boolean {
  return ANY_ID_PATTERNS.some((pattern) => pattern.test(value));
}

/** Keeps only allow-listed fields with values of the allowed form (NFR8.1, BR3.4). */
export function filterFields(fields: unknown): LogFields {
  if (typeof fields !== "object" || fields === null) return {};
  const input = fields as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  if (isErrorCode(input.code)) out.code = input.code;
  if (typeof input.step === "string" && STEP_SET.has(input.step)) out.step = input.step;
  if (typeof input.reason === "string" && END_REASON_SET.has(input.reason)) {
    out.reason = input.reason;
  }
  if (isCount(input.durationMs)) out.durationMs = Math.round(input.durationMs);
  if (isCount(input.count) && Number.isInteger(input.count)) out.count = input.count;
  for (const field of COUNT_FIELDS) {
    const value = input[field];
    if (isCount(value) && Number.isInteger(value)) out[field] = value;
  }
  const offset = input.clockOffsetSeconds;
  if (
    typeof offset === "number" &&
    Number.isInteger(offset) &&
    Math.abs(offset) <= MAX_CLOCK_OFFSET_SECONDS
  ) {
    out.clockOffsetSeconds = offset;
  }
  const version = input.ruleLibraryVersion;
  if (typeof version === "string" && VERSION_PATTERN.test(version) && !looksLikeAnyId(version)) {
    out.ruleLibraryVersion = version;
  }
  const correlation = input.correlationId;
  if (typeof correlation === "string" && CORRELATION_PATTERN.test(correlation)) {
    out.correlationId = correlation;
  }
  if (
    typeof input.fraction === "number" &&
    Number.isFinite(input.fraction) &&
    input.fraction >= 0 &&
    input.fraction <= 1
  ) {
    out.fraction = input.fraction;
  }
  if (typeof input.sha256 === "string" && SHA256_PATTERN.test(input.sha256)) {
    out.sha256 = input.sha256;
  }
  if (typeof input.filePath === "string" && FILE_PATH_PATTERN.test(input.filePath)) {
    out.filePath = input.filePath;
  }
  if (typeof input.entryAt === "string" && INSTANT_PATTERN.test(input.entryAt)) {
    out.entryAt = input.entryAt;
  }
  for (const [field, kind] of Object.entries(ID_FIELDS)) {
    const value = input[field];
    if (typeof value === "string" && idPattern(kind).test(value)) out[field] = value;
  }
  for (const label of VALIDATED_LABELS) {
    const value = input[label];
    if (acceptedLabel(label, value)) out[label] = value;
  }
  return out as LogFields;
}

let destination: DestinationStream | undefined;
let logger: Logger = createLogger();

function createLogger(): Logger {
  const options = {
    base: null,
    timestamp: pino.stdTimeFunctions.isoTime,
    formatters: { level: (label: string) => ({ level: label }) },
  };
  return destination ? pino(options, destination) : pino(options);
}

/**
 * Points the logger at another destination; tests use an in-memory one to capture lines.
 * `undefined` restores standard output.
 */
export function setLogDestination(next: DestinationStream | undefined): void {
  destination = next;
  logger = createLogger();
}

const EVENT_SET: ReadonlySet<string> = new Set(Object.keys(LOG_EVENTS));
const ALERT_SET: ReadonlySet<string> = new Set(ALERT_EVENTS);

/** Writes one line; the single place that calls pino. */
function writeLine(level: LogLevel, event: string, fields: LogFields, extra: object = {}): void {
  logger[level]({ event, ...fields, ...extra });
}

/**
 * The only logging entry point (NFR8.1): a fixed event name from the closed list and
 * allow-listed fields. An unknown event writes `log.rejected-event` instead.
 */
export function log(event: LogEvent, fields: LogFields = {}): void {
  if (!EVENT_SET.has(event)) {
    writeLine("warn", "log.rejected-event", {});
    return;
  }
  writeLine(LOG_EVENTS[event], event, filterFields(fields));
}

/**
 * Logs an unexpected fault as `INTERNAL` with a stack trace whose message is replaced by
 * the event name, so no input value travels inside it (security-design.md section 5).
 */
export function logFault(event: LogEvent, error: unknown, fields: LogFields = {}): void {
  const frames =
    error instanceof Error && typeof error.stack === "string"
      ? error.stack.split("\n").filter((line) => /^\s+at /.test(line))
      : [];
  const stack = [`Error: ${event}`, ...frames].join("\n");
  writeLine(
    "error",
    EVENT_SET.has(event) ? event : "unit.fault",
    {
      ...filterFields(fields),
      code: "INTERNAL",
    },
    { stack },
  );
}

/** Writes an alert line through the same logger; used only by `alerts.ts`. */
export function writeAlert(event: AlertEvent, fields: LogFields = {}): void {
  if (!ALERT_SET.has(event)) {
    writeLine("warn", "log.rejected-event", {});
    return;
  }
  writeLine("error", event, filterFields(fields), { alert: true });
}

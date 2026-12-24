import "server-only";
import type { Millis } from "@/units/case-processing/boundary";
import type {
  ProcessingJobRecord,
  SessionProcessingRecord,
} from "@/units/case-processing/model/records";
import type { JobPatch, SessionPatch } from "@/units/case-processing/store/store";

/*
 * Rows of `case_processing.processing_job` and `session_processing` to records and back
 * (code-generation Step 13). One table of field, column and kind for each record, so an insert, a
 * patch and a read can never disagree on a column. A null column is an absent optional field; a
 * `null` in a patch clears the column. Instants are milliseconds in records and `timestamptz` in
 * the store; the pool's type parser turns them back into milliseconds.
 */

type Kind = "text" | "ms" | "bool" | "int" | "textArray" | "json";

/** Field, column and kind of every job field. */
export const JOB_COLUMNS = {
  jobId: ["job_id", "text"],
  sessionId: ["session_id", "text"],
  kind: ["kind", "text"],
  state: ["state", "text"],
  fromStep: ["from_step", "text"],
  onlyFileIds: ["only_file_ids", "textArray"],
  queuedAt: ["queued_at", "ms"],
  requeuedAt: ["requeued_at", "ms"],
  startedAt: ["started_at", "ms"],
  finishedAt: ["finished_at", "ms"],
  steps: ["steps", "json"],
  currentStep: ["current_step", "text"],
  runFileIds: ["run_file_ids", "textArray"],
  originalsReleased: ["originals_released", "bool"],
  pagesAnswered: ["pages_answered", "textArray"],
  failedPages: ["failed_pages", "int"],
  hasPhotoPages: ["has_photo_pages", "bool"],
  checkRunId: ["check_run_id", "text"],
  runPurpose: ["run_purpose", "text"],
  findingsRevision: ["findings_revision", "int"],
  ruleLibraryVersion: ["rule_library_version", "text"],
  resumeCount: ["resume_count", "int"],
  leaseHolder: ["lease_holder", "text"],
  leaseToken: ["lease_token", "int"],
  leaseExpiresAt: ["lease_expires_at", "ms"],
  stopRequested: ["stop_requested", "bool"],
  failureCode: ["failure_code", "text"],
  releaseMarker: ["release_marker", "bool"],
  recordedEnd: ["recorded_end", "text"],
} as const satisfies Record<keyof ProcessingJobRecord, readonly [string, Kind]>;

/** Field, column and kind of every SessionProcessing field. */
export const SESSION_COLUMNS = {
  sessionId: ["session_id", "text"],
  ruleLibraryVersion: ["rule_library_version", "text"],
  rulesFromFallback: ["rules_from_fallback", "bool"],
  photoPagesSeen: ["photo_pages_seen", "bool"],
  revision: ["revision", "int"],
  firstLookReadyAt: ["first_look_ready_at", "ms"],
  reportReadyAt: ["report_ready_at", "ms"],
  createdAt: ["created_at", "ms"],
  idleSince: ["idle_since", "ms"],
  idleMs: ["idle_ms", "int"],
} as const satisfies Record<keyof SessionProcessingRecord, readonly [string, Kind]>;

type Columns = Readonly<Record<string, readonly [string, Kind]>>;

/** A record value as a query parameter. */
function toParam(kind: Kind, value: unknown): unknown {
  if (value === undefined || value === null) return null;
  if (kind === "ms") return new Date(value as Millis);
  if (kind === "json") return JSON.stringify(value);
  return value;
}

/** A column value as a record value; undefined for a null column. */
function fromColumn(kind: Kind, value: unknown): unknown {
  if (value === null || value === undefined) return undefined;
  if (kind === "int" || kind === "ms") return Number(value);
  return value;
}

function fromRow<T>(columns: Columns, row: Record<string, unknown>): T {
  const record: Record<string, unknown> = {};
  for (const [field, [column, kind]] of Object.entries(columns)) {
    const value = fromColumn(kind, row[column]);
    if (value !== undefined) record[field] = value;
  }
  return record as T;
}

/** A job row as a record. */
export const jobFromRow = (row: Record<string, unknown>): ProcessingJobRecord =>
  fromRow<ProcessingJobRecord>(JOB_COLUMNS, row);

/** A SessionProcessing row as a record. */
export const sessionFromRow = (row: Record<string, unknown>): SessionProcessingRecord =>
  fromRow<SessionProcessingRecord>(SESSION_COLUMNS, row);

/** The column list and parameters of an insert. */
export interface InsertParts {
  readonly columns: string;
  readonly placeholders: string;
  readonly values: unknown[];
}

function insertParts(columns: Columns, record: object, castJson = true): InsertParts {
  const names: string[] = [];
  const placeholders: string[] = [];
  const values: unknown[] = [];
  for (const [field, [column, kind]] of Object.entries(columns)) {
    const value = (record as Record<string, unknown>)[field];
    if (value === undefined) continue;
    names.push(column);
    values.push(toParam(kind, value));
    placeholders.push(`$${values.length}${kind === "json" && castJson ? "::jsonb" : ""}`);
  }
  return { columns: names.join(", "), placeholders: placeholders.join(", "), values };
}

/** The insert parts of a job record. */
export const jobInsert = (record: ProcessingJobRecord): InsertParts =>
  insertParts(JOB_COLUMNS, record);

/** The insert parts of a SessionProcessing record. */
export const sessionInsert = (record: SessionProcessingRecord): InsertParts =>
  insertParts(SESSION_COLUMNS, record);

/** The SET list of a patch, numbering its parameters from `firstParam`. */
export interface SetParts {
  readonly set: string[];
  readonly values: unknown[];
}

function setParts(columns: Columns, patch: object, firstParam: number): SetParts {
  const set: string[] = [];
  const values: unknown[] = [];
  for (const [field, value] of Object.entries(patch)) {
    if (value === undefined) continue;
    const entry = columns[field];
    if (!entry) throw new Error("a patch names an unknown field");
    const [column, kind] = entry;
    values.push(toParam(kind, value));
    set.push(`${column} = $${firstParam + values.length - 1}${kind === "json" ? "::jsonb" : ""}`);
  }
  return { set, values };
}

/** The SET list of a job patch. */
export const jobSet = (patch: JobPatch, firstParam: number): SetParts =>
  setParts(JOB_COLUMNS, patch, firstParam);

/** The SET list of a SessionProcessing patch. */
export const sessionSet = (patch: SessionPatch, firstParam: number): SetParts =>
  setParts(SESSION_COLUMNS, patch, firstParam);

/** The select list that reads every job column. */
export const JOB_SELECT = Object.values(JOB_COLUMNS)
  .map(([column]) => column)
  .join(", ");

/** The select list that reads every SessionProcessing column. */
export const SESSION_SELECT = Object.values(SESSION_COLUMNS)
  .map(([column]) => column)
  .join(", ");

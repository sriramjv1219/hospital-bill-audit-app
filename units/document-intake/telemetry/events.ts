// document-intake's log lines and their closed label lists (code-generation Step 19; observability-
// design sections 1 and 3; NFR18.1, NFR18.4). Every metric of Group 1 is read from these lines by
// the log and alert service: calls and durations by operation and outcome with `waited`, completion
// durations with `burst` and `outcome`, refusals by code, busy answers by reason, permits held,
// renderer calls by mode and outcome with their durations, permit wait, and reverted cuts by
// reason. Labels come only from the lists below, registered with the contracts logger, so no
// session, file, document or page ID, file name, password, title or text can reach a line.
import "@/units/document-intake/boundary";
import type { ErrorCode, Failure } from "@/contracts/types/errors";
import { log, registerLogValueValidator } from "@/contracts/server/log/logger";
import { LOCK_BUSY_REASON } from "@/units/document-intake/store/store";
import { BUSY_QUEUE_FULL, BUSY_WAIT } from "@/units/document-intake/render/permits";

/** The operations a call line names (C8, Groups 1 to 3). */
export const INTAKE_OPERATIONS = [
  "setBillStage",
  "checklist",
  "announceFile",
  "listFiles",
  "receivedOffset",
  "appendChunk",
  "completeFile",
  "removeFile",
  "unlockPdf",
  "setDocumentType",
  "keepFile",
  "billModelInputs",
  "recordBillModelResults",
  "pagesToProcess",
  "pageImage",
  "recordReadResults",
  "skipReupload",
  "releaseOriginal",
  "deleteSessionData",
] as const;
/** An operation a call line names. */
export type IntakeOperation = (typeof INTAKE_OPERATIONS)[number];

/** A call's outcome (observability-design `document_intake_calls_total`). */
export const CALL_OUTCOMES = ["ok", "refused", "busy", "unavailable", "internal"] as const;
/** A call's outcome. */
export type CallOutcome = (typeof CALL_OUTCOMES)[number];

/** The designed busy reasons (R-17). */
export const BUSY_REASONS = [
  "renderer-queue-full",
  "renderer-wait",
  "cut-wait",
  "lock-wait",
] as const;
/** A designed busy reason. */
export type BusyReason = (typeof BUSY_REASONS)[number];

/** The reason a bounded wait on a cut under way gives up (reliability-design section 5). */
export const CUT_WAIT_REASON = "cut under way";

/** The renderer modes and outcomes (`document_intake_render_total`). */
export const RENDER_MODES = ["intake-inspect", "intake-cut"] as const;
export const RENDER_OUTCOMES = [
  "ok",
  "damaged",
  "timeout",
  "memory",
  "wrong-password",
  "too-many-pages",
  "encrypted",
  "unreachable",
  "store-error",
] as const;

/** Why a started cut was put back (`document_intake_cut_reverted_total`). */
export const REVERT_REASONS = ["renderer-unreachable", "store-error", "commit-lost"] as const;
/** A revert reason. */
export type RevertReason = (typeof REVERT_REASONS)[number];

/** The deletion kinds and outcomes (`document_intake_deletions_total`). */
export const DELETION_KINDS = [
  "release",
  "removal",
  "refusal",
  "session",
  "cap",
  "stuck-reset",
] as const;
export const DELETION_OUTCOMES = ["confirmed", "retried"] as const;
/** A deletion kind. */
export type DeletionKind = (typeof DELETION_KINDS)[number];

const YES_NO = ["yes", "no"] as const;

/** Registers this unit's label checks with the contracts logger. Safe to call more than once. */
export function registerDocumentIntakeLabels(): void {
  const lists: [Parameters<typeof registerLogValueValidator>[1], readonly string[]][] = [
    ["intakeOperation", INTAKE_OPERATIONS],
    ["intakeOutcome", [...CALL_OUTCOMES, ...DELETION_OUTCOMES]],
    ["intakeWaited", YES_NO],
    ["intakeBurst", YES_NO],
    ["rendererMode", RENDER_MODES],
    ["rendererOutcome", RENDER_OUTCOMES],
    ["busyReason", BUSY_REASONS],
    ["revertReason", REVERT_REASONS],
    ["deletionKind", DELETION_KINDS],
  ];
  for (const [label, values] of lists) {
    const allowed = new Set(values);
    registerLogValueValidator("document-intake", label, (v) => allowed.has(v));
  }
}

/** The designed busy reason of a failure, or `undefined` when it is not a designed busy answer. */
export function busyReasonOf(failure: Failure): BusyReason | undefined {
  if (failure.error.code !== "STORE_UNAVAILABLE") return undefined;
  switch (failure.error.reason) {
    case BUSY_QUEUE_FULL:
      return "renderer-queue-full";
    case BUSY_WAIT:
      return "renderer-wait";
    case LOCK_BUSY_REASON:
      return "lock-wait";
    case CUT_WAIT_REASON:
      return "cut-wait";
    default:
      return undefined;
  }
}

/** The outcome label of an answer. */
export function outcomeOf(result: {
  readonly ok: boolean;
  readonly error?: { readonly code: ErrorCode };
}): CallOutcome {
  if (result.ok) return "ok";
  const failure = result as Failure;
  if (busyReasonOf(failure)) return "busy";
  if (failure.error.code === "STORE_UNAVAILABLE") return "unavailable";
  if (failure.error.code === "INTERNAL") return "internal";
  return "refused";
}

/** One call line, plus the refusal or busy line it implies. */
export function logCall(
  operation: IntakeOperation,
  result: { readonly ok: boolean; readonly error?: { readonly code: ErrorCode } },
  durationMs: number,
  waited: boolean,
): void {
  const outcome = outcomeOf(result);
  log("document-intake.call", {
    intakeOperation: operation,
    intakeOutcome: outcome,
    intakeWaited: waited ? "yes" : "no",
    durationMs,
    ...(result.ok ? {} : { code: (result as Failure).error.code }),
  });
  if (outcome === "busy") {
    log("document-intake.busy", {
      intakeOperation: operation,
      busyReason: busyReasonOf(result as Failure),
    });
  }
}

/** One completion line (`document_intake_completion_duration_seconds`). */
export function logCompletion(
  result: { readonly ok: boolean; readonly error?: { readonly code: ErrorCode } },
  durationMs: number,
  burst: boolean,
): void {
  log("document-intake.completion", {
    intakeOutcome: outcomeOf(result),
    intakeBurst: burst ? "yes" : "no",
    durationMs,
    ...(result.ok ? {} : { code: (result as Failure).error.code }),
  });
}

/** One renderer call line, with the request ID passed to the renderer's header. */
export function logRender(input: {
  readonly mode: (typeof RENDER_MODES)[number];
  readonly outcome: (typeof RENDER_OUTCOMES)[number];
  readonly durationMs: number;
  readonly permitWaitMs: number;
  readonly runs: number;
  readonly pageCount?: number;
  readonly partCount?: number;
  readonly requestId: string;
}): void {
  log("document-intake.render", {
    rendererMode: input.mode,
    rendererOutcome: input.outcome,
    durationMs: input.durationMs,
    permitWaitMs: input.permitWaitMs,
    count: input.runs,
    ...(input.pageCount !== undefined ? { pageCount: input.pageCount } : {}),
    ...(input.partCount !== undefined ? { partCount: input.partCount } : {}),
    correlationId: input.requestId,
  });
}

/** One reverted-cut line. */
export function logRevert(reason: RevertReason, cleanupPending: boolean): void {
  log("document-intake.cut-reverted", { revertReason: reason, count: cleanupPending ? 1 : 0 });
}

/** One deletion line. */
export function logDeletion(kind: DeletionKind, confirmed: boolean, keys: number): void {
  log("document-intake.deletion", {
    deletionKind: kind,
    intakeOutcome: confirmed ? "confirmed" : "retried",
    count: keys,
  });
}

/** The permits-held gauge line. */
export function logPermitsHeld(held: number): void {
  log("document-intake.permits", { permitsHeld: held });
}

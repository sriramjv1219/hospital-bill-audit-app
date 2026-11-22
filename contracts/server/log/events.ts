import "server-only";

/** Log levels the logger writes. */
export type LogLevel = "info" | "warn" | "error";

/**
 * The closed list of log events, each with its level (NFR8.1). Messages are these fixed
 * names, chosen by the code and never built from input.
 */
export const LOG_EVENTS = {
  "unit.fault": "error",
  "unit.failure": "warn",
  "session.started": "info",
  "session.ending": "info",
  "session.ended": "info",
  "upload.completed": "info",
  "original.released": "info",
  "job.started": "info",
  "job.step-done": "info",
  "job.step-failed": "warn",
  "job.cancelled": "info",
  "job.completed": "info",
  "page.read-failed": "warn",
  "retry.attempt-failed": "warn",
  "scheduled-job.ran": "info",
  "scheduled-job.skipped": "info",
  "route.failure": "warn",
  "route.fault": "error",
  "route.unhandled-code": "error",
  "route.origin-rejected": "warn",
  "log.rejected-event": "warn",
} as const satisfies Record<string, LogLevel>;

/** A log event from the closed list (NFR8.1). */
export type LogEvent = keyof typeof LOG_EVENTS;

/** The closed list of alert events (BR5.6, BR6.4, BR7.2, R-02). */
export const ALERT_EVENTS = [
  "alert.owner-delete-failed",
  "alert.job-cancel-failed",
  "alert.beta-handover-failed",
  "alert.consented-record-dropped",
  "alert.scheduled-job-failed",
  "alert.scheduled-job-missed",
] as const;

/** An alert event from the closed list (BR5.6, BR6.4, BR7.2). */
export type AlertEvent = (typeof ALERT_EVENTS)[number];

/** The closed list of step names a log line may carry in its `step` field. */
export const LOG_STEPS = [
  "read",
  "bill-model",
  "checks",
  "findings",
  "report",
  "release-original",
  "beta-handover",
  "cancel-job",
  "consented-record",
  "delete-document-intake",
  "delete-bill-analysis",
  "delete-case-processing",
  "delete-findings-report",
  "delete-feedback-insights",
  "delete-own-entries",
  "session-idle-sweep",
  "consented-record-deletion",
  "store-call",
  "owner-deletion",
  "bill-reader",
] as const;

/** A step name a log line may carry (NFR8.1). */
export type LogStep = (typeof LOG_STEPS)[number];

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
  // A scheduled-job run whose run lock could not be renewed (case-processing TS-4; reliability-design
  // section 6): the job's stop signal is fired; the step name only.
  "scheduled-job.lock-lost": "warn",
  "route.failure": "warn",
  "route.fault": "error",
  "route.unhandled-code": "error",
  "route.origin-rejected": "warn",
  "log.rejected-event": "warn",
  // bill-analysis (change note CN-9; bill-analysis security-design.md sections 6, 11 and 12).
  "reader.page.pdf.ok": "info",
  "reader.page.pdf.failed": "warn",
  "reader.page.ocr.ok": "info",
  "reader.page.ocr.failed": "warn",
  "reader.probe.ok": "info",
  "reader.probe.failed": "warn",
  "reader.probe.left-out": "info",
  "reader.pool.process-replaced": "info",
  "reader.pool.unhealthy": "error",
  "bill_model.build": "info",
  "bill_model.lines": "info",
  "bill_model.unmatched": "info",
  "checks.run": "info",
  "key-ring.reloaded": "info",
  "key-ring.reload-failed": "error",
  "key-retirement.ran": "info",
  "key-retirement.key-destroyed": "info",
  // rules-access (change note CN-13; rules-access observability-design.md section 1).
  "library.pin": "info",
  "library.pin.fallback": "warn",
  "library.build": "info",
  "library.change.proposed": "info",
  "library.change.approved": "info",
  "library.change.stale": "warn",
  "library.import": "info",
  "library.sync": "info",
  "auth.sign-in": "info",
  "auth.sign-in.refused": "warn",
  "auth.step-up": "info",
  "auth.rate-limited": "warn",
  "accesslog.write": "info",
  "accesslog.write.failed": "error",
  "accesslog.retention": "info",
  // rules-access Bolt 12 (change note CN-15): the audit copy of each access-log entry and sign-out.
  "accesslog.entry": "info",
  "auth.sign-out": "info",
  // rules-access Bolt 13 (change note CN-16): withdrawal, switch now, promotion and anonymising.
  "library.change.withdrawn": "info",
  "library.check.switched": "info",
  "library.check.promoted": "info",
  "auth.account.anonymised": "info",
  // accuracy-runner (change note CN-17): the offline runner, its launcher and the screen summary.
  "accuracy.run.started": "info",
  "accuracy.run.completed": "info",
  "accuracy.run.failed": "error",
  "accuracy.bill.scored": "info",
  "accuracy.bill.refused": "warn",
  "accuracy.bill.failed": "warn",
  "accuracy.cleanup": "info",
  "accuracy.summary.count": "info",
  "accuracy.summary.figure": "info",
  "accuracy.summary.check": "info",
  "accuracy.summary.result": "info",
  "store.call": "info",
  "store.call.failed": "warn",
  // findings-report (change note CN-23; security-design section 9): named as the design writes
  // them. None carries bill content: counts, durations, codes and validated labels only.
  "report-build-completed": "info",
  "report-build-failed": "error",
  "report-publish-refused": "warn",
  "report-content-served": "info",
  "report-content-failed": "warn",
  "first-look-served": "info",
  "letter-generated": "info",
  "finding-withheld": "warn",
  "timeline-missing": "warn",
  "letter-wording-failed": "error",
  // feedback-insights (change note CN-38): one line per feedback call (its operation, duration and,
  // when it failed, its code), for the call rate, errors and latency (observability-design), and
  // the record store's gauges after each deletion run. Codes, durations, counts and labels only.
  "feedback.call": "info",
  "record-store.gauges": "info",
  // test-set-quality Bolt 24 (change note CN-48; observability-design section 1): one line per
  // request (operation, code, duration) and per unit event. IDs, codes, states, counts and
  // durations only: never a file name, reference code, label value or byte of a bill.
  "test-set.request": "info",
  "test-set.bill-registered": "info",
  "test-set.bill-deleted": "info",
  "test-set.upload-completed": "info",
  "test-set.upload-refused": "warn",
  "test-set.render": "info",
  "test-set.renderer-pool": "info",
  "test-set.labels-submitted": "info",
  "test-set.reconciled": "info",
  "test-set.health": "info",
  // test-set-quality Bolt 25 (CN-48): withdrawals, the beta hand-over, redaction of an original,
  // file deletions by kind, one line per job run (BR11.6) and the hourly gauges. IDs, codes,
  // counts and durations only: never a reference code.
  "test-set.withdrawn": "info",
  "test-set.beta-accepted": "info",
  "test-set.redaction-saved": "info",
  "test-set.files-deleted": "info",
  "test-set.file-delete-failed": "warn",
  "test-set.job": "info",
  "test-set.gauges": "info",
  // test-set-quality Bolt 26 (CN-48): an imported run, a promotion record's state, an export
  // archive's state. IDs, codes, states and counts only: never a score of a named bill.
  "test-set.run-imported": "info",
  "test-set.promotion": "info",
  "test-set.export": "info",
  // document-intake Bolt 27 (change note CN-DI2; observability-design section 1): one line per
  // call (operation, outcome, waited, duration), per completion (burst, outcome), per renderer
  // call (mode, outcome), per designed busy answer (reason), per reverted cut (reason), per
  // deletion (kind, outcome) and the permit gauge. Codes, labels, counts and durations only:
  // never a session, file, document or page ID, a file name, a password, a title or page text.
  "document-intake.call": "info",
  "document-intake.completion": "info",
  "document-intake.render": "info",
  "document-intake.busy": "warn",
  "document-intake.cut-reverted": "warn",
  "document-intake.deletion": "info",
  "document-intake.permits": "info",
  // document-intake Bolt 30 (CN-DI2; observability-design sections 1 and 3): one line per sweep
  // run (counts and duration), the health gauges the sweep sets, files by state, each beta
  // hand-over's outcome and each external probe result. Counts, labels and durations only: never a
  // session, file, document or page ID, a reference code, a file name, a password or page text.
  "document-intake.sweep": "info",
  "document-intake.gauges": "info",
  "document-intake.files": "info",
  "document-intake.beta-handover": "info",
  "document-intake.probe": "info",
  // case-processing Bolt 31 (change note CN-CP5 as extended; observability-design sections 1 to
  // 3; monitoring-design "Good-call ratio"): job arrivals, claims, resumes and ends, the two
  // once-per-session milestones and the worker gauges. Job IDs on job events only; counts, codes,
  // step names, labels and durations otherwise: never a session, file or page ID or bill content.
  "job.queued": "info",
  "job.claimed": "info",
  "job.resumed": "warn",
  "job.timed-out": "warn",
  "job.failed": "warn",
  "job.first-look": "info",
  "job.report-ready": "info",
  "case-processing.queue": "info",
  "case-processing.running": "info",
  "case-processing.workers": "info",
  "case-processing.calls": "info",
  "case-processing.bad-calls": "info",
  // session-privacy (U2; change note CN-SP13 and the NFR Design change notes; observability-design
  // sections 1 and 2): the session events and the sweep's gauges. A `reason` from the closed list,
  // counts and durations only: never a session ID, a beta consent ID, a declaration value, a storage
  // answer or a cookie value.
  "session.idle-warning": "info",
  "session.keep-going": "info",
  "session.answers-locked": "info",
  "session.storage-answer": "info",
  "session.discard-override": "info",
  "session.sweep": "info",
  // session-privacy code-generation Step 35 (BR6.8; NFR7.10): one line per operator command run,
  // with its step and counts only, never a session ID.
  "session.operator-command": "info",
  "session-privacy.active": "info",
  "session-privacy.ending": "info",
  "session-privacy.ending-over-1h": "info",
  "session-privacy.calls": "info",
  "session-privacy.expired-rows": "info",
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
  // test-set-quality (observability-design section 3, alerts b and c).
  "alert.test-set.quarantine-past-due",
  "alert.test-set.withdrawal-incomplete",
  // test-set-quality Bolt 26 (monitoring-design alerts d, e and j): a record still pending after a
  // settle run, an archive older than 2 hours or a build stalled 30 minutes, an archive failed
  // after 3 claims.
  "alert.test-set.promotion-pending",
  "alert.test-set.export-stale",
  "alert.test-set.export-failed",
  // document-intake (CN-DI2; observability-design section 2): a file's bytes past the 24-hour
  // cap in a sweep run, with the count only.
  "alert.document-intake.stale-original",
  // case-processing (CN-CP5; observability-design section 4): the oldest queued job past its
  // threshold, each failed or timed-out findings or report step, a job ended INTERRUPTED, and a
  // scheduled-job registration that failed at worker start-up.
  "alert.case-processing.queue-age",
  "alert.case-processing.build-step-failed",
  "alert.case-processing.job-interrupted",
  "alert.case-processing.registration-failed",
  // session-privacy (CN-SP13; observability-design section 4): sessions skipped because
  // preparationStatus failed, an end route that answered deleted false, sessions ENDING 1 hour or
  // more (the page), and more than 300 starts in 10 minutes. Counts only.
  "alert.session-privacy.preparation-unknown",
  "alert.session-privacy.deletion-pending",
  "alert.session-privacy.ending-stuck",
  "alert.session-privacy.start-surge",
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
  // rules-access Bolt 12 (change note CN-15): the audit relay and the daily retention job.
  "access-log-relay",
  "access-log-retention",
  // test-set-quality Bolt 25 (CN-48): the three jobs of Group 2.
  "test-set-quarantine-sweep",
  "test-set-withdrawal-retry",
  "test-set-render",
  // test-set-quality Bolt 26 (CN-48): the settle job and the export claim job.
  "test-set-promotion-settle",
  "test-set-export-build",
  // document-intake (CN-DI2): the clean-up job and a renderer cut.
  "document-intake-sweep",
  "document-intake-cut",
  // session-privacy (code-generation Step 4, R-02): work after the answer, such as the outcome hook.
  "after-response",
  // session-privacy (code-generation Step 35; BR6.8): the two operator commands.
  "stuck-endings",
  "continue-endings",
] as const;

/** A step name a log line may carry (NFR8.1). */
export type LogStep = (typeof LOG_STEPS)[number];

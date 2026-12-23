# Observability Requirements — case-processing (U5)

NFR18 asks that processing queues are tracked in real time, with an alert before NFR1 or NFR2 would be missed. This unit owns the queue and the end-to-end clock, so its gauges and alerts are the early warning for the whole check. Every metric and alert carries counts, step names, codes and times only (BR1.2, BR8.1).

## Sources

- Inception requirement NFR18 and the Operation guardrails (`aidlc/spaces/default/memory/phases/operation.md`): `inception/requirements-analysis/requirements.md`.
- Rules BR8.1 and BR8.2 and change note CN-CP5: `construction/case-processing/functional-design/rules.md` and `functional-spec.md` section 10. The open review point R-14: `reviews/review-02.md`.
- The closed lists: `contracts/server/log/events.ts` (`ALERT_EVENTS`), `contracts/server/log/logger.ts` (fields and `LOG_VALUE_UNITS`).
- How document-intake routes alerts: `construction/document-intake/nfr-requirements/observability-requirements.md` NFR18.2.
- Answers Q1 and Q3, and the points applied directly: `nfr-requirements-questions.md` in this folder. The design check: `reviews/review-01.md` in this folder.

## Requirements

| ID | Requirement | Verification | Source |
|---|---|---|---|
| NFR18.1 | **Metrics (review-01 R-06).** <br>• **Gauges, every 60 s per worker:** `case-processing.queue` (`count` = queued jobs, `durationMs` = age of the oldest queued job), `case-processing.running` (`count`), and `case-processing.workers` (`count` = workers with a heartbeat in the last 2 minutes). <br>• **Job events:** `job.queued`; `job.claimed` (`durationMs` = queue wait, from `queuedAt` to the claim); `job.resumed`; `job.step-done` and `job.step-failed` (`step`, `durationMs`, `reasonCode` on failure); and one end event per job: `job.completed`, `job.failed` (`reasonCode`, also for `RULES_UNAVAILABLE`, `INTERRUPTED` and `INTERNAL`), `job.timed-out` or `job.cancelled`. <br>• **Session milestones:** `job.first-look` (`durationMs` from the first `startJob` to the first look) and `job.report-ready` (`durationMs` = system time to the full report, performance "Clocks"), each with `billKind` (`typed` or `photo`, from `photoPagesSeen`). <br>• **Health metric:** the queue gauge arriving every minute, the oldest queued job's age, and the live worker count. <br>• **Error-rate metric:** `job.failed` plus `job.timed-out` over all job end events, and `job.step-failed` over all step events, by step. | Metrics present in the test environment during a synthetic load; a gauge is never missing for a minute while a worker runs; each end event appears once per job. | NFR18; BR8.1; review-01 R-06 |
| NFR18.2 | **Alerts.** Alerts go to the builder, who owns them, as a page (a phone notification), through the alerting service chosen with hosting (OQ2). The founder gets a weekly summary of interrupted jobs, failed build steps and queue-age alerts. The alerts and thresholds are in the table below. | Alert test in the test environment for each row; the weekly summary arrives once. | NFR18; applied directly |
| NFR18.3 | **Absence and worker alerts.** "No worker" is an absence rule in the alerting service: no `case-processing.queue` event for 3 minutes (BR8.2). "Worker missing" fires when `case-processing.workers` is below the configured worker count for 5 minutes, so one dead worker of two is noticed (review-01 R-08). If the chosen service's free plan has no absence alerts, the paid need is stated when it is chosen. | Stop every worker in the test environment: the page arrives within 4 minutes; stop one of two: the worker-missing page arrives within 6 minutes. | NFR18; BR8.2; review-01 R-08 |
| NFR18.4 | **Closed lists (carried point R-14, Q1 A).** Logs use only the contracts' closed lists. CN-CP5 adds the event names, the gauges, the four alerts to `ALERT_EVENTS` and the `reasonCode` values (`STEP_FAILED`, `STEP_TIMEOUT`, `JOB_TIMEOUT`, `INTERRUPTED`, `RULES_UNAVAILABLE`, `INTERNAL`). It is extended in Code Generation with `job.claimed`, `job.failed`, `job.first-look`, `job.report-ready`, the `case-processing.workers` gauge and the field `billKind` (values `typed`, `photo`), each kept only when its registered check accepts it. `case-processing` joins `LOG_VALUE_UNITS` by a change note, so its value checks can be registered and the values are kept, not dropped. No line carries a session ID or a file ID; `jobId` appears only on job events (BR1.2). | Logger test: each `reasonCode` and `billKind` value is kept, an unknown value is dropped; the marker test (security NFR8.1). | NFR18; BR1.2; BR8.1; review-02 R-14; review-01 R-06 |
| NFR18.5 | **Dashboard.** One dashboard shows the queue length and the oldest queued job's age, queue wait, running jobs per worker and the live worker count, step durations at the 90th percentile by step, failed and timed-out jobs, interruptions, and the first-look and full-report times by bill kind. The builder owns it. | The dashboard exists when the alerting service is set up and shows synthetic test traffic. | NFR18; applied directly |

## Alerts and thresholds

Every threshold is set below the target it protects (Operation guardrails). Rules over a window that has too few events at pilot volume also fire on a single breach, so they work at pilot load (about 6 first runs and 12 follow-ups an hour).

| Alert | When | Severity | Source |
|---|---|---|---|
| `alert.case-processing.queue-age` | The oldest queued job is older than **60 s** (Q3 A), at most once per 5 minutes per worker | Page | BR8.2; Q3 A |
| `alert.case-processing.build-step-failed` | Each failed or timed-out findings or report step, with step and `reasonCode` only | Page | BR8.2; findings-report's need |
| `alert.case-processing.job-interrupted` | The lease check ends a job `INTERRUPTED` | Page | BR8.2 |
| `alert.case-processing.registration-failed` | A scheduled job's registration fails at worker start-up | Page | BR7.1; BR8.2 |
| No worker (absence rule) | No queue gauge for 3 minutes | Page | BR8.2 |
| Worker missing | Fewer live workers than configured for 5 minutes | Page | review-01 R-08 |
| First look, typed | 90th-percentile `job.first-look` with `billKind` `typed` over 4 minutes (80% of NFR1) in 60 minutes with at least 10 events; with fewer, any single one over 5 minutes | Page | NFR1; NFR18; review-01 R-06 |
| First look, photo | The same for `photo`: over 8 minutes (80% of 10 minutes); with fewer than 10 events, any single one over 10 minutes | Page | NFR1; NFR18; review-01 R-06 |
| Full report | 90th-percentile `job.report-ready` over 12 minutes (80% of NFR2) in 60 minutes with at least 10 events; with fewer, any single one over 15 minutes | Page | NFR2; NFR18; review-01 R-06 |
| Job failures | `job.failed` plus `job.timed-out` over 5% of job end events in 60 minutes with at least 20 ends, or 3 or more in 60 minutes at any count | Page | NFR18; review-01 R-06 |

The last six are rules in the alerting service on the logged events, not new alert names.

## Added beyond the answers (for the approval step)

- The worker-missing alert, the first-look, full-report and job-failure alerts with their pilot-volume rules, and the events and field they need (`job.claimed`, `job.failed`, `job.first-look`, `job.report-ready`, `case-processing.workers`, `billKind`).
- The dashboard (NFR18.5).

## Assumptions & Open Questions

- The alerting service chosen with hosting can evaluate percentile and count rules over logged events; if its free plan cannot page or evaluate rules, the paid need is stated when it is chosen. [assumption]

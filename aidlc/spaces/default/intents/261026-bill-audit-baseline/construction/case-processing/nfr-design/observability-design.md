# Observability Design — case-processing (U5)

This file designs what case-processing reports about itself and how the builder is paged (`nfr-requirements/observability-requirements.md`, NFR18.1 to NFR18.5). Everything is counts, codes, step names and times; no line carries bill content, a session ID or a file ID. It settles the open points R-19 and R-21 (Q1 A).

## Sources

- Requirements: `construction/case-processing/nfr-requirements/observability-requirements.md` (NFR18.1 to NFR18.5 and the alerts table), `performance-requirements.md` ("Clocks"), and the check `reviews/review-02.md` (R-19, R-21).
- Design: `construction/case-processing/functional-design/rules.md` (BR1.2, BR8.1, BR8.2), `entities.md`.
- Contracts: `contracts/server/log/logger.ts` (closed lists, `LOG_VALUE_UNITS`), `raiseAlert`, the CN-CP5 change note.
- Answers Q1: `nfr-design-questions.md` in this folder.

## 1. Events and gauges (NFR18.1)

| Name | Sent by | Fields | When |
|---|---|---|---|
| `job.queued` | ProcessingOperations | `jobId` | A job is queued |
| `job.claimed` | Claimer | `jobId`, `durationMs` | A job is claimed; `durationMs` from `requeuedAt` (the job's latest entry to the queue), or `queuedAt` if it has none (R-21) |
| `job.resumed` | LeaseChecker | `jobId` | A job is queued again after a lost lease |
| `job.step-done`, `job.step-failed` | JobExecutor | `jobId`, `step`, `durationMs`, `reasonCode` on failure | Each step end |
| `job.completed`, `job.failed`, `job.timed-out`, `job.cancelled` | JobExecutor, LeaseChecker, `cancel` | `jobId`, `reasonCode` where it applies | Once per job, by the write that sets its final state |
| `job.first-look` | JobExecutor | `durationMs`, `billKind` | Once per session (section 2) |
| `job.report-ready` | JobExecutor | `durationMs`, `billKind` | Once per session (section 2) |
| `case-processing.queue` | Gauges | `count` (queued jobs), `durationMs` (age of the oldest) | Every 60 s per worker |
| `case-processing.running` | Gauges | `count` | Every 60 s per worker |
| `case-processing.workers` | Heartbeat | `count` (live workers) | Every 30 s per worker, with the heartbeat (section 3) |

Each end event is sent once because it rides on the conditional write that changes the job to its final state: no row changed, no event. The health metric is the queue gauge's arrival, the oldest job's age and the live worker count; the error-rate metrics are failed plus timed-out jobs over all job ends, and failed steps over all steps, by step.

## 2. Session milestones in system time (R-21)

`SessionProcessing` gets two fields (change note in Code Generation): `idleSince` (when the session last had no job queued, running or held) and `idleMs` (the total of those idle times so far).

- The transaction that leaves a session with no job queued, running or held (a job end with no held follow-up, a cancel) sets `idleSince = now()`.
- The transaction that queues a job for an idle session (`startJob`, `retryJob`) adds `now() - idleSince` to `idleMs` and clears `idleSince`.
- The write that first sets `firstLookReadyAt` (`WHERE firstLookReadyAt IS NULL`) sends `job.first-look` with `durationMs = firstLookReadyAt - createdAt - idleMs`; the same for `reportReadyAt` and `job.report-ready`. A later full run finds the time already set and sends nothing.
- `billKind` is `photo` when `photoPagesSeen` is above zero, otherwise `typed`.

`createdAt` is the session's first `startJob`. So the family's time reading a report, deciding on Retry or confirming lines is not counted, and each session is counted once.

## 3. Heartbeat and the worker alerts (NFR18.3, R-19)

- Each worker upserts its `WorkerHeartbeat` row (`workerId`, `beatAt`, `startedAt`) every 30 s, and in the same tick sends `case-processing.workers` with the count of rows whose `beatAt` is under 90 s old.
- **Worker missing**: an alerting-service rule fires when `case-processing.workers` is below the configured worker count for 3 minutes. A stopped worker's row goes stale 60 to 90 s after it stops, the next gauge shows it within 30 s, and the rule then needs 3 minutes: the page arrives 4 to 5 minutes after the worker stops. The test allows 5.
- **No worker**: an absence rule fires when no `case-processing.queue` gauge arrives for 3 minutes (BR8.2). The page arrives within 4 minutes of the last worker stopping.
- A draining worker keeps its heartbeat and gauges until it exits (reliability-design section 5), so a deploy raises neither alert.
- If the chosen service's free plan has no absence rules, the paid need is stated when it is chosen.

## 4. Alerts (NFR18.2)

| Alert | How it is raised | Threshold |
|---|---|---|
| `alert.case-processing.queue-age` | `raiseAlert` by the Gauges part | Oldest queued job older than 60 s; at most once per 5 minutes per worker |
| `alert.case-processing.build-step-failed` | `raiseAlert` by the JobExecutor | Each failed or timed-out findings or report step, with step and `reasonCode` |
| `alert.case-processing.job-interrupted` | `raiseAlert` by the LeaseChecker | A job ended `INTERRUPTED` |
| `alert.case-processing.registration-failed` | `raiseAlert` at worker start-up | A scheduled-job registration fails |
| No worker | Absence rule | No queue gauge for 3 minutes |
| Worker missing | Rule on `case-processing.workers` | Below the configured count for 3 minutes (section 3) |
| First look, typed | Rule on `job.first-look`, `billKind` `typed` | 90th percentile over 4 minutes in 60 minutes with at least 10 events; with fewer, any one over 5 minutes |
| First look, photo | Rule on `job.first-look`, `billKind` `photo` | 90th percentile over 8 minutes, same window; with fewer than 10, any one over 10 minutes |
| Full report | Rule on `job.report-ready` | 90th percentile over 12 minutes in 60 minutes with at least 10; with fewer, any one over 15 minutes |
| Job failures | Rule on job end events | Failed plus timed-out over 5% of ends in 60 minutes with at least 20 ends, or 3 or more in 60 minutes at any count |

Every alert pages the builder through the alerting service chosen with hosting (OQ2). The founder gets a weekly summary of interrupted jobs, failed build steps and queue-age alerts, built from the same events.

## 5. Closed lists (NFR18.4)

CN-CP5 is extended in Code Generation with `job.claimed`, `job.failed`, `job.first-look`, `job.report-ready`, the `case-processing.workers` gauge and the field `billKind` (`typed`, `photo`). `case-processing` joins `LOG_VALUE_UNITS` by a change note, so the unit registers value checks for `reasonCode` (`STEP_FAILED`, `STEP_TIMEOUT`, `JOB_TIMEOUT`, `INTERRUPTED`, `RULES_UNAVAILABLE`, `INTERNAL`, plus `SESSION_INVALID` on a refused late write), `step` and `billKind`; an unknown value is dropped by the logger. `jobId` appears only on job events; no line carries a session ID or file ID (BR1.2). A called unit's `reason` text is never copied, only its code.

## 6. Dashboard (NFR18.5)

One dashboard, owned by the builder:

- Queue length and the oldest queued job's age; queue wait (from `job.claimed`) at the 90th percentile.
- Running jobs per worker and the live worker count.
- Step durations at the 90th percentile by step; failed and timed-out jobs; interruptions.
- First look and full report at the 90th percentile by `billKind`, and the count of `job.first-look` events a month (the checks a month figure for the second-worker trigger, scalability-design section 1).

## 7. Tests

- Metrics present during a synthetic load; no minute without a queue gauge while a worker runs; each end event once per job; each milestone once per session, with a Retry wait excluded from its time.
- Logger test: each `reasonCode` and `billKind` value is kept, an unknown value is dropped; the marker test (security-design section 7).
- Alert tests in the test environment for each row of section 4: stop every worker (page within 4 minutes); stop one of two (page within 5 minutes).

## Changes to the wording of frozen requirements (listed for the founder at the approval step)

- **NFR18.1** (R-19, R-21): a live worker is one whose heartbeat is under 90 s old (was 2 minutes); `job.claimed` measures from the job's latest entry to the queue; the two milestones are sent once per session in system time.
- **NFR18.3** (R-19): worker missing fires after 3 minutes below the configured count (was 5), so the page arrives within 5 minutes (was 6).

## Additions beyond the confirmed answers (listed for the founder at the approval step)

- The `idleSince` and `idleMs` fields on `SessionProcessing` (section 2).
- The workers gauge is sent every 30 s with the heartbeat, not with the 60 s gauges (section 3).
- `SESSION_INVALID` in the `reasonCode` list for a refused late write (section 5).
- The monthly check count on the dashboard (section 6).

## Assumptions & Open Questions

- The alerting service chosen with hosting can evaluate absence, percentile and count rules; if its free plan cannot, the paid need is stated then. [assumption]

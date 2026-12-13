# Monitoring Design — feedback-insights (U7)

This is the platform-level monitoring that implements the observability design (`construction/feedback-insights/nfr-design/observability-design.md`). The logging, alerting and dashboard products are chosen with hosting (OQ2). This document states what each must collect, evaluate and deliver.

Logs and metrics carry only allow-listed fields: event names, steps, registered reason codes, error codes, durations and counts. They never carry:

- a session ID next to feedback;
- a record ID or the write token;
- `storedHour` or `deleteBy`;
- record content.

A successful store writes no log line, so nothing in the logs marks when a record was written.

## Sources

- The monitoring strategy being implemented: `construction/feedback-insights/nfr-design/observability-design.md` and `reliability-design.md`.
- Requirements: `construction/feedback-insights/nfr-requirements/observability-requirements.md` and `reliability-requirements.md` (NFR3.1 to NFR3.9, NFR10.1, NFR18.1 to NFR18.5).
- What runs where: `infrastructure-specification.md` in this folder.
- Operations guardrails: `aidlc/spaces/default/memory/phases/operation.md`. SLOs are quantified, alerts fire below the SLO, and each component has one health metric and one error-rate metric.
- Answers and decisions: `infrastructure-design-questions.md` in this folder.

## Metrics & KPIs

| Metric | Source | Threshold | Why it matters |
|---|---|---|---|
| Records more than 1 hour past due | `count_due_records(now, 1 hour)`, published by the deletion job after each run | Above 0 (page) | Health metric. A record past its 90 days breaks NFR8.2 |
| Records more than 5 minutes past due | `count_due_records(now, 5 minutes)`, after each run | None (dashboard); source of the deletion SLO | NFR3.6; R-11 |
| Time since the last successful deletion run | Deletion job | Over 2 minutes (page, as `alert.scheduled-job-missed`) | Health metric. The job should run every 60 s |
| Deletion run outcome, duration and records deleted | Deletion job; job runner's `scheduled-job.ran` | Any failed run (page) | NFR2.1, NFR14.3 |
| Feedback calls and duration, by operation and outcome code | Route layer | Over 5% failing for 10 minutes (ticket); 95th percentile over 300 ms (dashboard) | Error-rate metric for the unit; NFR1.1 |
| Rate-limited calls | Route layer | None (dashboard) | NFR7.5 evidence |
| Records stored, dropped and nothing-to-store | `ConsentedRecordWriter` for stored and nothing-to-store; session-privacy for dropped | Any dropped record (page) | NFR3.4 |
| Store attempt duration | `ConsentedRecordWriter` | 95th percentile over 8 s for 1 hour (ticket) | NFR3.3: the attempt must answer within 10 s |
| Quality view duration and errors | `QualityViewQuery` | 3 failures in a row (ticket); 95th percentile over 4 s over a day with at least 20 requests (ticket) | NFR1.2, NFR3.2. The 4 s ticket starts the pre-approved summary-table fallback |
| Insurance Check total | `InsuranceCounter`, after each increment | None (dashboard) | NFR14.4 evidence |
| Record store size in bytes, records and group rows | `record_store_size()`, after each run | Over 70% of the plan's limit (ticket); over 200,000 records (ticket); over 50 group rows a record on average (ticket) | NFR14.2; scalability design, section 3 |
| Hours since routine cleanup last ran on each record table | `record_store_upkeep()`, after each run | Over 24 hours (ticket) | NFR8.2 |
| Store clock offset | The deletion job reads `record_clock` after each run | Not 0 in staging or production (page) | R-13: the time bounds depend on it |
| Record-store errors, by role and reason code (including `clock_out_of_bounds`) | Each record-store client | Any `clock_out_of_bounds` (page) | R-06 |
| Record-store connections in use, by role | Each pool | Over 70% of the role's connection limit (ticket) | R-12, R-16 |

## Alerts

| Alert | Condition | Severity | Routes to |
|---|---|---|---|
| `alert.consented-record-dropped` | Each dropped record | Page | Builder, phone push, within 5 minutes |
| `alert.scheduled-job-failed` (deletion) | Each failed run | Page | Builder, phone push |
| `alert.scheduled-job-missed` (deletion) | 2 minutes or more since the last start while the worker runs | Page | Builder, phone push |
| Deletion job not run (outside check) | No `scheduled-job.ran` for `consented-record-deletion` in 5 minutes, as an absence alert in the logging service | Page | Builder, phone push |
| Records past due | The 1-hour gauge above 0 | Page | Builder, phone push |
| Record-store time values refused | Any `clock_out_of_bounds` error | Page | Builder, phone push |
| Store clock offset not zero | The offset is not 0 in staging or production | Page | Builder, phone push |
| Session stuck in `ENDING` | Raised by session-privacy for any session `ENDING` over 1 hour | Page | Builder, phone push |
| Feedback error rate | Over 5% of feedback calls failing for 10 minutes | Ticket | Builder, email |
| Store attempt slow | 95th percentile over 8 s for 1 hour | Ticket | Builder, email |
| Quality view failing | 3 failed requests in a row | Ticket | Builder, email |
| Quality view slow | 95th percentile over 4 s over a day with at least 20 requests | Ticket | Builder, email |
| Routine cleanup not running | Any record table not cleaned for more than 24 hours | Ticket | Builder, email |
| Capacity thresholds | Store size, records held, group rows a record or connections over their threshold | Ticket | Builder, email |
| Monthly total not sent | The monthly ticket is still open after 5 working days (Q3 A of NFR Design) | Ticket | Builder, email |
| Weekly summary | Every Monday: counts of dropped records and failed deletion runs in the past week | Summary | Founder, email |

Every page-level alert reaches a person within 5 minutes of the condition (NFR10.1, NFR18.2). Each alert links to its runbook line in observability design section 3. The runbook is a short checklist kept in the repository. Escalation is to the founder by phone, when the builder has not acknowledged a page within 30 minutes.

## SLIs / SLOs

| SLI | SLO target | Measurement window |
|---|---|---|
| Family feedback calls: successful calls divided by all calls | 99.5%, the same as the family service (NFR3.1) | Calendar month |
| Family feedback latency: calls under 300 ms divided by all calls | 95% | Calendar month |
| Quality view: successful requests divided by all requests | 99% (NFR3.2) | Calendar month |
| Record deletion: deletion runs after which no record is more than 5 minutes past due, divided by all deletion runs | 99%, and every record within 1 hour | 30-day rolling |
| Store attempts: attempts that answer within 10 s, divided by all attempts | 99.9% | Calendar month |

Alert thresholds sit below these objectives. The records-past-due page fires at the first record past 1 hour, well before the deletion objective is breached. The feedback error-rate ticket at 5% for 10 minutes fires long before the 99.5% monthly objective is spent.

## Logs & Tracing

- **Application logs.** JSON lines on standard output from the app and the worker go to the logging service. They are kept 30 days at info level and above, through the contracts' allow-list logger.
  - This unit writes `unit.failure` and `unit.fault`, with steps `consented-record` and `consented-record-deletion`.
  - Its reason codes are `extract-failed`, `schema-failed`, `write-failed`, `deletion-failed` and `clock-out-of-bounds`, registered for `reasonCode` (CN-FI6). The spelling with hyphens follows the other codes (review-02 R-18). The NFR Design text spells the last one `clock_out_of_bounds`, and that is corrected at its approval.
- **Correlation.** The route layer makes a request ID and puts it on every event of the request. A job run is identified by the job runner's step and run. No session ID is used for correlation.
- **Tracing.** No distributed tracing. With one app, one worker and one record store, the request or job ID plus the store-call timings in the logs is enough. If hosting offers free tracing it can be switched on without a design change, as long as no span carries a session ID next to feedback.
- **Store logs.** The record store's own statement and parameter logging stay off (infrastructure-specification, Record store settings), so record content and record IDs never reach the store's logs.

## Dashboards (one, owned by the builder)

| Dashboard | Owner | Contents |
|---|---|---|
| feedback-insights health | Builder | Feedback call rate, errors and latency by operation; rate-limited calls; records stored and dropped; store attempt duration; deletion runs, time since the last good run and both past-due gauges; record store size, records, group rows and cleanup age; clock offset; quality view duration and errors; connections in use by role; the Insurance Check total |

## Assumptions & Open Questions

- The phone push and email routes depend on the alerting product chosen with hosting. A free tier must support a push to the builder's phone. [assumption]
- The SLO figures and thresholds are starting values, tuned after the first pilot month.
- The store-attempt SLI (99.9% within 10 s) and the store-attempt-slow ticket are added by this stage, to watch NFR3.3 in live use. They need no new event: the store attempt duration histogram already exists in the observability design.
- The clock-offset reading and its page are added by this stage (R-13, Q3 A). The deletion job publishes the offset after each run, beside the other store gauges.

# Observability Design — feedback-insights (U7)

This design turns the unit's observability requirements (`construction/feedback-insights/nfr-requirements/observability-requirements.md`, NFR18.1 to NFR18.5) into metrics, logs, alerts, a dashboard and service-level objectives. Every figure is a count or a time. No metric, log line or alert carries any of these: a session ID, a record ID, a finding ID, a rating next to its finding, a plan answer, the token, `storedHour`, `deleteBy` or record content (BR8).

## Sources

- Requirements: `construction/feedback-insights/nfr-requirements/observability-requirements.md` and `reliability-requirements.md` (NFR3.6, NFR3.9).
- The closed event, alert and step lists and the allow-list logger: `contracts/server/log/events.ts` and `contracts/server/log/logger.ts`; CN-FI6.
- The deletion job and the outside check: `construction/feedback-insights/functional-design/functional-spec.md` (W6).
- The counting functions (R-12) and pools: `security-design.md` and `performance-design.md` in this folder.
- Answers Q1 and Q3: `nfr-design-questions.md` in this folder.

## 1. Logs (NFR18.4)

- Only the contracts' allow-list logger is used.
  - This unit writes `unit.failure` and `unit.fault`, with steps `consented-record` and `consented-record-deletion`.
  - Its reason codes are `extract-failed`, `schema-failed`, `write-failed`, `deletion-failed` and `clock_out_of_bounds`, registered for `reasonCode` (CN-FI6). The last is the store's refusal of a time value outside its bounds (security design, section 2).
  - The job runner writes `scheduled-job.ran` with the count.
- A successful store writes no line.
- Correlation: the route layer makes a request ID and puts it on every event of the request. A job run is identified by the job runner's step and run. No session ID is used for correlation.
- Retention: application logs are kept 30 days in the log service chosen with hosting.

## 2. Metrics (NFR18.1)

Metrics are counters, histograms and gauges with no ID label.

| Metric | Kind | Labels | Source |
|---|---|---|---|
| Feedback calls and duration | Counter and histogram | operation, outcome code | route layer |
| Rate-limited calls | Counter | operation | route layer |
| Insurance Check total | Gauge, after each increment | none | `InsuranceCounter` |
| Records stored, dropped, nothing-to-store | Counter | outcome | `ConsentedRecordWriter` (stored, nothing-to-store); session-privacy (dropped) |
| Store attempt duration | Histogram | outcome | `ConsentedRecordWriter` |
| Records past due by more than 5 minutes | Gauge, after each deletion run | none | `count_due_records(now, 5 minutes)` (R-11) |
| Records past due by more than 1 hour | Gauge, after each deletion run | none | `count_due_records(now, 1 hour)` (R-12) |
| Time since the last successful deletion run | Gauge | none | `DeletionJob` |
| Deletion run duration and records deleted | Histogram and counter | outcome | `DeletionJob` |
| Record store size in bytes, records and group rows | Gauge, after each deletion run | none | `record_store_size()` (R-12) |
| Hours since routine cleanup last ran on each record table | Gauge, after each deletion run | table | `record_store_upkeep()` (NFR8.2, R-08) |
| Record-store errors | Counter | role, reason code (including `clock_out_of_bounds`) | each record-store client |
| Quality-view duration and errors | Histogram and counter | outcome | `QualityViewQuery` |
| Record-store connections in use | Gauge | role | each pool |

**Health metrics:**

- records more than 1 hour past due (should be 0);
- the time since the last successful deletion run (should stay under 2 minutes).

**Error-rate metric:** failed calls over total calls, per operation.

The deletion job publishes the two store gauges, so they stop when the worker stops. The outside check (section 3) covers that gap.

## 3. Alerts (NFR18.2, NFR18.3)

Alerts go to the builder: pages as phone notifications, tickets in the builder's list. The founder gets a weekly summary of dropped records and failed deletion runs. Thresholds are starting values, tuned after the first pilot month.

| Alert | Condition | Severity | First action (runbook line) |
|---|---|---|---|
| `alert.consented-record-dropped` | each dropped record | Page | Check the record store; the session was deleted as planned |
| `alert.scheduled-job-failed` (deletion) | each failed run | Page | Check the record store and the deletion role; the next run catches up |
| `alert.scheduled-job-missed` (deletion) | 2 minutes or more since the last start while the worker runs | Page | Check the worker's tick |
| Deletion job not run (outside check) | no `scheduled-job.ran` for `consented-record-deletion` in 5 minutes, as an absence alert in the log service | Page | Restart the worker; the first run catches up |
| Records past due | the 1-hour gauge above 0 | Page | Run the deletion job; check the deletion role's time limit and the batch test |
| Record-store time values refused | any `clock_out_of_bounds` error | Page | Check the host clock and that the store's clock offset is zero (security design, section 2) |
| Routine cleanup not running | any record table not cleaned for more than 24 hours | Ticket | Check that the store's routine cleanup is on (NFR8.2) |
| Session stuck in `ENDING` | raised by session-privacy for any session `ENDING` over 1 hour | Page | Run `deleteSessionData` by hand within 1 day (NFR3.9) |
| Feedback error rate | over 5% of feedback calls failing for 10 minutes | Ticket | Check the session store |
| Quality view failing | 3 failed requests in a row | Ticket | Check the reader role and the store size |
| Quality view slow | 95th percentile above 4 s over a day with at least 20 requests | Ticket | Build the pre-approved summary-table fallback (performance design, section 3) |
| Capacity thresholds | as in section 3 of the scalability design | Ticket | As listed there |
| Monthly total not sent | the monthly ticket still open after 5 working days (Q3 A) | Ticket | Run the `insurance-total` command |

## 4. Service-level objectives

| Journey | Indicator | Objective |
|---|---|---|
| Family feedback calls | successful calls over all calls, each calendar month | 99.5% (with the family service) |
| Family feedback latency | calls under 300 ms over all calls, each calendar month | 95% |
| Quality view | successful requests over all requests, each calendar month | 99% |
| Record deletion | deletion runs after which no record is more than 5 minutes past due, over all deletion runs, over a 30-day rolling window (from the 5-minute gauge, R-11) | 99%, and every record within 1 hour |

Alert thresholds sit below these objectives. The records-past-due page fires at the first record past 1 hour, well before the deletion objective is breached.

## 5. Dashboard (NFR18.5)

One dashboard, owned by the builder, shows:

- feedback call rate, errors and latency;
- rate-limited calls;
- records stored and dropped;
- deletion runs, records deleted and records past due;
- the time since the last deletion run;
- store size and connections in use;
- quality-view time.

It is set up with the alerting service and shows synthetic test traffic before launch.

## Assumptions & Open Questions

- The log, metrics and alert service is chosen with hosting (OQ2). It must support absence alerts on a log line; if its free plan does not, the paid need is stated then (TS-8). [assumption]
- The weekly summary to the founder is a saved view or scheduled report in that service. If the free plan has neither, the builder sends it by hand from the dashboard. [assumption]

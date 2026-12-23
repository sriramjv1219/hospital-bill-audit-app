# Monitoring Design — case-processing (U5)

This file turns the observability design (`nfr-design/observability-design.md`) into the metrics, alerts, service levels, logs and dashboard set up on the shared logging and alerting service. That service is chosen with hosting (OQ2), so rules are written as conditions on logged events, not as product syntax. Every event carries only the closed-list fields: counts, codes, step names, times and `jobId` on job events. No session ID, file ID or bill content.

## Sources

- The strategy: `construction/case-processing/nfr-design/observability-design.md` (events, milestones, heartbeat, alerts, closed lists, dashboard).
- The targets: `construction/case-processing/nfr-requirements/performance-requirements.md` (NFR1.1, NFR1.2, NFR2.1), `reliability-requirements.md` (NFR3.1, NFR3.2), `observability-requirements.md` (NFR18.1 to NFR18.5 and the alerts table).
- How the other units route alerts: `construction/document-intake/infrastructure-design/monitoring-design.md`.
- The infrastructure: `infrastructure-specification.md` in this folder.

## Metrics & KPIs

| Metric | Source | Threshold | Why it matters |
|---|---|---|---|
| Queue length and oldest queued job's age | `case-processing.queue` gauge, every 60 s per worker | Oldest over 60 s raises the queue-age alert | The health metric: jobs are waiting (NFR1.2) |
| Queue wait, 90th percentile | `job.claimed` `durationMs` (from the latest queue entry) | 30 s target | NFR1.2; the second-worker trigger |
| Running jobs per worker | `case-processing.running` gauge | Above `maxConcurrentJobs` is a defect | Capacity |
| Live workers | `case-processing.workers` gauge, every 30 s | Below the configured count raises worker missing | NFR3.2, NFR18.3 |
| Gauge arrival | Presence of `case-processing.queue` | None for 3 minutes raises no worker | NFR3.2; BR8.2 |
| Step duration by step, 90th percentile | `job.step-done` and `job.step-failed` `durationMs` | Read 4 or 8 minutes; bill model and checks 60 s; findings and report 60 s | NFR1.5 |
| First look by bill kind, 90th percentile | `job.first-look` `durationMs`, `billKind` | Alert over 4 minutes typed, 8 minutes photo | NFR1.1 |
| Full report, 90th percentile | `job.report-ready` `durationMs` | Alert over 12 minutes | NFR1.1, NFR2 |
| Job error rate | (`job.failed` + `job.timed-out`) over all job end events | Alert over 5% in 60 minutes with at least 20 ends, or 3 or more at any count | NFR18.1 error-rate metric |
| Step error rate by step | `job.step-failed` over all step events | Dashboard only | NFR18.1 |
| Follow-up time | `job.completed` with `jobKind` (`first`, `follow-up`, `retry`), `fromStep` and `durationMs` from the job's latest queue entry to its end (review R-05) | Follow-ups from checks: 60 s target | NFR2.1 |
| Interruptions | `job.resumed`; `job.failed` with `INTERRUPTED` | Each `INTERRUPTED` pages | NFR3.3 |
| Good-call ratio | Two gauges every 60 s per process: `case-processing.calls` (`count` = operation calls answered in the minute, from routes and from other units) and `case-processing.bad-calls` (`count` = those answered `INTERNAL` or `STORE_UNAVAILABLE`). The ratio is 1 minus bad over all, summed over processes (review R-05) | 99.5% a month; alert on a fast burn | NFR3.1 |
| Checks a month | Count of `job.first-look` events | About 3,300 is the second-worker trigger | scalability-design section 1 |

## Alerts

| Alert | Condition | Severity | Routes to |
|---|---|---|---|
| `alert.case-processing.queue-age` | Oldest queued job older than 60 s; at most once per 5 minutes per worker | Page | Builder (phone push) |
| `alert.case-processing.build-step-failed` | Each failed or timed-out findings or report step, with step and `reasonCode` | Page | Builder |
| `alert.case-processing.job-interrupted` | A job ended `INTERRUPTED` | Page | Builder |
| `alert.case-processing.registration-failed` | A scheduled-job registration fails at worker start-up | Page | Builder |
| No worker | No `case-processing.queue` event for 3 minutes | Page | Builder |
| Worker missing | `case-processing.workers` below the configured count for 3 minutes (a page 4 to 5 minutes after a worker stops) | Page | Builder |
| First look, typed | 90th percentile of `job.first-look` with `billKind` `typed` over 4 minutes in 60 minutes with at least 10 events; with fewer, any one over 5 minutes | Page | Builder |
| First look, photo | The same for `photo`: over 8 minutes; with fewer than 10 events, any one over 10 minutes | Page | Builder |
| Full report | 90th percentile of `job.report-ready` over 12 minutes in 60 minutes with at least 10 events; with fewer, any one over 15 minutes | Page | Builder |
| Job failures | Failed plus timed-out over 5% of ends in 60 minutes with at least 20 ends, or 3 or more in 60 minutes at any count | Page | Builder |
| Queue wait | 90th percentile of `job.claimed` over 24 s (80% of 30 s) in 60 minutes with at least 10 claims; with fewer, any one over 30 s | Page | Builder |
| Follow-up time | 90th percentile of `job.completed` with `jobKind` `follow-up` and `fromStep` `checks` over 48 s (80% of 60 s) in 60 minutes with at least 10 events; with fewer, any one over 60 s | Page | Builder |
| Bad calls (fast burn) | `case-processing.bad-calls` over 1% of `case-processing.calls` in 60 minutes with at least 200 calls (twice the monthly budget rate), or 20 bad calls in 60 minutes at any count | Page | Builder |

Each alert's runbook entry names the dashboard panel to open and the first check: for no worker and worker missing, the host's restart log; for queue age, the running and live-worker counts; for job failures and build-step failures, the `reasonCode` split; for interruptions, the worker restart and store-latency panels. Runbooks are written in Operation (Incident Response).

## SLIs / SLOs

| SLI | SLO target | Measurement window |
|---|---|---|
| Good-call ratio of the operations | At least 99.5% | Calendar month |
| Processing available: at least one worker claiming (queue gauge arriving) | Part of the family service's 99.5% | Calendar month |
| First look, typed or PDF, 90th percentile | Within 5 minutes | Rolling 30 days |
| First look, photographed, 90th percentile | Within 10 minutes | Rolling 30 days |
| Full report, system time, 90th percentile | Within 15 minutes | Rolling 30 days |
| Queue wait, 90th percentile | Within 30 s | Rolling 30 days |
| Follow-up run from checks, 90th percentile | Within 1 minute | Rolling 30 days |

The percentile alerts sit below the targets they protect: 80% of the first-look, full-report, queue-wait and follow-up targets, and a bad-call burn rate that pages long before the month's 0.5% is spent. The queue-age alert (oldest job over 60 s) is not a threshold below the 30 s percentile target; it is an early warning that one job is stuck or the workers are saturated (review R-05).

## Logs & Tracing

- **Logs.** The contracts' logger with the closed lists, extended by CN-CP5 and `LOG_VALUE_UNITS` (observability-design section 5). The extension also adds the `case-processing.calls` and `case-processing.bad-calls` gauges and the `jobKind` field (`first`, `follow-up`, `retry`) with `fromStep` and `durationMs` on `job.completed` (review R-05). Info level and above go to the shared logging service and are kept 30 days. An unknown field value is dropped by the logger, not sent.
- **No tracing service.** A job is followed by its `jobId` across its job events; a request is followed by the family boundary's request ID in the route logs. No trace exporter is added, because spans would carry route paths and timings only and a second processor is not needed.
- **Never logged.** Session ID, file ID, page content, a called unit's `reason` text, connection strings and credentials.

## Dashboard (one, owned by the builder)

| Panel | Shows |
|---|---|
| Queue | Queue length and the oldest job's age, per worker, 24 hours |
| Queue wait | 90th percentile of `job.claimed`, by hour |
| Workers | Live workers against the configured count; running jobs per worker |
| Steps | 90th-percentile duration by step; failed steps by step and `reasonCode` |
| Jobs | Ends by outcome; failed and timed-out share; interruptions and resumes; follow-up time by `fromStep` |
| Calls | Calls and bad calls a minute; the month's good-call ratio |
| Family wait | First look by `billKind` and full report, 90th percentile, by day |
| Volume | `job.first-look` count a day and a month, against the 3,300 a month trigger |

## Weekly summary to the founder

Every Monday, built from the same events by a saved query with a scheduled report in the logging service, or, if it has none, sent by the builder from the dashboard (review R-08): the number of checks, interrupted jobs, failed build steps and queue-age alerts in the week, and the first-look and full-report 90th percentiles. Counts and times only.

## Incidents (NFR10.1)

The job and step events with their codes, the refused late writes (`job.cancelled` with `SESSION_INVALID`) and the release failures (`job.step-failed` with code) are enough to follow any job without bill content. They are kept for the log retention of 30 days.

## Post-deploy checks that touch monitoring

After each deploy (cicd-pipeline.md, section 6): the new worker's `case-processing.workers` gauge shows the configured count within 2 minutes; a queue gauge arrives every minute through the deploy; the probe's synthetic job reaches the first look and its `job.first-look` event arrives with `billKind` `typed`; no no-worker alert fires.

## Assumptions & Open Questions

- The logging and alerting service chosen with hosting can evaluate absence, percentile and count rules and send a phone push; if its free plan cannot, the paid part is stated then. [assumption]
- Runbooks are written in the Operation phase; this file names only the first check for each alert. [assumption]

# Monitoring Design — session-privacy (U2)

This file turns the observability design (`nfr-design/observability-design.md`) into the metrics, alerts, service levels, logs and dashboard set up on the shared logging and alerting service. That service is chosen with hosting (OQ2), so rules are written as conditions on logged events and gauges, not as product syntax.

Every event, gauge and alert carries names, reasons, codes, counts and times only. It never carries a session ID, a beta consent ID, a declaration value or any request header (BR1.4, BR11.1, NFR8.2).

## Sources

- The strategy: `construction/session-privacy/nfr-design/observability-design.md` (events, gauges, counters, the start surge, alerts, closed lists, dashboard) and `reliability-design.md` section 5 (which alert is raised when).
- The carried point R-14: `nfr-design/reviews/review-02.md`, settled by Q1 A (`infrastructure-design-questions.md` in this folder).
- The targets: `construction/session-privacy/nfr-requirements/reliability-requirements.md` (NFR3.1, NFR3.5, NFR3.9), `performance-requirements.md` (NFR1.6), `observability-requirements.md` (NFR18.1 to NFR18.5).
- How the other units route alerts: `construction/case-processing/infrastructure-design/monitoring-design.md`.
- The infrastructure: `infrastructure-specification.md` in this folder.

## Metrics & KPIs

| Metric | Source | Threshold | Why it matters |
|---|---|---|---|
| Sweep runs | `session.sweep` event, once per run, from the worker | None for 3 minutes raises "Sweep not running" | The health metric: no sweep means no idle end and no continued ending (NFR3.4, NFR18.3) |
| Sweep run duration | `session.sweep` `durationMs` | Over 45 s is worth a look (the start window); 55 s is the run budget | NFR1.6, NFR14.3 |
| Sessions processed a run | `session.sweep` `processed` | Dashboard only | Load on the sweep |
| Active sessions | `session-privacy.active` gauge, each run (probe sessions excluded) | Dashboard only; 600 is the tested capacity | NFR14.2 |
| Ending sessions; oldest never-attempted ending | `session-privacy.ending` `count` and `durationMs` | `durationMs` over 120,000 raises "First attempt late" | NFR3.5: a new ending is attempted within 2 minutes |
| Endings over 1 hour | `session-privacy.ending-over-1h` gauge and `alert.session-privacy.ending-stuck` | Any one pages | NFR3.9 |
| Calls and failed calls a minute | `session-privacy.calls` gauge, one line per finished minute: `count` and `failed` (`INTERNAL` or `STORE_UNAVAILABLE`) for the nine route operations, counted by the boundary's outcome hook | Over 1% failed in 60 minutes with at least 200 calls, or 10 failed in 10 minutes | The error-rate metric; NFR3.1, NFR18.1 |
| Good-call ratio | 1 minus the sum of `failed` over the sum of `count` | 99.5% a calendar month | NFR3.1 |
| Endings by reason | `session.ending` and `session.ended` with `reason` (`finished`, `idle`, `discarded`) | Dashboard only | NFR10.1 |
| Starts a minute | `session.started` (non-probe) | More than 300 in 10 minutes raises the start surge (from the store's counts) | NFR18.4 |
| Deletion-pending answers | `alert.session-privacy.deletion-pending` | Each one pages; counted weekly for the founder | NFR3.10 |
| Owner and cancel failures, dropped records | `alert.owner-delete-failed`, `alert.job-cancel-failed`, `alert.consented-record-dropped` | Each one pages | NFR3.9, NFR8.4 |
| Discard overrides | `session.discard-override` | Dashboard only | NFR8.5 |
| Preparation unknown | `alert.session-privacy.preparation-unknown` `count` | Each one pages | NFR3.7 |

## Alerts

All alerts page the builder (phone push) through the alerting service chosen with hosting. The founder gets the weekly summary below.

| Alert | Condition | Severity | Routes to |
|---|---|---|---|
| `alert.owner-delete-failed` | An owner's sixth counted attempt for one ending failed. Raised **once per owner per ending**: only in the conditional write that adds the owner to `owners_alerted` (R-14) | Page | Builder |
| `alert.job-cancel-failed` | The job cancel failed. Raised once per ending: only when `cancel_alerted` goes from false to true | Page | Builder |
| `alert.consented-record-dropped` | The fourth counted record attempt failed; deletion goes ahead | Page | Builder |
| `alert.session-privacy.deletion-pending` | An end route answered `deleted` false. Raised by the route each time, not de-duplicated per owner. Not raised when a waiting request finds the session row gone (R-15) | Page | Builder |
| `alert.session-privacy.ending-stuck` | Any session ENDING 1 hour or more (count only) | Page | Builder |
| `alert.session-privacy.preparation-unknown` | Sessions skipped because `preparationStatus` failed or timed out (count only) | Page | Builder |
| `alert.session-privacy.start-surge` | More than 300 non-probe starts in the last 10 minutes; at most once per 10 minutes (`alert_state`) | Page | Builder |
| `alert.scheduled-job-failed`, `alert.scheduled-job-missed` | The sweep's run failed, or did not start on time (case-processing's job runner) | Page | Builder |
| Sweep not running (rule) | No `session.sweep` event for 3 minutes | Page | Builder |
| First attempt late (rule) | `session-privacy.ending` `durationMs` over 120,000 in any run | Page | Builder |
| Session call failures (rule) | `failed` over 1% of `count`, summed over 60 minutes with at least 200 calls; or 10 or more `failed` in 10 minutes at any count | Page | Builder |

**R-14, corrected.** The de-duplication paragraph of observability-design section 4 said `owners_alerted` records which owners have raised `alert.session-privacy.deletion-pending`. It records which owners have raised **`alert.owner-delete-failed`**, as the alert table there and reliability-design section 5 say. Q1 A's shorthand "raised once per ending" means once for each failing owner in that ending. The two columns, `owners_alerted` and `cancel_alerted`, are in security-design **section 1**. The de-duplication test is corrected the same way (cicd-pipeline.md, section 2).

**First checks for each alert** (runbooks are written in Operation, Incident Response):

| Alert | Dashboard panel to open | First check |
|---|---|---|
| Owner delete failed, ending stuck | Endings | Which owner is failing (from the alert's owner name); fix it, then `continue-endings` from the worker shell within 1 day |
| Job cancel failed | Endings | case-processing's health and its `cancel` answers |
| Consented record dropped | Endings | feedback-insights' record store |
| Deletion pending | Endings | Whether owner failures or a slow store came first |
| Sweep not running, scheduled job missed or failed | The sweep | case-processing's worker alerts and restart log |
| First attempt late | Sessions; the sweep | The sweep's run duration and the 100-stuck backlog |
| Preparation unknown | The sweep | case-processing's `preparationStatus` errors |
| Session call failures | Traffic | The session server's latency and connection count |
| Start surge | Traffic | The host's request logs for a flood (no per-visitor data is kept by this unit) |

## SLIs / SLOs

| SLI | SLO target | Measurement window |
|---|---|---|
| Good-call ratio of the nine session route operations | At least 99.5% | Calendar month |
| The sweep runs (a `session.sweep` event every 60 s) | Part of the family service's 99.5% | Calendar month |
| A new ending gets its first attempt | Within 2 minutes, every ending | Rolling 30 days |
| An ending finishes (every owner confirmed) | Within 1 hour, else paged and finished by hand within 1 day | Rolling 30 days |
| End routes answer | Within 10 s, every request | Rolling 30 days (checked in Build and Test timing tests and the post-deploy check) |
| Expired owner rows removed | Within 5 minutes of expiry | Rolling 30 days (checked by the store-size check) |

The alerts sit below the targets they protect:

- the call-failure rule pages at twice the month's budget rate (1% over 60 minutes), long before the 0.5% is spent;
- "First attempt late" pages at the 2-minute target itself, because one late first attempt already breaks it; the sweep-not-running page at 3 minutes usually comes first;
- "ending stuck" pages at 1 hour, leaving the day for the hand-run continuation.

## Logs & Tracing

- **Logs.** The contracts logger with the closed lists, extended by CN-SP13 (observability-design section 5): the events of section 1 there, the four gauges, the four `alert.session-privacy.*` alerts, `failed` in `COUNT_FIELDS`, and `reason` with `finished`, `idle` or `discarded`. Info level and above go to the shared logging service and are kept 30 days. An unknown field or value is dropped by the logger, not sent.
- **Route failures.** The boundary's `route.failure` and `route.fault` lines with their code stay as they are; the error rate uses the store counters, not these lines.
- **The session server's own log.** Terse errors only, no statement text (infrastructure-specification "Session server settings"); not shipped to the logging service.
- **No tracing service.** A request is followed by the boundary's request ID in the route logs; an ending by its counts in the sweep events. No trace exporter is added, because spans would add route timings only and a second processor is not needed.
- **Never logged.** Session ID, beta consent ID, declaration values, request headers, connection strings and credentials. The operator commands print session IDs to their own terminal only, which is not recorded.

## Dashboard (one, owned by the builder)

| Panel | Shows |
|---|---|
| Sessions | Active and ending sessions; endings over 1 hour; the age of the oldest ending with no attempt, against 2 minutes |
| The sweep | Run duration against 45 s and 55 s; runs a minute; sessions processed a run |
| Endings | Endings by reason; owner and cancel failures; deletion-pending answers; dropped records; discard overrides |
| Traffic | Starts a minute and the 10-minute sum against 300; calls and failed calls a minute; the good-call ratio by hour and for the month |

## Weekly summary to the founder

Every Monday, from a saved query with a scheduled report in the logging service, or, if it has none, sent by the builder from the dashboard: deletion-pending answers, stuck endings, dropped records, owner-deletion failures and start surges in the week, and the month's good-call ratio so far. Counts only.

## Post-deploy checks that touch monitoring

After each deploy (cicd-pipeline.md, section 6): a `session.sweep` event arrives within 2 minutes of the new worker starting; the four gauges arrive; the probe session's `DELETE /session` appears in the `session-privacy.calls` count of the next finished minute (the probe route itself is not one of the nine counted operations); no "Sweep not running" fires through the deploy; a test alert reaches the builder.

## Assumptions & Open Questions

- The logging and alerting service chosen with hosting can evaluate absence, ratio and count rules over logged gauges and send a phone push; if its free plan cannot, the paid part is stated then. [assumption]
- Runbooks are written in the Operation phase; this file names only the first check for each alert. [assumption]

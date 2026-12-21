# Monitoring Design — document-intake (U3)

This document puts the observability design of NFR Design (`construction/document-intake/nfr-design/observability-design.md`) onto the platform. It covers what each metric is computed from, where each alert goes, the service levels and how they are measured, logs and tracing, and the dashboard. The products are chosen with hosting (OQ2). Everything here is written against the logging, probe and alerting services that the infrastructure specification requires.

The unit's health signal is "bytes held past their time". The builder owns every alert and is paged for each one. The founder gets a weekly summary of counts. No metric, log line or alert carries a session, file, document or page ID, a reference code, a file name, a password, a title or page text.

## Sources

- The strategy: `construction/document-intake/nfr-design/observability-design.md` (metrics, alerts, logs, the dashboard, the SLIs, incidents).
- Thresholds and the flows behind them: `reliability-design.md` (completion steps 1 to 10, the sweep, session deletion), `scalability-design.md` (permits, the burst definition, the step-up rule) and `security-design.md` (the marker test, the renderer outcomes) in the same folder.
- Requirements: `construction/document-intake/nfr-requirements/observability-requirements.md` (NFR18.1 to NFR18.5, NFR10.1, the alert table) and `reliability-requirements.md` (NFR3.1, the probe).
- The resources monitored: `infrastructure-specification.md` in this folder, with the Q1 corrections (R-11 to R-14).
- The pattern followed: `construction/test-set-quality/infrastructure-design/monitoring-design.md` and `monitoring/alerts/test-set-quality.yml`.
- `aidlc/spaces/default/memory/phases/operation.md`: every component has one health metric and one error-rate metric, and alert thresholds sit below the target's breach.

## Metrics & KPIs

Counts and durations come from the unit's registered log events, counted by the logging service, or from the app's metrics endpoint where the host scrapes one. Gauges are written by each run of `document-intake-sweep` (every 5 minutes) from indexed counts and the bucket listing, so no family's request pays for them. `document_intake_render_permits_held` is read from the 4 (or 6) rows of `document_intake.renderer_permit`. The `burst` label is set from `document_intake.completion_arrival` (Q1 A, R-12): `yes` when at least 5 rows fall in the 10 s before this completion arrived.

| Metric | Source | Threshold | Why it matters |
|---|---|---|---|
| `document_intake_oldest_byte_age_seconds` | The sweep, from the bucket listing | Over 1 hour (dashboard flag); the page is on files past the cap | **Health metric:** bytes held past their time (NFR8.1, NFR8.2) |
| `document_intake_files_past_cap` | The sweep | Over 0 on any run | The 24-hour cap (NFR8.2, BR9.3) |
| `document_intake_last_sweep_success_seconds` | The sweep's `scheduled-job.ran` events | Over 15 minutes | Deletion depends on the sweep (NFR3.9) |
| `document_intake_calls_total` by `operation`, `outcome` | Route and in-process call events | Burn alerts below | **Error-rate metric:** failed is `busy`, `unavailable` or `internal` (NFR3.1) |
| `document_intake_call_duration_seconds` by `operation`, `waited` | Call events | p95 over the budget of performance-design section 2 for a day (dashboard flag) | Speed targets NFR1.1 to NFR1.6 |
| `document_intake_completion_duration_seconds` by `burst`, `outcome` | Completion events, labelled from `completion_arrival` | p95 over 5 s (`burst="no"`) or 7 s (`burst="yes"`) over 7 days | The completion SLOs (Q2 C, Q2a A of NFR Design) |
| `document_intake_refusals_total` by `code` | Refusal events | None (dashboard) | File quality and family experience |
| `document_intake_busy_total` by `reason` | Busy answers | None by itself; counts as failed in the burn alerts | A capacity signal (R-17) |
| `document_intake_render_permits_held` | The permit table, read each scrape or each sweep | 4 of 4 for 5 minutes (dashboard flag) | Saturation; feeds the step-up rule |
| `document_intake_render_queue_wait_seconds` | Intake renderer client (LC-6) | p95 over 2 s for a day (dashboard flag) | Permit waiting before `busy` |
| `document_intake_render_total` by `mode`, `outcome` | LC-6 events | Renderer-failing alert below | Files that cannot be opened |
| `document_intake_render_duration_seconds` by `mode` | LC-6 events | p95 over 3 s over 7 days starts the step-up review | The step-up rule (scalability-design section 2) |
| `document_intake_cut_reverted_total` by `reason` | Step 9 of the completion | Steady non-zero (weekly summary) | Cuts put back for a platform reason (R-13) |
| `document_intake_files` by `state` | The sweep | Any `splitting` file older than 2 minutes after a sweep (dashboard flag) | Stuck cuts reset by the sweep (R-14) |
| `document_intake_bytes_held` | The sweep's listing | 80% of the 5 GB quota | NFR14.2 |
| `document_intake_deletions_total` by `kind`, `outcome` | Deletion events | `retried` steady non-zero (weekly summary) | NFR8.1 to NFR8.3 |
| `document_intake_beta_handover_total` by `outcome` | Release and session end | Any failure pages | NFR8.6, BR14 (closed beta only) |
| `document_intake_sweep_duration_seconds`; `document_intake_sweep_sessions_deleted_total` | The sweep | Duration over 2 minutes (dashboard flag) | The 5-minute schedule must not overlap |
| `document_intake_probe_total` and `document_intake_probe_duration_seconds` by `outcome` | The external probe | Two failures in a row | Availability as a family sees it (NFR3.1) |
| `document_intake_db_connections` by role | The record store's own metrics | Over 80% of the role's connection limit | Pool sizing (infrastructure specification) |

## Alerts

All alerts page the builder within 5 minutes, as a phone push, through the alerting service chosen with hosting. Each carries its name and counts only. Each gets a runbook entry in the operations runbook, written at Observability Setup.

| Alert | Condition | Severity | Routes to |
|---|---|---|---|
| (a) `alert.document-intake.stale-original` | The sweep finds any file past the 24-hour cap, with the count | Page; in the weekly summary; possible personal-data incident | Builder |
| (b) `alert.scheduled-job-failed` | A `document-intake-sweep` run fails (raised by the contracts job runner) | Page; in the weekly summary | Builder |
| (c) `alert.document-intake.sweep-missing` | No `scheduled-job.ran` line for `document-intake-sweep` for 15 minutes (absence rule) | Page | Builder |
| (d) `alert.beta-handover-failed` | Each failed or abandoned beta hand-over | Page; in the weekly summary | Builder |
| (e) Session deletion not confirmed | session-privacy leaves a session `ENDING` after its 5 retries (raised by session-privacy; this unit's `deletions_total{kind="session"}` shows the count) | Page; possible personal-data incident | Builder |
| (f) `alert.document-intake.renderer-failing` | Over 20% of `document_intake_render_total` not `ok` or `wrong-password` over 15 minutes, with at least 10 calls | Page | Builder |
| (g) `alert.document-intake.area-quota` | `document_intake_bytes_held` at 80% of the bucket's quota | Page | Builder |
| (h) `alert.document-intake.error-slow-burn` | Over 0.5% of all the unit's calls failed over 1 hour, with at least 200 calls | Page | Builder |
| (i) `alert.document-intake.error-fast-burn` | Over 2% of all the unit's calls failed over 15 minutes, with at least 50 calls | Page | Builder |
| (j) `alert.document-intake.error-low-volume` | 5 or more failed calls within 15 minutes when the unit has fewer than 50 calls in that time | Page | Builder |
| (k) `alert.document-intake.probe-failing` | Two probe uploads in a row fail, so within 10 minutes | Page | Builder |
| (l) `alert.document-intake.probe-absent` | No probe result reached the logging service for 15 minutes | Page | Builder |

- **Thresholds below the breach.**
  - The sweep runs every 5 minutes and deletes at the cap, so a file past the cap after a run means deletion failed. The page fires on that first run, well inside the 2-day lifecycle backstop.
  - The burn alerts fire at a fraction of the monthly 0.5% budget: the fast burn at 2% over 15 minutes and the slow burn at 0.5% over 1 hour.
  - The sweep-missing page fires after 3 missed runs, long before any file nears the 24-hour cap.
- **Alert (l) is new here.** It catches a probe that has stopped, which (k) alone cannot see, as for test-set-quality. It is listed for the founder at the approval step.
- **Alert tests.** The rules are kept as definitions in `monitoring/alerts/document-intake.yml`, in the same JSON-compatible YAML as `monitoring/alerts/test-set-quality.yml`. Jest tests feed synthetic event streams to a local rule evaluator, `scripts/document-intake/check-alerts.ts`, and confirm that each alert fires and clears when it should (cicd-pipeline.md, stage 6). Where test-set-quality's evaluator can be shared, it is moved under `scripts/lib/` instead of copied. The tests include:
  - a file one second past the cap raising (a), and a file deleted at the cap raising nothing;
  - 49 calls with 5 failures raising (j) and not (i), and 50 calls with 2 failures raising (i);
  - `busy` answers counting as failures;
  - 9 renderer calls all failing raising nothing from (f);
  - a probe that stops raising (l) and not (k).
- **Routing** is set with hosting and confirmed by the post-deploy check.

## SLIs / SLOs

| SLI | SLO target | Measurement window |
|---|---|---|
| Good-call ratio: calls not `busy`, `unavailable` or `internal`, over all calls | At least 99.5% | Calendar month (NFR3.1) |
| Probe uploads that succeed (announce, chunk, complete, list, end) | At least 99.5% | Calendar month (NFR3.1) |
| Completion time outside a burst: `document_intake_completion_duration_seconds{burst="no"}` within 5 s | 95% | Rolling 7 days (NFR1.3) |
| Completion time inside a burst: the same metric with `burst="yes"` within 7 s | 95% | Rolling 7 days (NFR1.3; Q2 C, Q2a A of NFR Design) |
| Chunk calls accepted within 2 s | 95% | Rolling 7 days (NFR1.2) |
| Announce, list, removal and replacement calls within 1 s | 95% | Rolling 7 days (NFR1.1, NFR1.4) |
| Files past the 24-hour cap | 0 | Every sweep run (NFR8.2) |
| Session deletion (`deleteSessionData`) answered within 10 s for a session at the limits | 99%, and every session confirmed deleted within the session-privacy retries | Calendar month (NFR1.5, NFR8.3) |

The good-call ratio and the cap are reviewed monthly. The others are reviewed on the dashboard and in the weekly summary. A missed SLO starts a review in the builder's list. Only the alerts above page.

## Logs & Tracing

- **One logger.** Every line goes through the contracts allow-list logger with this unit's registered closed lists: operation names, outcome labels, refusal codes, renderer modes and outcomes, busy reasons, deletion kinds and the sweep's counts (observability-design section 3). The logger refuses anything else, and a test proves it.
- **Aggregation.** The app and the worker write structured lines to standard output, and the host ships them to the logging service over TLS. Info level and above is kept 30 days. No debug level is shipped from staging or production.
- **No content.**
  - The intake record store's statement and parameter logging is off (infrastructure specification).
  - The bucket's access log, if kept, holds keys and credential names only; keys hold random IDs, never names.
  - The renderer writes nothing, and its standard error is discarded in every form.
  - The marker test (security-design section 13) uploads script-generated files carrying a marker string and checks that it appears in no log line, metric label, error report or alert.
- **Correlation.** Each request gets a random request ID, which goes in its log lines and on the first line of the renderer's standard input, so a renderer failure can be tied to its request. The ID is not derived from any session or file ID. The sweep logs its job run's ID instead. There is no distributed tracing service: the request ID is enough for one app, one worker and one renderer.

## Dashboards (one, owned by the builder)

| Panel | Shows |
|---|---|
| Health | Oldest byte's age, files past the cap, time since the last good sweep |
| Calls | `document_intake_calls_total` by operation and outcome; the month's good-call ratio against 99.5% |
| Busy | `document_intake_busy_total` by reason |
| Speed | p95 of call durations by operation, and completion time by `burst`, against the budgets |
| Files | Files by state; refusals by code |
| Renderer | Outcomes by mode, cut time, permit wait, permits held of 4, reverted cuts |
| Area | Bytes held against the 5 GB quota |
| Deletions | Deletions by kind and outcome; sessions deleted per sweep |
| Sweep | Runs, durations and failures |
| Probe | Results and durations |
| Record store | Connections by role against their limits |

It is set up with the alerting service and shown working on synthetic test traffic.

## Weekly summary to the founder

Counts only:
- files past the cap, and stale-original alerts;
- failed sweep runs;
- failed or abandoned beta hand-overs;
- sessions whose deletion needed retries;
- reverted cuts by reason;
- busy answers by reason;
- refusals by code;
- the month's good-call ratio so far.

## Incidents (NFR10.1)

The incident plan names (a) `alert.document-intake.stale-original` and (e) session deletion not confirmed as possible personal-data incidents. For each it says how to check, by count only and without opening any file, whether a real bill was involved: the session's records and its key space. It also says when the CERT-In 6-hour report applies. The walk-through before launch covers one of these alerts.

## Post-deploy checks that touch monitoring

After each deployment (cicd-pipeline.md, section 6):
- the probe's first upload succeeds and its result arrives in the logging service;
- the first `scheduled-job.ran` event for `document-intake-sweep` arrives within 6 minutes of the worker starting;
- `document_intake_bytes_held` and `document_intake_render_permits_held` are present;
- a test alert reaches the builder.

## Assumptions & Open Questions

- The alerting, logging, probe and dashboard services are chosen with hosting (OQ2). If the free plan of the chosen service cannot page, run absence rules, keep 30 days or hold this dashboard, the paid need is stated when it is chosen. [assumption]
- The thresholds of the renderer alert, the low-volume rule and the dashboard flags are starting values, tuned after the first month of real use. The slow-burn alert is never raised above the 0.5% budget, and the "bytes held" alerts are never weakened. [assumption]
- The metrics are counted from log events by default. If the chosen host scrapes a metrics endpoint instead, the endpoint is served only to the host's internal network and carries the same closed labels. [assumption]

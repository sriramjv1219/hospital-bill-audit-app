# Monitoring Design — test-set-quality (U10)

This document puts the observability design of NFR Design (`construction/test-set-quality/nfr-design/observability-design.md`) onto the platform: what each metric is computed from, where each alert goes, the service levels and how they are measured, logs and tracing, and the dashboard. The products are chosen with hosting (OQ2); everything here is written against the logging, probe and alerting services the infrastructure specification requires.

The builder owns every alert and is paged for each one. The founder gets a weekly summary of counts. No metric, log line or alert carries the ID of a staff member, a session, a consent, a reference code or a file name.

## Sources

- The strategy: `construction/test-set-quality/nfr-design/observability-design.md` (metrics, alerts (a) to (i), the probe, the dashboard, the weekly summary, the accuracy watch).
- The thresholds behind the alerts: `reliability-design.md`, `security-design.md` and `scalability-design.md` in the same folder.
- Requirements: `construction/test-set-quality/nfr-requirements/observability-requirements.md` and `reliability-requirements.md` (NFR3.1, NFR18.1 to NFR18.4).
- The resources monitored: `infrastructure-specification.md` in this folder, with the R-12 additions.
- `aidlc/spaces/default/memory/phases/operation.md`: every component has one health metric and one error-rate metric, and alert thresholds sit below the target's breach.

## Metrics & KPIs

Counts and durations come from the allow-listed log events (`test-set.*`), counted by the logging service. Gauges are written by the hourly jobs from indexed counts, so no request pays for them. Bucket sizes come from the object store's own storage metrics where it offers them, or from the hourly sweep's listing otherwise.

| Metric | Source | Threshold | Why it matters |
|---|---|---|---|
| `test_set_health_status` (1 ok, 0 degraded) | Health route answer, read by the external probe each minute | 0 for 5 minutes | The unit's health metric; availability (NFR3.1) |
| `test_set_requests_total` by operation and code | `test-set.*` request events | Error share over 5% of calls in an hour, as a dashboard flag | The unit's error-rate metric |
| `test_set_request_duration_ms` by operation | Request events | p95 over the budget of performance design section 9 for a day | Speed targets NFR1.1 to NFR1.6 |
| `test_set_bills` by state and source | Hourly sweep | None (trend) | Test-set growth against the 300 to 500 target |
| `test_set_withdrawals_open`; `test_set_withdrawal_oldest_age_s` | Withdrawal-retry job | Oldest over 24 hours | NFR8.3 hard limit |
| `test_set_quarantine_past_due` (originals older than 7 days still present, counted after the sweep's own deletions) | Quarantine sweep, hourly | Over 0 on any sweep | NFR8.2: no original past 7 days and 1 hour |
| `test_set_promotions_pending`; `test_set_promotion_oldest_pending_age_s` | Settle job | Any pending after a settle run | NFR3.5 |
| `test_set_imports_refused_total` by code | Import events | None (dashboard) | Result-file quality |
| `test_set_exports_total` by state; `test_set_export_parts_total`; `test_set_export_building_age_s` | Export events; export-claim job | Building age over 30 minutes; any `failed` | NFR1.5; R-12 |
| `test_set_export_attempts` (gauge of the highest `attempts` on a `building` archive) | Export-claim job | 2 or more (dashboard flag) | A build that needed a takeover (R-12) |
| `test_set_export_takeovers_total` | Export-claim job | None (weekly summary) | Stalled builds |
| `test_set_uploads_abandoned_total` | Quarantine sweep | None (weekly summary) | Upload health |
| `test_set_renders_total` and `test_set_render_duration_ms` by outcome (`ok`, `timeout`, `memory`, `refused`) | Renderer pool events in the web app and the worker | 5 or more `timeout` or `memory` in an hour | Pages that cannot be shown |
| `test_set_render_gave_up` (gauge of originals with 3 render attempts and pages missing) | Quarantine sweep | Over 0 | R-12: an original the job stopped trying |
| `test_set_renderer_pool_waiting` (gauge, web app) | Renderer pool | Over 5 for 5 minutes (dashboard flag) | The 10-request queue filling up |
| `test_set_file_area_bytes` and `test_set_file_area_quota_ratio` by bucket and prefix | Storage metrics, or the sweep's listing | Ratio over 0.8 for a bucket | NFR14.2; the 25 GB plan (pages 19 GB, working 6 GB) |
| `test_set_pages_old_version_bytes` | Storage metrics of the pages bucket | Over 20% of current bytes (dashboard flag) | The 10% planning figure for old versions |
| `test_set_orphans_deleted_total` by prefix | Orphan sweep | Steady non-zero (weekly summary) | A bug in a deletion path |
| `test_set_job_duration_ms`; `test_set_job_items_total` by job and result | `scheduled-job.*` events from the contracts runner | Hourly job over 10 minutes | NFR2.2 |
| `test_set_db_connections` by role | The database's own metrics | Over 80% of the role's connection limit | Pool sizing (infrastructure specification) |

## Alerts

All alerts page the builder within 5 minutes, as a phone push, through the alerting service chosen with hosting. Each carries its name and counts only. Each has a runbook entry in the operations runbook, written at Observability Setup.

| Alert | Condition | Severity | Routes to |
|---|---|---|---|
| (a) `alert.scheduled-job-failed`; `alert.scheduled-job-missed` | Any of the five test-set jobs fails, or misses two intervals (raised by the contracts runner) | Page | Builder |
| (b) `alert.test-set.quarantine-past-due` | `test_set_quarantine_past_due` over 0 on the first sweep that finds one | Page | Builder |
| (c) `alert.test-set.withdrawal-incomplete` | `test_set_withdrawal_oldest_age_s` over 24 hours | Page | Builder |
| (d) `alert.test-set.promotion-pending` | A record still pending after a settle run | Page | Builder |
| (e) `alert.test-set.export-stale` | A `building` or `ready` archive older than 2 hours exists, or `test_set_export_building_age_s` over 30 minutes. A `failed` archive, kept 30 days, is covered by (j) only | Page | Builder |
| (f) `alert.test-set.file-area-quota` | `test_set_file_area_quota_ratio` over 0.8 for either bucket | Page | Builder |
| (g) `alert.test-set.health` | The probe fails, takes over 2 s or answers `degraded` for 5 minutes in a row | Page | Builder |
| (h) Beta sink failure | Raised by document-intake when the sink refuses (R-03); this unit's `test_set_requests_total{operation="acceptBetaOriginal"}` shows the code | Page | Builder |
| (i) `alert.test-set.render-failing` | 5 or more renders in an hour end in `timeout` or `memory` | Page | Builder |
| (j) `alert.test-set.export-failed` (new, R-12) | An archive moved to `failed` after 3 claims | Page | Builder |
| (k) `alert.test-set.render-gave-up` (new, R-12) | `test_set_render_gave_up` over 0 | Page | Builder |
| (l) `alert.test-set.health-absent` | No probe result reached the logging service for 10 minutes | Page | Builder |

- **Thresholds below the breach.** The withdrawal target is 99% within 2 hours, and the page fires at 24 hours, the hard limit; the 2-hour figure is watched on the dashboard. The quarantine sweep deletes originals at 7 days and runs every hour, so an original older than 7 days that survives a sweep means the deletion failed. The page fires on that first sweep, within the hour before the 7 days and 1 hour hard limit, leaving the hourly retry or the builder time to delete it. The export page fires at 30 minutes of no progress, well before the 1-hour archive life.
- **Alerts (j), (k) and (l) are new here.** (j) and (k) come from the R-12 attempt limits. (l) catches a probe that has stopped, which (g) alone cannot see. They are listed for the founder at the approval step.
- **Alert tests.** The alert rules are kept as definitions in `monitoring/alerts/test-set-quality.yml`, written against the event and metric names. Jest tests feed synthetic event streams to the local rule evaluator `scripts/test-set-quality/check-alerts.ts` and confirm each alert fires and clears when it should (cicd-pipeline.md, stage 6 and section 2), as for the bill reader. They include: a `failed` archive raising (j) and not (e); a `ready` archive past 2 hours raising (e); an original surviving one sweep past 7 days raising (b) on that sweep; and an original exactly at 7 days, deleted by the sweep, raising nothing. Where alerts are sent is set with hosting and confirmed by the post-deploy check.

## SLIs / SLOs

| SLI | SLO target | Measurement window |
|---|---|---|
| Minutes the probe counts as up (answer `ok` within 2 s) over all minutes | 99% (7 hours 12 minutes down allowed in a 30-day month) | Calendar month (NFR3.1) |
| Page opens with first byte within 1 s (redacted pages and any page with a stored picture) | 95% | Rolling 7 days (NFR1.2) |
| Upload chunks accepted within 2 s | 95% | Rolling 7 days (NFR1.2) |
| List and detail reads within 1 s | 95% | Rolling 7 days (NFR1.1) |
| Withdrawals complete (every file gone, caches cleared) within 2 hours | 99%, and 100% within 24 hours | Calendar month (NFR8.3) |
| Exports `ready` within 15 minutes of the build request | 95% | Calendar month (NFR1.5) |
| Hourly job runs finishing within 10 minutes | 99% | Calendar month (NFR2.2) |
| Renders ending `ok` | 98% | Rolling 7 days (watch only; a miss is reviewed, not paged) |

The first figure is reviewed each month against the 99% target. The others are reviewed on the dashboard and in the weekly summary. A miss of an SLO starts a review in the builder's list; only the alerts above page.

## Logs & Tracing

- **One logger.** Every line goes through the contracts allow-list logger, with the unit's registered events (`test-set.bill.*`, `.label.*`, `.withdrawal.*`, `.import.*`, `.promotion.*`, `.export.*`, `.upload.*`, `.render.*`, `.job.*`) and allowed fields only (observability design, section 1). The logger refuses anything else, and a test proves it.
- **Aggregation.** The app and the worker write structured lines to standard output; the host ships them to the logging service over TLS. Info level and above is kept 30 days. No debug level is shipped from staging or production.
- **No content.** The test-set database's statement and parameter logging is off (infrastructure specification). The object store's access log, if kept, holds keys and credential names only. The renderer logs nothing and returns only a code to its parent.
- **Correlation.** Each request carries the request ID from the internal boundary, logged on every line and passed to the renderer on the first line of its standard input. Background builds and render tasks log the export or test-bill ID and the job run's ID instead. There is no distributed tracing service; the request ID is enough for one app, one worker and one renderer.
- **Who did what** is in rules-access's access log and its 180-day audit stream, not in this unit's logs.

## Dashboards (one, owned by the builder)

| Panel | Shows |
|---|---|
| Health | `test_set_health_status`, probe minutes up this month against 99% |
| Errors | `test_set_requests_total` by operation and code |
| Speed | p95 of `test_set_request_duration_ms` by operation, against the budgets |
| Withdrawals | Open withdrawals and the oldest one's age, against 2 and 24 hours |
| Quarantine | Past due, and originals with render attempts used up |
| Promotions | Pending records and their oldest age |
| Jobs | Runs and durations of the five jobs |
| File area | Bytes by bucket and prefix against each bucket's quota; old-version bytes in the pages bucket |
| Exports | Exports by state, the age of any building archive, attempts and takeovers |
| Renderer | Outcomes by kind, durations, and the web app's queue |
| Database | Connections by role against their limits |

## Weekly summary to the founder

Counts only: withdrawals completed; imports accepted and refused; promotions applied and failed; exports built and failed; failed job runs; render failures and originals given up on; files with no record removed, by prefix; this unit's access-log entries (scalability design, section 3).

## Post-deploy checks that touch monitoring

After each deployment (cicd-pipeline.md, section 6): the probe reaches the health route and its result arrives in the logging service; the one-minute jobs' first `scheduled-job.ran` events arrive within 2 minutes of the worker starting; a test alert reaches the builder; the bucket-size metrics are present for both buckets.

## Assumptions & Open Questions

- The alerting, logging, probe and dashboard services are chosen with hosting (OQ2). If the free plan of the chosen service cannot page, keep 30 days or hold this dashboard, the paid need is stated when it is chosen. [assumption]
- If the object store has no storage metrics, the hourly sweep's listing computes the bucket sizes. At about 20,000 keys at 2,000 bills that adds no list call beyond the orphan sweep's. [assumption]

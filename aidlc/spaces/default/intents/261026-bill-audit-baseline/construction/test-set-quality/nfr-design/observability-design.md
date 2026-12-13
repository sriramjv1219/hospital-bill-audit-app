# Observability Design — test-set-quality (U10)

This document covers the unit's logging, metrics, alerts, dashboard, health probe and accuracy watch. The builder owns every alert and is paged for each one. The founder gets a weekly summary. No metric, log line or alert carries an ID of a staff member, a session, a consent, a reference code or a file name.

## Sources

- Requirements: `construction/test-set-quality/nfr-requirements/observability-requirements.md` (NFR18.1 to NFR18.4, NFR4.1, NFR15.1, NFR13.1).
- The dashboard rules and the job logging rule: `construction/test-set-quality/functional-design/functional-spec.md` (W10) and its rules BR9 and BR11.6.
- The contracts allow-list logger and the job runner: `construction/contracts/nfr-requirements/observability-requirements.md` and `contracts/server/jobs/scheduledJobs.ts`.
- `aidlc/spaces/default/memory/phases/operation.md`: each component has one health metric and one error-rate metric.
- Answers and the decisions applied directly: `nfr-design-questions.md` in this folder.

## 1. Logging (NFR18.4, NFR7.6)

- **One logger.** Every log line goes through the contracts allow-list logger. The unit registers its events in the contracts vocabulary:
  - `test-set.bill.*`
  - `test-set.label.*`
  - `test-set.withdrawal.*`
  - `test-set.import.*`
  - `test-set.promotion.*`
  - `test-set.export.*`
  - `test-set.upload.*`
  - `test-set.render.*`
  - `test-set.job.*`
- **Allowed fields:** test-bill ID, run ID, export ID, upload ID, promotion record ID, error code, state, count and duration in milliseconds. Unregistered events or fields are refused by the logger, and a test proves it.
- **Correlation.** Each request gets a request ID from the internal boundary, which is logged with every line of that request. The ID is also passed to the renderer child process as a field, so a render failure can be tied to its request. The renderer logs nothing itself, and returns only a code to its parent.
- **Who did what** is in rules-access's access log, not in this unit's logs.

## 2. Metrics (NFR18.1)

| Metric | Kind | Labels |
|---|---|---|
| `test_set_requests_total` | Count | operation, code |
| `test_set_request_duration_ms` | Time (histogram) | operation |
| `test_set_bills` | Gauge | state, source |
| `test_set_withdrawals_open`; `test_set_withdrawal_oldest_age_s` | Gauge | none |
| `test_set_quarantine_past_due` | Gauge | none |
| `test_set_promotions_pending`; `test_set_promotion_oldest_pending_age_s` | Gauge | none |
| `test_set_imports_refused_total` | Count | code |
| `test_set_exports_total`; `test_set_export_parts_total`; `test_set_export_building_age_s` | Count; count; gauge | state |
| `test_set_uploads_abandoned_total` | Count | none |
| `test_set_renders_total`; `test_set_render_duration_ms` | Count; time | outcome (`ok`, `timeout`, `memory`, `refused`) |
| `test_set_file_area_bytes`; `test_set_file_area_quota_ratio` | Gauge | prefix |
| `test_set_orphans_deleted_total` | Count | prefix |
| `test_set_export_takeovers_total` | Count | none |
| `test_set_job_duration_ms`; `test_set_job_items_total` | Time; count | job, result (`examined`, `changed`, `failed`) |
| `test_set_health_status` | Gauge (1 ok, 0 degraded) | none |

- **The health metric** is `test_set_health_status`. **The error-rate metric** is `test_set_requests_total` filtered to error codes.
- **Gauges** are computed by the hourly jobs from indexed counts, so no request pays for them.

## 3. Alerts (NFR18.2)

All of these page the builder through the alerting service chosen with hosting. Each carries its name and counts only.

| Alert | Condition | Source |
|---|---|---|
| (a) `alert.scheduled-job-failed`; `alert.scheduled-job-missed` | Any of the five test-set jobs fails, or misses two intervals | Contracts job runner |
| (b) `alert.test-set.quarantine-past-due` | `test_set_quarantine_past_due` > 0 for 1 hour | Sweep gauge |
| (c) `alert.test-set.withdrawal-incomplete` | `test_set_withdrawal_oldest_age_s` > 24 hours | Retry-job gauge |
| (d) `alert.test-set.promotion-pending` | A record still pending after a settle run | Settle job |
| (e) `alert.test-set.export-stale` | An archive older than 2 hours exists, or `test_set_export_building_age_s` > 30 minutes | Sweep gauge; export-claim job |
| (f) `alert.test-set.file-area-quota` | `test_set_file_area_quota_ratio` > 0.8 | Sweep gauge |
| (g) `alert.test-set.health` | The health probe fails or answers `degraded` for 5 minutes in a row | Monitoring probe |
| (h) Beta sink failure | Raised by document-intake (R-03); this unit's `test_set_requests_total{operation="acceptBetaOriginal"}` shows the code | document-intake |
| (i) `alert.test-set.render-failing` | 5 or more renders in an hour end in `timeout` or `memory` | Render job |

- **Alert (i) is new here.** A failing renderer means pages cannot be shown, which delays labelling but harms no family. It is listed for the founder at the approval step.
- **Thresholds and targets.** The thresholds sit below each target's breach: the withdrawal target is 99% within 2 hours, and the page fires at 24 hours, which is the hard limit.

## 4. Health probe and availability (NFR3.1, NFR18.1)

- **The probe.** The monitoring service calls `GET /internal/api/test-set/health` once a minute. A minute counts as down when the answer is `degraded`, the call fails, or it takes over 2 s.
- **The answer.** The route serves its cached result, which is at most 30 seconds old (security-design section 9). So the probe sees a change within about 90 seconds, and the 5-minute alert window is not affected.
- **The monthly figure.** Availability is reviewed each month against the 99% target. That allows 7 hours and 12 minutes down in a 30-day month (7 hours 26 minutes in a 31-day month).

## 5. Dashboard (NFR18.3)

One dashboard, owned by the builder, has these panels:

- health status;
- errors by operation and code;
- open withdrawals and the oldest one's age;
- quarantine past due;
- pending promotions;
- job runs and durations;
- file-area use by prefix against the quota;
- exports by state, and the age of any archive that is building;
- render outcomes.

## 6. Weekly summary to the founder

The weekly summary covers:

- withdrawals completed;
- imports accepted and refused;
- promotions applied and failed;
- exports built;
- failed job runs;
- render failures;
- files with no record removed by the orphan sweep, by prefix (a steady non-zero count points to a bug in a deletion path);
- this unit's access-log entries, as the count of entry-writing calls (scalability-design section 3).

It holds counts only.

## 7. Accuracy watch (NFR4.1, NFR16)

The quality dashboard (W10) shows, for the newest run, each figure with the previous run and a trend of up to 10 runs:

- reading accuracy on PDFs and on photos;
- precision by check;
- the weighted missed-issue rate.

A reading figure below 95% (PDF) or 90% (photo), or a check below its target, is flagged. A flagged check cannot pass the gate, so it stays in shadow. This unit adds no drift threshold of its own: drift is read from the trend.

## 8. Evidence for go-live changes (NFR15.1) and times (NFR13.1)

- **Go-live evidence.** The PromotionRecord holds its evidence: the run, the counts, precision, target, class, the version in force and the number of real bills. Its ID is the `promotionRecordId` that rules-access stores on the check and in its own promotion record. So the two can be joined, and who promoted is read from the access log.
- **Times.** Every time is stored and answered as an ISO 8601 date-time in UTC. Dates, such as a consent date or a decision date, are calendar dates. internal-ui shows times in IST.

## Assumptions & Open Questions

- The alerting, logging and dashboard services are chosen with hosting (OQ2). If the free plan of the chosen service cannot page or keep this dashboard, the paid need is stated when it is chosen. [assumption]

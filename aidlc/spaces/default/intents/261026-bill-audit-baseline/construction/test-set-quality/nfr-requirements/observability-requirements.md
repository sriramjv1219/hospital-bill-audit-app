# Observability Requirements — test-set-quality (U10)

These are the metrics, alerts and dashboard for this unit, and how the accuracy figures of NFR4 are watched. The team is one builder plus the founder. The builder owns every alert and is paged for each one. The founder gets a weekly summary. This is the pattern feedback-insights chose.

## Sources

- Inception requirements NFR4, NFR13, NFR15, NFR16, NFR18: `inception/requirements-analysis/requirements.md`; `aidlc/spaces/default/memory/phases/operation.md` (a health metric and an error-rate metric per component).
- The dashboard rules BR9.1 to BR9.5, the job logging rule BR11.6 and the no-content rule BR11.4: `construction/test-set-quality/functional-design/rules.md`.
- The workflows: `construction/test-set-quality/functional-design/functional-spec.md`.
- The contracts logger and job runner: `construction/contracts/nfr-requirements/observability-requirements.md`.
- rules-access's alerts and dashboard: `construction/rules-access/nfr-requirements/observability-requirements.md`.
- feedback-insights's alert ownership (its Q5): `construction/feedback-insights/nfr-requirements/nfr-requirements-questions.md`.
- The decisions applied directly: `nfr-requirements-questions.md` in this folder.

## Requirements

| ID | Requirement | Verification | Source |
|---|---|---|---|
| NFR18.1 | **Health:** a probe every minute of the no-session health route (security NFR7.14), which touches the test-set database and file area, writes no access-log entry and must answer `ok` within 2 s. **Errors and work:** calls and errors per operation, by error code; time per operation (the percentiles of performance NFR1); bills by state; withdrawals open, and the oldest open withdrawal's age; quarantined originals past due; pending promotions and the oldest one's age; run imports refused, by code; exports built and parts served; uploads abandoned; file-area use against its quota; each job's run time and its examined, changed and failed counts. Every metric is a count or a time. None carries a test-bill ID, a staff ID, a reference code or a file name. | Metric test: each metric appears after a synthetic scenario run; a label scan finds no ID. | NFR18; `phases/operation.md` |
| NFR18.2 | **Alerts.** All of these page the builder (the alerting service is chosen with hosting, OQ2): (a) a test-set job failed (`alert.scheduled-job-failed`) or is more than 2 hours late (`alert.scheduled-job-missed`); (b) a quarantined original is past its delete-by time plus 1 hour; (c) a withdrawal is still incomplete 24 hours after the request; (d) a promotion is still pending after a settle run; (e) an export archive older than 2 hours exists, or one has been building for more than 30 minutes; (f) the file area passes 80% of its quota; (g) the health probe fails for 5 minutes; (h) the beta sink is refused or fails (raised by document-intake, R-03; this unit's error metric shows the code). Each alert carries the alert name and counts only. The founder gets a weekly summary: withdrawals done, imports, promotions applied and failed, exports built, and failed job runs. Drift in accuracy (NFR16) is watched through the trend of up to 10 runs that each dashboard figure shows (NFR4.1, BR9.1); this unit adds no drift threshold of its own. | Fake-clock tests raise each alert at its threshold and not before; a review of the alert payloads finds no ID or content. | NFR18; NFR8; decision applied directly |
| NFR18.3 | One dashboard owned by the builder shows: the health probe, errors by operation, open withdrawals and their age, quarantine past due, pending promotions, job runs, file-area use, and exports. | The dashboard exists and shows each panel with test data. | NFR18 |
| NFR18.4 | Every log line and metric label of this unit is on the allow-list the contracts logger enforces. The unit registers its event names (for bills, labels, withdrawals, imports, promotions, exports and jobs) in the contracts vocabulary, as rules-access did in CN-16. It adds no free-text field, and no staff ID: who did what is in the access log (security NFR7.6). | The logger refuses an unregistered event or label in a test; the log-scan test of security NFR7.6. | NFR18; BR11.4; BR11.6 |
| NFR4.1 | The accuracy targets of NFR4 are watched on the quality dashboard (BR9.1 to BR9.4). It shows the newest run's reading accuracy on PDFs and photos, precision by check and the weighted missed-issue rate, each with the previous run and a trend of up to 10 runs. A reading figure below 95% (PDF) or 90% (photo), and a check below its precision target, are flagged. A flagged check cannot pass the gate, so it stays in shadow (security NFR16.1). | Tests S9 to S14 with synthetic runs; a flag test at 0.9499 and 0.95. | NFR4; FR15.4; BR9.4 |
| NFR15.1 | The promotion record is the evidence for a go-live change in the rule library: who promoted (through the access log), which run, both counts, precision, target, class, the version in force and the real-bill count. rules-access records the library change itself (NFR15). The two are linked by the promotion record ID. | A test reads a promotion and finds every field, and the library change in rules-access carrying the same record ID. | NFR15; BR8.7 |
| NFR13.1 | Times are stored and answered as ISO 8601 date-times in UTC, and dates as calendar dates (consent date, decision date). internal-ui shows them in IST (NFR13). | Schema test of each time field; internal-ui's display test. | NFR13; Cross-Cutting Rules |

## Log and metric retention

This unit adds no new kind of log or metric. Retention follows the contracts unit's table: application logs and metrics as set there, and the access log 180 days in rules-access. Job log lines carry counts only, so they hold nothing that needs a shorter life.

## Assumptions & Open Questions

- A numeric drift threshold (a flag when a figure falls by more than a set amount between runs) is not added here, because BR9.4 has none. If the founder wants one after the first real runs, it is a Functional Design change. [assumption]
- The alerting service, the log service and the dashboard tool are chosen with hosting (OQ2). If the chosen service's free plan cannot page or keep this dashboard, the paid need is stated when it is chosen. [assumption]

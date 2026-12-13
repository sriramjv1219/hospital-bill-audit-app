# Observability Requirements — feedback-insights (U7)

These are the metrics, logs, alerts and dashboards for this unit. Every figure is a count or a time. No metric, log line or alert carries a session ID, a record ID, a finding ID, a rating with its finding, a plan answer or any record content (BR8).

## Sources

- Inception requirement NFR18 and the operation-phase rule that every component has at least one health metric and one error-rate metric: `inception/requirements-analysis/requirements.md`; `aidlc/spaces/default/memory/phases/operation.md`.
- The closed lists of events, alerts and steps, and the allow-list logger: `contracts/server/log/events.ts` and `contracts/server/log/logger.ts`; change note CN-FI6 for the reason codes.
- The deletion job's alerts and the outside check: `construction/feedback-insights/functional-design/functional-spec.md` (W6, section 11) and `rules.md` (BR6.5, BR8).
- Answer Q5 and the decisions applied directly: `nfr-requirements-questions.md` in this folder.

## Requirements

| ID | Requirement | Verification | Source |
|---|---|---|---|
| NFR18.1 | The unit reports these metrics, each a count or a time with no ID label. **Health:** records past their delete-by time and still stored (should be 0), and the time since the last successful deletion run. **Error rate:** failed calls per operation over total calls. **Others:** calls and duration per feedback operation; Insurance Check total; records stored, dropped and nothing-to-store; record store size in bytes and records; deletion run duration and records deleted; quality-view duration and errors. | A test reads the metrics after a synthetic session and a deletion run and finds each one, with no ID in any label. | NFR18; decision applied directly |
| NFR18.2 | Alerts go to the builder, the owner, as a page (a phone notification), through the alerting service chosen with hosting (OQ2). The founder gets a weekly summary of dropped records and failed deletion runs. The alerts and thresholds are in the table below. | Alert test in the test environment for each row; the weekly summary arrives once. | NFR18; NFR10; Q5 A |
| NFR18.3 | A check outside the worker alerts when no `scheduled-job.ran` line for step `consented-record-deletion` has appeared for 5 minutes. It is an absence alert in the log and alert service chosen with hosting. If that service's free plan has no absence alerts, the paid need is stated when it is chosen. | Stop the worker in the test environment and see the page within 6 minutes. | NFR18; BR6.5; Q5 A; review-02 R-06 |
| NFR18.4 | Logs use only the contracts' closed lists. This unit writes `unit.failure` and `unit.fault` with steps `consented-record` and `consented-record-deletion` and the reason codes `extract-failed`, `schema-failed`, `write-failed` and `deletion-failed`, registered for `reasonCode` (CN-FI6). The job runner writes `scheduled-job.ran` with the count. A successful store writes no line. No line carries a record ID, `storedHour` or `deleteBy`. | Log-capture test over every scenario S1 to S22 finds only listed events, steps and codes. | NFR18; BR8.1; BR8.2 |
| NFR18.5 | One dashboard shows the NFR18.1 metrics for this unit: feedback call rate and errors, records stored and dropped, deletion runs and records past due, and store size. The builder owns it. | The dashboard exists when the alerting service is set up and shows synthetic test traffic. | NFR18; decision applied directly |

## Alerts

| Alert | Raised by | Threshold | Severity | Goes to |
|---|---|---|---|---|
| `alert.consented-record-dropped` | session-privacy (BR5.10) | each dropped record | page | builder; counted in the founder's weekly summary |
| `alert.scheduled-job-failed` for `consented-record-deletion` | job runner (BR6.5) | each failed run | page | builder; counted in the weekly summary |
| `alert.scheduled-job-missed` for `consented-record-deletion` | job runner (BR6.5) | 2 minutes or more since the last start while the worker runs | page | builder |
| Deletion job not run (outside check) | log and alert service (NFR18.3) | no `scheduled-job.ran` for the step in 5 minutes | page | builder |
| Records past due | metrics (NFR18.1) | any record more than 1 hour past its delete-by time | page | builder |
| Session stuck in `ENDING` | session-privacy, which owns the `ENDING` state (a count of such sessions, no ID); this unit's requirement NFR3.9 is handed to its design | any session `ENDING` for more than 1 hour without this unit's confirmation | page | builder |
| Feedback error rate | metrics (NFR18.1) | over 5% of feedback calls failing for 10 minutes | ticket | builder |
| Quality view failing | metrics (NFR18.1) | 3 failed requests in a row | ticket | builder |

## Assumptions & Open Questions

- The alerting service, log service and dashboard tool are chosen with hosting (OQ2) in Infrastructure Design. Observability Setup wires them.
- The 5% error-rate threshold is a starting value, tuned after the first pilot month. [assumption]

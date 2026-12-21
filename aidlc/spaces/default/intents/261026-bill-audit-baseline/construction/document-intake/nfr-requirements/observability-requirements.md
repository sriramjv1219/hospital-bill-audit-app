# Observability Requirements — document-intake (U3)

document-intake must show, without showing any family's data, that uploads work and that originals are being deleted. The second matters most: an original left behind is a possible personal-data incident. So the unit's health metric is "bytes held past their time", and its alerts are aimed at deletion as much as at errors.

## Sources

- Inception requirements NFR10 and NFR18: `inception/requirements-analysis/requirements.md`. Phase rules on health and error-rate metrics: `aidlc/spaces/default/memory/phases/operation.md`.
- The event registry, `alert.document-intake.stale-original` (CN-DI2), `alert.beta-handover-failed` and `alert.scheduled-job-failed`: `inception/contract-design/contract-summary.md` and `construction/document-intake/functional-design/functional-spec.md` section 10.
- The alert pattern of feedback-insights: `construction/feedback-insights/nfr-requirements/observability-requirements.md`.
- The metrics and alerts applied directly: `nfr-requirements-questions.md` in this folder. This stage's design review: `reviews/review-01.md` in this folder.

## Requirements

| ID | Requirement | Verification | Source |
|---|---|---|---|
| NFR18.1 | The unit reports these metrics. Each is a count or a time with no session, file or document label: <br>• **Health:** the age of the oldest byte held, which should stay under 1 hour in normal use; files past the 24-hour cap; and the time since the last successful clean-up run. <br>• **Error rate:** failed calls per operation over total calls, where a failed call is an `INTERNAL` or `STORE_UNAVAILABLE` answer. Its complement over the month is the good-call ratio that reliability NFR3.1 measures against the 99.5% target, so the monthly error budget is 0.5% of calls. <br>• **Probe:** the result and duration of each external probe upload (reliability NFR3.1). <br>• **Others:** <br>— calls and duration per operation; <br>— files by state; <br>— refusals by code; <br>— renderer calls, time-outs and failures by mode; <br>— bytes held in the object-store area; <br>— deletions confirmed and retried; <br>— beta hand-overs succeeded and failed; <br>— clean-up run duration and sessions deleted. | Metric test in the test environment over scenarios S1 to S26: each metric moves as expected and carries no ID label. | NFR18; applied directly |
| NFR18.2 | Alerts go to the builder, who owns them, as a page (a phone notification), through the alerting service chosen with hosting (OQ2). The founder gets a weekly summary of stale originals, failed hand-overs and failed clean-up runs. The alerts and thresholds are in the table below. | Alert test in the test environment for each row; the weekly summary arrives once. | NFR18; NFR10; applied directly |
| NFR18.3 | A check outside the worker alerts when no `scheduled-job.ran` line for `document-intake-sweep` has appeared for 15 minutes, which is three missed runs. It is an absence alert in the log and alert service chosen with hosting. If that service's free plan has no absence alerts, the paid need is stated when it is chosen. | Stop the worker in the test environment and see the page within 16 minutes. | NFR18; BR9.1 |
| NFR18.4 | Logs use only the contracts' closed lists of events, steps, fields and reason codes. This unit registers: <br>• the operation names; <br>• the refusal codes; <br>• the renderer modes and outcomes; <br>• the clean-up job's counts. <br>No line carries a session ID, file ID, document ID, page ID, reference code, file name, password, title or page text (BR1.2). The renderer logs nothing; its parent logs the mode, the outcome, the duration and the page count. Each request has a request ID, which is passed to the renderer so a failure can be tied to its request. | Log-capture test over every scenario; the marker test (security NFR8.6). | NFR18; BR1.2 |
| NFR18.5 | One dashboard shows the NFR18.1 metrics for this unit: <br>• upload calls and errors; <br>• files by state; <br>• refusals; <br>• renderer health; <br>• bytes held and the oldest byte's age; <br>• clean-up runs. <br>The builder owns it. | The dashboard exists when the alerting service is set up and shows synthetic test traffic. | NFR18; applied directly |
| NFR10.1 | An original held past its time, or a session's deletion that is not confirmed, may be a personal-data incident. The incident plan (NFR10) names both alerts. It says how to check whether a real bill was involved and when the CERT-In 6-hour report applies. | The incident plan walk-through before launch covers one of these alerts. | NFR10; FR2.3 |

## Alerts

| Alert | Raised by | Threshold | Severity | Goes to |
|---|---|---|---|---|
| `alert.document-intake.stale-original` | The clean-up job (BR9.3) | Any file past the 24-hour cap in a run (the count is in the alert) | page | builder; counted in the founder's weekly summary |
| `alert.scheduled-job-failed` | The contracts job runner | A failed `document-intake-sweep` run | page | builder |
| Clean-up job missing (NFR18.3) | The log and alert service | No run line for 15 minutes | page | builder |
| `alert.beta-handover-failed` | `releaseOriginal` or session end (BR8.5, BR8.4) | Each failed or abandoned hand-over (closed beta only) | page | builder; in the weekly summary |
| Session deletion not confirmed | session-privacy, after its 5 retries (contract time-limit table) | Each session left `ENDING` | page | builder (session-privacy's alert; listed here because this unit is the usual owner that fails) |
| Renderer failing | The log and alert service | More than 20% of renderer calls fail or time out over 15 minutes, with at least 10 calls | page | builder |
| Intake area near its quota | The log and alert service | Bytes held at 80% of the chosen plan's quota | page | builder |
| Error rate, slow burn | The log and alert service | More than 0.5% of calls to any operation answer `INTERNAL` or `STORE_UNAVAILABLE` over 1 hour, with at least 200 calls | page | builder |
| Error rate, fast burn | The log and alert service | More than 2% of calls to any operation answer `INTERNAL` or `STORE_UNAVAILABLE` over 15 minutes, with at least 50 calls | page | builder |
| Upload probe failing | The external probe (reliability NFR3.1) | Two probe uploads in a row fail, which is within 10 minutes | page | builder |

## Log and metric retention

This unit adds no new kind of log or metric. Retention follows the contracts unit's table. Log lines carry codes, counts and times only, so they hold nothing that needs a shorter life.

## Assumptions & Open Questions

- The error-rate alerts sit below the breach of the 99.5% target. The slow-burn alert pages on a sustained rate above the 0.5% budget within an hour, long before a month's budget is spent. The fast-burn alert catches a sharp failure within 15 minutes. (review-01 R-13)
- The renderer threshold (20% over 15 minutes) and the minimum call counts are starting values. They are tuned after the first month of real use, without raising the "bytes held" alerts or the slow-burn alert above the budget. [assumption]
- The alerting service, and whether its free plan supports pages and absence alerts, are chosen with hosting (OQ2).

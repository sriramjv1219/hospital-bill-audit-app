# Observability Requirements — session-privacy (U2)

NFR18 asks that every component reports at least one health metric and one error-rate metric, with alerts before a target is missed. For session-privacy the target that matters most is deletion: a session must be deleted everywhere once it ends. So its health metric is the idle sweep running every minute, and its most important alerts are about endings that do not finish. Every event, metric and alert carries names, reasons, codes, counts and times only, never a session ID or an answer (BR1.4, BR11.1).

## Sources

- Inception requirement NFR18 and the Operation guardrails (`aidlc/spaces/default/memory/phases/operation.md`): `inception/requirements-analysis/requirements.md`.
- Rule BR11.1, the alerts of BR5.6, BR6.2 to BR6.4, BR6.7 and BR7.4, and change note CN-SP13: `construction/session-privacy/functional-design/rules.md` and `functional-spec.md` sections 5, 6 and 12.
- The closed lists: `contracts/server/log/events.ts` (`LOG_EVENTS`, `ALERT_EVENTS`); the logger: `contracts/server/log/logger.ts`.
- The logger's closed count fields: `contracts/server/log/logger.ts` (`COUNT_FIELDS`). The design check of these requirements: `reviews/review-01.md` in this folder (R-07, R-08).
- How other units route alerts: `construction/case-processing/nfr-requirements/observability-requirements.md` NFR18.2 to NFR18.5; `construction/document-intake/nfr-requirements/tech-stack-decisions.md` TS-10. The 1-hour page handed to this unit: `construction/feedback-insights/nfr-requirements/reliability-requirements.md` NFR3.9.
- Answers Q1 and Q3, and the points applied directly: `nfr-requirements-questions.md` in this folder.

## Requirements

| ID | Requirement | Verification | Source |
|---|---|---|---|
| NFR18.1 | **Metrics.** <br>• **Events** (CN-SP13 and existing): `session.started`, `session.ending` (with the reason), `session.ended` (with the reason), `session.idle-warning`, `session.keep-going`, `session.answers-locked`, `session.storage-answer` (no value), `session.discard-override`, and `session.sweep` with `processed` and `durationMs` once per run. <br>• **Gauges, once per sweep run:** `session-privacy.active` (ACTIVE sessions), `session-privacy.ending` (ENDING sessions, with `durationMs` = the age of the oldest ending that has had **no attempt yet**, for reliability NFR3.5), and `session-privacy.ending-over-1h`. <br>• **Calls, counted in the store (review-01 R-08):** each of this unit's routes adds one to a per-minute bucket counter in the store, `SessionCallCount` (`calls`, and `failed` for answers of `INTERNAL` or `STORE_UNAVAILABLE`), with no session ID. The increment is one statement made after the answer is decided; a failed increment never fails the request and is logged as `unit.failure`. NFR Design may spread a minute over a few rows so no single row is written by every request. The **worker's sweep**, which runs in a long-lived process, reads the finished minutes once per run and emits the gauge `session-privacy.calls` with `count` = calls and `failed` = failed calls. So nothing assumes that app processes live long. The field `failed` is added to the logger's `COUNT_FIELDS` by a change note. <br>• **Health metric:** `session.sweep` arriving every minute, with its duration. <br>• **Error-rate metric:** `failed` over `count` from `session-privacy.calls`. It is not filtered from the route failure events, because those carry no route. While the store itself is down, the increments fail too, so that outage shows in the probe (reliability NFR3.1) and the sweep alerts, not in this ratio. | Metrics present in the test environment during the synthetic load; `session.sweep` never missing for a minute while a worker runs; each `session.ending` is followed by one `session.ended` once its owners confirm. A test: 100 calls with 3 forced `INTERNAL` answers spread over several app processes that each stop after a few calls; the next gauge reports `count` 100 and `failed` 3. | NFR18; BR11.1; CN-SP13; applied directly; review-01 R-08 |
| NFR18.2 | **Who is told.** The builder owns every alert of this unit and is paged (a phone notification) for each, through the alerting service chosen with hosting (OQ2). The founder gets a weekly summary: endings answered "not yet confirmed", stuck endings, dropped consented records, owner-deletion failures and start surges, as counts. | Alert test in the test environment for each row of the table below; the weekly summary arrives once. | NFR18; settled (case-processing NFR18.2) |
| NFR18.3 | **The sweep is watched for absence.** "Sweep not running" is an absence rule in the alerting service: no `session.sweep` event for **3 minutes**. Together with the job runner's `alert.scheduled-job-missed` and case-processing's "no worker" rule, it means a stopped sweep is noticed long before any session is kept far past 31 minutes. If the chosen service's free plan has no absence rules, the paid need is stated when it is chosen. | Stop the sweep in the test environment (registration removed, worker still up): the page arrives within 4 minutes. | NFR18; BR5.5; D-CD13 |
| NFR18.4 | **Closed lists, and the start-surge alert (Q3 A).** Logs use only the contracts' closed lists. CN-SP13 adds the events, gauges and three alerts above. This stage adds, by a change note entered in Code Generation: the alert **`alert.session-privacy.start-surge`**, raised when more than **300** sessions start in **10 minutes**, at most once per 10 minutes, with the count only; and the `session-privacy.calls` gauge with its new count field `failed`. **How starts are counted (review-01 R-07):** `startSession` adds one to a 10-minute bucket counter, `SessionStartCount`, with no session ID, so sessions that are later deleted, replaced or discarded are still counted. Probe sessions are **not counted**: they carry a probe mark on `Session`, set only through a `startSession` input that only the probe route can pass. The sweep reads the counters and raises the alert; the last time it was raised is kept in `SessionPrivacyAlertState` (no session data), which gives the "at most once per 10 minutes". Nothing about the visitor is stored. If a field value needs a registered check, `session-privacy` joins `LOG_VALUE_UNITS` in the same change note, so the values are kept and not dropped. | Logger test: each new event, gauge and field value is kept, an unknown one is dropped. A test: 301 sessions started within 10 minutes raise one start-surge alert, also when 200 of them were discarded at once; 300 raise none; probe starts are not counted; a second surge in the same 10 minutes raises no second alert. The marker test (security NFR8.2). | NFR18; BR11.1; CN-SP13; Q3 A; review-01 R-07 |
| NFR18.5 | **Dashboard.** One dashboard shows active and ending sessions, endings over 1 hour, the age of the oldest ending with no attempt, sweep duration and how often it runs, endings by reason, owner-deletion and cancel failures, deletion-pending answers, dropped records, start counts, and the good-call ratio. The builder owns it. | The dashboard exists when the alerting service is set up and shows synthetic test traffic. | NFR18; settled (case-processing NFR18.5) |

## Alerts and thresholds

Every threshold is set at or below the target it protects (Operation guardrails). The ending-stuck page is at the 1-hour limit itself, because feedback-insights NFR3.9 fixed that limit; the "first attempt late" rule below warns long before it.

| Alert | When | Severity | Source |
|---|---|---|---|
| `alert.owner-delete-failed` | An owner's 6th deletion attempt for an ending has failed (once per owner per ending) | Page | BR6.4 |
| `alert.job-cancel-failed` | The job cancel of an ending failed | Page | BR6.2 |
| `alert.consented-record-dropped` | The 4th counted attempt to store a consented record failed | Page | BR6.3 |
| `alert.session-privacy.deletion-pending` | An end route answered `deleted` false after its 10 s wait | Page | BR7.4; CN-SP13 |
| `alert.session-privacy.ending-stuck` | Any session ENDING for 1 hour or more (count only) | Page | BR6.7; feedback-insights NFR3.9; CN-SP13 |
| `alert.session-privacy.preparation-unknown` | A sweep run skipped sessions because `preparationStatus` failed (count only) | Page | BR5.6; CN-SP13 |
| `alert.session-privacy.start-surge` | More than 300 sessions started in 10 minutes (count only) | Page | Q3 A |
| `alert.scheduled-job-failed`, `alert.scheduled-job-missed` | A sweep run failed, or did not start on time (from the job runner) | Page | contracts BR6.4; W10 |
| Sweep not running (absence rule) | No `session.sweep` event for 3 minutes | Page | NFR18.3 |
| First attempt late (rule) | The `session-privacy.ending` gauge's oldest-ending-with-no-attempt age is over **2 minutes** | Page | reliability NFR3.5 |
| Session call failures (rule) | `INTERNAL` plus `STORE_UNAVAILABLE` over 1% of `session-privacy.calls` in 60 minutes with at least 200 calls, or 10 or more in 10 minutes at any count | Page | NFR3; NFR18 |

The last three are rules in the alerting service on the logged events and gauges, not new alert names.

## Added beyond the answers (for the approval step)

- The `session-privacy.calls` gauge, counted in store bucket counters by the app and emitted by the worker's sweep, with the new count field `failed`, and the call-failure rule (NFR18.1, review-01 R-08), so the good-call ratio can be measured whatever the hosting.
- Start counts kept in 10-minute bucket counters with no session ID, the probe mark, and the alert state table (NFR18.4, review-01 R-07).
- The oldest-ending-with-no-attempt age on the ending gauge, and the "first attempt late" rule, so R-11's 2-minute bound is watched in production (NFR18.1).
- The sweep absence rule (NFR18.3).
- Probe sessions excluded from the start-surge count (NFR18.4).

## Assumptions & Open Questions

- The alerting service chosen with hosting can page, evaluate absence and ratio rules over logged events, and keep the dashboard; if its free plan cannot, the paid need is stated when it is chosen (document-intake TS-10). [assumption]
- The start-surge threshold may page during a legitimate launch spike (for example after press coverage); the builder may raise it then, by a change of configuration recorded with its reason. [assumption]

# Observability Design — rules-access (U9)

This turns the unit's observability requirements (`construction/rules-access/nfr-requirements/observability-requirements.md`, NFR18.1 to NFR18.4) into a collection design, alert rules and a dashboard. Logs and metrics carry only allow-listed fields: event names, error codes, durations, counts, check IDs, library labels, change kinds and staff IDs. Never a token, an identity subject, a display name, an item value or free text.

## Sources

- Requirements: `observability-requirements.md` and `reliability-requirements.md` in `construction/rules-access/nfr-requirements/`; `aidlc/spaces/default/memory/phases/operation.md`.
- Unit design: `construction/rules-access/functional-design/rules.md` (BR7, BR11, BR12).
- Answers and the decisions applied directly: `nfr-design-questions.md` in this folder.

## 1. Logging design (NFR18.4)

- All logging goes through the contracts unit's allow-list logger. The unit adds three label fields, `libraryVersion` (the label), `changeKind` (a fixed list) and `staffId`, each kept only after the unit's value check accepts it (the same registration pattern bill-analysis uses).
- Closed event names for this unit: `library.pin`, `library.pin.fallback`, `library.build`, `library.change.proposed`, `library.change.approved`, `library.change.stale`, `library.import`, `library.sync`, `auth.sign-in`, `auth.sign-in.refused`, `auth.step-up`, `auth.rate-limited`, `accesslog.write`, `accesslog.write.failed`, `accesslog.retention`, `store.call`, `store.call.failed`. Adding events to the contracts logger's closed list is an additive change made in this unit's Code Generation.
- Each access-log entry is also sent as an `accesslog.entry` audit event through the outbox of the security design (section 5), carrying the entry's fields, each registered with the allow-list logger with its own value check. The audit stream is kept 180 days; application logs are kept 30 days.
- Correlation: a request ID is made at the route layer and carried in every event of the request; the worker uses the run's job ID. No session token and no family session ID is ever logged here.
- Levels and retention: application errors and warnings 30 days; the audit stream and the access log itself 180 days.

## 2. Metrics (NFR18.1)

| Metric | Kind | Labels |
|---|---|---|
| Health probe (read route, sign-in start route) | Gauge, every minute | route |
| Pin time | Histogram | cached or built, fallback or not |
| Cache hit ratio, cached bytes, labels held | Gauge | none |
| Store call time and errors | Histogram and counter | operation |
| Changes proposed, approved, stale, refused | Counter | changeKind, code |
| Import size and time | Histogram | none |
| Sign-ins, refusals, step-ups, rate-limited requests | Counter | outcome |
| Access-log writes and failures, retention-job runs, outbox rows unsent and oldest unsent age | Counter and gauge | outcome |
| Builds per hour, catalogue entries in force, cache bytes in use, access-log rows | Gauge | none |
| Overdue items, declared checks without a row | Gauge, daily | none |

## 3. Alerts (NFR18.2)

Alerts fire on symptoms before a target is missed. Every page-level alert reaches a person within 5 minutes.

| Alert | Condition | Severity | First action (runbook line) |
|---|---|---|---|
| Access log cannot be written | Any failed write | Page | Check the store; logged actions are refused until it returns |
| Library store unreachable | 2 minutes of failed calls | Page | Check the store; pins are on the 1-hour fallback |
| Pin failing | Two pins in a row fail, or fallback used for 30 minutes | Page | Restore the store before the 1-hour limit |
| Pin build slow | 95th percentile over 2.4 s for 15 minutes | Page | Check the library size and the index |
| Sign-in abuse | More than 3 refused sign-ins from one address in 10 minutes, or any refusal for a missing second factor | Ticket | Review the access log; check the provider's second-factor setting |
| Overdue review items | Any, weekly | Ticket | Open the overdue list |
| Declared check without a row, or retired check still in snapshots | More than a day | Ticket | Run the declaration sync |
| Retention job missed | No run in 36 hours | Ticket | Run the job; check its role |
| Audit relay behind | Oldest unsent outbox row over 15 minutes | Page | Check the logging service; the outbox keeps the rows |
| Capacity thresholds | Builds over 6 an hour per worker, catalogue over 80,000 entries, cache over 200 MB at the 95th percentile, or access-log rows over 1,000,000 | Ticket | See the scalability design, section 3 |

The alerting service is chosen with hosting (OQ2); thresholds are starting values tuned in the first month.

## 4. Dashboard (NFR18.3, one owner)

One dashboard owned by the builder: pin latency and cache hit ratio, fallback use, store errors and call time, access-log write failures, sign-ins and refusals, pending and stale changes, overdue and unsaved-check counts, and the retention job's last run.

## 5. Health and incident use (NFR10.1)

The health probe calls a read route and the sign-in start route, so it proves the store and the identity redirect work. For an incident, the access log (180 days, with its second copy) and the change records answer who did what and when; the page alerts above are what start the 6-hour clock work.

## Assumptions & Open Questions

- The logging service, alerting service and dashboard tool are chosen with hosting (OQ2); their free plans must keep 30 days of logs and allow the alerts above. [assumption]
- The `STEP_UP_REQUIRED` answer is counted under `auth.step-up`; no separate alert.

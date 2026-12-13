# Monitoring Design — rules-access (U9)

This is the platform-level monitoring that implements the observability design (`construction/rules-access/nfr-design/observability-design.md`). The logging, alerting and dashboard products are chosen with hosting (OQ2); this document states what each must collect, evaluate and deliver. Logs and metrics carry only allow-listed fields: event names, error codes, durations, counts, check IDs, library labels, change kinds and staff IDs. Never a token, an identity subject, a display name, an item value or free text.

## Sources

- The monitoring strategy being implemented: `construction/rules-access/nfr-design/observability-design.md` and `reliability-design.md`.
- Requirements: `construction/rules-access/nfr-requirements/observability-requirements.md` and `reliability-requirements.md` (NFR3.1 to NFR3.3, NFR10.1, NFR18.1 to NFR18.4).
- What runs where: `infrastructure-specification.md` in this folder.
- Operations guardrails: `aidlc/spaces/default/memory/phases/operation.md` (SLOs quantified, alerts below the SLO, one health and one error-rate metric, runbooks with escalation).
- Answers and decisions: `infrastructure-design-questions.md` in this folder.

## Metrics & KPIs

| Metric | Source | Threshold | Why it matters |
|---|---|---|---|
| Health probe (a health route that touches the store with no data and no session) | External probe, every minute | Two failures in a row | Health metric for the unit; measures NFR3.2 |
| Sign-in start probe (the sign-in start route answers with a redirect to the provider) | External probe, every 15 minutes, and at each deployment | Two failures in a row | Catches a broken provider configuration between deployments |
| Worker heartbeat | Worker event `worker.heartbeat`, every 60 seconds, carrying cache bytes and labels held | No heartbeat for 5 minutes (page, absent-data rule) | Detects a worker that is down, hung or has lost its scheduler; all other worker alerts depend on it |
| Pin time (cached, built, fallback) | Worker events `library.pin`, `library.build` | 95th percentile 50 ms cached, 3 s built; page over 2.4 s built | NFR1.1; leaves room before the target |
| Cache hit ratio, bytes held, labels held | Hit ratio from `library.pin` events (field `cached`); bytes and labels from `worker.heartbeat` | Bytes over 200 MB at the 95th percentile (ticket) | NFR14.2 |
| Fallback pins used | Worker event `library.pin.fallback` | Used for 30 minutes (page) | NFR3.1; before the 1-hour limit |
| Store call time and errors | App and worker `store.call`, `store.call.failed` | 2 minutes of failed calls (page) | Error-rate metric; NFR3.1 |
| Changes proposed, approved, stale, refused | App events by `changeKind` and code | None (dashboard) | NFR15.1 evidence; spots a stuck approval flow |
| Approval wait and `LIBRARY_BUSY` answers | App | More than 3 `LIBRARY_BUSY` answers in 10 minutes (ticket) | A long transaction or stuck lock |
| Sign-ins, refusals, step-ups, rate-limited requests | App events `auth.sign-in`, `auth.sign-in.refused`, `auth.step-up`, `auth.rate-limited` (no client address is logged) | More than 10 refusals in 10 minutes, or more than 5 `auth.rate-limited` answers in 10 minutes (ticket) | NFR7.2, NFR7.11; the per-address limit itself is enforced by the store counters |
| Access-log writes and failures | App and worker `accesslog.write`, `accesslog.write.failed` | Any failure (page) | NFR7.8, BR11.2 |
| Outbox rows unsent, oldest unsent age | `library.gauges` (count-only store query by the worker's gauge job, every 5 minutes) | Oldest over 15 minutes (page); no `library.gauges` event for 15 minutes is covered by the heartbeat page or, if the heartbeat continues, raises its own page | The audit copy must catch up (NFR3.3) |
| Retention job runs | Worker `accesslog.retention` | No run in 36 hours (ticket) | Log and counters would grow |
| Overdue items, declared checks without a row | `library.gauges` | Any, weekly (ticket); a missing row for more than a day (ticket) | BR7.1, BR4.2 |
| Builds per hour, catalogue entries in force, access-log rows | Builds counted from `library.build`; catalogue entries and access-log rows from `library.gauges` | Over 6 an hour, 80,000 entries, 1,000,000 rows (ticket) | Capacity thresholds (scalability design 3) |
| Import size and time | Fields on `library.import` | None (dashboard) | NFR1.2 evidence |

## Alerts

| Alert | Condition | Severity | Routes to |
|---|---|---|---|
| Access log cannot be written | Any failed write | Page | Builder, phone push, within 5 minutes |
| Library store unreachable | 2 minutes of failed store calls | Page | Builder, phone push |
| Pin failing, or fallback in use too long | Two failed pins in a row, or fallback for 30 minutes | Page | Builder, phone push |
| Pin build slow | 95th percentile over 2.4 s for 15 minutes | Page | Builder, phone push |
| Audit relay behind | Oldest unsent outbox row over 15 minutes | Page | Builder, phone push |
| Worker silent | No `worker.heartbeat` for 5 minutes, or no `library.gauges` for 15 minutes | Page | Builder, phone push |
| Sign-in abuse | More than 10 refused sign-ins in 10 minutes, more than 5 rate-limited answers in 10 minutes, or any refusal for a missing second factor | Ticket | Builder and founder, email |
| Retention job missed | No run in 36 hours | Ticket | Builder, email |
| Overdue or unsaved items | Overdue items (weekly); a declared check with no row or a retired check still in new snapshots for over a day | Ticket | Builder and founder, email |
| Capacity thresholds | Builds per hour, catalogue size, cache bytes or log rows over their threshold | Ticket | Builder, email |
| Probe failing | Health probe fails twice in a row | Page | Builder, phone push |
| Sign-in start failing | Sign-in start probe fails twice in a row | Ticket | Builder, email |
| Availability burn | Failed pins above 0.3% over 1 hour (ticket) or above 1% over 15 minutes (page) | Ticket or page | Builder, email or phone push |

Every page-level alert reaches a person within 5 minutes of the condition (NFR10.1, NFR18.2). Each alert links a runbook line (observability design 3); the runbook is a short checklist kept in the repository.

## SLIs / SLOs

| SLI | SLO target | Measurement window |
|---|---|---|
| Processing path available: pins that succeed (cached, built or fallback) divided by pins asked | 99.7% (the requirement floor, NFR3.1, is 99.5%) | Calendar month |
| Internal tools available: successful probe minutes divided by probe minutes | 99% | Calendar month |
| Pin latency: pins within 50 ms cached | 95% of cached pins | 30-day rolling |
| Pin build within target: builds within 3 s at launch size | 95% of builds | 30-day rolling |
| Audit copy delay: access-log entries copied to the logging service within 15 minutes | 99.9% | Calendar month |
| Log write success: logged actions that wrote their entry | 99.9% | Calendar month |

The SLO targets are above the requirements' floors where the requirement is a floor (NFR3.1 is 99.5%), so alerts fire before a target is missed.

## Logs & Tracing

- **Application logs.** JSON lines on standard output from the app and the worker, shipped to the logging service, kept 30 days at info level and above (so the success events behind the pin SLI and the cache hit ratio are kept) with the allow-list logger; each line carries a request ID (or job ID in the worker) and an event name. No session token, subject or name is ever logged.
- **Audit stream.** The `accesslog.entry` events from the audit relay go to a separate stream kept 180 days, restricted to ops. They are the second copy used in a restore.
- **Tracing.** No distributed tracing: with one app, one worker and one store, the request or job ID plus the store call timings in the logs is enough. If hosting offers free tracing it can be switched on without a design change.
- **Correlation.** The request ID travels from the route through every store call and log line; the worker uses the job ID of the run that pinned.

## Dashboards (one, owned by the builder)

| Dashboard | Owner | Contents |
|---|---|---|
| Rules-access health | Builder | Worker heartbeat (last seen), pin latency and cache hit ratio, fallback use, store errors and call time, access-log write failures and audit relay age, sign-ins and refusals, pending and stale changes, overdue and unsaved-check counts, retention job last run |

## Assumptions & Open Questions

- The phone push and email routes depend on the alerting product chosen with hosting; a free tier must support a push to the builder's phone. [assumption]
- SLO figures are starting values, tuned after the first month of real use.
- Every metric comes from an event on the logger's closed list. `worker.heartbeat` and `library.gauges` are not on the built list yet; adding them is a change note carried to Code Generation (cicd-pipeline section 8). Until then the absent-data alerts cannot be built, so they must be in place before the first deployment.
- The audit relay runs every 60 seconds (CN-1, CN-15). With that interval the 15-minute relay-behind page and the 99.9% audit-copy-delay SLO still leave a wide margin.

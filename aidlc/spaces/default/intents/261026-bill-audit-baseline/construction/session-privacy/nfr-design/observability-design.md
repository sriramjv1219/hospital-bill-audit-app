# Observability Design — session-privacy (U2)

This file shows how session-privacy reports its health (`nfr-requirements/observability-requirements.md`, NFR18.1 to NFR18.5).

- **Health metric:** the idle sweep's run, every minute.
- **Error-rate metric:** failed calls over all calls of this unit's routes.
- **Most important alerts:** endings that do not finish.

Every event, gauge and alert carries names, reasons, codes, counts and times only, never a session ID or an answer (BR1.4, BR11.1). Everything below is emitted by the worker's sweep or by a request as it happens. Nothing depends on an app process living long.

## Sources

- The requirements: `construction/session-privacy/nfr-requirements/observability-requirements.md`, `reliability-requirements.md` (NFR3.1, NFR3.5), and the check `reviews/review-02.md` there (R-16).
- The design: `construction/session-privacy/functional-design/rules.md` (BR11.1), `functional-spec.md` (W10, CN-SP13).
- The closed lists: `contracts/server/log/events.ts`, `contracts/server/log/logger.ts` (`COUNT_FIELDS`, `LOG_VALUE_UNITS`).
- How case-processing routes alerts: `construction/case-processing/nfr-design/observability-design.md` section 4.
- The answers: `nfr-design-questions.md` in this folder (Q1, R-16). The design check: `reviews/review-01.md` in this folder (R-04, R-06, R-08).
- The built route boundary: `contracts/server/routes/boundary.ts`.

## 1. Events (NFR18.1)

| Event | When | Fields |
|---|---|---|
| `session.started` | A non-probe session is created | none |
| `session.ending` | The ENDING write commits | `reason` |
| `session.ended` | Own entries deleted | `reason` |
| `session.idle-warning` | The first warning time is recorded | none |
| `session.keep-going` | A keep-alive with `kind` `keep-going` | none |
| `session.answers-locked` | `lockAnswers` sets the lock | none |
| `session.storage-answer` | A storage answer is recorded | none (no value) |
| `session.discard-override` | A discard changes an ENDING session's reason | none |
| `session.sweep` | Each run ends | `processed`, `durationMs` |

Route failures are still logged by the boundary as `route.failure` and `route.fault` with their code. The error rate does not use them, because they carry no route (section 2).

## 2. Gauges and counters, emitted by the sweep (NFR18.1, R-16)

Once per run, in the housekeeping part (performance-design section 4), the sweep sends:

| Gauge | `count` | Other field |
|---|---|---|
| `session-privacy.active` | ACTIVE sessions, probe sessions excluded | — |
| `session-privacy.ending` | ENDING sessions | `durationMs`: age of the oldest ending with `last_attempt_at` NULL (0 when none) |
| `session-privacy.ending-over-1h` | ENDING sessions with `ending_since` 1 hour or more ago | — |
| `session-privacy.calls` | Calls in one finished minute | `failed`: those answering `INTERNAL` or `STORE_UNAVAILABLE` |

**Calls are counted in the store, emitted and deleted together.** Each of this unit's nine route operations (reliability-design section 1) adds to the current minute's `session_call_count` row through the route boundary's new **outcome hook** (`onOutcome`, a contract change note; security-design section 5, review-01 R-04). The boundary calls it exactly once per request on every return path, including the failures it raises itself:

- Origin;
- missing cookie, resolve and gate;
- rate limit;
- body and parse;
- the call's own failure and a fault.

`failed` is added when the code is `INTERNAL` or `STORE_UNAVAILABLE`. Resolution failures, the main source of `STORE_UNAVAILABLE`, are therefore counted. The hook runs in `after()`, so it adds no time to the answer. A failed increment is logged as `unit.failure` and never changes the answer. The error rate is taken from these counters only, not from the route failure logs. The sweep reads every finished minute and deletes it in one statement, inside one transaction, and writes one `session-privacy.calls` line per minute as soon as that transaction commits.

- A **missed run** leaves the rows in place, and the next run emits them.
- A **repeated or overlapping run** cannot read a row twice, because the first one deleted it.

So no minute is lost or counted twice (review-02 R-16). The only gap is a process stopping in the instant between the commit and the log write, which loses that run's minutes; this is accepted.

```sql
-- Housekeeping (sketch): read and delete finished minutes in one statement.
DELETE FROM session_privacy.session_call_count
WHERE minute_start < date_trunc('minute', now())
RETURNING minute_start, calls, failed;   -- one gauge line per row after COMMIT
```

## 3. The start surge (NFR18.4, R-16)

- **Counting.** `startSession` adds one to the current minute's `session_start_count` row for every non-probe start. A probe start carries `is_probe`, set only through the `probe` input of `POST /probe/session`, and is not counted.
- **The check, once per run.** The sweep sums the rows of the **last ten minutes**, the current one included. A burst across any 10-minute edge is therefore seen.
- **Raising.** If the sum is over 300, and `alert_state.last_raised_at` for `alert.session-privacy.start-surge` is more than 10 minutes ago or absent, it raises the alert with the sum as its count. It updates `last_raised_at` in the same transaction.
- **Clean-up.** Rows older than 15 minutes are deleted in the same housekeeping.
- Sessions later discarded or replaced were counted when they started, so a loop of starts and discards is still seen.

## 4. Alerts (NFR18.2, NFR18.3)

The builder owns every alert and is paged for each, through the alerting service chosen with hosting. The founder gets a weekly summary of counts: deletion-pending answers, stuck endings, dropped records, owner-deletion failures and start surges.

| Alert | Raised by | When |
|---|---|---|
| `alert.owner-delete-failed` | Ending runner | An owner's 6th counted attempt failed (once per owner per ending) |
| `alert.job-cancel-failed` | Ending runner | The job cancel failed (once per ending) |
| `alert.consented-record-dropped` | Ending runner | The 4th counted record attempt failed |
| `alert.session-privacy.deletion-pending` | End route | It answered `deleted` false |
| `alert.session-privacy.ending-stuck` | Sweep | Any session ENDING 1 hour or more (count only) |
| `alert.session-privacy.preparation-unknown` | Sweep | Sessions skipped because `preparationStatus` failed (count only) |
| `alert.session-privacy.start-surge` | Sweep | More than 300 starts in the last 10 minutes, at most once per 10 minutes |
| `alert.scheduled-job-failed`, `alert.scheduled-job-missed` | Job runner | A run failed, or did not start on time |
| Sweep not running (rule) | Alerting service | No `session.sweep` for 3 minutes |
| First attempt late (rule) | Alerting service | `session-privacy.ending` `durationMs` over 120,000 |
| Session call failures (rule) | Alerting service | `failed` over 1% of `count` summed over 60 minutes with at least 200 calls, or 10 or more failed in 10 minutes |

The "once per owner per ending" and "once per ending" alerts keep their state in two named columns of the session's own `session` row, which are deleted with it (security-design section 2, review-01 R-08):

- `owners_alerted` (a list of owner names) records which owners have already raised `alert.session-privacy.deletion-pending`; the alert is raised only when the owner is added to the list.
- `cancel_alerted` (true or false) records that `alert.job-cancel-failed` has already been raised for this ending; it is raised only when the flag goes from false to true.

Both updates are conditional single-row writes, so two runners cannot raise the same alert twice. Only the start surge, which is not per session, uses `alert_state`.

## 5. Closed lists (NFR18.4)

The change note adds:

- **Events:** the CN-SP13 events.
- **Gauges:** `session-privacy.active`, `session-privacy.ending`, `session-privacy.ending-over-1h` and `session-privacy.calls`.
- **Alerts:** `alert.session-privacy.preparation-unknown`, `deletion-pending`, `ending-stuck` and `start-surge`.
- **Count field:** `failed` joins `COUNT_FIELDS`.
- **Field value:** `reason` takes `finished`, `idle` or `discarded`. If that needs a registered value check, `session-privacy` joins `LOG_VALUE_UNITS` in the same change note.

## 6. Dashboard (NFR18.5)

One dashboard, owned by the builder, shows:

- **Sessions:** active and ending sessions, endings over 1 hour, the age of the oldest ending with no attempt.
- **The sweep:** its run duration and how often it runs.
- **Endings:** endings by reason, owner and cancel failures, deletion-pending answers, dropped records.
- **Traffic:** starts per minute, the good-call ratio per hour and per month.

## 7. Tests

- **Logger test:** every new event, gauge, count field and value is kept; an unknown one is dropped.
- **Counter test:** 100 calls with 3 forced failures, spread over several app processes that stop early, give one gauge with `count` 100 and `failed` 3. A skipped run is followed by a run that emits both minutes; a repeated run emits nothing twice. A further case sends requests that fail at the boundary (bad Origin, resolve `STORE_UNAVAILABLE`, rate limit, oversized body) and checks that each is counted once, and that the resolve failure is counted in `failed` (R-04).
- **Alert de-duplication test:** two runners ending the same session raise `deletion-pending` once per owner and `job-cancel-failed` once (R-08).
- **Surge test:**
  - 301 starts spread over minutes 5 to 14 raise one alert (crossing a 10-minute edge);
  - 300 raise none;
  - probe starts are not counted;
  - a second surge within 10 minutes raises no second alert.
- **Alert tests** in the test environment for every row of section 4.
- **The marker test** (security-design section 8).

## Changes to the wording of frozen requirements (listed for the founder at the approval step)

- **NFR18.4:** start counts are one-minute rows summed over the last ten minutes, not 10-minute buckets (R-16).
- **NFR18.1:** finished call minutes are deleted as they are emitted, not kept for an hour (R-16).

## Added beyond the answers (for the approval step)

- One `session-privacy.calls` line per finished minute (section 2).
- Probe sessions left out of the active gauge (section 2).
- `alert.job-cancel-failed` raised once per ending rather than on every failed cancel, so a stuck cancel does not page every minute; the 1-hour page still follows (section 4).
- Per-session alert de-duplication kept in two named columns of the session row, `owners_alerted` and `cancel_alerted` (section 4, R-08).
- Calls counted through the route boundary's outcome hook, so failures the boundary raises itself are counted too (section 2, R-04; a contract change note).

## Assumptions & Open Questions

- The alerting service chosen with hosting can evaluate absence and ratio rules over logged gauges and page the builder; if its free plan cannot, the paid need is stated when it is chosen. [assumption]

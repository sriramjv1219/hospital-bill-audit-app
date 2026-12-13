# Reliability Design — feedback-insights (U7)

This design shows how the unit behaves when its stores are slow or down, and how records still leave on time. It covers the timing of a store attempt and of session deletion, idempotency and recovery. Feedback is useful but never essential: a family's check works without it. The hard promises are that no token outlives its session, and that every record is gone 90 days after its storing hour.

## Sources

- Requirements: `construction/feedback-insights/nfr-requirements/reliability-requirements.md` (NFR3.1 to NFR3.9, NFR6.1) and `performance-requirements.md`.
- Workflows W4 to W6 and the scenarios S8, S9, S11, S18 to S22: `construction/feedback-insights/functional-design/functional-spec.md`.
- The shipped policies `STORE_POLICY`, `CONSENTED_RECORD_POLICY` and `OWNER_DELETION_POLICY`: `contracts/server/retry/policies.ts`. The job runner: `contracts/server/jobs/scheduledJobs.ts`.
- Guarded writes (CN-FI12), tables and functions: `security-design.md` in this folder.
- Answers Q1 to Q3: `nfr-design-questions.md` in this folder.

## 1. Time limits and retries

| Call | Limit | Retries | Who retries |
|---|---|---|---|
| A session-store call (any guarded write, read or delete) | 5 s, cancelled on the store at the limit, answering `STORE_UNAVAILABLE` (CN-FI12) | none inside a store attempt; otherwise as the feedback route answers (the family can retry) | session-privacy for whole attempts |
| `store_record` (writer) | 4 s on the server, 5 s on the client | none (CN-FI11) | session-privacy retries the attempt |
| `increment_insurance_total()` (writer) | 4 s on the server, 5 s on the client | none; on failure the flag is removed and the family can click again | the family |
| `grouped_counts` (reader) | 15 s on the server and the client | none (CN-FI11) | staff reload the view |
| A deletion-role call | 4 s on the server, 5 s on the client | none inside a run | the next run, 60 s later |
| A store attempt (`storeConsentedRecord`) | answers within 10 s | up to 3 (4 attempts; waits of 1, 2 and 4 s) | session-privacy, `CONSENTED_RECORD_POLICY` |
| `deleteSessionData` | 10 s in all, on one deadline: `markClosed` (at most 2 s) and the wait for the guard share the first 5 s; `deleteSession` has the remaining 5 s (R-07) | up to 5 | session-privacy, `OWNER_DELETION_POLICY` |

No circuit breaker is used. Each call has a short limit, and each role has a small pool of its own, which isolates a slow quality view from a store attempt. A failure answers at once to its caller, which owns the retry.

## 2. The store attempt and session deletion (NFR3.3, NFR3.4)

```mermaid
sequenceDiagram
    participant SP as session-privacy endSession
    participant FI as feedback-insights
    participant SS as Session store
    participant RS as Record store
    SP->>FI: storeConsentedRecord (10 s)
    FI->>SS: insertIfAbsentIfOpen token
    FI->>RS: store_record (4 s on the server)
    FI-->>SP: stored true, or STORE_FAILED
    SP->>FI: deleteSessionData (10 s)
    FI->>SS: markClosed (at most 2 s)
    FI->>FI: wait for guard, until 5 s from the start
    FI->>SS: deleteSession (the remaining 5 s)
    FI-->>SP: deleted true
```

Text fallback: session-privacy asks this unit to store the record. The attempt writes the token to the session store, then calls `store_record` on the record store, and answers within 10 s. session-privacy then asks for session deletion. This unit marks the session closed in the session store, taking at most 2 s. It waits for any write still in flight until 5 s have passed since the deletion started, then deletes the session's rows in the remaining 5 s and answers. So the whole deletion answers within 10 s.

Why no token or record can outlive the session:

- **Every write after `markClosed` is refused** by the session store itself (CN-FI12), whichever process sends it. So a token can never be written after deletion.
- **A record write needs the token's ID.** The attempt writes the record only after `insertIfAbsentIfOpen` answered the ID. A record write already sent before `markClosed` either commits or is rolled back by the server's 4 s limit. A committed record is consented and unlinked, so keeping it is allowed (functional spec, W5).
- **A connection that hit its client limit is destroyed**, so no half-finished statement is reused.

**The deletion budget (R-07).** `deleteSessionData` takes one deadline of 10 s from its start, and each step gets what is left of it:

- `markClosed` gets at most 2 s. If it fails or times out, deletion answers a failure and deletes nothing, because deleting without the marker would let a late write land. session-privacy retries the whole deletion, which is safe because `markClosed` and `deleteSession` are safe to repeat (NFR3.5);
- the wait for the in-process guard ends 5 s after the start, however long `markClosed` took;
- `deleteSession` gets the remaining 5 s. A run past 10 s is a failed attempt and is retried.

**No call after the answer (NFR3.3).** A store attempt carries one 10 s deadline. Once it has answered, at that deadline or earlier, it starts no further call: each step checks the deadline before it starts. An extract read that answers after that is discarded, and nothing is built from it. Fake-clock tests check both: an attempt with a slow extract read answers at 10 s and makes no token or record call after it; a late extract answer leaves no trace.

**Idempotency.** Every attempt for one session uses the one token ID, and `store_record` inserts only if the ID is absent. So a retry, a timed-out commit and a resumed `endSession` all leave exactly one record (S9).

## 3. When things fail (NFR3.1, NFR3.2, NFR3.5)

| Failure | What happens | Recovery |
|---|---|---|
| Session store down during a session | Feedback calls answer `INTERNAL`; the check, report and letters go on | The family retries; nothing half-written |
| Record store down at close | Each attempt answers `STORE_FAILED`; after 4, session-privacy drops the record, alerts and deletes the session | The alert pages the builder; no family is affected |
| Record store down for the Insurance Check | The flag is removed and the call answers `INTERNAL` | The family can click again |
| Deletion fails | session-privacy retries 5 times, then alerts and keeps the session `ENDING` | The builder is paged at 1 hour (NFR3.9) and runs `deleteSessionData` by hand within 1 day. The marker is kept until 24 hours after that last deletion (CN-FI12) |
| A deletion run fails partway | Records already deleted stay deleted; the job runner alerts | The next run catches up |
| Worker stopped | The outside check alerts at 5 minutes; every read still hides expired records | On restart the job runs at once and catches up |
| Quality view slow | Stopped at 15 s, answering `INTERNAL` | Staff reload; the slow-view alert starts the pre-approved summary-table fallback (performance design, section 3) |
| A time value outside the store's bounds | The function refuses and changes nothing; the caller answers `INTERNAL` with reason `clock_out_of_bounds` | The record-store error alert pages the builder, who checks the host clock and the offset setting |

**Degradation tiers.** The family's check is the critical path and never waits on this unit. Feedback and the Insurance Check are important, and degrade to a retry. The quality view and the monthly total are nice to have, and wait for the store.

## 4. Deletion on time (NFR3.6)

- The deletion job runs every 60 s in the worker through the job runner, in batches of 500, until none is due (performance design, section 4).
- Every function that reads records hides those whose `delete_by` has passed. It uses the `now` passed in from the injected application clock, so a late run never shows an expired record (BR6.3). The store refuses a `now` more than 5 minutes from its own clock (security design, section 2).
- After each run the job publishes the counts of records more than 5 minutes and more than 1 hour past due, the store size and how long ago routine cleanup last ran (R-11, R-12, R-08). The records-past-due page fires on any record more than 1 hour past due.
- The job runner raises the failed and missed alerts. The outside absence check covers a stopped worker (observability design).

## 5. Health checks

The unit has no health route of its own. Its health is visible through four signals:

- the family service's external probe (NFR3.1);
- the internal route's uptime (NFR3.2);
- the deletion job's metrics and the outside check (section 4);
- the feedback error-rate metric.

A deep check against the record store is the deletion job itself, which calls it every minute.

## 6. Recovery (NFR3.7, NFR3.8; Q3 A)

- **No backups.** The restore history is set to the shortest the product allows, at most 24 hours. It is used only to recover from a mistake within that window, never to keep records.
- **Store lost (RTO 1 day).** The builder creates an empty database from the versioned schema migrations, with the four roles and their functions, and points the credentials at it. All records are lost, which is accepted.
- **Monthly total (Q3 A).** On the first working day of each month, a recurring ticket reminds the builder to run the `insurance-total` command on their machine. The command calls `insurance_total()` with the total-reader credential, which can do nothing else, and prints the number. The builder sends it to the founder, who records it. After a store loss, the builder seeds the total with the last recorded number by running `set_insurance_total(count)` as the owner, as the last step of the restore (R-10). The command needs a network path from the builder's machine to the record store, which Infrastructure Design provides.
- **Restore drill before launch.** The builder creates an empty store from the migrations, seeds the total, the app starts against it, and a synthetic close stores a record.

## 7. Deterministic record building (NFR6.1)

Building the record is pure and takes the extracts, the answers and the clock. A property test over synthetic extracts checks that two builds are equal apart from `recordId`. The record ID comes from the token, not from the build.

## Assumptions & Open Questions

- session-privacy keeps the `ENDING` state, its retries and the 1-hour page (NFR3.9) in its own design. This unit only answers `deleteSessionData`. [assumption]
- The versioned schema migrations, with roles and functions, are written in Code Generation and run by the builder. Infrastructure Design decides where they run. [assumption]

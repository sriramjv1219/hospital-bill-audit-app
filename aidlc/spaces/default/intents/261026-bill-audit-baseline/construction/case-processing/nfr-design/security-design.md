# Security Design — case-processing (U5)

This file designs how case-processing meets its security and privacy requirements (`nfr-requirements/security-requirements.md`, NFR6.1 to NFR19.1). It also settles the open points R-16, R-17, R-20 and part of R-15 from the requirements check (Q1 A). The unit holds no bill content, so the design is about control of writes, complete deletion and release, and keeping session data out of logs.

## Sources

- Requirements: `construction/case-processing/nfr-requirements/security-requirements.md`, `reliability-requirements.md` (NFR3.4) and their check `reviews/review-02.md` (R-15 to R-21).
- Design: `construction/case-processing/functional-design/functional-spec.md` (W1 to W12), `rules.md` (BR1, BR2.8, BR3.3, BR5.3, BR9.1), `entities.md` (the field names used below).
- Contracts: `inception/contract-design/contract-summary.md` (C1, C6, C9, D-CD8, CN-33, CN-35, CN-36); `contracts/server/store/guardedSessionStore.ts`, `contracts/server/guard/lateWriteGuard.ts`, `contracts/server/registry/sessionKeyed.ts`, `contracts/server/log/logger.ts`.
- Answers Q1 to Q4: `nfr-design-questions.md` in this folder.

## 1. Roles and grants (NFR7.2, R-17)

Two database roles own this schema's data; a migration role changes the schema at deploy time only. The grants below are what the database enforces. Everything marked "WHERE" is enforced by the statement and proved by store tests (TS-9).

**`cp_operations`** (the app process; in the worker, the LeaseChecker and calls made through other units' jobs):

| Table | Insert | Update (columns) | Delete |
|---|---|---|---|
| `ProcessingJob` | yes | `state`, `fromStep`, `onlyFileIds`, `queuedAt`, `finishedAt`, `stopRequested`, `leaseToken`, `leaseHolder`, `leaseExpiresAt`, `resumeCount`, `steps`, `currentStep`, `pagesAnswered`, `failedPages`, `failureCode`, `originalsReleased`, `releaseMarker`, `recordedEnd`, `requeuedAt` | yes |
| `SessionProcessing` | yes | `revision`, `photoPagesSeen`, `idleSince`, `idleMs` | yes |
| `ProcessingRateCount` | yes | `windowStart`, `count` | yes |
| `ProcessingClosedSession` | yes | — | yes (expired markers only, WHERE) |

**`cp_job`** (the worker's JobExecutor, LeaseKeeper, ReleaseCoordinator, Claimer, ScheduledJobScheduler, Heartbeat):

| Table | Insert | Update (columns) | Delete |
|---|---|---|---|
| `ProcessingJob` | no | `state`, `startedAt`, `finishedAt`, `steps`, `currentStep`, `leaseHolder`, `leaseToken` (claim only), `leaseExpiresAt`, `runFileIds`, `pagesAnswered`, `failedPages`, `hasPhotoPages`, `checkRunId`, `runPurpose`, `findingsRevision`, `ruleLibraryVersion`, `failureCode`, `originalsReleased`, `releaseMarker`, `recordedEnd`; on the session's **held** job only (WHERE): `state`, `queuedAt`, `requeuedAt`, `fromStep`, `onlyFileIds`, `finishedAt` (W3 step 9, BR2.9) | no |
| `SessionProcessing` | no | `ruleLibraryVersion`, `rulesFromFallback`, `photoPagesSeen`, `revision`, `firstLookReadyAt`, `reportReadyAt`, `idleSince`, `idleMs` | no |
| `ScheduledJobRun` | yes | every column | no |
| `WorkerHeartbeat` | yes | every column | yes (its own row at exit; rows stale for a day) |

The matrix was checked against every write of W1 to W12 (review R-01): `startJob` and the merge (W1, W2) set `photoPagesSeen`, `fromStep` and `onlyFileIds`; `retryJob` (W7) inserts a job; `cancel` (W8) sets `cancelled`, `finishedAt` and `stopRequested`; the lease check (W10) re-queues with `fromStep`, `steps`, `resumeCount` and `requeuedAt`, or ends a job `INTERRUPTED` with `pagesAnswered`, `failedPages`, `originalsReleased` and the held follow-up; the worker's steps (W3 to W6) write the step, read, rule-pin, check and ready fields. A store test performs each of these writes with its role, and a second test confirms that a write outside the lists is refused.

`stopRequested` is not in `cp_job`'s update list, so no worker can clear a cancel (BR5.3). `cp_job` reads `ProcessingClosedSession` only through the job write's own existence checks (section 3). The fields `releaseMarker`, `recordedEnd` and `requeuedAt` are added to `ProcessingJob`, and `idleSince` and `idleMs` to `SessionProcessing`, by a change note in Code Generation (R-15, R-21; observability-design section 2). The worker process holds both roles in two separate pools (performance-design section 4); the app process holds only `cp_operations`.

## 2. The route boundary and the rate count (NFR7.3, NFR7.4, R-17)

The three routes use the family boundary (`contracts/server/routes/boundary.ts`, `origin.ts`): session through session-privacy, then the Origin check on the two `POST` routes (`403 ORIGIN_REJECTED`), then `Cache-Control: no-store`, rendered per request, never prerendered (FR2.10). The rate count is taken **at the boundary of these three routes only**, after the session check and before the operation, so `startJob` calls made by the line-fix, type, bill-stage, upload-complete, password and remove-file routes (CN-CP6) are never counted here.

The count is one statement on `ProcessingRateCount`, keyed by session ID and route group (two rows a session at most), with a `windowStart` column: an upsert that starts a new window with `count` 1 when `windowStart` is more than a minute old, and otherwise raises `count`, and answers the new value (R-11); past the limit (30 a minute for the two `POST` routes, 60 for `GET /progress`) the route answers 429 `RATE_LIMITED`. CN-CP4 is extended to add `429 RATE_LIMITED` to the documented answers of `POST /processing`, `POST /processing/retry` and `GET /progress`. The count checks the closed-session marker like every other insert (section 3).

## 3. No late writes after deletion starts (NFR7.6, NFR7.8, R-16)

**This unit's own writes (R-16).** `deleteSessionData` runs in this order, each step one transaction:

1. Take the session lock, then insert `ProcessingClosedSession` (session ID, `closedAt`) if absent: the closed-session marker, kept 24 hours (`GUARDED_MARKER_TTL_MS`, the CN-35 pattern).
2. Cancel (W8): queued and held jobs `cancelled`, `stopRequested` on a running job.
3. Delete every `ProcessingJob`, the `SessionProcessing` row and the `ProcessingRateCount` rows of the session.
4. Answer deleted if none remains; otherwise `STORE_UNAVAILABLE`.

**The session lock (review R-03).** A `NOT EXISTS` check alone does not stop the race under PostgreSQL's default isolation: a `startJob` transaction that checked before the marker committed could commit its new rows after step 3's delete ran. So every transaction that creates or queues work for a session, and step 1 of `deleteSessionData`, first takes a per-session transaction lock, `pg_advisory_xact_lock(hashtextextended('cp:' || sessionId, 0))`, which is held until that transaction ends. These transactions are `startJob`, `retryJob`, the merge into a held job, the rate count and the LeaseChecker's re-queue (BR5.2). Inside the lock each checks that no `ProcessingClosedSession` row exists for the session and writes nothing if one does. So either the work transaction committed first, and step 3 then sees and deletes its rows, or it runs after step 1 and finds the marker. `startJob` calls `pagesToProcess` before it opens the transaction, so the lock is held for milliseconds. A transaction lock lives only inside one transaction, so it works behind a connection pooler that hands out connections per transaction (unlike the session-held locks Q4 rejected).

The marker check does not apply to `cancel`, to `deleteSessionData`'s own steps, or to writes that end a job: steps 2 and 3 run after the marker exists and must still work (BR1.1). Markers older than 24 hours are removed by step 1 of each `deleteSessionData` call.

**Worker writes.** Every `cp_job` write to a job carries `WHERE jobId = $1 AND leaseToken = $2`, and a write that also touches `SessionProcessing` or the held job is in the same transaction and needs the `SessionProcessing` row to exist (BR5.3). After step 3 neither exists, so the write changes nothing and the worker stops.

```sql
-- shape of every job-role write (illustrative)
UPDATE cp.processing_job
   SET steps = $3, current_step = $4
 WHERE job_id = $1 AND lease_token = $2
RETURNING job_id;          -- no row: lease lost or session deleted -> stop
```

**Other units' writes (NFR7.8).** The worker is a separate process, so the in-process guard does not reach it. document-intake, bill-analysis and findings-report refuse a write for a closed session by a marker in the shared store (their `GuardedSessionStore` or a record-level check). Build and Test runs the integration test with the app and the worker as two processes. The two-process test for this unit's own writes holds a `startJob` transaction open after its marker check while deletion starts, and confirms no job or `SessionProcessing` row survives.

## 4. Fencing and the lease check (NFR7.6)

`cp_job` writes are fenced by `leaseToken` (section 3). The LeaseChecker (`cp_operations`) takes over an expired job with one statement that checks `leaseExpiresAt < now()`, raises `leaseToken`, and sets `leaseHolder` to its own worker and `leaseExpiresAt` to now plus 45 s (review R-02). While it works on the job (the release path of section 5 can make several document-intake calls), its worker's LeaseKeeper renews that lease every 15 s like any other, so no other check takes the job from it. Each worker runs one lease check at a time (a check that is due while the last one runs is skipped). The old holder's next write then finds a different token and changes nothing; the takeover's own final write carries the new token and the session's `revision`. A renewal is `UPDATE … SET leaseExpiresAt = now() + 45 s WHERE jobId AND leaseToken`; a renewal that changes no row stops the job at once.

## 5. Releasing originals (NFR8.3, NFR8.4, R-15)

The ReleaseCoordinator runs whenever a job's reading ends, however it ends except cancellation:

1. **Mark** (a `cp_job` write with the lease token, or the LeaseChecker's takeover): set `releaseMarker` and `recordedEnd` (`read-done`, `failed:<code>`, `timed-out` or `interrupted`). A worker that has lost its lease is refused here and releases nothing.
2. **Record**: `recordReadResults` with every unanswered page of `runFileIds` recorded failed, and one more try for any read page whose result could not be recorded (NFR8.4).
3. **Release**: `releaseOriginal` for every file in `runFileIds`.
4. **End**: one write that sets `originalsReleased`, clears `releaseMarker` and `recordedEnd`, and applies the recorded end: `read-done` sets the read step `done`; any other value ends the job (with the held follow-up queued in the same transaction, W3 step 9).

Steps 2 and 3 are safe to repeat, because both document-intake calls answer by the page's or file's current state (document-intake NFR3.3, NFR3.8).

**The marker applies only while the read step is open (R-15).** Step 4 clears it, so a job in its bill-model, checks, findings or report step never carries it. When the LeaseChecker finds an expired job:

- **with `releaseMarker` set:** it first reads `stopRequested`. If a cancel was asked, it repeats steps 2 and 3 and then ends the job `cancelled` (with the held follow-up cancelled too, W8), never queuing it again. Otherwise it repeats steps 2 to 4 itself and applies `recordedEnd`. If that end was `read-done` (the read step finished but the job did not), it then goes on as BR5.2 says: queue the job again from the first step not done (bill-model), raise `resumeCount`, and end it `failed` `INTERRUPTED` instead if `resumeCount` was already 1;
- **without the marker:** BR5.2 as written, resuming from the first step not done; a job interrupted in its read step that has `resumeCount` 1 goes through steps 1 to 4 with `recordedEnd` `interrupted`.

A job with `originalsReleased` set never reads again; its resume or retry starts from the bill model (BR2.9).

**A page whose result cannot be recorded (NFR8.4).** It is added to `pagesAnswered`, counted in `failedPages`, retried once in step 2, and its file is released in step 3. The need on document-intake stays as listed in the requirements: its re-upload prompt offers every page of a released file that has no recorded result (a change note entered with this unit's Code Generation).

## 6. Deletion and the registry (NFR8.2)

`deleteSessionData` is section 3's four steps and answers within 2 s (performance NFR1.4). The registry change note adds `SessionProcessing` and `ProcessingRateCount` for case-processing; `ProcessingClosedSession` is a marker, not session data, and expires after 24 hours like the contracts' own markers. `listSessionKeyedEntities` answers `ProcessingJob`, `SessionProcessing`, `ProcessingRateCount`. The deletion-list test and the start-up wiring check compare it with the registry.

## 7. No bill content (NFR8.1, NFR8.5, NFR7.10)

- Records hold IDs, states, step names, counts, times, codes and the rule label only (`entities.md` plus the change-note fields).
- The logger takes only the closed fields; a called unit's `reason` is never copied, only its code; gauges carry no ID; `jobId` only on job events (observability-design).
- Check outcomes and page images stay in the worker's memory. The worker writes no temporary file; error reports carry codes only. Swap is off or encrypted and core dumps are off on the worker host (Infrastructure Design).
- The marker test runs a synthetic bill with a marker through a full job, a failed step, a retry and a worker crash, and searches every record, log line, metric, alert and the worker host's files.

## 8. Other controls

| Control | Design | NFR |
|---|---|---|
| Inputs | zod strict schemas from the contracts shapes; `registerScheduledJob` refuses an interval outside 60 to 86,400 s or a duplicate name | NFR7.5 |
| No steps in the app | The in-app worker starts only when the profile is `development` or `e2e`; the production profile with it on refuses to start | NFR7.7 |
| Worker host | No inbound port except the host's health check; the two role passwords and any other secret come from the platform's secret store at start-up; never in the image | NFR7.9 |
| Encryption and residency | TLS 1.2 or later on every store connection (`sslmode=verify-full`); the store encrypted at rest by the provider; store and worker in the founder's chosen location | NFR7.1, NFR9.1 |
| One rule version per session | The pinned label is written once with `WHERE ruleLibraryVersion IS NULL` (first writer wins, BR4.1) and every run reads it | NFR6.1 |
| Incident evidence | Job ends, interruptions, failed build steps, refused late writes (logged as `job.cancelled` with code `SESSION_INVALID`) and release failures (`job.step-failed` with code) are enough to follow a job without bill content | NFR10.1 |
| No processor | Nothing leaves the unit but counts, codes and times to the log and alert service | NFR19.1 |

## 9. Threat coverage

| Threat | Example | Control |
|---|---|---|
| Spoofing | A request for another session's progress | The session comes only from session-privacy; the browser sends no job or session ID (section 2) |
| Tampering | A stale worker overwriting a resumed job | Lease-token fencing in the store (section 4) |
| Tampering | A start racing a deletion | The per-session transaction lock and the closed-session marker (section 3) |
| Tampering | A worker clearing a cancel | `stopRequested` not in `cp_job`'s grants (section 1) |
| Repudiation | Not knowing whether originals were released | `job.*` events with codes; `originalsReleased` on the job (section 5) |
| Information disclosure | Bill content in a log or error | Closed logger fields; codes only; marker test (section 7) |
| Information disclosure | A job record outliving its session | Closed-session marker and deletion (sections 3 and 6) |
| Denial of service | Scripted starts or polling | Rate counts at the route boundary; one queued or running job per session (section 2) |
| Elevation of privilege | The app process running steps | Production start-up check; the app holds no `cp_job` credentials (section 8) |

## Changes to the wording of frozen requirements (listed for the founder at the approval step)

- **Performance NFR1.6** (R-05, Q2 A): the admission rule is replaced. Jobs are claimed in arrival order with no admission check; readers serve the earliest-started reading job first; a job's read budget starts when it becomes the earliest reading job on its worker (performance-design section 3); the page count comes from `pagesToProcess` at the start of the read step, so no count is stored at queue time. Worst case: two 60-page photographed bills on one worker can reach the 15-minute job limit.
- **Security NFR8.3** (R-15): the release marker is cleared when the read step ends, and the lease check continues with BR5.2 after a completed read.
- **Observability NFR18.1** (R-21): first-look and report-ready times are sent once per session in system time; queue wait counts from the job's latest entry to the queue.

## Replaced confirmed points (R-20, listed for the approval step)

- The questions file's applied point "`POST /processing` and `POST /processing/retry` count in the family route limit of 300 calls a minute" is replaced by this unit's own counts: 30 a minute for the two `POST` routes and 60 for `GET /progress` (section 2).
- The applied point "the app's role can queue, read progress, cancel and delete, but never claim a job or write a step" is reshaped into the two roles of section 1: the app holds only `cp_operations`, which cannot claim or write a step; the worker holds both.

## Additions beyond the confirmed answers (listed for the founder at the approval step)

- The closed-session marker table `ProcessingClosedSession` and its 24-hour life (R-16).
- The fields `releaseMarker`, `recordedEnd` and `requeuedAt` on `ProcessingJob`, and `idleSince` and `idleMs` on `SessionProcessing` (R-15, R-21).
- 429 `RATE_LIMITED` in CN-CP4's documented answers (R-17).
- The per-session transaction lock that serialises work against deletion, and the exemption of cancel, deletion and job ends from the marker check (review R-03).
- The lease check sets a fresh 45 s lease when it takes over a job, renews it while releasing, and checks `stopRequested` first on the release-marker path; one lease check at a time per worker (review R-02).

## Assumptions & Open Questions

- document-intake, bill-analysis and findings-report keep their closed-session marker in the shared store; the two-process test in Build and Test proves it. [assumption]
- The store product supports column-level grants and `FOR UPDATE SKIP LOCKED` (both are standard in PostgreSQL); confirmed when the product is chosen. [assumption]

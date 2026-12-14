# Reliability Design — test-set-quality (U10)

This document says how the unit keeps its two hard promises: a check goes live at most once per pending promotion, and a deleted bill stays deleted, even after a restore. It also covers:

- failure behaviour for each dependency;
- the jobs;
- resumable uploads and downloads;
- the idempotent beta sink;
- backup and restore;
- the test plan.

## Sources

- Requirements: `construction/test-set-quality/nfr-requirements/reliability-requirements.md` (NFR3.1 to NFR3.10, NFR6.1), and NFR8.2 to NFR8.6 in `security-requirements.md`.
- The promotion state machine, the withdrawal workflow and the error table: `construction/test-set-quality/functional-design/functional-spec.md` (W7, W9, section 9).
- rules-access's built `setCheckLive`: `units/rules-access/changes/promotion.ts`.
- The job runner: `contracts/server/jobs/scheduledJobs.ts` (D-CD9).
- Contract time limits: `inception/contract-design/contract-summary.md`.
- Answers and the decisions applied directly: `nfr-design-questions.md` in this folder.

## 1. Calls and retries (NFR3.8)

| Call | Limit | Retries | On final failure |
|---|---|---|---|
| Test-set database (app, job, export and render roles) | 5 s per call | Up to 3, at 100, 200 and 400 ms, with jitter, for connection errors and serialization failures only | `STORE_UNAVAILABLE`; the transaction is rolled back, so nothing is half-written |
| File area: read and write | 5 s per call (a streamed transfer is limited by progress, not total time: 5 s with no bytes) | Up to 3, as above | `STORE_UNAVAILABLE`; a half-written object is deleted, or left to the sweep |
| File area: delete | 5 s | None in the request; the hourly retry instead | Row kept in FileDeletionPending |
| rules-access `authorize`, `checkAccess`, `promotionBasis` | rules-access's limits | rules-access's rules | The route answers the error and writes nothing (BR11.1, BR8.11) |
| rules-access `setCheckLive` | 30 s | None; the settle step instead | Record left pending (section 3) |
| feedback-insights `groupedRatings` | 15 s | None | "Ratings unavailable" (BR9.5) |
| Renderer child process | 20 s per page; 1 GiB operating-system memory limit; at most 2 per process, queue wait at most 10 s | None | Original's page not rendered: the next task or an on-demand render does it; upload completion refused `VALIDATION_FAILED` if the one-page check cannot run; queue full or wait over 10 s: `STORE_UNAVAILABLE` |

## 2. The promotion race (NFR3.4, R-11)

```text
promote(checkId, runId):
  basis1 = promotionBasis(checkId, run.ruleLibraryVersion)   -- read 1
  gate(basis1, run)  -> shortfalls? answer PROMOTION_GATE_FAILED, write nothing
  INSERT PromotionRecord(status='pending', versionInForce=basis1.versionInForce, ...)
      -- partial unique index: a second pending for checkId fails -> LIBRARY_BUSY
  basis2 = promotionBasis(checkId, run.ruleLibraryVersion)   -- read 2
  if basis2 differs from basis1 in versionInForce, changedSinceRun or checkState:
      mark failed 'basis-changed'; do not call setCheckLive
  else setCheckLive(recordId, expectedVersionInForce = basis2.versionInForce)
      -- rules-access compares inside withLibraryLock; LIBRARY_CHANGED -> failed 'basis-changed'
```

- **The version check inside the lock.** The comparison inside rules-access's library lock (security-design section 8) closes the last gap. A change approved after read 2 is either committed before the lock is taken, and then refused as `LIBRARY_CHANGED`, or it waits for the promotion to commit.
- **"A newer run"** is the later `ranAt`, with ties broken by the larger `runId`. Each later run is tested against its own `ruleLibraryVersion`.

## 3. Settling a pending promotion (NFR3.5)

- **When.** A pending record is settled when it is read 2 minutes or more after it was written, and by the hourly `test-set-promotion-settle` job.
- **How.** Settling asks rules-access for the check's state. If the check is live with this record ID, the record becomes `applied`. Otherwise it becomes `failed` with `not-applied`. rules-access refuses a record ID that was already used (`units/rules-access/changes/promotion.ts`), so a late duplicate `setCheckLive` can do nothing.
- **Alert.** A record still pending after a settle run raises the alert of observability-design section 3.

## 4. Deletions that complete (NFR3.6, R-03)

All deletions use the transaction-then-files pattern of security-design section 7. The guarantees are:

- **Records are atomic.** The records go in one transaction, together with the FileDeletionPending rows, so a crash leaves either everything or nothing.
- **Files are retried until gone.** `test-set-withdrawal-retry` (hourly) works through FileDeletionPending rows of withdrawals and identifier finds. The quarantine sweep does the same for originals, archives and uploads. Each attempt increments `attempts`. A row is removed once a delete is confirmed, or once the object is already missing.
- **A build cannot outlive a withdrawal (R-03).** The selection is stored in ExportArchiveBill when the archive is created. The build's final transaction and the withdrawal both lock the archive row before they read or change the bills, so they run one after the other (security-design section 6). If the build commits first, the withdrawal finds the archive `ready`, marks it `withdrawn` and deletes its file. If the withdrawal commits first, the build sees `withdrawn`, or a withdrawn bill, and does not reach `ready`. Either way no archive holding a withdrawn bill can be downloaded after the withdrawal commits. The export sweep removes objects of lost or closed generations.
- **Files that outlive their record.** A render, an upload completion or a sink call that crashes or races a deletion can leave a file with no record. The hourly orphan sweep deletes such files under `bills/`, `quarantine/`, `uploads/` and `exports/` once they are 1 hour old (security-design section 7).
- **When a withdrawal is complete.** `completedAt` is set only once every file is gone and caches are cleared.

## 5. Resuming uploads and downloads (NFR3.9)

- **Uploads.** UploadSession records `chunksReceived`. A resumed client asks for the session and sends the next missing chunk number. A chunk number already stored is accepted again only if its bytes have the same length. Completion is refused until every chunk from 1 to the declared count is present. No BillFile row exists before the content check passes.
- **Downloads.** ExportArchive records in `partsServed` each part number served at least once. Until every part number has been served, any part, including one already served, can be fetched again within the archive's life, so a client resumes from any part. When the last missing part number is served, the state becomes `downloaded` and the archive is deleted at once (security-design section 6). A lost response for that final part cannot be fetched again, and the archive must be rebuilt.

## 6. The idempotent beta sink (NFR3.10)

The rule is the retry window only: identical bytes handed over within 10 minutes of each other are one hand-over; identical bytes handed over later are a new hand-over, with their own consent and bill.

- **The stream.** `acceptBetaOriginal` computes the file's SHA-256 as it streams the file to a temporary key `quarantine/tmp/<uuid>`.
- **The key.** In one transaction it then inserts into BetaHandoverKey `(sha256, testBillId, acceptedAt)`, where `sha256` is the primary key:
  - **No row for that fingerprint:** the insert succeeds. The object is copied to its final key, and the consent, bill and BillFile rows are written in the same transaction.
  - **A row younger than 10 minutes:** this is a retry. The temporary object is deleted, and the earlier `testBillId` and reference code are answered.
  - **A row 10 minutes old or more:** the row is replaced with this call's values, and the call goes on as a new hand-over.
- **Two calls at once.** Two identical calls racing each other both try to insert the same primary key. The second waits for the first to commit, then finds a row younger than 10 minutes, so it answers the first call's IDs. Two identical calls therefore end with one bill.
- **Clean-up.** The hourly sweep deletes BetaHandoverKey rows older than 10 minutes, and any temporary object older than 1 hour, which covers a crash after the temporary write (security-design section 7).

## 7. Jobs (NFR3.7, NFR2.2)

| Job | Interval | Role | Does |
|---|---|---|---|
| `test-set-quarantine-sweep` | 1 hour | Job | Deletes originals past `deleteBy`, with bill and consent; expires archives past `expiresAt`; abandons uploads past `expiresAt`; runs the export sweep and the orphan sweep (security-design sections 6 and 7); deletes BetaHandoverKey rows older than 10 minutes; deletes closed UploadSession and ExportArchive rows past their keep time |
| `test-set-withdrawal-retry` | 1 hour | Job | Retries FileDeletionPending for withdrawals and identifier finds; sets `completedAt` |
| `test-set-promotion-settle` | 1 hour | Job | Settles pending promotion records older than 2 minutes |
| `test-set-render` | 1 minute | Render | Claims one PDF original not fully rendered and starts a background task that renders its remaining pages in order; returns |
| `test-set-export-build` | 1 minute | Export | Claims one `building` archive by raising its generation, and starts its build in the background; returns |

- **Through the contracts runner.** All five run through `ScheduledJob`, which gives no overlap per job, catch-up, and the failed and missed alerts.
- **How the runner is driven.** The worker's driver calls `runDue` every 60 seconds and does not wait for the previous call, so a 10-minute hourly job never holds up the one-minute jobs (`performance-design.md` section 8).
- **Nothing long inside a job.** The two one-minute jobs never do long work inside the job itself. That keeps every job's start time within its interval, so a missed-run alert means a real stop.
- **A build that dies or hangs.** A background build that dies leaves its archive `building` with an old `lastProgressAt`. After 30 minutes with no progress, the export-claim job takes it over with a new generation. A hung build that wakes up later finds its generation out of date at its final transaction, deletes only its own key, and changes nothing else. The alert of observability-design section 3 fires at the same 30 minutes.
- **A render task that dies.** It leaves `pagesRendered` where it stopped. After 10 minutes with no refresh of `renderClaimedAt`, the render job claims the original again and continues from the next page.
- **Logging.** Each run logs counts only.

## 8. Backup and restore (NFR3.3)

- **Database.** Daily backups are kept 30 days, through the provider's automated backups, which Infrastructure Design confirms.
- **File area.** The daily recovery point covers `bills/` only, including its `render/` pictures. It is kept 30 days, through versioning limited to 30 days or a daily copy to a second private area (Infrastructure Design picks one). `quarantine/`, `uploads/`, `exports/` and `health/` are never in a recovery point.
- **The restore checklist,** owned by the builder:
  1. Close the store to staff. The switch is the `TEST_SET_STORE_CLOSED=1` setting, read at start-up by every test-set process: while it is set, every internal route answers `STORE_UNAVAILABLE`, the beta sink refuses (document-intake then deletes the original and alerts), the health route answers `degraded`, and the worker's test-set jobs do nothing. Then restore the database, and the `bills/` recovery point if the file area was also lost.
  2. Re-apply every WithdrawalRecord and DeletionEvent in the restored store.
  3. Read every withdrawal in rules-access's access log after the backup time, from its second copy in the logging service, and apply each.
  4. For every restored bill awaiting redaction, check whether its original still exists under `quarantine/`. If it does not, delete the bill with its consent and a DeletionEvent `lost-in-restore`. If it does (a database-only restore), keep it.
  5. Return to awaiting the check every bill whose identifier check appears in the access log after the backup time.
  6. Delete every object under `bills/`, `quarantine/` and `uploads/` with no matching row in the restored database (these were accepted after the backup time), and every object under `exports/`.
  7. Clear the setting and restart the processes, which opens the store to staff.
- **Practice.** The checklist is run against a synthetic store before launch, then every quarter.

## 9. Reproducibility (NFR6.1)

The differences (BR5.1) are computed from the two labels in a fixed order: page, then line, then cell, then the labelled-bill path, then the issue. No time or random value is used. The gate compares exact decimals: precision is held as a numerator and denominator pair and compared by cross-multiplication, never as a float. So the same inputs always give the same answer.

## 10. Failure behaviour by dependency

| Dependency down | Effect | Recovery |
|---|---|---|
| Test-set database | Staff routes answer `STORE_UNAVAILABLE`; health `degraded`; the sink fails and document-intake deletes the original and alerts | Staff retry; families unaffected (NFR3.2) |
| File area | Page views and uploads fail; withdrawals delete records and queue files; health `degraded` | Hourly retry finishes the deletes |
| rules-access | Every staff route fails closed (no `authorize`); promotions left pending are settled later | Retry once it returns |
| feedback-insights | Dashboard shows "ratings unavailable" | None needed |
| Worker | Jobs, renders and builds pause; missed-run alert after 2 intervals | Jobs catch up on restart; a stalled build restarts after 30 minutes |
| Renderer | Pages without a picture cannot be shown; PDF page uploads cannot complete | Next render job; ops uploads again |

## 11. Test plan (NFR20.1)

- **Concurrency against the real PostgreSQL container:**
  - two promotions at once leave one pending record and one `LIBRARY_BUSY`;
  - two identical beta hand-overs at once leave one bill, and identical bytes 11 minutes later make a second bill;
  - a withdrawal injected before the claim, during the stream, between the lock and the check, and between the check and the update leaves no downloadable archive holding the bill;
  - two claim ticks during one build give one generation, and a taken-over build that wakes up changes nothing;
  - a withdrawal during a render, during an upload completion, and a sink crash after its temporary write leave no file after the next sweep;
  - a 10-minute hourly job does not delay the one-minute jobs or raise a missed-run alert.
- **Fake clock:**
  - settle at 2 minutes and hourly;
  - quarantine at 7 days and 1 hour;
  - archive expiry at 1 hour;
  - upload abandonment at 24 hours;
  - the build restart at 30 minutes.
- **Failure injection:**
  - file area down during a withdrawal (records gone, files deleted by the next retry);
  - a renderer killed at its time limit;
  - `setCheckLive` timing out;
  - `groupedRatings` slow.
- **Restore:** the checklist of section 8 against a synthetic store, with a withdrawal, an identifier check and a beta hand-over after the backup.

## Assumptions & Open Questions

- The provider's automated database backups can be kept exactly 30 days. Infrastructure Design confirms this for the chosen product. [assumption]
- The 30-minute stall rule for a build assumes the build refreshes `lastProgressAt` at least every minute. A stream that stalls inside one store write for longer would look dead; the store client's 5-second no-progress limit (section 1) ends such a write long before. [assumption]

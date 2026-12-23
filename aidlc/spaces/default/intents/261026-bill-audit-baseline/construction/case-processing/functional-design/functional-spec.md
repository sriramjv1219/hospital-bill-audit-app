# Functional Specification — case-processing (U5)

This file is the source of truth for the unit's workflows and state machines. The data shapes are in `entities.md` and the decision logic in `rules.md`; the entity diagram and the rules summary below are derived from them. The unit runs on the server. family-ui (U8) calls it through the C1 routes `/processing`, `/processing/retry` and `/progress`; session-privacy (U2) calls `isPreparing`, `cancel` and `deleteSessionData` (C9, C6); the worker process built from the same codebase runs its jobs and every other unit's scheduled jobs. It replaces the case-processing stand-in (`contracts/standins/caseProcessing.ts`) and is Bolt 9 in `inception/delivery-planning/bolt-plan.md`.

## Sources

- Unit definition and boundaries: `inception/units-generation/unit-of-work.md`, U5; story assignment: `inception/units-generation/unit-of-work-story-map.md`. Stories and acceptance criteria: `inception/user-stories/stories.md` (US3.9, US6.7; AC3.5.2, AC3.5.4, AC3.8.3, AC7.5.1, AC7.5.2 for the steps this unit triggers).
- Component behaviour: `inception/domain-design/components.md` (CaseProcessing); ADR-002, ADR-003, ADR-004 in `inception/domain-design/decisions.md`.
- Contracts: C1 `/processing`, `/processing/retry`, `/progress` and `Progress`; C6 `SessionDataOwner` and `ScheduledJob`; C8 to C11 and C13; D-CD2, D-CD5, D-CD9, D-CD13, D-CD15; the time-limit table and the event registry; change notes CN-1, CN-6, CN-7, CN-13, CN-19, CN-24, CN-49 in `inception/contract-design/contract-summary.md`; the built shapes in `contracts/server/schemas/shapes.ts` and `operations.ts`.
- Requirements FR2.3, FR3.3, FR4.11, FR5.8, FR7.3, FR8.17, FR10.5, NFR1, NFR2, NFR6, NFR18 in `inception/requirements-analysis/requirements.md`.
- What the called units do and expect: `construction/bill-analysis/functional-design/functional-spec.md` (W1, W3 to W5, BR6.6), `construction/document-intake/functional-design/functional-spec.md` (W8 to W11), `construction/findings-report/functional-design/functional-spec.md` (W1, W2) and `construction/findings-report/nfr-design/security-design.md` section 10 (the 50 s rule), rules-access change note CN-13.
- The stand-in being replaced: `contracts/standins/caseProcessing.ts`; the job runner and driver: `contracts/server/jobs/scheduledJobs.ts`, `jobDriver.ts`, `contracts/standins/devJobDriver.ts`.
- Answers Q1 to Q6: `functional-design-questions.md` in this folder.

## 1. Scope and boundaries

| In this unit | Not in this unit |
|---|---|
| Queueing jobs in arrival order and running them on workers | The progress, retry and "Add a document" screens (family-ui, U8) |
| The fixed step order and re-running from the step a change needs | Reading a page, the bill model, the checks (bill-analysis, U4) |
| Pinning one rule-library version per session (Q6 A) | Deciding first look or full (bill-analysis BR6.6); wording findings and the change notice (findings-report, U6) |
| Telling document-intake to release each original after reading | Deleting originals and page parts (document-intake, U3) |
| Partial failure, step and job time limits, Retry, cancellation | Ending the session and the idle timer (session-privacy, U2) |
| Leases and resuming a job after a worker stops (Q3 A) | The job runner and alerting service products (chosen with hosting, OQ2) |
| Queue length and age, step metrics and the alerts on them (NFR18) | The scheduled jobs' own work (their owning units) |
| The worker entry point that runs every unit's scheduled jobs | |

The unit keeps no bill content (BR1.2). What it keeps per session and per job is in `entities.md`.

## 2. Operations and their callers

| Operation (C9) | Called by | What it does | Workflow |
|---|---|---|---|
| `startJob({ sessionId, from: read })`, no `onlyFileId` | C1 `POST /processing` (no request body), when the family starts the check | Queues the first run; `JOB_RUNNING` if one is queued or running | W1 |
| `startJob({ sessionId, from: read, onlyFileId })` | C1 `POST /uploads/{fileId}/complete`, server-side, after the file completed, only once the session's processing has started | Queues or holds a run that reads only that file | W2 |
| `startJob({ sessionId, from: bill-model })` | C1 `PUT /case/bill-stage` and `PUT /uploads/{fileId}/type`, server-side, after the change is stored, only once processing has started | Queues or holds a rebuild | W2 |
| `startJob({ sessionId, from: checks })` | C1 `PATCH /lines/{lineId}` and `PUT /case`, server-side, after `applyLineCorrection` or `applyCaseConfirmation` stored the change | Queues or holds a re-check | W2 |
| `retryJob(sessionId)` | C1 `POST /processing/retry` | Queues a run from the failed step | W7 |
| `progress(sessionId)` | family-ui `GET /progress`, every 3 s | Answers C1 `Progress` | W9 |
| `isPreparing(sessionId)` | session-privacy idle status and idle sweep | True while queued, running or held | W9 |
| `cancel(sessionId)` | session-privacy `endSession` | Stops every job of the session | W8 |
| `registerScheduledJob(job)` | worker start-up wiring | Registers another unit's scheduled job | W11 |
| `deleteSessionData(sessionId)` | session-privacy `endSession` | Deletes every record of the session | W12 |
| `listSessionKeyedEntities()` | the deletion-list test | `ProcessingJob`, `SessionProcessing` | W12 |

`onlyFileId` stays a single file in C9 (one call per added file); a held follow-up gathers several files in `onlyFileIds` (BR2.3).

The browser never sends `from` or `onlyFileId`. Each C1 route that stores a change calls `startJob` itself, on the server, after the change succeeded, so `POST /processing` keeps no request body (CN-CP6). "Once processing has started" means `progress` does not answer `NOT_FOUND`: before the family starts the check, completing a file or changing a type or the bill stage queues nothing, and the first run reads every page then. If the first start is queued at the same moment, nothing is lost, because a run reads `pagesToProcess` when its read step starts, not when it is queued. When the follow-up `startJob` fails, the route answers that code (the change itself is already stored, and the change routes are safe to repeat). `startJob` answers `VALIDATION_FAILED`, `SESSION_INVALID`, `JOB_RUNNING` (first start only), `STORE_UNAVAILABLE` and `INTERNAL` (CN-CP4).

## 3. Starting work

### W1 Start the first run (`startJob`, from read)

1. Validate the input (BR1.3). Refuse with `SESSION_INVALID` if the session's deletion has started (BR1.1).
2. Ask document-intake `pagesToProcess`. If it answers no page, answer `VALIDATION_FAILED` ("no document is ready to check") and create nothing (BR2.2). If any page has source `image`, the write in step 3 sets `photoPagesSeen`.
3. In one session step conditional on `SessionProcessing.revision` (BR2.8): if the session has a queued or running job, answer `JOB_RUNNING` (BR2.1), which family-ui treats as "already checking". Otherwise create `SessionProcessing` if the session has none, and a `ProcessingJob`: kind `first`, `fromStep` read, state `queued`, `queuedAt` now, all five steps pending. If the revision changed meanwhile, decide again (at most 3 times, then `STORE_UNAVAILABLE`).
4. Log `job.queued` and answer the `jobId`. A worker picks it up in arrival order (W3).

### W2 A change while a job is queued or running, or after it

Triggered by family-ui after a call to another unit has stored the change: `applyLineCorrection` or `applyCaseConfirmation` (bill-analysis) for `checks`; a bill-stage or document-type change (document-intake, bill-analysis) for `bill-model`; a completed added file (document-intake) for `read` with `onlyFileId` (FR4.11, FR5.8, FR10.5).

1. Validate and check the session as in W1 step 1. Only for `read` with a file, ask `pagesToProcess` for that file's pages, as in W1 step 2 (BR2.2); a start from `bill-model` or `checks` asks for no pages, because it uses readings and the bill model already held, after the originals were released.
2. Steps 3 to 5 are one session step conditional on `SessionProcessing.revision` (BR2.8). If the session has no queued or running job, queue the run at once: kind `follow-up`, state `queued`, `queuedAt` now, its start merged with the latest job's unfinished work when that job failed or timed out (BR2.9). Answer its `jobId`.
3. Otherwise, if the session has a held job, merge into it (BR2.3): `fromStep` becomes the earliest of the two (read, then bill-model, then checks); for two reads, `onlyFileIds` becomes the union, and a read with no file list absorbs any list; when the merged start is not read, the file list is dropped, because a rebuild uses every reading held. Answer the held job's `jobId`.
4. Otherwise create a held job (kind `follow-up`) with the change's start and file, and answer its `jobId`.
5. When the job in front ends completed, failed, timed-out or failed `INTERRUPTED`, the same session step that ends it queues the held job with `queuedAt` set then, at the back of the queue, its start merged with the ended job's unfinished work (BR2.9; W3 step 9, W10). When the job in front is cancelled, the held job is cancelled in the same step. Because deciding and writing are one conditional step, a change cannot be held at the moment the job in front ends and then be left behind.

The family is never told to try again later, no running work is thrown away, and the report always catches up with the latest change (Q4 A). Example: during a running first job the family fixes a line (held, from checks) and then adds a discharge summary (held becomes from read, with that file). When the first job completes, one follow-up reads only the discharge summary, rebuilds the bill model, re-runs the checks and rebuilds the report.

## 4. Running a job

### W3 Claim and run (worker)

1. A worker with fewer than `maxConcurrentJobs` running looks for work when it starts, when one of its jobs ends, and at least every 5 seconds (BR2.5). Before claiming, it runs the lease check (W10).
2. It claims the queued job with the oldest `queuedAt` (ties by `jobId`) in one store step that sets it `running`, sets `leaseHolder`, raises `leaseToken`, sets `leaseExpiresAt` and, on the first claim only, `startedAt` (BR2.4, BR5.1). It renews the lease while it works.
3. It pins or reads the session's snapshot (BR4.1, BR4.2). If `SessionProcessing.ruleLibraryVersion` is unset, it calls `pinSnapshot` and stores the label and `rulesFromFallback` in a write that succeeds only while the label is still unset (first writer wins; a loser uses `snapshotAt` with the stored label). If the label is set, it calls `snapshotAt` with it. A failure ends the job `failed` with `RULES_UNAVAILABLE` before any step, with Retry offered; the Retry finds the label still unset and pins again.
4. Steps before `fromStep` are already `done` (BR3.1). From `fromStep` onward, each step is run in order: set it `running` with `startedAt`, run it (W4 to W6), set it `done` or `failed` with `endedAt`.
5. Before each step and after each call to another unit, check `stopRequested` and the lease token (BR3.10). On a stop, end the job `cancelled` and do nothing more. On a lost lease, stop without writing.
6. Check the time: the bill-model or checks step past 60 s, or the findings and report steps together past 60 s from the start of the findings step, fail with `STEP_TIMEOUT` (BR3.7); the job past 15 minutes of running time since `startedAt` ends `timed-out` (BR3.8). A late answer from a called unit is ignored.
7. On a failed step, end the job `failed` with its `failureCode`; nothing done is undone (BR3.9). A failure or time-out while the read step runs first records the unanswered pages failed and releases the originals (BR3.3, W4 step 5).
8. When the report step is done, end the job `completed` (W6 step 4 sets first look or report ready in the same step).
9. Every job end (steps 5, 7 and 8, and a time-out) is one session step (BR2.8) that also queues the session's held job (W2 step 5) or, on `cancelled`, cancels it. Then the worker looks for the next job.

### W4 The read step

1. Ask `pagesToProcess`; keep only the pages of `onlyFileIds` when set. Add the files of those pages to `runFileIds` before reading any page (the release set, kept through a resume). Then leave out pages in `pagesAnswered` (a resumed step, BR5.2). Set `hasPhotoPages` from the pages' `source` (CN-CP3), and `photoPagesSeen` on `SessionProcessing` when it is `image`. If `pagesToProcess` fails, the step fails and nothing is released, because no file is known (BR3.3).
2. The budget is 8 minutes when `hasPhotoPages`, otherwise 4 minutes, from the step's start (D-CD15).
3. Read up to 6 pages at once (BR3.2). For each page: get its image (`pageImage`); call `readPage` with the file ID, page ID, page number, document type and the configured adapter (CN-7); then call `recordReadResults` with the state and the reading facts (legibility, page-of-page marker, content found, printed title, as bill-analysis answered; document-intake W9), and add the page to `pagesAnswered`. A page whose image is gone is recorded `failed`. The adapter already retries a page up to 3 times within 6 minutes (contracts BR9.2).
4. When the budget runs out, every page not yet answered is recorded `failed` and counted. `failedPages` counts every failed page.
5. Release every file in `runFileIds`, whatever the outcome, before the step ends, and set `originalsReleased` (BR3.3, FR2.3). This includes a file whose pages were all answered before an interruption. If instead the step or the job fails or times out while reading, or the lease check ends the job `INTERRUPTED`, whoever ends it records every unanswered page of `runFileIds` failed, then releases every file in `runFileIds` and sets `originalsReleased`. A failed release is logged with its code; document-intake deletes the original at session end and its clean-up job catches anything left.
6. The step is `done`. Pages that could not be read are shown as failed in progress, and document-intake's re-upload prompt offers to upload them again (US2.6).

### W5 The bill-model step

1. Call `billModelInputs` (document-intake W11), then `buildBillModel` with the run's snapshot, the bill stage and the documents, then `recordBillModelResults` with the duplicate pages and summary-bill files (BR3.4).
2. Any failure of the three fails the step.

### W6 The checks, findings and report steps

1. **Checks.** Call `runChecks` with the run's snapshot. Keep `checkRunId`, the outcomes (for the next step only) and `runPurpose` from the answer (Q1 A, CN-CP1). Write `checkRunId` and `runPurpose` on the job.
2. **Findings.** The findings and report steps share the contract's one "build findings and report" budget of 60 s, counted from the start of the findings step (BR3.7). Call `reportDetails` (bill-analysis). If fewer than 50 s of that budget remain, fail the step without calling `buildFindings` (findings-report security-design section 10). Otherwise call `buildFindings` with `run { checkRunId, purpose: runPurpose, ruleLibraryVersion }`, the outcomes, the snapshot and the bill details; write the revision it answers on the job.
3. **Report.** Call `buildReport` with that revision, the `checkRunId` and the snapshot (CN-19), within what is left of the same budget.
4. In the same session step that ends the job `completed`: set `firstLookReadyAt` if not yet set; if `runPurpose` is `full`, set `reportReadyAt`. A first-look run never sets report ready (BR3.6).

The first look is ready once reading, the bill model and a first pass of checks with its first-look report are done (D-CD15). When nothing is left to confirm, bill-analysis answers `full` on the first run and the family goes straight to the full report. When the family later confirms details or fixes a line, W2 queues a run from checks, which comes back `full` once nothing is left to confirm.

## 5. Retry, cancellation, progress, leases, the worker and deletion

### W7 Retry (`retryJob`)

1. Validate and check the session (BR1.1, BR1.3). No job: `NOT_FOUND`. A queued, running or held job: `JOB_RUNNING`. Latest job completed or cancelled: `VALIDATION_FAILED` ("nothing to retry") (BR2.6, CN-CP4).
2. The latest job (BR6.1) is `failed` or `timed-out`. Take its retry start (BR2.9): read, with its `onlyFileIds`, only when its read step did not finish and its originals were not released (that is, `pagesToProcess` failed and nothing was read); bill-model when the read step ended with every page recorded and the originals released, or when bill-model is the first step not done; checks when checks, findings or report is the first step not done, because outcomes and a building revision are not kept between runs.
3. In one session step (BR2.8), create a job of kind `retry` with that start, state `queued`, `queuedAt` now, and answer its `jobId`.

Retry never reads a page that already has a recorded result, and never reads a page that could not be read, because its original was released (FR2.3); the family uploads it again through document-intake's re-upload prompt.

### W8 Cancel (`cancel`)

1. In one session step (BR2.8), set every queued and held job of the session to `cancelled` with `finishedAt`, and set `stopRequested` on a running job (BR2.7).
2. Answer at once. cancel never waits for the worker, so `endSession` and `deleteSessionData` stay inside the contract's 10 s per-owner limit.
3. The running job's worker sees the flag at the next check point (W3 step 5) and ends it `cancelled`; pages in flight finish their call but their results are not recorded. If the session is being deleted, the records are gone before the worker writes again, and its token-checked write is refused (BR5.3), so it writes nothing. Repeating cancel changes nothing.

### W9 Progress and isPreparing

`progress` (polled every 3 s, read-only, never session activity, D-CD2):

1. No job for the session: `NOT_FOUND`.
2. Choose the job to show: the queued or running one if there is one, otherwise the finished job with the latest `queuedAt`. A held job is never shown, and a held job cancelled before release (never queued) is never the latest; while one waits, the job in front is shown (BR6.1).
3. Answer `jobState`, the five steps with their states, `failedPages` of that job, `firstLookReady` and `reportReady` from `SessionProcessing`, and `tooLong` (BR6.2): for a queued or running job, the time since its `queuedAt` against 10 minutes when `SessionProcessing.photoPagesSeen` and 5 minutes otherwise while no first look is ready, and 15 minutes once one is. progress makes no call to another unit.

`isPreparing` answers true while the session has a queued, running or held job (BR6.3), which pauses the idle timer (D-US13).

### W10 Lease check and resume

Run by every worker each time it looks for work (W3 step 1), so no separate scheduled job is needed:

1. Find running jobs whose `leaseExpiresAt` has passed. Each case below is one session step (BR2.8) that also raises `leaseToken`.
2. A job with `stopRequested`: end it `cancelled` and cancel its held follow-up. It is never re-queued.
3. Otherwise, a job with `resumeCount` 0: set it `queued`, keeping `queuedAt` and `startedAt`; set `fromStep` to the start point of the step that was running (read for read; bill-model for bill-model; checks for checks, findings and report); set that step and later ones pending; set `resumeCount` 1; log `job.resumed` (BR5.2). A resumed read step reads only the pages not in `pagesAnswered` and keeps `runFileIds`. Because the job keeps its `queuedAt`, it is picked up ahead of jobs queued after it. A held follow-up stays behind it.
4. Otherwise (`resumeCount` 1): end it `failed` with `INTERRUPTED`; if it was in its read step, record its unanswered pages failed and release its originals (BR3.3); queue its held follow-up (BR2.3, BR2.9); raise `alert.case-processing.job-interrupted` (BR8.2); Retry is offered.
5. Recovery: queue any held job of a session that has no queued or running job, with `queuedAt` now. This catches a job end that was never completed.
6. A worker that lost its lease finds its next write refused (BR5.3) and stops the job without writing anything else.

### W11 The worker entry point

1. At start-up, register every `ScheduledJob` given (session-privacy's idle sweep, feedback-insights' consented-record deletion, document-intake's clean-up job, the test-set and rules-access jobs) through `registerScheduledJob`, which refuses an interval outside 60 to 86,400 seconds or a duplicate name (BR7.2). A failed registration stops the start with `alert.case-processing.registration-failed` (BR7.1, BR8.2).
2. Start the non-awaiting job driver every 60 s (CN-49): a slow hourly job never holds back the one-minute jobs, and runs of one job never overlap (contracts BR6.2).
3. Start looking for processing jobs (W3). Scheduled jobs and processing jobs run side by side; neither waits for the other.
4. In the development and end-to-end test profile, the worker runs inside the app process, as the stand-in's driver does today (`contracts/standins/devJobDriver.ts`); that profile never serves real bills (BR7.3).

### W12 Session deletion (`deleteSessionData`)

1. Close the session's writes (contracts BR5.9) and cancel (W8), which answers at once.
2. Delete every `ProcessingJob` and the `SessionProcessing` of the session. There is no wait for a running worker: its next write is refused because the records are gone (BR5.3).
3. If anything remains, answer `STORE_UNAVAILABLE` so session-privacy retries; otherwise answer deleted. A repeat answers deleted (BR9.1).

## 6. State machine: a processing job

```mermaid
stateDiagram-v2
    [*] --> queued: startJob (no job queued or running), retryJob
    [*] --> held: startJob change while a job is queued or running
    held --> held: another change merged (earliest start, files joined)
    held --> queued: the job in front completed, failed (including INTERRUPTED) or timed out, or recovery finds no job in front
    held --> cancelled: cancel, or the job in front cancelled
    queued --> running: claimed by a worker (oldest first)
    queued --> cancelled: cancel
    running --> running: step done, lease renewed
    running --> completed: report step done
    running --> failed: step failed, step timed out, rules unavailable
    running --> timed_out: 15 minutes of running time
    running --> cancelled: stop requested, seen at a check point or by the lease check
    running --> queued: lease ran out, first time, no stop requested (resume from the interrupted step)
    running --> failed: lease ran out a second time (INTERRUPTED)
    completed --> [*]
    failed --> [*]
    timed_out --> [*]
    cancelled --> [*]
```

Text fallback: a job starts `queued` when nothing of the session is queued or running, or `held` when a change arrives during a job. A held job takes later changes into itself. It becomes `queued` at the back of the queue when the job in front completes, fails (including a second lost lease) or times out, in the same store step that ends that job, or when the lease check's recovery finds it with no job in front. It is cancelled with the job in front. A queued job is claimed oldest first and becomes `running`. A running job ends `completed` after the report step, `failed` on a failed or timed-out step or unavailable rules, `timed-out` after 15 minutes of running time, or `cancelled` when stop is requested (seen by the worker, or by the lease check when the worker is gone). If its lease runs out with no stop requested, it goes back to `queued` once, keeping its queue time, and resumes from the step that was running; a second lost lease ends it `failed`. `completed`, `failed`, `timed-out` and `cancelled` are final. The state `timed_out` in the diagram is C1's `timed-out`; `held` is never shown in progress.

## 7. Step states and time limits

| Step | Starts as `done` when the run starts from | Limit | On failure |
|---|---|---|---|
| read | never (it is the first) | 4 min, or 8 min with photo pages (BR3.2) | Only when `pagesToProcess` fails; failed pages do not fail it |
| bill-model | checks | 60 s | Step failed; Retry from bill-model |
| checks | — | 60 s | Step failed; Retry from checks |
| findings | — | One 60 s budget shared with the report step, from the start of the findings step; `buildFindings` only with 50 s of it left | Step failed; Retry from checks |
| report | — | What is left of the shared 60 s budget | Step failed; Retry from checks |
| whole job | — | 15 min of running time (BR3.8) | `timed-out`; Retry from its retry start (BR2.9) |

A run from `bill-model` starts with read `done`; a run from `checks` starts with read and bill-model `done`. The limits are the contract time-limit table's rows (read; build bill model; run checks; build findings and report; whole job), unchanged.

The read step's own outcome table (BR3.3):

| How the read step ends | Pages not answered | Originals | Retry start |
|---|---|---|---|
| Normally, or its budget runs out | Recorded failed | Every file in `runFileIds` released | (no failure at read) |
| The step or the job fails or times out while reading | Recorded failed | Every file in `runFileIds` released | bill-model |
| First lost lease | Stay unanswered; the resumed step reads them | Kept until the resumed step ends | (resumed, not failed) |
| Second lost lease (`INTERRUPTED`) | Recorded failed by the lease check | Every file in `runFileIds` released by the lease check | bill-model |
| `pagesToProcess` fails | Nothing known | Nothing released; deleted at session end or by document-intake's 24-hour clean-up job | read |
| Cancelled | Not recorded | Deleted by the session's deletion | (none) |

## 8. Business scenarios (synthetic data)

| # | Scenario | Expected |
|---|---|---|
| S1 | A 3-page PDF bill; start | One job queued, claimed, five steps done in order; 3 pages recorded; the file released before the bill model; first look ready; report ready when nothing is to confirm |
| S2 | A 12-photo bill | Read budget 8 minutes; at most 6 reads in flight; `tooLong` false until 10 minutes since queuing without a first look |
| S3 | Two pages the reader gives up on | Both recorded failed; `failedPages` 2; the job carries on and completes; both files released |
| S4 | Five sessions start within a second; `maxConcurrentJobs` 2 | Jobs start strictly in queue order; never more than 2 running per worker (AC3.9.4) |
| S5 | A second start from reading while running | `JOB_RUNNING`; still one job |
| S6 | A line fix while the first job is in its checks step | One held job from checks; when the first completes it is queued at the back and re-runs checks, findings and report (AC3.5.2) |
| S7 | A line fix, then an added discharge summary, both during one job | One held job; its start becomes read with that file only; it reads only the new pages, rebuilds the bill model and re-runs the rest (AC6.7.1) |
| S8 | An added document after the report, nothing running | A follow-up queued at once from read with that file; corrections and marks kept (AC6.7.3) |
| S9 | Discard everything during the read step | The running job stops at its next check point with no further call or write; a held job is cancelled; no page result is recorded after the stop (AC3.9.2) |
| S10 | The checks step fails | Job failed at checks with read and bill model done; the earlier report revision, if any, still current; Retry queues a run from checks (AC3.9.3) |
| S11 | The findings step starts with 12 s left after a slow `reportDetails` | Step failed without calling `buildFindings`; Retry from checks |
| S12 | The worker is killed during the bill-model step | The lease runs out; the job is queued again keeping its queue time and resumes from bill-model; read is not repeated |
| S13 | The same job is interrupted again | Job failed with `INTERRUPTED`; alert raised; Retry offered |
| S14 | A worker whose lease was taken over wakes up and tries to write | Its write is refused; it stops without changing anything |
| S15 | A job queued for 14 minutes on a busy worker | Not cut short when it starts; it has 15 minutes of running time; `tooLong` was set at 5 minutes; the queue-age alert fired |
| S16 | A new rule-library version is approved between the first run and a line fix | The follow-up reads the session's first label through `snapshotAt`; findings change only from the fix (Q6 A) |
| S17 | rules-access is down when the first run starts | Answered from the one-hour fallback, recorded as `rulesFromFallback`; with an empty library the job fails with `RULES_UNAVAILABLE` before reading, nothing is read or released, Retry offered (continued in S30) |
| S18 | Add a document after the session ended | `SESSION_INVALID`; nothing created (AC6.7.2) |
| S19 | Retry after a completed job | `VALIDATION_FAILED` ("nothing to retry") |
| S20 | Session deletion while a job runs | cancel, wait for writes under way, delete every job and the processing record; a repeat answers deleted |
| S21 | The worker starts with the idle sweep and the deletion job registered, and an hourly job taking 10 minutes | The one-minute jobs still run every minute; processing jobs keep running |
| S22 | Progress while a held job waits behind a running one | The running job is shown; nothing about the held job; `isPreparing` true |
| S23 | A held follow-up from checks waits while its job in front is interrupted twice | The lease check ends the job in front `failed` `INTERRUPTED` and, in the same step, queues the follow-up with its start moved to that job's retry start (BR2.9); `isPreparing` false once the follow-up finishes; no held job is left |
| S24 | The worker dies after ending a job but before anything else (the end and the release are one step) | The job's end and the held follow-up's release were written together, or neither was; if neither, the lease check resumes or ends the job and releases the follow-up; if the store ever holds a held job with nothing in front, the next lease check queues it |
| S25 | A line fix arrives at the same moment the job in front ends | Both writes are conditional on the session's revision; one wins and the other decides again, so the fix becomes a queued follow-up or is held and then released; never stranded (BR2.8) |
| S26 | Two `POST /processing` calls at the same moment | One job is queued; the other answers `JOB_RUNNING` (BR2.8) |
| S27 | The first read fails because `pagesToProcess` fails, and the family then fixes a line | The follow-up starts from read, not from checks (BR2.9); the originals, never read, are read now and released after |
| S28 | A worker is killed in the read step after every page of file A was answered and none of file B; the resume reads file B | File A is in `runFileIds`, so the resumed step releases A and B at its end (BR3.3) |
| S29 | The read step times out with the whole job (after a resume) halfway through reading | Unanswered pages recorded failed; every file in `runFileIds` released; Retry starts from bill-model (BR2.9) |
| S30 | rules-access is down with an empty fallback on the first run; the family presses Retry when it is back | First job failed `RULES_UNAVAILABLE`, nothing read or released; the retry finds no label stored, calls `pinSnapshot`, stores the label and runs from read (BR4.1) |
| S31 | Session deletion while a slow worker is inside `buildBillModel` | cancel answers at once; the records are deleted; when the call returns, the worker's token-checked write is refused and it stops; `deleteSessionData` answers within 10 s |
| S32 | A photographed bill's first look is not ready and the family fixes a line, so a run from checks is queued | `tooLong` uses 10 minutes, because `photoPagesSeen` was set by the first run (BR6.2) |

## 9. Error handling and recovery

| Failure | Where | Handling |
|---|---|---|
| A page cannot be read (reader gave up, image gone, budget out) | read step | Page recorded failed; job continues; file still released (BR3.2, BR3.3) |
| `pagesToProcess` fails | read step | Step failed; nothing released (no file is known, nothing was read); Retry from read; the originals are deleted at session end or by document-intake's 24-hour clean-up job (BR3.3) |
| `releaseOriginal` fails | read step end | Logged with its code; deleted at session end and by document-intake's clean-up job |
| `billModelInputs`, `buildBillModel` or `recordBillModelResults` fails | bill-model step | Step failed; the previous model stays (bill-analysis); Retry from bill-model |
| `runChecks` fails or times out | checks step | Step failed; Retry from checks |
| `reportDetails` slow, `buildFindings` or `buildReport` fails or times out | findings or report step | Step failed; findings-report deletes its own building revision; the previous revision stays current; `alert.case-processing.build-step-failed` raised for this failure; Retry from checks |
| `pinSnapshot` or `snapshotAt` fails | before the first step | Job failed `RULES_UNAVAILABLE`; Retry |
| The job passes 15 minutes of running time | any step | `timed-out`; completed steps kept; Retry from the first step not done |
| The worker stops | any step | Lease runs out; resumed once (W10); a second time failed `INTERRUPTED`, with its originals released when it was reading and its held follow-up queued; a stop-requested job is ended `cancelled` |
| Two writes for one session at once | any job-set change | The second finds the revision changed and decides again, at most 3 times, then `STORE_UNAVAILABLE` (BR2.8) |
| The record store does not answer | any operation | `STORE_UNAVAILABLE` after the store retries (contract time-limit table); a running job stops at its next check point without writing and is resumed by the lease check |
| A called unit answers `SESSION_INVALID` (deletion started) | any step | The job stops as if cancelled; nothing more is written |
| An unexpected error | anywhere | `INTERNAL` with no bill content; a running job ends failed with `INTERNAL` |

Retries happen only at outside edges and inside the store calls (D-CD5). No step is retried automatically; only the family's Retry and the single resume after a lost lease run a step again.

## 10. Changes to shared shapes and needs from other units

All are entered with this unit's code generation under change notes in `inception/contract-design/contract-summary.md`, and each lands in the same commit as every consumer (D-CD4).

| Change note | Change | Kind | Affects |
|---|---|---|---|
| CN-CP1 | **C10** `runChecks` answer adds `purpose` (`first-look` or `full`), the value bill-analysis already decides and stores (BR6.6, `units/bill-analysis/checks/runner.ts` `purposeOf`) (Q1 A) | Additive | bill-analysis (U4); its check-logic digest changes, so a real-bill release needs a new approved accuracy run |
| CN-CP2 | **C9** `startJob` from `bill-model` or `checks`, or from `read` with `onlyFileId`, while a job is queued or running, is accepted as a held follow-up and answers its `jobId`; `JOB_RUNNING` stays only for a start from `read` with no file (Q4 A, BR2.3). C1 `PUT /case` and `PATCH /lines/{lineId}` therefore drop `JOB_RUNNING` from their documented errors | Behavioural (fewer refusals) | family-ui (U8) |
| CN-CP3 | **C8** `pagesToProcess` items add `source` (`pdf` or `image`), from the file's format document-intake already holds, for the 8-minute read budget and the 10-minute first-look expectation (BR3.2, BR6.2) | Additive | document-intake (U3) |
| CN-CP4 | **C9 and C1 errors.** `startJob` answers `VALIDATION_FAILED` (bad input, or nothing to read), `SESSION_INVALID` (deletion started), `JOB_RUNNING` (first start only), `STORE_UNAVAILABLE` (including `pagesToProcess`'s) and `INTERNAL`. `retryJob` answers `NOT_FOUND`, `JOB_RUNNING`, `VALIDATION_FAILED`, `SESSION_INVALID`, `STORE_UNAVAILABLE`, `INTERNAL` (BR2.6). C1 `POST /processing` documents 202, 401 `SESSION_INVALID`, 409 `JOB_RUNNING`, 422 `VALIDATION_FAILED`; `POST /processing/retry` documents 202, 401, 404 `NOT_FOUND`, 409 `JOB_RUNNING`, 422 `VALIDATION_FAILED`; both add 503 `STORE_UNAVAILABLE` as every route does | Additive (codes already in the registry) | family-ui (U8) |
| CN-CP5 | **Closed log and alert lists** (`contracts/server/log/events.ts`). Log events: `job.queued`, `job.resumed`, `job.timed-out` (info, warn, warn) and the gauges `case-processing.queue` (`count` = queued jobs, `durationMs` = oldest queued age) and `case-processing.running` (`count`). Step events `job.step-done` and `job.step-failed` carry `step`, `durationMs` and, on failure, `reasonCode`, whose registered value check accepts `STEP_FAILED`, `STEP_TIMEOUT`, `JOB_TIMEOUT`, `INTERRUPTED`, `RULES_UNAVAILABLE` and `INTERNAL`. `ALERT_EVENTS` adds `alert.case-processing.queue-age`, `alert.case-processing.build-step-failed` (raised on each failed or timed-out findings or report step, as findings-report asked), `alert.case-processing.job-interrupted` and `alert.case-processing.registration-failed`. The "no worker" alert is an absence rule in the alerting service on `case-processing.queue`, not an event (BR8.1, BR8.2) | Additive | operations; findings-report's alert need |
| CN-CP6 | **C1 change routes queue the follow-up on the server.** `POST /uploads/{fileId}/complete` (from `read` with that file), `PUT /case/bill-stage` and `PUT /uploads/{fileId}/type` (from `bill-model`), `PATCH /lines/{lineId}` and `PUT /case` (from `checks`) call `startJob` after the change succeeded, and only once processing has started (`progress` not `NOT_FOUND`). A failed `startJob` is answered with its code. `POST /processing` keeps no request body and starts only the first run (section 2) | Behavioural | family-ui (U8), which builds these routes; document-intake's and bill-analysis's handlers are unchanged |

`listSessionKeyedEntities` answers `ProcessingJob` and `SessionProcessing` (BR9.1); session-privacy's deletion-list test reads this list.

Needs from other units, met by this design: findings-report's "call `buildFindings` only with 50 s left" and "alert on failed or timed-out build steps" (BR3.6, BR8.2); document-intake's reading results, bill-model inputs and results, and release after reading (W4, W5); bill-analysis's "re-run from the check step after a confirmation or fix" (W2).

## 11. Entity relationships (derived from `entities.md`)

```mermaid
erDiagram
    SessionProcessing ||--o{ ProcessingJob : "has jobs"
    ProcessingJob ||--|{ StepStatus : "has five steps"
    SessionProcessing {
        SessionId sessionId
        text ruleLibraryVersion
        boolean rulesFromFallback
        boolean photoPagesSeen
        number revision
        instant firstLookReadyAt
        instant reportReadyAt
    }
    ProcessingJob {
        JobId jobId
        SessionId sessionId
        text kind
        text state
        text fromStep
        instant queuedAt
        instant startedAt
        number resumeCount
        number leaseToken
        boolean originalsReleased
    }
    StepStatus {
        text step
        text state
        instant startedAt
        instant endedAt
    }
```

Text fallback: a session has one `SessionProcessing` and any number of `ProcessingJob`s; each job has exactly five `StepStatus` values, one per step.

## 12. Rules summary (derived from `rules.md`)

| Group | Rules | What they settle |
|---|---|---|
| Session and data | BR1.1 to BR1.3 | Resolved sessions, refusal after deletion, no bill content, strict inputs |
| Starting and the queue | BR2.1 to BR2.9 | First run, held follow-ups, arrival order, concurrency, Retry, cancel, one conditional step per session change, carrying a failed job's work forward |
| Running the steps | BR3.1 to BR3.10 | Step order, reading and release, bill model, checks and purpose, findings and report, time limits, failures, stop points |
| Rule version | BR4.1, BR4.2 | One pinned version per session |
| Leases | BR5.1 to BR5.3 | Renewal, one resume, only the lease holder writes |
| Progress | BR6.1 to BR6.3 | What progress shows, `tooLong`, `isPreparing` |
| Worker | BR7.1 to BR7.3 | Scheduled jobs, registration, only workers run jobs |
| Observability | BR8.1, BR8.2 | Gauges, counts, alerts |
| Deletion | BR9.1 | Every record goes with the session |

## Assumptions & Open Questions

- Assumption: the record store can take the oldest queued job and set it running in one step, so two workers never claim the same job (for example a row lock that skips locked rows, or a conditional update). The store is chosen with hosting (OQ2); NFR Design names the mechanism.
- Assumption: `maxConcurrentJobs`, the lease length and the queue-age and build-step alert thresholds are set in NFR Requirements and NFR Design; this design fixes their meaning, not their values. The lease is shorter than every step's limit.
- Assumption: the outcomes of a check run are passed from the checks step to the findings step in the worker's memory, as the stand-in does; a resumed or retried run therefore starts from checks rather than from findings.
- Assumption: family-ui's server routes call `startJob` as CN-CP6 lists, once per added file after `completeFile`, and from `checks` or `bill-model` after the call that stored the change; family-ui is not built yet and follows this in its own design.
- Assumption: `pagesToProcess` answers only pages whose original document-intake still holds, so a released file's pages are not offered again; case-processing still leaves out pages already in `pagesAnswered`, and asks for pages only on a run from read (BR2.2). document-intake confirms this when CN-CP3 is entered.
- Assumption: the record store can write several records of one session in one conditional step (a transaction, or one session document with a revision), which BR2.8 needs; NFR Design names the mechanism with the store.
- Settled, not reopened: NFR2's "Cases marked discharge-urgent go first in any queue" is out of this build; urgent-situation queue priority is Phase 1.5 (US11.3, Q8), so the queue has no priority (BR2.4).
- Known limit: a page that could not be read is never retried by Retry, because its original is already gone (FR2.3); the family uploads it again through document-intake's re-upload prompt.

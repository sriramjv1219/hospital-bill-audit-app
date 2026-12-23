# Functional Design Questions — case-processing (U5)

case-processing is the one coordinator: it runs a family's check as a background job in a fixed order (read, build bill model, check, build findings, build report), queues jobs in arrival order, pins the rule-library version for each run, re-runs from the step a change affects, tells document-intake to release each original, handles partial failure, retry and cancellation, and reports queue length and age. It also owns the background worker entry point that runs the scheduled jobs of other units (`inception/units-generation/unit-of-work.md`, U5). It owns two stories, US3.9 and US6.7, and takes part in US3.5, US7.3 and US7.5 (`unit-of-work-story-map.md`). Its interface (C9), its family routes (C1 `/processing`, `/processing/retry`, `/progress`) and the shared `ScheduledJob` interface (C6) are fixed in `inception/contract-design/contract-summary.md`. It replaces the case-processing stand-in built with the contracts unit (`contracts/standins/caseProcessing.ts`) and is Bolt 9 in `inception/delivery-planning/bolt-plan.md`.

Most of what this unit needs is settled upstream. Only the gaps below are asked.

## Already settled (not asked again)

- **Step order and time limits.** Read, build bill model, check, build findings, build report, always in that order. Pages of one job are read up to 6 at a time within a read budget of 4 minutes for typed or PDF bills and 8 minutes for photographed bills. Building the bill model, running the checks, and building findings and report each have 60 seconds. A page the reader gives up on is marked failed and the job carries on with the other pages (D-CD15, contract time-limit table, bill-analysis W1).
- **Arrival order, no priority queue.** Jobs start in the order they were asked for, re-runs and retries included. There is no urgent lane in this build: urgent-situation queue priority is Phase 1.5 (AC3.9.4, Q8, US11.3).
- **Releasing originals.** After the read step, each file's original is released through document-intake whatever the read outcome. A failed release leaves the original to be deleted with the session, and is logged without bill content (FR2.3, C8 `releaseOriginal`, document-intake BR10.2).
- **Retry cannot re-read a deleted original.** Because the original is gone after the read step, "Retry" re-runs from the step that failed using the results already held. A page that could not be read is not retried by Retry; the family is offered to upload it again (document-intake's re-upload prompt, US2.6), and the new upload runs from reading that file. This follows from FR2.3 with no other sensible choice.
- **What a change re-runs.** Confirmed case details and fixed lines re-run from the check step. A changed bill stage or a changed document type re-runs from the bill-model step. An added document re-runs from reading only that document, then rebuilds the bill model from every reading held (components.md CaseProcessing, document-intake BR11.2, bill-analysis W3 and W4, C9 `onlyFileId`).
- **Pinning per run.** A run pins its snapshot once at its start through rules-access `pinSnapshot` and passes it to every step. When the rules store is down, rules-access answers from its one-hour fallback and the run records that it did; an empty rule library fails the run (change note CN-13, rules-access BR5.5 and BR5.7).
- **Cancellation.** "Discard everything" and every session end cancel the job through session-privacy's `endSession`. A cancelled job stops after the call it is in and writes nothing afterwards; a queued job is removed from the queue (AC3.9.2, D-CD13, late-write guard).
- **Progress.** The family's screen polls `/progress` every 3 seconds; it is read-only and never counts as session activity. Its shape is fixed (C1 `Progress`: job state, the five step states, first look ready, report ready, too long, failed pages). The family does not see a queue position (D-CD2).
- **Idle timer.** `isPreparing` answers true while the session has a queued or running job, which pauses the idle timer (D-US13).
- **The worker runs other units' scheduled jobs.** It registers and runs every `ScheduledJob` it is given (idle sweep every 60 s, consented-record deletion every 60 s, the test-set jobs), through the non-awaiting job driver. Runs of one job never overlap, and a slow hourly job never holds back the one-minute jobs (D-CD9, CN-1, CN-24, CN-49).
- **Deletion with the session.** `ProcessingJob` records are deleted with the session; once deletion has started, every write is refused with `SESSION_INVALID` (ADR-002, CN-6).
- **No bill content anywhere.** No log line, error reason or metric carries page content, line descriptions, patient identifiers or amounts (contracts BR1.4).
- **The job runner and the alerting service are chosen with hosting (OQ2).** This design must work on any host.

## Q1. How case-processing learns whether a check run is a first look or a full run

bill-analysis decides each check run's purpose: "first-look" while a line or a case detail is still to confirm, "full" once none is (bill-analysis BR6.6). findings-report must be told that purpose in `buildFindings` (CN-19), and the progress screen sets "first look ready" or "report ready" from it. Today `runChecks` does not return the purpose; it is only stored inside bill-analysis, so the stand-in always passes "full".

A. (Recommended) `runChecks` also returns the purpose it decided (an additive field, change note in this stage). case-processing passes it to `buildFindings`; a first-look run sets "first look ready", a full run sets "report ready". The job runs straight through either way; when the family confirms details, the re-run from the check step comes back "full". Reason: one source of truth, no extra call. It changes code in bill-analysis's checks folder, so the check-logic fingerprint changes, and a real-bill release already needs a new approved accuracy run.
B. bill-analysis adds a separate read, `checkRunPurpose(checkRunId)`, that case-processing calls after `runChecks`. Reason: leaves the `runChecks` answer alone, but adds a call and a second place to keep in step; the fingerprint changes all the same if it lives in the checks or views folder.
C. case-processing works the purpose out itself from `viewLines` and `viewCase` (anything still to confirm). Reason: no change to bill-analysis, but it copies BR6.6 into a second unit, and the two can drift apart.
X. Other (please specify)

[Answer]: A

## Q2. Where queued jobs are kept and how many run at once

A job can take up to 15 minutes. The job runner is chosen with hosting (OQ2), so the queue must not depend on one host. AC3.9.4 asks for arrival order.

A. (Recommended) Every job is a record in this unit's own store, with the time it was queued. The worker takes the oldest queued job first and runs several jobs at once, up to a setting (its starting value is decided in NFR Requirements). Jobs still start strictly in arrival order. Reason: no extra paid service, a restart loses no queued job, and one long job does not hold every other family back.
B. One job at a time across the whole system, oldest first. Reason: simplest, but a single 15-minute job delays everyone behind it, which works against the 5-minute first look (NFR1).
C. Use the queue service of whichever host is chosen. Reason: less code, but it ties the design to a host before hosting is decided, and some hosts charge for it.
X. Other (please specify)

[Answer]: A

## Q3. What happens when the worker stops in the middle of a job

A deploy, a crash or a host restart can stop the worker while a job is running. The steps already done are kept by the units that own them (readings in bill-analysis, findings revisions in findings-report).

A. (Recommended) A running job holds a short lease that the worker renews while it works. If the lease runs out, the job keeps its original queued time, so it is picked up again ahead of jobs queued after it, and is resumed once, from the start of the step that was running; in the read step, only pages with no result yet are read again. If it is interrupted a second time, it is marked failed and Retry is offered. Reason: a deploy or restart does not cost the family a retry, and the single automatic resume cannot loop.
B. The interrupted job is marked failed straight away and the family is offered Retry. Reason: simplest, but every deploy during busy hours shows failures to families who did nothing wrong.
C. The interrupted job is restarted from the read step. Reason: no lease bookkeeping per step, but the originals may already be deleted (FR2.3), so a restart from reading could lose pages that were read before.
X. Other (please specify)

[Answer]: A

## Q4. A change that arrives while a job is queued or running

The family can fix a line, confirm details, change a document type or add a document while a job is still going (FR4.11 says "at any point in the session"). C9 `startJob` currently refuses with `JOB_RUNNING`.

A. (Recommended) The change is accepted and recorded as one pending follow-up run. When the current job ends, the follow-up joins the back of the queue and starts from the earliest step that any pending change needs (an added document from reading that document; a type or bill-stage change from the bill model; fixes and confirmations from the checks). Several changes made meanwhile share the same follow-up. `JOB_RUNNING` is kept only for a direct second `startJob` from the read step. Reason: the family is never told to try again later, no work in progress is thrown away, and the report always catches up with the latest change.
B. The change is refused with `JOB_RUNNING`, and family-ui tells the family to wait and try again when the check has finished. Reason: matches the contract as written, but the family has to remember to come back and redo what they changed.
C. The running job is cancelled and a new run starts at once from the earliest step the change needs. Reason: the report reflects the change sooner, but a stream of quick fixes keeps cancelling the job, so the first look could be pushed past 5 minutes.
X. Other (please specify)

[Answer]: A

## Q5. What the 15-minute limit counts, and when "This is taking too long" shows

The whole-job limit is 15 minutes (NFR2, contract time-limit table), after which a job is `timed-out` with its completed steps kept and a retry offered. The progress `tooLong` flag drives the "This is taking too long" state (R-17). NFR1 and NFR2 measure from upload completion, so waiting in the queue counts against them.

A. (Recommended) The 15-minute limit counts the job's own running time, from when it started, so a job that waited in the queue is not cut short. `tooLong` is set when the time since the job was queued passes the expected time: 5 minutes until the first look is ready for typed or PDF bills (10 minutes for photographed bills), and 15 minutes until the full report. Long waits are also caught by the queue-age alert (NFR18). Reason: the family hears about a delay at the point NFR1 or NFR2 would be missed, and no job is killed for having waited.
B. The 15-minute limit counts from when the job was queued, and `tooLong` is set only at 15 minutes. Reason: one number to explain, but a job that waited 14 minutes is stopped one minute after it starts.
C. The 15-minute limit counts running time only, and `tooLong` is set only at 15 minutes of running time. Reason: simplest, but a family waiting in a long queue sees no "taking too long" message.
X. Other (please specify)

[Answer]: A

## Q6. Which rule version a re-run uses

Each run pins a rule-library version at its start. A re-run after a fix or an added document may start after a new rule-library version was approved. The change notice after a re-run says what changed (AC3.5.5, AC6.7.4), and the same inputs and versions must give the same findings (NFR6).

A. (Recommended) A session keeps the version its first run pinned for every re-run (through rules-access `snapshotAt`). A new version reaches the next family's check. Reason: the change notice only shows what the family changed, never a rule change in the middle of their session, and sessions last minutes to hours.
B. Every run pins the latest approved version. Reason: always the newest rules, but a re-run can change findings the family did not touch, and the change notice would mix their fix with a rule change.
C. Keep the first version, except when the newer version changes a check from live to off (for example a check found to be wrong). Reason: protects families from a known bad check, but adds a special case to explain in the report.
X. Other (please specify)

[Answer]: A

## Consolidated Summary Confirmation

- Q1 A: `runChecks` also returns the run purpose bill-analysis decided (first-look or full), as an additive field under a change note. case-processing passes it to `buildFindings`; a first-look run sets "first look ready" and a full run sets "report ready". The job runs straight through; a re-run after the family confirms comes back full. The check-logic fingerprint changes.
- Q2 A: every job is a record in case-processing's own store with its queued time. The worker takes the oldest queued job first and runs several at once up to a setting whose starting value is set in NFR Requirements. Jobs start strictly in arrival order; no host queue service is needed.
- Q3 A: a running job holds a lease the worker renews. If it runs out, the job keeps its queued time and is resumed once from the start of the step that was running (in the read step, only pages with no result are read again). A second interruption marks it failed and offers Retry.
- Q4 A: a change made while a job is queued or running is accepted as one pending follow-up run. When the current job ends, the follow-up joins the back of the queue and starts from the earliest step any pending change needs. Several changes share one follow-up. `JOB_RUNNING` stays only for a direct second `startJob` from the read step (a change note).
- Q5 A: the 15-minute limit counts the job's own running time from its start. `tooLong` is set when the time since queuing passes the expected time: 5 minutes to the first look for typed or PDF bills, 10 minutes for photographed bills, and 15 minutes to the full report. The queue-age alert also catches long waits.
- Q6 A: a session keeps the rule-library version its first run pinned for every re-run (rules-access `snapshotAt`); a newer version reaches the next family's check.

Does this all look correct before I generate the artifact?

- Looks correct
- Request changes

[Answer]: Looks correct

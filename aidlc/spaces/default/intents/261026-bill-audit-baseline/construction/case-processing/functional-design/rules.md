# Business Rules — case-processing (U5)

These rules govern the data in `entities.md`. They add to the contracts unit's rules (`construction/contracts/functional-design/rules.md`), which case-processing keeps in full: every operation returns a `Result` and never throws across the boundary, inputs are checked by strict schemas, IDs are typed, no bill content enters a log, an error or an alert (contracts BR1.4), deleting a session's data is idempotent (contracts BR5.4), a running job is cancelled before owners delete (contracts BR5.7), writes are refused once deletion has started (contracts BR5.9, CN-6), scheduled jobs state a fixed interval and never overlap (contracts BR6.1 to BR6.4), and a published snapshot never changes (contracts BR8.2). Error codes, fields and operations not named here are as in `inception/contract-design/contract-summary.md`.

## Sources

- Unit definition: `inception/units-generation/unit-of-work.md`, U5; ADR-002 and ADR-003 in `inception/domain-design/decisions.md`; CaseProcessing in `inception/domain-design/components.md`.
- Stories: `inception/user-stories/stories.md` (US3.9, US6.7; AC3.5.2, AC3.8.3, AC7.5.x for the steps this unit triggers) and `inception/units-generation/unit-of-work-story-map.md`.
- C1 `/processing`, `/processing/retry`, `/progress` and `Progress`; C6 `SessionDataOwner` and `ScheduledJob`; C8 to C11 and C13; D-CD2, D-CD5, D-CD9, D-CD13, D-CD15; the time-limit table and the event registry; change notes CN-1, CN-6, CN-7, CN-13, CN-19, CN-24, CN-49: `inception/contract-design/contract-summary.md`.
- Requirements FR2.3, FR3.3, FR4.11, FR5.8, FR7.3, FR8.17, FR10.5, NFR1, NFR2, NFR6, NFR18: `inception/requirements-analysis/requirements.md`.
- The called units: bill-analysis BR6.6 (run purpose) and W1, W3 to W5; document-intake W8 to W11 and BR10.2, BR11.2; findings-report W1 and W2 and its NFR Design needs (the 50 s rule, alerts on build steps); rules-access CN-13 (pin with fallback, `snapshotAt` labels).
- The stand-in being replaced: `contracts/standins/caseProcessing.ts`.
- Answers Q1 to Q6 in `functional-design-questions.md` in this folder.

## Rules (source of truth)

```yaml
rules:
  # ---------- BR1 Session and what is kept ----------
  - id: BR1.1
    statement: "Every operation works on a session ID that family-ui has already resolved; once the session's deletion has started, every write is refused."
    category: authorization
    appliesTo: "every C9 operation"
    trigger: "any call"
    logic: "IF the session's deletion has started THEN startJob, retryJob and every job write answer SESSION_INVALID and change nothing (contracts BR5.9, CN-6); cancel and deleteSessionData still succeed. This unit never reads the session cookie (ADR-004). A family adding a document after the session ended is therefore refused, and family-ui shows the start screen."
    violation: "A write accepted after deletion started, or a job record left after deleteSessionData, fails the test."
    source: "C9; CN-6; ADR-004; AC6.7.2"
  - id: BR1.2
    statement: "No record, log line, metric or alert of this unit holds bill content."
    category: constraint
    appliesTo: "ProcessingJob, SessionProcessing, every log event and metric of this unit"
    trigger: "every write and every log line"
    logic: "Records hold only IDs, states, counts, times, step names, failure codes and version labels. A called unit's error reason is never copied: only its code is logged. Metrics carry no session ID, job ID or file ID (BR8.1)."
    violation: "The marker test finds a synthetic bill marker in no record, log, metric or alert of this unit."
    source: "FR2.3; contracts BR1.4"
  - id: BR1.3
    statement: "Every input is checked by its strict schema and every answer is a Result."
    category: validation
    appliesTo: "every C9 operation"
    trigger: "any call"
    logic: "IF an input has an unknown field or a value outside its schema THEN answer VALIDATION_FAILED. An unexpected failure answers INTERNAL with no bill content in the reason (D-CD5)."
    violation: "A thrown error crossing the boundary, or an unknown field accepted, fails the test."
    source: "D-CD5; contracts NFR7.1"

  # ---------- BR2 Starting, queueing, retrying and cancelling ----------
  - id: BR2.1
    statement: "A session's first run starts from reading when the family starts the check; a second such start while a job is queued or running is refused."
    category: constraint
    appliesTo: "startJob with from read and no onlyFileId (only C1 POST /processing makes this call)"
    trigger: "the family presses the start of the check, or the call is repeated"
    logic: "In one session step (BR2.8): IF the session has a queued or running job THEN answer JOB_RUNNING. ELSE create SessionProcessing if the session has none, and a ProcessingJob (kind first, fromStep read, state queued, queuedAt now), and answer its jobId. kind first means 'started by the family's start of the check'; a session whose earlier jobs have all finished may get another first job the same way (for example after a cancelled run)."
    violation: "Two queued or running jobs for one session, or a second first job accepted while one runs, fails the test."
    source: "C9 startJob; Q4 A"
  - id: BR2.2
    statement: "A run from reading needs at least one page to read; runs from later steps need no page check."
    category: validation
    appliesTo: "startJob with from read"
    trigger: "startJob"
    logic: "Only when from is read: ask document-intake's pagesToProcess (filtered to onlyFileIds when given). IF it answers no page THEN answer VALIDATION_FAILED ('no document is ready to check') and create nothing. IF it fails THEN answer its code (STORE_UNAVAILABLE or INTERNAL) and create nothing. IF any page it answers has source image THEN set SessionProcessing.photoPagesSeen (CN-CP3, BR6.2). A start from bill-model or checks asks for no pages: those runs use readings and the bill model already held, whether or not the originals are still held."
    violation: "A job queued with nothing to read, or a start from checks refused because the originals were released, fails the test."
    source: "C8 pagesToProcess; FR3.3"
  - id: BR2.3
    statement: "A change made while a job is queued or running becomes one pending follow-up run, which starts from the earliest step any pending change needs, and the follow-up is released on every end of the job in front but cancellation."
    category: policy
    appliesTo: "startJob with from bill-model or checks, or from read with onlyFileId; ProcessingJob held"
    trigger: "the family fixes a line, confirms details, changes the bill stage or a document type, or adds a document while a job is queued or running"
    logic: "In one session step (BR2.8): IF the session has no queued or running job THEN queue the run at once (kind follow-up, state queued, queuedAt now), with its start merged with the latest job's unfinished work (BR2.9). ELSE IF the session has a held job THEN merge into it: fromStep becomes the earliest of its fromStep and the new one (read before bill-model before checks); for two reads, onlyFileIds becomes the union, and a read with no file list (every page) absorbs any list; when the earliest start is not read, the file list is dropped; answer its jobId. ELSE create a held job (kind follow-up) with the change's fromStep and files, and answer its jobId. WHEN the job in front ends completed, failed, timed-out or failed INTERRUPTED (by the worker, the time-out or the lease check), the same session step that ends it also queues the held job with queuedAt set then (the back of the queue), its start merged with the ended job's unfinished work (BR2.9). WHEN the job in front is cancelled, the held job is cancelled in the same step. The lease check also queues any held job of a session that has no queued or running job (a recovery for a step that was never completed, BR5.2)."
    violation: "A change refused with JOB_RUNNING, two held jobs for one session, a follow-up starting from a later step than one of its changes needs, a held job left held with no queued or running job of its session after the next lease check, or a follow-up queued ahead of jobs that arrived before it was released, fails the test."
    source: "Q4 A; FR4.11, FR5.8, FR10.5; AC6.7.1, AC3.5.2"
  - id: BR2.4
    statement: "Jobs start in arrival order, with no priority."
    category: policy
    appliesTo: "the worker's claim of a queued job"
    trigger: "a worker has a free slot"
    logic: "Claim the queued job with the oldest queuedAt, ties broken by jobId, in one store step that sets it running (so two workers never claim the same job). Retries and released follow-ups get queuedAt when they enter the queue; a job resumed after an interruption keeps its queuedAt (BR5.2). There is no other ordering: no urgent lane, no preference for a session already waiting."
    violation: "A later-queued job starting before an earlier one, or one job claimed by two workers, fails the test."
    source: "AC3.9.4; Q2 A; Q8; US11.3"
  - id: BR2.5
    statement: "A worker runs several jobs at once, up to a setting; a session never has two running."
    category: constraint
    appliesTo: "worker; ProcessingJob running"
    trigger: "a worker checks for work"
    logic: "A worker claims a job only while it runs fewer than maxConcurrentJobs (a setting; starting value set in NFR Requirements, at least 1). Each worker checks for work when it starts, when a job of its own ends, and at least every 5 seconds. BR2.1 and BR2.3 already keep a session to one queued-or-running job."
    violation: "A worker running more than maxConcurrentJobs, or one session with two running jobs, fails the test."
    source: "Q2 A; NFR1, NFR2"
  - id: BR2.6
    statement: "Retry runs again from the step that failed, using the results already held, and joins the back of the queue."
    category: policy
    appliesTo: "retryJob"
    trigger: "the family presses Retry"
    logic: "In one session step (BR2.8): IF the session has no job THEN NOT_FOUND. IF it has a queued, running or held job THEN JOB_RUNNING. IF its latest job (BR6.1) is completed or cancelled THEN VALIDATION_FAILED ('nothing to retry'). ELSE (failed or timed-out) create a job of kind retry whose fromStep and onlyFileIds are the failed job's retry start (BR2.9), state queued, queuedAt now. A page that already has a recorded result is not read again; a page that could not be read is not read again either, because its original was released (FR2.3), and the family is offered to upload it again through document-intake's re-upload prompt (US2.6)."
    violation: "A retry that reads a released original or a page that already has a result, starts from an earlier step than needed, or jumps the queue, fails the test."
    source: "FR7.3; AC3.9.3, AC3.8.3; FR2.3"
  - id: BR2.7
    statement: "Cancelling stops the session's work: queued and held jobs never start, and a running job stops after the call it is in and writes nothing afterwards."
    category: policy
    appliesTo: "cancel; deleteSessionData"
    trigger: "endSession (Discard everything, finished, idle) calls cancel, or deletion starts"
    logic: "In one session step (BR2.8), set every queued and held job of the session to cancelled and set stopRequested on a running job, then answer at once: cancel never waits for the worker, so it fits inside session-privacy's 10 s per-owner limit. The running job checks the flag before every step and after every call (BR3.10) and then ends as cancelled. What makes 'nothing written afterwards' hold is fencing, not waiting: every worker write is conditional on the job record still existing with the worker's lease token (BR5.3), and session deletion removes the job records, so a worker still in a call finds its next write refused and stops. A worker write never clears stopRequested. Repeating cancel changes nothing."
    violation: "A job starting, or any step result being written by case-processing, after cancel answered, or cancel taking longer than one session step, fails the test."
    source: "AC3.9.2; D-CD13; contracts BR5.7, BR5.9; C6 time-limit table (deletion 10 s per owner)"
  - id: BR2.8
    statement: "Every change to a session's set of jobs is one conditional store step for that session."
    category: constraint
    appliesTo: "startJob, retryJob, cancel, a job ending (worker, time-out or lease check), the lease check's resume and recovery"
    trigger: "any write that creates, holds, queues, releases or ends a job of a session"
    logic: "Each such write reads the session's SessionProcessing.revision, decides, and writes the job records and SessionProcessing together in one store step that succeeds only if revision is unchanged, raising it by 1. IF the revision changed THEN re-read and decide again, at most 3 times, then STORE_UNAVAILABLE. So two concurrent startJob calls cannot both create a queued job or both create a held job, a change cannot be held just as the job in front ends without being released, and ending a job and queueing its held follow-up never come apart. A worker's job write is also conditional on its lease token (BR5.3). The claim of a queued job (BR2.4) is the one write that needs only the job's own condition, because it changes no other job of the session."
    violation: "Two queued-or-running or two held jobs for one session after concurrent calls, or a job ended without its held follow-up released in the same step, fails the test."
    source: "Q2 A; Q4 A"
  - id: BR2.9
    statement: "A failed or timed-out job's unfinished work is carried into the next run of its session, whether that is a retry, a released follow-up or a new change."
    category: calculation
    appliesTo: "retryJob; a held job released after a failed or timed-out job; a follow-up queued while the latest job is failed or timed-out"
    trigger: "a run is queued after a failed or timed-out job"
    logic: "The failed job's retry start is: read, with its onlyFileIds, WHEN its read step did not finish and its originals were not released (pagesToProcess failed, so nothing was read); bill-model WHEN the read step did not finish but every page of the run has a recorded result and the originals were released (BR3.3), or WHEN bill-model is the first step not done; checks WHEN checks, findings or report is the first step not done. The next run's start is the earliest of its own start and that retry start; files merge as in BR2.3. A completed or cancelled latest job adds nothing. Progress then shows the new run (BR6.1); if it also fails, Retry is offered for it."
    violation: "A follow-up from checks queued after a job that failed at read or bill-model, or with RULES_UNAVAILABLE, starting from checks, fails the test."
    source: "FR7.3; AC3.9.3"

  # ---------- BR3 Running the steps ----------
  - id: BR3.1
    statement: "Every run follows the fixed step order from its start point; the steps before it count as done from results already held, and a re-run never discards the family's corrections or marks."
    category: constraint
    appliesTo: "ProcessingJob.steps"
    trigger: "a worker claims a job"
    logic: "Order: read, bill-model, checks, findings, report. Steps before fromStep start as done; fromStep onward start as pending. A run from checks uses the bill model as it now stands (bill-analysis keeps every confirmation and correction, its BR3.1); a run from bill-model rebuilds it from every reading held; a run from read reads only its pages (BR3.2) and then rebuilds. findings-report keeps marks across revisions. case-processing deletes no reading, model, correction or mark of a living session."
    violation: "A step run out of order, a step before fromStep run again, or a correction or mark lost on a re-run, fails the test."
    source: "ADR-003; components.md CaseProcessing; AC6.7.3, AC3.5.4"
  - id: BR3.2
    statement: "The read step reads the run's pages up to 6 at a time within its budget, records each page's result with document-intake, and counts the pages that could not be read."
    category: calculation
    appliesTo: "read step"
    trigger: "the read step starts"
    logic: "Ask pagesToProcess; keep only pages of onlyFileIds when set. Before reading any page, add the files of those pages to runFileIds on the job (a token-checked write), so the release set is known even if the worker stops. Then leave out pages already in pagesAnswered (BR5.2). Set hasPhotoPages when any page has source image (CN-CP3). Budget: 8 minutes when hasPhotoPages, else 4 minutes, from the step's start. For each page, at most 6 at once: get its image (pageImage), call readPage with the file, page, page number, document type and the configured adapter, then call recordReadResults with the state and the reading facts (read, unreadable or failed), and add the page to pagesAnswered. A page whose image is no longer held is counted failed and recorded failed. WHEN the budget runs out, the pages not yet answered are recorded failed and counted, and the step goes on. failedPages counts failed pages. The step itself fails only when pagesToProcess fails."
    violation: "More than 6 reads in flight, a page read twice in one run, a page left without a recorded result, or the read step outliving its budget, fails the test."
    source: "D-CD15; contract time-limit table; CN-7; document-intake W8, W9; contracts BR9.2"
  - id: BR3.3
    statement: "Once a read step has started reading, every file in its release set is released however the step ends, except by cancellation, where the session's deletion removes them."
    category: policy
    appliesTo: "read step end; a job ended failed, timed-out or INTERRUPTED during its read step"
    trigger: "every page of the run has a result, the budget ran out, the step or job failed or timed out, or the lease check ends the job INTERRUPTED"
    logic: "The release set is runFileIds (BR3.2): every file of the run's pages before pages already answered were left out, so a file whose pages were all answered before an interruption is still released. WHEN the read step ends normally: call releaseOriginal for every file in runFileIds, including files whose every page failed, before the bill-model step starts. WHEN the job ends failed or timed-out while the read step is running, or the lease check ends it INTERRUPTED: whoever ends it (the worker, or the lease check) first records every page of runFileIds not in pagesAnswered as failed (recordReadResults), then releases every file in runFileIds; the read step is marked failed and originalsReleased is set. A resume after the first lost lease releases nothing yet: the resumed read step reads the pages still unanswered and releases at its end. A failed release is logged with its code and left to document-intake's session-end deletion and its clean-up job (document-intake BR10.2). WHEN pagesToProcess itself fails, no page and no file is known, so nothing is read and nothing is released: the originals stay for Retry and are deleted at session end or by document-intake's 24-hour clean-up job at the latest. This is the one departure from AC3.9.3 and AC7.5.2, and it holds only files from which nothing was read. A cancelled job releases nothing, because cancel comes only from ending the session, whose deletion removes every original."
    violation: "A file in runFileIds whose original is still held, with release not attempted, once the bill-model step starts or once the job has ended failed, timed-out or INTERRUPTED, fails the test."
    source: "FR2.3; AC7.5.1, AC7.5.2, AC3.9.3; C8 releaseOriginal"
  - id: BR3.4
    statement: "The bill-model step gives bill-analysis document-intake's current inputs and hands the results back."
    category: policy
    appliesTo: "bill-model step"
    trigger: "the bill-model step starts"
    logic: "Call billModelInputs; then buildBillModel with the run's snapshot, the bill stage and the documents; then recordBillModelResults with the duplicate pages and summary-bill files. IF any of the three fails THEN the step fails (a build never runs on stale types, a prompt never shows stale results)."
    violation: "A build on inputs not just read from document-intake, or a step marked done after a failed call, fails the test."
    source: "document-intake W11, BR11.2; C10 buildBillModel"
  - id: BR3.5
    statement: "The checks step runs the checks on the pinned snapshot and keeps the run purpose bill-analysis decided."
    category: policy
    appliesTo: "checks step"
    trigger: "the checks step starts"
    logic: "Call runChecks with the run's snapshot. Keep checkRunId, the outcomes (in memory for the next step only) and runPurpose (first-look or full) from the answer (CN-CP1). case-processing never decides the purpose itself."
    violation: "A purpose other than the one runChecks answered passed to buildFindings fails the test."
    source: "Q1 A; bill-analysis BR6.6; CN-19"
  - id: BR3.6
    statement: "The findings and report steps build one revision for the check run and mark first look or report ready."
    category: policy
    appliesTo: "findings step, report step; SessionProcessing.firstLookReadyAt, reportReadyAt"
    trigger: "the checks step is done"
    logic: "The findings and report steps share the contract's single 'build findings and report' budget of 60 s, counted from the start of the findings step (BR3.7). Findings step: call reportDetails; IF fewer than 50 s of that 60 s budget remain THEN fail the step without calling buildFindings; ELSE call buildFindings with run (checkRunId, runPurpose, ruleLibraryVersion), the outcomes, the snapshot and the bill details, and keep the revision it answers. Report step: call buildReport with that revision, the checkRunId and the snapshot, within what is left of the same budget. WHEN the report step is done, in the same session step that ends the job completed (BR2.8): set firstLookReadyAt if not set; IF runPurpose is full THEN set reportReadyAt (and keep it set through later runs)."
    violation: "buildFindings called with under 50 s of the shared budget left, the findings and report steps together running past 60 s, buildReport given another revision, or report-ready set by a first-look run, fails the test."
    source: "CN-19; findings-report W1, W2 and NFR Design security-design section 10; D-CD15; NFR1"
  - id: BR3.7
    statement: "The bill-model step and the checks step have 60 s each; the findings and report steps share one 60 s budget; the read step has its budget."
    category: constraint
    appliesTo: "bill-model, checks, findings, report steps"
    trigger: "a step starts"
    logic: "As the contract time-limit table: IF the bill-model step or the checks step has not ended 60 s after it started, or the report step has not ended 60 s after the findings step started, THEN the running step is failed with STEP_TIMEOUT and the job ends failed; an answer that arrives later is ignored and written nowhere by case-processing (findings-report deletes its own late revision). The read step's limit is BR3.2's budget. No change note is needed: these are the contract's own limits."
    violation: "A step running past its limit, the findings and report steps together running past 60 s, or a late answer changing the job, fails the test."
    source: "contract time-limit table; D-CD5"
  - id: BR3.8
    statement: "A job has 15 minutes of running time, counted from when it was first started."
    category: constraint
    appliesTo: "ProcessingJob running"
    trigger: "while a job runs"
    logic: "IF a job is still running 15 minutes after startedAt THEN it ends timed-out (failureCode JOB_TIMEOUT); the step running is marked failed; completed steps and what they produced are kept; Retry is offered. Time spent queued before the first start does not count; a resume keeps startedAt, so the clock keeps running across an interruption."
    violation: "A job running past 15 minutes of running time, or a job cut short for time it spent queued before starting, fails the test."
    source: "Q5 A; NFR2; contract time-limit table"
  - id: BR3.9
    statement: "A failed step keeps the completed parts, records why, and offers Retry."
    category: policy
    appliesTo: "any step failure"
    trigger: "a step fails or times out"
    logic: "Mark the step failed and the job failed with failureCode STEP_FAILED, STEP_TIMEOUT or RULES_UNAVAILABLE; steps not reached stay pending. Nothing done is undone: readings, the bill model, an earlier current report revision and released originals stay as they are. Progress shows the failed step; family-ui offers Retry (BR2.6). The checks that did not run are stated by the report that is current (findings-report), and a failed read is shown as failed pages."
    violation: "A failure that discards completed work, leaves no failed step, or offers no retry, fails the test."
    source: "FR7.3; AC3.9.3"
  - id: BR3.10
    statement: "A job stops at the next check point once stop is requested or its lease is lost."
    category: constraint
    appliesTo: "running job"
    trigger: "before each step and after each call to another unit"
    logic: "IF stopRequested THEN end the job cancelled and make no further call or write. IF the job's leaseToken in the store is not the worker's (BR5.3) THEN stop without writing. Pages already being read finish their call, but their results are not recorded after a stop."
    violation: "A call to another unit or a job write after stop was requested fails the test."
    source: "AC3.9.2; contracts BR5.7"

  # ---------- BR4 Rule version for a session ----------
  - id: BR4.1
    statement: "The first run of a session to start its steps with no label stored pins the latest approved rule-library version; that label is kept for the session."
    category: policy
    appliesTo: "SessionProcessing.ruleLibraryVersion"
    trigger: "any job of the session starts its first step while SessionProcessing.ruleLibraryVersion is unset"
    logic: "The rule depends on the stored data, not on the job's kind. IF ruleLibraryVersion is unset THEN call rules-access pinSnapshot. On success store the snapshot's label and rulesFromFallback (from usedFallback) in a write that succeeds only while ruleLibraryVersion is still unset and the job's lease token is current (first writer wins, BR5.3), and use that snapshot for every step of the run; IF another run stored a label first THEN use snapshotAt with the stored label instead. IF the pin fails (including an empty library) THEN the job fails before reading with RULES_UNAVAILABLE, nothing is read or released, and Retry is offered; the Retry finds the label still unset and pins again."
    violation: "A session with two different pinned labels, a run whose steps use different snapshots, or a Retry after a failed first pin that cannot pin, fails the test."
    source: "Q6 A; CN-13; FR8.17; NFR6; rules-access BR5.5, BR5.7"
  - id: BR4.2
    statement: "Every later run of the session uses the session's label, read at that label."
    category: policy
    appliesTo: "every job that starts its first step while SessionProcessing.ruleLibraryVersion is set"
    trigger: "a job starts its first step"
    logic: "IF SessionProcessing.ruleLibraryVersion is set THEN call snapshotAt with that label and use its answer for every step; record the label on the job. IF snapshotAt fails THEN the job fails with RULES_UNAVAILABLE before its first step and Retry is offered. ELSE (unset) BR4.1 applies. A newer approved version reaches only sessions whose first successful pin happens after it was approved."
    violation: "A re-run using a different label from the session's pinned one fails the test."
    source: "Q6 A; NFR6; AC3.5.5"

  # ---------- BR5 Leases and interrupted workers ----------
  - id: BR5.1
    statement: "A running job holds a lease that its worker renews while it works."
    category: constraint
    appliesTo: "ProcessingJob.leaseHolder, leaseExpiresAt"
    trigger: "claim, and then periodically while running"
    logic: "On claim set leaseHolder, raise leaseToken and set leaseExpiresAt to now plus the lease length. Renew at least three times per lease length while the job runs. The lease length is a setting (its value is set in NFR Design) and is shorter than any step's time limit."
    violation: "A running job whose lease expires while its worker is alive and working fails the test."
    source: "Q3 A"
  - id: BR5.2
    statement: "A job whose lease ran out is resumed once from the start of the step that was running; a second interruption fails it."
    category: policy
    appliesTo: "running jobs with leaseExpiresAt in the past"
    trigger: "the lease check, run by every worker when it looks for work"
    logic: "Each case is one session step (BR2.8) that also raises leaseToken, so the old worker's writes are refused. IF stopRequested THEN end the job cancelled (and cancel a held follow-up with it). ELSE IF resumeCount is 0 THEN set the job queued, keeping queuedAt and startedAt, set fromStep to the start point of the step that was running (read for read; bill-model for bill-model; checks for checks, findings and report), set that step and later ones pending, and set resumeCount to 1; a held follow-up stays held behind it, because the job in front is queued again. A resumed read step leaves out pagesAnswered and keeps runFileIds. ELSE end the job failed with INTERRUPTED, release its originals when it was in its read step (BR3.3), queue its held follow-up in the same step (BR2.3, BR2.9), and offer Retry. The same lease check also queues any held job of a session that has no queued or running job."
    violation: "An interrupted job resumed twice, resumed from an earlier step than the one interrupted, reading a page already answered, a stop-requested job re-queued, or a held follow-up left held after its job in front failed INTERRUPTED, fails the test."
    source: "Q3 A"
  - id: BR5.3
    statement: "Only the worker holding the current lease may write a job or the session's processing record, and only while both still exist."
    category: constraint
    appliesTo: "every write by a worker: ProcessingJob and SessionProcessing"
    trigger: "a worker writes"
    logic: "Every worker write carries the job's leaseToken and succeeds only if the job record exists with the same token. A worker write that touches SessionProcessing (the pinned label, rulesFromFallback, firstLookReadyAt, reportReadyAt, photoPagesSeen, revision) is made in the same store step as such a token-checked job write, and only if SessionProcessing exists: a worker never creates SessionProcessing. A worker write updates only the fields it names and never writes stopRequested. A worker whose write is refused stops the job at once (BR3.10). This fencing is in the store itself, so it holds when the worker runs in its own process, where the app's in-process LateWriteGuard does not reach. Writes by the operations (startJob, retryJob, cancel, the lease check, deletion) need no token; they are conditional on SessionProcessing.revision (BR2.8)."
    violation: "A write from a worker whose lease was taken over, a SessionProcessing record re-created after deletion, or stopRequested cleared by a worker, fails the test."
    source: "Q3 A; contracts BR5.9"

  # ---------- BR6 Progress ----------
  - id: BR6.1
    statement: "Progress describes the session's latest shown job; a held follow-up is never shown."
    category: policy
    appliesTo: "progress"
    trigger: "the family's screen polls every 3 s"
    logic: "IF the session has no job THEN NOT_FOUND. ELSE answer the queued or running job if there is one, else the latest finished job, which is the finished job with the latest queuedAt (a job that was never queued, such as a held job cancelled before release, is never the latest; one session never has two jobs queued at once, so queuedAt orders them by arrival): jobState (queued, running, completed, failed, timed-out, cancelled), the five steps with their states, failedPages of that job, firstLookReady (firstLookReadyAt set), reportReady (reportReadyAt set) and tooLong (BR6.2). A held job is answered as the job it waits behind. progress writes nothing and is never session activity."
    violation: "Progress showing a held job, writing anything, or touching the idle timer fails the test."
    source: "D-CD2; C1 Progress; AC3.9.1; FR3.3"
  - id: BR6.2
    statement: "tooLong is set once the time since a job was queued passes the expected time for what the family is waiting for."
    category: calculation
    appliesTo: "Progress.tooLong"
    trigger: "progress"
    logic: "For a queued or running job: waited = now minus queuedAt. IF no first look is ready for the session THEN expected is 10 minutes when SessionProcessing.photoPagesSeen (set by startJob from read and by the read step whenever a page has source image, and never cleared, BR2.2, BR3.2), else 5 minutes. ELSE expected is 15 minutes. tooLong = waited > expected. For a finished job tooLong is false. progress makes no call to another unit."
    violation: "A typed bill waiting 6 minutes with no first look and tooLong false, or a finished job with tooLong true, fails the test."
    source: "Q5 A; NFR1; NFR2; R-17"
  - id: BR6.3
    statement: "A report counts as being prepared while the session has a queued, running or held job."
    category: policy
    appliesTo: "isPreparing"
    trigger: "session-privacy's idle sweep and idle status"
    logic: "isPreparing answers true IF any job of the session is queued, running or held, ELSE false. It writes nothing."
    violation: "isPreparing false while a job is queued, running or held fails the test."
    source: "D-US13; C9 isPreparing"

  # ---------- BR7 The worker ----------
  - id: BR7.1
    statement: "The worker entry point runs processing jobs and every scheduled job it is given."
    category: policy
    appliesTo: "worker start-up"
    trigger: "the worker process starts"
    logic: "Register every ScheduledJob given at start-up (session-privacy's idle sweep, feedback-insights' consented-record deletion, document-intake's clean-up job, the test-set and rules-access jobs) with the contracts JobRunner, start the non-awaiting job driver every 60 s (CN-49), and start looking for processing jobs (BR2.5). A failed registration stops the worker's start with alert.case-processing.registration-failed (BR8.2) rather than running without the job."
    violation: "A worker that starts without one of its registered jobs, or whose slow scheduled job delays processing jobs, fails the test."
    source: "D-CD9; CN-1; CN-24; CN-49; contracts BR6.1 to BR6.4"
  - id: BR7.2
    statement: "registerScheduledJob refuses a bad interval or a duplicate name."
    category: validation
    appliesTo: "registerScheduledJob"
    trigger: "start-up wiring"
    logic: "IF intervalSeconds is outside 60 to 86,400 or the name is already registered THEN VALIDATION_FAILED. ELSE register it."
    violation: "Two jobs with one name, or an interval outside the range, accepted fails the test."
    source: "contracts BR6.1; CN-1"
  - id: BR7.3
    statement: "The app enqueues and reads; only workers run jobs."
    category: constraint
    appliesTo: "deployment profiles"
    trigger: "process start"
    logic: "The app's routes call startJob, retryJob, progress, cancel and isPreparing, and never run a step. A worker process runs jobs. In the development and end-to-end test profile a worker runs inside the app process, as the stand-in's driver does today; that profile never serves real bills."
    violation: "A step running in an app process outside the development and test profile fails the test."
    source: "D-UG3; unit-of-work.md U5 deployment model"

  # ---------- BR8 Observability ----------
  - id: BR8.1
    statement: "The unit reports queue length and age, running jobs, step durations and failures, with no session data."
    category: policy
    appliesTo: "metrics and events of this unit"
    trigger: "at least every 60 s, and on each job event"
    logic: "Each worker, every 60 s, logs the gauge events case-processing.queue (count = queued jobs, durationMs = age of the oldest queued job) and case-processing.running (count = jobs it is running). Every step end logs job.step-done or job.step-failed with step, durationMs and, on failure, reasonCode = the failureCode. Job ends log job.completed, job.cancelled, job.timed-out or job.step-failed (with reasonCode); job.queued and job.resumed log arrivals and resumes. Only the closed logger fields are used (step, durationMs, count, code, reasonCode, jobId on job events only, ruleLibraryVersion). Gauge events carry no ID; no event carries a session ID, a file ID or bill content. The new event names and the reasonCode values are listed in CN-CP5."
    violation: "A gauge event carrying an ID, any event carrying a session ID, a file ID or bill content, or a queue gauge missing for a minute while a worker runs, fails the test."
    source: "NFR18; findings-report NFR Design (alerts on build steps); contracts/server/log/events.ts and logger.ts"
  - id: BR8.2
    statement: "Alerts fire before NFR1 or NFR2 would be missed, and on every failed or timed-out build step."
    category: policy
    appliesTo: "raiseAlert from the closed ALERT_EVENTS list; the alerting service (chosen with hosting)"
    trigger: "the events above"
    logic: "This unit raises: alert.case-processing.queue-age WHEN a worker's gauge finds the oldest queued job older than the queue-age threshold (set in NFR Requirements, below NFR1's 5 minutes), at most once per 5 minutes per worker; alert.case-processing.build-step-failed on EACH failed or timed-out findings or report step, with step and reasonCode only, as findings-report asked (its need is per failure, not a threshold); alert.case-processing.job-interrupted WHEN the lease check ends a job INTERRUPTED; alert.case-processing.registration-failed WHEN a scheduled job's registration fails at worker start-up (BR7.1). 'No worker is looking for work' cannot be raised by a worker that is not running: it is an absence rule in the alerting service, firing when no case-processing.queue event arrives for 3 minutes. The four alert names are added to ALERT_EVENTS under CN-CP5."
    violation: "Queue age passing its threshold in a test with no alert, or a failed findings or report step with no alert, fails the test."
    source: "NFR18; Q5 A; findings-report NFR Design"

  # ---------- BR9 Deletion ----------
  - id: BR9.1
    statement: "Deleting a session removes every job record and the session's processing record; it is safe to repeat."
    category: policy
    appliesTo: "deleteSessionData; listSessionKeyedEntities"
    trigger: "session-privacy's endSession asks every owner"
    logic: "Close the session's writes (contracts BR5.9), cancel without waiting (BR2.7), then delete every ProcessingJob and the SessionProcessing record of the session. There is no wait for the worker: once the records are gone every worker write is refused (BR5.3), so a worker still in a call writes nothing and stops, and the whole operation fits inside the contract's 10 s per-owner limit. IF any record remains THEN STORE_UNAVAILABLE so session-privacy retries. A repeat on a deleted session answers deleted. listSessionKeyedEntities answers ProcessingJob and SessionProcessing."
    violation: "A job or processing record left after deleteSessionData answered deleted fails the test."
    source: "ADR-002; C6 SessionDataOwner; contracts BR5.4, BR5.7, BR5.9; AC3.9.2"
```

## Rules summary

| ID | Rule | Category |
|---|---|---|
| BR1.1 | Session resolved upstream; writes refused once deletion starts | authorization |
| BR1.2 | No bill content in records, logs, metrics or alerts | constraint |
| BR1.3 | Strict inputs; every answer a Result | validation |
| BR2.1 | First run from reading once; a second start from reading while running is JOB_RUNNING | constraint |
| BR2.2 | A run from reading needs a page to read | validation |
| BR2.3 | A change during a job becomes one held follow-up from the earliest step needed | policy |
| BR2.4 | Arrival order, oldest queued first, no priority | policy |
| BR2.5 | Several jobs per worker up to a setting; one per session | constraint |
| BR2.6 | Retry from the failed step, with held results, at the back of the queue | policy |
| BR2.7 | Cancel marks and answers at once; fencing stops any later write | policy |
| BR2.8 | Every change to a session's jobs is one conditional store step | constraint |
| BR2.9 | A failed job's unfinished work is carried into the next run | calculation |
| BR3.1 | Fixed step order from the start point; corrections and marks never lost | constraint |
| BR3.2 | Read up to 6 pages at once within 4 or 8 minutes; record every page; keep the release set | calculation |
| BR3.3 | Release every file of the release set however reading ends, except cancellation | policy |
| BR3.4 | Bill model from document-intake's current inputs, results handed back | policy |
| BR3.5 | Checks on the pinned snapshot; purpose taken from bill-analysis | policy |
| BR3.6 | Findings with 50 s of the shared budget left, report for that revision; first look or report ready | policy |
| BR3.7 | 60 s for bill model, 60 s for checks, one shared 60 s for findings and report | constraint |
| BR3.8 | 15 minutes of running time per job | constraint |
| BR3.9 | A failed step keeps completed parts and offers Retry | policy |
| BR3.10 | Stop at the next check point on cancel or lost lease | constraint |
| BR4.1 | A run with no label stored pins the session's rule version; first writer wins | policy |
| BR4.2 | Runs with a label stored use it | policy |
| BR5.1 | A running job holds a renewed lease | constraint |
| BR5.2 | A lost lease resumes once from the interrupted step; a second ends it and releases its follow-up | policy |
| BR5.3 | Only the current lease holder writes, and only while the records exist | constraint |
| BR6.1 | Progress shows the latest shown job; never a held one | policy |
| BR6.2 | tooLong after 5, 10 or 15 minutes since queuing | calculation |
| BR6.3 | isPreparing while queued, running or held | policy |
| BR7.1 | The worker runs processing jobs and every scheduled job | policy |
| BR7.2 | registerScheduledJob refuses bad intervals and duplicates | validation |
| BR7.3 | Only workers run jobs, except in the development and test profile | constraint |
| BR8.1 | Queue, step and failure metrics with no session data | policy |
| BR8.2 | Alerts before NFR1 or NFR2 would be missed, and on every failed build step | policy |
| BR9.1 | Session deletion removes every record; safe to repeat | policy |

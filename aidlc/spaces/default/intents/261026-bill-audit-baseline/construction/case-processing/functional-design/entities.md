# Entities — case-processing (U5)

case-processing coordinates a family's check as background jobs and holds no bill content of its own (`inception/units-generation/unit-of-work.md`, U5). What it keeps is the bookkeeping of those jobs: which job is queued, running or finished, which step each job is on, the rule-library version a session's runs use, and the one pending follow-up run a change made during a job leaves behind. This file is the logical model of that data. It is technology-agnostic: the record store and the job runner are chosen with hosting (OQ2); this design needs only a record store that can take the oldest queued job and claim it in one step (Q2 A).

Every record here is keyed by the session and deleted with it (C6 `SessionDataOwner`, ADR-002). No record holds page content, a line, an amount, a patient detail, a file name or any reason text from another unit; only IDs, states, counts, times and version labels (contracts BR1.4; BR1.2 here).

## Sources

- Unit definition, owned entity and boundaries: `inception/units-generation/unit-of-work.md`, U5. Stories: `inception/units-generation/unit-of-work-story-map.md` (US3.9, US6.7; part of US3.5, US7.3, US7.5), with acceptance criteria in `inception/user-stories/stories.md`.
- Behaviour and the entity ProcessingJob of CaseProcessing: `inception/domain-design/components.md`; ADR-002 and ADR-003 in `inception/domain-design/decisions.md`.
- Interface C9, the C1 routes `/processing`, `/processing/retry` and `/progress`, the C1 `Progress` shape, C6 `SessionDataOwner` and `ScheduledJob`, D-CD2, D-CD9, D-CD13, D-CD15, the time-limit table and change notes CN-1, CN-6, CN-7, CN-13, CN-19, CN-24, CN-49: `inception/contract-design/contract-summary.md`; the built shapes in `contracts/server/schemas/shapes.ts` (`Progress`) and `operations.ts` (`StartJobInput`).
- Requirements FR2.3, FR3.3, FR4.11, FR5.8, FR7.3, FR8.17, FR10.5, NFR1, NFR2, NFR6, NFR18: `inception/requirements-analysis/requirements.md`.
- What the called units expect: `construction/bill-analysis/functional-design/functional-spec.md` (W1, W3 to W5, BR6.6 run purpose), `construction/document-intake/functional-design/functional-spec.md` (W8 to W11), `construction/findings-report/functional-design/functional-spec.md` (W1, W2) and `construction/findings-report/nfr-design/security-design.md` (the 50 s rule), rules-access change note CN-13.
- The stand-in being replaced: `contracts/standins/caseProcessing.ts`; the job runner and driver: `contracts/server/jobs/scheduledJobs.ts`, `jobDriver.ts`.
- Answers Q1 to Q6 in `functional-design-questions.md` in this folder, confirmed through the consolidated summary.

## Entity model (source of truth)

Logical types used below: `text`, `whole-number`, `boolean`, `duration` (whole seconds), `instant` (UTC), `list<T>`, and the contracts unit's typed IDs (`SessionId`, `JobId`, `FileId`, `PageId`, `CheckRunId`). Lists of allowed values are fixed in code; none is rule-library data. The step names are C1's: `read`, `bill-model`, `checks`, `findings`, `report`; the start points of C9 `startJob` are `read`, `bill-model` and `checks`.

```yaml
entities:
  - name: ProcessingJob
    description: "One run of the fixed step order for one session: the first run after upload, a follow-up run left by a change, or a retry. It records where the run is, how it ended and what it pinned; it holds no bill content."
    identifier: "jobId (JobId)"
    attributes:
      - { name: jobId, type: JobId, required: true, unique: true }
      - { name: sessionId, type: SessionId, required: true, references: "Session (session-privacy)" }
      - { name: kind, type: text, required: true, allowed: [first, follow-up, retry], constraints: "first: started by the family's start of the check (C1 POST /processing, from read with no file list); a session can have more than one when earlier jobs finished (BR2.1); follow-up: a run queued or held for a change (BR2.3); retry: asked for by the family after a failure (BR2.6)" }
      - { name: state, type: text, required: true, allowed: [held, queued, running, completed, failed, timed-out, cancelled], constraints: "state machine in functional-spec.md section 6; held is internal and never shown (BR6.1)" }
      - { name: fromStep, type: text, required: true, allowed: [read, bill-model, checks], constraints: "the first step this run carries out; earlier steps count as done from the results already held (BR3.1)" }
      - { name: onlyFileIds, type: "list<FileId>", required: false, constraints: "set when fromStep is read for added documents: only these files are read (BR3.2); absent means every page document-intake hands over; at most 20 (the file limit)" }
      - { name: queuedAt, type: instant, required: false, constraints: "set when the job enters queued; decides the queue order (BR2.4); kept through a resume after an interruption (BR5.2)" }
      - { name: startedAt, type: instant, required: false, constraints: "set when a worker first claims it; kept through a resume; the 15-minute limit counts from it (BR3.8)" }
      - { name: finishedAt, type: instant, required: false, constraints: "set on completed, failed, timed-out or cancelled" }
      - { name: steps, type: "list<StepStatus>", required: true, constraints: "exactly the five steps in order" }
      - { name: currentStep, type: text, required: false, allowed: [read, bill-model, checks, findings, report], constraints: "the step running now; absent when not running" }
      - { name: runFileIds, type: "list<FileId>", required: true, default: [], constraints: "the files of the pages this run reads, recorded before the first page is read and kept through a resume; the release set (BR3.2, BR3.3); at most 20" }
      - { name: originalsReleased, type: boolean, required: true, default: false, constraints: "set once release has been attempted for every file in runFileIds; decides the retry start (BR2.9)" }
      - { name: pagesAnswered, type: "list<PageId>", required: true, default: [], constraints: "pages whose read result has been recorded with document-intake in this run; a resumed read step reads only the others (BR5.2); at most 60 (the page limit)" }
      - { name: failedPages, type: whole-number, required: true, default: 0, min: 0, max: 60, constraints: "pages whose read failed or ran out of budget in this run (BR3.2); shown in progress" }
      - { name: hasPhotoPages, type: boolean, required: true, default: false, constraints: "true when any page this run reads has source image; selects the 8-minute read budget (BR3.2). The first-look expectation uses SessionProcessing.photoPagesSeen instead (BR6.2)" }
      - { name: checkRunId, type: CheckRunId, required: false, constraints: "set when the checks step succeeds" }
      - { name: runPurpose, type: text, required: false, allowed: [first-look, full], constraints: "as answered by runChecks (Q1 A, BR3.5)" }
      - { name: findingsRevision, type: whole-number, required: false, min: 1, constraints: "the revision buildFindings opened, passed to buildReport (CN-19)" }
      - { name: ruleLibraryVersion, type: text, required: false, constraints: "the label of the snapshot this run used; equal to the session's pinned label (BR4.2)" }
      - { name: resumeCount, type: whole-number, required: true, default: 0, min: 0, max: 1, constraints: "automatic resumes after a lost lease (BR5.2)" }
      - { name: leaseHolder, type: text, required: false, constraints: "opaque worker instance ID while running; never a host name or address" }
      - { name: leaseToken, type: whole-number, required: true, default: 0, min: 0, constraints: "raised on every claim; a write carrying an older token is refused (BR5.3)" }
      - { name: leaseExpiresAt, type: instant, required: false, constraints: "renewed while the worker works (BR5.1)" }
      - { name: stopRequested, type: boolean, required: true, default: false, constraints: "set only by cancel (and so by session deletion); never written by a worker; the run stops after the call it is in (BR2.7, BR5.3)" }
      - { name: failureCode, type: text, required: false, allowed: [STEP_FAILED, STEP_TIMEOUT, JOB_TIMEOUT, INTERRUPTED, RULES_UNAVAILABLE, INTERNAL], constraints: "set on failed or timed-out; logged as a code, never shown as text; the family sees the failed step and Retry (BR3.9)" }
    relationships:
      - { to: SessionProcessing, cardinality: "many-to-1", direction: "outward" }
    constraints:
      - "At most one job of a session is queued or running at any time, and at most one is held (BR2.1, BR2.3)."
      - "A held job exists only while another job of the same session is queued or running: ending the job in front and queueing or cancelling the held one are one store step (BR2.3, BR2.8), and the lease check queues any held job left without one (BR5.2)."
      - "Every write that changes a session's set of jobs is conditional on SessionProcessing.revision (BR2.8); every worker write is conditional on the job's leaseToken and on the record existing (BR5.3)."
      - "A job in a finished state (completed, failed, timed-out, cancelled) never changes again (functional-spec.md section 6)."

  - name: StepStatus
    description: "Value object: the state of one of the five steps of a job, in the C1 Progress vocabulary."
    identifier: "jobId + step"
    attributes:
      - { name: step, type: text, required: true, allowed: [read, bill-model, checks, findings, report] }
      - { name: state, type: text, required: true, allowed: [pending, running, done, failed], default: pending, constraints: "a step before fromStep is done from the start (BR3.1)" }
      - { name: startedAt, type: instant, required: false }
      - { name: endedAt, type: instant, required: false, constraints: "with startedAt, gives the step duration metric (BR8.1)" }

  - name: SessionProcessing
    description: "The processing facts of one session that outlive a single job: the rule-library version its runs use, whether photo pages were seen, whether a first look or a full report has been made, and the revision that serialises changes to the session's jobs."
    identifier: "sessionId (SessionId)"
    attributes:
      - { name: sessionId, type: SessionId, required: true, unique: true, references: "Session (session-privacy)" }
      - { name: ruleLibraryVersion, type: text, required: false, constraints: "pinned by the first run to start its steps while it is unset (rules-access pinSnapshot; first writer wins) and used by every later run through snapshotAt (Q6 A, BR4.1, BR4.2)" }
      - { name: rulesFromFallback, type: boolean, required: true, default: false, constraints: "true when the first pin came from rules-access's one-hour fallback (CN-13)" }
      - { name: photoPagesSeen, type: boolean, required: true, default: false, constraints: "set when startJob from read or a read step sees a page with source image; never cleared; selects the 10-minute first-look expectation (BR2.2, BR6.2)" }
      - { name: revision, type: whole-number, required: true, default: 0, min: 0, constraints: "raised by every write that changes the session's set of jobs; such writes succeed only if it is unchanged (BR2.8)" }
      - { name: firstLookReadyAt, type: instant, required: false, constraints: "set when a run with purpose first-look or full completes its report step (BR3.6)" }
      - { name: reportReadyAt, type: instant, required: false, constraints: "set when a run with purpose full completes its report step (BR3.6)" }
      - { name: createdAt, type: instant, required: true }
    relationships:
      - { to: ProcessingJob, cardinality: "1-to-0..many", direction: "inward" }
    constraints:
      - "Created by the session's first accepted startJob; deleted with the session (BR9.1)."
      - "ruleLibraryVersion is written once, by a write conditional on it being unset, and never changed (BR4.1)."
      - "A worker never creates this record; worker writes to it succeed only while it exists (BR5.3)."
      - "The job progress shows is derived, not stored: the queued or running job, else the finished job with the latest queuedAt (BR6.1)."
```

### Not stored by this unit

- **Scheduled-job registrations.** The worker's list of `ScheduledJob`s (C6) lives in memory in the contracts `JobRunner`, built at worker start-up (BR7.1). It is not session data.
- **Queue gauges.** Queue length, oldest queued age, running count and step durations are computed from `ProcessingJob` records when the metrics are sent (BR8.1). They are not kept.
- **Anything from the steps.** Readings, the bill model, check outcomes, findings and report revisions belong to bill-analysis and findings-report. case-processing passes their IDs on (`checkRunId`, `findingsRevision`) and keeps nothing else of them.

## Summary

| Entity | What it is | Keyed by | Deleted |
|---|---|---|---|
| ProcessingJob | One run of the five steps: first run, follow-up or retry; its state, steps, lease and pinned label | session | with the session |
| StepStatus | The state and times of one step of a job | job | with its job |
| SessionProcessing | The session's pinned rule version, photo flag, first-look and report readiness, and the revision of its jobs | session | with the session |

`listSessionKeyedEntities` answers `ProcessingJob` and `SessionProcessing` (BR9.1). A session has one `SessionProcessing`, at most one queued or running job, at most one held follow-up, and any number of finished jobs until the session ends.

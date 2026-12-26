## Review

**Verdict:** READY
**Reviewer:** aidlc-architecture-reviewer-agent
**Date:** 2026-12-25T16:30:04Z
**Iteration:** 1

### Findings

| ID | Severity | Location | Finding | Required action | Status |
|---|---|---|---|---|---|
| R-01 | Major | units/case-processing/executor/steps/read.ts > readOne and readPages (`await Promise.all(recordings)`) | `recordReadResults` is the one awaited call to another unit that is not raced against any limit. Every result being recorded is awaited before the step can end, including after the read budget, the 15-minute limit, a cancel or a lost lease. Reproduced with all durations scaled by 1/1000 and a `recordReadResults` stub that never answers: after 4,000 ms (read budget 240 ms, job limit 900 ms) the job was still `running` and no original had been released. In a real worker the lease keeper goes on renewing, so the lease check never takes the job over. The job holds one of the two slots, the session answers `JOB_RUNNING` to start and Retry, and the originals stay held until the session is deleted or document-intake cleans up. This breaks BR3.8, BR3.3 and NFR1.5 ("races each call to another unit"), and `traceability.json` marks them OK. | Race `recordReadResults` against the job deadline (and the lost signal), treat a late answer as unrecorded so the release retries it, and add a test with a hung `recordReadResults`. | New |
| R-02 | Major | units/case-processing/operations/startJob.ts > `startJob` (`pagesFor` runs before the active-job check) | BR2.1 says a first start while a job is queued or running answers `JOB_RUNNING`. The code asks `pagesToProcess` first, and document-intake answers only pages of files still held (units/document-intake/reading/pages.ts, `heldSlots`). Once the read step has released the originals, a repeated `POST /processing` answers 422 "no document is ready to check" while the job is still running. Reproduced with an empty `pagesToProcess` and a running job: `VALIDATION_FAILED`, not `JOB_RUNNING`. A double press or a client retry therefore tells the family their documents are missing. The same ordering makes a repeated `/uploads/{fileId}/complete` or password unlock answer 422 from the CN-CP6 follow-up after that file was released. | Answer `JOB_RUNNING` for a first start with a queued or running job before asking for pages (keep the check inside the session step as well). Decide what a repeated follow-up for an already released file answers, and test both after release. | New |
| R-03 | Minor | units/case-processing/reading/readerScheduler.ts > `open` and `startBudgets` | A reading with no pages finishes only once it becomes the earliest reading job. Reproduced: an empty reading opened behind a 1.5 s reading finished after 1,502 ms with no reader busy. This happens to a resumed read step with every page answered, and to a follow-up whose file was already read and released by the run in front. Such a run waits behind other sessions' reading (up to 8 minutes), against NFR2.1's follow-up time. | Finish an empty reading at once in `open`, and add a test with another job reading. | New |
| R-04 | Minor | units/case-processing/executor/steps/read.ts > `readOne`; units/case-processing/release/releaseCoordinator.ts > `pagesOfRun` and `recordUnanswered`; units/case-processing/executor/jobRun.ts > `checkPoint`; units/case-processing/executor/jobExecutor.ts > `snapshotFor` | Failures at these boundaries leave no log line. A refused or late `recordReadResults` is dropped, and `recordUnanswered` then adds the page to `pagesAnswered` anyway. A failed `pagesToProcess` in a takeover returns an empty list, so no page is recorded before the files are released. A store read failure in `checkPoint` or `snapshotFor` stops the job silently. The construction rules say failures are surfaced or logged, and BR3.2 says no page is left without a recorded result. | Log each of these with its code only, and do not count a page as answered when its record call did not succeed, or state why that is accepted. | New |
| R-05 | Minor | contracts/standins/workerComposition.ts > `standInWorkerComposition`; contracts/standins/container.ts > `createCaseProcessing` | The app always builds the unit on the in-memory store, and nothing in the app builds the PostgreSQL store. The separate worker therefore cannot see any job the app queues outside the test harness, which plays the app side itself. The worker's composition also calls `getContainer()`, which starts a second, in-app worker with its own in-memory store inside the worker process. `code-summary.md` records only that the worker refuses `launch`, not that the app side of the two-process wiring is still to be built. | Add the app-side PostgreSQL wiring to the gaps carried to hosting, and let the worker composition build the other units without starting an in-app worker. | New |

### Validation Tool Results

| Tool | Result | Interpretation |
|---|---|---|
| `npx jest tests/unit/case-processing` | PASS: 35 suites, 603 tests | Matches the summary. No test covers R-01 to R-03. |
| `npx jest --config jest.db.config.ts --runInBand tests/db/case-processing` (scale 0.1, throwaway store, removed afterwards) | PASS: 12 suites, 105 tests | Matches the summary. It includes the four `it.failing` known gaps for NFR7.8. |
| `npm run typecheck`; `npx prettier --check .`; `npm run openapi:check` | PASS | Clean. |
| `npm run lint` | PASS: 0 errors, 2 warnings | Two unused variables in `releaseGate.test.ts`. |
| `npm run check:logic-digest` | `1a503e4a…e382649` | Matches the summary. |
| Source manifest against `git diff --name-only f47890e HEAD` (without `aidlc/`) | No missing paths | The two extra entries are removed stand-in tests. |
| Temporary scripts outside the repository | R-01, R-02 and R-03 reproduced | Stub units and synthetic data only. |

### Summary

No critical defect was found, and the fencing, session-step and deletion paths held up under inspection and the test runs. Two Major defects should be weighed at the gate: an unbounded `recordReadResults` call can leave a job running with its originals held, and a repeated start after release answers 422 instead of `JOB_RUNNING`. The disclosed NFR7.8 gap (another unit accepting a write after deletion) is still open for Build and Test.

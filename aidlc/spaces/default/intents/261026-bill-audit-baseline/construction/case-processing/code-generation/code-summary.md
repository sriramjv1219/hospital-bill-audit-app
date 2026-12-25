# Code Summary: case-processing (U5)

Code Generation for the whole unit, in four groups of the approved plan (Bolt 31; plan Q1 A):

- Group 1 (Steps 1 to 18), commit `151a240` (#23);
- Group 2 (Steps 19 to 32), commit `a650b39` (#24);
- Group 3 (Steps 33 to 44), commit `90d69cb` (#25);
- Group 4 (Steps 45 to 56), uncommitted on `feat/case-processing-g4`, waiting for the founder's review and commit.

Method: test-after, as the plan's Testing Contract says. Each layer was implemented first, then its tests were written and run. The unit has no screens of its own; the existing progress screen needed no change, so its frontend slot holds end-to-end route checks on the production build. Every bill, page, reading and marker in the tests is synthetic and made in code. No real bill was used anywhere, and no script in this unit ran against a real environment.

## What was built

### Group 1: contracts, model, stores, bootstrap and the database job

- **Contracts.**
  - CN-CP1 (`runChecks` answers its `purpose`), CN-CP3 (`pagesToProcess` items name their `source`), CN-CP5 (the case-processing log events, gauges, labels and alert events), CN-CP2 and CN-CP4 types.
  - The scheduled-job run lock `ScheduledRunLock` with an in-memory form, `JobRunner`'s optional `lock` and `ScheduledJob.run(signal?)` (TS-4); the interval bounds in `contracts/server/jobs/limits.ts`.
  - The processing settings and time scale in `contracts/server/config/processingConfig.ts` (TS-5).
  - `SessionProcessing` and `ProcessingRateCount` in the session-keyed registry.
- **Model** (`model/`): records, the job state machine, steps and start points, merging held follow-ups, retry starts, limits and the progress view.
- **Stores** (`store/`): the store port, the role grants, the in-memory store and the PostgreSQL store (`store/pg/`: pools with verified TLS, the operations and job clients, row mapping, the rate count), all run through one shared store suite.
- **Bootstrap and migration**: `infra/case-processing/bootstrap.sql`, `migrations/case-processing/0001_tables_roles_grants.sql` and `npm run case-processing:migrate` (CN-CP7).
- **Other units**: bill-analysis's `runChecks` answers the purpose it stores; document-intake answers each page's `source` and offers a released file's pages with no recorded result for re-upload (NFR8.4).
- **CI**: the case-processing database tests in the database job; ESLint boundaries for the unit (no other unit, no `pg` outside the store, no usage reporting).

### Group 2: operations, the job executor, reader scheduling and routes

- **C9 operations** (`operations/`): `startJob`, `retryJob`, `progress`, `isPreparing`, `cancel`, `deleteSessionData` and the route rate count.
- **Executor** (`executor/`): the five steps (read, bill model, checks, findings, report) with raced step limits, the 15-minute job limit, fencing and the job end.
- **Reading** (`reading/readerScheduler.ts`): six readers per worker shared earliest first, with the 4- or 8-minute read budget.
- **Release** (`release/releaseCoordinator.ts`): mark, record and release every file of the run once reading ends.
- **Telemetry** (`telemetry/`): closed-list value checks, job events and the once-per-session milestones.
- **In-app worker** (`worker/inAppWorker.ts`) for the `test`, `skeleton` and `reader-test` profiles, refused in `launch`.
- **Wiring**: the container wires the real unit as C9 in place of the stand-in; the three routes `POST /processing`, `POST /processing/retry` and `GET /progress` through the shared boundary; the change routes queue the follow-up on the server (CN-CP6).

### Group 3: the worker process and reliability

- **The separate worker** (`npm run case-processing:worker`, `worker/main.ts`): start-up refusals, the claimer, the lease keeper, the lease check with resume and the release tasks (R-13, R-14, R-15), the scheduled-job scheduler on the PostgreSQL run lock, the heartbeat rows, the queue and running gauges with the queue-age alert, the drain and the health check.
- **Composition**: `contracts/standins/workerComposition.ts` hands the worker the other units and every unit's scheduled jobs in the stand-in profiles; `launch` is refused until hosting is decided (OQ2).
- **Multi-process tests** (`tests/db/case-processing/processHarness.ts`, `workerChild.ts`, `unitChild.ts`): kills at each step, store outages, two lease checkers, start-first deploys, late writes from another process (NFR7.8).
- **ESLint**: the `cp_job` client is refused outside `worker/**`, including in `app/**` and `contracts/standins/**`.

### Group 4: observability, checks and closing

- **Call counts** (`telemetry/callCounts.ts`; NFR3.1, R-16 via Q4): per process, calls and bad calls (`INTERNAL`, `STORE_UNAVAILABLE`) of every C9 and C6 operation, sent as `case-processing.calls` and `case-processing.bad-calls` every 60 s, after a processing route's response once 60 s have passed (`contracts/server/routes/afterResponse.ts` over Next.js `after()`), and on `SIGTERM`.
- **Alerts** (`monitoring/alerts/case-processing.yml`, `scripts/case-processing/check-alerts.ts`): the thirteen alerts `a` to `m` of monitoring-design on the shared evaluator `scripts/lib/check-alerts.ts`, which gained additive rule forms (`percentile`, `share`, `count-any`, `sum-ratio`, `sum`, `below`, and a numeric `above` on `failedWhen`).
- **Nightly real-timing run** (`.github/workflows/case-processing-nightly.yml`; Q5): the database tests at time scale 1 on `main` every night, its own concurrency group, 90 minutes, a 30-minute Jest timeout, and one issue opened or commented on failure with `gh` and `GITHUB_TOKEN`. Not triggered. `.github/workflows/checks.yml` is unchanged in this group.
- **Release checks** (`scripts/case-processing/post-deploy-check.ts`, `start-first-deploy.ts`, `release-gate.ts`; R-15 via Q3; R-18): every check of cicd-pipeline sections 3 and 6, including "probe blocked: no approved reader in `launch`", which passes staging and blocks a production tag.
- **Recovery drill** (`scripts/case-processing/recovery-drill.ts`; NFR3.10): drop, bootstrap, migrate and a synthetic store round trip, timed against 2 hours; the yearly checklist is in the README.
- **Speed and capacity tests** (`jest.case-processing-perf.config.ts`, `tests/perf/case-processing/`): NFR1.3, NFR1.4, NFR1.6, NFR14.1, NFR14.2, NFR14.4 and NFR14.6 on the throwaway store with stub units.
- **Marker test** (`tests/unit/case-processing/marker/`, `tests/db/case-processing/marker.test.ts`; NFR8.1, NFR20.2).
- **Stand-in removed** (Step 54): `contracts/standins/caseProcessing.ts` and its two remaining test files are deleted; `STAND_INS` no longer lists case-processing; the tests moved onto the real unit in `tests/unit/case-processing/wiring/` and `tests/unit/document-intake/reading/billModelInputs.test.ts`.
- **Records**: change notes CN-CP1 to CN-CP12 in `inception/contract-design/contract-summary.md`, the full `traceability.json`, this summary and `source-manifest.json`.

## Decisions and deviations

### Carried from Groups 1 to 3

1. **Step 3 wording slip.** The plan's Step 3 refers to "Step 25" where Step 26 is meant (the container wiring). Built as Step 26; the plan is not edited.
2. **Group 1 coverage and the logic digest.** Group 1's unit-only line coverage was 75.36%, because the PostgreSQL store is reached only by the database tests; it was reported, not excluded. The logic digest changed once, in Step 15 (CN-CP1), so a real-bill release needs a new approved accuracy run.
3. **Group 2:**
   - `POST /processing` and `POST /processing/retry` answer an empty 202, as C1 states.
   - Until Group 3 the in-app worker woke on its queue with no lease keeper.
   - A cancelled step goes back to `pending`.
   - A called unit's failure ends the step `STEP_FAILED`; the under-50 s floor before `buildFindings` ends it `STEP_TIMEOUT`.
   - Release calls give up at 60 s.
   - Unreadable pages are not counted as failed pages.
   - The rule label is always recorded; one rules-access integration test was adapted to that.
   - The contracts tests were adapted to the real unit: retry is built, and 9 routes are still `notBuilt`.
   - The container reads the settings with `readCaseProcessingConfig(process.env, profile)`.
   - Line coverage at the end of Group 2: 84.66%.
4. **Group 3:**
   - The process harness runs the app-side operations in the Jest process and forks each worker as its own process.
   - The run-lock jitter and missed-run tests run in one process, with a fresh runner standing in for a restart.
   - "Past 15 minutes" is simulated by moving `started_at` back.
   - "Released once" is checked as exactly one `releaseOriginal` call per file when the kill falls outside the release, and at least one when it falls during the release (a repeated call changes nothing).
   - A test-only `LATE_WRITES_DI_WORKER_URL` is read only by `tests/db/case-processing/unitChild.ts`.
   - `eslint.config.mjs` refuses imports of the `cp_job` client from `app/**` and `contracts/standins/**`.
   - Line coverage at the end of Group 3: 88.7%.

### Group 4

5. **The nightly failure report runs in its own job.** GitHub grants permissions per job, not per step, so `issues: write` sits on a separate `report-failure` job that runs only when the test job failed on `main`; the test job keeps `contents: read`. This meets "issues: write for the failure step only" in the way GitHub allows.
6. **The shared alert evaluator gained additive forms.** Every existing rule and every other unit's alert test is unchanged and passes; each new condition still names a `source`, which the other units' tests read.
7. **Alert names.** Alerts `a` to `d` are the four existing alert events; `e` to `m` are rules named `alert.case-processing.no-worker`, `worker-missing`, `first-look-typed`, `first-look-photo`, `full-report`, `job-failures`, `queue-wait`, `follow-up-time` and `bad-calls-fast-burn`.
8. **Call counts.** A minute with no call sends neither gauge. The end-of-request flush runs only on the three processing routes (progress polling keeps it frequent); the other C9 callers are server-side and flushed by the timer. The `SIGTERM` flush is registered by the container in the app process, not under Jest. Outside a request scope (tests, scripts), `afterResponse` runs the task at once.
9. **Release checks are libraries with stub commands.** Their logic is complete and tested; each command-line entry exits 1 with a message until hosting gives it real targets. The test environment's alert check is not part of the post-deploy check, because the alerting service is not chosen.
10. **The recovery drill's synthetic check is a store round trip.** The probe to the first look needs a running app and worker, so it is checklist step 5, once hosting is decided. The drill script loads the job client; scripts are outside the ESLint rule that keeps that client in `worker/**`, and the script refuses to run without `--confirm-test-environment` or in `launch`.
11. **Speed and capacity figures are not meaningful yet.** They were run once at the 1/10 scale on the throwaway store with stub units on the builder's machine; real figures need the worker host (Build and Test).
12. **The R-16 speed check.** The second 60-page job may read up to 4 minutes after the first, because its read budget starts when it can have the six readers it needs (R-16). The check is `second read ≤ first read + 240 s`, not `≤ 240 s`.
13. **Ported stand-in tests follow the real unit.** A page image that is gone is recorded failed; a refused page result is counted failed (three pages), retried once and its file released, and no reason text is logged; a bill-model run needs a page to read; a record failure is `STORE_UNAVAILABLE`; a called unit's `SESSION_INVALID` stops the job without writing (new test); a start from checks is accepted.
14. **The process harness grew three test-only options**: a failure reason, extra fields on a read answer and the worker's `TMPDIR`.
15. **No packages changed in Group 4.**
16. **The logic digest is unchanged since Group 1.** `npm run check:logic-digest` is `1a503e4a59299074cc1f09187a15c9a98da21be6df63a25dd5e7b375fe382649`.

## Gaps for Build and Test

- The end-to-end "discard while reading" check may let the read finish before the discard arrives, so it does not always stop a job mid-read.
- The change routes' error lists in OpenAPI do not yet list the follow-up `startJob` codes they can answer.
- bill-analysis's reader pool has no recycle call, so a stuck reader is not replaced.
- NFR7.8 (`it.failing` in `tests/db/case-processing/lateWrites.test.ts`):
  - document-intake accepts a late `recordBillModelResults` after deletion and creates a checklist row;
  - document-intake answers `NOT_FOUND`, not `SESSION_INVALID`, to `recordReadResults` and `releaseOriginal` after deletion, though it writes nothing;
  - bill-analysis's and findings-report's in-memory stores do not see a deletion made in another process.
- Real speed and capacity figures (NFR1.1, NFR2.1, NFR14.1) on the chosen worker host.

## Open points for the founder

- **Scheduler jitter.** The scheduled-job scheduler's "up to 3 s" jitter holds only when its ticks are late.
- **Q2 release tries.** The "one release try before the 15-minute cut-off" is remembered per worker, so another worker may give a marked job one extra try.
- **The worker refuses `launch`** until hosting decides the other units' stores (OQ2).
- **The worker's temporary folder holds the `tsx` compile cache** (`tsx-<uid>`). The marker test shows no bill text reaches it, but NFR7.10's "no temporary files" holds only for the unit's own writes. A compiled worker build, or a cache folder outside `TMPDIR`, would remove it.
- **The 99.5% good-call SLO, paging, the dashboard and the weekly summary** need the alerting and logging service chosen with hosting; a short-lived app instance may lose its last partial minute of call counts (the hosting checklist).
- **For the founder at the gates** (plan row): the founder reviews, commits and opens the pull request; a real-bill release needs a new approved accuracy run (logic digest changed in Group 1); nothing is deployed until hosting is decided.
- **Gate items:** R-13 (Q2), R-15 (Q3), and the stage-validity drift on `contract-design` and `delivery-planning` (this group appended CN-CP1 to CN-CP12 to `contract-summary.md`).

## Checks (Group 4 working tree)

All run on 2026-12-25 with `nvm use` (Node v24.19.0) and `NEXT_TELEMETRY_DISABLED=1`, the throwaway PostgreSQL server started with `npm run test:db:up` and removed with `npm run test:db:down`.

| Check | Result |
|---|---|
| `npx jest tests/unit/case-processing/runner-smoke.test.ts`; database `runner-smoke.test.ts` | 1 passed; 1 passed |
| `npx jest tests/unit/case-processing` | 35 suites, 603 tests passed |
| The eleven component commands of `unit-test-instructions.md` | config and architecture 20; contracts 72; model 46; store 34; operations 65; executor, reading and release 90 (the `release` path also matches `release-gate`); routes 19; worker 150; telemetry and alerts 56; scenarios and marker 35; release-gate 26. All passed |
| Unit coverage command (`--collectCoverageFrom='units/case-processing/**/*.ts'`, 80% floor) | lines 88.93% (6,602 of 7,423), branches 89.17%, functions 86.22%; floor met |
| `APP_BUILD_PROFILE=test CASE_PROCESSING_TIME_SCALE=0.1 npx jest --config jest.db.config.ts --runInBand tests/db/case-processing`, with coverage of `store/pg/**` | 12 suites, 105 tests passed; `store/pg/**` lines 98.14% (1,162 of 1,184) |
| Real-timing database command (time scale 1, `--testTimeout=1800000`) | **Not run**, as instructed; it is the nightly workflow's job |
| `npx jest tests/unit/contracts`, `tests/unit/bill-analysis`, `tests/unit/document-intake` | 740, 696 and 737 passed |
| `npx jest --config jest.db.config.ts --runInBand tests/db/document-intake` | 43 passed; 3 suites (15 tests) skipped because they need the S3 test container (`npm run test:s3:up`), which this pass did not start |
| `npx playwright test tests/e2e/case-processing --list`, then the run | 10 listed; 10 passed (phone and desktop) |
| `npx playwright test tests/e2e/skeleton` | 16 passed |
| Speed and capacity (`jest.case-processing-perf.config.ts`, scale 1/10) | 7 passed; figures below |
| `npx tsx scripts/case-processing/check-alerts.ts` | definitions valid: a to m |
| `npx eslint` on the unit's paths | clean |
| `npm run typecheck`, `npm run lint`, `npx prettier --check .` | clean |
| `npm run openapi:check` | OpenAPI documents match the schemas |
| `npm run check:logic-digest` | `1a503e4a59299074cc1f09187a15c9a98da21be6df63a25dd5e7b375fe382649`, unchanged since Group 1 |
| `npx jest` (whole suite) | 381 suites; 6,101 passed, 1 skipped (the existing rules-access timing test) |

Speed and capacity figures (unscaled milliseconds from a 1/10-scale run on the builder's machine, stub units). **They are not meaningful until the worker host is chosen.**

| Test | Figure |
|---|---|
| NFR14.1, two workers, 12 families | first look p90: typed 132,100, photo 155,730; full report p90 167,500; queue wait p90 4,570; follow-up from checks p90 15,800 |
| NFR14.2, one worker, a third of the load | queue wait p90 3,890 (12 claims) |
| NFR1.3 | store time p95 90 ms; claim notice p95 247 ms real against the 500 ms scaled claim look |
| NFR1.6, four large bills on one worker | read steps 221,110; 442,110; 110,710; 336,260 |
| NFR1.4, operation p95 (ms) | startJob 6, progress 2, isPreparing 2, cancel 5, retryJob 3, deleteSessionData 8 |
| NFR14.4 stress | 20 of 20 jobs completed; 1 queue-age alert |
| NFR14.6 | 500 changes, 500 writes, 0 second tries |

## Records

- `traceability.json` holds one final row for each of 136 IDs: US3.9, US6.7, FR7.3, 24 acceptance criteria (the unit's US3.9 and US6.7 and its parts of US3.5, US7.3 and US7.5), the 36 rules BR1.1 to BR9.1, 52 NFRs, TS-1 to TS-9 and change notes CN-CP1 to CN-CP12: 119 OK, 3 PARTIAL (NFR1.1, NFR2.1, NFR14.1: real timing on the worker host), 1 GAP (NFR7.8), 3 DEFERRED (NFR7.10, NFR9.1, NFR18.5: hosting settings) and 10 N/A (other units' criteria). Every scenario S1 to S32 has a test. The group rows are kept as written, except Group 2's NFR1.5 row, which now states NFR1.5 as built (R-13) and supersedes the NFR1.5 row of `nfr-design/traceability.json`; a `superseded` entry records this. Every target and test path it names exists.
- `source-manifest.json` lists the 181 application paths created, modified or deleted across the four groups (150 created, 28 modified, 3 deleted: `contracts/standins/caseProcessing.ts`, `tests/unit/contracts/standins/caseProcessingBillModel.test.ts` and `tests/unit/contracts/standins/caseProcessingReadResults.test.ts`), from `git diff --name-status f47890e` and the untracked files of this pass. It leaves out the `aidlc/` records and an untracked `.claude/launch.json` that this build did not write.

# Code Generation Plan — case-processing (U5), Bolt 31

This plan builds case-processing: the background job that takes a family's session through reading, the bill model, the checks, the findings and the report, and the long-lived worker in which every unit's scheduled jobs run. It replaces the in-memory stand-in `contracts/standins/caseProcessing.ts` (Bolt 31 in `inception/delivery-planning/bolt-plan.md`; US3.9 and US6.7). It also makes the small changes in contracts, bill-analysis, document-intake and the family route table that the designs named (change notes CN-CP1 to CN-CP7 and the NFR Design change notes).

It is built in four groups, one pass each. Each group ends with a founder review stop, a founder commit and a pull request (Q1):
- **Group 1, foundations (Steps 1 to 18):** the unit skeleton, the contract changes, the settings module with the test time scale, the pure model, the store port with its in-memory store, the bootstrap and first migration, the PostgreSQL store, the two cross-unit field changes (CN-CP1, CN-CP3) and the database job step.
- **Group 2, operations, steps and routes (Steps 19 to 32):** the operations (start, follow-up merge, retry, cancel, progress, isPreparing, deletion), the job executor with its step limits, the reader scheduler, the release order, the in-app worker that replaces the stand-in in the container, the three routes with their rate counts, the follow-up calls in the built change routes, and the end-to-end checks.
- **Group 3, the worker process and reliability (Steps 33 to 44):** the claimer, lease keeper, lease checker with its release task, the scheduled-job run lock, heartbeat, gauges, drain, the worker entry point that takes over every unit's scheduled jobs, and the multi-process tests.
- **Group 4, observability, checks and closing (Steps 45 to 56):** call counts, the alert definitions and their tests, the CI changes (database step and nightly job), the post-deploy and release-gate checks, the speed and capacity tests, the marker test, removal of the stand-in, and the closing records.

Within each group the steps follow the Testing Contract: implement a layer, then write and run its tests. Synthetic data only, everywhere. No real bill is placed anywhere, in any environment, by any step.

## Sources

- Stage rules: `.claude/aidlc-common/stages/construction/code-generation.md` (Steps 1 to 3).
- Functional design: `construction/case-processing/functional-design/`: `functional-spec.md` (W1 to W12, the state machine in section 6, step limits and the read-step outcome table in section 7, scenarios S1 to S32 in section 8, errors in section 9, change notes CN-CP1 to CN-CP6 in section 10), `rules.md` (BR1.1 to BR9.1), `entities.md` (`ProcessingJob`, `StepStatus`, `SessionProcessing`), `reviews/`.
- NFR requirements: `construction/case-processing/nfr-requirements/` (NFR1.1 to NFR21.1, TS-1 to TS-9 in `tech-stack-decisions.md`).
- NFR design: `construction/case-processing/nfr-design/`: `security-design.md` (sections 1 to 9: roles and grants, route boundary and rate count, the session lock and closed-session marker, fencing, release order, deletion, no bill content, other controls, threats; the frozen-wording, R-20 and additions lists), `performance-design.md` (claim SQL, indexes, reader sharing, pools, step limits), `reliability-design.md` (leases, drain, `ScheduledRunLock`, run-lock SQL), `scalability-design.md`, `observability-design.md` (events, milestones, heartbeat, alerts, closed lists), `logical-components.md`, `reviews/review-02.md` (Minors R-13 to R-16, settled in Infrastructure Design).
- Infrastructure design: `construction/case-processing/infrastructure-design/`: `infrastructure-specification.md` (deployment table, record store settings, worker host settings, worker settings, the test time scale, corrections R-13 to R-16, shared infrastructure, hosting checklist, changes and additions), `monitoring-design.md` (metrics, thirteen alerts, SLIs and SLOs, logs, dashboard, weekly summary), `cicd-pipeline.md` (stages 1 to 10b, the code tests, the database step, the nightly job, release gate, migrations, secrets, deployment, rollback, carried points), `infrastructure-design-questions.md` (Q1 to Q4, all A), `reviews/review-01.md` and `review-02.md` (Minors R-09, R-11, R-13 to R-18 open).
- Inception: `inception/user-stories/stories.md` (US3.9 with AC3.9.1 to AC3.9.4; US6.7 with AC6.7.1 to AC6.7.4; this unit's part of US3.5, US7.3 and US7.5), `inception/units-generation/unit-of-work.md` (U5), `unit-of-work-story-map.md`, `inception/requirements-analysis/requirements.md` (FR2.3, FR3.3, FR4.11, FR5.8, FR7.3, FR8.17, FR10.5, NFR1, NFR2, NFR6, NFR18), `inception/contract-design/contract-summary.md` (C1, C6, C8 to C11, C13, D-CD2, D-CD5, D-CD8, D-CD9, D-CD13, D-CD15, the time-limit table, CN-49), `inception/delivery-planning/bolt-plan.md` (Bolt 31), `inception/domain-design/components.md` (CaseProcessing).
- Precedent: `construction/document-intake/code-generation/` and `construction/internal-ui/code-generation/` (plans, unit-test instructions, questions).
- Next.js 16 guides, read before planning and read again before each route step (`team.md`): `node_modules/next/dist/docs/01-app/01-getting-started/15-route-handlers.md`, `01-app/01-getting-started/08-caching.md`, `01-app/03-api-reference/03-file-conventions/route.md`, `01-app/03-api-reference/03-file-conventions/instrumentation.md`, `01-app/03-api-reference/04-functions/after.md`, `01-app/03-api-reference/04-functions/connection.md`.
- Built code read for this plan:
  - contracts: `contracts/types/interfaces/units.ts` (`CaseProcessing` C9, `DocumentIntake` C8, `BillAnalysis` C10, `FindingsReport` C11, `RulesAccess` C13), `contracts/types/interfaces/c6.ts` (`SessionDataOwner`, `ScheduledJob`), `contracts/server/schemas/operations.ts` (`StartJobInput`, `ScheduledJobInput`), `contracts/server/schemas/shapes.ts` (`Progress`), `contracts/server/jobs/scheduledJobs.ts` (`JobRunner`), `contracts/server/jobs/jobDriver.ts`, `contracts/server/registry/sessionKeyed.ts`, `contracts/server/registry/standIns.ts`, `contracts/server/log/logger.ts`, `events.ts`, `alerts.ts`, `contracts/server/errors/registry.ts`, `result.ts`, `contracts/server/routes/boundary.ts`, `origin.ts`, `contracts/server/store/migrate.ts`, `contracts/server/guard/lateWriteGuard.ts`, `contracts/server/config/runtimeConfig.ts` (`BUILD_PROFILES`, `ADAPTER_ALLOW_LIST`), `contracts/standins/caseProcessing.ts`, `container.ts`, `devJobDriver.ts`, `familyApi.ts` (`startProcessing`, the `/processing/retry` `notBuilt` entry, the change routes), `sessionPrivacy.ts`, `operation.ts`;
  - units: `units/document-intake/` (`index.ts`, `config.ts`, `store/pg/pool.ts`, `store/migrate.ts`, `reading/`, `deletion/release.ts`, `jobs/sweep.ts`, `README.md`), `units/bill-analysis/checks/runner.ts` (`purposeOf`), `units/bill-analysis/index.ts`;
  - tooling: `infra/document-intake/roles.sql`, `migrations/document-intake/`, `instrumentation.ts`, `jest.config.ts`, `jest.db.config.ts`, `playwright.config.ts`, `package.json` scripts (`test:db`, `test:db:up`, `*:migrate`), `scripts/lib/logic-digest.mjs` (`LOGIC_PATHS` includes `units/bill-analysis/checks`), `scripts/lib/check-alerts.ts`, `monitoring/alerts/document-intake.yml`, `.github/workflows/checks.yml` (jobs, path filters, the `database` job, the nightly schedule, the one concurrency group), `.github/workflows/internal-ui-header-check.yml`, `tests/db/document-intake/diDbHarness.ts`, `tests/unit/contracts/standins/caseProcessing*.test.ts`, `tests/e2e/skeleton/journey.spec.ts`.

## Testing Contract

```json
{
  "version": 1,
  "methodology": "test-after",
  "source": "team",
  "ordering": "For every testable layer, we implement the code first, then write and run that layer's tests, and the Bolt cannot merge until they pass.",
  "scope": "enterprise",
  "test_strategy": "comprehensive",
  "project_type": "brownfield",
  "applicable_notes": [
    {
      "layer": "org",
      "text": "We treat tests as a first-class deliverable in every Bolt. The specific\nmethodology (TDD, BDD, ATDD, or classic test-after) is affirmed at\npractices-discovery and recorded in `team.md` under this heading with explicit\n`Methodology` and `Ordering` fields; Code Generation resolves those fields\nindependently from coverage, tooling, and scope notes.\n\nWhen no posture has been affirmed, our default per scope is:\n- **Methodology**: test-after\n- **Ordering**: implement each applicable testable layer, then write and run\n  that layer's tests.\n- `mvp`, `enterprise`, `feature`, `infra`, `classic` add an 80% line-coverage\n  floor and CI execution before merge.\n- `bugfix`, `security-patch` add a targeted regression for the specific\n  bug/vulnerability and require the existing suite to remain green.\n- `express` uses the Minimal strategy: requirement-driven unit tests (one per\n  requirement, with a happy-path floor per component); existing tests remain\n  green.\n- `poc`, `refactor`, `workshop` add no extra new-test floor and require the\n  existing suite to remain green.\n\nThe active `Test Strategy` still applies in every scope and determines test\nvolume/types. Scope floors are additive; they never reduce or replace the\nselected strategy.\n\nBuild and Test verifies defined coverage floors and affirmed quality targets;\nthey may not be weakened to make a step pass.\n\nAffirm a stricter posture in `team.md` if the team commits to one."
    },
    {
      "layer": "team",
      "text": "- **Methodology**: test-after\n- **Ordering**: For every testable layer, we implement the code first, then write and run that layer's tests, and the Bolt cannot merge until they pass.\n- Tests are a first-class deliverable in every Bolt. Test Strategy is Comprehensive.\n- Coverage floor: at least 80% of lines covered overall, measured on application source. The automatic checks run the tests before every merge. We never lower the floor or skip a check to get a step through.\n- Tools: Jest (configured through `next/jest`) for unit and component tests; Playwright for end-to-end tests.\n- `async` Server Components cannot be unit-tested with Jest, so they are covered by end-to-end tests.\n- Tests, fixtures, logs, screenshots and git never contain real bills. The code test suite uses made-up (synthetic) bills only.\n- Tests confirm that the original uploaded file is deleted once it has been read, including when reading fails, and that no copy is left in temporary folders, logs or error reports.\n- Accuracy is checked separately from the code test suite, against the Labelled Test Set. Targets: at least 95% of lines read correctly on digital PDFs and at least 90% on good photos; at least 90% of \"Likely error\" findings and at least 75% of \"Worth asking\" findings correct.\n- The accuracy check runs before a check goes live and on every change to prompts, models or rules, not on every merge. Real bills in the test set are kept outside git and out of the AI assistant's reach, and accuracy runs happen only on services that have passed the data-processor check.\n- Speed and capacity get a basic timing and load test in Build and Test, against a test environment with made-up bills (first insight, full report, availability and 10x pilot volume, at a basic level)."
    }
  ],
  "obligations": {
    "strategy": "comprehensive",
    "strategy_volume": [
      "Ten to fifteen tests per component.",
      "Unit, integration, and E2E tests.",
      "Add performance and security tests when NFRs demand them."
    ],
    "scope_floor": [
      "Meet an 80% line-coverage floor.",
      "Run the selected tests in CI before merge."
    ],
    "combination_rule": "Apply every selected-strategy obligation and every scope-floor obligation; neither replaces the other, and a targeted scope regression may add the narrowest necessary test type beyond the strategy default."
  },
  "plan_profile": {
    "methodology": "test-after",
    "runner_step": "Verify the existing test runner/configuration and record the exact unit-scoped command.",
    "runner_ready_before_first_test": true,
    "testable_layers": [
      "Data model / database behavior",
      "Repository / data access",
      "Business logic",
      "API / endpoint",
      "Frontend behavior"
    ],
    "steps": [
      "Project structure and production configuration skeleton.",
      "Verify the existing test runner/configuration and record the exact unit-scoped command.",
      "Data model / database behavior - implement.",
      "Data model / database behavior - write and run its tests after implementation.",
      "Repository / data access - implement.",
      "Repository / data access - write and run its tests after implementation.",
      "Business logic - implement.",
      "Business logic - write and run its tests after implementation.",
      "API / endpoint - implement.",
      "API / endpoint - write and run its tests after implementation.",
      "Frontend behavior - implement.",
      "Frontend behavior - write and run its tests after implementation.",
      "Environment/build configuration.",
      "Documentation and traceability."
    ]
  },
  "input_sha256": "sha256:3045cf4a1f888cfd3faef5dee951bdc95fb2436abee214ce7d53e2e7c5558708",
  "contract_sha256": "sha256:75ee7a36d3a8c93a16a076f64b2e68f01b209e5ceff703a4a5b7172bbc2df9d2"
}
```

How the contract maps onto this unit: the "data model / database" layer is the pure model, the bootstrap, the migration and the roles (Steps 7, 8, 11, 12); "repository / data access" is the store port, the in-memory store and the PostgreSQL store with its run lock and heartbeat statements (Steps 9, 10, 13, 14, 35); "business logic" is the operations, the job executor, the reader scheduler, the release coordinator, the lease keeper and checker, the scheduler, the drain and the worker start-up (Steps 19 to 26, 33 to 40); "API / endpoint" is the three C1 routes and the follow-up calls in the built change routes (Steps 27, 28); "frontend behaviour" is the existing progress screen driven through the real unit in the end-to-end checks (Steps 29, 30). case-processing adds no new screen: the progress, retry and "Add a document" screens belong to family-ui (U8). Each layer is implemented first, then its tests are written and run, in the step right after it.

## Story and requirement traceability

| Story, criterion or requirement | Steps |
|---|---|
| US3.9: AC3.9.1 (progress updates without a reload) | 19, 20, 27, 29 |
| AC3.9.2 (cancel; nothing stored afterwards) | 19, 21, 24, 29, 41 |
| AC3.9.3 (failed step keeps parts, retry offered, original still deleted) | 19, 21, 23, 24, 27 |
| AC3.9.4 (arrival order, no priority) | 7, 9, 13, 33, 34, 41 |
| US6.7: AC6.7.1 (added document gives an updated report) | 19, 21, 27, 29 |
| AC6.7.2 (cannot add after the session ended) | 19, 20 |
| AC6.7.3 (corrections and marks kept on regeneration) | 21, 24 (the steps re-run from the start the change needs; bill-analysis and findings-report keep the marks) |
| AC6.7.4 (change notice names a removed "Will ask" finding) | Not this unit: findings-report builds the notice; this unit calls `buildReport` with the revision (21) |
| US3.5 (re-run after a fix), US7.3 (discard), US7.5 (release after reading) | 19, 21, 23, 27 |
| FR2.3, FR3.3, FR4.11, FR5.8, FR7.3, FR8.17, FR10.5 | 19, 21, 23, 27 |
| BR1.1 to BR1.3 | 3, 7, 19, 20 |
| BR2.1 to BR2.9 | 7, 8, 9, 10, 13, 19, 20, 33 |
| BR3.1 to BR3.10 | 7, 21, 22, 23, 24 |
| BR4.1, BR4.2 | 13, 21, 24 |
| BR5.1 to BR5.3 | 13, 33, 34, 36, 39, 41 |
| BR6.1 to BR6.3 | 7, 8, 19, 20 |
| BR7.1 to BR7.3 | 4, 26, 37, 38, 39 |
| BR8.1, BR8.2 | 3, 25, 37, 45, 47 |
| BR9.1 | 3, 13, 19, 20 |
| S1 to S32 | 8, 10, 20, 24, 34, 39, 41, with the index of Step 31 (one named test each; the list is in `unit-test-instructions.md`) |
| NFR1.1 to NFR1.6, NFR2.1 | 5, 21, 22, 24, 52 |
| NFR3.1 to NFR3.11 | 4, 13, 33 to 41, 49, 51 |
| NFR6.1 | 13, 21 |
| NFR7.1 to NFR7.10 | 1, 11, 12, 13, 14, 27, 28, 38, 42, 43 |
| NFR8.1 to NFR8.5 | 3, 15, 19, 23, 24, 36, 53 |
| NFR9.1, NFR10.1, NFR19.1 | 1, 25, 49 |
| NFR13.1 | 27, 28 |
| NFR14.1 to NFR14.6 | 13, 14, 33, 41, 52 |
| NFR18.1 to NFR18.5 | 3, 25, 37, 45 to 48 |
| NFR20.1, NFR20.2, NFR21.1 | every test step; 1 (no usage reporting); 53 (marker test) |
| TS-1 to TS-9 | 1, 4, 5, 9, 11, 13, 33 to 38 |

## Ground rules for every step

- **Node and npm.** Run `nvm use` first (Node v24.19.0 from `.nvmrc`). Use `npm ci` and the committed lockfile. Every command runs with `NEXT_TELEMETRY_DISABLED=1`.
- **Next.js 16.** Read the bundled guides listed in Sources before writing or changing a route or `instrumentation.ts`. `cacheComponents` is on. Every route here reads the session cookie before anything else, so it is never prerendered; every answer is `Cache-Control: no-store`. `params` is a Promise.
- **Routes.** The three routes stay REST route handlers declared in the C1 route table `contracts/standins/familyApi.ts`, with their OpenAPI entries. No Server Actions. Both `POST` routes pass the contracts boundary with `changesState`, so the Origin check (D-CD8) runs; every route resolves the session first and answers `no-store`. Route files under `app/api/` hold no logic.
- **Unit boundaries.**
  - `units/case-processing/**` imports only `contracts/**`. Other units arrive through the contracts interfaces (`DocumentIntake`, `BillAnalysis`, `FindingsReport`, `RulesAccess`, `ScheduledJob`) injected by the container or the worker entry point.
  - The `cp_job` client is built only in `units/case-processing/store/pg/jobClient.ts`, imported only from `units/case-processing/worker/**`; the app's bundle never imports `worker/main.ts` (cicd stage 3).
  - The scheduled-job run lock is reached through the contracts interface `ScheduledRunLock` (Step 4), so no unit depends on case-processing.
- **Synthetic data only.** Every bill, page and reading the tests use comes from the existing synthetic fixtures and the recorded-output reader, with the synthetic notice. No real bill is placed in the repository, CI, a developer machine, staging or production.
- **No bill data in shared caches.** No `use cache`, no prerendered bill data, no module-level cache of page content. Check outcomes and page images stay in one job's memory and are dropped when it ends.
- **Dependencies.** None added: `pg`, `zod`, `pino` and `fast-check` are already installed. Free and open-source only. If a step finds it needs a new package, it stops and asks.
- **Secrets and environment names.** Read only through `units/case-processing/config.ts`; values come from the environment only, never from a file in the repository:
  - `CASE_PROCESSING_PROCESS` (`app` or `worker`);
  - `CASE_PROCESSING_OPERATIONS_DATABASE_URL` (app and worker), `CASE_PROCESSING_JOB_DATABASE_URL` (worker only), `CASE_PROCESSING_MIGRATION_DATABASE_URL` (migration step only);
  - `CASE_PROCESSING_WORKER_COUNT` (configured worker count), `CASE_PROCESSING_RELEASE` (release tag written to the heartbeat row), `CASE_PROCESSING_DRAIN_SECONDS`, `CASE_PROCESSING_MAX_CONCURRENT_JOBS`, `CASE_PROCESSING_QUEUE_AGE_ALERT_SECONDS`, `CASE_PROCESSING_TIME_SCALE` (honoured only in the `test` profile), `CASE_PROCESSING_HEALTH_PORT` (optional).

  Start-up refuses a credential the process does not need: the app holds only `cp_operations`; the worker holds `cp_operations` and `cp_job`; any running process refuses the migration credential (cicd section 5).
- **Random IDs** come only from `contracts/server/ids/newId.ts`; `JobId` already exists.
- **Logs.** Only events and fields on the contracts logger's lists. No session ID, file ID, page ID, page content or a called unit's `reason` text; `jobId` only on job events; gauges carry no ID.
- **SQL durations** are passed as parameters (`make_interval(secs => $n)`), never as literals, so the test time scale reaches the store (infrastructure specification, "Test time scale").
- **Quality bars.** Never lower a target, skip a test, widen a limit or exclude a file from coverage to make a step pass. A failing check stops the step.
- **Digest paths.** `scripts/lib/logic-digest.mjs` `LOGIC_PATHS` is not edited. Step 15 changes `units/bill-analysis/checks` (CN-CP1), so `npm run check:logic-digest` changes once; its new value is recorded in `code-summary.md` and means a new approved accuracy run before a real-bill release (`team.md` Testing Posture).
- **No commits, pushes or branches by the developer agent.** The founder commits at each group's stop (Q1). Each cross-unit change and every consumer of it land in the same commit (D-CD4).

## Target layout

```text
units/case-processing/
  index.ts                 createCaseProcessing (C9 facade + C6 SessionDataOwner)
  boundary.ts              import guard
  config.ts                environment names, process kind, credential refusal
  model/                   states, transitions, steps, merge (BR2.3), retry start (BR2.9), tooLong (BR6.2),
                           shown job (BR6.1), read budget, limits (pure)
  store/
    store.ts               ProcessingStore port and transaction types
    inMemoryStore.ts       for test, skeleton and reader-test profiles
    migrate.ts             migration plan for migrations/case-processing/
    pg/                    pool.ts, operationsClient.ts, jobClient.ts, pgStore.ts, runLock.ts,
                           heartbeat.ts, rateCount.ts
  operations/              startJob, retryJob, progress, isPreparing, cancel, deleteSessionData, rateCount
  executor/                jobExecutor.ts, deadline.ts, steps/ (read, billModel, checks, findingsReport)
  reading/readerScheduler.ts
  release/                 releaseCoordinator.ts, releaseTask.ts
  worker/                  main.ts, inAppWorker.ts, claimer.ts, leaseKeeper.ts, leaseChecker.ts,
                           scheduledJobScheduler.ts, heartbeat.ts, gauges.ts, drain.ts, startup.ts,
                           healthCheck.ts, registrations.ts
  telemetry/               events.ts, milestones.ts, callCounts.ts
  README.md
infra/case-processing/bootstrap.sql   schema, cp_owner, cp_migrate (R-09)
migrations/case-processing/           0001_tables_roles_grants.sql
monitoring/alerts/case-processing.yml
scripts/case-processing/              migrate.ts, check-alerts.ts, post-deploy-check.ts, release-gate.ts,
                                      start-first-deploy.ts, recovery-drill.ts
contracts/server/config/processingConfig.ts   worker settings, ranges, time scale (TS-5)
contracts/server/jobs/                ScheduledRunLock, JobRunner lock option, run(signal?)
tests/unit/case-processing/           runner-smoke, config, contracts, model, store, operations, executor,
                                      reading, release, worker, routes, telemetry, alerts, architecture,
                                      scenarios, marker, release-gate
tests/db/case-processing/             cpDbHarness.ts, processHarness.ts, migrations, roles, store, claim,
                                      fencing, lock, runLock, leaseChecker, multiProcess, sizes
tests/perf/case-processing/           timing, load, stress (Build and Test)
tests/e2e/case-processing/            bolt31.spec.ts
.github/workflows/case-processing-nightly.yml
```

## Carried points and decisions

| ID | Decision or carried point | Where it is applied |
|---|---|---|
| Q1 (Recommended, founder instruction 2026-12-24) | One plan and one approval, built in four groups, each ending in a founder review, a founder commit and a pull request | Group end Steps 18, 32, 44, 56 |
| Infrastructure Design R-13 to R-16 corrections (Q1 A of Infrastructure Design) | R-13 NFR1.5 as built (raced calls, 15 minutes from `startedAt`); R-14 the marker path with `stopRequested` ends `cancelled` with no document-intake call; R-15 the release task (at most two per worker, 60 s limit) so the lease check never waits; R-16 a reader is free only when its call settles, and the budget starts when the job can have every reader it needs | Steps 21, 22, 36, 55 (traceability) |
| CN-CP1 | `runChecks` answer adds `purpose` (`first-look` or `full`) from `purposeOf`; the logic digest changes once | Steps 3, 15, 16 |
| CN-CP2, CN-CP4 | Held follow-ups instead of `JOB_RUNNING` for changes; the documented errors of `startJob`, `retryJob`, `POST /processing`, `POST /processing/retry`, plus `429 RATE_LIMITED` on the three routes | Steps 3, 19, 27 |
| CN-CP3 | `pagesToProcess` items add `source` (`pdf` or `image`) | Steps 3, 15 |
| CN-CP5 (extended) | Log events `job.queued`, `job.claimed`, `job.resumed`, `job.timed-out`, `job.failed`, `job.first-look`, `job.report-ready`; gauges `case-processing.queue`, `.running`, `.workers`, `.calls`, `.bad-calls`; fields `billKind`, `jobKind`, `fromStep`, `reasonCode` values; four alert events; `case-processing` joins `LOG_VALUE_UNITS` | Steps 3, 25, 45 |
| CN-CP6 (extended) | The built change routes call `startJob` on the server after the change succeeded, once processing has started: upload complete and password unlock (from `read` with that file), remove file (from `bill-model`), bill stage and document type (from `bill-model`). `PUT /case` and `PATCH /lines/{lineId}` are still `notBuilt`; family-ui adds the call when it builds them (functional-spec assumptions; Q8) | Step 27 |
| CN-CP7 | case-processing's schema on document-intake's server; the bootstrap creates `case_processing`, `cp_owner` and `cp_migrate`; document-intake's "no other unit's role" row becomes "each unit's roles have rights only on its own schema"; the server connection limit is at least 100 | Steps 11, 55 (change note entered; document-intake's frozen design files are not edited) |
| NFR Design change notes | `ScheduledRunLock`, `JobRunner`'s optional `lock`, `ScheduledJob.run(signal?)` (TS-4); the registry entries `SessionProcessing` and `ProcessingRateCount` (NFR8.2); the new fields `releaseMarker`, `recordedEnd`, `requeuedAt`, `idleSince`, `idleMs`; the heartbeat fields `release`, `startedAt`, `registeredAt` | Steps 3, 4, 11 |
| NFR8.4 need on document-intake | Its re-upload prompt offers every page of a released file that has no recorded result | Steps 15, 16 |
| Infrastructure Design review-02 R-09 (applied directly) | The migrations create the tables, `cp_operations`, `cp_job` and their grants; the bootstrap (`infra/case-processing/bootstrap.sql`) creates the schema, `cp_owner` and `cp_migrate`. The database harness runs the bootstrap under the throwaway server's admin login before the migrations; the recovery drill script runs it again after dropping the schema | Steps 11, 12, 51 |
| R-11 (applied directly) | The reader-scheduling test uses the corrected rule: a job's budget starts only when it can have six readers, or its unread pages if fewer | Step 24 |
| R-13 (Q2, Recommended) | Every job with the release marker gets at least one release-task try before the 15-minute cut-off applies; while both release tasks are busy the lease check does not take over a marked job and leaves it for the next check; the `timed-out` case is tested. Listed for the founder at the gate, because it touches the deletion of originals | Steps 36, 39, 41 |
| R-14 (applied directly) | The `buildFindings` floor is scaled with the rest: 50 s, 5 s at 1/10 | Steps 5, 6, 24 |
| R-15 (Q3, Recommended) | While `ADAPTER_ALLOW_LIST.launch` is empty, the post-deploy probe check reports "probe blocked: no approved reader in `launch`" and does not fail a staging deploy; every other post-deploy check still runs. The production release gate refuses a tag while the list is empty. A reader on the `launch` list is a precondition for the first production deploy | Steps 49, 50 |
| R-16 (Q4, Recommended) | Call counts are kept per process and flushed every 60 s, at the end of a request through `after()` when 60 s have passed since the last flush, and on `SIGTERM`; the hosting checklist note says a short-lived instance's last partial minute can be lost and the fast-burn alert's 200-call floor allows for it | Steps 45, 46 |
| R-17 (Q5, Recommended) | The nightly real-timing tests run in their own workflow `.github/workflows/case-processing-nightly.yml` with its own concurrency group and no `cancel-in-progress`; on failure a step opens or updates one issue with the runner's `gh` command and `GITHUB_TOKEN`, under `permissions: issues: write` for that job only; the job sets Jest's test timeout to 30 minutes for those files only | Step 48 |
| R-18 (applied directly) | The post-deploy check tries a plain connection (`sslmode=disable`) and expects it refused; the migration grants `cp_operations` select on `worker_heartbeat` and `scheduled_job_run` | Steps 11, 49 |
| For the founder at the gates (not acted on here) | Functional Design and NFR Requirements open items settled in the NFR Design. NFR Design: the frozen-wording changes (NFR1.6 admission rule replaced; NFR1.5, BR3.2 and W4 step 2 read budget start; NFR3.4; NFR3.11; NFR3.2, NFR18.1 and NFR18.3 timings; Q3 A's "two renewals" corrected to one), the R-20 replaced points, the additions lists, and the worst cases (two 60-page photographed bills on one worker time out the second job; two typed ones give an 8-minute first look). Infrastructure Design: the drain fallback of 50 s, the release task, the R-16 budget start, the heartbeat fields, the new events and alerts, the paid parts, and R-13 above. Stage validity: contract-design and delivery-planning have drifted | Listed in `code-summary.md` for the gate |
| internal-ui code review R-01 to R-09 | Fixed at the start of Build and Test, not here | Not this plan |

## Steps

### Group 1 — Foundations: contracts, model and stores. Stop for your review after Step 18.

#### Structure and runner

- [x] **Step 1. Unit skeleton, import boundaries and production configuration skeleton (implement).** (TS-3, TS-5, NFR7.2, NFR7.7, NFR9.1, NFR21.1)
  - Create `units/case-processing/` with `index.ts` (an empty `createCaseProcessing` facade), `boundary.ts`, `config.ts` (the names in the ground rules, the process kind, the credential refusal: the app refuses `CASE_PROCESSING_JOB_DATABASE_URL`, every running process refuses `CASE_PROCESSING_MIGRATION_DATABASE_URL`) and the folders of the target layout.
  - ESLint restricted-import blocks in `eslint.config.mjs`: `units/case-processing/**` imports only `contracts/**`; `store/pg/jobClient.ts` imported only from `units/case-processing/worker/**`; `app/**` and `contracts/standins/**` never import `units/case-processing/worker/main.ts`; no usage-reporting package.
  - `README.md` records the process kinds, the environment names, the profiles and `NEXT_TELEMETRY_DISABLED=1`.
- [x] **Step 2. Test runner check.** Add `tests/unit/case-processing/runner-smoke.test.ts`, `tests/db/case-processing/runner-smoke.test.ts` and an empty `tests/e2e/case-processing/` folder. Run the exact commands of `unit-test-instructions.md`, "Before the first test step". Add `tests/db/case-processing` to the `test:db` script's folder list in `package.json`. The step passes only when the unit and database runners run.

#### Contracts (cross-unit, additive)

- [x] **Step 3. Contract additions (implement).** (CN-CP1 to CN-CP5 extended; NFR8.2, NFR18.4; BR1.2, BR8.1)
  - **C10:** the `runChecks` answer type gains `purpose: "first-look" | "full"`.
  - **C8:** `PageToProcess` gains `source: "pdf" | "image"`.
  - **C9:** the documented errors of `startJob` and `retryJob` (CN-CP4) in the interface comments; `StartJobInput` unchanged.
  - **Registry:** `contracts/server/registry/sessionKeyed.ts` adds `SessionProcessing` and `ProcessingRateCount` for `case-processing` next to `ProcessingJob`.
  - **Logger lists** (`contracts/server/log/events.ts`, `logger.ts`): the events, gauges, fields and alert events of CN-CP5 extended (see the carried table); `reasonCode` values `STEP_FAILED`, `STEP_TIMEOUT`, `JOB_TIMEOUT`, `INTERRUPTED`, `RULES_UNAVAILABLE`, `INTERNAL`, `SESSION_INVALID`; `billKind` `typed`, `photo`; `jobKind` `first`, `follow-up`, `retry`; `fromStep` `read`, `bill-model`, `checks`; `case-processing` added to `LOG_VALUE_UNITS`.
  - Update the current stand-in only as far as the shape changes need, so the skeleton keeps working until Step 25 swaps it out.
- [x] **Step 4. Scheduled-job run lock in contracts (implement).** (TS-4; NFR3.11; reliability-design section 6)
  - Declare `ScheduledRunLock` (`take`, `renew`, `finish`, `lastStartedAt`) in `contracts/server/jobs/runLock.ts`, and an in-memory implementation for unit tests and the in-app profiles.
  - `JobRunner` takes an optional `lock` and `holder`; with one it uses `take`, `renew` every 15 s (scaled), `finish`, and reads `lastStartedAt` for the missed-run check; without one it keeps today's in-memory behaviour.
  - `ScheduledJob.run(signal?: AbortSignal)`: the runner fires the signal when a renewal fails, and logs the lost lock. Existing jobs that ignore it are unchanged.
- [x] **Step 5. Processing settings and the test time scale (implement).** (TS-5; infrastructure specification "Worker settings" and "Test time scale"; R-14)
  - `contracts/server/config/processingConfig.ts`: `maxConcurrentJobs` (2, range 1 to 4), configured worker count (1, range 1 to 4), queue-age alert (60 s, 30 to 300), drain (300 s, 50 to 600), the fixed lease, renewal, lease check, self-stop, claim look, run-lock, heartbeat, live window, gauges, step limits, the `buildFindings` 50 s floor, read budgets, job limit, release-task limit, store-call limit and backoffs.
  - Every duration is answered already multiplied by the time scale; the scale is 1 in every profile but `test`, where `CASE_PROCESSING_TIME_SCALE` may set 0.1. A scale other than 1 outside `test` refuses the start. Registration bounds (60 to 86,400 s) are checked on the unscaled interval.
- [x] **Step 6. Contract tests.** At least 15 tests in `tests/unit/case-processing/contracts/` and the existing `tests/unit/contracts/`:
  - schema tests for `purpose` and `source`, with unknown fields refused;
  - the registry lists the three entities for `case-processing`;
  - logger: each new event and field kept, each `reasonCode`, `billKind`, `jobKind` and `fromStep` value kept, an unknown value dropped;
  - `JobRunner` with the in-memory lock: one run per interval, the lost-lock signal fired, missed-run check from `lastStartedAt`, unchanged behaviour without a lock (the existing runner tests pass unchanged);
  - settings: each default, each range edge refused one past it, every duration scaled at 0.1 including the 50 s floor (5 s), registration bounds on the unscaled value, a scale of 0.1 refused in `skeleton`, `reader-test` and `launch`.

#### Data model

- [x] **Step 7. Pure model (implement).** (BR1.3, BR2.1 to BR2.9, BR3.1, BR3.2, BR3.7, BR3.8, BR6.1 to BR6.3; entities.md; functional-spec sections 6 and 7)
  - `model/states.ts`: job states and the allowed transitions of the state machine; final states never change.
  - `model/steps.ts`: the five steps, `fromStep` start points, steps before `fromStep` `done`.
  - `model/merge.ts`: merge a change into a held job (earliest start; union of `onlyFileIds`; a read with no list absorbs any list; the list dropped when the start is not read).
  - `model/retryStart.ts`: BR2.9 (read with its files only when nothing was read and nothing released; bill-model when the read ended and originals were released, or bill-model is the first step not done; checks otherwise).
  - `model/progressView.ts`: the shown job (BR6.1), `tooLong` (5, 10 or 15 minutes, scaled), `isPreparing`.
  - `model/limits.ts`: read budget (4 or 8 minutes), step limits, the shared 60 s with its 50 s floor, the 15-minute job limit, all from Step 5's settings.
- [x] **Step 8. Model tests.** At least 15 tests in `tests/unit/case-processing/model/`, plus fast-check properties (TS-9):
  - every allowed and refused transition; a final state never changes;
  - merge: read with files plus checks becomes read with files; two file lists join; no-list read absorbs a list; merged start not read drops the list (S6, S7);
  - retry start for each row of the read-step outcome table (S10, S27, S29, S30);
  - shown job and `tooLong` at 4:59 and 5:00, 9:59 and 10:00 with photo pages, 15 minutes after a first look (S15, S22, S32);
  - properties: any sequence of merges gives the earliest start and the union of files; queue order is `queuedAt` then `jobId`.

#### Store

- [x] **Step 9. Store port and in-memory store (implement).** (BR2.4, BR2.8, BR5.3, BR9.1; NFR3.8, NFR7.6)
  - `store/store.ts`: the `ProcessingStore` port: session transactions conditional on `revision` (re-decided at most 3 times, then `STORE_UNAVAILABLE`); the closed-session marker check inside the per-session lock; claim the oldest queued job; token-fenced job writes; lease renewal; takeover; the rule pin written once; rate-count upsert; the job end with the held follow-up in one transaction; deletion steps; gauge reads; heartbeat and run-lock rows.
  - `store/inMemoryStore.ts`: the same behaviour in memory, with `fault` and `delay` hooks for tests.
- [x] **Step 10. In-memory store tests.** A shared store suite `tests/unit/case-processing/store/storeSuite.ts` (run here on the in-memory store, and in Step 14 on PostgreSQL), at least 15 tests: revision conflict re-decided then `STORE_UNAVAILABLE` on the fourth (S25, S26); one queued or running and at most one held job per session; claim order and ties; a stale token refused; a write after deletion refused; the rule pin first writer wins (S16, S30); job end and held release in one step (S24); rate window reset in place; markers expire after 24 hours.

#### Database

- [x] **Step 11. Bootstrap and the first migration (implement).** (NFR7.1, NFR7.2, NFR3.10; security-design section 1; infrastructure specification "Processing record store settings"; CN-CP7; R-09, R-18)
  - `infra/case-processing/bootstrap.sql`, run under the server's administrative login: the `case_processing` schema, `cp_owner` (no login, owner of the schema), the `cp_migrate` login (member of `cp_owner`, may create roles), `PUBLIC` revoked on the schema.
  - `migrations/case-processing/0001_tables_roles_grants.sql`, applied by the shared runner (`contracts/server/store/migrate.ts`) with its own migrations table `case_processing.cp_schema_migrations`:
    - tables `processing_job` (all `entities.md` fields plus `release_marker`, `recorded_end`, `requeued_at`; `steps` as `jsonb`), `session_processing` (plus `idle_since`, `idle_ms`, `created_at`), `processing_rate_count`, `processing_closed_session`, `scheduled_job_run` (with `last_finished_at`), `worker_heartbeat` (with `release`, `started_at`, `registered_at`);
    - the indexes of performance-design section 2 and the primary keys;
    - roles `cp_operations` and `cp_job` (no password: set by the infrastructure code from the secret store, and by the test harness in the run), with the column grants of security-design section 1, select on the tables each reads (including `cp_operations` select on `worker_heartbeat` and `scheduled_job_run`, R-18), 5 s statement and lock timeouts, 30 s idle-in-transaction timeout, and connection limits 18 and 24;
    - `cp_migrate` connection limit 2.
  - `units/case-processing/store/migrate.ts` (the plan) and `scripts/case-processing/migrate.ts` with the npm script `case-processing:migrate`.
- [x] **Step 12. Migration and role tests.** In `tests/db/case-processing/`, with a harness `cpDbHarness.ts` that creates one database per file, runs the bootstrap as admin, applies the migrations as `cp_migrate`, sets passwords made in the run and signs in as each role. At least 12 tests: the migration from empty and as a no-op; a changed file refused by checksum; each role's timeouts and connection limits; `PUBLIC` has no right; `cp_job` cannot insert or delete a job or update `stop_requested`; `cp_operations` cannot write `started_at`; each table's grants against the security-design matrix; neither unit's roles have any right on the other's schema when document-intake's migrations also run.
- [x] **Step 13. PostgreSQL store (implement).** (TS-1, TS-2; NFR1.3, NFR3.8, NFR3.9, NFR6.1, NFR7.6, NFR14.3, NFR14.6; performance-design sections 2 and 4; security-design sections 2 to 4)
  - `store/pg/pool.ts`: `sslmode=verify-full` unless the test harness allows plain connections; pools `cp_operations` (4 in the worker, 3 per app process) and `cp_job` (6); 5 s connect wait and statement limit; up to 3 retries with 100, 200 and 400 ms backoff (scaled), then `STORE_UNAVAILABLE`.
  - `store/pg/operationsClient.ts`, `jobClient.ts`, `pgStore.ts`: every statement of the port: the claim (`FOR UPDATE SKIP LOCKED`, `started_at = coalesce(...)`), token-fenced writes (`WHERE job_id AND lease_token`), the `revision` check, `pg_advisory_xact_lock(hashtextextended('cp:' || session_id, 0))` in every transaction that creates or queues work and in step 1 of deletion, the marker check inside the lock, the takeover with a fresh 45 s lease, the rule pin `WHERE rule_library_version IS NULL`.
  - `store/pg/rateCount.ts`: the one-statement upsert keyed by session and route group with `window_start`.
- [x] **Step 14. PostgreSQL store tests.** In the database job: the shared store suite of Step 10 on PostgreSQL, plus at least 12 tests: three clients claim 30 jobs, each claimed once, in order; each role's writes from the matrix succeed and one outside the list is refused; a stale worker's write changes nothing; a `startJob` transaction held open after its marker check while deletion starts leaves no row (security-design section 3); plain connection refused when the harness requires TLS; the rate-count window reset; store-size check after 200 synthetic sessions (NFR14.5); 50 sessions with 10 changes each, under 1% second tries and none exhausted (NFR14.6).

#### Cross-unit field changes

- [x] **Step 15. CN-CP1 in bill-analysis, CN-CP3 and NFR8.4 in document-intake (implement).**
  - bill-analysis: `runChecks` answers `purpose` from its existing `purposeOf` (`units/bill-analysis/checks/runner.ts`); no decision logic changes.
  - document-intake: `pagesToProcess` answers `source` from the file format it already holds; its re-upload prompt offers every page of a released file that has no recorded result (NFR8.4).
- [x] **Step 16. Tests for Step 15.** bill-analysis's and document-intake's existing suites pass unchanged, plus at least 6 new tests: `purpose` `first-look` and `full`; `source` for a PDF and a photo; the re-upload prompt for a released file with one page unrecorded and with every page recorded. Run `npm run check:logic-digest`; record the new value in `code-summary.md`.

#### CI and records for Group 1

- [x] **Step 17. The database job step (implement).** (cicd section 2, "The database job"; R-07 of Infrastructure Design review 1)
  - In `.github/workflows/checks.yml`, a path filter output `processing` for `units/case-processing/`, `migrations/case-processing/`, `infra/case-processing/`, `tests/db/case-processing/`, `tests/unit/case-processing/`, `contracts/server/jobs/`, `store/`, `guard/`, `log/`, `config/`, `units/document-intake/`, `units/bill-analysis/`, `units/findings-report/`, `jest.db.config.ts`, `package-lock.json` and `.github/workflows/checks.yml`; a match also sets `run=true`.
  - A new step after the document-intake step: `npx jest --config jest.db.config.ts --runInBand tests/db/case-processing` with `APP_BUILD_PROFILE=test` and `CASE_PROCESSING_TIME_SCALE=0.1`, timeout 15 minutes; skipped with "no case-processing paths changed" when the filter does not match; the existing `test:db` call ignores `tests/db/case-processing`. Nightly on `main` it always runs.
- [x] **Step 18. Documentation and traceability for Group 1.** The unit README (process kinds, environment names, profiles, the bootstrap and migration order), the part of `traceability.json` for Group 1's IDs, and the founder review stop. The founder reviews, commits and opens the pull request.

### Group 2 — Operations, steps and routes. Stop for your review after Step 32.

#### Operations

- [x] **Step 19. Operations (implement).** (W1, W2, W7 to W9, W12; BR1.1 to BR1.3, BR2.1 to BR2.3, BR2.6 to BR2.9, BR6.1 to BR6.3, BR9.1; NFR1.4, NFR3.8, NFR7.5, NFR8.2; CN-CP2, CN-CP4)
  - `operations/startJob.ts`: strict input; `SESSION_INVALID` once deletion started; `pagesToProcess` before the transaction (only for `read`); `VALIDATION_FAILED` with no page; `photoPagesSeen` when a page is `image`; queue at once, merge into the held job, or create a held job; `JOB_RUNNING` only for a first start from read while one is queued or running; `idleMs` and `idleSince` (observability-design section 2); `job.queued`.
  - `operations/retryJob.ts`: `NOT_FOUND`, `JOB_RUNNING`, `VALIDATION_FAILED` ("nothing to retry"), then a `retry` job from the BR2.9 start.
  - `operations/cancel.ts`: queued and held `cancelled`, `stopRequested` on the running job, answered at once; repeat changes nothing.
  - `operations/progress.ts`, `isPreparing.ts`: read-only, no other unit, never session activity.
  - `operations/deleteSessionData.ts`: the four steps of security-design section 3; `listSessionKeyedEntities` answers `ProcessingJob`, `SessionProcessing`, `ProcessingRateCount`.
  - `operations/rateCount.ts`: the count for the route boundary (30 a minute for the two `POST` routes, 60 for `GET /progress`).
- [x] **Step 20. Operation tests.** At least 15 tests per operation group in `tests/unit/case-processing/operations/` on the in-memory store: S5, S6, S7, S8, S18, S19, S20, S22, S25, S26; each documented error; `cancel` while queued, held and running; deletion answers deleted and a repeat answers deleted; deletion with a record left answers `STORE_UNAVAILABLE`; `progress` and `isPreparing` make no call to another unit (stubs assert no call); the rate count at 30 and 31, 60 and 61; `idleMs` excludes a Retry wait.

#### The job executor

- [x] **Step 21. Job executor and steps (implement).** (W3 steps 3 to 9, W4 to W6; BR3.1 to BR3.10, BR4.1, BR4.2; NFR1.5, NFR3.7, NFR6.1, NFR8.5; performance-design section 6; R-13)
  - `executor/deadline.ts`: race a call against a timer; a late answer is dropped without being recorded.
  - `executor/jobExecutor.ts`: pin or read the snapshot (`pinSnapshot` first writer wins, `snapshotAt` otherwise; `RULES_UNAVAILABLE` before any step); run the steps in order from `fromStep`; check `stopRequested` and the lease before each step and after each call; the step limits and the job limit from `startedAt`; every job end one transaction that queues or cancels the held follow-up; `failureCode` on failure; a called unit's `SESSION_INVALID` stops the job as if cancelled.
  - `executor/steps/read.ts`: `runFileIds` before the first page, `pagesAnswered` skipped on a resume, `hasPhotoPages`, pages through the reader scheduler (Step 22), `recordReadResults` per page, unanswered pages recorded failed when the budget runs out, the release through the coordinator (Step 23).
  - `executor/steps/billModel.ts`: `billModelInputs`, `buildBillModel` with the snapshot and the bill stage, `recordBillModelResults`.
  - `executor/steps/checks.ts`: `runChecks`; `checkRunId` and `runPurpose` on the job; outcomes kept in memory for the next step only.
  - `executor/steps/findingsReport.ts`: `reportDetails`; fail without calling `buildFindings` when under 50 s (scaled) of the shared 60 s remain; `buildFindings` with `run { checkRunId, purpose, ruleLibraryVersion }`; `buildReport` with that revision; in the job's end transaction `firstLookReadyAt` and, for `full`, `reportReadyAt`; `alert.case-processing.build-step-failed` on each failed or timed-out findings or report step.
- [x] **Step 22. Reader scheduler (implement).** (NFR1.6 as replaced; performance-design section 3; R-16)
  - `reading/readerScheduler.ts`: six reader slots per worker, shared by the job slots; pages handed to the earliest-started reading job first; at most six pages in flight per job; a reader counts as free only when its call settles, including a call dropped at a budget's end; a job's read budget starts when it is the earliest reading job and can have every reader it needs (six, or its unread pages if fewer); pages read before then are a head start; a resumed read starts a new budget.
  - It calls `readPage` through the container's adapter; no change to bill-analysis. Recycling a reader whose call was dropped is asked for only if bill-analysis's pool offers it (it does not today; recorded in `code-summary.md`).
- [x] **Step 23. Release coordinator (implement).** (BR3.3; NFR8.3, NFR8.4, NFR3.4; security-design section 5; R-14)
  - `release/releaseCoordinator.ts`: mark (`releaseMarker`, `recordedEnd` with the lease token), record (unanswered pages of `runFileIds` failed through `recordReadResults`, one more try for a read page whose result could not be recorded), release (`releaseOriginal` for every file), end (set `originalsReleased`, clear the marker, apply the recorded end). A worker refused at the mark releases nothing. Not used on cancellation.
- [x] **Step 24. Executor, scheduler and release tests.** At least 15 tests per component in `tests/unit/case-processing/executor/`, `reading/` and `release/`, with stub units and a fake clock:
  - S1, S2, S3, S9, S10, S11, S16, S17, S27, S28, S29, S30, S31;
  - each step limit with a delayed stub: bill-model and checks `STEP_TIMEOUT`; the read budget spent records pages failed and the job goes on; 15 minutes from `startedAt` ends `timed-out` `JOB_TIMEOUT`; a late answer is dropped; the 50 s floor at 12 s left and at exactly 50 s;
  - a failure of each step keeps the completed steps and the last good report, and the retry starts from the BR2.9 step and completes (NFR3.7);
  - reader scheduling: two 60-page typed jobs, both read within budget and no page failed for lack of time; one typed and one photographed 30-page job side by side; the earliest job never slowed when a second starts; a slow stub reader at the end of one job's budget: the next job's budget starts only when it can have six readers, or its unread pages if fewer, and it loses no page (R-11, R-16);
  - release: the four steps in order; a refused mark releases nothing; a page whose result cannot be recorded is counted failed, retried once and its file released (NFR8.4); no release on cancel.

#### Telemetry, the in-app worker and the container

- [x] **Step 25. Job events and session milestones (implement).** (NFR18.1, NFR18.4; observability-design sections 1, 2 and 5)
  - `telemetry/events.ts`: `job.queued`, `job.claimed` (wait from `requeuedAt`, else `queuedAt`), `job.resumed`, `job.step-done`, `job.step-failed`, and one end event per job sent only when the conditional write changed a row; `job.completed` with `jobKind`, `fromStep` and `durationMs` from the latest queue entry.
  - `telemetry/milestones.ts`: `job.first-look` and `job.report-ready` once per session, `durationMs = readyAt - createdAt - idleMs`, `billKind`.
- [x] **Step 26. In-app worker and container wiring (implement).** (BR7.1, BR7.3; NFR7.7; TS-3)
  - `worker/inAppWorker.ts`: in the `test`, `skeleton` and `reader-test` profiles, a worker inside the app process on the in-memory store, with the same claimer, executor, reader scheduler and scheduled-job runner as the separate worker (Group 3 adds leases and the PostgreSQL parts); refused in `launch`.
  - `contracts/standins/container.ts`: build `createCaseProcessing` with the in-memory store instead of `CaseProcessingStandIn`; keep the `pinFromRulesAccess`, `snapshot` and `billStageFor` overrides; `owners` and `checkWiring` unchanged in meaning; every scheduled job (idle sweep, feedback deletion, rules-access relay and retention, test-set-quality jobs, document-intake sweep) registered through `registerScheduledJob` on the unit's runner; `StandInContainer.caseProcessing` typed by the C9 interface plus the test-only hooks the existing tests use.
  - `contracts/standins/devJobDriver.ts` and `instrumentation.ts` start the in-app worker in `skeleton` as today.
- [x] **Step 27. Routes (implement).** (C1; NFR7.3, NFR7.4, NFR13.1; D-CD8; security-design section 2; CN-CP4, CN-CP6)
  - `familyApi.ts`: `POST /processing` (no body; 202 with the job; 401, 403, 409, 422, 429, 503), `POST /processing/retry` built in place of the `notBuilt` entry (202; 401, 403, 404, 409, 422, 429, 503), `GET /progress` (401, 404, 429, 503); `changesState` on both `POST` routes; the rate count after the session check and before the operation; `no-store`.
  - CN-CP6: after the change succeeded and only once `progress` does not answer `NOT_FOUND`, `POST /uploads/{fileId}/complete` and `POST /uploads/{fileId}/password` call `startJob` from `read` with that file; `DELETE /uploads/{fileId}`, `PUT /case/bill-stage` and `PUT /uploads/{fileId}/type` call it from `bill-model`; a failed `startJob` answers its code; these calls are not rate-counted.
  - Regenerate `openapi/family-api.json` with `npm run openapi:generate`.
- [x] **Step 28. Route and wiring tests.** At least 15 route tests in `tests/unit/case-processing/routes/` and the existing contracts route tests:
  - foreign Origin 403 on both `POST` routes and not on `GET /progress`; 401 without a session; `no-store` on every answer; 429 at the 31st start and the 61st progress call in a minute; the change routes not counted;
  - each documented status of the three routes; no answer carries text beyond the contract's safe `message` (NFR13.1);
  - CN-CP6: added, unlocked and removed files and type and bill-stage changes queue the right follow-up once processing started and queue nothing before (NFR3.6); a failed follow-up answers its code with the change kept;
  - wiring: the existing contracts suites (`caseProcessing*.test.ts`, `shapeSuite`, `failurePaths`, `logScan`, `crossSession`, `devJobDriver`, `container`) pass against the real unit, adapted only where the stand-in's test-only hooks changed name; `npm run openapi:check` passes.
- [x] **Step 29. End-to-end checks (implement).** In `tests/e2e/case-processing/bolt31.spec.ts`, on the production build with the `skeleton` profile and synthetic files: the progress screen moves through the five steps to the report without a reload (AC3.9.1); Retry after a completed job answers "nothing to retry" (422); an added document after the report gives an updated report (AC6.7.1); "Discard everything" during reading stops the job (AC3.9.2); a foreign Origin is refused. The existing `tests/e2e/skeleton/journey.spec.ts` and document-intake specs pass unchanged.
- [x] **Step 30. Run the end-to-end checks.** Run the commands of `unit-test-instructions.md` for the end-to-end checks on both projects (`phone`, `desktop`).
- [x] **Step 31. Scenario index.** `tests/unit/case-processing/scenarios/index.test.ts` names S1 to S32 and fails if a scenario has no test tagged with it (NFR20.1).
- [x] **Step 32. Documentation and traceability for Group 2.** README updates (operations, routes, the in-app worker), the part of `traceability.json` for Group 2's IDs, and the founder review stop. The founder reviews, commits and opens the pull request.

### Group 3 — The worker process and reliability. Stop for your review after Step 44.

- [x] **Step 33. Claimer and lease keeper (implement).** (BR2.4, BR2.5, BR5.1; NFR1.2, NFR1.3, NFR3.3, NFR14.2, NFR14.3; reliability-design section 3)
  - `worker/claimer.ts`: claims only while a slot is free; looks every 5 s (scaled) and at once when one of its jobs ends; runs the lease check before claiming.
  - `worker/leaseKeeper.ts`: renews each running job's lease every 15 s; a renewal that changes no row fires the job's stop; no successful renewal for 40 s stops the job without writing.
- [x] **Step 34. Claimer and lease keeper tests.** At least 12 unit tests with a fake clock and the in-memory store: S4 (never more than 2 per worker, strict order); a slot frees and the next claim is immediate; renewal every 15 s; a lost renewal stops the job; 40 s without a renewal stops it; one missed renewal is tolerated.
- [x] **Step 35. PostgreSQL run lock and heartbeat (implement).** (NFR3.11, NFR18.3; reliability-design section 6; observability-design section 3)
  - `store/pg/runLock.ts`: `ScheduledRunLock` on `scheduled_job_run` with the take SQL (free or expired lock, due with the 5 s tolerance, a lost run taken at once), renew, finish (sets `last_finished_at`), `lastStartedAt`; registration inserts the row if missing.
  - `store/pg/heartbeat.ts`: upsert `worker_heartbeat` every 30 s with `release`, `started_at`, `registered_at`; live count of rows under 90 s; delete own row at exit; delete rows stale for a day.
- [x] **Step 36. Lease checker and release task (implement).** (W10; BR5.2; NFR3.3, NFR3.4, NFR8.3; security-design sections 4 and 5; Infrastructure Design R-14, R-15; review-02 R-13 handled by Q2)
  - `worker/leaseChecker.ts`: every 30 s and before each claim, one check at a time per worker (a due check is skipped while the last one runs); takeover with a fresh 45 s lease; without the marker: resume once from the first step not done keeping `queuedAt` and setting `requeuedAt`, or end `failed` `INTERRUPTED` with the held follow-up queued and `alert.case-processing.job-interrupted`; a job with `stopRequested` ends `cancelled` with its held follow-up; recovery queues any held job with nothing queued or running in front.
  - **Marker path:** `stopRequested` first: if set, end `cancelled` and cancel the held follow-up in one session step, with no `recordReadResults` or `releaseOriginal` call (R-14). Otherwise hand the job to a release task.
  - `release/releaseTask.ts`: at most two at a time per worker; the worker's lease keeper renews the job's lease while the task runs; a 60 s limit in all; on expiry it stops renewing so a later check hands it to a new task; after a finished release it applies the recorded end and, for `read-done`, continues as BR5.2 says.
  - **R-13 (Q2):** a marked job always gets at least one release-task try. Only a job past its 15-minute limit whose release has already been tried at least once is ended with its recorded end (or `JOB_TIMEOUT`) without another try, and the release failure is logged. While both release tasks are busy, the check leaves a marked job alone (no takeover) for the next check.
- [x] **Step 37. Scheduled-job scheduler, gauges and drain (implement).** (BR7.1; NFR3.5, NFR3.11, NFR18.1; reliability-design section 5)
  - `worker/scheduledJobScheduler.ts`: every 60 s through the non-awaiting `jobDriver`, `JobRunner` with the PostgreSQL run lock; a slow job never holds back the one-minute jobs or processing.
  - `worker/gauges.ts`: `case-processing.queue` and `case-processing.running` every 60 s; `alert.case-processing.queue-age` when the oldest queued job is over the threshold, at most once per 5 minutes per worker. `worker/heartbeat.ts` sends `case-processing.workers` with each beat.
  - `worker/drain.ts`: on `SIGTERM` stop claiming and starting scheduled runs; keep leases, run-lock renewals, heartbeat, gauges and the lease check; wait for running work up to the drain time (300 s, or the grace less 10 s, at least 50 s); delete the heartbeat row; exit.
- [x] **Step 38. Worker entry point (implement).** (W11; BR7.1 to BR7.3; NFR3.2, NFR7.7, NFR7.9, NFR21.1)
  - `worker/main.ts` and the npm script `case-processing:worker` (`tsx --conditions=react-server --import ./scripts/lib/server-only-hook.mjs units/case-processing/worker/main.ts`).
  - `worker/startup.ts`: the profile check (the separate worker in every profile; the in-app worker refused in `launch`); settings in range; the credentials it needs and none it does not; `NEXT_TELEMETRY_DISABLED=1` required.
  - `worker/registrations.ts`: builds the other units' scheduled jobs with their own credentials and registers each through `registerScheduledJob` (60 to 86,400 s, no duplicate name); a failed registration stops the start with `alert.case-processing.registration-failed` and a non-zero exit; `registered_at` written only when all succeeded.
  - `worker/healthCheck.ts`: when `CASE_PROCESSING_HEALTH_PORT` is set, a port on the host's private network that answers healthy while the last heartbeat write is under 90 s old, with no data or ID in the answer.
  - The worker writes no temporary file and catches errors as codes only.
- [x] **Step 39. Worker unit tests.** At least 15 tests per component (lease checker, release task, scheduler, gauges, drain, start-up) with a fake clock and the in-memory store: S12, S13, S14, S21, S23, S24; the marker path with `stopRequested` (no document-intake call); a hung `releaseOriginal` stub ends the task at 60 s and another lost job is resumed meanwhile; both tasks busy leaves the marked job alone; a `timed-out` marked job gets one try before the cut-off; the drain keeps the gauges and the heartbeat; start-up refusals for each bad setting and credential; a failing registration.
- [x] **Step 40. Multi-process harness (implement).** `tests/db/case-processing/processHarness.ts` starts the app-side operations and one or more worker processes as separate Node processes on the throwaway store, with stub other units in each process (served from synthetic data), a kill switch per process and a way to pause a stub at a named point.
- [x] **Step 41. Multi-process and store-level reliability tests.** In the database job at the 1/10 time scale, one file at a time:
  - deletion against a `startJob` held open after its marker check: no job or `SessionProcessing` row survives;
  - kill the worker during each step with a second worker running: resumed once, then `INTERRUPTED` on a second kill;
  - kill the worker at each of the four release steps and during checks after a completed read: every original released once, no page read twice;
  - the R-14 path: marker written, worker killed during record or release, `stopRequested` set before the check: no `recordReadResults` or `releaseOriginal` call, job `cancelled`, follow-up cancelled;
  - a hung `releaseOriginal` on a release task: the task ends at its limit, a later check starts a new task, another lost job resumes within 75 s (scaled); past 15 minutes after one try the job is ended without another try; the `timed-out` case gets its try (Q2);
  - a page whose result cannot be recorded: counted failed, retried once, its file released;
  - the store stops answering for 30 s (scaled) during a job: the job stops without writing and resumes;
  - two lease checkers with slow release calls: no repeated takeover;
  - the drain with a second worker started first: the job completes with `resumeCount` 0 and a queue gauge every minute;
  - the run lock: two workers, each job once per interval and never on both; kill the holder during a one-minute and an hourly job, a new run on the other worker within 2 minutes; ticks jittered by up to 3 s (scaled); the missed-run check across a restart;
  - three workers and 30 jobs queued at once: each runs once, in order, none over `maxConcurrentJobs`; 20 jobs on two workers: all final, none held left (NFR14.4);
  - a failing registration at start-up stops the start and raises the alert.
- [x] **Step 42. Other units refuse late writes (verify).** (NFR7.8) With the app and the worker as two processes, a session deleted while a job runs: document-intake (`recordReadResults`, `recordBillModelResults`, `releaseOriginal`), bill-analysis (`buildBillModel`, `runChecks`) and findings-report (`buildFindings`, `buildReport`) answer `SESSION_INVALID` and write nothing. Where a unit has no shared-store marker yet, the test is written, marked as a known gap with its reason, and the gap is reported for Build and Test (Q9); no other unit's store is built here.
- [x] **Step 43. Architecture checks.** `tests/unit/case-processing/architecture/`: the ESLint blocks of Step 1 refuse each fixture under `tests/fixtures/lint/case-processing/` (the job client imported from outside the worker, the worker entry imported from `app/`, a usage-reporting package) and allow a correct file.
- [x] **Step 44. Documentation and traceability for Group 3.** README updates (the worker, its settings, the drain, the health check, start-first deploys), the part of `traceability.json` for Group 3's IDs, and the founder review stop. The founder reviews, commits and opens the pull request.

### Group 4 — Observability, checks and closing. Stop for your review after Step 56.

- [ ] **Step 45. Call counts and the remaining metrics (implement).** (NFR3.1, NFR18.1; monitoring-design "Good-call ratio"; R-16 via Q4)
  - `telemetry/callCounts.ts`: per process, counts of operation calls and of those answered `INTERNAL` or `STORE_UNAVAILABLE`; `case-processing.calls` and `case-processing.bad-calls` flushed every 60 s, at the end of a request through `after()` when 60 s have passed since the last flush, and on `SIGTERM`.
- [ ] **Step 46. Telemetry tests.** At least 12 tests: each end event once per job; each milestone once per session with a Retry wait excluded; no minute without a queue gauge while a worker runs; call counts flushed on the timer, through `after()` and on `SIGTERM`; no line carries a session ID, file ID or page text (log capture).
- [ ] **Step 47. Alert definitions (implement).** `monitoring/alerts/case-processing.yml` with the thirteen alerts of monitoring-design (queue age, build step failed, job interrupted, registration failed, no worker, worker missing, first look typed and photo, full report, job failures, queue wait, follow-up time, bad calls fast burn), checked by `scripts/case-processing/check-alerts.ts` on the shared evaluator `scripts/lib/check-alerts.ts`.
- [ ] **Step 48. Alert tests and CI changes.**
  - `tests/unit/case-processing/alerts/`: each alert fires on its breach, stays quiet just below it, and the pilot-volume fallbacks fire on a single breach with fewer than 10 events.
  - `.github/workflows/case-processing-nightly.yml` (Q5): nightly on `main`; its own concurrency group without `cancel-in-progress`; the database tests at time scale 1 with Jest's `--testTimeout=1800000` for those files; timeout 90 minutes; `permissions: contents: read`, and `issues: write` for the failure step only, which opens or updates one issue titled "case-processing nightly real-timing run failed" with `gh issue create` or `gh issue comment` and `GITHUB_TOKEN`.
- [ ] **Step 49. Post-deploy and release-gate checks (implement).** (cicd sections 3 and 6; R-15 via Q3; R-18)
  - `scripts/case-processing/start-first-deploy.ts`: waits for the new worker's heartbeat row (new release tag, `started_at` after the deploy began, `registered_at` set, `beat_at` under 90 s old) within 3 minutes, then signals the old worker; fails the deploy otherwise.
  - `scripts/case-processing/post-deploy-check.ts`: foreign Origin 403 and no session 401 on `POST /processing`; the worker count within 2 minutes; queue gauges every minute through the deploy; the probe's synthetic job reaches the first look and its `job.first-look` arrives, or, while `ADAPTER_ALLOW_LIST.launch` is empty, "probe blocked: no approved reader in `launch`" without failing staging (Q3); every scheduled job's `scheduled_job_run` row and the one-minute jobs ran within 2 minutes; the role timeouts, connection limits and column grants read from the catalogue under `cp_migrate`; a plain connection attempt refused (R-18); the worker's configuration has `launch`, telemetry off, time scale 1 and the in-app worker off.
  - `scripts/case-processing/release-gate.ts`: the marker test passed on the release commit; the last nightly real-timing run passed on a commit no older than the last change to case-processing paths; the timing tests passed when needed; the production settings in range with time scale 1; refuses a production tag while `ADAPTER_ALLOW_LIST.launch` is empty (Q3).
  - Neither runs against a real environment until hosting is decided; both run against the throwaway store in tests.
- [ ] **Step 50. Tests for Step 49.** At least 12 tests in `tests/unit/case-processing/release-gate/` and `tests/db/case-processing/postDeploy.test.ts`: each check passes and fails as stated; the probe-blocked state does not fail staging and blocks a production tag; the old worker's row never passes the new-worker check; a plain connection refused is reported as passed.
- [ ] **Step 51. Recovery drill script (implement).** `scripts/case-processing/recovery-drill.ts`: on a test environment, drop the `case_processing` schema, run the bootstrap and the migrations, time it against 2 hours and run one synthetic check through; a checklist in the README for the yearly drill (NFR3.10).
- [ ] **Step 52. Speed and capacity tests (implement).** `tests/perf/case-processing/` with `jest.case-processing-perf.config.ts`, run in Build and Test against a test environment with synthetic bills (cicd stage 6): whole-job timing at the NFR14.1 load (typed and photographed; first look, full report, queue wait, follow-ups); one worker at one third of the 10x load; stub-step store time and the 5 s notice; the two-large-bills cases; operation response times; the 20-job stress test; the 50-session concurrency test. In this step they are written and run once locally at the 1/10 time scale on the throwaway store to show they run; the real runs belong to Build and Test.
- [ ] **Step 53. The marker test (implement, then run).** (NFR8.1, NFR8.5, NFR7.10, NFR20.2) A synthetic bill whose pages, title and file name carry a marker runs through a full job, a failed step, a retry and a worker kill (in-memory and two-process forms). Afterwards the marker is in no record of the `case_processing` schema, no log line, gauge, alert or error, and no file under the worker's temporary folder.
- [ ] **Step 54. Remove the stand-in.** Delete `contracts/standins/caseProcessing.ts`; remove `case-processing` from `contracts/server/registry/standIns.ts`; move the remaining stand-in-only tests to `tests/unit/case-processing/` against the real unit; the whole Jest suite, the database job and the end-to-end checks pass.
- [ ] **Step 55. Change notes and traceability.** Append CN-CP1 to CN-CP7 and the NFR Design change notes to `inception/contract-design/contract-summary.md` (the precedent of the earlier units); write `traceability.json` with every AC, BR, NFR and TS ID of this unit, the R-13 row stating NFR1.5 as built (it supersedes the stale row of `nfr-design/traceability.json`); document-intake's frozen design files are not edited (CN-CP7's amended row is recorded in the change note and the README).
- [ ] **Step 56. Closing records.** `code-summary.md` (files, decisions, coverage, deviations, the new logic digest, the gate items), `source-manifest.json` with every created, modified and deleted path, a final run of every command in `unit-test-instructions.md`, and the founder review stop. The founder reviews, commits and opens the pull request.

## Assumptions & Open Questions

The founder asked on 2026-12-24 to proceed with the recommended option for every question in this stage. Each choice below is that option; approving the plan confirms them, and any can be changed at Plan Approval.

- **Q1. How to build: A. One plan, four groups, each ending in a founder review, commit and pull request (Recommended).** Reason: the established practice for document-intake and internal-ui; each pull request stays reviewable. Alternatives: one pass with one pull request; a separate plan per group.
- **Q2. R-13, the release cut-off: A. A marked job always gets at least one release-task try before the 15-minute cut-off; while both tasks are busy the check leaves the marked job alone (Recommended).** Reason: NFR8.3, BR3.3 and W4 step 5 expect this unit to try to release every original it read; the cut-off then only stops a release that keeps failing. Alternative: keep the wider rule as written and list it for the founder.
- **Q3. R-15, the probe in `launch` with no reader: A. Report "probe blocked" without failing staging; block a production tag until a reader is on the `launch` list (Recommended).** Reason: staging deploys stay usable for every other check, and no real bill can be read in production without an approved reader anyway. Alternative: make an approved reader a precondition for the first staging deploy.
- **Q4. R-16, call counts on short-lived instances: A. Flush every 60 s, at the end of a request through `after()` when 60 s have passed, and on `SIGTERM`; note the possible loss of a last partial minute in the hosting checklist (Recommended).** Reason: no new service and no log line per call; the fast-burn alert's 200-call floor allows for a lost minute. Alternative: one log event per call.
- **Q5. R-17, the nightly job: A. Its own workflow file and concurrency group, an issue opened with `gh` and `GITHUB_TOKEN` under `issues: write` on the failure step, and a 30-minute Jest timeout for those files (Recommended).** Reason: free, uses only what the code host gives, and a push to `main` can no longer cancel a 90-minute run. Alternative: rely on the code host's failure email.
- **Q6. The in-app worker's store in the `test`, `skeleton` and `reader-test` profiles: A. The in-memory store (Recommended).** Reason: the container wires only in-memory stores until hosting is decided, as the other units do; the PostgreSQL store is tested in the database job.
- **Q7. The stand-in: A. Replace it in the container in Group 2 and delete it in Group 4 after its tests run against the real unit (Recommended).** Reason: the document-intake precedent; the skeleton keeps working at every group's end.
- **Q8. CN-CP6 for routes not built yet: A. Add the follow-up call to every built change route now; `PUT /case` and `PATCH /lines/{lineId}` get it when family-ui builds them (Recommended).** Reason: the functional design's assumption; those routes are `notBuilt` today.
- **Q9. NFR7.8 for units without a shared-store marker: A. Write the two-process test, report any unit without the marker as a gap for Build and Test, and build no other unit's store here (Recommended).** Reason: keeps this unit's scope; the security design places the two-process proof in Build and Test.
- Assumption: bill-analysis's reader adapter takes one page at a time in the order the reader scheduler chooses; it has no recycle call today, so a dropped call's reader stays busy until the call settles (R-16 allows for this). [assumption]
- Assumption: every scheduled job registered on the worker is safe to repeat and to overlap briefly, as their owners' designs say; Build and Test confirms it per job. [assumption]
- Assumption: hosting, the store product, the worker host and the alerting service are not chosen; nothing is deployed, and the deploy and post-deploy scripts run only against throwaway stores in tests. [assumption]
- Known limit: the speed and capacity figures (Step 52) are only meaningful on the chosen worker host; their real runs are in Build and Test and the release workflow.

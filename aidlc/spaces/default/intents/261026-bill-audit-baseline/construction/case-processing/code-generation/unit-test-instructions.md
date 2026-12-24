# Unit Test Instructions — case-processing (U5), Bolt 31

These instructions run only case-processing's tests, in the order of the code generation plan:
- **Group 1, foundations:** Steps 1 to 18.
- **Group 2, operations, steps and routes:** Steps 19 to 32.
- **Group 3, the worker process and reliability:** Steps 33 to 44.
- **Group 4, observability, checks and closing:** Steps 45 to 56.

Every command here names exact test paths or an exact config. None is a bare `npm test`. Only synthetic bills, pages and readings are ever used. No real bill, including a redacted one, is placed in the repository, a fixture, CI, a developer machine or any environment.

## Setup

- **Node.** Run `nvm use` (Node v24.19.0 from `.nvmrc`). Export `NEXT_TELEMETRY_DISABLED=1` in the shell.
- **Dependencies.** Run `npm ci` from the committed lockfile. No new dependency is added: `pg`, `zod`, `pino` and `fast-check` are already installed.
- **Jest, unit.** `jest.config.ts` (next/jest; testMatch `tests/unit/**`; global line floor 80). The unit, contract, model, store, operation, executor, reader, release, worker, route, telemetry, alert, architecture, scenario, release-gate and marker tests live in `tests/unit/case-processing/`.
- **Jest, database.** `jest.db.config.ts` (testMatch `tests/db/**`, one worker, 120 s timeout).
  - `npm run test:db:up` starts the throwaway PostgreSQL server (`postgres:18-alpine` pinned by digest), as for the other units. `npm run test:db:down` removes it.
  - `tests/db/case-processing/cpDbHarness.ts` creates one database per test file. It runs `infra/case-processing/bootstrap.sql` under the throwaway server's admin login (the schema, `cp_owner`, `cp_migrate`), applies `migrations/case-processing/` as `cp_migrate` with the shared runner, sets passwords made in the run for `cp_operations` and `cp_job`, and signs in as each role.
  - `tests/db/case-processing/processHarness.ts` starts the app-side operations and the worker as separate Node processes on that database, with stub other units serving synthetic data.
  - Files that skip without the container say why. In CI the container is always up, and a skip fails.
- **Time scale.** Database tests run in the `test` profile with `APP_BUILD_PROFILE=test` and `CASE_PROCESSING_TIME_SCALE=0.1`: every duration of the infrastructure specification's "Test time scale" table is one tenth, including the 50 s `buildFindings` floor (5 s). Unit tests use a fake clock instead and run at scale 1. The nightly workflow runs the database tests at scale 1.
- **Playwright.** The existing `playwright.config.ts` builds and starts the production server with `APP_BUILD_PROFILE=skeleton`; the in-app worker runs on the in-memory store. This unit's specs live in `tests/e2e/case-processing/`.
- **Credentials.** Unit, route and E2E tests need none. Database tests use credentials made inside the run on the throwaway container. No staging or production credential is ever used by a test.

## Commands (this unit only)

**Before the first test step (Step 2), verify the runners:**

```bash
nvm use
npx jest tests/unit/case-processing/runner-smoke.test.ts
npm run test:db:up
npx jest --config jest.db.config.ts tests/db/case-processing/runner-smoke.test.ts
```

**All unit, contract, route, architecture, telemetry, alert, scenario, release-gate and marker tests:**

```bash
npx jest tests/unit/case-processing
```

**One layer at a time** (the folders named in the steps):

```bash
npx jest tests/unit/case-processing/config tests/unit/case-processing/architecture
npx jest tests/unit/case-processing/contracts
npx jest tests/unit/case-processing/model
npx jest tests/unit/case-processing/store
npx jest tests/unit/case-processing/operations
npx jest tests/unit/case-processing/executor tests/unit/case-processing/reading tests/unit/case-processing/release
npx jest tests/unit/case-processing/routes
npx jest tests/unit/case-processing/worker
npx jest tests/unit/case-processing/telemetry tests/unit/case-processing/alerts
npx jest tests/unit/case-processing/scenarios tests/unit/case-processing/marker
npx jest tests/unit/case-processing/release-gate
```

**Coverage for this unit** (80% line floor; a gap is reported, never excluded):

```bash
npx jest tests/unit/case-processing --coverage --collectCoverageFrom='units/case-processing/**/*.ts' --coverageThreshold='{"global":{"lines":80}}'
```

**Database tests, at the 1/10 time scale:**

```bash
npm run test:db:up
APP_BUILD_PROFILE=test CASE_PROCESSING_TIME_SCALE=0.1 npx jest --config jest.db.config.ts --runInBand tests/db/case-processing
npm run test:db:down
```

**Database tests at real timings** (the nightly workflow; about an hour):

```bash
APP_BUILD_PROFILE=test CASE_PROCESSING_TIME_SCALE=1 npx jest --config jest.db.config.ts --runInBand --testTimeout=1800000 tests/db/case-processing
```

**Cross-unit edits.** Run these at the steps named, to show that the edited units still pass:
- **Steps 3 to 6:** the contracts (logger lists, registry, `JobRunner` and its run lock, settings).
- **Steps 15 and 16:** bill-analysis (`runChecks` `purpose`) and document-intake (`source`, the re-upload prompt).
- **Steps 26 to 28 and 54:** the contracts stand-in and container suites, now against the real unit.
- **Step 17:** document-intake's database tests, unchanged.

```bash
npx jest tests/unit/contracts
npx jest tests/unit/bill-analysis
npx jest tests/unit/document-intake
npx jest --config jest.db.config.ts --runInBand tests/db/document-intake
```

**End-to-end checks on the production build:**

```bash
NEXT_TELEMETRY_DISABLED=1 npx playwright test tests/e2e/case-processing --list
NEXT_TELEMETRY_DISABLED=1 npx playwright test tests/e2e/case-processing
NEXT_TELEMETRY_DISABLED=1 npx playwright test tests/e2e/skeleton
```

**Speed and capacity** (written in Step 52 and run once locally at the 1/10 scale; the real runs are in Build and Test):

```bash
APP_BUILD_PROFILE=test CASE_PROCESSING_TIME_SCALE=0.1 npx jest -c jest.case-processing-perf.config.ts tests/perf/case-processing
```

**Alerts, lint, types and generated files:**

```bash
npx tsx scripts/case-processing/check-alerts.ts
npx eslint units/case-processing contracts/server/jobs contracts/server/config scripts/case-processing tests/unit/case-processing tests/db/case-processing tests/e2e/case-processing tests/perf/case-processing
npm run typecheck
npm run openapi:check
npm run check:logic-digest
```

`check:logic-digest` is expected to change exactly once, in Step 15, because `runChecks` now answers `purpose` (CN-CP1). Record the new value in `code-summary.md`, never in this file: any edit to this file after approval reopens Plan Approval.

## Test files

| Folder or file | Covers | Kind | Step |
|---|---|---|---|
| `tests/unit/case-processing/runner-smoke.test.ts` | Runner, facade import | Unit | 2 |
| `tests/unit/case-processing/config/` | Environment names, process kinds, credential refusal, profile checks | Unit | 1, 38 |
| `tests/unit/case-processing/contracts/` | `purpose`, `source`, registry entries, logger lists and values, `JobRunner` with the run lock, settings and the time scale | Unit | 6 |
| `tests/unit/case-processing/model/` | Transitions, merge, retry start, shown job, `tooLong`, limits; fast-check properties | Unit | 8 |
| `tests/unit/case-processing/store/` | Shared store suite on the in-memory store | Unit | 10 |
| `tests/unit/case-processing/operations/` | Start, merge, retry, cancel, progress, isPreparing, deletion, rate count | Unit | 20 |
| `tests/unit/case-processing/executor/`, `reading/`, `release/` | Steps, limits, late answers, the 50 s floor, reader sharing, release order | Unit | 24 |
| `tests/unit/case-processing/routes/` | Origin, session, `no-store`, rate counts, statuses, CN-CP6 follow-ups, OpenAPI | Route | 28 |
| `tests/unit/case-processing/scenarios/index.test.ts` | Every scenario S1 to S32 has a tagged test | Unit | 31 |
| `tests/unit/case-processing/worker/` | Claimer, lease keeper, lease checker, release task, scheduler, gauges, drain, start-up | Unit | 34, 39 |
| `tests/unit/case-processing/architecture/` | Import boundaries, job client only in the worker, no usage-reporting package | Architecture | 43 |
| `tests/unit/case-processing/telemetry/` | End events once, milestones once per session, call counts, log capture | Security | 46 |
| `tests/unit/case-processing/alerts/` | The thirteen alerts fire and stay quiet | Alert | 48 |
| `tests/unit/case-processing/release-gate/` | Post-deploy and release-gate checks, probe-blocked state | Unit | 50 |
| `tests/unit/case-processing/marker/` | The marker test, in-memory form | Security | 53 |
| `tests/unit/bill-analysis/`, `tests/unit/document-intake/` (added cases) | `purpose`; `source`; re-upload prompt for released files | Unit | 16 |
| `tests/unit/contracts/` (existing suites) | The stand-in suites against the real unit | Unit | 28, 54 |
| `tests/db/case-processing/runner-smoke.test.ts` | Database runner | Database | 2 |
| `tests/db/case-processing/migrations.test.ts`, `roles.test.ts` | Bootstrap, migrations, checksum refusal, role limits and grants | Database | 12 |
| `tests/db/case-processing/store.test.ts`, `claim.test.ts`, `fencing.test.ts`, `lock.test.ts`, `sizes.test.ts` | Shared store suite on PostgreSQL, `SKIP LOCKED`, token fencing, session lock against deletion, store size, concurrency | Database | 14 |
| `tests/db/case-processing/runLock.test.ts`, `leaseChecker.test.ts`, `multiProcess.test.ts`, `lateWrites.test.ts` | Run lock, lease check and release task, kill tests, drain, other units' late writes | Database | 41, 42 |
| `tests/db/case-processing/postDeploy.test.ts` | The post-deploy checks against the throwaway store | Database | 50 |
| `tests/e2e/case-processing/bolt31.spec.ts` | Progress to the report, retry, added document, discard, Origin | End to end | 29, 30 |
| `tests/perf/case-processing/` | Timing, load, stress, concurrency | Performance | 52 |

Scenario-to-test map (each test is tagged with its scenario so Step 31's index can check it):
- S1, S2, S3, S9, S10, S11, S16, S17, S27 to S31: `tests/unit/case-processing/executor/`.
- S5 to S8, S18 to S20, S22, S25, S26: `tests/unit/case-processing/operations/`.
- S4: `tests/unit/case-processing/worker/claimer.test.ts`.
- S12, S13, S14, S21, S23, S24: `tests/unit/case-processing/worker/`, and again in `tests/db/case-processing/multiProcess.test.ts`.
- S15, S32: `tests/unit/case-processing/model/`.

## Coverage targets

- **80% line coverage** of `units/case-processing/**`, measured by the unit-scoped coverage command above. The floor is never lowered, and no file is excluded.
- **Code reached only by the database job.** `store/pg/**` and `worker/main.ts` are covered by `tests/db/case-processing/`. If they pull the unit figure below 80%, the gap is reported with the database-job results, as document-intake did, and never excluded.
- **Cross-unit edits** keep their own unit's 80% floor. Contracts, bill-analysis and document-intake are measured by the stage 1 Jest job.
- **Per component:** 10 to 15 tests. Every rule group BR1 to BR9 has a happy path and at least two edge or error cases. Each scenario S1 to S32 has at least one named test.

## Mocking and stubbing

- **Other units through contracts interfaces.** `DocumentIntake`, `BillAnalysis`, `FindingsReport` and `RulesAccess` are stubs that answer from synthetic data and can fail, time out, answer late, answer `SESSION_INVALID` or pause at a named point. The real units are used only through the container, in route, wiring and E2E tests.
- **The reader.** Unit tests use a stub `readPage` with scripted timings (typed 22 s, photographed 45 s, scaled by the fake clock) and a slow-call mode. E2E uses the recorded-output reader of the `skeleton` profile.
- **The clock** is injected everywhere. Fake-clock tests cover the 5 s claim look, the 15 s renewal, the 40 s self-stop, the 45 s lease, the 30 s lease check, the 60 s scheduler tick and the 5 s due tolerance, the 30 s heartbeat and 90 s live window, the 60 s gauges, the step limits, the 50 s floor, the read budgets, the 15-minute job limit, the 60 s release-task limit, the drain, and the rate windows.
- **Stores.** Unit tests use the in-memory store with `fault` and `delay` hooks. Database tests use the real PostgreSQL container, never mocks.
- **Never mocked:** the error registry, the strict schemas, the ID maker, the logger's event and value lists, the boundary's header and Origin rules, and the settings module's ranges.

## Test data

- **Synthetic only.** Every session, file, page, reading, check outcome and report used is synthetic and carries the synthetic notice. Bills come from the existing synthetic fixtures and the recorded-output reader.
- **Large cases** (60-page typed and photographed bills, 20 queued jobs, 50 sessions with 10 changes) are generated at test time from synthetic page stubs and never committed.
- **The marker.** The marker test (Step 53) generates its own marked bill at run time and fails if the marker appears in any record, log line, gauge, alert, error or temporary file.
- **Clean-up.** Each database test file drops its own database; the process harness stops every process it started. `npm run test:db:down` removes the server. No test writes outside the repository's temporary folders and the throwaway container, and tests check that the worker's temporary folder is empty afterwards.

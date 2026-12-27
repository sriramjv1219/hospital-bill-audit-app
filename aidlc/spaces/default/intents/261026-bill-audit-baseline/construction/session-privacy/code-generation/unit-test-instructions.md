# Unit Test Instructions — session-privacy (U2)

These instructions run only session-privacy's tests, in the order of the code generation plan:
- **Group 1, foundations:** Steps 1 to 16.
- **Group 2, service, ending runner and routes:** Steps 17 to 32.
- **Group 3, idle sweep, operator commands and reliability:** Steps 33 to 42.
- **Group 4, observability, configuration check, CI and closing:** Steps 43 to 57.

Every command here names exact test paths or an exact config. None is a bare `npm test`. Only synthetic sessions, declarations, files and bills are ever used. No real bill, including a redacted one, is placed in the repository, a fixture, CI, a developer machine or any environment.

## Setup

- **Node.** Run `source ~/.nvm/nvm.sh && nvm use` (Node v24.19.0 from `.nvmrc`). Export `NEXT_TELEMETRY_DISABLED=1` in the shell.
- **Dependencies.** Run `npm ci` from the committed lockfile. No npm dependency is added: `pg`, `zod`, `pino` and `fast-check` are already installed.
- **Jest, unit.** This uses `jest.config.ts` (next/jest; testMatch `tests/unit/**`; global line floor 80). This unit's tests live in `tests/unit/session-privacy/`, one folder per layer:
  - `config`, `contracts`, `boundary`, `settings`, `model`, `store`;
  - `service`, `ending`, `routes`, `screens`, `sweep`, `operator`;
  - `telemetry`, `alerts`, `architecture`, `scenarios`, `config-check`, `release-gate`, `marker`.

  The cross-unit tests live with their units, under the exact paths listed below.
- **Jest, database.** This uses `jest.db.config.ts` (testMatch `tests/db/**`, one worker, 120 s timeout).
  - `npm run test:db:up` starts the throwaway PostgreSQL server (`postgres:18-alpine`, pinned by digest) with the settings of Step 14: `max_connections=250` and the terse and off logging settings. `npm run test:db:down` removes it.
  - `tests/db/session-privacy/spDbHarness.ts` creates one database per test file. For each one it:
    - runs `infra/session-privacy/bootstrap.sql` under the throwaway admin login;
    - applies `migrations/session-privacy/` as `session_privacy_migrate`, then `migrations/session-feedback-insights/` as `session_feedback_insights_migrate`;
    - sets passwords made in the run for every login;
    - signs in as each role.
  - `tests/db/session-privacy/processHarness.ts` starts the app side and one or more workers as separate Node processes on that database, with stub owners, a stub case-processing and a stub feedback-insights.
  - Files that skip without the container say why. In CI the container is always up, and a skip fails.
- **Time scale.** Database tests run in the `test` profile with `APP_BUILD_PROFILE=test` and `CASE_PROCESSING_TIME_SCALE=0.1`, so every scaled duration of the infrastructure specification's "Test time scale" table is one tenth: claim 12 s, sweep 6 s, end-route deadline 1 s. The idle limits (1,500 s, 1,800 s, 7,200 s) are never scaled; unit tests use the fake clock for them. The nightly job runs the two-process files at scale 1.
- **Playwright.** The existing `playwright.config.ts` builds and starts the production server with `APP_BUILD_PROFILE=skeleton` and the in-memory stores (Q3 A), on its `phone` and `desktop` projects. This unit's specs live in `tests/e2e/session-privacy/`; the skeleton specs in `tests/e2e/skeleton/` are updated by Step 29.
- **Credentials.** Unit, route and end-to-end tests need none. Database tests use credentials made inside the run on the throwaway container. No staging or production credential is ever used by a test.
- **R-02 mode.** Unit tests set `SESSION_PRIVACY_AFTER_RESPONSE` per test (`available` and `unavailable`). The database and end-to-end runs use the default, `available`.

## Commands (this unit only)

Every block below starts from a shell where `source ~/.nvm/nvm.sh && nvm use` has run and `NEXT_TELEMETRY_DISABLED=1` is exported.

**Before the first test step (Step 2), verify the runners:**

```bash
source ~/.nvm/nvm.sh && nvm use
export NEXT_TELEMETRY_DISABLED=1
npx jest tests/unit/session-privacy/runner-smoke.test.ts
npm run test:db:up
APP_BUILD_PROFILE=test npx jest --config jest.db.config.ts tests/db/session-privacy/runner-smoke.test.ts
```

**All of this unit's unit tests:**

```bash
npx jest tests/unit/session-privacy
```

**One layer at a time** (the folders named in the steps):

```bash
npx jest tests/unit/session-privacy/config tests/unit/session-privacy/architecture
npx jest tests/unit/session-privacy/contracts tests/unit/session-privacy/boundary
npx jest tests/unit/session-privacy/settings tests/unit/session-privacy/model
npx jest tests/unit/session-privacy/store
npx jest tests/unit/session-privacy/service tests/unit/session-privacy/ending
npx jest tests/unit/session-privacy/routes tests/unit/session-privacy/screens
npx jest tests/unit/session-privacy/sweep tests/unit/session-privacy/operator
npx jest tests/unit/session-privacy/telemetry tests/unit/session-privacy/alerts
npx jest tests/unit/session-privacy/config-check tests/unit/session-privacy/release-gate
npx jest tests/unit/session-privacy/scenarios tests/unit/session-privacy/marker
```

**Cross-unit edits.** Run these at the steps named, to show that each edited unit still passes:

```bash
# Steps 3 to 5: contracts (shapes, boundary, afterResponse, deadline, registry, logger, stand-ins, forms)
npx jest tests/unit/contracts
# Step 17: case-processing preparationStatus
npx jest tests/unit/case-processing/operations/preparationStatus.test.ts tests/unit/case-processing/operations
# Step 18: document-intake checkChunk
npx jest tests/unit/document-intake/uploads
# Step 19: feedback-insights owner schema
npx jest tests/unit/feedback-insights
APP_BUILD_PROFILE=test npx jest --config jest.db.config.ts --runInBand tests/db/feedback-insights/ownerSchema.test.ts
```

**Coverage for this unit** (80% line floor; a gap is reported, never excluded):

```bash
npx jest tests/unit/session-privacy --coverage --collectCoverageFrom='units/session-privacy/**/*.ts' --coverageThreshold='{"global":{"lines":80}}'
```

**Database tests, at the 1/10 time scale** (the CI `database` step, Step 15):

```bash
npm run test:db:up
APP_BUILD_PROFILE=test CASE_PROCESSING_TIME_SCALE=0.1 npx jest --config jest.db.config.ts --runInBand tests/db/session-privacy
```

**The pooler pass** (Step 39; R-17), after the direct pass, against the same server:

```bash
node scripts/session-privacy/test-pooler.mjs up
SESSION_PRIVACY_TEST_VIA_POOLER=1 APP_BUILD_PROFILE=test CASE_PROCESSING_TIME_SCALE=0.1 npx jest --config jest.db.config.ts --runInBand tests/db/session-privacy/pgStore.test.ts tests/db/session-privacy/guardedStore.test.ts
node scripts/session-privacy/test-pooler.mjs down
```

**The configuration check against the test server** (Steps 47 to 49):

```bash
APP_BUILD_PROFILE=test npx jest --config jest.db.config.ts --runInBand tests/db/session-privacy/configCheck.test.ts tests/db/session-privacy/serverLog.test.ts
```

**Two-process tests at real timings** (the nightly job `session-privacy-endings-nightly`; about 45 minutes):

```bash
APP_BUILD_PROFILE=test CASE_PROCESSING_TIME_SCALE=1 npx jest --config jest.db.config.ts --runInBand --testTimeout=1800000 tests/db/session-privacy/twoProcess.test.ts
```

**Other units' database tests after the shared start-script change** (Step 14; R-03):

```bash
APP_BUILD_PROFILE=test npx jest --config jest.db.config.ts tests/db/rules-access tests/db/accuracy-runner tests/db/feedback-insights tests/db/test-set-quality tests/db/document-intake tests/db/case-processing
npm run test:db:down
```

**End-to-end checks** (Step 29), phone and desktop:

```bash
npx playwright test tests/e2e/session-privacy tests/e2e/skeleton
```

**Speed and capacity tests, written in Step 52** (run once locally at 1/10 to show they run; the real runs are in Build and Test against a test environment):

```bash
APP_BUILD_PROFILE=test CASE_PROCESSING_TIME_SCALE=0.1 npx jest -c jest.session-privacy-perf.config.ts --runInBand tests/perf/session-privacy
```

**Alert definitions** (Steps 45 and 46):

```bash
npx tsx scripts/session-privacy/check-alerts.ts
npx jest tests/unit/session-privacy/alerts
```

**Static checks on this unit's files**, at every group's end:

```bash
npx eslint units/session-privacy scripts/session-privacy tests/unit/session-privacy tests/db/session-privacy tests/e2e/session-privacy contracts/server/routes contracts/server/store contracts/server/deadline.ts
npx prettier --check units/session-privacy scripts/session-privacy tests/unit/session-privacy tests/db/session-privacy tests/e2e/session-privacy infra/session-privacy migrations/session-privacy migrations/session-feedback-insights monitoring/alerts/session-privacy.yml
npm run typecheck
```

## Expected coverage

- At least 80% of lines in `units/session-privacy/**` from the unit tests alone. The PostgreSQL store files (`units/session-privacy/store/pg/**`) are reached mainly by the database tests. If the unit-only figure falls under 80% because of them, the gap is reported in the code summary and never excluded (the case-processing precedent).
- The project-wide 80% line floor of `jest.config.ts` still holds after every group.
- About 10 to 15 tests per component, as Comprehensive asks, at least as many as the plan's per-step minimums:

| Area | At least |
|---|---|
| contracts and boundary | 15 |
| settings and model | 15 |
| store | 12 |
| each service operation group | 15 |
| ending | 15 |
| routes | 15 |
| screens and forms | 10 |
| sweep | 15 |
| operator | 10 |
| telemetry | 12 |
| configuration check | 12 |
| release gate | 12 |

## Mocking and stubbing

- **Clock.** Every rule reads an injected clock. Unit tests use a fake clock and never sleep, and the idle limits are tested at 1,499, 1,500, 1,800 and 7,200 s exactly.
- **Stores.** Unit tests use the in-memory `SessionStore` and the in-memory `GuardedSessionStore`. The shared port suite (`tests/unit/session-privacy/store/storeContract.ts`) runs against both the in-memory store and PostgreSQL, so their behaviour cannot drift.
- **Other units** are stubs behind their contracts interfaces, and each can succeed, fail with a code, hang until released, or pause at a named point:
  - case-processing: `preparationStatus`, `progress`, `cancel`;
  - feedback-insights: `storeConsentedRecord`, `deleteSessionData`;
  - each owner's `deleteSessionData`.
- **`after()`.** Route tests inject the `schedule` function of `afterResponse`, and `unavailable` mode is set through the start-up setting. No test depends on a real Next.js request scope.
- **`gh api`.** The release-gate tests use recorded fixture answers. No test calls GitHub.
- **Processes.** Two-process tests use real Node child processes and the real throwaway PostgreSQL, never mocks of the store.

## Test data

- Synthetic only: made-up session IDs from `newId`, made-up declarations and consent answers, the text catalogue's version IDs, and the existing synthetic bill fixtures for the upload path and the marker test.
- No test reads or writes a real bill, a real name or a real contact detail. Logs captured by tests are searched for the session ID, the declaration value and the synthetic marker (Step 53).
- Each database test file uses its own database, dropped at the end. Nothing is shared between files.
- Test credentials are made inside the run and never written to the repository. Gitleaks runs before every commit.

## Scenario index

Each scenario of functional-spec section 10 has one named test, `S<n>: <short name>`:
- S1 to S14, S20, S22 and S26 to S28 are in `tests/unit/session-privacy/scenarios/service.test.ts`;
- S15 to S19, S21 and S23 to S25 are in `tests/unit/session-privacy/scenarios/ending.test.ts`;
- S10 to S14 and S16 (the sweep part) are also in `tests/unit/session-privacy/sweep/`;
- S25 at the process level is in `tests/db/session-privacy/twoProcess.test.ts`.

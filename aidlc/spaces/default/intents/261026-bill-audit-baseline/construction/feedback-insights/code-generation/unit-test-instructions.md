# Unit Test Instructions — feedback-insights (U7), Bolts 22 and 23

These instructions say how to run the feedback-insights tests during Code Generation. They are limited to this unit and to the other units whose tests change because of this unit's contract changes. Never run bare `npm test` from these instructions: every command names its folder or file. Every command starts with `nvm use`, so the pinned Node version (v24.19.0 from `.nvmrc`) is used.

## Setup

- **Node.** `nvm use` reads `.nvmrc` (v24.19.0). The `engines` field in `package.json` refuses another version.
- **Dependencies.** `npm ci` from the committed lockfile, once. This unit adds no dependency: `pg` (8.23.1), `@types/pg`, `fast-check`, Jest 30 through `next/jest`, and Playwright are already in `package.json`. If a step finds it needs another package, it stops and asks.
- **Jest (unit, component and in-process integration tests).** `jest.config.ts` (`next/jest`, `testMatch` under `tests/unit/**`, `server-only` mapped to `tests/mocks/empty.js`, global line threshold 80%). This unit's tests go under `tests/unit/feedback-insights/`, plus the contract tests under `tests/unit/contracts/`.
- **Jest (database tests).** `jest.db.config.ts` (`testMatch` under `tests/db/**`, `maxWorkers: 1`, so files run one after another, and one throwaway database per test file). This unit's tests go under `tests/db/feedback-insights/`. They use the existing throwaway PostgreSQL container started by `npm run test:db:up` (`scripts/rules-access/test-db.mjs`, image `postgres:18-alpine` pinned by digest, connection file `.rules-access-test-db.json`, variable `RULES_ACCESS_TEST_DATABASE_URL`). `tests/db/feedback-insights/recordDbHarness.ts` reuses `adminUrl` and `describeDb` from `tests/db/rules-access/dbHarness.ts`, creates a database per file, applies `migrations/records/`, sets passwords made in the run on the five logins, and hands out one pool per role. Locally the database tests skip when the container is not running; in CI they fail instead.
- **Jest (performance tests).** `jest.feedback-insights-perf.config.ts` (created in Step 2): `next/jest`, `testMatch` `tests/perf/feedback-insights/**/*.perf.test.ts`, no coverage, long timeout.
- **Playwright (end-to-end route checks).** `playwright.config.ts` (`testDir: "tests/e2e"`, web server on the production build). This unit's specs go under `tests/e2e/feedback-insights/`. Set `NEXT_TELEMETRY_DISABLED=1` for every run.
- **Credentials.** No credential is written in any file. Tests never read the five `RECORD_STORE_*_DATABASE_URL` variables; the harness builds the role connections from the throwaway container with passwords made in the run. No test connects to a hosted database.

## Commands (this unit only)

Runner readiness (Step 2, before the first test step):

```bash
nvm use && npx jest tests/unit/feedback-insights/runner-smoke.test.ts
nvm use && npm run test:db:up && npx jest --config jest.db.config.ts tests/db/feedback-insights/runner-smoke.test.ts
nvm use && npx jest -c jest.feedback-insights-perf.config.ts tests/perf/feedback-insights/perf-smoke.perf.test.ts
nvm use && NEXT_TELEMETRY_DISABLED=1 npx playwright test tests/e2e/feedback-insights --list
```

All unit tests of this unit:

```bash
nvm use && npx jest tests/unit/feedback-insights
```

Unit tests with the unit-scoped coverage floor:

```bash
nvm use && npx jest tests/unit/feedback-insights tests/unit/contracts/infra/guardedSessionStore.test.ts --coverage --collectCoverageFrom='units/feedback-insights/**/*.{ts,tsx}' --collectCoverageFrom='contracts/server/store/guardedSessionStore.ts' --coverageThreshold='{"global":{"lines":80}}'
```

The PostgreSQL clients under `units/feedback-insights/store/pg/` are exercised by the database tests, which collect no coverage. If the unit-scoped figure misses 80% because of those files, the gap is reported in `code-summary.md` with the database tests that cover them. The files are never excluded and the threshold is never lowered.

Database tests of this unit (start the container first; stop it when done):

```bash
nvm use && npm run test:db:up
nvm use && npx jest --config jest.db.config.ts tests/db/feedback-insights
nvm use && npm run test:db:down
```

By layer:

```bash
nvm use && npx jest tests/unit/feedback-insights/model tests/unit/contracts/model            # data model (Step 5)
nvm use && npx jest --config jest.db.config.ts tests/db/feedback-insights/migrations.test.ts tests/db/feedback-insights/roles.test.ts
nvm use && npx jest tests/unit/feedback-insights/store tests/unit/contracts/infra            # data access (Step 8)
nvm use && npx jest --config jest.db.config.ts tests/db/feedback-insights/store.test.ts tests/db/feedback-insights/roleMatrix.test.ts tests/db/feedback-insights/hardening.test.ts tests/db/feedback-insights/clock.test.ts
nvm use && npx jest tests/unit/feedback-insights/feedback tests/unit/feedback-insights/insurance tests/unit/feedback-insights/ratelimit tests/unit/feedback-insights/session   # Step 10
nvm use && npx jest tests/unit/feedback-insights/routes tests/unit/feedback-insights/facade tests/unit/contracts/standins tests/unit/contracts/api   # API (Step 12)
nvm use && npx jest tests/unit/bill-analysis/views tests/unit/rules-access                  # term matching and lists (Step 15)
nvm use && npx jest tests/unit/feedback-insights/record                                     # RecordBuilder (Step 17)
nvm use && npx jest tests/unit/feedback-insights/consent tests/unit/feedback-insights/deletion tests/unit/feedback-insights/quality tests/unit/feedback-insights/integration tests/unit/feedback-insights/security   # Step 19
nvm use && npx jest tests/unit/feedback-insights/telemetry tests/unit/feedback-insights/architecture   # Steps 21 and 22
nvm use && npx jest --config jest.db.config.ts tests/db/feedback-insights/commands.test.ts  # Step 22
```

Other units whose tests change because of this unit's contract changes (the logger signature of CN-29, the vocabulary of CN-31, the consented extract of CN-30, the stand-in removal):

```bash
nvm use && npx jest tests/unit/contracts tests/unit/bill-analysis tests/unit/findings-report tests/unit/rules-access tests/unit/accuracy-runner
nvm use && npx jest --config jest.db.config.ts tests/db/rules-access tests/db/accuracy-runner
```

Performance tests (results are recorded, never block merge):

```bash
nvm use && FEEDBACK_INSIGHTS_PERF=short npx jest -c jest.feedback-insights-perf.config.ts tests/perf/feedback-insights
nvm use && FEEDBACK_INSIGHTS_PERF=short FEEDBACK_INSIGHTS_PERF_RESULTS=perf-results/feedback-insights-timing.jsonl npx jest --config jest.db.config.ts tests/db/feedback-insights/timing.test.ts
nvm use && FEEDBACK_INSIGHTS_PERF=full FEEDBACK_INSIGHTS_PERF_RESULTS=perf-results/feedback-insights-timing.jsonl npx jest --config jest.db.config.ts tests/db/feedback-insights/timing.test.ts   # heavy mix, nightly in CI
```

`FEEDBACK_INSIGHTS_PERF_STRICT=1` makes a timing miss fail the run. CI sets it only on the release-tag path, as cicd-pipeline stage 5 says.

End-to-end route checks on the production build:

```bash
nvm use && NEXT_TELEMETRY_DISABLED=1 npx playwright test tests/e2e/feedback-insights
```

Whole-project checks in Steps 13 and 23 (not unit-scoped, run only at those steps): `nvm use && npm run lint`, `nvm use && npm run format:check`, `nvm use && npm run typecheck`, `nvm use && npx jest --coverage`, `nvm use && npm run openapi:check`, `nvm use && npm run check:client-import`, `nvm use && npm run check:logic-digest`, `nvm use && NEXT_TELEMETRY_DISABLED=1 npx playwright test`.

## Test files

| Folder or file | Covers | Kind | Step |
|---|---|---|---|
| `tests/unit/feedback-insights/runner-smoke.test.ts`, `tests/db/feedback-insights/runner-smoke.test.ts`, `tests/perf/feedback-insights/perf-smoke.perf.test.ts` | runner readiness | smoke | 2 |
| `tests/unit/contracts/model/{shapes,registries,rulesAccessShapes}.test.ts`, `tests/unit/contracts/infra/logger.test.ts` | changed contract shapes, registry, CN-29, CN-38 | unit | 5 |
| `tests/unit/feedback-insights/model/` | stored shapes, 64 KB limit, `storedHour` and `deleteBy` | unit | 5 |
| `tests/db/feedback-insights/{migrations,roles}.test.ts` | migrations, idempotent roles, role attributes, no time columns | database | 5 |
| `tests/unit/contracts/infra/guardedSessionStore.test.ts`, `lateWriteGuard.test.ts` | CN-35, CN-36, R-05 | unit, security | 8 |
| `tests/unit/feedback-insights/store/` (`conformance.ts` and its in-memory run) | RecordStore semantics | unit | 8 |
| `tests/db/feedback-insights/{store,roleMatrix,hardening,clock}.test.ts` | the same suite on PostgreSQL; role matrix; hardening; R-13, R-14, R-17, Infra R-01 | database, security | 8 |
| `tests/unit/feedback-insights/{feedback,insurance,ratelimit,session}/` | W1 to W4, rate limiter, deletion budget; S1 to S4, S13, S14; NFR17.1 | unit | 10 |
| `tests/unit/feedback-insights/{routes,facade}/` and the updated `tests/unit/contracts/{standins,api,harness}/` | four routes, facade, NFR1.3 | unit, integration, security | 12 |
| `tests/unit/bill-analysis/views/clinicalTerms.test.ts` and updated rules-access tests | CN-30, CN-31; S6 | unit | 15 |
| `tests/unit/feedback-insights/record/` | RecordBuilder; S5, S7, S15, S16; property tests | unit, property | 17 |
| `tests/unit/feedback-insights/{consent,deletion,quality,integration,security}/` | W5 to W7; S8 to S12, S17 to S22; data inventory; log scan | unit, integration, security | 19 |
| `tests/e2e/feedback-insights/feedback-routes.spec.ts` | Origin, session, headers on the production build | end-to-end | 20 |
| `tests/unit/feedback-insights/telemetry/` | alert rules fire and clear | unit | 21 |
| `tests/perf/feedback-insights/routes.perf.test.ts`, `tests/db/feedback-insights/timing.test.ts` | NFR1.1, NFR1.2, NFR2.1, NFR14.1 to NFR14.3; R-15, R-19 | performance | 21 |
| `tests/unit/feedback-insights/architecture/`, `tests/db/feedback-insights/commands.test.ts` | import and credential boundaries; the four commands | architecture, database | 22 |

## Coverage targets

- **Floor.** At least 80% of lines, both project-wide (the existing `jest.config.ts` threshold) and for this unit's source (the unit-scoped command above). The floor is never lowered and no file is excluded to meet it.
- **Volume.** 10 to 15 tests per logical component: FeedbackRoutes, RateLimiter, FeedbackService, InsuranceCounter, SessionFeedbackStore, GuardedSessionStore, ConsentedRecordWriter, RecordBuilder, SessionDataDeleter, DeletionJob, QualityViewQuery, InsuranceTotalCommand, RecordStoreClient (each role client) and RecordStore (in-memory and PostgreSQL), plus the telemetry labels, the alert evaluator and the migration runner.
- **Each operation** has a happy-path test and at least two error or edge-case tests, taken from functional-spec section 10.
- **Every scenario** S1 to S22 has at least one named test, listed in `traceability.json` (Step 24).
- **Security tests** the NFRs ask for: role matrix and function hardening, time bounds, guarded writes after close, cross-session `NOT_FOUND`, Origin and rate limit, data inventory, log scan and the threshold of 5.
- **Performance tests** record their figures against the targets and never block merge.

## Mocking and stubbing

- **Clock.** Every module takes an injected clock. Tests use a fake clock to move time across the 90-day deletion, the minute rate-limit window, the 2 s, 5 s and 10 s deadlines and the job runner's ticks. Use no real `setTimeout` waits in unit tests.
- **Session store.** Use `InMemoryGuardedSessionStore` with a test wrapper that adds delays, failures and "stop answering" per operation. Two handles on one backing map stand in for two processes. Never mock `KeyedStore`; this unit does not use it.
- **Record store.** Unit tests use `InMemoryRecordStore`, with the same wrapper for delays and failures. The conformance suite runs unchanged against it and against PostgreSQL, so the in-memory store cannot drift from the real one.
- **Other units.** Unit tests pass typed fakes of `Pick<BillAnalysis, "viewCase" | "consentedExtract">` and `Pick<FindingsReport, "consentedExtract">`, built from the synthetic fixtures. Integration tests use the real bill-analysis and findings-report units through the container. Never import another unit's internals.
- **Session privacy.** The consented close is driven by a test helper that applies `CONSENTED_RECORD_POLICY` (4 attempts, waits of 1, 2 and 4 s on the fake clock), then calls `deleteSessionData`. The session-privacy stand-in is not changed.
- **Logger.** Capture log lines with the existing test sink of `contracts/server/log/logger.ts`. Call `clearLogValueValidators()` in `afterEach` only in tests that register checks, and re-register the units' labels before the next test.
- **PostgreSQL.** Database tests never mock `pg`; they use the throwaway container. Statement time-outs are tested with a test-only `pg_sleep` function, created by the test as the owner and dropped after.
- **Do not** write tests that pass regardless of the code, and do not stub the code under test.

## Test data

- **Synthetic only.** Every bill, extract, rating, record, hospital, city and term list is made up. No real or redacted bill is read, copied or used, in the repository or anywhere the AI assistant can reach.
- **Fixtures** live in `tests/fixtures/synthetic/feedback-insights/`:
  - extract builders for each scenario S1 to S22 (both consented extracts and the case view);
  - a record generator for the typical and heavy mixes, seeded so runs repeat;
  - small procedure-term and diagnosis-term lists;
  - the scrub corpus of made-up names, phones, UHIDs, PIN codes, emails and policy numbers.
  - `tests/fixtures/synthetic/rules-access/clinical-terms.json` holds the made-up launch lists.
- **Canaries** come from `scripts/synthetic-bills/canaries.ts`. The data-inventory and log-scan tests check that no canary reaches the record store or a log line.
- **No fixture under a digest path.** No test, fixture or generated file goes under a folder that `scripts/lib/logic-digest.mjs` lists.
- **Databases.** Each database test file gets its own throwaway database, which the harness drops at the end. Nothing is seeded into a shared database. Run results go to `perf-results/`, which is not committed.
- **Clean-up.** `npm run test:db:down` removes the container and its connection file when you are done.

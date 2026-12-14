# Unit Test Instructions — test-set-quality (U10), Bolts 24, 25 and 26

These instructions run the tests of test-set-quality only, in the order of the code generation plan:
- **Group 1:** Bolt 24, Steps 1 to 26.
- **Group 2:** Bolt 25, Steps 27 to 40.
- **Group 3:** Bolt 26, Steps 41 to 59.

Every command here names exact test paths or an exact config; none is a bare `npm test`. Synthetic bills only, ever. No real bill is placed in the repository, a fixture, CI, a developer machine or any environment.

## Setup

- **Node.** Run `nvm use` (Node v24.19.0 from `.nvmrc`). Export `NEXT_TELEMETRY_DISABLED=1` in the shell.
- **Dependencies.** `npm ci` from the committed lockfile. New exact pins: `@aws-sdk/client-s3` (Step 1), and `tar-stream` with `@types/tar-stream` (Step 50). After each addition run `npm audit` and `npm audit signatures`.
- **Jest, unit.** `jest.config.ts` (next/jest; testMatch `tests/unit/**`; global line floor 80). Unit, route, architecture, log-scan and alert tests live in `tests/unit/test-set-quality/`.
- **Jest, database.** `jest.db.config.ts` (testMatch `tests/db/**`, one worker, 120 s timeout).
  - The tests need two containers:
    - **PostgreSQL:** `npm run test:db:up` starts the throwaway server `postgres:18-alpine@sha256:0115267ab5a509022df9319c77be365cef335adb71556c75f60f5360ee247e71`, writes `.rules-access-test-db.json` and sets `RULES_ACCESS_TEST_DATABASE_URL`.
    - **S3-compatible emulator:** `npm run test:s3:up` starts RustFS pinned by digest (Q2) and writes `.test-set-s3.json`. It creates the pages bucket (versioned), the working bucket (unversioned), the lifecycle rules, and the web, job, export, render and restore-only credentials. It then runs the self-check and exits non-zero if the emulator does not enforce the policies.
  - `tests/db/test-set-quality/tsDbHarness.ts` creates one database per test file, applies `migrations/test-set/` with the unit's own runner, and signs in as each role with a password made in the run.
  - `tests/db/test-set-quality/s3Harness.ts` reads `.test-set-s3.json` and gives one client per credential.
  - Files that skip without the containers say why. In CI the containers are always up.
- **Jest, renderer.** `jest.renderer.config.ts` (testMatch `tests/renderer/**`, one worker, 120 s timeout).
  - Build the bundle first with `npm run renderer:build`.
  - The container-form tests need Docker. The process-form tests need Linux with systemd and sudo, with the units installed by `sudo renderer/launcher/install.sh`.
  - Without them the files skip with a reason. With `RENDERER_ISOLATION_REQUIRED=1`, as in CI, a skip fails.
- **Jest, performance.** `jest.test-set-quality-perf.config.ts` (testMatch `tests/perf/test-set-quality/**`, one worker). It needs both containers and the synthetic seed. Select the form with `TEST_SET_PERF_FORM=short` or `full`.
- **Playwright.** The existing `playwright.config.ts` builds and starts the production server. The test-set specs live in `tests/e2e/test-set-quality/`, use in-memory stores and the child-process renderer, and upload PNG pages only (Q14).
- **Credentials.** None are needed for unit, route or E2E tests. The database and S3 tests use credentials made inside the run on throwaway containers. No staging or production credential is ever used by a test. The restore-only credential exists only inside the emulator set-up and its tests.

## Commands (this unit only)

**Before the first test step (Step 2), verify the runner:**

```bash
nvm use
npx jest tests/unit/test-set-quality/runner-smoke.test.ts
npx jest -c jest.renderer.config.ts tests/renderer/runner-smoke.test.ts
npm run test:db:up
npx jest --config jest.db.config.ts tests/db/test-set-quality/runner-smoke.test.ts
```

**Unit, route, architecture, log-scan and alert tests:**

```bash
npx jest tests/unit/test-set-quality
```

**One layer at a time** (the folders named in the steps):

```bash
npx jest tests/unit/test-set-quality/contracts
npx jest tests/unit/test-set-quality/model
npx jest tests/unit/test-set-quality/store
npx jest tests/unit/test-set-quality/files
npx jest tests/unit/test-set-quality/render
npx jest tests/unit/test-set-quality/register tests/unit/test-set-quality/uploads tests/unit/test-set-quality/labels
npx jest tests/unit/test-set-quality/withdrawal tests/unit/test-set-quality/sink tests/unit/test-set-quality/jobs tests/unit/test-set-quality/restore
npx jest tests/unit/test-set-quality/import tests/unit/test-set-quality/promotion tests/unit/test-set-quality/dashboard tests/unit/test-set-quality/export
npx jest tests/unit/test-set-quality/routes
npx jest tests/unit/test-set-quality/architecture tests/unit/test-set-quality/logs
npx jest tests/unit/test-set-quality/alerts
```

**Coverage for this unit** (80% line floor; a gap is reported, never excluded):

```bash
npx jest tests/unit/test-set-quality --coverage --collectCoverageFrom='units/test-set-quality/**/*.ts' --coverageThreshold='{"global":{"lines":80}}'
```

**Database and S3 tests:**

```bash
npm run test:db:up
npm run test:s3:up
npx jest --config jest.db.config.ts tests/db/test-set-quality
npm run test:s3:down
npm run test:db:down
```

**Cross-unit edits:**
- **Steps 3, 4, 21, 41 and 42:** run these to show the edited units still pass.
- **Step 42:** CN-TQ6's lock test is in `promotionAndSync.test.ts`.

```bash
npx jest tests/unit/contracts
npx jest tests/unit/bill-analysis
npx jest tests/unit/rules-access
npx jest tests/unit/rules-access/changes/promotionAndSync.test.ts
npx jest --config jest.db.config.ts tests/db/rules-access
```

**Renderer:**

```bash
npm run renderer:lock
npm run renderer:build
npx jest -c jest.renderer.config.ts tests/renderer
```

**Timing and load:**

```bash
npm run test:db:up
npm run test:s3:up
npx tsx scripts/test-set-quality/make-fixtures.ts --seed 2000
TEST_SET_PERF_FORM=short npx jest -c jest.test-set-quality-perf.config.ts --runInBand tests/perf/test-set-quality
```

**End-to-end route checks on the production build:**

```bash
NEXT_TELEMETRY_DISABLED=1 npx playwright test tests/e2e/test-set-quality --list
NEXT_TELEMETRY_DISABLED=1 npx playwright test tests/e2e/test-set-quality
```

**Lint, types and generated files:**

```bash
npx eslint units/test-set-quality renderer scripts/test-set-quality tests/unit/test-set-quality tests/db/test-set-quality tests/renderer tests/perf/test-set-quality tests/e2e/test-set-quality
npx tsc --noEmit
npm run openapi:check
npm run check:logic-digest
```

`check:logic-digest` is expected to change exactly once, in Step 3, because of Q6. Record the new value in `code-summary.md` (Step 26), never in this file: any edit to this file after approval reopens Plan Approval.

## Test files

| Folder or file | Covers | Kind | Step |
|---|---|---|---|
| `tests/unit/test-set-quality/runner-smoke.test.ts` | Runner, facade import | Unit | 2 |
| `tests/unit/test-set-quality/config/` | Environment names, credential refusal, store-closed switch, test-setup decision refused in production | Unit | 1, 17, 20 |
| `tests/unit/test-set-quality/contracts/` | ID kinds, `testSetLineId`, access-log move, test-set list drift, strict schemas, `parseLabelledBill`, error texts, `checkClass` drift | Unit | 4, 42 |
| `tests/unit/test-set-quality/model/` | Entities, state machine, coverage report, differences order, `fillLineIds`, withdrawal plan, orphan decisions, restore rules, gate, dashboard figures, sizing, bitset | Unit | 6, 29, 45 |
| `tests/unit/test-set-quality/store/` | Shared store suite on the in-memory store | Unit | 11, 31, 47 |
| `tests/unit/test-set-quality/files/` | Keys, bucket choice, 95% quota, no-progress limit, in-memory versioning | Unit | 14 |
| `tests/unit/test-set-quality/render/` | Protocol, pool limits, queue, warm pool, timeout | Unit | 16 |
| `tests/unit/test-set-quality/register/`, `uploads/`, `labels/` | BR1 to BR5, BR9.6, BR10, S1 to S12 | Unit | 20 |
| `tests/unit/test-set-quality/withdrawal/`, `sink/`, `jobs/`, `restore/` | BR2, BR3.3, BR6, S13 to S19, job driver | Unit | 35 |
| `tests/unit/test-set-quality/import/`, `promotion/`, `dashboard/`, `export/` | BR7 to BR9, BR11.3, S20 to S23, R-14 | Unit | 51 |
| `tests/unit/test-set-quality/routes/bolt24.test.ts`, `bolt25.test.ts`, `bolt26.test.ts` | Origin, session, roles, step-up, body limits, schemas, headers, access-log entries, health | Route | 23, 37, 53 |
| `tests/unit/test-set-quality/architecture/` | ESLint boundaries and per-credential client rules | Architecture | 1, 20 |
| `tests/unit/test-set-quality/logs/` | Log scan with canary strings | Security | 20, 35, 51 |
| `tests/unit/test-set-quality/alerts/` | Alerts (a) to (l) fire and clear | Alert | 56 |
| `tests/unit/rules-access/routes/` (added cases) | Boundary file reply and binary body | Unit | 21 |
| `tests/unit/rules-access/changes/promotionAndSync.test.ts`, `tests/unit/rules-access/facade/` (added cases) | CN-TQ6 lock test, promotionBasis, checkAccess, stepUp | Unit | 42 |
| `tests/db/test-set-quality/runner-smoke.test.ts` | Database runner | Database | 2 |
| `tests/db/test-set-quality/migrations.test.ts`, `roles.test.ts`, `roleMatrix.test.ts` | Migrations from empty, failing migration, role settings, role matrix | Database | 8, 29, 45 |
| `tests/db/test-set-quality/store.test.ts` | Shared store suite on PostgreSQL | Database | 11, 31, 47 |
| `tests/db/test-set-quality/s3Policies.test.ts`, `recoveryPoint.test.ts` | Prefix matrix, old versions, restore-only credential | Database | 14 |
| `tests/db/test-set-quality/withdrawal.test.ts`, `sweep.test.ts`, `sink.test.ts`, `renderClaims.test.ts`, `restore.test.ts`, `quota.test.ts` | Deletions with retries, orphan sweep, idempotent sink, render claims, restore logic, quota refusal | Database | 31, 35 |
| `tests/db/test-set-quality/promotion.test.ts`, `exportClaims.test.ts`, `parts.test.ts`, `exportRace.test.ts` | One pending promotion, one build at a time, attempts and failed, atomic parts, the export race | Database | 47, 51 |
| `tests/db/rules-access/accessMigrations.test.ts` (added cases) | Migration 0005 | Database | 42 |
| `tests/renderer/renderer.test.ts`, `isolation.container.test.ts`, `isolation.process.test.ts`, `timing.test.ts` | Renderer output, both isolation forms, timing | Renderer | 16 |
| `tests/perf/test-set-quality/` | Short and full forms of performance-design section 9 | Performance | 57 |
| `tests/e2e/test-set-quality/bolt24.spec.ts`, `bolt25.spec.ts`, `bolt26.spec.ts` | Route checks on the production build | End to end | 24, 38, 54 |

## Coverage targets

- **80% line coverage** of `units/test-set-quality/**`, measured by the unit-scoped coverage command above. The floor is never lowered, and no file is excluded.
- **Code reached only by the database job.** `store/pg/**`, `files/s3/**`, the export claim and the final transaction are covered by `tests/db/test-set-quality/`. If they pull the unit figure below 80%, report the gap with the database-job results instead of excluding them, as feedback-insights did.
- **Renderer.** `renderer/src/**` runs in a separate process, so Jest coverage does not see it. Its shared protocol lives in `units/test-set-quality/render/protocol.ts` and is covered by unit tests; the renderer's behaviour is covered by `tests/renderer/`.
- **Cross-unit edits** keep their own unit's 80% floor: contracts, rules-access and bill-analysis are measured by the stage 1 Jest job.
- **Per component:** 10 to 15 tests. Every rule group BR1 to BR11 has a happy path and at least two edge or error cases. Each scenario S1 to S23 has at least one named test.

## Mocking and stubbing

- **rules-access** is a fake implementing the C13 interface from contracts. Its `authorize`, `checkAccess`, `promotionBasis` and `setCheckLive` can be scripted to allow, deny, answer `LIBRARY_CHANGED`, time out, or change the basis between two reads. The real rules-access is used only in route tests through the container, and in its own tests.
- **feedback-insights** `groupedRatings` is a fake that answers, refuses or waits past 15 s.
- **The LabelledBill validator** is the real `parseLabelledBill`, bound as in the container. A stub that refuses is used only to test the refusal path.
- **The renderer:**
  - unit tests use a fake transport that scripts outcomes (`ok`, `timeout`, `memory`, refused) and timings;
  - E2E uses the child-process transport;
  - only `tests/renderer/` uses the image and the launcher.
- **The clock** is injected everywhere. Fake-clock tests cover settle at 2 minutes and hourly, quarantine at 7 days and 1 hour, the 10-minute sink window, archive expiry at 1 hour, upload abandonment at 24 hours, the build takeover at 30 minutes, and the render reclaim at 10 minutes.
- **Stores:**
  - unit tests use the in-memory store and the in-memory object store, with `fault` and `delay` hooks;
  - database tests use the real PostgreSQL container and the emulator, never mocks.
- **Never mocked:** the error registry, the strict schemas, the ID maker, the logger's event list, and the boundary's header rules.

## Test data

- **Synthetic only.** Every bill, page, label, consent, reference code and result file is synthetic and carries `SYNTHETIC_NOTICE`. Reference codes and coverage labels are generated values, never names, phone numbers or addresses.
- **Fixtures.**
  - `scripts/test-set-quality/make-fixtures.ts` writes the small fixtures into `tests/fixtures/synthetic/test-set-quality/`:
    - PNG and one-page PDF pages;
    - the crafted PDFs (JavaScript, XFA, embedded file, launch action, embedded font, encrypted, two pages, memory bomb, slow page);
    - label envelopes;
    - C5 result files;
    - the deliberately failing migration.
  - Large files (25,000,000 bytes, 200 MB, 2 GiB) are generated at test time in a temporary folder and never committed.
- **Seeds.** `make-fixtures.ts --seed 2000` seeds 2,000 synthetic bills into the throwaway stores for the timing tests only.
- **Real-bill code paths** (`consented` and `beta` sources, uploads, labels, reconciliation, exports) are exercised with synthetic content under a residency decision with origin `test-setup`, on throwaway stores only. Production start-up refuses such a decision.
- **Canaries.** The log scan feeds the canary strings of `scripts/synthetic-bills/canaries.ts` through every operation and fails if any of them appears in a log line, an error or a response it should not be in.
- **Clean-up.** Each database test file drops its own database. `npm run test:s3:down` removes the emulator and its data. No test writes outside the repository's temporary folders and the throwaway containers.

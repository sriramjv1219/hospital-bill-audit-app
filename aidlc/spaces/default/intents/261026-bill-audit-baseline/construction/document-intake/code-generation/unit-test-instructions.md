# Unit Test Instructions — document-intake (U3), Bolts 27, 28, 29 and 30

These instructions run only document-intake's tests, in the order of the code generation plan:
- **Group 1:** Bolt 27, Steps 1 to 25.
- **Group 2:** Bolt 28, Steps 26 to 38.
- **Group 3:** Bolt 29, Steps 39 to 50.
- **Group 4:** Bolt 30, Steps 51 to 64.

Every command here names exact test paths or an exact config. None is a bare `npm test`. Only synthetic, script-generated files are ever used. No real bill, including a redacted one, is placed in the repository, a fixture, CI, a developer machine or any environment.

## Setup

- **Node.** Run `nvm use` (Node v24.19.0 from `.nvmrc`). Export `NEXT_TELEMETRY_DISABLED=1` in the shell.
- **Dependencies.** Run `npm ci` from the committed lockfile.
  - The app has no new dependency: `pg` and `@aws-sdk/client-s3` are already installed.
  - New exact pins in `renderer/package.json`: `@neslinesli93/qpdf-wasm` 0.3.1, and the `libheif-js` release that ships libheif 1.23.7 (Step 15).
  - After each addition run `npm audit`, `npm audit signatures`, `npm run renderer:lock` and `npm run check:versions`.
- **Jest, unit.** `jest.config.ts` (next/jest; testMatch `tests/unit/**`; global line floor 80). The unit, contract, route, architecture, log-capture, marker and alert tests live in `tests/unit/document-intake/`.
- **Jest, database.** `jest.db.config.ts` (testMatch `tests/db/**`, one worker, 120 s timeout).
  - The tests need two containers.
    - **PostgreSQL:** `npm run test:db:up` starts the throwaway server `postgres:18-alpine` pinned by digest, as for the other units.
    - **S3-compatible server:** `npm run test:s3:up` starts RustFS pinned by digest. `npm run test:s3:intake` then:
      - creates the unversioned intake bucket with its lifecycle;
      - creates the web and worker credentials and applies `infra/document-intake/s3-policies/`;
      - writes `.document-intake-s3.json` (git-ignored);
      - runs the self-check, and exits non-zero if the server does not enforce the policies.
  - `tests/db/document-intake/diDbHarness.ts` creates one database per test file. It creates the roles `di_owner`, `di_web`, `di_worker` and `di_migrate` from `infra/document-intake/roles.sql`, with passwords made in the run. It then applies `migrations/document-intake/` with the shared runner and signs in as each role.
  - `tests/db/document-intake/s3Harness.ts` reads `.document-intake-s3.json` and gives one client per credential.
  - Files that skip without the containers say why. In CI the containers are always up.
- **Jest, renderer.** `jest.renderer.config.ts` (testMatch `tests/renderer/**`, one worker, 120 s timeout).
  - Build the bundle first with `npm run renderer:build`.
  - The container-form tests need Docker.
  - The launcher-form tests need Linux with systemd and sudo. They need test-set-quality's units and this unit's `hbc-renderer-intake.socket`, `hbc-renderer-intake@.service` and `hbc-renderer.slice`, installed by `sudo renderer/launcher/install.sh`.
  - Without them the files skip with a reason. With `RENDERER_ISOLATION_REQUIRED=1`, as in CI, a skip fails.
  - **The qpdf route test runs first** (Step 15). If it fails, stop: nothing after Step 15 is built until the founder decides.
- **Playwright.** The existing `playwright.config.ts` builds and starts the production server. This unit's specs live in `tests/e2e/document-intake/` and use the in-memory profile and the child-process renderer (Q2, Q3).
- **Credentials.** Unit, route and E2E tests need none. The database and S3 tests use credentials made inside the run on throwaway containers. The probe tests use a token made in the test. No staging or production credential is ever used by a test.

## Commands (this unit only)

**Before the first test step (Step 2), verify the runners:**

```bash
nvm use
npx jest tests/unit/document-intake/runner-smoke.test.ts
npx jest -c jest.renderer.config.ts tests/renderer/document-intake/runner-smoke.test.ts
npm run test:db:up
npx jest --config jest.db.config.ts tests/db/document-intake/runner-smoke.test.ts
```

**All unit, contract, route, architecture, log-capture, marker and alert tests:**

```bash
npx jest tests/unit/document-intake
```

**One layer at a time** (the folders named in the steps):

```bash
npx jest tests/unit/document-intake/config tests/unit/document-intake/architecture
npx jest tests/unit/document-intake/contracts
npx jest tests/unit/document-intake/model
npx jest tests/unit/document-intake/store
npx jest tests/unit/document-intake/files
npx jest tests/unit/document-intake/render
npx jest tests/unit/document-intake/uploads
npx jest tests/unit/document-intake/types
npx jest tests/unit/document-intake/reading
npx jest tests/unit/document-intake/checklist
npx jest tests/unit/document-intake/deletion tests/unit/document-intake/jobs
npx jest tests/unit/document-intake/routes
npx jest tests/unit/document-intake/logs tests/unit/document-intake/marker
npx jest tests/unit/document-intake/alerts
```

**Coverage for this unit** (80% line floor; a gap is reported, never excluded):

```bash
npx jest tests/unit/document-intake --coverage --collectCoverageFrom='units/document-intake/**/*.ts' --coverageThreshold='{"global":{"lines":80}}'
```

**Database and S3 tests:**

```bash
npm run test:db:up
npm run test:s3:up
npm run test:s3:intake
npx jest --config jest.db.config.ts tests/db/document-intake
npm run test:s3:down
npm run test:db:down
```

**Renderer, intake modes and launcher:**

```bash
npm run renderer:lock
npm run renderer:build
npx jest -c jest.renderer.config.ts tests/renderer/document-intake
```

**Cross-unit edits.** Run these at the steps named, to show that the edited units still pass:
- **Steps 3 and 4:** the contracts and test-set-quality's re-exported protocol.
- **Step 7:** test-set-quality's migrations on the shared runner.
- **Steps 15 and 16:** test-set-quality's renderer tests, unchanged.
- **Steps 29 and 30:** bill-analysis, the reader adapter and the case-processing stand-in (CN-DI1).
- **Steps 39 and 40:** the case-processing stand-in (`recordReadResults`).
- **Step 60:** test-set-quality's alert tests on the shared evaluator.

```bash
npx jest tests/unit/contracts
npx jest tests/unit/test-set-quality
npx jest --config jest.db.config.ts tests/db/test-set-quality/migrations.test.ts
npx jest -c jest.renderer.config.ts tests/renderer --testPathIgnorePatterns=tests/renderer/document-intake
npx jest tests/unit/bill-analysis
npx jest tests/unit/test-set-quality/alerts
```

**End-to-end route checks on the production build:**

```bash
NEXT_TELEMETRY_DISABLED=1 npx playwright test tests/e2e/document-intake --list
NEXT_TELEMETRY_DISABLED=1 npx playwright test tests/e2e/document-intake
```

**Lint, types and generated files:**

```bash
npx eslint units/document-intake contracts renderer scripts/document-intake tests/unit/document-intake tests/db/document-intake tests/renderer/document-intake tests/e2e/document-intake
npm run typecheck
npm run openapi:check
npm run check:logic-digest
```

`check:logic-digest` is expected to change exactly once, in Step 29, because of the reader prompt change (Q8). Record the new value in `code-summary.md` (Step 38), never in this file: any edit to this file after approval reopens Plan Approval.

## Test files

| Folder or file | Covers | Kind | Step |
|---|---|---|---|
| `tests/unit/document-intake/runner-smoke.test.ts` | Runner, facade import | Unit | 2 |
| `tests/unit/document-intake/config/` | Environment names, process kind, credential refusal, beta refused in production, residency refusal | Unit | 1, 58 |
| `tests/unit/document-intake/architecture/` | ESLint boundaries, per-credential clients, renderer reached only through the client, no usage-reporting package | Architecture | 1 |
| `tests/unit/document-intake/contracts/` | New IDs, error codes and statuses, strict schemas, protocol re-export drift, `SessionLiveness` and `BetaConsentLookup` stand-ins, `listSessionKeyedEntities` registry | Unit | 4, 26, 40, 52 |
| `tests/unit/document-intake/model/` | States and transitions, limits, magic bytes, placement, key bounds, type table, page order, prompts, checklist table | Unit | 6, 28, 41 |
| `tests/unit/document-intake/store/` | Shared store suite on the in-memory store: lock, conditional updates, session scoping, pending replacement | Unit | 10, 32, 45 |
| `tests/unit/document-intake/files/` | Keys, streamed join and hash, 403 and 404 as absent, batch deletes | Unit | 12 |
| `tests/unit/document-intake/render/` | Permits, R-11 skip, tickets, burst label, client framing and bounds, 30 s kill and one retry, 80 s stop | Unit | 14 |
| `tests/unit/document-intake/uploads/` | S1, S4 to S9, S12, completion crash points 1 to 10, R-13, R-04, removal during a cut, resume | Unit | 20, 34 |
| `tests/unit/document-intake/types/` | Suggestion, correction by scope, refinement, not-a-hospital-document, confirm-type, S2, S3, S18, S21 | Unit | 28, 34 |
| `tests/unit/document-intake/reading/` | Protected PDFs, reading results, page order, re-uploads, skip, S10, S11, S13 to S17 | Unit | 47 |
| `tests/unit/document-intake/checklist/` | Checklist per stage, prompts, summary-bill help, S19, S20 | Unit | 59 |
| `tests/unit/document-intake/deletion/`, `jobs/` | Release, session deletion, beta hand-over, the sweep, S22 to S26, launch configuration | Unit | 59 |
| `tests/unit/document-intake/routes/bolt27.test.ts`, `bolt28.test.ts`, `bolt29.test.ts`, `bolt30.test.ts` | Boundary order, Origin, session, body limits, rate count, status codes, `no-store`, OpenAPI | Route | 22, 36, 49, 61 |
| `tests/unit/document-intake/logs/` | Log capture: no names, IDs, passwords, titles or text | Security | 20, 47, 59 |
| `tests/unit/document-intake/marker/` | The marker test, S27 | Security | 63 |
| `tests/unit/document-intake/alerts/` | Alerts (a) to (l) fire and clear | Alert | 61 |
| `tests/unit/bill-analysis/` (added cases) | `documents` input, `duplicatePages`, `summaryBillFileIds`, one-page PDF parts, `printedTitle` | Unit | 30 |
| `tests/db/document-intake/runner-smoke.test.ts` | Database runner | Database | 2 |
| `tests/db/document-intake/migrations.test.ts`, `roles.test.ts` | Migrations from empty and as no-ops, failing migration, role settings and rights | Database | 8, 32, 45, 59 |
| `tests/db/document-intake/store.test.ts`, `lock.test.ts` | Shared store suite on PostgreSQL, 21 parallel announcements, 5 s lock timeout, pending-replacement index | Database | 10, 32, 45 |
| `tests/db/document-intake/s3Policies.test.ts`, `byteStore.test.ts` | Policy matrix, absent-key delete, self-check, 25 MB streamed join memory | Database | 12 |
| `tests/db/document-intake/permits.test.ts` | Permits and tickets, `NOTIFY`, listening connection cut | Database | 14 |
| `tests/db/document-intake/deletion.test.ts`, `sweep.test.ts` | Keys before records, a full session deleted within 10 s, the sweep against both stores | Database | 59 |
| `tests/renderer/document-intake/routeTest.test.ts` | qpdf under `--permission` with `--password-file` (stop condition) | Renderer | 15 |
| `tests/renderer/document-intake/pdf.test.ts`, `clean.test.ts`, `password.test.ts`, `photos.test.ts`, `heic.test.ts`, `limits.test.ts` | Cutting, cleaning, producer-style PDFs, passwords, orientation and metadata, HEIC, memory and time limits | Renderer | 16 |
| `tests/renderer/document-intake/launcher.test.ts` | Process gone after timeout and close, intake socket limit, shared slice cap | Renderer | 16 |
| `tests/e2e/document-intake/bolt27.spec.ts`, `bolt28.spec.ts`, `bolt29.spec.ts`, `bolt30.spec.ts` | Route checks on the production build | End to end | 23, 37, 50, 62 |

## Coverage targets

- **80% line coverage** of `units/document-intake/**`, measured by the unit-scoped coverage command above. The floor is never lowered, and no file is excluded.
- **Code reached only by the database job.** `store/pg/**`, `files/s3/**` and the `NOTIFY` path are covered by `tests/db/document-intake/`. If they pull the unit figure below 80%, the gap is reported with the database-job results, as test-set-quality did, and never excluded.
- **Renderer.** `renderer/src/intake/**` runs in a separate process, so Jest coverage does not see it. The shared protocol in `contracts/server/renderer/protocol.ts` is covered by unit tests, and the renderer's behaviour by `tests/renderer/document-intake/`.
- **Cross-unit edits** keep their own unit's 80% floor. Contracts, bill-analysis and test-set-quality are measured by the stage 1 Jest job.
- **Per component:** 10 to 15 tests. Every rule group BR1 to BR11 has a happy path and at least two edge or error cases. Each scenario S1 to S27 has at least one named test.

## Mocking and stubbing

- **Other units through contracts interfaces:**
  - `BetaHandoverSink` is a fake that accepts, refuses, times out or waits past 30 s;
  - `SessionLiveness` is a fake answering `live`, `ended` or `unavailable`;
  - `BetaConsentLookup` is a fake answering consent or no consent.

  The contracts stand-ins are used only through the container, in route and E2E tests.
- **The renderer:**
  - unit tests use a fake streaming transport that scripts outcomes (`ok`, `timeout`, `memory`, `damaged`, a framing error, an oversize part) and timings;
  - E2E uses the child-process transport;
  - only `tests/renderer/document-intake/` uses the image and the launcher.
- **The clock** is injected everywhere. Fake-clock tests cover the 5 s lock and waits with the 250 ms re-read, the 10 s permit wait, 15 s dead tickets, 90 s leases, the 30 s working limit, the 80 s stop, the 30 s chunk abandonment, the 10 s burst window, 1-minute arrival rows and rate windows, the 5-minute sweep and the 24-hour cap.
- **Stores:**
  - unit tests use the in-memory record store, byte store and permits, with `fault` and `delay` hooks;
  - database tests use the real PostgreSQL container and the S3 server, never mocks.
- **Never mocked:** the error registry, the strict schemas, the ID maker, the logger's event list, the boundary's header and Origin rules, and the magic-byte checks.

## Test data

- **Synthetic only.** Every file, page, title, password, reference code and result is synthetic and carries `SYNTHETIC_NOTICE`.
- **Fixtures.** `scripts/document-intake/make-fixtures.ts` writes the small fixtures into `tests/fixtures/synthetic/document-intake/`:
  - 12-page PDFs titled "FINAL BILL", and shuffled, missing-page and duplicate-page PDFs;
  - PDFs with JavaScript, an attachment, launch, URI and XFA;
  - protected PDFs, user-password and owner-only;
  - producer-style PDFs (word-processor tagged, browser print, report writer with `/PieceInfo`, scanned, form fields);
  - photos with each EXIF orientation and with location data, HEIC photos, a renamed .docx and a ZIP.
- **Large files** (25,000,000 bytes and 25,000,001 bytes, 60-page and 50-megapixel files) are generated at test time in a temporary folder and never committed.
- **The marker.** The marker test (Step 63) generates its own marked files at run time and fails if the marker appears anywhere it should not.
- **Clean-up.** Each database test file drops its own database. `npm run test:s3:down` removes the S3 server and its data. No test writes outside the repository's temporary folders and the throwaway containers. Tests check that temporary folders are empty afterwards.

# Unit Test Instructions — internal-ui (U11), Bolts 40 and 41

These instructions run only internal-ui's tests and the cross-unit tests its changes touch, in the order of the code generation plan:
- **Group 1, foundations:** Steps 1 to 19.
- **Group 2, rule library and promotion (Bolt 40):** Steps 20 to 30.
- **Group 3, test set:** Steps 31 to 40.
- **Group 4, quality, admin, support and the checks (Bolt 41):** Steps 41 to 54.

Every command here names exact test paths or an exact config. None is a bare `npm test`. Only synthetic data is used: synthetic checks, changes, test bills, one-page PDFs and runs, all made by script or by the records fixture. No real bill, including a redacted one, is placed in the repository, a fixture, CI, a developer machine or any environment.

## Setup

- **Node.** Run `nvm use` (Node v24.19.0 from `.nvmrc`). Export `NEXT_TELEMETRY_DISABLED=1` in the shell.
- **Dependencies.** Run `npm ci` from the committed lockfile.
  - Step 1 upgrades `jest-environment-jsdom` (and through it `jsdom` and `parse5`), or records the findings as accepted.
  - New exact pins: `@radix-ui/react-dialog` and `@radix-ui/react-alert-dialog` (Step 16), `get-nonce` only if Step 16 needs it, and `recharts` (Step 41).
  - After each addition run `npm audit --audit-level=high`, `npm audit signatures`, `npm run check:findings` and `npm run check:versions`.
- **Jest, unit and component.** `jest.config.ts` (next/jest; testMatch `tests/unit/**`; global line floor 80). Step 2 adds `units/internal-ui/**`, `components/ui/**`, `contracts/shared/**` and `proxy.ts` to `collectCoverageFrom`. Component tests run in jsdom with Testing Library; server-only files run in the node environment.
- **Jest, database.** `jest.db.config.ts` (testMatch `tests/db/**`, one worker, 120 s timeout). Only the label-draft tests (Step 10) use it. `npm run test:db:up` starts the throwaway `postgres:18-alpine` server pinned by digest, as for the other units. Files that skip without the container say why; in CI the container is always up.
- **Playwright.** The existing `playwright.config.ts` builds and starts the production server with `APP_BUILD_PROFILE=skeleton` on port 3100 and the fake identity provider on 3101, one worker. Step 18 adds the `Synthetic E2E Admin` account (`ops` and `domain-admin`) to `SKELETON_STAFF_ACCOUNTS` and sets which specs run in the `desktop` and `phone` projects. This unit's specs live in `tests/e2e/internal-ui/`. The records they need are made through the internal tools API by `tests/e2e/internal-ui/records.ts` inside the run.
- **Credentials.** No test needs a real credential. Staff sign-in and the fresh second factor for step-up come from the fake identity provider in `tests/fixtures/synthetic/rules-access/fakeProviderServer.ts`. The database tests use credentials made inside the run on the throwaway container. No staging or production address or credential is ever used by a test.

## Commands (this unit only)

**Before the first test step (Step 2), verify the runners:**

```bash
nvm use
npx jest tests/unit/internal-ui
npx playwright test tests/e2e/internal-ui --project=desktop --list
```

Before Step 6 both answer that no tests were found, which is expected.

**All unit, component and architecture tests:**

```bash
npx jest tests/unit/internal-ui
```

**One layer at a time** (the folders named in the steps):

```bash
npx jest tests/unit/contracts/shared
npx jest tests/unit/internal-ui/eslintConfig.test.ts
npx jest tests/unit/internal-ui/access
npx jest tests/unit/internal-ui/policy tests/unit/internal-ui/proxy
npx jest tests/unit/internal-ui/ui
npx jest tests/unit/internal-ui/shell tests/unit/internal-ui/api tests/unit/internal-ui/stepup tests/unit/internal-ui/parts
npx jest tests/unit/internal-ui/rules tests/unit/internal-ui/library tests/unit/internal-ui/csv
npx jest tests/unit/internal-ui/testset tests/unit/internal-ui/uploads tests/unit/internal-ui/labelling
npx jest tests/unit/internal-ui/quality tests/unit/internal-ui/admin tests/unit/internal-ui/support
npx jest tests/unit/internal-ui/perf tests/unit/internal-ui/headerCheck.test.ts tests/unit/internal-ui/releaseGateHeader.test.ts
npx jest tests/unit/internal-ui/routeInventory.test.ts tests/unit/internal-ui/e2eHelpers.test.ts
```

**Coverage for this unit** (80% line floor; a gap is reported, never excluded):

```bash
npx jest tests/unit/internal-ui tests/unit/contracts/shared --coverage --collectCoverageFrom='units/internal-ui/**/*.{ts,tsx}' --collectCoverageFrom='components/ui/**/*.tsx' --collectCoverageFrom='contracts/shared/**/*.ts' --collectCoverageFrom='proxy.ts' --coverageThreshold='{"global":{"lines":80}}'
```

**Cross-unit edits.** Run these at the steps named, to show that the edited units still pass:
- **Step 1:** the whole Jest suite after the jsdom upgrade.
- **Steps 3 and 4:** contracts, rules-access and findings-report (re-exports of the moved names).
- **Step 6 and 7:** rules-access (role list on handlers, `resolveStaffSession`).
- **Step 8:** rules-access reads and routes, and the OpenAPI document.
- **Steps 9 to 11:** contracts error registry, the text catalogue and test-set-quality (drafts, routes, filters).
- **Step 12:** the family end-to-end specs after the app shell split.

```bash
npx jest
npx jest tests/unit/contracts
npx jest tests/unit/rules-access
npx jest tests/unit/findings-report
npx jest tests/unit/test-set-quality
npm run test:db:up
npx jest --config jest.db.config.ts tests/db/test-set-quality
npm run test:db:down
NEXT_TELEMETRY_DISABLED=1 npx playwright test tests/e2e --grep-invert internal-ui
```

**End-to-end checks on the production build:**

```bash
NEXT_TELEMETRY_DISABLED=1 npx playwright test tests/e2e/internal-ui --list
NEXT_TELEMETRY_DISABLED=1 npx playwright test tests/e2e/internal-ui --project=desktop
NEXT_TELEMETRY_DISABLED=1 npx playwright test tests/e2e/internal-ui/layout.spec.ts --project=phone
```

**Speed job, short form** (Step 50; misses are marked, not failing):

```bash
NEXT_TELEMETRY_DISABLED=1 npx tsx tests/perf/internal-ui/run.ts --short
```

**Lint, types and generated files:**

```bash
npx eslint units/internal-ui components/ui contracts/shared proxy.ts app/internal scripts/internal-ui tests/unit/internal-ui tests/e2e/internal-ui tests/perf/internal-ui
npm run typecheck
npm run openapi:check
npm run check:client-import
npm run check:logic-digest
```

`check:logic-digest` is expected to change exactly once, in Step 3, because the shared vocabulary file joins `LOGIC_PATHS` (R-12). No approved accuracy run exists yet, so nothing needs re-running. Record the new value in `code-summary.md` (Step 53), never in this file: any edit to this file after approval reopens Plan Approval.

## Test files

| Folder or file | Covers | Kind | Step |
|---|---|---|---|
| `tests/unit/contracts/shared/library.test.ts`, `logicDigestPaths.test.ts` | Browser-safe imports, same objects re-exported, `StaffId` parity, shared vocabulary in `LOGIC_PATHS` | Unit | 3 |
| `tests/unit/contracts/shared/format.test.ts` | `formatRupees`, `groupIndian`, IST date and time | Unit | 4 |
| `tests/unit/internal-ui/eslintConfig.test.ts` | Refused imports and globals for `contracts/shared`, `units/internal-ui`, `app/internal` pages and `components/ui`; no `"use cache"` | Architecture | 5 |
| `tests/unit/rules-access/routes/boundaryRoles.test.ts` | Role list on handlers: present, frozen, not enumerable | Unit | 6 |
| `tests/unit/rules-access/session/resolveStaffSession.test.ts` | Signed in, expired, idle-ended, unknown, store down; no access-log write | Unit | 7 |
| `tests/unit/rules-access/` (added cases), `tests/unit/rules-access/routes/` (added cases) | `readChange`, `listCatalogueEntries`, `readLabellingSettings`, the `list` filter | Unit, route | 8 |
| `tests/unit/contracts/errors/registry.test.ts` (added cases) | `DRAFT_STALE`, `DRAFT_TOO_LARGE` and their text | Unit | 9 |
| `tests/unit/test-set-quality/drafts/` | Create-only, stale, too large, author only, deleted with submit, freeze, withdrawal and leaving the set, 30-day sweep | Unit | 10 |
| `tests/db/test-set-quality/labelDrafts.test.ts` | The same on PostgreSQL; one access-log entry per staff session | Database | 10 |
| `tests/unit/test-set-quality/routes/` (added cases) | Labelling, labels, label-draft routes, filters, Origin and roles | Route | 11 |
| `tests/unit/internal-ui/access/` | `guardPage` answers, `returnTo` check, test (a) handler roles equal `x-roles`, test (b) page roles equal the union of operation roles | Unit | 6, 15 |
| `tests/unit/internal-ui/policy/`, `proxy/` | Policy text, each header-check rule pass and fail, matcher against every page, fresh nonce | Security | 13 |
| `tests/unit/internal-ui/ui/` | shadcn parts: roles, focus, sizes | Component | 16 |
| `tests/unit/internal-ui/shell/`, `api/`, `stepup/`, `parts/` | Shell, nav by role, `ApiClient` timeouts, retry, 401 kinds, 429 pause, step-up round trip, shared parts | Component | 17 |
| `tests/unit/internal-ui/e2eHelpers.test.ts` | Account picker fails on an unmet row; page classifier fails on No access and Not found | Unit | 18 |
| `tests/unit/internal-ui/rules/`, `library/`, `csv/` | Check pages, one-item forms, CSV reader, mappings, slicing, body size, changes, overdue, rule tools, runs, promotion (S1, S2, S5 to S7, S10, S11, S18, S20) | Component, unit | 20 to 27 |
| `tests/unit/internal-ui/testset/`, `uploads/`, `labelling/` | Lists, add a bill, uploader resends and margin, page pictures, identifier check, label form, drafts, reconciliation, withdrawal, quarantine (S3, S8, S9, S15, S16) | Component, unit | 31 to 39 |
| `tests/unit/internal-ui/quality/`, `admin/`, `support/` | Charts and figures tables, run page, dashboard, exports poller, accounts, access log, residency, Markdown view (S14, S19) | Component | 41 to 45 |
| `tests/unit/internal-ui/routeInventory.test.ts` | No page or route takes a family session ID, file ID, case ID or free-text search (S13) | Security | 45 |
| `tests/unit/internal-ui/perf/results.test.ts` | Result file shape; a miss is marked | Unit | 50 |
| `tests/unit/internal-ui/headerCheck.test.ts`, `releaseGateHeader.test.ts` | Header check against a local fake server; repeat after 60 s; not run; release gate passes only on passed | Unit | 51 |
| `tests/e2e/internal-ui/policy.spec.ts`, `privacy.spec.ts`, `a11y.spec.ts` | Every page: one policy header, no cache hit, `no-store`, `noindex`, nonce on every script, no violation; no storage, no prefetch, console canary; WCAG 2.2 AA | End to end | 18, 28, 39, 47 |
| `tests/e2e/internal-ui/<area>.spec.ts` | Happy path and No access per page area | End to end | 20 to 45, 49 |
| `tests/e2e/internal-ui/pageBudget.spec.ts`, `layout.spec.ts` | 300 KB or 500 KB of compressed script per page; 320 px, 200% text, 44 × 44 targets | End to end | 48 |
| `tests/perf/internal-ui/` | NFR1.1 to NFR1.7 timings | Speed | 50 |

## Coverage targets

- **80% line coverage** of `units/internal-ui/**`, `components/ui/**`, `contracts/shared/**` and `proxy.ts`, measured by the unit-scoped coverage command above. The floor is never lowered, and no file is excluded.
- **`async` Server Components** (the pages under `app/internal/` and the internal layout) cannot be run by Jest. They are covered by the Playwright specs; the client parts they render are covered by Jest.
- **Code reached only by the database job.** The PostgreSQL label-draft adapter is covered by `tests/db/test-set-quality/labelDrafts.test.ts`. If it pulls test-set-quality's figure below 80%, the gap is reported with the database-job results and never excluded.
- **Cross-unit edits** keep their own unit's 80% floor (contracts, rules-access, findings-report, test-set-quality), measured by the stage 1 Jest job.
- **Per component:** 10 to 15 tests. Every rule group BR1 to BR7 has a happy path and at least two edge or error cases. Each scenario S1 to S20 has at least one named test.

## Mocking and stubbing

- **The internal tools API** in component tests is a recording fake `ApiClient` that answers scripted bodies and error codes (`STEP_UP_REQUIRED`, `NOT_SIGNED_IN`, `RATE_LIMITED`, `VALIDATION_FAILED` with problems, `DRAFT_STALE` and the others). Route and end-to-end tests use the real routes on the in-memory stores, never this fake.
- **Other units** are reached only through the contracts container. `resolveStaffSession` is faked in `guardPage` unit tests and real in end-to-end tests.
- **The identity provider** is the existing fake provider in every end-to-end test; it gives a fresh second factor for step-up.
- **The clock** is injected or faked (Jest modern timers, Playwright `page.clock`) for the minute draft save, the 15/30/60 s request timeouts, the 60 s pause on 429, the 2, 4 and 8 s chunk resends and the 110-call margin, the 10 s export poll, the 60 s header-check repeat and the 30-day draft sweep.
- **Never mocked:** the error registry, the text catalogue, the shared library schemas, `policyRules`, `buildInternalPolicy`, the page-role tables, the CSV reader and the formula-safe download builder.

## Test data

- **Synthetic only.** Every check, change, reference item, test bill, label, page, run and export is synthetic and carries `SYNTHETIC_NOTICE` where the type allows.
- **Records fixture.** `tests/e2e/internal-ui/records.ts` makes, inside each run and through the internal tools API: the first check from `GET rules/checks`; a change proposed by the ops account; a synthetic test bill with one uploaded one-page PDF generated at run time; and a synthetic run imported with `POST accuracy-runs`. The quarantine detail page is the one named exemption from the per-page checks; its Jest render test covers it.
- **CSV fixtures.** Small synthetic CSV files under `tests/fixtures/synthetic/internal-ui/csv/` (quoted cells, line breaks in cells, formula-looking cells, every list). Files over 4 MiB and over 2,000 rows are generated at test time in a temporary folder and never committed.
- **Clean-up.** The end-to-end server's in-memory stores end with the run. The database test file drops its own database. No test writes outside the repository's temporary folders and the throwaway container. Screenshots and traces from failed runs contain synthetic data only.

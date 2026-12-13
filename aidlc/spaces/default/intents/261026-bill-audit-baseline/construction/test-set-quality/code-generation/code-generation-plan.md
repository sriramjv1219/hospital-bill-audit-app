# Code Generation Plan — test-set-quality (U10), Bolts 24, 25 and 26

This plan builds test-set-quality in three parts, one for each Bolt of M5:
- **Group 1 (Bolt 24, US9.1 and US9.2):** the register of test bills with sources, consents and coverage labels, the residency decision, redacted page uploads with their content checks, the sandboxed renderer, the identifier check, blind labelling and reconciliation.
- **Group 2 (Bolt 25, US9.3 and US9.5):** withdrawal with caches cleared and the 30-day backup expiry recorded, the beta hand-over sink with its quarantine, and the hourly jobs.
- **Group 3 (Bolt 26, US10.1 and US10.3, with the import half of US9.4):** the import of runner results, the promotion gate, the dashboard, the export for the offline runner, the alerts and the timing job.

The unit is too large for one pass (Q1). Each group is generated as its own pass and ends with a founder review stop and a founder commit. Within each group the steps follow the Testing Contract's order: implement a layer, then write and run its tests. The unit has no screens, because internal-ui (U11) builds them, so the frontend slot holds end-to-end route checks on the production build. Synthetic bills only, ever. No real bill is placed anywhere, in any environment, by any step.

## Sources

- Stage rules: `.claude/aidlc-common/stages/construction/code-generation.md` (Steps 1 and 2).
- Functional design: `construction/test-set-quality/functional-design/functional-spec.md` (W1 to W12, S1 to S23, section 10 change notes, section 13 RF1 and RF2), `rules.md` (BR1.1 to BR11.6), `entities.md`, `traceability.json`, `reviews/review-02.md` (Minors R-12, R-13, R-14).
- NFR requirements: `construction/test-set-quality/nfr-requirements/` (performance NFR1 to NFR2; reliability NFR3 and NFR6; security NFR7 to NFR19 with the role matrix; scalability NFR14; observability NFR18, NFR4.1, NFR13.1, NFR15.1; TS-1 to TS-11; NFR20.1; NFR21.1; change notes CN-TQ1 to CN-TQ7).
- NFR design: `construction/test-set-quality/nfr-design/` (security-design sections 1 to 14, reliability-design sections 1 to 11, performance-design sections 1 to 9, scalability-design, observability-design, logical-components, `reviews/review-02.md`).
- Infrastructure design: `construction/test-set-quality/infrastructure-design/infrastructure-specification.md` (including "Changes to earlier designs"), `monitoring-design.md` (alerts (a) to (l)), `cicd-pipeline.md` (stages 1 to 10, the job changes, section 8), `reviews/review-01.md`, `reviews/review-02.md` (Minors R-11 and R-12).
- Inception: `inception/user-stories/stories.md` (US9.1, US9.2, US9.3, US9.4, US9.5, US10.1, US10.3), `inception/delivery-planning/bolt-plan.md` (Bolts 24 to 26), `inception/units-generation/unit-of-work.md` (U10), `inception/contract-design/contract-summary.md` (C2, C5, C6, C13, C14; change notes up to CN-38).
- Precedent: `construction/feedback-insights/code-generation/code-generation-plan.md` and `unit-test-instructions.md`.
- Built code read for this plan:
  - contracts: `contracts/types/interfaces/units.ts`, `contracts/types/interfaces/c6.ts`, `contracts/server/schemas/operations.ts`, `contracts/server/schemas/shapes.ts`, `contracts/server/vocabulary/vocabulary.ts`, `contracts/server/ids/kinds.ts`, `contracts/server/errors/registry.ts`, `contracts/server/jobs/scheduledJobs.ts`, `contracts/server/routes/chunkBody.ts`, `contracts/standins/container.ts`.
  - rules-access: `units/rules-access/index.ts`, `units/rules-access/changes/promotion.ts`, `units/rules-access/store/store.ts`, `units/rules-access/model/library.ts`, `units/rules-access/routes/boundary.ts`, `migrations/0003_access.sql`.
  - bill-analysis: `units/bill-analysis/index.ts`, `units/bill-analysis/model/checks.ts`.
  - accuracy-runner: `units/accuracy-runner/shared/manifest.ts`, `units/accuracy-runner/runner/model/common.ts`, `units/accuracy-runner/runner/model/billFiles.ts`.
  - feedback-insights: `units/feedback-insights/store/migrate.ts`, `tests/db/feedback-insights/recordDbHarness.ts`.
  - Repository files: `scripts/lib/logic-digest.mjs`, `eslint.config.mjs`, `jest.config.ts`, `jest.db.config.ts`, `package.json`, `next.config.ts`, `.github/workflows/checks.yml`.
- Next.js 16 documents bundled in `node_modules/next/dist/docs/`: `01-app/01-getting-started/15-route-handlers.md`, `01-app/01-getting-started/08-caching.md`, `01-app/03-api-reference/03-file-conventions/route.md`, `01-app/03-api-reference/03-file-conventions/02-route-segment-config/`.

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

**How this plan applies it.**

- **Order in every group.** Each group runs these layers in order, implementing each one and then testing it:
  1. structure and contracts;
  2. data model, then its tests;
  3. migrations and the database, then their tests;
  4. data access, then its tests;
  5. business logic, then its tests;
  6. API, then its tests;
  7. end-to-end route checks on the production build;
  8. environment and build configuration;
  9. documentation.

  The runner is verified once, in Step 2, before the first test step, and the exact unit-scoped commands are recorded in `unit-test-instructions.md`.
- **Data model:** pure Jest tests for every entity schema, state machine and pure calculation, run in the stage 1 Jest job.
- **Data access:**
  - One store contract suite runs against the in-memory store in Jest and against the PostgreSQL store in the database job.
  - The file store's suite does the same against the in-memory object store and the S3-compatible emulator.
- **Business logic:** Jest unit tests with fakes for rules-access, feedback-insights, the renderer and the clock. Concurrency, races and the role matrix are tested in the database job against the real PostgreSQL container and the S3-compatible emulator.
- **API:** route tests call the Next.js route handlers in-process. They cover Origin, sessions, roles, step-up, body limits read before the body, strict schemas, headers and access-log entries.
- **Frontend slot:** Playwright checks of the internal routes against the production build (`next build` then `next start`), as in feedback-insights. There are no screens in this unit.
- **Performance:** the new `test-set-quality-performance` job, with `jest.test-set-quality-perf.config.ts`, measures against performance-design section 9. The renderer timing test runs in `renderer-checks`.
- **Security:**
  - the role and prefix matrix in the database job;
  - the renderer isolation tests in `renderer-checks`;
  - architecture checks through ESLint;
  - the log scan with canary strings;
  - the header tests;
  - the dependency audit and signature checks.
- **Coverage:** 80% line coverage on `units/test-set-quality/**`, measured by the unit-scoped command. Code reached only by the database job (`store/pg/**`, `files/s3/**`) is reported as a gap and never excluded from coverage. Cross-unit edits keep their own unit's 80% floor.
- **CI before merge:**
  - the stage 1 Jest job (unit, route, architecture and alert tests);
  - the database job (extended);
  - `renderer-checks`;
  - `test-set-quality-performance`;
  - Playwright.

  Every one of them is a required check.
- **Volume:**
  - 10 to 15 tests per component, for about 30 components in all: entities and state machine; coverage report; differences; gate; dashboard figures; config; IDs and vocabulary; access-log migration; store; file store; S3 policies; renderer pool; renderer isolation; registration; consent and residency; uploads; identifier check; labels; reconciliation; withdrawal; beta sink; jobs; orphan sweep; restore; import; promotion; settle; export build; export parts; routes per Bolt; alerts; performance.
  - Scenarios S1 to S23 each have at least one named test.
  - Every rule group BR1 to BR11 has a happy path and at least two edge or error cases.

## Story traceability

| Story | Acceptance criteria | Rules | Steps |
|---|---|---|---|
| US9.1 Register test bills with sources and consents | AC9.1.1, AC9.1.2, AC9.1.3, AC9.1.4, AC9.1.5, AC9.1.6 | BR1.1 to BR1.6, BR2.1, BR2.3, BR2.4, BR3.1, BR3.2, BR9.6, BR10.1, BR10.2, BR11.4, BR11.5 | 3 to 26 |
| US9.2 Blind labelling and reconciliation | AC9.2.1, AC9.2.2 | BR4.1 to BR4.7, BR5.1 to BR5.3 | 5, 6, 19, 20, 22, 23 |
| US9.3 Withdrawal | AC9.3.1, AC9.3.2, AC9.3.3, AC9.3.4 | BR6.1 to BR6.7, BR7.2, BR11.1 | 27 to 40 |
| US9.5 Beta hand-over | AC9.5.2, AC9.5.3 (AC9.5.1 N/A: family-ui and session-privacy) | BR2.2, BR2.3, BR2.5, BR2.6, BR2.7, BR3.3, BR11.6 | 27 to 40 |
| US9.4 Measure accuracy (import half; the run itself is accuracy-runner U12) | AC9.4.1, AC9.4.3, AC9.4.4, AC9.4.7 (AC9.4.2, AC9.4.5, AC9.4.6 N/A) | BR7.4, BR7.5, BR9.1, BR9.4, BR9.6 | 43, 48, 49, 51 |
| US10.1 Promote a check | AC10.1.1 to AC10.1.6 | BR8.1 to BR8.12 | 41 to 48, 51 to 54 |
| US10.3 Quality dashboard | AC10.3.1, AC10.3.2 | BR9.1 to BR9.5 | 43, 49, 51 to 54 |

**Rules to steps.**

| Rules | Implemented | Tested |
|---|---|---|
| BR1 (register, sources, coverage labels) | 5, 17 | 6, 20, 23 |
| BR2 (redaction, identifier check, quarantine) | 5, 18, 19, 33 | 6, 20, 35, 37 |
| BR3 (consent and reference codes) | 5, 17, 33 | 6, 20, 35 |
| BR4 (labels, line positions, LineId) | 5, 19 | 6, 20, 23 |
| BR5 (differences and reconciliation) | 5, 19 | 6, 20, 23 |
| BR6 (withdrawal) | 27, 30, 32 | 29, 31, 35, 37 |
| BR7 (import) | 43, 48 | 45, 51, 53 |
| BR8 (promotion) | 41, 43, 48 | 42, 45, 51, 53 |
| BR9 (dashboard, coverage report) | 5, 17, 43, 49 | 6, 20, 45, 51 |
| BR10 (residency) | 5, 17 | 6, 20, 23 |
| BR11 (access, logging, export) | 21, 22, 36, 41, 50, 52 | 23, 37, 42, 51, 53 |

**NFR identifiers to steps.**

| Identifiers | Steps |
|---|---|
| NFR1.1 to NFR1.6, NFR2.1, NFR2.2, NFR14.1 to NFR14.7 | 12, 15, 16, 34, 50, 57, 58 |
| NFR3.1 to NFR3.10, NFR6.1 | 7, 10, 12, 30, 32 to 35, 46, 48, 50, 51 |
| NFR7.1 to NFR7.14, NFR8.2 to NFR8.6 | 1, 7, 12 to 16, 18, 21 to 23, 28, 32, 36, 44, 50, 52 |
| NFR9.1, NFR19.1 (residency, processors) | 17, 48 |
| NFR13.1, NFR15.1, NFR18.1 to NFR18.4, NFR4.1 | 3, 22, 34, 55, 56 |
| NFR16.1 (only promote calls setCheckLive) | 1, 41, 48 |
| NFR20.1, NFR21.1 | every test step; 1 (no usage reporting) |
| TS-1 to TS-11 | 1, 3, 7, 12, 15, 21 |

## Ground rules for every step

- **Node and npm.** Run `nvm use` first (Node v24.19.0 from `.nvmrc`). Use `npm ci` and the committed lockfile. Every command runs with `NEXT_TELEMETRY_DISABLED=1`.
- **Next.js 16.** The installed version is 16.4.6, not 16.4.3 as the brief said. Read the bundled documents before writing a route:
  - `node_modules/next/dist/docs/01-app/01-getting-started/15-route-handlers.md`;
  - `08-caching.md`;
  - `03-api-reference/03-file-conventions/route.md`;
  - `03-api-reference/03-file-conventions/02-route-segment-config/`.

  `cacheComponents` is on. A GET handler that reads no request data may be prerendered, so every test-set GET, the health route included, reads request headers before anything else, as `internalBoundary` does. `params` is a Promise.
- **Routes.** Every test-set route file sits under `app/internal/api/` and only re-exports a handler from `units/test-set-quality/routes/handlers.ts`, built with rules-access's `internalBoundary` (TS-8, Q9). No route file holds logic.
- **Synthetic data only.**
  - Every fixture, seed, test and timing run uses synthetic bills marked with `SYNTHETIC_NOTICE`.
  - Real-bill code paths (`consented` and `beta` sources) are exercised only on throwaway stores, through a residency decision with origin `test-setup`. Production start-up refuses such a decision (NFR7.12).
  - No real bill is placed in the repository, CI, a developer machine, staging or production.
- **No bill data in shared caches.** File responses carry `Cache-Control: no-store`. The unit uses no `use cache`, no prerendered bill data and no module-level cache of bill content. The health route's 30-second answer holds `ok` or `degraded` only.
- **Unit boundaries.**
  - test-set-quality imports only `contracts/**`, with one exception: `units/test-set-quality/routes/**` may import `@/units/rules-access/routes/boundary` (Q9).
  - Other units arrive through their contract interfaces, injected by the container: rules-access (C13), feedback-insights (C12 `groupedRatings`), and bill-analysis's LabelledBill check through `LabelledBillValidator` (Q7).
  - The unit never imports accuracy-runner (Q8).
- **Dependencies.** New dependencies are exactly pinned and checked by `npm audit` and `npm audit signatures`:
  - `@aws-sdk/client-s3` (Apache-2.0, Step 1);
  - `tar-stream` and `@types/tar-stream` (MIT, Step 50).

  All of them are free. The emulator image is free and open source (Q2). No paid service is used.
- **Secrets and environment names.** These names are read only through `units/test-set-quality/config.ts`. Values come from the environment only, never from a file in the repository.
  - `TEST_SET_PROCESS` (`web` or `worker`)
  - `TEST_SET_APP_DATABASE_URL`, `TEST_SET_JOB_DATABASE_URL`, `TEST_SET_EXPORT_DATABASE_URL`, `TEST_SET_RENDER_DATABASE_URL`
  - `TEST_SET_MIGRATION_DATABASE_URL` (migration step only)
  - `TEST_SET_S3_ENDPOINT`, `TEST_SET_S3_REGION`, `TEST_SET_PAGES_BUCKET`, `TEST_SET_WORKING_BUCKET`
  - `TEST_SET_FILE_WEB_ACCESS_KEY_ID` and `TEST_SET_FILE_WEB_SECRET_ACCESS_KEY`, and the same pair for `JOB`, `EXPORT` and `RENDER`
  - `TEST_SET_PAGES_QUOTA_BYTES`, `TEST_SET_WORKING_QUOTA_BYTES`
  - `TEST_SET_RENDERER_TRANSPORT` (`child` or `socket`), `TEST_SET_RENDERER_SOCKET`
  - `TEST_SET_STORE_CLOSED`

  Start-up refuses a credential the process does not need: the web process holds only app and web; the worker holds only job, export and render. No restore-only credential name exists in code; that credential is used by hand and by the test set-up script only.
- **Random IDs** come only from `contracts/server/ids/newId.ts`. Derived IDs (the test-set LineId) come only from the contracts helper of Step 3.
- **Logs.**
  - Only events and fields on the contracts logger's list are allowed, with counts and IDs only.
  - No file bytes, labels, reference codes or coverage text are logged.
  - The log scan with canary strings (`scripts/synthetic-bills/canaries.ts`) runs in Steps 20, 35 and 51.
- **Quality bars.** Never lower a target, skip a test, widen a limit or exclude a file from coverage to make a step pass. A failing check stops the step.
- **Digest paths.** Do not edit any path in `scripts/lib/logic-digest.mjs` LOGIC_PATHS except `contracts/server/vocabulary/vocabulary.ts`, and that file only in Step 3, the one change Q6 needs. `npm run check:logic-digest` is run and its new value is recorded in Step 26. That change means a new accuracy run before any real-bill release, which cannot happen before the residency decision anyway.
- **No commits, pushes or branches by the developer agent.** The founder commits at each group's stop (Q1). CN-TQ6's rules-access change and its lock test land in the same commit (Group 3).

## Target layout

```text
units/test-set-quality/
  index.ts                     createTestSetQuality (C14 facade + C6 BetaHandoverSink)
  config.ts                    environment names, process kind, credential refusal, store-closed switch
  model/                       entities, state machine, coverage report, differences, gate, dashboard figures,
                               withdrawal plan, sweep rules, restore rules, part bitset (pure)
  store/
    store.ts                   TestSetStore port and transaction types
    inMemoryStore.ts
    migrate.ts                 own runner for migrations/test-set/ (Q5)
    pg/                        pool.ts, appClient.ts, jobClient.ts, exportClient.ts, renderClient.ts, pgStore.ts
  files/
    objectStore.ts             ObjectStore port, keys.ts, quota.ts, inMemoryObjectStore.ts
    s3/                        s3ObjectStore.ts, webClient.ts, jobClient.ts, exportClient.ts, renderClient.ts
  render/
    protocol.ts                request line, framed output (shared with renderer/)
    pool.ts                    RendererPool: 2 at a time, queue 10, 10 s wait, warm pool of 2
    transports/                childProcessTransport.ts, socketTransport.ts
    renderJob.ts
  register/                    registration, consent, residency decision, coverage report
  uploads/                     upload sessions, chunks, content checks, completion, page serving
  labels/                      identifier check, label submission, differences, reconciliation
  withdrawal/                  withdrawal by bill, by reference code, all bills of a consent
  sink/                        betaSink.ts (C6), quarantine, redaction of originals
  jobs/                        quarantineSweep.ts, withdrawalRetry.ts, promotionSettle.ts, orphanSweep.ts
  restore/                     restore checklist logic (steps 2, 4, 5, 6)
  import/                      C5 result import
  promotion/                   promote (two-read sequence), settle
  dashboard/                   dashboard figures, groupedRatings read
  export/                      start, claim job, builder, parts, export sweep
  health/                      health probe with 30-second answer
  routes/handlers.ts           TEST_SET_ROUTES built with internalBoundary
  telemetry/                   events and metric names
renderer/
  package.json, src/main.ts, src/render.ts   the sandboxed renderer (pdfjs-dist + @napi-rs/canvas)
  Dockerfile                   pinned Node base by digest, unprivileged user, read-only program folder
  build.mjs                    builds renderer-bundle.tgz
  launcher/                    hbc-renderer.socket, hbc-renderer@.service, install.sh (Q4)
  renderer.lock.json
migrations/test-set/           0001_roles.sql, 0002_register_and_labels.sql, 0003_withdrawal_sink_exports.sql,
                               0004_runs_promotions_exports.sql
migrations/0005_test_set_access.sql          (rules-access: access-log CHECK lists)
infra/test-set/s3-policies/    per-credential policy JSON and lifecycle JSON (reused by infrastructure code later)
monitoring/alerts/test-set-quality.yml
scripts/test-set-quality/      migrate.ts, test-s3.mjs, check-alerts.ts, restore.ts, make-fixtures.ts
app/internal/api/test-bills/..., test-set/health, residency-decision, exports/..., accuracy-runs, promotions, dashboard
contracts/server/vocabulary/accessLog.ts, testSet.ts
contracts/server/ids/testSetLineId.ts
contracts/server/jobs/jobDriver.ts
tests/unit/test-set-quality/   runner-smoke, config, contracts, model, store, files, render, register, uploads,
                               labels, withdrawal, sink, jobs, restore, import, promotion, dashboard, export,
                               routes, architecture, logs, alerts
tests/db/test-set-quality/     tsDbHarness.ts, s3Harness.ts and the store, matrix, race and sweep tests
tests/renderer/                isolation, renderer and timing tests
tests/perf/test-set-quality/
tests/e2e/test-set-quality/
tests/fixtures/synthetic/test-set-quality/
jest.renderer.config.ts, jest.test-set-quality-perf.config.ts
```

## Steps

### Group 1 — Bolt 24: register, consents, uploads, renderer, labels and reconciliation (US9.1, US9.2). Stop for your review after Step 26.

#### Structure and runner

- [x] **Step 1: Unit skeleton, import boundaries and production configuration skeleton (implement).** (TS-1, TS-9, NFR7.2, NFR7.3, NFR16.1, NFR21.1, NFR3.3)
  - Create the folders of the target layout. `index.ts` exports `createTestSetQuality(deps)`; every operation answers `NOT_IMPLEMENTED` until its step.
  - Write `config.ts`, which reads the environment names of the ground rules:
    - `TEST_SET_PROCESS` decides which credentials are needed;
    - any other test-set credential present stops start-up with a named refusal (no value printed);
    - `TEST_SET_STORE_CLOSED=1` sets a `storeClosed` flag read once at start-up.
  - ESLint: replace the minimal `units/test-set-quality/**` block with a feedback-insights-style block. Each rule:
    - imports only `contracts/**`, never the app or another unit, except `routes/**`, which may import only `@/units/rules-access/routes/boundary`;
    - `pg` only in `store/pg/**`, `store/migrate.ts` and `scripts/test-set-quality/**`;
    - `@aws-sdk/client-s3` only in `files/s3/**`;
    - each credential's client file only from its own module:
      - web client from `uploads/`, `labels/`, `withdrawal/`, `sink/`, `health/` and `export/parts`;
      - job client from `jobs/` and `restore/`;
      - export client from `export/builder` and `export/claim`;
      - render client from `render/renderJob.ts`;
    - `node:child_process` and `node:net` only in `render/transports/**`;
    - a call of `.checkAccess(` only in `export/`;
    - `.setCheckLive(`: narrow the existing `setCheckLiveSyntax` ignore from `units/test-set-quality/**` to `units/test-set-quality/promotion/**`;
    - the existing `groupedRatingsSyntax` ignore narrowed to `units/test-set-quality/dashboard/**`;
    - no usage-reporting package (the same pattern list as feedback-insights).
  - Add `@aws-sdk/client-s3` at an exact version. Run `npm audit` and `npm audit signatures`.

- [x] **Step 2: Verify the runner and record the unit-scoped commands.** (NFR20.1)
  - Add three smoke tests:
    - `tests/unit/test-set-quality/runner-smoke.test.ts`: imports `createTestSetQuality` and `config.ts` and asserts that one operation answers `NOT_IMPLEMENTED`;
    - `tests/db/test-set-quality/runner-smoke.test.ts`: uses `describeDb` from `tests/db/rules-access/dbHarness.ts`, so it skips with a reason when no database is up;
    - `tests/renderer/runner-smoke.test.ts`, with a new `jest.renderer.config.ts` (testMatch `tests/renderer/**`, maxWorkers 1, timeout 120 s).
  - Run `nvm use && npx jest tests/unit/test-set-quality/runner-smoke.test.ts` and `npx jest -c jest.renderer.config.ts tests/renderer/runner-smoke.test.ts`. Both pass.
  - Run `npx jest --config jest.db.config.ts tests/db/test-set-quality/runner-smoke.test.ts` after `npm run test:db:up`. It passes.
  - Check that the commands recorded in `unit-test-instructions.md` run exactly as written. If one has to change, stop and report it: any edit to that file after approval reopens Plan Approval.

#### Contracts (cross-unit, additive)

- [x] **Step 3: Contract additions for Bolt 24 (implement).** (FS section 10, CN-TQ1, CN-TQ7, BR4.7, TS-7; change notes CN-39, CN-40, CN-42, CN-47, CN-48, CN-51, CN-52)
  - **ID kinds** in `contracts/server/ids/kinds.ts`:
    - `UploadId` (`upl_`, random, inUrlPath true);
    - `ContributorConsentId` (`ccn_`, random, inUrlPath false);
    - `ExportId` (`exp_`, random, inUrlPath true), so all kinds exist before Group 3;
    - AccuracyRunId and PromotionId get `inUrlPath: true`, because their routes carry them.
  - **`contracts/server/ids/testSetLineId.ts`:** `testSetLineId(testBillId, page, line)` = `lin_` plus the first 22 base64url characters of SHA-256 over `testBillId|page|line`. It has the same LineId shape, carries no session meaning, and follows the FindingId exception precedent (BR4.7).
  - **`contracts/server/vocabulary/accessLog.ts` (Q6):**
    - it holds `ACCESS_LOG_ACTIONS` and `ACCESS_LOG_TARGET_TYPES`, moved from `vocabulary.ts`, which re-exports them unchanged for every importer;
    - add action `download`;
    - add target types `export`, `promotion`, `consent`, `residency-decision`.
  - **`contracts/server/vocabulary/testSet.ts` (Q8):**
    - `TEST_BILL_FORMATS` (`pdf`, `photo`), `CAPTURE_QUALITIES` (`digital`, `good`, `poor`) and `qualityFitsFormat`;
    - `BILL_FEATURES`, the `CoverageLabel` pattern and the page-file pattern, copied from accuracy-runner;
    - `TEST_BILL_SOURCES`, `TEST_BILL_STATES`, `BILL_TYPES`, `DELETION_EVENT_KINDS`, `SHORTFALLS`.
  - **Error registry and text catalogue.** Add `REAL_BILLS_NOT_ALLOWED`, `BETA_OFF`, `SAME_PERSON`, `LABELS_COMPLETE`, `LABELS_INCOMPLETE`, `ALREADY_RECONCILED` and `ALREADY_IN_FORCE`, with the statuses of functional-spec section 10. The Group 3 codes come in Step 41.
  - **`contracts/server/schemas/operations.ts` (CN-39, additive):**
    - typed, strict schemas replace `z.unknown()` in the C14 inputs for consent, labels and resolution;
    - new inputs: `RecordResidencyDecisionInput`, `CreateUploadInput`, `PutChunkInput`, `CompleteUploadInput`, `IdentifierCheckInput`, `SubmitLabelsInput`;
    - `SubmitLabelsInput` is the R-12 envelope: a LabelledBill without `lineId` fields plus `{ page, line }` per line.
  - **`contracts/types/interfaces/units.ts`:** the TestSetQuality interface gains the Bolt 24 operations with typed results.
  - **`LabelledBillValidator`** type in `contracts/types/interfaces/` (Q7, CN-51): `(value: unknown) => Result<LabelledBill-shaped value>`, with the shape named only as `unknown` output, so contracts do not depend on bill-analysis.
  - **bill-analysis, additive (Q7):**
    - a new file `units/bill-analysis/model/labelledBillParse.ts` (outside the digest) exports `parseLabelledBill(value)` over the existing strict `LabelledBill`;
    - `units/bill-analysis/index.ts` re-exports it;
    - no other bill-analysis file changes.
  - **Logger events (CN-48)** for Bolt 24: `test-set.bill-registered`, `test-set.upload-completed`, `test-set.upload-refused`, `test-set.render`, `test-set.labels-submitted`, `test-set.reconciled`, `test-set.health`, and the metric events of monitoring-design used in this group. All have count and ID fields only.

- [x] **Step 4: Contract tests.** (CN-39 to CN-52)
  - `tests/unit/test-set-quality/contracts/`:
    - ID kinds: prefixes unique, inUrlPath values as set, `testSetLineId` deterministic, different for each position, and matching the LineId shape;
    - the access-log list move: identical exports through `vocabulary.ts` and the new values present;
    - `testSet.ts` drift tests, one for each list against accuracy-runner's `common.ts` and `billFiles.ts` (tests may import accuracy-runner; the unit may not);
    - strict schemas refuse unknown fields with `UNLISTED_FIELD`;
    - `parseLabelledBill` accepts the synthetic fixture and refuses a missing `lineId`;
    - every new error code has a text and a status.
  - Run `npx jest tests/unit/contracts tests/unit/bill-analysis` so the existing suites still pass.

#### Data model and database

- [x] **Step 5: Data model for Bolt 24 (implement).** (BR1, BR2.1, BR2.3, BR2.4, BR3.1, BR3.2, BR4, BR5, BR9.6, BR10, entities.md)
  - **`model/`** holds zod strict schemas and types for these entities:
    - TestBill (states `awaiting-redaction`, `awaiting-check`, `in-set`, `withdrawn`, with the state machine of functional-spec section 4 as a pure transition function);
    - ContributorConsent;
    - ResidencyDecision (origin `staff` or `test-setup`);
    - BillFile (with `pagesRendered`, `renderClaimedAt`, `renderAttempts`);
    - UploadSession;
    - Label with PageLine and IssueLabel;
    - Reconciliation;
    - AnswerKey fingerprint;
    - DeletionEvent.
  - Pure functions:
    - `coverageReport(bills)` (BR9.6);
    - `differences(labelA, labelB)` in the fixed order page, line, cell, labelled-bill path, issue (BR5.1, NFR6.1);
    - `fillLineIds(envelope)` for R-12, which sets each `lineId` with `testSetLineId` from `{ page, line }` and then hands the bill to the injected validator;
    - `canRegisterReal(decision)` (BR10.2).

- [x] **Step 6: Data model tests.** (BR1 to BR5, BR9.6, BR10; S1 to S8)
  - `tests/unit/test-set-quality/model/`:
    - every transition allowed and refused;
    - coverage labels by the CoverageLabel pattern;
    - `qualityFitsFormat` refusals;
    - a synthetic bill starts `in-set`;
    - the difference order is fixed and gives the same output for the same input;
    - R-12: lineIds filled, then the strict check run, and a line with a duplicate position refused;
    - the residency decision with origin `test-setup` accepted only when the process is not production.

- [x] **Step 7: Own migration runner and the first two migrations (implement).** (NFR7.1, NFR7.2, NFR7.6, NFR7.10, Q5; infra role settings, R-13 timeouts, job connection limit 4)
  - `units/test-set-quality/store/migrate.ts`, a copy of the feedback-insights runner pattern: numbered files in `migrations/test-set/`, forward only, each file in one transaction with `SET LOCAL ROLE hbc_ts_owner`, its own migrations table `ts_schema_migrations`, refusal of a changed checksum, non-zero exit on failure. `scripts/test-set-quality/migrate.ts` is its command line.
  - `0001_roles.sql`:
    - creates the roles `hbc_ts_owner` (no login), `hbc_ts_app`, `hbc_ts_job`, `hbc_ts_export`, `hbc_ts_render` and the migration-owner login `hbc_ts_migrator`, guarded so it is a no-op if they exist (roles are cluster-wide);
    - `statement_timeout` 5 s for app, job and render, 15 s for export;
    - `lock_timeout` 5 s for app, job and render, 10 s for export;
    - `idle_in_transaction_session_timeout` 30 s;
    - connection limits: app 25, job 4, export 2, render 2, migrator 2.
  - `0002_register_and_labels.sql` creates:
    - the tables of Step 5's entities, with checks for every fixed list;
    - the indexes;
    - column-level grants per the security-design role matrix for these tables;
    - the trigger that refuses a label change after reconciliation.

- [x] **Step 8: Migration and role tests.** (NFR7.2, NFR7.10; cicd stage 4 "Migrations")
  - `tests/db/test-set-quality/tsDbHarness.ts` follows `recordDbHarness.ts`: one database per file on the throwaway server, `as(login)`, and passwords made in the run.
  - Tests:
    - `migrations.test.ts`: every file applies from empty and re-applies as a no-op, a changed checksum is refused, and a deliberately failing test migration (a fixture file under `tests/fixtures/synthetic/test-set-quality/migrations-failing/`) stops halfway, leaves the schema exactly as before and exits non-zero;
    - `roles.test.ts`: every timeout and connection limit read back from `pg_roles`;
    - `roleMatrix.test.ts` (Bolt 24 rows): each listed right succeeds and a sample of unlisted rights is refused.

#### Data access

- [x] **Step 9: Store port and in-memory store (implement).** (NFR3.8)
  - `store/store.ts` defines `TestSetStore`, with a `transaction(role, fn)` shape and the Bolt 24 reads and writes: register, consent, residency, files, uploads, labels, reconciliation, deletion events.
  - `store/inMemoryStore.ts` implements it with the same refusals, an injected clock and a `fault` hook, as feedback-insights's InMemoryRecordStore does.

- [x] **Step 10: PostgreSQL store (implement).** (NFR3.8, NFR7.2)
  - `store/pg/` builds one pool per role from its own URL (app, job, export and render clients in their own files) and maps database errors to `STORE_UNAVAILABLE` or the named refusal, never letting a raw error out.
  - Retries happen up to 3 times at 100, 200 and 400 ms with jitter, for connection errors and serialization failures only (reliability-design section 1).

- [x] **Step 11: Store tests.** (NFR3.8)
  - One shared suite `tests/unit/test-set-quality/store/storeContract.ts` runs against the in-memory store in Jest (`store.memory.test.ts`) and against the pg store in `tests/db/test-set-quality/store.test.ts`.
  - It covers every Bolt 24 operation, the refusals, the retry on an injected serialization failure, and `STORE_UNAVAILABLE` after the last retry.

- [x] **Step 12: File store (implement).** (NFR7.7, NFR8.6, NFR14.6; infra "two buckets", "95% working quota")
  - **`files/objectStore.ts`** is the port:
    - streamed put with SHA-256;
    - ranged get;
    - delete (missing counts as done);
    - list by prefix (job only);
    - a 5-second no-progress limit.
  - **`files/keys.ts`** builds every key: `bills/<id>/page-NN.*`, `bills/<id>/render/page-NN.png`, `quarantine/<id>/original.*`, `quarantine/<id>/render/page-NNN.png`, `quarantine/tmp/<uuid>`, `uploads/<uploadId>/<n>`, `exports/<exportId>/<g>.tar`, `health/probe`. `bills/` maps to the pages bucket; everything else maps to the working bucket.
  - **`files/quota.ts`** refuses a new original or page with `STORE_UNAVAILABLE` at 95% of the working quota, before any byte is stored.
  - **`files/inMemoryObjectStore.ts`** emulates versioning on the pages bucket, so the recovery-point rules can be unit tested.
  - **`files/s3/`** holds one client per credential over `@aws-sdk/client-s3`, with path-style addressing for the emulator.

- [x] **Step 13: S3-compatible emulator set-up, policies and self-check (implement).** (cicd section 2 "Choosing the S3-compatible server"; Q2; restore-only credential)
  - `scripts/test-set-quality/test-s3.mjs up|down` starts the RustFS image, pinned by digest, as a throwaway container with run-made root credentials. It writes `.test-set-s3.json` (git-ignored) and exports nothing else. It then:
    - creates the pages bucket with versioning and the working bucket without;
    - applies the lifecycle JSON from `infra/test-set/s3-policies/lifecycle-pages.json` and `lifecycle-working.json` (30-day old-version rule; prefix backstops; incomplete multipart clean-up);
    - creates the web, job, export, render and restore-only credentials with the policy JSON files in `infra/test-set/s3-policies/`.
  - Self-check at the end. The script exits non-zero unless:
    - a runtime credential's old-version read is refused;
    - the restore-only credential's old-version read succeeds;
    - the web credential's write under `exports/` is refused;
    - both lifecycle configurations read back exactly.
  - In `package.json`, `test:s3:up` and `test:s3:down` call the script. `test:db:up` is left unchanged.
  - Record the emulator's licence, its digest and the five selection criteria, with the result of each, in `infra/test-set/s3-policies/README.md`.

- [x] **Step 14: File-store tests.** (NFR7.7, NFR8.2 to NFR8.6, NFR14.6)
  - Unit tests in `tests/unit/test-set-quality/files/`: key building for every prefix, bucket choice, quota refusal at 95% and not at 94.9%, the no-progress limit with a stalled fake stream, and in-memory versioning.
  - Database job:
    - `tests/db/test-set-quality/s3Harness.ts`;
    - `s3Policies.test.ts`, the prefix matrix with one test per row. The refused sample includes: web writing under `exports/`; job reading a page; render deleting outside `*/render/`; any runtime credential listing or reading an old version.
    - `recoveryPoint.test.ts`: a deleted working-bucket object leaves no version, and a deleted page leaves a version that only the restore-only credential can read.

#### Business logic

- [x] **Step 15: The renderer, its image, its launcher and the pool (implement).** (NFR7.7, NFR1.2; security-design section 5; infra "renderer becomes its own image", "launcher and request ID on standard input"; Q4, Q14)
  - **`renderer/src/`** is a Node program using `pdfjs-dist` and `@napi-rs/canvas` at their pinned versions.
    - It reads one request line from standard input (`{ requestId, mode: "check" | "page", page? }`), then the file bytes.
    - It writes a framed answer: one JSON header line `{ requestId, outcome, pageCount?, flags? }`, then PNG bytes.
    - pdf.js options: `isEvalSupported: false`, `enableXfa: false`, `disableFontFace: true`, `useSystemFonts: false`, no scripting, no annotations or forms.
    - Rendering is at 150 dpi, capped at 4,000 pixels on the longer side.
    - It handles one file and then exits.
  - **`renderer/build.mjs`** builds `renderer-bundle.tgz` with esbuild and records its SHA-256.
  - **`renderer/renderer.lock.json`** and an `npm run renderer:lock` check that the exact versions are installed and that `@napi-rs/canvas` is the only native module.
  - **`renderer/Dockerfile`:** Node base pinned by digest, unprivileged user, read-only program folder, copies the bundle.
  - **`renderer/launcher/` (Q4):**
    - `hbc-renderer.socket` (`ListenStream=/run/hbc-renderer.sock`, `Accept=yes`, `SocketMode=0660`, group of the app user);
    - `hbc-renderer@.service`, with these settings:
      - `StandardInput=socket` and `StandardOutput=socket`;
      - `User=hbc-render`;
      - `PrivateNetwork=yes`;
      - `MemoryMax=1G` and `MemorySwapMax=0`;
      - `TasksMax=64`;
      - `ProtectSystem=strict` and `ProtectHome=yes`;
      - `NoNewPrivileges=yes`;
      - an empty `CapabilityBoundingSet=`;
      - `PrivateTmp=yes`;
      - a clean environment;
      - `RuntimeMaxSec=1300` (60 pages at 20 s plus margin);
    - `install.sh`, which installs both units and the bundle and prints their SHA-256.
  - **`units/test-set-quality/render/`:**
    - `protocol.ts`, shared by both sides;
    - `pool.ts`: at most 2 renderers in flight per process, a queue of 10, a 10 s wait that answers `STORE_UNAVAILABLE`, a warm pool of 2 started ahead with each one discarded after one file, and a 20 s per-page limit that kills the renderer and answers outcome `timeout`;
    - `transports/childProcessTransport.ts` for dev, test and E2E: `--permission` with read access to the bundle only, `--allow-addons`, `--max-old-space-size=512`, an empty environment;
    - `transports/socketTransport.ts` for the launcher socket. The container-form host transport is a hosting follow-up.

- [x] **Step 16: Renderer tests.** (NFR7.7, NFR7.13, NFR1.2; cicd stage 5)
  - **Unit tests** (`tests/unit/test-set-quality/render/`), against a fake transport:
    - protocol framing and its refusals;
    - 2 at a time, the 11th queued request refused, the 10 s wait;
    - the warm pool replaced after each file;
    - the timeout kill.
  - **`tests/renderer/`** (`jest.renderer.config.ts`), with synthetic PDFs from Step 17's fixture maker:
    - `renderer.test.ts`: PNG only, within 4,000 pixels; check mode reports page count and flags;
    - `isolation.container.test.ts`: `docker run --network none --memory 1g --memory-swap 1g --read-only --cap-drop ALL --pids-limit 64` on the built image, with no DNS and no TCP or UDP, a memory bomb ending in `memory`, a slow page ending in `timeout`, an empty environment, no file write, no child process, and crafted JavaScript, XFA, embedded-file, launch-action and embedded-font PDFs rendering without running anything or being refused in check mode;
    - `isolation.process.test.ts`: the same list through the systemd launcher on a Linux runner with systemd and sudo, plus a check that the app side holds none of the rights and only connects to the socket;
    - `timing.test.ts`: the short form at 1 MB, 5 MB and 25 MB pages; the full form adds a 60-page original.
  - On a machine without Docker or systemd, those files skip with a stated reason. In CI, `RENDERER_ISOLATION_REQUIRED=1` turns a skip into a failure.

- [x] **Step 17: Registration, consent, residency decision and coverage report (implement).** (BR1.1 to BR1.6, BR3.1, BR3.2, BR9.6, BR10.1, BR10.2, BR11.4, BR11.5; NFR9.1)
  - `register/`:
    - registration of synthetic bills, which start in-set and carry an answer-key fingerprint;
    - registration of `consented` bills, refused `REAL_BILLS_NOT_ALLOWED` unless a residency decision is in force;
    - a written consent with a reference code of 6 to 16 letters and digits, and no personal data;
    - recording the residency decision (ops with step-up), refused `ALREADY_IN_FORCE` when one is already in force;
    - the coverage report.
  - Every staff read and write goes through `authorize`, and its access-log entry is written by rules-access.
  - A launch start-up check in `config.ts` refuses a decision with origin `test-setup` when `NODE_ENV=production`. If `BETA_ENABLED` is on before a decision exists, start-up also refuses, unless the design already does this elsewhere; check rules-access launch first.
  - `scripts/test-set-quality/make-fixtures.ts` generates the synthetic fixtures into `tests/fixtures/synthetic/test-set-quality/`:
    - small PNG and one-page PDF pages carrying `SYNTHETIC_NOTICE`;
    - the crafted PDFs, written as plain PDF objects;
    - a two-page PDF;
    - an encrypted PDF;
    - labels in envelope form;
    - C5 result files for Group 3.

    Large files (25,000,000 bytes, 2 GiB) are generated at test time and never committed.

- [x] **Step 18: Upload sessions, content checks, completion and page serving (implement).** (BR2.1, CN-TQ1, NFR7.5, NFR7.7, NFR3.9, NFR8.6; security-design sections 3 to 5)
  - `uploads/`:
    - **Create a session:** declared chunk count and size; 24-hour expiry.
    - **Put a chunk:** 4 MiB at most, through the binary body of Step 21; a repeat is accepted only with the same length.
    - **Complete:**
      - checks the 95% quota first;
      - streams the chunks in order into `bills/<id>/page-NN.*`, computing SHA-256 and checking the signature;
      - for a PDF, runs the one-page check and the page render in one renderer call;
      - writes the BillFile only after the check passes.
    - **Failure handling:** a failed check deletes the object, the picture and the chunks; a failed insert deletes the object and the picture in the same request.
    - **Page serving:** `Content-Type` fixed by format, `nosniff`, `Content-Security-Policy: sandbox`, `no-store`, and `Content-Disposition: inline; filename="page-NN.png"`. Each page writes one access-log entry.
  - An original's page that has no picture yet is rendered on demand. This path is used in Group 2.

- [x] **Step 19: Identifier check, blind labels, differences and reconciliation (implement).** (BR2.3, BR2.4, BR4.1 to BR4.7, BR5.1 to BR5.3, FD R-12)
  - `labels/`:
    - **Identifier check** by a staff member other than the redactor, refused `SAME_PERSON` otherwise. A found identifier deletes the bill and its pages outright and writes DeletionEvent `identifier-found`.
    - **Label submission** is only for in-set bills.
      - Each staff member's label is blind to the other's.
      - A second label from the same person is refused `SAME_PERSON`.
      - A third label is refused `LABELS_COMPLETE`.
      - The R-12 envelope is turned into a LabelledBill by `fillLineIds`, then checked strictly by the injected `LabelledBillValidator` (Q7).
    - **Differences** are shown only after both labels exist.
    - **Reconciliation:**
      - refused `LABELS_INCOMPLETE` before two labels exist;
      - refused `ALREADY_RECONCILED` the second time;
      - each difference is resolved to label A, label B or an edited value, and the result is checked strictly again.

- [x] **Step 20: Business-logic tests for Bolt 24.** (S1 to S12, BR1 to BR5, BR9.6, BR10, BR11.4, BR11.5)
  - `tests/unit/test-set-quality/register/`, `uploads/`, `labels/` and `render/`, against the in-memory store, the in-memory object store, a fake renderer and a fake rules-access. Each scenario has a named test. The cases include:
    - real-bill refusal before the decision;
    - a test-setup decision refused at production start-up;
    - the quota refusal storing nothing;
    - an encrypted, two-page, JavaScript or embedded-file PDF refused `VALIDATION_FAILED` with its chunks deleted;
    - a withdrawn-meanwhile insert cleaning up in the same request;
    - SAME_PERSON on both the identifier check and labels;
    - the R-12 strict check after IDs are filled;
    - a reconciliation that leaves no difference unresolved.
  - `tests/unit/test-set-quality/logs/`: the log scan with canary strings over every Bolt 24 operation.

#### API

- [x] **Step 21: Internal boundary additions in rules-access (implement, then tests).** (TS-8, Q9; change note CN-50)
  - In `units/rules-access/routes/boundary.ts`, additively:
    - **`body: "bytes"`** reads through `readChunkBody` with the declared `maxBodyBytes` (4 MiB), refusing a `Content-Length` over the limit before reading.
    - **`InternalReply.file`** is `{ bytes | stream, contentType, filename }`:
      - the boundary sets `Content-Type` from a fixed list (`image/png`, `image/jpeg`, `application/x-tar`) and `Content-Disposition: inline` or `attachment` with the generated name;
      - for file replies only, `Content-Security-Policy: sandbox; default-src 'none'; frame-ancestors 'none'`;
      - `no-store` and `nosniff` as for every reply;
      - an `onComplete` callback that runs only after the stream finished without an abort (R-14).
  - Tests in `tests/unit/rules-access/routes/` cover both features, and the existing rules-access suite still passes (`npx jest tests/unit/rules-access`).

- [x] **Step 22: Bolt 24 routes and the health route (implement).** (C2, CN-40, CN-TQ1, CN-TQ7, NFR7.5, NFR7.14, NFR18.1)
  - `units/test-set-quality/routes/handlers.ts` exports `TEST_SET_ROUTES`. Route files under `app/internal/api/` re-export from it:
    - `test-bills` (GET list, POST register);
    - `test-bills/[testBillId]` (GET);
    - `test-bills/coverage` (GET);
    - `test-bills/[testBillId]/uploads` (POST) and `test-bills/[testBillId]/uploads/[uploadId]/chunks/[n]` (PUT, bytes);
    - `test-bills/[testBillId]/uploads/[uploadId]/complete` (POST);
    - `test-bills/[testBillId]/pages/[page]` (GET, file);
    - `test-bills/[testBillId]/identifier-check` (POST);
    - `test-bills/[testBillId]/labels` (POST);
    - `test-bills/[testBillId]/differences` (GET);
    - `test-bills/[testBillId]/reconciliation` (POST);
    - `residency-decision` (GET, POST);
    - `test-set/health` (GET).
  - Every state-changing route declares `changesState`, its body kind and its limit (64 KiB by default, 4 MiB for chunks and labels). Every staff route uses `rateLimit: "api"`.
  - `TEST_SET_STORE_CLOSED=1` makes every route answer `STORE_UNAVAILABLE` and makes health answer `degraded`.
  - **Health route:**
    - no session, no `authorize`, no access-log entry;
    - checks `SELECT 1` as the app role and reads `health/probe`, with a 1 s limit each;
    - computes the answer at most once every 30 seconds per process;
    - answers `{ "status": "ok" }` or `{ "status": "degraded" }` only;
    - reads request headers first, so it is never prerendered.
  - Regenerate the OpenAPI document (`npm run openapi:generate`).

- [x] **Step 23: Route tests for Bolt 24.** (NFR7.5, NFR7.14, NFR18.4)
  - `tests/unit/test-set-quality/routes/bolt24.test.ts`, calling the handlers in-process. Each route is checked for:
    - a foreign Origin answering 403 and no session answering 401;
    - a wrong role answering 403 with an access-log entry, and a missing step-up answering `STEP_UP_REQUIRED`;
    - an oversized `Content-Length` refused before the body is read, and a streamed body past the limit cut off;
    - `UNLISTED_FIELD` and `SCHEMA_VERSION_UNKNOWN`;
    - the security headers, and the file headers on pages;
    - one access-log entry per page served.
  - Health:
    - no session needed, no data in the answer, no entry written;
    - `degraded` with the file area down;
    - 100 calls within 30 s cause one query and one object read;
    - `degraded` when the store is closed.
  - `npm run openapi:check` passes.

#### Frontend slot: end-to-end route checks

- [x] **Step 24: Playwright route checks on the production build for Bolt 24.** (NFR7.5, NFR7.14)
  - `tests/e2e/test-set-quality/bolt24.spec.ts` runs against `next build` then `next start`, using the existing Playwright set-up and the rules-access test sign-in fixture. It checks:
    - health answers `ok` with `no-store`;
    - a test-set GET without a session answers 401 and is not prerendered (`x-nextjs-cache` absent);
    - a foreign-Origin POST answers 403;
    - a signed-in labeller registers a synthetic bill and reads it back.
  - It uses PNG pages only (Q14), with a test-setup residency decision through the container's test hook, on in-memory stores.

#### Environment and build configuration

- [x] **Step 25: CI and build configuration for Group 1.** (cicd stages 1 to 5; Q2, Q3, Q4)
  - **`package.json`:**
    - `test:db` appends `tests/db/test-set-quality`;
    - new scripts: `test:s3:up`, `test:s3:down`, `test-set-quality:migrate`, `renderer:build`, `renderer:lock`, `test:renderer` (`jest -c jest.renderer.config.ts tests/renderer`).
  - **`.github/workflows/checks.yml` `database` job:**
    - extend the path regex with `units/test-set-quality/`, `migrations/test-set/`, `tests/db/test-set-quality/`, `tests/unit/test-set-quality/`, `tests/fixtures/synthetic/test-set-quality/`, `scripts/test-set-quality/`, `contracts/server/store/` and `infra/test-set/`;
    - add `npm run test:s3:up` after `test:db:up`, then `npm run test:s3:down` in an `always()` step;
    - the test-set steps are skipped with "no test-set paths changed" when none match;
    - it still runs nightly.
  - **New `renderer-checks` job,** written like `reader-checks`. It keeps `contents: read` only (Q3) and always runs and reports, with the path filter of cicd section 2. Steps:
    1. check out, `nvm`, `npm ci`;
    2. `npm run renderer:lock`;
    3. `npm run renderer:build`, recording the bundle SHA-256; `docker build` once from `renderer/Dockerfile` and load it, recording the image ID;
    4. Trivy through `scripts/check-trivy.mjs` and `security/accepted-findings.json`;
    5. install the launcher units with `sudo renderer/launcher/install.sh` and run `RENDERER_ISOLATION_REQUIRED=1 npx jest -c jest.renderer.config.ts tests/renderer`;
    6. write `renderer-tested.json`, then upload it with the image tarball, the bundle and the timing results as artifacts for 30 days.

    `renderer-tested.json` holds the image ID, the bundle SHA-256, the SHA-256 of both launcher units, the commit, the run ID and "isolation tests passed". There is no publish step in this stage (Q3).
  - **`.gitignore`:** `.test-set-s3.json`, `renderer/dist/`, `renderer-bundle.tgz`.

#### Documentation and traceability

- [x] **Step 26: Documentation and traceability for Group 1.** (AC9.1.1 to AC9.1.6, AC9.2.1, AC9.2.2)
  - Update `units/test-set-quality/README.md` with the layout, environment names, credential refusal, the store-closed switch, the renderer forms and the launcher hash.
  - Record the new logic-digest value (Q6) and the OpenAPI change in `code-summary.md`. Never edit this plan (beyond ticking boxes) or `unit-test-instructions.md` after approval: both edits reopen Plan Approval.
  - Tick the steps.
  - Add the Group 1 rows of the test-to-AC table to `code-summary.md`.
  - Run the full unit-scoped set of `unit-test-instructions.md` (unit, coverage, database, renderer, E2E, lint, type check).
  - **Review stop.** The founder reviews Group 1 and commits it.

### Group 2 — Bolt 25: withdrawal, beta hand-over, quarantine and hourly jobs (US9.3, US9.5). Stop for your review after Step 40.

#### Data model and database

- [ ] **Step 27: Data model additions for Bolt 25 (implement).** (BR2.2, BR2.5 to BR2.7, BR3.3, BR6.1 to BR6.7, FD R-13; security-design sections 6, 7, 14)
  - `model/` adds these schemas:
    - WithdrawalRecord, with `withdrawnAt`, `completedAt` and `backupExpiresAt = withdrawnAt + 30 days`, recorded at withdrawal (AC9.3.2);
    - FileDeletionPending, with `attempts`;
    - BetaHandoverKey;
    - ExportArchive and ExportArchiveBill. They are created now because withdrawal locks them. The full field set is defined here: `generation`, `claimedAt`, `lastProgressAt`, `readyGeneration`, `attempts`, `partsServed`, `partCount`, states `building`, `ready`, `withdrawn`, `downloaded`, `expired`, `deleted` and `failed`.
  - Pure functions:
    - `withdrawalPlan(bill, archives, uploads)`, the list of records to change and keys to queue, including each archive's keys for generations 1 to its current generation;
    - `orphanDecision(key, row, now)`, the security-design section 7 table plus the export sweep rules, with the 1-hour grace;
    - the restore rules of reliability-design section 8, steps 4 to 6.
  - DeletionEvent kinds: `identifier-found`, `quarantine-expired`, `archive-withdrawn`, `archive-expired`, `upload-abandoned`, `lost-in-restore`. This settles FD R-13: sweep deletions are recorded as DeletionEvents.

- [ ] **Step 28: Migration 0003 (implement).** (NFR7.2, NFR7.10, NFR8.2 to NFR8.6)
  - `migrations/test-set/0003_withdrawal_sink_exports.sql` creates the tables of Step 27 with their checks and indexes. It also sets:
    - the `renderAttempts` and `pagesRendered` columns, with the render role's column grant;
    - column grants per the security-design role matrix: web inserts ExportArchive and ExportArchiveBill and updates the state to `withdrawn`, `downloaded` or `deleted`; the job role deletes closed rows; the export role moves `building` to `ready` or `failed`;
    - no role may delete a DeletionEvent.

- [ ] **Step 29: Data model and migration tests for Bolt 25.** (BR6, BR2.6; S13 to S17)
  - Unit tests:
    - `withdrawalPlan` for every bill state, including archives in each state;
    - every row of the orphan decision table, including the 1-hour grace and the current generation of a `building` row never being deleted;
    - the restore rules.
  - Database tests: 0003 applies from empty and re-applies as a no-op; `roleMatrix.test.ts` gains the Bolt 25 rows, including that no role can delete a DeletionEvent.

#### Data access

- [ ] **Step 30: Store additions for Bolt 25 (implement).** (NFR3.6, NFR3.10, R-03)
  - In-memory and pg stores gain:
    - **Withdrawal transaction:** it first selects every ExportArchive named by the bill in ExportArchiveBill `FOR UPDATE`, in exportId order. It then changes the bill, the labels, the reconciliation and the links, sets those archives and open uploads to `withdrawn`, and inserts the FileDeletionPending rows, all in one transaction.
    - **FileDeletionPending** reads and removals.
    - **BetaHandoverKey** insert, with retry detection inside 10 minutes and replacement after 10 minutes, in one transaction.
    - **Sweep queries for the job role:** originals past `deleteBy`, uploads past `expiresAt`, archives past `expiresAt`, BetaHandoverKey rows older than 10 minutes, and closed rows past their keep time.
    - **Render claim for the render role:** one original with `pagesRendered` below its page count, no claim younger than 10 minutes and `renderAttempts` below 3. The claim sets `renderClaimedAt` and raises `renderAttempts`.

- [ ] **Step 31: Store tests for Bolt 25.** (NFR3.6, NFR3.10)
  - The shared store suite gains the Bolt 25 operations.
  - Database tests:
    - `withdrawal.test.ts`: archive locks taken in order, records and pending rows atomic, a crash mid-transaction leaving everything;
    - `sink.test.ts`: two identical hand-overs at once leave one bill, and identical bytes 11 minutes later make a second;
    - `renderClaims.test.ts`: a task that dies is claimed again after 10 minutes, and after 3 claims the original is not claimed and is counted as gave-up.

#### Business logic

- [ ] **Step 32: Withdrawal (implement).** (BR6.1 to BR6.7, BR7.2, BR11.1, AC9.3.1 to AC9.3.4, NFR8.2 to NFR8.5)
  - `withdrawal/`:
    - **Three entry points:** by bill; by reference code, which withdraws every bill of that consent and marks the consent withdrawn so it can back no new bill (BR6.6); and all bills of a consent.
    - **Order of work:** the records transaction of Step 30 runs first; the web app then deletes the files in the same request; a failure is left to the hourly retry.
    - **Caches** are cleared by deleting every rendered picture and every upload chunk. No other cache of bill content exists (ground rules).
    - **The record** stores `backupExpiresAt` at withdrawal. The answer names it, so staff can tell the contributor when the last backup copy expires (AC9.3.2).
    - **Accuracy runs** that included the bill are marked for the dashboard (BR7.2), once Group 3 builds them.
  - The withdrawal routes write one access-log entry per withdrawal, with target type `withdrawal`.

- [ ] **Step 33: Beta hand-over sink, quarantine and redaction of originals (implement).** (BR2.2, BR2.3, BR2.5 to BR2.7, BR3.3, BR11.6, NFR3.10, NFR7.7(b); C6 change note CN-41)
  - **Contract (C6, additive):** the `acceptBetaOriginal` answer gains `referenceCode`. Update `contracts/types/interfaces/c6.ts`, its schema and the DocumentIntakeStandIn, which ignores the new field.
  - **`sink/betaSink.ts`:**
    - **Refusals:** `BETA_OFF` when beta is off; `REAL_BILLS_NOT_ALLOWED` without a residency decision; `STORE_UNAVAILABLE` at 95% of the working quota, before storing anything.
    - **Content check:** the signature only (PDF, PNG or JPEG), with 25,000,000 bytes and 60 pages at most for a PDF.
    - **Hand-over:**
      - stream to `quarantine/tmp/<uuid>` computing SHA-256;
      - in one transaction, insert BetaHandoverKey, copy to `quarantine/<id>/original.*`, and write the beta ContributorConsent with a generated 10-character reference code, the bill (`awaiting-redaction`) and the BillFile (`deleteBy = storedAt + 7 days`);
      - a retry within 10 minutes answers the earlier IDs and deletes the temporary object.
  - **Quarantine view for ops:** list and open an original's pages, rendered or rendered on demand, never listed elsewhere or labelled (BR2.5).
  - **Redaction of an original:** ops uploads redacted pages with Step 18's flow; saving them removes the original's BillFile rows and queues the original and its pictures; the bill goes to `awaiting-check`.
  - **Container:** test-set-quality becomes the default `betaSink` in `contracts/standins/container.ts`, unless an override is given.

- [ ] **Step 34: Jobs, job driver, store-closed switch and restore logic (implement).** (NFR3.7, NFR2.2, NFR3.3; reliability-design sections 7 and 8; Q13; change note CN-49)
  - **`contracts/server/jobs/jobDriver.ts` (additive):** `startJobDriver(runner, { intervalMs: 60_000, clock })` calls `runner.runDue()` every 60 s and never awaits the previous call. case-processing adopts it later.
  - **`jobs/quarantineSweep.ts`** (`test-set-quarantine-sweep`, 1 h, job role):
    - deletes originals past `deleteBy`, with bill and consent, and DeletionEvent `quarantine-expired`;
    - abandons uploads past 24 hours (`upload-abandoned`);
    - expires archives (`archive-expired`);
    - runs the orphan sweep over `bills/`, `quarantine/`, `uploads/` and `exports/` with the 1-hour grace;
    - deletes BetaHandoverKey rows older than 10 minutes;
    - deletes closed rows past their keep time;
    - emits `test_set_quarantine_past_due` and `test_set_render_gave_up`.
  - **`jobs/withdrawalRetry.ts`** (`test-set-withdrawal-retry`, 1 h): works through FileDeletionPending, raising `attempts` and removing a row once its delete is confirmed or the object is missing. It sets `completedAt` when a withdrawal has no rows left, and emits `test_set_withdrawal_oldest_age_s`.
  - **`render/renderJob.ts`** (`test-set-render`, 1 min, render role):
    - claims one original and starts a background task, then returns;
    - the task renders the remaining pages in order, writes each picture, raises `pagesRendered` and refreshes `renderClaimedAt`;
    - it re-reads the BillFile after each write and stops, deleting the picture it just wrote, if the row is gone.
  - All jobs register through `caseProcessing.runner.register` in the container. With `storeClosed` they do nothing.
  - **`restore/` and `scripts/test-set-quality/restore.ts`** hold the automated parts of the checklist. Steps 1 and 7 (closing the store, restoring from backups) stay by hand. The automated parts are:
    - re-apply every WithdrawalRecord and DeletionEvent;
    - apply withdrawals from an access-log export file;
    - step 4: a missing original deletes the bill and consent with `lost-in-restore`;
    - step 5: return to awaiting the check every bill whose identifier check is in the access log after the backup;
    - step 6: delete objects with no row, and everything under `exports/`.

- [ ] **Step 35: Business-logic, job and concurrency tests for Bolt 25.** (S13 to S19; reliability-design section 11; cicd stage 4)
  - **Unit tests, with a fake clock:**
    - withdrawal by bill, by reference code and for all bills;
    - the reference-code withdrawal blocking a new bill;
    - `backupExpiresAt` at exactly 30 days;
    - the sink's retry window at 9:59 and 10:00 minutes;
    - `BETA_OFF`;
    - the quota refusal;
    - quarantine at 7 days (deleted, no alert) and surviving a sweep past 7 days (alert event);
    - upload abandonment at 24 hours;
    - the job driver not awaiting (a 10-minute fake hourly job does not delay a one-minute job or cause a missed run);
    - `storeClosed` making the sink refuse and the jobs do nothing;
    - the log scan with canaries.
  - **Database tests** (`withdrawal.test.ts`, `sweep.test.ts`, `restore.test.ts`, `quota.test.ts`), against both containers:
    - the file area down for one run during each deletion kind, then the retry finishing;
    - a withdrawal during a render, during an upload completion, and a sink crash after its temporary write, each leaving no file after the next sweep, with nothing younger than 1 hour removed;
    - the restore logic against a synthetic store with a withdrawal, an identifier check and a beta hand-over after the backup;
    - the 95% quota refusal storing nothing.
  - Files that inject at set points or move the fake clock across transactions run one at a time. `jest.db.config.ts` already runs one worker.

#### API

- [ ] **Step 36: Bolt 25 routes (implement).** (C2, CN-40, BR11.1, BR11.6)
  - `test-bills/[testBillId]/withdrawal` (POST);
  - `withdrawals` (POST, by reference code; ops with step-up);
  - `quarantine` (GET list, ops);
  - `quarantine/[testBillId]/pages/[page]` (GET, file, one access-log entry per page);
  - `quarantine/[testBillId]/redaction` (POST, completes the redaction).

  Each route re-exports from `TEST_SET_ROUTES`. Regenerate the OpenAPI document.

- [ ] **Step 37: Route tests for Bolt 25.** (NFR7.5, BR11.1)
  - `tests/unit/test-set-quality/routes/bolt25.test.ts` covers the Step 23 checks for every new route, and also:
    - the support role refused everywhere;
    - originals reachable only through the quarantine routes, and only by ops;
    - the withdrawal answer naming `backupExpiresAt`;
    - `STORE_UNAVAILABLE` with the store closed.

#### Frontend slot: end-to-end route checks

- [ ] **Step 38: Playwright route checks for Bolt 25.**
  - `tests/e2e/test-set-quality/bolt25.spec.ts` checks, on the production build:
    - a synthetic beta hand-over through the stand-in document-intake with beta on and a test-setup decision;
    - the quarantine list visible to ops only;
    - a withdrawal by reference code answering with the backup expiry;
    - quarantine page responses carrying `Content-Security-Policy: sandbox` and `no-store`.

#### Environment and build configuration

- [ ] **Step 39: Configuration for Group 2.**
  - The `database` job runs the new test-set files; no new job is needed.
  - The container registers the three jobs of this group and the default `betaSink`.
  - `units/test-set-quality/README.md` gains the restore script usage, with synthetic stores only.

#### Documentation and traceability

- [ ] **Step 40: Documentation and traceability for Group 2.** (AC9.3.1 to AC9.3.4, AC9.5.2, AC9.5.3)
  - Tick the steps.
  - Add the Group 2 rows to the test-to-AC table in `code-summary.md`.
  - Run the full unit-scoped set.
  - **Review stop.** The founder reviews Group 2 and commits it.

### Group 3 — Bolt 26: import, promotion, dashboard, export, alerts and timing (US10.1, US10.3, the import half of US9.4). Final stop after Step 59.

#### Contracts and rules-access (cross-unit)

- [ ] **Step 41: Contract and rules-access changes for Bolt 26 (implement).** (FS section 10, CN-TQ5, CN-TQ6, FD R-14, RF1 A, NFR16.1; change notes CN-43 to CN-46, Q10, Q15)
  - **Errors:** add `RUN_BILLS_INVALID`, `ALREADY_IMPORTED`, `SERVICE_NOT_APPROVED`, `LIBRARY_CHANGED` (409) and `EXPORT_TOO_LARGE`.
  - **C13 `promotionBasis(checkId, sinceVersion)` (Q10):**
    - it answers `{ versionInForce, lastNonPromotionVersion, changedSinceRun, checkState, promotionRecordId? }`;
    - `changedSinceRun` is true only when a version whose change kind is not `promotion` was published after `sinceVersion` (RF1 A);
    - `lastNonPromotionVersion` lets the caller test any other run's version from the same read.
    - It is implemented in `units/rules-access/index.ts` and in both stores (`latestNonPromotionVersion()`, `checkState(checkId)`).
  - **CN-TQ5:**
    - `authorize` gains an optional `stepUp: { withinSeconds }`;
    - new `checkAccess({ staffId, staffSessionId, roles, action, targetType, targetId, stepUpWithinSeconds })` answers allow or deny without writing an entry, for export parts 2 onwards;
    - this goes in the gate and the facade.
  - **CN-TQ6:**
    - `SetCheckLiveInput` gains a required `expectedVersionInForce`;
    - in `units/rules-access/changes/promotion.ts`, inside `withLibraryLock`, `tx.latestVersion()` is compared with it before `proposeAndApprove`, and a mismatch is refused `LIBRARY_CHANGED`;
    - every built caller and test of `setCheckLive` is updated.
  - **Q15:** the `setCheckLive` contract type becomes `Result<{ ruleLibraryVersion }>`, matching the built code.
  - **`contracts/server/declarations/checkDeclarations.ts`:** `CheckDeclaration` gains `checkClass` (values from bill-analysis's checkClasses, CN-17), and every declaration gets one.
  - **`operations.ts` and `units.ts`:** typed `ImportAccuracyRunInput`, `PromoteInput`, `StartExportInput`, `ExportPartInput`, and a typed `TestSetDashboard` result in place of `Record<string, unknown>`.
  - **`migrations/0005_test_set_access.sql` (rules-access):** widens the `access_log.action` and `target_type` CHECK lists to the Step 3 values, in one transaction, run by the rules-access runner.

- [ ] **Step 42: Tests for Step 41.** (NFR3.4, NFR16.1)
  - **`tests/unit/rules-access/changes/promotionAndSync.test.ts`:**
    - the lock test: an approval waits on the library lock, a promotion with the old `expectedVersionInForce` then runs, and it is refused `LIBRARY_CHANGED` with no record used;
    - a matching version succeeds;
    - a used record ID is still refused.
  - **`tests/unit/rules-access/facade/`:**
    - promotionBasis with only promotion-kind versions after the run (`changedSinceRun` false, RF1 A);
    - promotionBasis with an edit after the run (true);
    - `lastNonPromotionVersion` correct;
    - `checkAccess` allowing within 10 minutes of step-up and denying after;
    - `authorize` with `stepUp`.
  - **`tests/db/rules-access/accessMigrations.test.ts`:** 0005 applies, the new values insert, an unknown value is refused.
  - **`tests/unit/test-set-quality/contracts/checkClass.test.ts`:** every declaration's `checkClass` matches bill-analysis's checkClasses (a drift test).
  - Run `npx jest tests/unit/rules-access tests/unit/contracts` and `npx jest --config jest.db.config.ts tests/db/rules-access`. These tests and the Step 41 change go in the same commit (CN-TQ6).

#### Data model and database

- [ ] **Step 43: Data model for Bolt 26 (implement).** (BR7.1 to BR7.5, BR8.1 to BR8.12, BR9.1 to BR9.5, RF1 A, RF2 A, FD R-14)
  - `model/` adds the AccuracyRun import record (from C5 `AccuracyRunResult`), PromotionRecord (`pending`, `applied`, `failed` with reason `basis-changed` or `not-applied`), and AccuracyExport.
  - **`gate(check, run, newerRuns, basis)`**, pure, answers the ordered shortfalls:
    - `library-changed-since-run`;
    - `newer-run-exists` (a run with a later `ranAt`, ties broken by the larger runId, that is itself valid against `basis.lastNonPromotionVersion`);
    - `no-real-bills` (RF2 A: the run must include real bills, so nothing goes live before the residency decision);
    - `already-live`;
    - `not-measured`;
    - `bills-with-error` (fewer than 10);
    - `bills-without` (fewer than 30);
    - `precision` (below the target for the check's class, compared as numerator and denominator by cross-multiplication, never as a float).
  - Dashboard figures: BR9.1 to BR9.4, the 95% and 90% flags, the runs affected by a withdrawal.
  - Export sizing with a tar-header margin. The `partsServed` bitset helpers.

- [ ] **Step 44: Migration 0004 (implement).** (NFR7.10, NFR7.11; security-design section 8; infra R-12, R-13)
  - `migrations/test-set/0004_runs_promotions_exports.sql`:
    - creates the accuracy-run, promotion-record and AccuracyExport tables;
    - `UNIQUE (checkId) WHERE status = 'pending'`;
    - a column grant letting the app role update only `status`, `failedReason` and `settledAt`;
    - a trigger refusing an update from any status but `pending`;
    - export-role grants for the claim, the final transaction and AccuracyExport inserts;
    - the `building` to `failed` move for the export role.

- [ ] **Step 45: Data model and migration tests for Bolt 26.** (S20 to S23, BR7 to BR9)
  - Unit tests of the gate, one for each shortfall and boundary:
    - 9, 10, 29 and 30 bills;
    - a precision exactly at the target;
    - RF1 A with only promotion-kind versions in between;
    - RF2 A with synthetic bills only;
    - a newer run invalid against its own version not blocking;
    - a tie on `ranAt` decided by runId.
  - Dashboard figures, sizing and bitset tests.
  - Database tests: 0004 applies from empty and re-applies; the partial unique index; the trigger; the role matrix rows for Bolt 26.

#### Data access

- [ ] **Step 46: Store additions for Bolt 26 (implement).** (infra R-12, R-13, R-14)
  - In-memory and pg stores gain:
    - run import, refused `ALREADY_IMPORTED` the second time;
    - promotion record insert, where a duplicate pending insert is answered `LIBRARY_BUSY`;
    - settle reads.
  - **Export start:** in one transaction, refuse a second export by the same account while one is `building`, or `ready` and not past its `expiresAt`; insert the ExportArchive (`generation = 0`) and the ExportArchiveBill rows.
  - **Export claim, export role:**
    - `pg_advisory_xact_lock` on one fixed key first;
    - then the security-design section 6 statement with an added `NOT EXISTS` another `building` archive whose `lastProgressAt` is within 30 minutes;
    - it raises `attempts`;
    - a stalled archive with `attempts` at 3 moves to `failed` instead of being claimed.
  - **Final transaction:**
    1. lock the archive `FOR UPDATE`;
    2. read its TestBill rows through ExportArchiveBill `FOR SHARE`;
    3. check each bill;
    4. update to `ready` only with the same generation;
    5. insert AccuracyExport.
  - **Part record:** one statement, `partsServed = partsServed | bit`, which sets `downloaded` when every bit is set, only while the state is `ready` with the same `readyGeneration`. It answers the resulting state.

- [ ] **Step 47: Store tests for Bolt 26.**
  - The shared store suite gains these operations.
  - Database tests:
    - `promotion.test.ts`: two promotions at once leave one pending record and one `LIBRARY_BUSY`;
    - `exportClaims.test.ts`:
      - two claim ticks during one build give one generation;
      - a second `building` archive is not claimed while the first makes progress;
      - two claimers on two archives at the same moment end with exactly one claim;
      - a third stall moves the archive to `failed`;
    - `parts.test.ts`: parts recorded at once by two requests all end in `partsServed`, and `downloaded` is reached exactly once.

#### Business logic

- [ ] **Step 48: Import, promotion and settle (implement).** (BR7.1 to BR7.5, BR8.1 to BR8.12, NFR3.4, NFR3.5, NFR19.1; CN-TQ3, CN-TQ4 recorded only)
  - **`import/`** reads the C5 file in order: version (`SCHEMA_VERSION_UNKNOWN`), then the strict schema, then the bill checks. Each run bill must exist and be in the set at the run's time (`RUN_BILLS_INVALID`). A run on real bills is refused `SERVICE_NOT_APPROVED` unless every service it names has a recorded processor approval. A run is imported once.
  - **`promotion/promote.ts`**, the two-read sequence of reliability-design section 2:
    1. basis 1;
    2. the gate, answering `PROMOTION_GATE_FAILED` with its shortfalls and writing nothing;
    3. insert the pending record;
    4. basis 2;
    5. if `versionInForce`, `changedSinceRun` or `checkState` differs, mark `failed` with `basis-changed` (CN-TQ3);
    6. otherwise `setCheckLive` with `expectedVersionInForce = basis2.versionInForce` and a 30 s limit, where `LIBRARY_CHANGED` becomes `basis-changed`.

    Only this module calls `setCheckLive` (ESLint, Step 1).
  - **`promotion/settle.ts`** runs on any read of a pending record 2 minutes or more old, and as `test-set-promotion-settle` (1 h, job role). It marks the record `applied` if the check is live with this record ID, otherwise `failed` with `not-applied`. A record still pending after a run emits the event for alert (d).
  - CN-TQ4 (accuracy-runner's real-bill mode) is not built here. See the follow-ups.

- [ ] **Step 49: Dashboard (implement).** (BR9.1 to BR9.5, AC10.3.1, AC10.3.2, AC9.4.1, AC9.4.3, AC9.4.4, AC9.4.7, NFR1.3)
  - `dashboard/` builds the typed `TestSetDashboard`:
    - per-check figures from the latest valid run;
    - line reading per format with the 95% and 90% flags;
    - coverage;
    - runs marked by a withdrawal;
    - pending promotions;
    - `groupedRatings` from feedback-insights with a 15 s limit, falling back to "ratings unavailable" (BR9.5).

- [ ] **Step 50: Export (implement).** (CN-TQ2, BR11.3, NFR7.11, NFR8.5, NFR1.5, NFR14.5; security-design section 6; infra R-12 to R-14)
  - Add `tar-stream` and `@types/tar-stream` at exact versions. Run `npm audit` and `npm audit signatures`.
  - **`export/start.ts`:**
    - ops with step-up;
    - reconciled, in-set real bills only, with a residency decision in force;
    - `EXPORT_TOO_LARGE` over 2 GiB, naming the size;
    - one access-log entry per bill (target type `export`).
  - **`export/claim.ts`** (`test-set-export-build`, 1 min, export role): claims, starts the background build, returns.
  - **`export/builder.ts`:**
    - streams `exports/<exportId>/<generation>.tar` in the runner's test-set folder format (pages, `labelled-bill.json`, answer key, coverage), computing SHA-256;
    - refreshes `lastProgressAt` at least once a minute;
    - runs the final transaction;
    - a build that loses deletes only its own key, and, when a bill was withdrawn, sets `withdrawn` and writes DeletionEvent `archive-withdrawn`.
  - **`export/parts.ts`:**
    - part 1 needs a fresh second factor and writes one entry (action `download`, target type `export`);
    - parts 2 onwards use `checkAccess` with step-up within 10 minutes;
    - each part is a ranged read of up to 4 MiB with `no-store`;
    - the part is recorded through the boundary's `onComplete`, only after a full, unaborted send (R-14);
    - the web app deletes the file only when the record statement answers `downloaded`;
    - `NOT_FOUND` after `expiresAt`, after `downloaded`, or after `withdrawn`.
  - The export sweep rules of security-design section 6 are already in the orphan sweep (Step 34). `failed` archives are swept, and their rows are deleted after 30 days.

- [ ] **Step 51: Business-logic and race tests for Bolt 26.** (S20 to S23, NFR3.4, NFR3.5; cicd stages 2 and 4)
  - **Unit tests, with a fake rules-access and a fake clock:**
    - **Import:** read order, each refusal, `ALREADY_IMPORTED`.
    - **Promotion two-read sequence:** a gate failure writes nothing; basis 2 differing gives `basis-changed`; `LIBRARY_CHANGED` gives `basis-changed`; a `setCheckLive` time-out leaves the record pending, and it settles at 2 minutes and hourly.
    - **Dashboard:** slow `groupedRatings` gives "ratings unavailable"; the flags; withdrawn runs marked.
    - **Export:** sizing refusal, one export per account, part 1 step-up, `checkAccess` lapse, R-14 (an aborted send records nothing).
    - The export file shapes checked against accuracy-runner's AnswerKeyFile, CoverageFile and LabelledBillFile (Q8).
    - The log scan with canaries.
  - **Database tests** (`exportRace.test.ts`), with a withdrawal injected:
    - before the claim;
    - during the stream;
    - between the archive lock and the bill check;
    - between the check and the update;
    - paused after its bill update and before its commit while a new archive is created, committing after 2 s and again after 6 to 8 s;
    - held past 10 s, which fails the build with a lock time-out and raises `attempts`.

    Each case ends with no downloadable `ready` archive, no AccuracyExport row and no file after the next sweep, and none deadlocks. A taken-over build that wakes up changes nothing.

#### API

- [ ] **Step 52: Bolt 26 routes (implement).** (C2, CN-40, CN-TQ2)
  - `accuracy-runs` (POST import, 4 MiB; GET list);
  - `accuracy-runs/[runId]` (GET);
  - `promotions` (POST, ops with step-up; GET list);
  - `promotions/[promotionId]` (GET, settling if 2 minutes or more old);
  - `dashboard` (GET);
  - `exports` (POST start);
  - `exports/[exportId]` (GET status);
  - `exports/[exportId]/parts/[n]` (GET, file `application/x-tar`, attachment).

  Regenerate the OpenAPI document.

- [ ] **Step 53: Route tests for Bolt 26.** (NFR7.5, NFR7.11)
  - `tests/unit/test-set-quality/routes/bolt26.test.ts` covers the Step 23 checks, and also:
    - `PROMOTION_GATE_FAILED` with the ordered shortfall list;
    - `EXPORT_TOO_LARGE`;
    - part 1 needing a fresh second factor;
    - parts 2 onwards refused after 10 minutes of step-up;
    - an aborted part response leaving `partsServed` unchanged;
    - `NOT_FOUND` after download.

#### Frontend slot: end-to-end route checks

- [ ] **Step 54: Playwright route checks for Bolt 26.**
  - `tests/e2e/test-set-quality/bolt26.spec.ts`, on the production build:
    - import a synthetic C5 file;
    - a promotion is refused with `no-real-bills` (RF2 A: synthetic runs never promote);
    - the dashboard answers with "ratings unavailable" or ratings, with `no-store`;
    - an export start is refused without a residency decision.

#### Environment and build configuration

- [ ] **Step 55: Alert definitions and the local evaluator (implement).** (NFR18.1 to NFR18.3, NFR13.1; monitoring-design alerts (a) to (l); Q11)
  - **`monitoring/alerts/test-set-quality.yml`** is written in the JSON-compatible subset of YAML. It names the event or metric, condition, window, severity and route for:
    - (a) `alert.scheduled-job-failed` and `alert.scheduled-job-missed` for the five jobs;
    - (b) to (g) and (i) to (l) by their `alert.test-set.*` names;
    - (h) documented as raised by document-intake, with this unit's request counter.
  - **`scripts/test-set-quality/check-alerts.ts`** reads the definitions with `JSON.parse`, takes a synthetic event stream, and answers the fire and clear times.

- [ ] **Step 56: Alert tests.** (cicd stage 6 "Alert tests")
  - `tests/unit/test-set-quality/alerts/`: each alert (a) to (l) fires at its threshold and clears afterwards. The named cases are:
    - a `failed` archive raises (j) and not (e);
    - a `ready` archive past 2 hours raises (e);
    - an original surviving one sweep past 7 days raises (b) on that sweep;
    - an original exactly at 7 days, deleted by the sweep, raises nothing;
    - (l) fires after 10 minutes without a probe result, which (g) alone cannot see.
  - These tests run in the stage 1 Jest job with no path filter.

- [ ] **Step 57: Timing and load tests and the performance job (implement, then run).** (NFR1.1 to NFR1.6, NFR2.1, NFR2.2, NFR14.1; performance-design section 9; cicd "test-set-quality-performance")
  - `jest.test-set-quality-perf.config.ts` (testMatch `tests/perf/test-set-quality/**`, one worker) and `tests/perf/test-set-quality/`.
    - **Short form:** page open; one chunk; a page completion with a 25,000,000-byte synthetic PDF; a list at 2,000 bills; a 200 MB export; a 10-minute hourly job beside the one-minute jobs on a fake clock.
    - **Full form:** adds a 2 GiB export, the coverage report and the dashboard at 2,000 bills, and 5 staff at once at 10 times the pilot volume.
  - Results are written to `perf-results/test-set-quality.json` and compared with performance-design section 9. A miss is reported; it fails the job only when a test errors.
  - Seeding uses synthetic bills only, through `scripts/test-set-quality/make-fixtures.ts --seed 2000`.

- [ ] **Step 58: CI configuration for Group 3.** (cicd stages 4 and 6)
  - New job `test-set-quality-performance`, written like `findings-report-performance`. It always runs and reports. Its path filter is the database job's test-set paths plus `tests/perf/test-set-quality/`, `jest.test-set-quality-perf.config.ts`, `package-lock.json` and `.github/workflows/checks.yml`. It runs:
    1. its own `test:db:up` and `test:s3:up`;
    2. the seed;
    3. `npx jest -c jest.test-set-quality-perf.config.ts --runInBand tests/perf/test-set-quality`, with `TEST_SET_PERF_FORM=short`, or `full` on schedule;
    4. artifact `perf-results/test-set-quality.json` kept 30 days.

    Limits: 45 minutes for the short form, 90 for the full form.
  - The container registers `test-set-promotion-settle` and `test-set-export-build`.
  - `package.json` adds the `test:perf:test-set-quality` script.

#### Documentation and traceability

- [ ] **Step 59: Documentation, traceability and change notes.** (all ACs of the unit)
  - Record change notes CN-39 to CN-52 in `inception/contract-design/contract-summary.md` as additive changes, each naming its step.
  - Add the Group 3 rows to the test-to-AC table in `code-summary.md`.
  - Tick every step.
  - List the sign-off corrections for the founder:
    - FD traceability AC9.4.6 should name PageLine, not LineLabel;
    - the Q5 summary in `functional-design-questions.md` (line 127) is superseded by RF1 A;
    - NFR scalability-design still says 20 GB and 6 GB, where the infrastructure specification says 19 GB and 6 GB, 25 GB in total;
    - the infra assumption on the migration runner is replaced by Q5 A.
  - Run the full unit-scoped set, then `npx eslint .`, `npx tsc --noEmit`, `npm run openapi:check` and `npm run check:logic-digest`.
  - **Final stop.** The founder reviews Group 3 and commits it.

## Carried points and decisions

| Point | Fix | Named test | Step |
|---|---|---|---|
| FD review-02 R-12: labeller submit envelope | `SubmitLabelsInput` is a LabelledBill without `lineId` plus `{ page, line }` per line; `fillLineIds` sets IDs with `testSetLineId`; then the strict check through `LabelledBillValidator` | `labels: lineIds filled from positions, then strict check` | 3, 5, 19, 20 |
| FD review-02 R-13: no DeletionEvent for sweep deletions; AC9.4.6 says LineLabel; Q5 summary not marked superseded | DeletionEvent kinds cover every sweep deletion; the two document wordings listed as sign-off corrections | `sweep: each deletion kind writes its DeletionEvent` | 27, 34, 59 |
| FD review-02 R-14: race between promotionBasis and setCheckLive; two pending records; "newer run" | Partial unique index (one pending); `lastNonPromotionVersion` so each newer run is checked against its own version; newer = later `ranAt`, ties by larger runId; CN-TQ6 inside the lock | `promotion: two at once leave one pending and one LIBRARY_BUSY`; `gate: newer run invalid against its own version does not block` | 41, 43, 44, 47, 51 |
| RF1 A: a run stays valid while only promotion-kind versions were published after it | `changedSinceRun` ignores promotion-kind versions | `promotionBasis: only promotion versions after the run` | 41, 42, 43 |
| RF2 A: promotion needs real bills in the run | Shortfall `no-real-bills`; nothing goes live before the residency decision | `gate: synthetic-only run gives no-real-bills` | 43, 45, 54 |
| Infra: two buckets | Pages bucket (versioned) for `bills/`, working bucket for the rest | `recoveryPoint: deleted page leaves a version only restore-only reads` | 12, 13, 14 |
| Infra: restore-only credential | Created by the emulator set-up; never named in app code | `s3 self-check: restore-only old-version read succeeds` | 13, 14 |
| Infra R-12: one build at a time | `pg_advisory_xact_lock` plus `NOT EXISTS` in the claim | `exportClaims: two claimers on two archives end with one claim` | 46, 47 |
| Infra R-12: `attempts` and `failed` | Raised per claim; third stall moves to `failed`; alert (j) | `exportClaims: third stall moves to failed` | 44, 46, 50, 56 |
| Infra R-12: `renderAttempts` | Claim only below 3; gave-up gauge; alert (k) | `renderClaims: after 3 claims not claimed again` | 28, 30, 34, 56 |
| Infra R-13: FOR SHARE in the final transaction; export role timeouts | Archive `FOR UPDATE`, then bills `FOR SHARE`; export role 15 s statement, 10 s lock | `exportRace: paused withdrawal committing after 6 to 8 s` | 7, 46, 51 |
| Infra R-14: atomic `partsServed` | Recorded after a full unaborted send, one statement | `parts: aborted send records nothing`; `parts: downloaded reached once` | 21, 46, 50, 51, 53 |
| Infra: renderer as its own image; launcher; request ID on standard input | `renderer/`, Dockerfile, systemd launcher units, protocol first line | `isolation.container`, `isolation.process` | 15, 16, 25 |
| Infra: 95% working-quota refusal | `files/quota.ts` before any byte | `quota: hand-over and completion at 95% store nothing` | 12, 18, 33, 35 |
| Infra: alerts (j), (k), (l) | Definitions and evaluator | `alerts: failed archive raises (j) not (e)`; `alerts: health-absent after 10 minutes` | 55, 56 |
| Infra: job role connection limit 4 | `0001_roles.sql` | `roles: limits read back` | 7, 8 |
| Infra review-02 R-11: publish rights shared with pull-request runs | Q3 A: no publish step; `contents: read` only; artifacts uploaded | Workflow review at Step 25 | 25 |
| Infra review-02 R-12: launcher provenance | Q4 A: launcher source in `renderer/launcher/`, tested in renderer-checks, hashed into `renderer-tested.json` | `isolation.process: units hash recorded` | 15, 16, 25 |
| NFR scalability-design 20 GB / 6 GB | Note only; the infrastructure specification's 19 GB + 6 GB is used | — | 59 |

**Change notes from earlier stages.**

| Design note | Entered as | What it changes in code | Step |
|---|---|---|---|
| FS section 10: C14 additive operations and typed inputs | CN-39 | `operations.ts`, `units.ts` typed inputs and results | 3, 41 |
| FS section 10: C2 routes; CN-TQ1 chunk upload; CN-TQ7 health | CN-40 | Route files and OpenAPI | 22, 36, 52 |
| FS section 10: C6 answer adds `referenceCode` | CN-41 | `c6.ts`, sink, stand-in | 33 |
| FS section 10: access-log target types; CN-TQ5 target `export` and action `download` | CN-42 | `accessLog.ts`, `migrations/0005_test_set_access.sql` | 3, 41 |
| CN-TQ5: `authorize` stepUp and `checkAccess` | CN-43 | rules-access gate and facade | 41 |
| FS section 10: promotionBasis on C13 | CN-44 | rules-access facade and stores | 41 |
| CN-TQ6: `setCheckLive` `expectedVersionInForce` | CN-45 | `changes/promotion.ts` with its lock test in the same commit | 41, 42 |
| FS section 10: CheckDeclaration `checkClass` | CN-46 | `checkDeclarations.ts` with drift test | 41, 42 |
| BR4.7 derived LineId; new ID kinds | CN-47 | `kinds.ts`, `testSetLineId.ts` | 3 |
| Logger events and job steps | CN-48 | Logger event list | 3, 34, 48 |
| Job driver that does not await | CN-49 | `jobDriver.ts` | 34 |
| Internal boundary file reply and binary body | CN-50 | rules-access `boundary.ts` | 21 |
| LabelledBill validator | CN-51 | contracts type; bill-analysis `parseLabelledBill` | 3 |
| Runner lists in contracts | CN-52 | `testSet.ts` with drift tests | 3, 4 |
| CN-TQ2 exports, `EXPORT_TOO_LARGE` | CN-40, CN-39 | Export module and routes | 50, 52 |
| CN-TQ3 `basis-changed` | CN-39 | Promotion | 48 |
| CN-TQ4 accuracy-runner real-bill mode | Recorded only | None in this unit | Follow-ups |
| FS section 10: three hourly jobs | CN-48 | Jobs | 34, 48 |

**Edits to built units.**

| Unit | File or area | Edit | Reason |
|---|---|---|---|
| contracts | `ids/kinds.ts`, new `ids/testSetLineId.ts` | ExportId, UploadId, ContributorConsentId; inUrlPath for AccuracyRunId and PromotionId; derived LineId | BR4.7; routes carry these IDs |
| contracts | `vocabulary/vocabulary.ts`, new `vocabulary/accessLog.ts`, new `vocabulary/testSet.ts` | Move and extend access-log lists; test-set lists | CN-TQ5, FS section 10; Q6, Q8 |
| contracts | `errors/registry.ts` and text catalogue | New codes | FS section 10, CN-TQ2, CN-TQ6 |
| contracts | `schemas/operations.ts`, `types/interfaces/units.ts`, `types/interfaces/c6.ts` | Typed C14; promotionBasis, checkAccess, stepUp; `setCheckLive` input and result; `referenceCode` | CN-39, CN-41, CN-43 to CN-45, Q15 |
| contracts | `declarations/checkDeclarations.ts` | `checkClass` | FS section 10 |
| contracts | new `jobs/jobDriver.ts` | Non-awaiting driver | NFR2.2 |
| contracts | `standins/container.ts` | Wire test-set-quality, its jobs, default `betaSink`, the validator binding | Composition root |
| contracts | OpenAPI document | Regenerated | C2 routes |
| rules-access | `index.ts`, `store/store.ts`, memory and pg stores | promotionBasis, `checkAccess`, `authorize` stepUp | CN-43, CN-44 |
| rules-access | `changes/promotion.ts` and its tests | `expectedVersionInForce`, `LIBRARY_CHANGED` | CN-TQ6 |
| rules-access | `routes/boundary.ts` | File reply and binary body | TS-8, Q9 |
| rules-access | `migrations/0005_test_set_access.sql` | Widen CHECK lists | `migrations/0003_access.sql` enforces the lists |
| bill-analysis | new `model/labelledBillParse.ts`, `index.ts` | Additive `parseLabelledBill` export | Q7 strict check without importing bill-analysis |
| repository | `eslint.config.mjs`, `package.json`, `.github/workflows/checks.yml`, `.gitignore` | Boundaries, scripts, jobs | Steps 1, 25, 58 |
| accuracy-runner, feedback-insights | — | No edits | — |

## Out of scope for this unit (follow-ups)

- **Infrastructure code** for the real buckets, policies, lifecycle rules, `health/probe`, database servers and hosts. It goes with the hosting decision, and the policy JSON of `infra/test-set/s3-policies/` is reused there.
- **Wiring the pg and S3 adapters into the container** for staging and production. It goes with hosting (Q12).
- **CI Pipeline stage:**
  - the `renderer-publish` job (main push only, `needs: renderer-checks`, re-checks the image ID and bundle SHA-256, holds `packages: write`, `id-token: write`, `attestations: write`; Q3);
  - the follow-up pull request that pins the digest;
  - bill-analysis infra R-04;
  - the release-gate additions of cicd section 3.
- **Hosting stage:** the container-form host transport for the renderer; the post-deploy checks of cicd section 6, including the launcher-hash comparison; the alerting-service translation of the alert definitions.
- **accuracy-runner (U12):** CN-TQ4, real-bill mode reading the export archive.
- **case-processing (U5):** adopt `startJobDriver` in the worker.
- **internal-ui (U11):** every screen, including upload pacing at 100 calls a minute, the export download-time hint and the archive SHA-256 check.
- **Observability Setup:** runbook entries for alerts (a) to (l).
- **Stage 7 restore drill and stage 10 third-party security test,** both by hand, before launch.
- **Sign-off corrections** (Step 59): AC9.4.6 wording; the FD Q5 summary; the NFR scalability figures; the infra migration-runner assumption.

## Assumptions & Open Questions

**Q1. How should the unit be staged?**
- **A (Recommended):** one plan and one approval, generated in three passes, one group per Bolt, each ending in a founder review and a founder commit. Reason: the unit is about three times feedback-insights, and a commit per Bolt keeps each review and rollback small.
- **B:** one pass and one commit at the end.
- **C:** four passes, with the export path (Steps 46 and 50, with their tests and routes) as its own pass or a separate plan. Nothing reads an export before the residency decision, but withdrawal already locks the archive tables in Group 2.

**Q2. Which S3-compatible emulator runs in CI?**
- **A (Recommended):** RustFS 1.0 (Apache-2.0, free), pinned by digest and accepted only if the Step 13 self-check passes; if it fails, fall back to B. Reason: MinIO Community Edition is retired upstream with open CVEs, and RustFS documents versioning, lifecycle and policies. Support for `GetObjectVersion` in policies is unconfirmed, which is what the self-check proves.
- **B:** Ceph RGW (LGPL, free). It has full policy support but is heavy to start in CI.
- **C:** Chainguard's free MinIO image. Free today; paid tiers exist for older versions.

**Q3. Infra review-02 R-11: where do the renderer publish rights live?**
- **A (Recommended):** no publish step in this stage. renderer-checks keeps `contents: read` and uploads artifacts. A separate main-only `renderer-publish` job comes in the CI Pipeline stage. Reason: it matches reader-checks, and pull-request runs then never hold registry-write or identity-token rights.
- **B:** build the split `renderer-publish` job now.
- **C:** one job, with write rights granted only on the main push path.

**Q4. Infra review-02 R-12: what is the launcher, and how is it tied to the tested one?**
- **A (Recommended):** two systemd units in `renderer/launcher/` (socket-activated, `PrivateNetwork=yes`, `MemoryMax=1G`, `MemorySwapMax=0`, own user, no capabilities). They are tested on the GitHub-hosted runner VM with sudo; their SHA-256 is recorded in `renderer-tested.json`; the post-deploy self-test compares the installed hash. Reason: no custom root-owned code to audit, and every right is declared in two short files.
- **B:** a custom root-owned Node helper.
- **C:** container form only, with the founder's written decision for hosts that cannot run containers.

**Q5. Which migration runner applies `migrations/test-set/`?**
- **A (Recommended):** the unit's own runner in `units/test-set-quality/store/migrate.ts`. Reason: it follows the feedback-insights precedent (`units/feedback-insights/store/migrate.ts` for `migrations/records/`), keeps its own table and owner, and imports nothing from rules-access.
- **B:** point `scripts/rules-access/migrate.ts` at a third directory, as the infra assumption suggests. This crosses the unit boundary.

**Q6. Where do the access-log lists live, given `vocabulary.ts` is in the check-logic digest?**
- **A (Recommended):** move them to `contracts/server/vocabulary/accessLog.ts` (outside the digest), with `vocabulary.ts` re-exporting them. Reason: the digest changes once now and never again for access-log additions. A real-bill release needs a new accuracy run anyway.
- **B:** add the values in `vocabulary.ts`, so the digest changes now and with every later addition.

**Q7. How does the unit run bill-analysis's strict LabelledBill check without importing bill-analysis?**
- **A (Recommended):** a `LabelledBillValidator` type in contracts, bound in the container to a new additive pure `parseLabelledBill` export from bill-analysis. Reason: one schema, no copy, and the same composition-root pattern as the finding classifier.
- **B:** a copy of the schema in the unit, with a JSON-schema drift test.
- **C:** move the schema into contracts. This is heavy and touches the bill model.

**Q8. How does the unit use the runner's lists and file shapes without importing accuracy-runner?**
- **A (Recommended):** copy them into `contracts/server/vocabulary/testSet.ts`, with drift tests in `tests/` comparing them with accuracy-runner's lists and checking export files against its file schemas. Reason: no accuracy-runner edit, and drift fails CI.
- **B:** import accuracy-runner. This is forbidden by the boundaries.

**Q9. How are the test-set routes built?**
- **A (Recommended):** handlers in `units/test-set-quality/routes/handlers.ts`, built on rules-access's `internalBoundary`, which gains an additive file reply and binary body, with one named ESLint exception for `routes/**`. Reason: TS-8 requires the internal boundary, and one boundary keeps sessions, Origin, rate limits and headers identical.
- **B:** a copy of the boundary in the unit.

**Q10. What does `promotionBasis` answer?**
- **A (Recommended):** it also answers `lastNonPromotionVersion`, so the gate checks every newer run against its own version from one read. Reason: it settles FD R-14 without a call per run, and keeps the two-read sequence.
- **B:** call `promotionBasis` once for each newer run.

**Q11. In what format are the alert definitions kept?**
- **A (Recommended):** the JSON-compatible subset of YAML in `monitoring/alerts/test-set-quality.yml`, read with `JSON.parse`. Reason: no new dependency.
- **B:** add the `yaml` package.

**Q12. What does the container wire?**
- **A (Recommended):** in-memory stores in the container. The pg and S3 adapters are tested in the database job and wired at hosting. Reason: this matches feedback-insights, and no hosted store exists yet.
- **B:** select pg and S3 from the environment now.

**Q13. What drives the jobs?**
- **A (Recommended):** an additive contracts helper `startJobDriver` that calls `runDue` every 60 s without awaiting it; case-processing adopts it. Reason: NFR2.2 needs it, and the worker is not built yet.
- **B:** leave the driver entirely to case-processing.

**Q14. Which renderer runs in dev and E2E?**
- **A (Recommended):** the child-process transport, with E2E using PNG pages only. Reason: there is no Docker or systemd dependency on a developer machine, and isolation is proven in renderer-checks.
- **B:** a fake renderer in E2E.

**Q15. What is the `setCheckLive` contract return type?**
- **A (Recommended):** widen it to `Result<{ ruleLibraryVersion }>`, matching the built code. Reason: promotion records the version, and the change is additive.
- **B:** keep `Result<void>` and ignore the value.

**Assumptions.**
- The GitHub-hosted Ubuntu runner provides systemd, cgroup v2, passwordless sudo and Docker for renderer-checks. [assumption]
- Per-file databases on the existing throwaway PostgreSQL server count as the "third database" of cicd section 2, as for the record store. [assumption]
- The rules-access test sign-in fixture used by its Playwright tests can sign in staff with the labeller and ops roles. [assumption]
- The CI runners and the emulator are free for this repository. No paid service is needed. [assumption]

**Design-versus-code conflicts found.**
- The unit may not import accuracy-runner or bill-analysis, yet it needs their lists and the LabelledBill schema (Q7, Q8).
- `internalBoundary` lives in rules-access and lacks a file reply and a binary body (Q9).
- `migrations/0003_access.sql` fixes the access-log lists with CHECK constraints, so migration 0005 is needed.
- `vocabulary.ts` is in the check-logic digest (Q6).
- LineId is a random, session-scoped kind, but BR4.7 derives it (Step 3).
- AccuracyRunId and PromotionId are not allowed in URL paths (Step 3).
- The two promotionBasis reads cannot check each newer run against its own version (Q10).
- The `setCheckLive` contract says `Result<void>`, but the built code returns the published version (Q15).
- Next.js 16.4.6 is installed, not 16.4.3.
- MinIO Community Edition is retired (Q2).
- The infra spec assumes the rules-access migration runner is reused (Q5).
- The infra design tests the process form inside a container (Q4).
- cicd section 2 expects parallel database tests, but `jest.db.config.ts` runs one worker and `--runInBand` is a whole-run flag.
- Synthetic bills have no BillFile, so tests reach the real-bill paths only through a test-setup residency decision on throwaway stores.
- The Bolt plan lists no US9.4, but four of its ACs are met by this unit's import and dashboard.
- The worker is not yet built (case-processing).

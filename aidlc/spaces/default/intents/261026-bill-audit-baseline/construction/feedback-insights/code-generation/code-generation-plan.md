# Code Generation Plan — feedback-insights (U7), Bolts 22 and 23

This plan builds the feedback-insights unit, the second half of milestone M4. During a session the unit keeps the family's ratings, their plan answer and the Insurance Check count (Bolt 22). With storage consent it stores one de-identified record at close in a record store of its own, deletes each record 90 days after it was stored, and gives staff the grouped quality view (Bolt 23). The unit runs in the web app (the feedback calls, the store attempt at close and the quality view) and in the worker (the deletion job). One command runs on the builder's machine (the monthly Insurance Check total).

The plan has two parts. Group 1 (Steps 1 to 13) covers the contract changes, the shapes and migrations, the guarded session store, the record store, the session feedback of Bolt 22 and its four routes, each with its tests. Group 2 (Steps 14 to 24) covers the consented record of Bolt 23, the deletion job, the quality view, the end-to-end and performance tests, the pipeline changes and the records. Generation stops after Step 13 for your review, and after Step 24 for your one commit. Application code goes to the repository root. Nothing is deployed, no store client is pointed at a hosted database, and no real bill is used anywhere.

## Sources

- Functional Design: `construction/feedback-insights/functional-design/functional-spec.md` (W1 to W7, the state machines, scenarios S1 to S22, errors in section 10, change notes CN-FI1 to CN-FI9 in section 11), `rules.md` (BR1.1 to BR8.2, 44 rules), `entities.md` (11 entities and 2 fixed lists), `traceability.json` (17 acceptance criteria) and `reviews/review-01.md` to `review-04.md` (R-17 and R-18 carried).
- NFR Requirements: `construction/feedback-insights/nfr-requirements/` (47 NFRx.y IDs; CN-FI10 and CN-FI11 in `security-requirements.md`; TS-1 to TS-9 in `tech-stack-decisions.md`).
- NFR Design: `construction/feedback-insights/nfr-design/security-design.md` (sections 1 to 10 and CN-FI12), `performance-design.md`, `reliability-design.md`, `scalability-design.md`, `observability-design.md`, `logical-components.md` (17 components), `traceability.json`, and `reviews/review-02.md` (R-05 Major; R-13; R-14 to R-19).
- Infrastructure Design: `construction/feedback-insights/infrastructure-design/infrastructure-specification.md` (record store settings, five roles, `record_clock`), `monitoring-design.md`, `cicd-pipeline.md` (stages 1 to 9, sections 2, 3 and 7), `infrastructure-design-questions.md`, and `reviews/review-01.md` (R-01 to R-11).
- Contracts: `inception/contract-design/contract-summary.md` (C1 feedback routes, C6 `ScheduledJob` and `SessionDataOwner`, C7 `endSession`, C10, C12, the time limits, D-CD8, D-CD9, D-CD13, and the change-note list ending at CN-23).
- Unit and Bolts: `inception/units-generation/unit-of-work.md` (U7), `unit-of-work-story-map.md` (5 stories), `inception/delivery-planning/bolt-plan.md` (Bolts 22 and 23), `inception/user-stories/stories.md`, `inception/domain-design/components.md` (Feedback, ConsentedInsights), `inception/requirements-analysis/requirements.md`.
- Existing code this unit builds on or changes: `contracts/standins/{feedbackInsights,container,familyApi,sessionPrivacy}.ts`, `contracts/server/guard/lateWriteGuard.ts`, `contracts/server/store/keyedStore.ts`, `contracts/server/log/{logger,events}.ts`, `contracts/server/registry/{sessionKeyed,standIns}.ts`, `contracts/server/routes/{boundary,chunkBody}.ts`, `contracts/server/schemas/{operations,requests,shapes,reportContent}.ts`, `contracts/server/vocabulary/vocabulary.ts`, `contracts/server/ids/newId.ts`, `contracts/server/retry/policies.ts`, `contracts/server/jobs/scheduledJobs.ts`, `contracts/types/interfaces/{units,c6}.ts`, `units/bill-analysis/views/views.ts`, `units/rules-access/{store/migrate.ts,import/}`, `migrations/0001_roles.sql`, `scripts/rules-access/{migrate.ts,test-db.mjs}`, `scripts/lib/logic-digest.mjs`, `tests/db/rules-access/dbHarness.ts`, `jest.config.ts`, `jest.db.config.ts`, `playwright.config.ts`, `eslint.config.mjs`, `.github/workflows/checks.yml` (job `database`), `package.json`, `next.config.ts`, `app/api/{plan,insurance-interest,findings/[findingId]/rating}/route.ts`, `openapi/family-api.json`.
- Precedent plans: `construction/findings-report/code-generation/`, `construction/rules-access/code-generation/` (the PostgreSQL store, its roles and its migration runner) and `construction/accuracy-runner/code-generation/`.
- Team practice: `aidlc/spaces/default/memory/team.md` and `project.md`.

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

**How this plan applies it.** Each layer is implemented first. Its tests are then written and run, and the next layer starts only when they pass. The data-access and business-logic layers are large, so they are split into several implement-then-test pairs (Steps 6 to 10 and 14 to 19). Each pair still follows the contract's order. The layers for this unit are:

- **Data model and database behaviour.** The strict zod shapes in contracts (C12 inputs and outputs, the C1 bodies, `GroupedRatings`, the C10 consented extract, the two new reference lists), this unit's stored shapes (the record with `schemaVersion` 1 and the 64 KB limit, its lines, findings and group rows, the deletion run, the session rows), and the record store's SQL migrations (tables, indexes, five roles, the hardened functions and `record_clock`).
- **Data access.** The contracts `GuardedSessionStore` with its in-memory implementation and the late-write guard change (CN-35, CN-36); this unit's `SessionFeedbackStore`; the `RecordStore` interface with an in-memory implementation and a PostgreSQL implementation over four role clients; the unit's own migration runner.
- **Business logic.** The session feedback (W1 to W4 and the rate limiter); bill-analysis's term matching for the consented extract (CN-30); the pure `RecordBuilder`; the store attempt (W5), the deletion job (W6) and the quality view (W7).
- **API.** The C12 facade, the container wiring, the replacement of the stand-in, the route boundary additions (CN-37) and the four C1 feedback route handlers (Q1).
- **Frontend behaviour.** This unit has no screen. family-ui (U8) owns the feedback and storage screens. This layer is covered by Playwright end-to-end checks of the four routes on the production build (Step 20).

**Volume.** Each of the 17 logical components gets 10 to 15 tests. There are unit tests, in-process integration tests through the facade with the real bill-analysis and findings-report units, database tests against a real PostgreSQL in a throwaway container (TS-9), and Playwright end-to-end tests on the production build. The security tests are the ones the NFRs ask for: role matrix and function hardening, time bounds, guarded writes after close, cross-session `NOT_FOUND`, Origin and rate limit, data inventory, log scan and the threshold of 5. The performance tests are the in-process route load test and the record-store timing tests.

## Story traceability

| Story | Acceptance criteria | Plan steps |
|---|---|---|
| US6.4 Rate each finding | AC6.4.1, AC6.4.2 | 3, 9, 10, 11, 12, 16, 17 |
| US6.5 Say what I plan to do next | AC6.5.1 to AC6.5.3 | 3, 9, 10, 11, 12, 16, 17 |
| US6.6 Say I want the Insurance Check | AC6.6.1 to AC6.6.3 | 4, 7, 8, 9, 10, 11, 12 |
| US7.2 Choose whether to share de-identified data after the report | AC7.2.2 to AC7.2.6 (AC7.2.1 and AC7.2.7 N/A, family-ui) | 14 to 19 |
| US7.7 Have stored data deleted after 3 months | AC7.7.1, AC7.7.2 | 4, 5, 7, 8, 18, 19, 21 |

The N/A statuses, with their reasons, are taken unchanged from `functional-design/traceability.json`. This plan does not reopen them.

Requirements map to steps as follows. `traceability.json`, written in Step 24, names the exact file and test for each ID.

| IDs | Steps |
|---|---|
| NFR1.1, NFR14.1 (feedback call speed at the burst rate, p95 300 ms and p99 1 s) | 11, 21 |
| NFR1.2 (quality view, 15 s stop) | 4, 7, 18, 19, 21 |
| NFR1.3 (feedback never blocks the check) | 11, 12, 19 |
| NFR2.1, NFR14.3 (deletion run and catch-up) | 18, 19, 21 |
| NFR3.1, NFR3.2 (availability, store down) | 9, 10, 12, 19 |
| NFR3.3 (attempt timing, deletion budget, guarded token) | 6, 8, 9, 10, 18, 19 |
| NFR3.4, NFR3.5 (one record, safe deletion) | 9, 10, 18, 19 |
| NFR3.6 (deletion on time) | 18, 19 |
| NFR3.7, NFR3.8 (no backups, rebuild) | 4, 22, 24 (drill handed on) |
| NFR3.9 (marker outlives the last deletion) | 6, 8 |
| NFR6.1 (deterministic record) | 16, 17 |
| NFR7.1 (TLS 1.2, verify-full) | 7, 8 |
| NFR7.2, NFR7.3 (roles, functions, no time columns) | 4, 5, 7, 8 |
| NFR7.4, NFR7.5, NFR7.9 (route checks, rate limit, no-store) | 3, 6, 9 to 12, 20 |
| NFR7.6, NFR18.4 (logs) | 4, 10, 19 |
| NFR7.7, NFR7.8 (credentials per module, staff check first) | 1, 7, 18, 19, 22 |
| NFR7.10, NFR9.1, NFR10.1, NFR19.1 (outside test, residency, incident, provider) | 24 (release-gate follow-ups) |
| NFR8.1 (listed fields, scrub) | 4, 16, 17 |
| NFR8.2 (90 days, never read after) | 4, 8, 18, 19 |
| NFR8.3, NFR8.4 (consent only, token only in the session store) | 9, 10, 18, 19 |
| NFR8.5, NFR14.4 (total is one number, atomic) | 4, 8, 9, 10 |
| NFR8.6 (session-store conditions) | 6, 8, 24 (handed to session-privacy) |
| NFR14.2 (64 KB record, store size) | 4, 5, 21 |
| NFR14.5 (session rows registered and deleted) | 3, 9, 10 |
| NFR16.1 (accuracy run for CN-30) | 14, 22 |
| NFR17.1 (plan labels pass `checkWording`) | 10 |
| NFR18.1, NFR18.2, NFR18.3, NFR18.5 (metrics, alerts, absence check, dashboard) | 4, 18, 21, 24 |
| NFR20.1 (tests and coverage) | every step's tests, 23 |
| NFR21.1 (usage reporting off) | 1, 22 |

| Rules | Steps |
|---|---|
| BR1.1 to BR1.6 (ratings) | 3, 9, 10, 11, 12 |
| BR2.1 to BR2.3 (plan answer) | 3, 9, 10 |
| BR3.1 to BR3.4 (Insurance Check) | 4, 7, 8, 9, 10 |
| BR4.1 to BR4.4 (session data) | 3, 6, 8, 9, 10, 18, 19 |
| BR5.1 to BR5.8, BR5.11 to BR5.14 (building the record) | 14, 15, 16, 17 |
| BR5.9, BR5.10, BR5.15 (one record ID, one attempt, nothing to store) | 18, 19 |
| BR6.1 to BR6.3 (hour, 90 days, reads hide expired) | 4, 7, 8, 16, 17 |
| BR6.4 to BR6.6 (job, alerts, run history) | 3, 18, 19 |
| BR7.1 to BR7.5 (quality view) | 4, 7, 8, 18, 19 |
| BR8.1, BR8.2 (logs) | 4, 10, 19 |

## Ground rules for every step

- **Node and npm.** Check `.nvmrc` and run `nvm use` (Node v24.19.0) before any `npm` or `npx` command. Set `NEXT_TELEMETRY_DISABLED=1` for every `next build` and Playwright run. `experimental.agentFeedback` stays off.
- **Next.js.** Before writing or changing any route-related code (Steps 11 and 20), read these files in `node_modules/next/dist/docs/` (Next.js 16.4.6, the installed version):
  - `01-app/01-getting-started/15-route-handlers.md`
  - `01-app/01-getting-started/08-caching.md`
  - `01-app/03-api-reference/03-file-conventions/route.md`
  - `01-app/03-api-reference/03-file-conventions/02-route-segment-config/`

  Follow any deprecation notices they contain.
- **Routes.** Browser-to-server calls stay REST route handlers described with OpenAPI. The four feedback handlers live in `contracts/standins/familyApi.ts`, as the `/report` handler does (Q1). Each is state-changing, so the shared boundary checks Origin (D-CD8). Every response is `Cache-Control: no-store` and `X-Content-Type-Options: nosniff` (the latter from `next.config.ts`). No route exports static segment config, `revalidate` or `"use cache"`.
- **Synthetic data only.** Every bill, extract, record, term list and fixture is made up. No real or redacted bill is read, copied or used, in the repository or anywhere the assistant can reach. Canary strings come from `scripts/synthetic-bills/canaries.ts`.
- **No bill data in shared caches.** Nothing is cached, prerendered or prefetched. The quality view is counted in the store on each request.
- **Unit boundaries.** feedback-insights imports only contracts. It reads bill-analysis (`viewCase`, `consentedExtract`) and findings-report (`consentedExtract`) through the C10 and C11 interfaces declared in `contracts/types/interfaces/units.ts`, injected by the container, never by importing either unit. It writes session rows only through the contracts `GuardedSessionStore`, never `KeyedStore`. ESLint restricted-import rules enforce this (Step 1).
- **Dependencies.** No new dependency. The PostgreSQL client `pg` (8.23.1) is already a runtime dependency and `@types/pg` a development dependency, used by rules-access. fast-check (^4.10.2) is already a development dependency. If a step finds it needs another package, it stops and asks. A new dependency would be pinned exactly, `npm audit --audit-level=high` and `npm audit signatures` must stay clean, and the lockfile change is reviewed like code.
- **Secrets.** No secret in any file. The five record-store logins (writer, reader, deletion, total reader, migration owner) read their connection strings from environment variables filled from the platform's secret store: `RECORD_STORE_WRITER_DATABASE_URL`, `RECORD_STORE_READER_DATABASE_URL`, `RECORD_STORE_DELETION_DATABASE_URL`, `RECORD_STORE_TOTAL_DATABASE_URL` and `RECORD_STORE_MIGRATION_DATABASE_URL`. Migrations set no password. Tests use the throwaway database made by the test harness, with passwords made in the run. No store client is pointed at a hosted database, because hosting is not decided.
- **Random IDs.** Record IDs and write tokens are 16 secure random bytes from `newOpaqueName()` in `contracts/server/ids/newId.ts`, the only module allowed to import secure random (TS-4). No ID kind is added.
- **Logs.** All logs go through the contracts allow-list logger with the closed event, step and reason lists. No log line carries a session ID next to feedback, a record ID, the token, `storedHour`, `deleteBy` or any record or extract content. A successful store writes no line (BR8.2).
- **Quality bars.** Never lower the 80% line floor or any quality target, and never disable a check. A gap is reported instead.
- **Digest paths.** No test, fixture or generated file is placed under a folder that `scripts/lib/logic-digest.mjs` lists.
- **No commits, pushes or branches.** Generation stops after Step 13 for your review and after Step 24 for your one commit.

## Target layout

```
units/feedback-insights/
  index.ts             createFeedbackInsights(deps): the C12 facade, SessionDataOwner, deletionJob
  boundary.ts          server-only marker and the unit's public types
  facade/              the C12 operations: strict parse, Result
  model/               stored shapes (zod): record (schemaVersion 1, 64 KB), RecordLine, RecordFinding,
                       GroupRow, DeletionRun, GroupedRatings output, session rows
  session/             SessionFeedbackStore (one GuardedEntity per entity), SessionDataDeleter (W4)
  feedback/            FeedbackService: rateFinding, clearRating, recordPlan (W1, W2)
  insurance/           InsuranceCounter (W3)                      [writer client]
  ratelimit/           RateLimiter: 60 calls a minute per session (NFR7.5)
  record/              RecordBuilder (pure): scrub, dates, amounts, refs, group rows
  consent/             ConsentedRecordWriter (W5)                 [writer client]
  deletion/            DeletionJob (W6) and its gauges            [deletion client]
  quality/             QualityViewQuery (W7)                      [reader client]
  store/               RecordStore interface, InMemoryRecordStore, migrate.ts (record_migrations)
  store/pg/            pool.ts (timeouts, destroy on timeout, TLS), writerClient.ts, readerClient.ts,
                       deletionClient.ts, totalClient.ts, pgRecordStore.ts
  telemetry/           labels (reason codes, operations), events, alerts.json, alertEvaluator.ts
contracts/server/store/guardedSessionStore.ts   GuardedSessionStore, GuardedEntity<T>, in-memory (CN-35)
contracts/server/vocabulary/feedback.ts         PLAN_CHOICES, RATING_REASONS (CN-27)
migrations/records/    0001_roles.sql, 0002_tables.sql, 0003_functions.sql, 0004_grants.sql
scripts/feedback-insights/   migrate.ts, insurance-total.ts, seed-total.ts, store-check.ts
tests/unit/feedback-insights/        Jest unit, integration, architecture and security tests
tests/db/feedback-insights/          real-PostgreSQL tests (jest.db.config.ts) and timing.test.ts
tests/perf/feedback-insights/        in-process route load test (jest.feedback-insights-perf.config.ts)
tests/e2e/feedback-insights/         Playwright: the four routes on the production build
tests/fixtures/synthetic/feedback-insights/  extract builders S1 to S22, record generator, term lists
```

## Steps

### Group 1 — contract changes, shapes, both stores and the session feedback (Bolt 22). Stop for your review after Step 13.

#### Structure and runner

- [x] **Step 1: Project structure and production configuration skeleton.** (NFR7.7, NFR7.8, NFR20.1, NFR21.1)
  - Create the target layout's folders and an empty `index.ts` and `boundary.ts` (`import "server-only"`).
  - Check that `tsconfig.json` includes `units/feedback-insights/**` and `scripts/feedback-insights/**` through its existing globs.
  - ESLint (`eslint.config.mjs`), in the existing style:
    - feedback-insights imports no `@/app/**` and no `@/units/**` outside its own folder;
    - it never imports `@/contracts/server/store/keyedStore` (only `guardedSessionStore`);
    - `pg` is imported only under `units/feedback-insights/store/pg/**`, `units/feedback-insights/store/migrate.ts` and `scripts/feedback-insights/**`;
    - the writer client only in `consent/` and `insurance/`, the reader client only in `quality/`, the deletion client only in `deletion/`, and the total client only in `scripts/feedback-insights/insurance-total.ts` (NFR7.7);
    - no file outside `units/feedback-insights/**` and `units/test-set-quality/**` imports `groupedRatings` (NFR7.8). The container passes the whole unit, so the rule targets a named import of the facade's `groupedRatings` export;
    - pino stays restricted as everywhere.
  - Add no dependency.
- [x] **Step 2: Test runner readiness.** (NFR20.1; Infra R-03)
  - Check that `jest.config.ts` (`next/jest`, `testMatch` under `tests/unit/**`, `server-only` mapped to `tests/mocks/empty.js`) runs `tests/unit/feedback-insights/runner-smoke.test.ts`, and that coverage is collected from `units/`. Leave the 80% global threshold unchanged.
  - Check that `jest.db.config.ts` (`maxWorkers: 1`, one database per test file) runs `tests/db/feedback-insights/runner-smoke.test.ts` against the existing throwaway container (`npm run test:db:up`). The database tests already run one after another, so no `--runInBand` is added (Infra R-03).
  - Create `jest.feedback-insights-perf.config.ts`, following `jest.findings-report-perf.config.ts`: `next/jest`, `testMatch` `tests/perf/feedback-insights/**/*.perf.test.ts`, no coverage and a long test timeout. Add `tests/perf/feedback-insights/perf-smoke.perf.test.ts`.
  - Check that Playwright (`playwright.config.ts`, `testDir: "tests/e2e"`, production build web server) picks up `tests/e2e/feedback-insights/`.
  - Record the exact commands in `unit-test-instructions.md`.

#### Data model and database behaviour

- [x] **Step 3: Data model — shared contract shapes and change notes (implement).** (C1, C6, C10, C12, C13; NFR7.4, NFR14.5; BR1.1 to BR1.6, BR2.1, BR4.3, BR6.4; CN-FI1 to CN-FI5, CN-FI7 to CN-FI11)
  - `contracts/server/vocabulary/feedback.ts` holds `PLAN_CHOICES` (the five codes) and `RATING_REASONS` (the nine codes, each with its rating). It sits outside the check-logic digest (Q8).
  - `contracts/server/schemas/requests.ts`: `PlanBody.answer` becomes the PlanChoice enum; `RatingBody.fixedReason` becomes the RatingReason enum, with a refinement that refuses a reason with `helpful` and a reason of another rating (CN-27).
  - `contracts/server/schemas/operations.ts`: `RateFindingInput` and `RecordPlanInput` follow; add `ClearRatingInput { sessionId, findingId }` (CN-26).
  - `contracts/types/interfaces/units.ts`, `FeedbackInsights`:
    - add `clearRating(input): Promise<Result<void>>` (CN-26);
    - `storeConsentedRecord` answers `{ stored: true } | { stored: false, reason: "nothing-to-store" }` (CN-32);
    - `groupedRatings` answers `GroupedRatings` (CN-28), whose strict zod schema is in `contracts/server/schemas/shapes.ts`;
    - `BillAnalysis.consentedExtract` answers a typed `clinicalSummary { procedures, diagnoses, proceduresNotOnList, diagnosesNotOnList }` of matched standard names and counts (CN-30).
  - `contracts/server/vocabulary/vocabulary.ts`: `REFERENCE_LISTS` gains `procedure-term` and `diagnosis-term` (CN-31). `contracts/server/schemas/snapshotContent.ts` adds their item shape: key, standard name, synonyms and the usual provenance. This file is in the check-logic digest, so the digest changes (see Step 22).
  - Session-keyed registry (`contracts/server/registry/sessionKeyed.ts`): add `RecordWriteToken` and `FeedbackRateCount` for feedback-insights (CN-25). The registry then lists five entities for the unit.
  - Add change notes to `inception/contract-design/contract-summary.md`, continuing from CN-23. Each names its CN-FI origin:
    - **CN-24** (CN-FI1): the deletion job runs every 60 s, label "every minute", 90 days from the storing hour;
    - **CN-25** (CN-FI2, widened): `RecordWriteToken` and `FeedbackRateCount` in the registry;
    - **CN-26** (CN-FI3): `clearRating` and `DELETE /findings/{findingId}/rating` answering 204;
    - **CN-27** (CN-FI4): the PlanChoice and RatingReason enums, in `contracts/server/vocabulary/feedback.ts`;
    - **CN-28** (CN-FI5): the `GroupedRatings` type;
    - **CN-29** (CN-FI6): merged value checks per unit in the logger (Step 4);
    - **CN-30** (CN-FI7): the consented extract's clinical summary as matched standard names and counts;
    - **CN-31** (CN-FI8): the `procedure-term` and `diagnosis-term` reference lists;
    - **CN-32** (CN-FI9): the widened `storeConsentedRecord` output;
    - **CN-33** (CN-FI10): `RATE_LIMITED` (429) on the four feedback routes;
    - **CN-34** (CN-FI11): the two time-limit exceptions;
    - **CN-35** (CN-FI12): the owner-level `GuardedSessionStore` (Step 6);
    - **CN-36** (NFR Design review-02 R-05): the late-write guard change, with the exact changed signatures (Step 6);
    - **CN-37**: the route boundary's optional rate-limit hook and per-route body limit (Step 11);
    - **CN-38**: the logger's new metric events, label and count fields, and the reason code `clock-out-of-bounds` (Step 4, Q5).
- [x] **Step 4: Data model — unit stored shapes, log vocabulary and record-store migrations (implement).** (NFR7.2, NFR7.3, NFR7.6, NFR8.1, NFR8.2, NFR8.5, NFR14.2, NFR18.1, NFR18.4; BR3.4, BR5.1, BR6.1, BR6.2, BR7.4, BR8.1, BR8.2; NFR Design R-13, R-14, R-16, R-18; Infra R-01, R-06, R-08)
  - Stored shapes in `units/feedback-insights/model/`, each a strict zod schema:
    - `StoredCaseRecord` with `schemaVersion` 1. The schema checks that `storedHour` has zero minutes and seconds and that `deleteBy` equals `storedHour` plus 90 days. It refuses a record over 64 KB as serialised (NFR14.2), more than 200 lines or more than 50 findings;
    - `RecordLine`, `RecordFinding`, `GroupRow` (record ID, finding ref, procedure, check ID, hospital key, city key, delete-by, rating, reason, `recordFirst`), `DeletionRun`;
    - the session rows: `FindingRating`, `PlanAnswer`, `InterestClickFlag`, `RecordWriteToken` and `FeedbackRateCount`.
  - Logger (`contracts/server/log/logger.ts` and `events.ts`):
    - **CN-29.** `registerLogValueValidator(unit, label, accepts)` keeps one check per unit and label. A value passes if any registered check for that label accepts it. Registering again replaces only that unit's check. `clearLogValueValidators()` stays for tests. Every caller is updated in the same commit (D-CD4): `units/bill-analysis/telemetry/labels.ts`, `units/findings-report/telemetry/labels.ts`, `units/rules-access/accesslog/entries.ts`, `units/rules-access/telemetry/events.ts`, `units/accuracy-runner/shared/logLabels.ts`, and the tests that register a check (`tests/unit/findings-report/**` and `tests/unit/contracts/model/rulesAccessShapes.test.ts`);
    - **CN-38 (Q5 A).** The events `feedback.call` (validated label `feedbackOperation`, error code, duration) and `record-store.gauges` (count fields `pastDue5m`, `pastDue1h`, `recordCount`, `groupRowCount`, `storeBytes`, `cleanupAgeHours` and `clockOffsetSeconds`). A store attempt writes no line on success or on nothing-to-store.
  - `units/feedback-insights/telemetry/labels.ts` registers, under the unit name, the reason codes `extract-failed`, `schema-failed`, `write-failed`, `deletion-failed` and `clock-out-of-bounds` (one spelling, R-18, Infra R-08) and the five `feedbackOperation` values.
  - Record-store migrations in `migrations/records/`, forward only, each file headed with what it adds:
    - `0001_roles.sql` creates, idempotently because roles are cluster-wide (Infra R-04): `hbc_rec_owner` (NOLOGIN, not a superuser, no row-security bypass); the four function roles `hbc_rec_writer`, `hbc_rec_reader`, `hbc_rec_total` and `hbc_rec_deletion` as LOGIN roles that carry their own `statement_timeout` (4 s, 15 s, 4 s, 4 s), `idle_in_transaction_session_timeout` 30 s and `CONNECTION LIMIT` (30, 10, 1, 4) (Infra R-06, R-16); and the migration owner's login `hbc_rec_migrator`, a member of `hbc_rec_owner` that reaches it through `SET ROLE` (Q9). No password is set;
    - `0002_tables.sql`: `records`, `record_groups` with `record_groups_pkey (record_id, finding_ref, procedure, check_id)`, `record_groups_view` and the partial unique index `record_groups_first (record_id, procedure, check_id) WHERE record_first` (R-14), `insurance_total` (one row, starting at 0), `deletion_runs`, and the one-row `record_clock (offset_seconds)` at 0 (R-13). No created-at or updated-at column and no trigger;
    - `0003_functions.sql`: each `SECURITY DEFINER` with `search_path` set to the record schema then `pg_temp`, and typed parameters only (R-09). The functions are `store_record`, `increment_insurance_total`, `grouped_counts(now)`, `insurance_total`, `delete_due_records(now, batch)`, `count_due_records(now, grace)`, `record_store_size`, `record_store_upkeep`, `record_clock_offset` (Infra R-01), `record_deletion_run`, `delete_old_runs(now)` and the owner-only `set_insurance_total(count)`. `store_record` checks that each (procedure, check ID) of the record has exactly one `record_first` row and that every group row carries the record's ID and delete-by time (R-14). The store's clock is `now()` plus `record_clock.offset_seconds`. A `now` more than 5 minutes from it, or a `delete_by` outside +89 days to +90 days and 1 hour, raises `clock-out-of-bounds` and changes nothing (R-06);
    - `0004_grants.sql` revokes `EXECUTE` from `PUBLIC` on every function, grants each role only its own functions, and grants no table rights to any role.
- [x] **Step 5: Data model tests (write and run).** (NFR7.2, NFR7.3, NFR7.4, NFR8.1, NFR14.2)
  - Jest:
    - each new or changed contract schema refuses an unknown field at every level and an unknown plan, rating or reason code, and accepts a valid synthetic value. `helpful` with a reason, `too-small` with `wrong` and `amount-wrong` with `not-helpful` are each refused (BR1.3);
    - the record schema refuses a `deleteBy` that is not `storedHour` plus 90 days, a `storedHour` with minutes, an unknown `schemaVersion`, and a record of 64 KB plus one byte; it accepts one at exactly 64 KB;
    - the registry lists exactly the five feedback-insights entities (BR4.3, CN-25);
    - the logger keeps both bill-analysis's and this unit's reason codes, drops an unregistered code, and replaces only one unit's check on re-registration (CN-29); the new events and count fields are kept and an ID-like value is dropped (CN-38);
    - update `tests/unit/contracts/model/{shapes,registries}.test.ts` and `tests/unit/contracts/infra/logger.test.ts` to the new shapes and signature.
  - Database (`tests/db/feedback-insights/migrations.test.ts`, `roles.test.ts`):
    - the sequence applies from empty in order, and a changed file is refused;
    - applying `0001_roles.sql` to a second database of the same container succeeds (idempotent roles);
    - the four function roles have LOGIN, their `statement_timeout`, `idle_in_transaction_session_timeout` and connection limits as listed; the owner cannot sign in and is not a superuser; the migrator reaches the owner only through `SET ROLE`;
    - there are no time columns or triggers on any record table (catalogue query).
  - Update `tests/unit/contracts/model/rulesAccessShapes.test.ts` for the two new reference lists.

#### Data access

- [x] **Step 6: Data access — guarded session store and the late-write guard (implement).** (CN-35, CN-36; NFR3.3, NFR3.9, NFR7.5, NFR8.4, NFR8.6; BR4.1; NFR Design R-05, R-07)
  - `contracts/server/store/guardedSessionStore.ts` declares the owner-level interface of security-design section 3, with every operation asynchronous and answering a `Result`:
    - `entity<T>(name, schema)` refuses a name that is not one of the owner's registry entities;
    - `markClosed(sessionId, { now, deadlineMs })` keeps the first `closedAt` and sets the expiry to `now` plus 24 hours. A second call is a no-op apart from the expiry (R-05);
    - `isClosed(sessionId)` answers `Result<boolean>`;
    - `deleteSession(sessionId, { now, deadlineMs })` removes every row but the marker and extends the marker to `now` plus 24 hours (NFR3.9);
    - `GuardedEntity<T>`: `putIfOpen`, `insertIfAbsentIfOpen` (answers the stored value), `incrementIfOpen(sessionId, key, { expiresAt, deadlineMs })` answering `Result<number>`, the new count (R-05), `removeIfOpen`, `find` and `list`;
    - a deadline reached answers `STORE_UNAVAILABLE`; the default deadline is `STORE_POLICY.attemptTimeoutMs` (5 s).
  - `InMemoryGuardedSessionStore` does each operation as one synchronous step inside its promise, keeps an absolute expiry per row and removes expired rows on read and in a sweep. It takes an injected clock. Two store handles may share one backing map, which is how the tests stand in for a second process.
  - **CN-36 (Q2 A).** `LateWriteGuard` keeps its synchronous in-process API, so the document-intake and case-processing stand-ins are unchanged. It gains one additive method, `closeWithin(sessionId, { deadlineAt, clock }): Promise<Result<{ drained: boolean }>>`. It records the local marker (a second call keeps the first) and resolves when no write is in flight or at the deadline, whichever is first. It never fails silently: a deadline reached answers `{ drained: false }`. The guarded store is the only authority on "deletion has started" across processes. The guard takes no store argument. CN-36 lists the changed signatures exactly: the new `closeWithin`; `FeedbackInsightsStandIn` deleted with its synchronous `isClosed` (Step 11); and no other caller changes.
  - `units/feedback-insights/session/sessionFeedbackStore.ts` creates the five `GuardedEntity` instances through `entity<T>` only.
- [x] **Step 7: Data access — the record store and its clients (implement).** (NFR1.2, NFR2.1, NFR3.3, NFR7.1, NFR7.2, NFR7.7, NFR8.2, NFR8.5; BR3.3, BR5.9, BR6.3, BR7.1 to BR7.4; TS-1, TS-2; Q3)
  - `store/recordStore.ts` declares one interface per role, so a module holds only its role's operations:
    - `RecordWriter`: `storeRecord(record, groups)` answering `{ inserted }`, and `incrementInsuranceTotal()`;
    - `RecordReader`: `groupedCounts(now)`;
    - `RecordDeletion`: `deleteDueRecords(now, batch)`, `countDueRecords(now, graceSeconds)`, `storeSize()`, `upkeep()`, `clockOffset()`, `recordDeletionRun(run)` and `deleteOldRuns(now)`;
    - `TotalReader`: `insuranceTotal()`.
  - `store/inMemoryRecordStore.ts` implements all four with the same semantics as the functions: insert-if-absent, the time bounds against its own clock plus an offset, hiding expired records, the BR7.3 fold, batches and the double-flag refusal. The container uses it (no hosted store exists).
  - `store/pg/pool.ts` builds one small pool per role from its environment variable: the client `query_timeout` (5 s, or 15 s for the reader); a connection that hit it is destroyed, not returned; a 1 s connection wait; idle close after 10 minutes and replacement after 30 minutes (performance design section 5). TLS: outside the test profile it requires `sslmode=verify-full` and refuses plain connections (NFR7.1). Pool sizes: web writer at most 5, web reader at most 2, worker writer 2, worker deletion 2.
  - `store/pg/{writerClient,readerClient,deletionClient,totalClient}.ts` each call only their role's functions, with parameterised queries. `store/pg/pgRecordStore.ts` composes them for the tests.
  - `store/migrate.ts` is the unit's own forward-only runner for `migrations/records/`, with its own `record_migrations` table and the checksum refusal of the rules-access runner. It runs as the migrator and issues `SET ROLE hbc_rec_owner` (Q3 A, Q9 A).
- [x] **Step 8: Data access tests (write and run).** (NFR3.3, NFR3.9, NFR7.1 to NFR7.3, NFR7.5, NFR8.2, NFR8.5, NFR14.4; NFR Design R-13, R-14, R-17; Infra R-01, R-16)
  - Guarded session store (`tests/unit/contracts/infra/guardedSessionStore.test.ts`):
    - every guarded write after `markClosed` answers `SESSION_INVALID`, including through a second handle on the same backing map;
    - `markClosed` twice keeps the first `closedAt`; a late `deleteSession` extends the marker by 24 hours; after deletion only the marker remains;
    - `incrementIfOpen` answers 1, 2, 3 and expires at its absolute time; it is refused after close;
    - `insertIfAbsentIfOpen` answers the first stored value to two racing calls;
    - an unregistered entity name is refused; a deadline answers `STORE_UNAVAILABLE`;
    - cross-session: a read or write under one session ID never reaches another.
  - Late-write guard: `closeWithin` answers `drained: true` with no write in flight, `drained: false` at its deadline with one in flight, and keeps the first marker. The existing `tests/unit/contracts/infra/lateWriteGuard.test.ts` stays green.
  - Record store conformance suite (`tests/unit/feedback-insights/store/conformance.ts`), run against the in-memory store in Jest and against PostgreSQL in `tests/db/feedback-insights/store.test.ts`:
    - insert-if-absent answers `inserted: false` on a repeat and leaves one record;
    - a double-flagged record is refused whole (R-14);
    - a `now` 5 minutes and 1 second from the store's clock, and a `delete_by` outside the bounds, give `clock-out-of-bounds` and change nothing;
    - an expired record is never counted; `delete_due_records` leaves a record that is not yet due and deletes in batches of 500;
    - `grouped_counts` never returns a group under 5; with an "Other" of 3 records it hides both "Other" and the total (S12); a finding with two check IDs and a record with two procedures count as BR7.2 says;
    - 50 concurrent increments raise the total by exactly 50 (NFR14.4);
    - `delete_old_runs` removes a 31-day-old run and keeps a 29-day-old one.
  - Database-only tests (`tests/db/feedback-insights/roleMatrix.test.ts`, `hardening.test.ts`, `clock.test.ts`):
    - each role can execute only its own functions; no role can select, insert, update or delete any table directly; `PUBLIC` executes nothing; each function's `search_path` ends with `pg_temp`;
    - the total reader runs `insurance_total()` and nothing else; only the owner can run `set_insurance_total` and write `record_clock`;
    - **R-17.** No role-callable function returns records: a catalogue check of every function's return type, plus a call of each, finds no record ID, body or line. The owner's physical order is recorded as an accepted limit (Step 24);
    - **Infra R-01.** `record_clock_offset()` answers the offset to the deletion role, and the offset is not readable through any other role;
    - the reader's statement is cancelled at 15 s, the writer's at 4 s (`pg_sleep` inside a test-only function created by the test as the owner and dropped after);
    - a client query held past its client timeout destroys the connection, and the next call uses a new one;
    - the connection limit of the total reader refuses a second connection.
  - The `record_clock` tests move the offset in their own database. The database tests run one file at a time, so a moved clock never reaches another test (Infra R-03).

#### Business logic (Bolt 22)

- [x] **Step 9: Business logic — ratings, plan answer, Insurance Check, rate limiter and session deletion (implement).** (W1 to W4; NFR3.1, NFR3.3, NFR3.5, NFR7.5, NFR8.3, NFR8.5, NFR14.4, NFR14.5; BR1, BR2, BR3, BR4)
  - **FeedbackService** (`feedback/`):
    - `rateFinding` checks the input schema, enters the guard with `beginWrite`, reads the session's finding IDs from findings-report `consentedExtract` (C11, injected), answers `NOT_FOUND` for an unknown finding or another session's finding, and writes with `putIfOpen`, replacing any earlier rating and reason (BR1.4). A failed read answers `INTERNAL`;
    - `clearRating` runs the same checks and removes the row with `removeIfOpen`, answering success either way (BR1.5);
    - `recordPlan` writes the single `PlanAnswer` row with `putIfOpen` (BR2.2). It needs no report.
  - **InsuranceCounter** (`insurance/`): reads the case with bill-analysis `viewCase` (C10, injected); answers `{ counted: false }` unless `paymentMode.value` is `cashless` or `reimbursement`; inserts the flag with `insertIfAbsentIfOpen`; then calls `incrementInsuranceTotal()` on the writer. If the increment fails, it removes the flag and answers `INTERNAL` (BR3.3). Nothing else is written beside the total (BR3.4).
  - **RateLimiter** (`ratelimit/`): `incrementIfOpen` on the session's counter for the current minute window, expiring 2 minutes after the window starts. It answers `RATE_LIMITED` above 60 (NFR7.5). Every call counts, including invalid ones.
  - **SessionDataDeleter** (`session/`), on one 10 s deadline from its start (R-07): `markClosed` with at most 2 s, and a failure or time-out answers that failure and deletes nothing; then `guard.closeWithin` until 5 s from the start; then `deleteSession` in the remaining time. A repeat call answers `{ deleted: true }`. The total and the record store are never touched. `listSessionKeyedEntities` answers the five names.
  - Every operation takes the injected clock, so tests control time.
- [x] **Step 10: Business logic tests for Step 9 (write and run).** (NFR3.1, NFR3.3, NFR3.5, NFR7.5, NFR7.6, NFR8.3, NFR8.5, NFR14.4, NFR17.1; S1 to S4, S13, S14)
  - S1: two ratings of one finding leave one row with the second; S2: `helpful` with `too-small` is refused and nothing is stored; S3: another session's finding is `NOT_FOUND`, the same as an unknown ID; clearing an unrated finding succeeds.
  - Each of the five plan codes is accepted and one other value refused; two answers leave one row.
  - S4: two clicks at the same moment, then a third, on a cashless case give `counted` true, false, false and a total of 1; a self-pay case, no payment mode and no case each leave the total and the flag unchanged; a failed increment leaves neither changed; 50 eligible sessions at once raise the total by 50.
  - S13: a rating after deletion has started is `SESSION_INVALID`, and no row reappears.
  - Rate limiter: the 61st call in one minute is `RATE_LIMITED`; the next window starts again; the counter expires; it is refused after close.
  - Deletion budget on a fake clock: a slow `markClosed` past 2 s deletes nothing and fails; a write in flight is waited for until 5 s and no longer; the whole call answers within 10 s; a repeat call answers the same; after deletion no row of the five entities remains apart from the marker (S14, NFR14.5).
  - Store down: every feedback call answers `INTERNAL` (or `STORE_UNAVAILABLE` from the store) and writes nothing.
  - **NFR17.1:** every PlanChoice and RatingReason label passes findings-report's `checkWording`, imported in the test only.
  - Log capture: no line carries a session ID next to a rating, plan answer or reason code (BR8.1).

#### API

- [x] **Step 11: API — facade, container wiring, stand-in replacement, boundary additions and the four routes (implement).** (C1, C12; CN-26, CN-33, CN-36, CN-37; NFR1.1, NFR1.3, NFR7.4, NFR7.5, NFR7.9; D-CD4, D-CD8; Q1)
  - Read the Next.js docs listed under the ground rules first.
  - `units/feedback-insights/facade/` provides `rateFinding`, `clearRating`, `recordPlan`, `addInsuranceInterest`, `storeConsentedRecord`, `groupedRatings`, `deleteSessionData`, `listSessionKeyedEntities` and `deletionJob`. Each parses its input with its strict schema first and returns `Result`. Group 1 wires `storeConsentedRecord`, `groupedRatings` and the deletion job to their Group 2 modules as `NOT_IMPLEMENTED` until Step 18.
  - `index.ts` exports `createFeedbackInsights({ sessionStore, guard, records, caseReader, findingsReader, clock })`, `createFeedbackRateLimiter(...)` and `registerFeedbackInsightsLabels()`.
  - **Container** (`contracts/standins/container.ts`):
    - replace `new FeedbackInsightsStandIn()` with `createFeedbackInsights` on an `InMemoryGuardedSessionStore` and an `InMemoryRecordStore`, passing `billAnalysis` and `findingsReport` as their C10 and C11 interface types only;
    - type `StandInContainer.feedbackInsights` as the real unit;
    - register the labels next to the other units';
    - keep `checkWiring` passing for the five registry entities.
  - Delete `contracts/standins/feedbackInsights.ts`, and remove its entry from `contracts/server/registry/standIns.ts` (the findings-report precedent).
  - **Route boundary (CN-37)** in `contracts/server/routes/boundary.ts`: an optional `rateLimit(sessionId, container)` hook that runs after the session check and before the body is read, and an optional `maxBodyBytes` passed to `readJsonBody`. Existing routes pass neither and are unchanged.
  - **The four handlers** in `contracts/standins/familyApi.ts`, in the order Origin, session, rate limit, strict schema, operation (security-design section 4), each with `maxBodyBytes: 1024`:
    - `PUT /findings/{findingId}/rating` and the new `DELETE /findings/{findingId}/rating` answer 204;
    - `PUT /plan` answers 204, and 422 for an unknown code;
    - `POST /insurance-interest` answers 204 for both `counted: true` and `counted: false`;
    - each documents `RATE_LIMITED`, logs `feedback.call` with its operation and duration only, and needs gates `all`.
  - `app/api/findings/[findingId]/rating/route.ts` adds `export const DELETE = route.DELETE.handler`. The other two route files are unchanged.
  - Regenerate `openapi/family-api.json` (`npm run openapi:generate`).
- [x] **Step 12: API tests (write and run).** (NFR1.3, NFR3.1, NFR7.4, NFR7.5, NFR7.9, NFR20.1)
  - Route tests (`tests/unit/feedback-insights/routes/`), through the handlers with the container:
    - a foreign Origin gives 403 `ORIGIN_REJECTED` before the session is read; no cookie gives 401;
    - the 61st call in a minute gives 429 `RATE_LIMITED`, and an invalid body still counts toward it;
    - a body over 1 KB, an extra field, an unknown code and a bad finding ID each give 422;
    - every response carries `Cache-Control: no-store`;
    - `DELETE` rating gives 204; another session's finding gives 404.
  - Facade tests with the real bill-analysis and findings-report units on a synthetic bill: W1 to W4, each with a happy path and at least two error or edge cases from functional-spec section 10.
  - **NFR1.3:** with the feedback store made to fail, the full check, report and letters still work through the container.
  - Update the existing tests that touch the stand-in or the routes: `tests/unit/contracts/standins/{shapeSuite,logScan,container,crossSession,failurePaths,sessionPrivacy}.test.ts`, `tests/unit/contracts/harness/operationTables.ts`, `tests/unit/contracts/api/{routes,coverage}.test.ts`.
  - `npm run openapi:check` passes.
- [x] **Step 13: Group 1 verification (run).** (NFR20.1)
  - Run `nvm use`, then `npm run lint`, `npm run format:check`, `npm run typecheck`, the unit-scoped Jest commands of `unit-test-instructions.md`, `npx jest tests/unit/contracts tests/unit/bill-analysis tests/unit/findings-report tests/unit/rules-access tests/unit/accuracy-runner` (the logger signature change), and the database tests of this unit and rules-access against the throwaway container.
  - Report any gap, without hiding it.

**Review stop.** Generation stops here. You review Group 1 before Group 2 starts.

### Group 2 — the consented record, deletion, the quality view, pipeline and records (Bolt 23). Stop for your one commit after Step 24.

#### Business logic (Bolt 23)

- [x] **Step 14: Business logic — term matching in bill-analysis and the two reference lists in rules-access (implement).** (CN-30, CN-31; NFR16.1; BR5.14; Q12)
  - `units/bill-analysis/views/clinicalTerms.ts` matches each diagnosis and procedure read against the `procedure-term` and `diagnosis-term` lists of the snapshot the case was checked with: lower-cased, punctuation and spaces collapsed, equal to a term's name or one of its synonyms. `consentedExtractOf` then gives the matched standard names (at most 10 each, without duplicates) and the not-on-list counts, never the strings as read (CN-30). The snapshot is the one bill-analysis already holds for the case.
  - rules-access: the launch load and the snapshot builder carry the two lists. They may be empty at launch. `tests/fixtures/synthetic/rules-access/` gains a small made-up `clinical-terms.json` (for example "Dengue fever" with a synonym).
  - Record in `code-summary.md` that the vocabulary change of Step 3 changes the check-logic digest, so any real-bill release needs a new approved accuracy run (NFR16.1).
- [x] **Step 15: Tests for Step 14 (write and run).** (BR5.14; NFR8.1; S6)
  - "Dengue fever" listed and "Ramesh Kumar - Dengue fever" not listed give `["Dengue fever"]` and 1 not on the list; S6 gives no name and a count of 2; synonyms, case and punctuation match; an empty list gives only counts; 11 matches keep 10.
  - The existing `tests/unit/bill-analysis/views` and `facade` tests are updated to the new clinical summary; the rules-access launch-load and snapshot tests accept the two lists.
- [x] **Step 16: Business logic — RecordBuilder (implement).** (functional-spec section 6.1; NFR6.1, NFR8.1, NFR14.2; BR5.1 to BR5.8, BR5.11 to BR5.14, BR6.1, BR6.2; R-14; Q4)
  - `record/` is pure: it takes the two extracts, the session's ratings and plan answer, the record ID and the clock, and gives the record and its group rows.
  - It builds field by field (BR5.1): `storedHour` rounded down (BR6.1) and `deleteBy` 90 days later (BR6.2); hospital and city scrubbed (BR5.6); age band and gender (BR5.7); admission month and length of stay (BR5.4); lines `L1…` with standard description or "Unmatched <category> line" (BR5.5), day of stay (BR5.3) and only the values that parse strictly (BR5.8); findings `F1…` with their line refs, final rating and reason, and no mark (BR5.11, BR5.12); the plan answer (BR5.13); procedures and diagnoses as given (BR5.14).
  - **Group rows (R-14, Q4 A).** The builder explodes each finding into one row per procedure of the record (or `(not recorded)`) and per check ID. It removes duplicate procedures and check IDs first. `recordFirst` is set on the row of the finding with the lowest numeric index for each (procedure, check ID), so `F2` comes before `F10`. Hospital and city keys are lower-cased with spaces collapsed.
  - The result is checked against the record schema, including the 64 KB limit.
- [x] **Step 17: Tests for Step 16 (write and run).** (NFR6.1, NFR8.1; S5, S7, S15, S16; TS-9)
  - S5 field by field, as in functional-spec section 9; S7: a printed amount "Rs. 1,2O0/-" is left out and its text is not kept; S15: a rating of a removed finding is dropped; S16: "Dr Rao Clinic" is left out.
  - BR5.3 examples: admission 3 March gives day 1 on 3 March, day 3 on 5 March, "before-admission" on 1 March, "unknown" when undated. BR5.4: 30 March to 2 April gives 3; a same-day stay gives 0; no discharge gives no length.
  - The scrub corpus: synthetic names with honorifics, phones, UHIDs, PIN codes, emails and policy numbers are each scrubbed or left out; "Sunrise Hospital, Banjara Hills" and "Hyderabad" are kept.
  - Property tests (fast-check):
    - two builds of the same input are equal apart from the record ID (NFR6.1);
    - no session, case, line or finding ID, and no canary from the extract text, appears anywhere in the record (BR5.2);
    - each (procedure, check ID) has exactly one `recordFirst` row, and the row count equals findings × unique procedures × unique check IDs;
    - the scrub never keeps a run of four or more digits, an `@` or a listed label word.
  - The 64 KB limit refuses an oversize synthetic record.
- [x] **Step 18: Business logic — ConsentedRecordWriter, DeletionJob and QualityViewQuery (implement).** (W5 to W7; NFR1.2, NFR2.1, NFR3.3, NFR3.4, NFR3.6, NFR8.2 to NFR8.4, NFR18.1; BR4.1, BR5.9, BR5.10, BR5.15, BR6.3 to BR6.6, BR7.1 to BR7.5; CN-24, CN-32, CN-34; R-15, R-19; Infra R-01)
  - **ConsentedRecordWriter** (`consent/`), on one 10 s deadline (NFR3.3):
    - `beginWrite` before the first read, refusing with `STORE_FAILED` and no log once deletion has started (S20); `endWrite` only once every store call it made has settled;
    - reads the two extracts and the session's answers in parallel, each call with the 5 s limit and no retry (CN-34);
    - bill-analysis `NOT_FOUND` answers `{ stored: false, reason: "nothing-to-store" }` with no write and no line (BR5.15);
    - builds and checks the record; saves the token with `insertIfAbsentIfOpen` and uses the stored ID (BR5.9); calls `storeRecord`;
    - checks the deadline before each step and starts no call after it has answered; a late extract answer is discarded;
    - any failure logs `unit.failure` with step `consented-record` and its reason code, and answers `STORE_FAILED`. A success writes no line (BR8.2).
  - **DeletionJob** (`deletion/`): name `consented-record-deletion`, `intervalSeconds` 60, schedule "every minute" (CN-24). Each run repeats `deleteDueRecords(now, 500)` until fewer than 500 are deleted, deletes run rows older than 30 days, records the run, and answers `{ processed }`. After each run it logs `record-store.gauges`: past due by more than 5 minutes and more than 1 hour, store size in bytes, records and group rows, cleanup age, and the clock offset from `record_clock_offset()` (Infra R-01). A store fault keeps what was deleted, records a failed run if it can, logs `unit.failure` with `deletion-failed` (or `clock-out-of-bounds`) and answers the failure, so the job runner alerts.
  - **QualityViewQuery** (`quality/`): one `groupedCounts(now)` call with the 15 s limit and no retry (CN-34), checked against the strict `GroupedRatings` schema. A time-out answers `INTERNAL` with no partial counts. The same fold is computed in memory over the returned rows as a second check, and any disagreement answers `INTERNAL`. The "Other" distinct count is a hash aggregate on record ID over the small groups' rows only (R-15).
  - The facade operations of Step 11 now call these modules.
- [x] **Step 19: Tests for Step 18 (write and run).** (NFR1.2, NFR3.3, NFR3.4, NFR3.6, NFR7.6, NFR7.8, NFR8.1 to NFR8.4, NFR18.4, NFR20.1; S8 to S12, S14, S17 to S22)
  - On a fake clock and the fake session store (delays, failures, "stop answering"):
    - S8: four failing attempts each answer `STORE_FAILED` with `unit.failure`, and no record exists;
    - S9: attempt 1 commits but times out; attempt 2 answers `stored: true`; one record exists;
    - S17: no case gives `nothing-to-store`, no record and no line;
    - S19: deletion starting during a slow attempt waits for its store calls up to 5 s, then deletes the token; at most one record exists and no session row remains;
    - S20: an attempt after deletion started gives `STORE_FAILED`, with no token and no record;
    - an attempt with three slow calls answers at 10 s and starts no call after that; a late extract leaves no trace.
  - Deletion job, on a fake clock and the in-memory and PostgreSQL stores:
    - S10: stored at 14:59:59 UTC gives `storedHour` 14:00; from `deleteBy` on, reads ignore it, and the next run removes it;
    - S11: a run failing partway keeps its deletions, records a failed run and the runner raises `alert.scheduled-job-failed`; the next run deletes the rest;
    - S18, S21 and S22 through the contracts job runner: restart catch-up with no missed alert; a tick 5 ms early runs on the next tick; a stalled tick raises `alert.scheduled-job-missed`;
    - the gauges event carries counts only and the clock offset; a non-zero offset is reported.
  - Quality view: S12; a time-out gives `INTERNAL` with no counts; a store answer whose fold disagrees is refused; the output schema refuses any record ID, line, amount, day, age band, gender or plan answer.
  - Integration through the facade with the real bill-analysis and findings-report units: a test helper performs the consented close as session-privacy will, under `CONSENTED_RECORD_POLICY`, then `deleteSessionData` (Q11 A).
  - **Data inventory.** A synthetic bill carries the six identifiers and canaries in line descriptions, the hospital name and the clinical summary. None reaches the stored record, apart from the scrubbed hospital and city. No session ID, line ID, finding ID or calendar date is in the record store.
  - **Log scan.** Over every scenario S1 to S22, only listed events, steps and codes appear, and no line carries a record ID, the token, `storedHour`, `deleteBy` or any canary (NFR7.6, NFR18.4).

#### Frontend behaviour (no screens in this unit)

- [x] **Step 20: End-to-end route checks on the production build (implement and run).** (NFR7.4, NFR7.9; Q1)
  - This unit has no screen. family-ui (U8) owns the feedback and storage screens.
  - Playwright, in `tests/e2e/feedback-insights/feedback-routes.spec.ts`, against the production build:
    - each of the four routes answers 403 to a foreign Origin and 401 without a session;
    - with a synthetic session past the gates, `PUT /api/plan` answers 204, an unknown code 422, and every response carries `Cache-Control: no-store` and `X-Content-Type-Options: nosniff`;
    - a second request is not served from a cache.

#### Environment and build configuration

- [x] **Step 21: Alerts and performance tests (implement and run).** (NFR1.1, NFR1.2, NFR2.1, NFR14.1 to NFR14.3, NFR18.2; Infra R-02, R-05; NFR Design R-15)
  - **Alerts.** `units/feedback-insights/telemetry/alerts.json` holds the rules of monitoring-design that this unit's events can drive: records more than 1 hour past due; clock offset not zero; any `clock-out-of-bounds`; feedback error rate over 5% for 10 minutes; feedback p95 over 300 ms and **p99 over 1 s** (Infra R-02); quality view failing 3 times in a row or p95 over 4 s; cleanup age over 24 hours; capacity. `telemetry/alertEvaluator.ts` is a local evaluator, following findings-report's but not importing it. Alert injection tests show each rule fires and clears. The absence check, the job runner's alerts and the session-privacy alerts stay where the design puts them.
  - **Route load test (Q6 A)** in `tests/perf/feedback-insights/routes.perf.test.ts`: 50 synthetic sessions, each at its 60-a-minute limit, so 3,000 calls a minute across the four route handlers in process, against the in-memory stores with a configured delay. The short form runs 1 minute; the full form runs 10 minutes. It records p95 and p99 against 300 ms and 1 s, and the 429 count. Results go to `perf-results/feedback-insights-routes.json`, compared with the targets and recorded, never blocking merge. The run against a hosted test environment is Build and Test's (team.md).
  - **Record-store timing** in `tests/db/feedback-insights/timing.test.ts`, reading `FEEDBACK_INSIGHTS_PERF=short|full` and writing `FEEDBACK_INSIGHTS_PERF_RESULTS`:
    - short: 15,000 records at the typical mix; the quality view and one batch of 500;
    - full: about 150,000 records in the heavy mix (about 11 million group rows); 20 quality-view requests, including the "Other" pass (R-15); the 500-record batch within 4 s; and the 2,000-record catch-up in the heavy mix within 10 s (NFR2.1, NFR14.3);
    - the stored size per record and per group row is recorded beside the 400-byte estimate (R-19).
- [x] **Step 22: Pipeline, commands, architecture checks and digest (implement and run).** (NFR3.8, NFR7.7, NFR7.8, NFR16.1, NFR21.1; Infra R-01, R-04, R-05, R-10)
  - **`package.json`:** `test:db` adds `tests/db/feedback-insights`; add `feedback-insights:migrate`, `feedback-insights:insurance-total`, `feedback-insights:seed-total` and `feedback-insights:store-check`, each through `tsx` as the rules-access commands are.
  - **Harness.** `scripts/rules-access/test-db.mjs` is unchanged: the record store gets its own database per test file in the same throwaway container, through `tests/db/feedback-insights/recordDbHarness.ts`, which reuses `adminUrl` and `describeDb` from `tests/db/rules-access/dbHarness.ts`. It applies `migrations/records/`, sets passwords made in the run on the five logins, and hands out one pool per role (Infra R-04 (a), (b)).
  - **`.github/workflows/checks.yml`, job `database`** (Infra R-04, R-05; Q7 A):
    - the path regex adds `units/feedback-insights/`, `tests/unit/feedback-insights/`, `tests/fixtures/synthetic/feedback-insights/`, `scripts/feedback-insights/` and `contracts/server/store/` (`migrations/` and `tests/db/` already match);
    - the test step sets `FEEDBACK_INSIGHTS_PERF`, `FEEDBACK_INSIGHTS_PERF_STRICT` and `FEEDBACK_INSIGHTS_PERF_RESULTS` beside the `RULES_ACCESS_PERF*` variables;
    - the heavy full form runs in its own step with its own `timeout-minutes: 60`, only on the nightly schedule, and the job's limit becomes 120 minutes on the schedule and stays 45 minutes otherwise;
    - the upload step uploads both `rules-access-timing.jsonl` and `feedback-insights-timing.jsonl`.
  - **Commands** in `scripts/feedback-insights/`:
    - `migrate.ts` reads `RECORD_STORE_MIGRATION_DATABASE_URL` and applies `migrations/records/`;
    - `insurance-total.ts` reads `RECORD_STORE_TOTAL_DATABASE_URL` and prints the total (the builder's machine);
    - `seed-total.ts --count <n>` is the one-off owner task, run by the migration step with the migrator's login, never from the builder's machine (Infra R-10);
    - `store-check.ts` is the post-deploy store check, run by the migration step with the migrator's login: it reads `record_clock` (must be 0) and each role's timeout and connection limit (Infra R-01).
    - Each is tested against the throwaway database in `tests/db/feedback-insights/commands.test.ts`.
  - **Architecture checks** in `tests/unit/feedback-insights/architecture/*.test.ts`, reading source files only:
    - the import rules of Step 1 hold;
    - every session-keyed entity of the unit is created through `entity<T>`, and no unguarded write path exists;
    - each credential variable is read only by its role's module;
    - every event, step and reason code the unit uses is on the logger's lists;
    - the four route files are dynamic and export no static segment config, `revalidate` or `"use cache"`;
    - no usage-reporting package is imported.
  - **Digest.** Run `npm run check:logic-digest` and record the new digest that follows from Step 3's change to `vocabulary.ts`.
- [x] **Step 23: Full verification run.** (NFR20.1)
  - Run `nvm use`, then:
    - `npm run lint`
    - `npm run format:check`
    - `npm run typecheck`
    - `npx jest --coverage`
    - `npm run openapi:check`
    - `npm run check:client-import`
    - `npm run check:logic-digest`
    - `npm run test:db:up`, the database tests of this unit and of rules-access and accuracy-runner, then `npm run test:db:down`
    - `NEXT_TELEMETRY_DISABLED=1 npx playwright test`
    - the two performance short forms
  - The project-wide 80% line floor and the unit-scoped 80% floor (`unit-test-instructions.md`) must both hold. Any gap is reported, not hidden.
  - Every pre-existing test stays green, or is updated in this plan because its shape or signature changed.

#### Documentation and traceability

- [x] **Step 24: Records (write).** (NFR20.1, and every ID)
  - In this folder:
    - `source-manifest.json`: every created, changed and deleted file, with its purpose;
    - `code-summary.md`: what was built, the decisions applied, the change notes CN-24 to CN-38, the digest change and its accuracy-run consequence, the owner's physical-order limit accepted under R-17, the measured row size against the 400-byte estimate, and the follow-ups below;
    - `traceability.json`: every one of the 17 acceptance criteria (OK or N/A as carried), the 47 NFRx.y IDs and the 44 rules BR1.1 to BR8.2, each with its target file and test. Every OK target must be an existing file; a script in the step checks each path.

**Final stop.** Generation stops here for your one commit.

## Carried points and decisions

| Point | Fix | Named test | Step |
|---|---|---|---|
| NFR Design R-05 (Major): the guard's synchronous `isClosed` and `marker` cannot read the async store; `close()` cannot report failure; the second `markClosed` has no deadline; `incrementIfOpen` has no return; "existing callers unchanged" is false | CN-36 (Q2 A): the guarded store is the only cross-process authority; `LateWriteGuard` gains `closeWithin` returning `Result<{ drained }>` and keeps its synchronous API; `markClosed` a no-op on repeat; `incrementIfOpen` answers `Result<number>`; the stand-in is deleted; CN-36 lists the exact changed signatures | `guardedSessionStore.test.ts` (refused after close through a second handle; `markClosed` twice); `closeWithin` drained and not drained; deletion budget fake-clock test | 3, 6, 8, 9, 10, 11 |
| NFR Design R-13: the offset as a database setting can be set by any login | One-row `record_clock`, written only by the owner, read only by the functions | Only the owner writes it; other roles cannot read it | 4, 8 |
| NFR Design R-14: duplicate procedures; `record_first` not enforced; who explodes; text order of `finding_ref` | The builder explodes and removes duplicates (Q4 A); `store_record` checks one first row per (procedure, check ID); partial unique index; numeric order | Double-flagged record refused; property test of one first row | 4, 8, 16, 17 |
| NFR Design R-15: the "Other" distinct pass and the heavy-mix catch-up are not timed | Hash aggregate on record ID over small groups only; full timing includes it; 2,000-record catch-up in the heavy mix | `timing.test.ts` full form | 18, 21 |
| NFR Design R-16 and Infra review "settled": connection limits below the pool sums | Writer 30, reader 10, total reader 1, deletion 4 in `0001_roles.sql` | Role attribute test; total reader refuses a second connection | 4, 5, 8 |
| NFR Design R-17 and Infra R-07: the read-order test cannot pass | "No role-callable function returns records" and "no role can select a table"; the owner's physical order is an accepted limit | Function return-type and call test; role matrix | 8, 24 |
| NFR Design R-18 and Infra R-08: refinements unrecorded; `clock_out_of_bounds` spelling | One spelling, `clock-out-of-bounds`, in code; refinements listed for sign-off | Logger keeps `clock-out-of-bounds` and drops the underscore form | 4, 5, follow-ups |
| NFR Design R-19: blast-radius tolerances; row size about 400 B | Tolerances corrected at sign-off; the size per group row is measured and the store-size gauge replaces the estimate | `timing.test.ts` records the size | 18, 21, follow-ups |
| Infra R-01 (Major): `record_clock` has no read path | Deletion-role function `record_clock_offset()`; the deletion job publishes it; the post-deploy check runs as the migrator's login in the migration step (`store-check.ts`) | Offset readable through the deletion role only; `commands.test.ts` | 4, 8, 18, 22 |
| Infra R-02 (Major): no route load test at 3,000 calls a minute and no p99 line | In-process load test with 50 synthetic sessions, p95 and p99 recorded (Q6 A); p99 1 s alert rule; the hosted run is Build and Test's | `routes.perf.test.ts`; alert injection for p99 | 21, follow-ups |
| Infra R-03: `--runInBand` is a whole-run flag | No flag added; `jest.db.config.ts` already runs one file at a time, one database per file | Runner readiness | 2, 8 |
| Infra R-04: `checks.yml`, `package.json` and harness changes not listed | Same container, one database per file; `test-db.mjs` unchanged; `test:db` adds the folder; path regex; env names; both timing files uploaded; idempotent roles | Database job run; second-database role test | 5, 22 |
| Infra R-05: the 45-minute limit and the heavy nightly run | Heavy run in its own step with a 60-minute step limit, nightly only; job limit 120 minutes on the schedule (Q7 A) | Workflow review; nightly run duration recorded | 22 |
| Infra R-06: are the function roles login roles | They are LOGIN roles carrying `statement_timeout`, idle timeout and connection limit; the migrator reaches the owner through `SET ROLE` (Q9 A) | Role attribute test | 4, 5 |
| Infra R-09: pooler pool per role; CI pins PostgreSQL 18 | The pooler's server-side pool per role stays within the role limit, and the host's major version must match the CI pin or the pin changes at the hosting decision | Hosting checklist item | follow-ups |
| Infra R-10: the one-off seeding task | `seed-total.ts --count <n>` run only by the migration step; the approval of the founder's figure is a hosting-checklist item | `commands.test.ts` | 22, follow-ups |
| Infra R-11: layout of `cicd-pipeline.md` | Sign-off correction | — | follow-ups |
| NFR14.2 storage figure | Corrected at sign-off to about 2.6 GB typical and 13 to 15 GB at most at the 10-times case; the 64 KB limit is enforced | 64 KB boundary test | 4, 5, follow-ups |
| Functional Design R-17 and R-18: 8 s per call in BR4.1, section 6 and S19 | Code follows NFR3.3: 5 s per call, the deletion wait ends at 5 s | S19 fake-clock test | 18, 19, follow-ups |

**Change notes from earlier stages.**

| Design note | Entered as | What it changes in code | Step |
|---|---|---|---|
| CN-FI1 | CN-24 | `intervalSeconds` 60, label "every minute" | 3, 18 |
| CN-FI2 (widened) | CN-25 | `RecordWriteToken` and `FeedbackRateCount` in the registry | 3 |
| CN-FI3 | CN-26 | `clearRating`, `ClearRatingInput`, `DELETE` rating route | 3, 11 |
| CN-FI4 | CN-27 | PlanChoice and RatingReason enums in `PlanBody` and `RatingBody` | 3 |
| CN-FI5 | CN-28 | `GroupedRatings` | 3, 18 |
| CN-FI6 | CN-29 | merged value checks per unit; every caller updated | 4 |
| CN-FI7 | CN-30 | bill-analysis consented extract gives matched names and counts | 3, 14 |
| CN-FI8 | CN-31 | `procedure-term`, `diagnosis-term` reference lists | 3, 14 |
| CN-FI9 | CN-32 | widened `storeConsentedRecord` output | 3, 18 |
| CN-FI10 | CN-33 | `RATE_LIMITED` (429) on the four routes | 11 |
| CN-FI11 | CN-34 | no inner retries in the store attempt; one 15 s quality-view query | 18 |
| CN-FI12 | CN-35 | `GuardedSessionStore` and its in-memory implementation | 6 |
| NFR Design R-05 | CN-36 | `LateWriteGuard.closeWithin`; stand-in deleted | 6, 11 |
| (this plan) | CN-37 | route boundary rate-limit hook and body limit | 11 |
| (this plan, Q5) | CN-38 | `feedback.call`, `record-store.gauges`, label `feedbackOperation`, count fields | 4 |

## Out of scope for this unit (follow-ups)

- **family-ui (U8):**
  - the feedback, plan and storage screens and their wording;
  - handling 429 `RATE_LIMITED` on the four routes;
  - taking over the four route handlers from the contracts stand-in when it builds its routes (Q1).
- **session-privacy (U2):**
  - call `storeConsentedRecord` before deletion, only when the reason is finished or idle and consent is yes, under `CONSENTED_RECORD_POLICY`; map `stored: false` to `not-needed`; raise `alert.consented-record-dropped` after the last failure;
  - the `ENDING` page at 1 hour (NFR3.9);
  - choose a session store that provides the CN-35 operations atomically on the server with deadlines, and meets NFR8.6 (no copy beyond 24 hours, no key logging, replicas apply deletions).
- **case-processing (U5):** register `consented-record-deletion` at worker start-up with a start-up test next to the idle sweep, and call the job runner at least every 15 s (CN-24).
- **test-set-quality (U10):** the internal route that checks the staff role with `requireRole` and logs the access before calling `groupedRatings` (BR7.5, NFR7.8).
- **rules-access and internal-ui:** fill the `procedure-term` and `diagnosis-term` lists from public sources (D22) and let staff edit them.
- **bill-analysis:** an additive field with the parsed dates and amounts in the consented extract, which would remove the strict parsing of BR5.8.
- **Build and Test:** the route load test at 3,000 calls a minute against a hosted test environment, with p95 and p99 (Infra R-02).
- **CI Pipeline stage:** the release-gate additions of cicd-pipeline section 2: migrations backward-compatible with the previous release; the latest full timing results; the store-settings record; the linked accuracy run (NFR16.1).
- **Environment Provisioning, once hosting is chosen:**
  - the record store on its own server with backups off, restore history of at most 24 hours, statement and parameter logging off and routine cleanup on;
  - TLS with `sslmode=verify-full`; the five logins' passwords in the secret store; the process-to-credential mapping;
  - the pooler, with each role's server-side pool within its limit, and the host's PostgreSQL major version matching the CI pin of 18 (Infra R-09);
  - the migration step and the one-off owner task with the founder's approval of the seeded figure (Infra R-10);
  - the post-deploy checks, including `store-check.ts`; the absence alert; the dashboard; the weekly summary; the quarterly rebuild drill (NFR3.8).
- **Sign-off corrections** (design documents, not code):
  - Functional Design: BR4.1, section 6 and S19 use 5 s, not 8 s (R-17, R-18); BR4.3 and W4 list five entities, with `FeedbackRateCount`; CN-FI6's "adds no event, count field or step" is superseded by CN-38; CN-FI7's claim that `units/bill-analysis/views/` is in the check-logic digest is corrected (Q12); the change notes carry their CN-24 to CN-38 numbers;
  - NFR Requirements: NFR14.2 storage figure (about 2.6 GB typical, 13 to 15 GB at most); NFR7.2 and NFR7.7 now four function roles and the owner, with four credentials (R-18); TS-1 "own logical database" becomes its own server; the Next.js version in `tech-stack-decisions.md` (16.4.6);
  - NFR Design: security-design section 2 offset in `record_clock` (R-13) and connection limits (R-16); section 3 "existing callers are unchanged" replaced by the CN-36 list (R-05); section 10 read-order test replaced (R-17); `clock-out-of-bounds` spelling in security, reliability and observability designs and in `traceability.json` (R-18); blast-radius tolerances in `logical-components.md` (R-19); the "records stored" and "store attempt duration" metrics come from the store-size gauge and failures only (Q5);
  - Infrastructure Design: the `--runInBand` sentence (R-03); "Settled here" for R-17 (R-07); the Assumptions section moved to the end and tagged (R-11); the `record_clock` read path (R-01); a p99 1 s line in `monitoring-design.md` and corrected NFR1.1 and NFR14.1 targets in `traceability.json` (R-02); the pooler and version notes (R-09); the one-off task in the hosting checklist (R-10).
- **Release-gate items, not code here:** the pre-launch third-party security test (NFR7.10), the residency decision (NFR9.1), the incident walk-through (NFR10.1), the provider's terms (NFR19.1), and the open point for counsel on hospital and city free text (ADR-008).

## Assumptions & Open Questions

Each question gives the recommended option and a one-line reason. The plan is built on the recommended option unless you choose otherwise at the approval.

- **Q1. Who builds the four feedback route handlers?**
  - **A. (Recommended)** This plan builds them in the contracts stand-in `contracts/standins/familyApi.ts`, as findings-report did for `/report`, and adds the `DELETE` export to the rating route file. Reason: logical-components places FeedbackRoutes and RateLimiter in this unit, and NFR7.4, NFR7.5, NFR7.9 and the NFR14.1 load test can only be met and tested on real routes.
  - **B.** Leave them `notBuilt` for family-ui (U8), which owns the C1 server routes in `unit-of-work.md`, and build only the facade and the rate limiter here.
- **Q2. How is R-05 resolved?**
  - **A. (Recommended)** The guarded store is the only cross-process authority. `LateWriteGuard` keeps its synchronous in-process API and gains `closeWithin`, which answers a `Result`. Reason: the two other stand-ins keep working unchanged, and there is one source of truth for "deletion has started".
  - **B.** `LateWriteGuard` takes an optional store and gains asynchronous `Result` methods beside its synchronous ones. Two APIs on one class can disagree.
- **Q3. Record-store migration runner.**
  - **A. (Recommended)** The unit's own small runner, `units/feedback-insights/store/migrate.ts`, with its own `record_migrations` table. Reason: feedback-insights may not import rules-access internals, and the released rules-access unit stays untouched.
  - **B.** Move the rules-access runner into contracts and use it from both units, which changes a released unit.
- **Q4. Who explodes findings into group rows (R-14)?**
  - **A. (Recommended)** The pure `RecordBuilder` explodes them, and `store_record` checks them, with the partial unique index. Reason: the explosion is property-tested in Jest, and the store still refuses a double-flagged record.
  - **B.** `store_record` explodes the JSON body in SQL. One source, but harder to test and slower to change.
- **Q5. Metrics when a successful store writes no line.**
  - **A. (Recommended)** Keep BR8.2 and BR5.15: no line on a successful store or nothing-to-store. "Records stored" comes from the record count in the gauges, and the store-attempt duration only from failed attempts. Add only `feedback.call` and `record-store.gauges` (CN-38). Reason: no log line marks when a record was written, which is the ADR-008 promise.
  - **B.** Add a `consented-record.attempted` event with outcome and duration, which needs the founder to amend BR8.2.
- **Q6. The route load test (Infra R-02).**
  - **A. (Recommended)** An in-process load test now at 3,000 calls a minute with 50 synthetic sessions, recording p95 and p99, and the hosted run handed to Build and Test. Reason: it is free, it catches regressions early, and nothing is deployed yet.
  - **B.** Hand the whole load test to Build and Test.
- **Q7. The heavy nightly timing run and the 45-minute limit (Infra R-05).**
  - **A. (Recommended)** Its own step with a 60-minute step limit, nightly only, and a 120-minute job limit on the schedule. Reason: it keeps one required `database` job (infrastructure Q2 A) and pull requests keep their 45 minutes.
  - **B.** A separate nightly-only job.
- **Q8. Where the PlanChoice and RatingReason lists live.**
  - **A. (Recommended)** A new `contracts/server/vocabulary/feedback.ts`, outside the check-logic digest. Reason: a wording or list change in feedback is not a rules change.
  - **B.** In `vocabulary.ts`, which is in the digest.
- **Q9. How the migrator's login reaches the owner role (Infra R-06).**
  - **A. (Recommended)** Membership without inheritance, with `SET ROLE hbc_rec_owner` in the runner. Reason: objects are always owned by the no-login owner, and the login itself holds no object rights.
  - **B.** An inheriting membership.
- **Q10. Review stops.**
  - **A. (Recommended)** Stop after Step 13 for your review and after Step 24 for one commit, as in the findings-report precedent. Reason: one builder, and Group 1 holds every contract change.
  - **B.** Stop and commit after each Bolt (22 and 23).
- **Q11. The consented close end to end.**
  - **A. (Recommended)** Leave the session-privacy stand-in as it is, because storage consent is never recorded in the skeleton, and test W5 through an in-process close helper that applies `CONSENTED_RECORD_POLICY`. Reason: session-privacy (U2) owns the close, and the storage-consent route is not built.
  - **B.** Extend the session-privacy stand-in and build the storage-consent route here.
- **Q12. Is the term matcher in the check-logic digest?**
  - **A. (Recommended)** No. `units/bill-analysis/views/clinicalTerms.ts` stays outside the digest, and CN-FI7's text is corrected at sign-off. Reason: matching changes only the consented record, never a finding, and the vocabulary change already requires a new accuracy run.
  - **B.** Add the matcher to `LOGIC_PATHS`, so a matcher change is a rules change.
- [assumption] The procedure-term and diagnosis-term lists start nearly empty, so most procedures and diagnoses are counted as not on the list until rules-access fills them.
- [assumption] The record store's in-memory implementation in the container is enough for the skeleton; the PostgreSQL implementation is exercised only against the throwaway database until hosting is chosen.
- [assumption] The record-store timing tests run on CI runners, which are not the final host. A miss blocks only a release tag, as cicd-pipeline stage 5 says.
- **Design-versus-code conflicts found** (each handled as stated):
  - `LateWriteGuard` is synchronous and in-process, and the stand-in reads `isClosed` synchronously. The design's "the guard reads the store's marker, existing callers unchanged" cannot be built (R-05). Handled by CN-36 (Q2).
  - The route boundary has no hook between the session check and the body, and a fixed 64 KiB JSON limit. The design needs the rate limit before the schema check and a 1 KB body limit. Handled by CN-37.
  - `registerLogValueValidator` keeps one check per label. bill-analysis and accuracy-runner already both register `reasonCode`. Handled by CN-29 (CN-FI6).
  - Metrics in this code base are derived from log events. NFR18.1's "records stored" and the store-attempt duration conflict with BR8.2 and BR5.15, and CN-FI6 says no event is added. Handled by Q5 and CN-38.
  - CN-FI7 says `units/bill-analysis/views/` is in the check-logic digest; `LOGIC_PATHS` does not list it. `vocabulary.ts` is listed, so CN-31 changes the digest anyway (Q12).
  - `unit-of-work.md` gives family-ui the C1 server routes; the NFR Design places FeedbackRoutes and RateLimiter in this unit (Q1).
  - The stand-in lists three session-keyed entities; the design has five, with `RecordWriteToken` and `FeedbackRateCount`. BR4.3 still says four.
  - The stand-in's job is daily (86,400 s); CN-FI1 sets 60 s.
  - C12 in `contract-summary.md` still shows the 3-month daily job, `{ stored: true }` only and `groupedRatings: object`. The change notes CN-24, CN-28 and CN-32 record the new forms.
  - `PlanBody.answer` and `RatingBody.fixedReason` are free strings of 1 to 64 characters; CN-FI4 makes them enums.
  - bill-analysis's consented extract returns diagnoses and procedures as read; CN-FI7 replaces them with matched names and counts.
  - There is no ID kind for a record ID, and only `contracts/server/ids` may import secure random. The plan uses `newOpaqueName()` (16 random bytes), so no ID kind is added.
  - The Functional Design says 8 s per call (BR4.1, S19); NFR3.3 says 5 s. The code follows NFR3.3.
  - The NFR Design spells `clock_out_of_bounds`; the other codes and monitoring-design use hyphens. The code uses `clock-out-of-bounds`.
  - `tech-stack-decisions.md` names Next.js 16.4.3; 16.4.6 is installed.
  - `cicd-pipeline.md` asks for `--runInBand` per file; `jest.db.config.ts` already runs serially, one database per file.
  - The infrastructure specification says "the same migration step as rules-access"; its runner lives inside rules-access, which this unit may not import (Q3).
  - The infrastructure specification allows PostgreSQL 15 or later; the CI harness pins 18.
  - The session-privacy stand-in never calls `storeConsentedRecord`, because storage consent is never recorded in the skeleton (Q11).

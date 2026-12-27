# Code Generation Plan — session-privacy (U2)

This plan builds session-privacy: the anonymous session, consent, declarations and the upload gate; the idle clock; the one way a session ends, with every owner's deletion; and the store that holds all of it. It replaces the stand-ins `contracts/standins/sessionPrivacy.ts`, `sessionLiveness.ts` and `betaConsentLookup.ts` (US7.9, US1.1, US1.3 to US1.7, US7.4, US7.3, and this unit's part of US7.2, US7.5 and US9.5). In the same change it also makes the changes in contracts, case-processing, document-intake, feedback-insights, the family route table and the skeleton screens that the designs name (CN-SP1 to CN-SP17 and the NFR Design change notes).

It is built in four groups, one pass each. Each group ends with a founder review stop, a founder commit and a pull request (Q2 A):
- **Group 1, foundations (Steps 1 to 16):**
  - the unit skeleton and the contract changes;
  - the request deadline and the boundary additions, with the R-02 guard on every `after()` call;
  - the settings and the pure model;
  - the store port and its in-memory store;
  - the bootstrap and the migrations;
  - the PostgreSQL store, and the shared PostgreSQL `GuardedSessionStore` with its owner-schema template;
  - the database job step.
- **Group 2, service, ending runner and routes (Steps 17 to 32):**
  - the cross-unit changes (`preparationStatus`, `checkChunk`, feedback-insights' owner schema);
  - the C7 operations and the ending runner;
  - Discard, "I'm done" and "Start a new check";
  - the real unit replacing the stand-ins in the container (Q3 A);
  - the routes and the skeleton screens, with their end-to-end checks.
- **Group 3, idle sweep, operator commands and reliability (Steps 33 to 42):**
  - the idle sweep and its registration with case-processing's worker;
  - the operator commands;
  - the two-process tests and the pooler run;
  - the architecture checks.
- **Group 4, observability, configuration check, CI and closing (Steps 43 to 57):**
  - the counters, gauges and alerts;
  - the configuration check split before and after the migrations (R-01);
  - the deploy gate, the post-deploy and release-gate checks, and the nightly job;
  - the speed tests, the marker test and the restore drill;
  - removal of the stand-ins, then the change notes and the closing records.

Within each group the steps follow the Testing Contract: implement a layer, then write and run its tests. Synthetic data only, everywhere. No real bill is placed anywhere, in any environment, by any step.

## Sources

- **Stage rules:** `.claude/aidlc-common/stages/construction/code-generation.md` (Steps 1 to 3).
- **Founder answers:** `code-generation-questions.md` in this folder (Q1 A, Q2 A, Q3 A, answered 2026-12-27).
- **Functional design:** `construction/session-privacy/functional-design/`:
  - `functional-spec.md`: W1 to W17, the state machines in section 9, scenarios S1 to S28 in section 10, errors in section 11, change notes CN-SP1 to CN-SP16 and the consumer table 12.1 in section 12;
  - `rules.md`: BR1.1 to BR11.1;
  - `entities.md`;
  - `reviews/`.
- **NFR requirements:** `construction/session-privacy/nfr-requirements/` (NFR1.1 to NFR21.1, `tech-stack-decisions.md`), `reviews/review-02.md` (R-12 `checkChunk`).
- **NFR design:** `construction/session-privacy/nfr-design/`:
  - `security-design.md`: sections 1 to 11, the change-note table in section 11, and "Founder items carried forward";
  - `performance-design.md`, `reliability-design.md`, `scalability-design.md`, `observability-design.md` and `logical-components.md`;
  - `reviews/review-02.md`: R-14 to R-17, settled in Infrastructure Design Q1 A.
- **Infrastructure design:** `construction/session-privacy/infrastructure-design/`:
  - `infrastructure-specification.md`: deployment, server settings, roles and limits, connection total, owner schemas, pooler compatibility, app and worker host settings, secrets, the test time scale, the R-14 to R-17 corrections, the restore runbook, CN-SP17;
  - `monitoring-design.md`;
  - `cicd-pipeline.md`: stages 1 to 10b, the database step, the nightly job, the configuration check, migrations, rollback;
  - `infrastructure-design-questions.md`: Q1 to Q4, all A;
  - `reviews/review-01.md`: READY, with R-01 to R-11 carried here.
- **Inception:**
  - `inception/user-stories/stories.md`;
  - `inception/units-generation/unit-of-work.md` (U2) and `unit-of-work-story-map.md`;
  - `inception/requirements-analysis/requirements.md` (FR1.1 to FR1.12, FR2.1 to FR2.4, FR2.7, FR2.8, FR2.11, NFR2, NFR7, NFR8, NFR18);
  - `inception/contract-design/contract-summary.md` (C1, C6, C7, C8, C9, C12, the time-limit table, D-CD4, D-CD8, CN-1 to CN-6, CN-32 to CN-37, CN-CP7, CN-CP8);
  - `inception/delivery-planning/bolt-plan.md` (U2's Bolt);
  - `inception/domain-design/components.md` (SessionConsent).
- **Precedent:** `construction/case-processing/code-generation/` (plan, unit-test instructions, questions), `construction/document-intake/code-generation/`.
- **Next.js 16 guides,** read before planning and again before each route, cookie and `after()` step (`team.md`):
  - `node_modules/next/dist/docs/01-app/01-getting-started/15-route-handlers.md`;
  - `01-app/03-api-reference/03-file-conventions/route.md`;
  - `01-app/03-api-reference/04-functions/after.md`;
  - `01-app/03-api-reference/04-functions/cookies.md`;
  - `01-app/03-api-reference/04-functions/connection.md`;
  - `01-app/03-api-reference/03-file-conventions/instrumentation.md`.
- **Built code read for this plan:**
  - **contracts:**
    - `contracts/types/interfaces/units.ts` (C7 `SessionPrivacy`, C8, C9, `SessionGates`) and `c6.ts` (`SessionDataOwner`, `ScheduledJob`);
    - `contracts/server/schemas/operations.ts`;
    - `contracts/server/routes/boundary.ts` (`GateLevel`, the step order, `rateLimit`, `activity`), `afterResponse.ts`, `cookie.ts`, `origin.ts` and `probe.ts`;
    - `contracts/server/store/guardedSessionStore.ts`, `migrate.ts` and `keyedStore.ts`;
    - `contracts/server/registry/sessionKeyed.ts` and `standIns.ts`;
    - `contracts/server/retry/policies.ts` and `withRetry.ts`;
    - `contracts/server/config/runtimeConfig.ts` (`BUILD_PROFILES`) and `processingConfig.ts` (`TIME_SCALES`, `readTimeScale`, `scaleMs`);
    - `contracts/server/log/` (`events.ts`, `logger.ts`, `alerts.ts`), `contracts/server/errors/registry.ts`, `contracts/server/ids/newId.ts`;
    - `contracts/standins/sessionPrivacy.ts`, `sessionLiveness.ts`, `betaConsentLookup.ts`, `container.ts`, `familyApi.ts` and `workerComposition.ts`;
  - **units:**
    - `units/case-processing/` (`config.ts`, `operations/isPreparing.ts`, `store/pg/`, `worker/registrations.ts`, `worker/scheduledJobScheduler.ts`, `executor/deadline.ts`);
    - `units/document-intake/uploads/chunks.ts` (`appendChunk`, `detectFormat`, `FORMAT_PROBE_BYTES`);
    - `units/feedback-insights/` (`index.ts`, `session/sessionFeedbackStore.ts`, `session/sessionDataDeleter.ts`, `consent/consentedRecordWriter.ts`, `store/pg/`);
  - **app and tooling:**
    - `app/api/session/**`, `app/api/consent`, `app/api/declaration`, `app/api/storage-consent`, `app/api/probe/session`, `app/api/uploads/**`;
    - `app/_skeleton/screens/StartScreen.tsx`, `app/_skeleton/forms.ts`, `text/catalogue.ts`;
    - `infra/case-processing/bootstrap.sql`, `migrations/case-processing/`, `scripts/case-processing/` and `scripts/rules-access/test-db.mjs`;
    - `.github/workflows/checks.yml` (jobs, path filters, the `database` job) and `.github/workflows/case-processing-nightly.yml` (the real-timing job and its issue job);
    - `jest.config.ts`, `jest.db.config.ts`, `playwright.config.ts`, `package.json` scripts;
    - `tests/db/case-processing/` (harnesses), `tests/e2e/skeleton/`, `monitoring/alerts/`.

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

**How the contract maps onto this unit.** Each layer is implemented first, then its tests are written and run, in the step right after it.

| Contract layer | This unit's code | Steps |
|---|---|---|
| Data model / database behaviour | The pure model, the bootstrap, the migrations, the roles and the owner-schema template | 7, 10, 12 |
| Repository / data access | The store port, the in-memory store, the PostgreSQL store with its deadline wrapper, and the shared PostgreSQL `GuardedSessionStore` | 9, 11, 12 |
| Business logic | The C7 operations, the ending runner, Discard, finish and replace, the idle sweep, the counters, the operator commands and the configuration check | 20, 22, 23, 33, 35, 43, 47 |
| API / endpoint | The session routes, the beta-consent route, the probe route and the changed upload routes, all on the boundary | 4, 26 |
| Frontend behaviour | The existing skeleton start screen, forms and text catalogue, changed to the new shapes | 27 |

The final screens, the idle warning, the storage question and the beta screen belong to family-ui (U8).

## Story and requirement traceability

| Story, criterion or requirement | Steps |
|---|---|
| US7.9: AC7.9.1 to AC7.9.3 (one browser, cookie only, no ID in URLs or logs) | 4, 7, 20, 26, 29 |
| US1.1: AC1.1.1, AC1.1.4 (start with no account; gated routes refused) | 20, 26, 29 |
| US1.3: AC1.3.3 (notice shown before upload; version recorded) | 7, 20, 26, 27 |
| US1.4: AC1.4.1 to AC1.4.4 (consent, decline, going back) | 7, 20, 26, 27, 29 |
| US1.5: AC1.5.1 to AC1.5.4 (relationship; missing item named) | 7, 20, 27, 29 |
| US1.6: AC1.6.1 to AC1.6.3 (guardian declaration, no proof) | 7, 20, 27 |
| US1.7: AC1.7.1 to AC1.7.5 (adult declarations, including a patient who has died; `patientDeceased`) | 3, 7, 20, 26, 27 |
| US7.4: AC7.4.1 to AC7.4.8 (idle clock, pause, warning time, end at 30:00, ended screen) | 7, 8, 20, 29, 33, 34 |
| US7.3: AC7.3.1 to AC7.3.3 (Discard, confirm, truthful answer) | 22, 23, 24, 26, 29, 38 |
| US7.2 (this unit's part): AC7.2.1, AC7.2.2, AC7.2.6, AC7.2.7 (storage answer after the report; no answer counts as no; record stored before deletion) | 20, 22, 26 |
| US7.5 (this unit's part): AC7.5.3, AC7.5.5 (session end deletes; `isLive`) | 18, 20, 22, 33 |
| US9.5 (this unit's part): AC9.5.1 to AC9.5.3 (beta consent behind the switch; `betaConsentFor`) | 20, 26 |
| ACs owned by other units (AC1.1.2, AC1.1.3, AC1.1.5, AC1.3.1, AC1.3.2, AC1.3.4, AC7.2.3 to AC7.2.5, AC7.5.1, AC7.5.2, AC7.5.4, AC7.5.6 to AC7.5.8) | N/A here, with the reasons of `functional-design/traceability.json`; carried into `traceability.json` (Step 56) |
| BR1.1 to BR1.6 | 7, 9, 11, 20, 21, 31 |
| BR2.1 to BR2.4 | 7, 18, 20, 21, 26 |
| BR3.1 to BR3.7 | 7, 8, 20, 21, 27 |
| BR4.1 | 3, 4, 5, 26 |
| BR5.1 to BR5.7 | 7, 8, 20, 21, 33, 34 |
| BR6.1 to BR6.8 | 22, 24, 33, 35, 38 |
| BR7.1 to BR7.4 | 22, 23, 24, 38 |
| BR8.1, BR8.2 | 17, 20, 21 |
| BR9.1 to BR9.3 | 20, 21, 26 |
| BR10.1 | 20, 21 |
| BR11.1 | 3, 43, 44 |
| S1 to S28 | 21, 24, 29, 34, 38 (one named test each; the index is in `unit-test-instructions.md`) |
| NFR1.1 to NFR1.6, NFR2.1 | 4, 11, 23, 33, 52 |
| NFR3.1 to NFR3.13 | 4, 11, 22, 23, 33, 38, 43, 54 |
| NFR7.1 to NFR7.10 | 1, 10, 11, 12, 18, 26, 35, 41, 47 |
| NFR8.1 to NFR8.6 | 10, 12, 19, 22, 47, 48, 53 |
| NFR9.1, NFR10.1, NFR19.1 | 1, 35, 54 |
| NFR13.1 | 26, 27 |
| NFR14.1 to NFR14.7 | 11, 12, 31, 33, 39, 47, 52 |
| NFR18.1 to NFR18.5 | 3, 4, 43 to 46 |
| NFR20.1, NFR20.2, NFR21.1 | every test step; 1 (no usage reporting); 53 (marker test) |

## Ground rules for every step

- **Node and npm.**
  - Run `source ~/.nvm/nvm.sh && nvm use` first (Node v24.19.0 from `.nvmrc`).
  - Use `npm ci` and the committed lockfile.
  - Every command runs with `NEXT_TELEMETRY_DISABLED=1`.
- **Next.js 16.**
  - Read the guides listed in Sources before writing or changing a route, a cookie call or an `after()` call.
  - Every session route reads the cookie before anything else, so it is never prerendered, and every answer is `Cache-Control: no-store`.
  - `params` is a Promise.
- **Routes.**
  - The session routes stay REST route handlers declared in the C1 route table `contracts/standins/familyApi.ts`, with their OpenAPI entries. No Server Actions.
  - Every state-changing route passes the contracts boundary with `changesState`, so the Origin check (D-CD8) runs.
  - Route files under `app/api/` hold no logic.
- **Unit boundaries.**
  - `units/session-privacy/**` imports only `contracts/**`. case-processing (C9), feedback-insights (C12) and every owner (`SessionDataOwner`) arrive through the contracts interfaces, injected by the container or the worker composition.
  - The `session_privacy_worker` client is built only in `units/session-privacy/store/pg/workerClient.ts`, which is imported only from `units/session-privacy/sweep/**` and `scripts/session-privacy/{stuck-endings,continue-endings}.ts`. The app's bundle never imports them.
- **Synthetic data only.** Every session, declaration, file and bill the tests use is made up. No real bill, including a redacted one, is placed in the repository, CI, a developer machine, staging or production.
- **No session data in shared caches.** No `use cache`, no module-level cache of a session, no prerendered answer (BR1.6, `team.md`).
- **Dependencies.**
  - None added: `pg`, `zod`, `pino` and `fast-check` are already installed.
  - The throwaway PgBouncer (Step 39) is a container image pinned by digest, like the PostgreSQL image, and is not an npm package.
  - Free and open-source only. If a step finds it needs a new package, it stops and asks.
- **Secrets and environment names.** These are read only through `units/session-privacy/config.ts`, and values come only from the environment:
  - `SESSION_PRIVACY_APP_DATABASE_URL` (app);
  - `SESSION_PRIVACY_WORKER_DATABASE_URL` (worker and operator commands);
  - `SESSION_PRIVACY_MIGRATION_DATABASE_URL` (migration step only);
  - `SESSION_PRIVACY_CHECK_DATABASE_URL` (configuration-check step only);
  - `SESSION_FEEDBACK_INSIGHTS_APP_DATABASE_URL`, `SESSION_FEEDBACK_INSIGHTS_WORKER_DATABASE_URL` and `SESSION_FEEDBACK_INSIGHTS_MIGRATION_DATABASE_URL`, read through feedback-insights' own configuration (Step 19);
  - `SESSION_PRIVACY_AFTER_RESPONSE`: `available` (the default) or `unavailable`. This is the one start-up setting of R-02. See Step 4.
  - `SESSION_PRIVACY_BETA_ENABLED`: fixed `false` outside `test`, AC9.5.3.

  The time scale is case-processing's `CASE_PROCESSING_TIME_SCALE`, through `contracts/server/config/processingConfig.ts`. It is honoured only in `test`.

  Start-up refuses a credential the process does not need: the app refuses the worker, migration and check credentials, and the worker refuses the app, migration and check credentials.
- **Random IDs** come only from `contracts/server/ids/newId.ts`: session IDs and beta consent IDs, at least 128 bits.
- **Logs.**
  - Only events and fields on the contracts logger's closed lists.
  - No session ID, beta consent ID, declaration value, storage answer, cookie value or another unit's `reason` text.
  - Gauges carry no ID.
- **SQL.**
  - Durations are passed as parameters (`make_interval(secs => $n)`), never as literals, so the test time scale reaches the store.
  - Every value is a bound parameter.
  - Statements are unnamed: no `name` on any `pg` query (R-17).
  - No session-scoped feature: no session `SET`, session advisory lock, `LISTEN`/`NOTIFY`, temporary table or `WITH HOLD` cursor.
- **Quality bars.** Never lower a target, skip a test, widen a limit or exclude a file from coverage to make a step pass. A failing check stops the step, and the gap is reported.
- **No commits, pushes or branches by the developer agent.**
  - The founder commits at each group's stop (Q2 A).
  - Each cross-unit change and every consumer of it land in the same commit (D-CD4).
  - Frozen design files of other units are not edited.

## Target layout

```text
units/session-privacy/
  index.ts                 createSessionPrivacy (C7 facade, SessionLiveness, BetaConsentLookup, idleSweep)
  boundary.ts              import guard
  config.ts                environment names, process kind, credential refusal, R-02 setting
  settings.ts              limits and durations, scaled by the shared time scale (unscaled idle limits)
  model/                   gates, declarations, idle clock, ending progress, backoff (pure)
  store/
    store.ts               SessionStore port
    inMemoryStore.ts       test, skeleton and reader-test profiles (Q3 A)
    migrate.ts             migration plan for migrations/session-privacy/
    pg/                    pool.ts, transaction.ts (deadline wrapper), appClient.ts, workerClient.ts, pgStore.ts
  service/                 startSession, resolveSession, consent, declaration, betaConsent, lockAnswers,
                           activity, idleStatus, storageConsent, lookups (isLive, betaConsentFor)
  ending/                  endingRunner.ts, endRequests.ts (discard, finish, replace), waitForOwners.ts
  sweep/                   idleSweep.ts, marking.ts, slots.ts, housekeeping.ts, counters.ts
  telemetry/               events.ts, callCounts.ts
  README.md
contracts/server/deadline.ts                    Deadline helper (end time, injected clock, capped, msLeft)
contracts/server/store/pgGuardedSessionStore.ts PostgreSQL GuardedSessionStore
contracts/server/store/ownerSchemaTemplate.ts   owner-schema migration template and remove_expired()
infra/session-privacy/bootstrap.sql             schemas, migrate login, owner roles, check login (R-04)
migrations/session-privacy/                     0001_tables_roles_grants.sql
migrations/session-feedback-insights/           0001_owner_schema.sql (from the template)
monitoring/alerts/session-privacy.yml
scripts/session-privacy/                        migrate.ts, config-check.ts, deploy-gate.ts, stuck-endings.ts,
                                                continue-endings.ts, check-alerts.ts, post-deploy-check.ts,
                                                release-gate.ts, restore-drill.ts, test-pooler.mjs
app/api/beta-consent/route.ts
tests/unit/session-privacy/                     runner-smoke, config, contracts, boundary, settings, model,
                                                store, service, ending, routes, screens, sweep, operator,
                                                telemetry, alerts, architecture, scenarios, config-check,
                                                release-gate, marker
tests/db/session-privacy/                       spDbHarness.ts, processHarness.ts, migrations, roles, pgStore,
                                                guardedStore, service, twoProcess, configCheck, serverLog,
                                                sizes, postDeploy, restoreDrill
tests/perf/session-privacy/                     timing, load, backlog (Build and Test)
tests/e2e/session-privacy/                      gates.spec.ts, endings.spec.ts
```

## Carried points and decisions

The Infrastructure Design review points come first, as Q1 A orders.

| ID | Decision or carried point | Where it is applied |
|---|---|---|
| **Infrastructure Design R-01 (Major), Q1 A** | **The configuration check is split into two phases:**<ul><li>`--phase pre-migration` reads only the server: the logging, `ssl`, extension and isolation settings, every per-role and per-database override (`pg_db_role_setting`), logical slots and publications, each replica's apply delay, and the connection limit. It runs before the migration step, so the first deploy to a new environment passes once the bootstrap has run.</li><li>`--phase post-migration` reads the role rights after the migration step.</li></ul>**On a rollback to an older release** the post-migration phase fails only on what is missing or wrong:<ul><li>a listed grant missing, a wrong timeout or connection limit, a runtime role that owns something, any right for `PUBLIC`, or `remove_expired()` executable by a role other than `session_privacy_worker`;</li><li>extra grants left by a later release are reported by name and never fail the check.</li></ul>A wrong copy setting still stops the deploy before any session data is written (Infrastructure Design Q3 A kept) | Steps 47, 48, 49 |
| **Infrastructure Design R-02 (Major), Q1 A** | **One start-up setting, `SESSION_PRIVACY_AFTER_RESPONSE`, guards every `after()` call of this unit and of the boundary.**<ul><li>**`available`:** in-flight attempts are finished and recorded in `after()`, and the outcome hook runs there.</li><li>**`unavailable`:** no code calls `after()`. In-flight attempts are left running unregistered: their promises are not awaited, their outcome is recorded only if the process lives, and the claim otherwise expires. The outcome hook runs before the answer, capped by the time left before the route's answer-by time and at most 200 ms (scaled). On timeout the count is dropped and logged as `unit.failure` with code `TIMEOUT`, and the answer is never delayed past its bound.</li></ul>A test runs the end routes in `unavailable` mode with a stalled counter write: the answer arrives by 10 s and the count is dropped | Steps 4, 5, 22, 24 |
| Infrastructure Design R-03, Q1 A | The shared start script `scripts/rules-access/test-db.mjs` starts PostgreSQL with `max_connections=250`, `log_error_verbosity=terse`, `log_min_error_statement=panic`, `log_min_duration_sample=-1` and `log_transaction_sample_rate=0`. The other units' database tests are run once to show they still pass | Step 14 |
| Infrastructure Design R-04, Q1 A | The bootstrap gives the owner migration login `CREATEROLE`, so the owner migration can create `_app` and `_worker`. Every login is created without a password. The infrastructure code sets each login's credential from the secret store once hosting is decided. In tests, the database harness sets credentials made in the run | Steps 10, 12, 14 |
| Infrastructure Design R-05, Q1 A | `scripts/session-privacy/deploy-gate.ts` is the one entry that runs the pre-migration check, the migration step, then the post-migration check. The merge-triggered staging deploy job and the production release job both call it; the README and the script's header say the same. The jobs themselves are written in the CI Pipeline stage | Steps 49, 50 |
| Infrastructure Design R-06, Q1 A | The job `session-privacy-endings-nightly` in `.github/workflows/case-processing-nightly.yml` gets its own failure step. That step opens or updates one issue titled "session-privacy nightly real-timing run failed", saying the release is blocked for session-privacy paths. The case-processing issue job is not reused. `scripts/session-privacy/release-gate.ts` reads that job's last successful run through `gh api` (the job's `conclusion` and the run's `head_sha`) and compares it with the last commit touching session-privacy paths | Steps 49, 50, 51 |
| Infrastructure Design R-07, Q1 A | The database step's path filter is: `contracts/` as a whole; `units/session-privacy/`, `units/feedback-insights/`, `units/case-processing/` and `units/document-intake/`; `migrations/session-privacy/` and `migrations/session-feedback-insights/`; `infra/session-privacy/`; `scripts/session-privacy/` and `scripts/rules-access/test-db.mjs`; `tests/db/session-privacy/` and `tests/unit/session-privacy/`; `jest.db.config.ts`, `package-lock.json` and `.github/workflows/checks.yml` | Step 15 |
| Infrastructure Design R-08, Q1 A | The server connection minimum is **250**, not 200. That covers 166 plus about 10 reserved, plus room for two more owner schemas (bill-analysis and findings-report, 27 each, which brings it to 230), with headroom. This unit moves only feedback-insights to an owner schema. The others' moves are their own changes and re-check the total. The configuration check, the CI server and the README use 250 | Steps 14, 47 |
| Infrastructure Design R-09, Q1 A | `stuck-endings` lists session IDs only when run by hand at a terminal: without `--count-only` it refuses to run when standard output is not a terminal. `--count-only` prints only the count and is what automation and the post-deploy check use. The post-deploy cookie check asserts `HttpOnly`, `Secure`, `SameSite=Lax`, `Path=/` and no `Domain` without printing the cookie's value | Steps 35, 36, 50 |
| Infrastructure Design R-10, Q1 A | Each sweep run sends the gauge `session-privacy.expired-rows`, with `count` for rows removed and `failed` for owner schemas whose `remove_expired()` call failed. A rule alert "expired-row removal failing" fires when `failed` is above 0 in 5 consecutive runs, inside NFR7.3's 5 minutes. The connection count is read from the server product's own view; the README and the dashboard note say where. No new metric code is needed for it | Steps 43, 45 |
| Infrastructure Design R-11, Q1 A | `log_min_duration_sample = -1` and `log_transaction_sample_rate = 0` join the settings table in the README and the pre-migration check | Steps 14, 47 |
| NFR Design R-14 (settled in Infrastructure Design Q1 A) | `owners_alerted` records the owners that have raised `alert.owner-delete-failed`, once per owner per ending, on the 6th failed attempt. `alert.session-privacy.deletion-pending` is raised by an end route each time it answers `deleted` false | Steps 22, 24 |
| NFR Design R-15 | A waiting Discard, "Start a new check" or retried "I'm done" that finds the session row gone answers `deletionConfirmed` true and raises no alert. The same applies when the override or claim write finds the row gone | Steps 22, 24, 38 |
| NFR Design R-16 | The `next_attempt_at` filter and the worked set apply to the sweep and `continue-endings` only; a family request takes a free or expired claim regardless. After a failed cancel, `next_attempt_at` is now plus the next wait from `cancel_attempts` (1, 2, 4, 8, 16 s, then 60 s). After an owner's 6th attempt, it is now plus 60 s. The sweep allows a 5 s due tolerance | Steps 7, 22, 33, 38 |
| NFR Design R-17 | Unnamed statements only, and no session-scoped feature. The store tests also run through a throwaway PgBouncer in transaction mode with `max_prepared_statements = 0` | Steps 11, 12, 39, 41 |
| NFR Requirements R-12 (settled in NFR Design Q1 A) | A new C8 read, `checkChunk`, in document-intake. The chunk route runs `checkChunk` → `lockAnswers` → `appendChunk` while the answers are unlocked | Steps 18, 26 |
| CN-SP1 to CN-SP16 (functional-spec section 12) | Each one in the step named in the change-note table below, with its consumers in the same group | Steps 3, 4, 17, 20, 22, 23, 26, 27 |
| NFR Design change notes (security-design section 11) | `finish` purpose; `probe` input; replace with 7 s; `SessionRateCount` in the registry; `deadlineMs`, `resolvePurpose`, `onOutcome`; the `Deadline` helper; the deadline wrapper; `lastAttemptAt` and `nextAttemptAt`; `ownersAlerted`, `cancelAlerted` and `idleSkippedAt`; claim only when free or expired; over-idle end with the ENDING write only; the counter tables and `alert_state`; `failed` and the start-surge alert; `RATE_LIMITED` on five routes; the PostgreSQL `GuardedSessionStore` and template; feedback-insights' owner schema; the check login; the probe version IDs and the `requests.ts` check | Steps 3, 4, 10 to 12, 19, 20, 22, 26, 27 |
| CN-SP17 (Infrastructure Design) | The shared server's access row gains the `session_privacy_worker` exception (`USAGE` and `EXECUTE` on each owner's `remove_expired()`). The bootstrap creates `session_privacy`, the owner schemas and `session_privacy_check`. The connection minimum is 250 (R-08) | Steps 10, 12, 56 |
| Q2 A | One plan and one approval, built in four groups, each ending in a founder review, commit and pull request | Group-end Steps 16, 32, 42, 57 |
| Q3 A | The in-memory session store and in-memory `GuardedSessionStore` run in `test`, `skeleton` and `reader-test`; PostgreSQL runs elsewhere, and `launch` refuses the in-memory stores. The stand-ins are swapped out in the container in Group 2 (Step 25) and deleted in Group 4 (Step 55) | Steps 9, 25, 55 |
| For the founder at the stage gates (not acted on here) | The list under "Founder items for the stage approval" below | Listed again in `code-summary.md` |
| case-processing code review R-01 to R-05 | Fixed at the start of Build and Test (founder choice 2026-12-25), not here | Not this plan |

### Change notes and their steps

| Change note | Step |
|---|---|
| CN-SP1 `patientDeceased`, `answersLocked` on `resolveSession`; report and letter routes pass the audience | 3, 20, 26 |
| CN-SP2 `betaAnswered` in `SessionGates` and gate level `all` | 3, 4 |
| CN-SP3 `adultDeclaration` (breaking) | 3, 20, 26, 27 |
| CN-SP4 consent version IDs, no `betaConsent` (breaking) | 3, 20, 26, 27 |
| CN-SP5 `ANSWERS_LOCKED` | 3, 20, 26, 27 |
| CN-SP6 `lockAnswers` and gate level `upload` | 3, 4, 20, 26 |
| CN-SP7 `recordBetaConsent` and `POST /beta-consent` | 3, 20, 26 |
| CN-SP8 storage answer only after `reportReady` | 20, 26 |
| CN-SP9 keep-alive and status routes | 20, 26 |
| CN-SP10 C9 `preparationStatus` | 3, 17 |
| CN-SP11 `replaceExisting`, `previousDeleted` | 3, 23, 26 |
| CN-SP12 `deletionConfirmed`, `{ deleted }` 202 | 3, 23, 26, 27 |
| CN-SP13 events, gauges, alerts | 3, 43 |
| CN-SP14 `resolveSession` starts the idle end (ENDING write only) | 20, 29 |
| CN-SP15 `purpose: discard` and the discard override | 3, 4, 22, 23 |
| CN-SP16 the 2-hour ceiling | 7, 33 |
| CN-SP17 server access exception, bootstrap, connection minimum | 10, 12, 47, 56 |

## Steps

### Group 1 — Foundations: contracts, boundary, model and stores. Stop for your review after Step 16.

#### Structure and runner

- [x] **Step 1. Unit skeleton, import boundaries and production configuration skeleton (implement).** (NFR7.2, NFR7.10, NFR9.1, NFR21.1)
  - Create `units/session-privacy/`:
    - `index.ts`: an empty `createSessionPrivacy` facade;
    - `boundary.ts`;
    - `config.ts`: the names in the ground rules, the process kind (`app`, `worker` or `operator`), the credential refusal, the R-02 setting with its two values (anything else refused), and the beta switch fixed `false` outside `test`;
    - the folders of the target layout.
  - Add ESLint restricted-import blocks to `eslint.config.mjs`:
    - `units/session-privacy/**` imports only `contracts/**`;
    - `store/pg/workerClient.ts` is imported only from `units/session-privacy/sweep/**` and the two operator scripts;
    - `app/**` never imports `units/session-privacy/sweep/**` or the operator scripts;
    - no usage-reporting package.
  - `README.md` records the process kinds, the environment names, the profiles, the R-02 setting and `NEXT_TELEMETRY_DISABLED=1`.
- [x] **Step 2. Test runner check.**
  - Add `tests/unit/session-privacy/runner-smoke.test.ts`, `tests/db/session-privacy/runner-smoke.test.ts` and an empty `tests/e2e/session-privacy/` folder.
  - Run the exact commands of `unit-test-instructions.md`, "Before the first test step".
  - Add `tests/db/session-privacy` to the local `test:db` script's folder list, as case-processing did. In CI, the general database step leaves it out and its own step (Step 15) runs it, as cicd-pipeline section 2 says.
  - The step passes only when the unit and database runners run.

#### Contracts and the route boundary (cross-unit, additive except CN-SP3 and CN-SP4)

- [x] **Step 3. Contract additions (implement).** (CN-SP1 to CN-SP7, CN-SP10 to CN-SP13, CN-SP15; the security-design section 11 notes; BR4.1, BR11.1)
  - **C7** in `contracts/types/interfaces/units.ts` and `contracts/server/schemas/operations.ts`:
    - `resolveSession` input: `purpose?: "discard" | "finish"` and an optional deadline. Output: `answersLocked` and `patientDeceased`.
    - `SessionGates` gains `betaAnswered`.
    - `startSession` input: `replaceExisting?` and `probe?`. Output: `isNew` and `previousDeleted?`.
    - `recordConsent`: `noticeVersion` and `consentWordingVersion` required; `betaConsent` removed.
    - `recordDeclaration`: `adultDeclaration` replaces the two old fields.
    - New: `recordBetaConsent`, `lockAnswers`, `recordStorageConsent` (documented codes).
    - `endSession` and `discardEverything` output: `deletionConfirmed`.
    - `touchActivity` takes an optional deadline.
  - **C9:** `preparationStatus(sessionId)` answering `{ preparing, preparationEndedAt? }` (CN-SP10).
  - **C8:** `checkChunk({ sessionId, fileId, offset, firstBytes, size })` with the codes of security-design section 6.
  - **Errors:** `ANSWERS_LOCKED` (409) in `contracts/server/errors/registry.ts` (CN-SP5).
  - **Registry:** `contracts/server/registry/sessionKeyed.ts` adds `SessionRateCount` for `session-privacy`.
  - **Logger lists** (`contracts/server/log/events.ts`, `logger.ts`):
    - the CN-SP13 events;
    - the gauges `session-privacy.active`, `.ending`, `.ending-over-1h`, `.calls` and `.expired-rows` (R-10);
    - `failed` in `COUNT_FIELDS`;
    - the alerts `alert.session-privacy.preparation-unknown`, `.deletion-pending`, `.ending-stuck` and `.start-surge`;
    - `reason` values `finished`, `idle` and `discarded`, with `session-privacy` in `LOG_VALUE_UNITS` if needed.
  - Change the current stand-ins only as far as the shapes need, so the skeleton keeps working until Step 25 swaps them out. CN-SP3 and CN-SP4 change the skeleton screens' requests, so Step 3 also adapts `app/_skeleton/forms.ts` and `requests.ts` to send the new shapes. Their tests follow in Step 5, and the full screen work is Step 27.
- [x] **Step 4. The request deadline, the boundary additions and the R-02 guard (implement).** (NFR1.5, NFR3.1, NFR3.2, NFR18.1; CN-SP2, CN-SP6, CN-SP15; security-design section 5; Infrastructure Design R-02)
  - `contracts/server/deadline.ts`:
    - `Deadline` with an end time and an injected clock;
    - `msLeft()`, `at(ms)`, and `capped(policy)`, which gives each attempt the smaller of its limit and the time left and makes no retry that would not fit.
  - `contracts/server/routes/boundary.ts`, with no step of the order moved:
    - `GateLevel` adds `upload` (all gates and `answersLocked`), and gate level `all` also needs `betaAnswered`;
    - spec fields `deadlineMs`, `resolvePurpose` and `onOutcome`;
    - `RouteCall.deadline`;
    - the deadline is passed to `resolveSession`, the `rateLimit` hook, `touchActivity` and the call;
    - `onOutcome` is called exactly once per request, on every return path, with `{ ok: true }` or `{ code }`.
  - `contracts/server/routes/afterResponse.ts` gains the R-02 mode, read once at start-up from `SESSION_PRIVACY_AFTER_RESPONSE` through a contracts setting:
    - **`available`:** today's behaviour (`after()`; run at once outside a request scope).
    - **`unavailable`:** `after()` is never called. A caller chooses one of two helpers:
      - `afterOrInline(task, { capMs })` runs the task before the answer under the cap, and drops and logs it on timeout (used by `onOutcome`);
      - `afterOrDetach(task)` starts the task without awaiting it and registers nothing (used for in-flight ending attempts).
  - `onOutcome` runs through `afterOrInline`. Its cap is the smaller of 200 ms (scaled) and the time left before the route's answer-by time.
  - Next.js `after()` throws on a host without `waitUntil` (`node_modules/next/dist/server/after/after-context.js`). `unavailable` mode is how a host is told to never reach that throw. The README says which value the hosting decision must set.
- [x] **Step 5. Tests for Steps 3 and 4.** At least 15 tests in `tests/unit/session-privacy/contracts/` and `tests/unit/session-privacy/boundary/`, plus the existing boundary, schema, registry, logger and stand-in tests updated to the new shapes:
  - **The boundary order:**
    - `no-store`;
    - Origin 403;
    - a malformed and an unknown ID give the same 401;
    - gates 403 at `consent`, `all` (with and without `betaAnswered`) and `upload`;
    - the rate hook counts a bad body;
    - 4 KB bodies;
    - a strict parse failure gives 422;
    - activity before the call, and no activity on `activity: false`.
  - **`onOutcome`:** called once on each of the 9 return paths, with the code. Its failure never changes the answer.
  - **`deadlineMs`:** a store stalled in `resolveSession` and in the rate hook still answers by the deadline. `capped` makes no retry that would not fit.
  - **R-02:**
    - `available` mode calls `after()`;
    - `unavailable` mode never calls it;
    - `afterOrInline` drops a stalled task at its cap and logs `unit.failure`;
    - an end-route-shaped handler in `unavailable` mode with a counter write that never resolves answers within 10 s (fake clock) with the count dropped.
  - **Logger:** each new event, gauge, count field and `reason` value is kept, and an unknown one is dropped.

#### Settings and the pure model

- [x] **Step 6. Settings (implement).** (NFR3.4 to NFR3.6, NFR1.5, NFR1.6; infrastructure-specification "Test time scale")
  - `units/session-privacy/settings.ts`, with every duration scaled by `scaleMs` with the shared factor (refused other than 1 outside `test`):
    - claim 2 minutes;
    - slots 10, with 5 reserved;
    - start window 45 s, run budget 55 s, per-session budget 15 s;
    - owner attempt 10 s, with waits of 1, 2, 4, 8 and 16 s, then 60 s;
    - cancel 5 s; `preparationStatus` 2 s;
    - marking batch 200, 10 at a time;
    - end-route deadline 10 s, answer by 9.5 s, "Start a new check" wait 7 s;
    - re-read 500 ms; due tolerance 5 s;
    - outcome-hook cap 200 ms;
    - rate limit 60 a minute; start surge 300 in 10 minutes; start rows kept 15 minutes.
  - The idle limits (1,500 s, 1,800 s, 7,200 s) are constants and are not scaled.
- [x] **Step 7. The pure model (implement).** (BR1.2, BR2.1 to BR2.4, BR3.1 to BR3.7, BR4.1, BR5.1 to BR5.6, BR6.1 to BR6.4, BR7.1; CN-SP16; R-16)
  - `model/gates.ts`: the gates from the consent record, declaration and beta answer; `betaAnswered` true when the switch is off.
  - `model/declarations.ts`: the three paths of W5. Returns complete or the missing item, refuses a field from another path, and derives `patientDeceased`.
  - `model/idle.ts`: W9's computation (`idleStart`, `idleSeconds`, `warn`, `idleEndDue`, the 2-hour ceiling).
  - `model/ending.ts`: the ending progress steps and their order; the consented-record decision (`not-needed`, attempt, `dropped` at 4); the owner list from the registry; `deleted` true only when every listed owner has confirmed.
  - `model/backoff.ts`: the wait after a failed cancel (from `cancel_attempts`) and after an owner attempt (1, 2, 4, 8, 16 s, then 60 s after the 6th); `nextAttemptAt` (R-16).
- [x] **Step 8. Settings and model tests.** At least 15 tests in `tests/unit/session-privacy/settings/` and `model/`, with the fake clock:
  - no warning at 1,499 s and a warning at 1,500 s;
  - the end at 1,800 s;
  - the ceiling at 7,200 s from the later of last activity and the end of preparation;
  - preparation pauses the clock and restarts it from its end;
  - every declaration path complete and incomplete, a wrong-path field refused, `patientDeceased` only for `patient-has-passed-away`;
  - the gates with the beta switch on and off;
  - each backoff value, after the 1st to 6th failed cancel and after the 6th owner attempt;
  - `deleted` with one owner missing;
  - the 1/10 scale on every scaled duration and none on the idle limits;
  - a scale other than 1 refused outside `test`.
  - Property tests with `fast-check` cover the idle computation and the declaration paths.

#### Store port, schema and stores

- [x] **Step 9. The store port and the in-memory store (implement).** (BR1.5, BR1.6, BR6.6; NFR3.11; Q3 A)
  - `store/store.ts`: the `SessionStore` port:
    - every conditional write: on `state = ACTIVE` and `revision` for family writes; on the claim token for ending writes;
    - the family claim (free or expired, ignoring `next_attempt_at`) and the sweep claim (worked set, `next_attempt_at` with the tolerance, reserved-slot order);
    - the marking selection and the ENDING write without a claim;
    - `idle_skipped_at`;
    - the atomic append to `owners_confirmed`;
    - `owners_alerted` and `cancel_alerted` as conditional single-row writes;
    - the rate count, with `SESSION_INVALID` when the session row is gone;
    - the call, start and alert-state counters;
    - own-entries deletion.
  - `store/inMemoryStore.ts`: the same behaviour in memory, with the same race outcomes (the cascade for the rate count, `SKIP LOCKED` as "taken").
  - A shared port test suite (`tests/unit/session-privacy/store/storeContract.ts`) is written so both stores run it.
- [x] **Step 10. Bootstrap and migrations (implement).** (NFR7.2, NFR7.3, NFR8.1, NFR8.4; security-design sections 1 and 2; CN-SP17; R-04)
  - `infra/session-privacy/bootstrap.sql`, run once per environment under the administrative login. It creates:
    - the `session_privacy` schema, owned by `session_privacy_migrate` (login, `CREATEROLE`);
    - for each owner (first `feedback-insights`), the schema `session_feedback_insights`, the role `session_feedback_insights_owner` (no login) as its owner, and the migration login `session_feedback_insights_migrate`, a member of the owner role with `CREATEROLE` (R-04);
    - `session_privacy_check`, a login with `pg_read_all_settings` and `pg_monitor` and no table rights.
  - No login gets a password in the file (R-04). The README says the infrastructure code sets every login's credential from the secret store.
  - `migrations/session-privacy/0001_tables_roles_grants.sql`:
    - the eight tables of security-design section 1, with `cancel_attempts` (R-16), `next_attempt_at`, `last_attempt_at`, `owners_alerted`, `cancel_alerted`, `idle_skipped_at` and `is_probe`;
    - every child with `ON DELETE CASCADE`, including `session_rate_count`;
    - the four partial indexes;
    - `session_privacy_app` and `session_privacy_worker` with the grants of security-design section 2, `ALTER ROLE … SET` 5 s, 2 s and 10 s, and connection limits of 20 and 38.
  - `store/migrate.ts` and `scripts/session-privacy/migrate.ts` use the shared runner `contracts/server/store/migrate.ts` with their own migrations table: one transaction per file, forward only.
- [x] **Step 11. The PostgreSQL store (implement).** (NFR1.1 to NFR1.4, NFR3.2, NFR3.11, NFR7.1, NFR14.2, NFR14.6, NFR14.7; R-05 of NFR Design; R-17)
  - `store/pg/pool.ts`:
    - pools of 5 per app process and 12 in the worker;
    - a 50 ms wait for a connection, then `STORE_UNAVAILABLE`;
    - `sslmode=verify-full` outside `test`.
  - `store/pg/transaction.ts`, the deadline wrapper:
    - every call is `BEGIN`, then `set_config('statement_timeout', $1, true)` before each statement (a validated whole number sent as text), then a deadline check before `COMMIT`, with a rollback when the deadline has passed;
    - `transaction_timeout` is also set on PostgreSQL 17 or later;
    - unnamed statements only.
  - `store/pg/appClient.ts`, `workerClient.ts` and `pgStore.ts` implement the port with the statements of the designs (reliability-design sections 3 and 4; infrastructure-specification R-16 sketch).
  - A foreign-key violation (`23503`) on the rate count becomes `SESSION_INVALID`, and a revision conflict is decided again, at most 3 times.
- [x] **Step 12. The shared PostgreSQL `GuardedSessionStore` and the owner-schema template (implement).** (NFR7.3, NFR8.3, NFR14.5; security-design section 3; CN-SP17; R-04, R-17)
  - `contracts/server/store/pgGuardedSessionStore.ts` implements the existing `GuardedSessionStore` interface:
    - one explicit transaction per operation, with the same deadline wrapper;
    - `pg_advisory_xact_lock_shared` for writes and the exclusive lock for `markClosed` and `deleteSession`, both keyed on owner and session;
    - rows in `seq` order;
    - expired rows and markers treated as absent on read, and an expired counter restarted from 0;
    - values checked with the owner's zod schema on every write and read.
  - `contracts/server/store/ownerSchemaTemplate.ts` makes an owner's migration SQL from its schema name:
    - `closed_session` and `guarded_row`;
    - the `_app` and `_worker` logins, with no password (R-04), 5 s, 2 s and 10 s limits, and connection limits of 8 and 17;
    - `remove_expired()`: no argument, `SECURITY DEFINER`, fixed `search_path`, at most 1,000 rows, count only;
    - `REVOKE … FROM PUBLIC`, then `USAGE` and `EXECUTE` for `session_privacy_worker` only.
  - `migrations/session-feedback-insights/0001_owner_schema.sql` is generated from it and committed. A test checks it matches the template.
- [x] **Step 13. Store and template unit tests.** At least 12 tests in `tests/unit/session-privacy/store/`:
  - the shared port suite against the in-memory store: conditional writes, both claim kinds, the worked set, `next_attempt_at` with the tolerance, the reserved order, the atomic append, the alert flags once, the rate count after deletion answering `SESSION_INVALID`, and the counters;
  - the deadline wrapper with a fake `pg` client: `set_config` before each statement, rollback past the deadline, no `name` on any query;
  - the template's SQL matches the committed owner migration;
  - the in-memory `GuardedSessionStore` keeps passing its existing tests.
- [x] **Step 14. The database harness and the database tests for Group 1.** (NFR3.11, NFR7.2, NFR7.3, NFR7.7, NFR14.5, NFR14.6; R-03, R-04, R-08, R-11)
  - `scripts/rules-access/test-db.mjs` starts PostgreSQL with the R-03 settings, including `max_connections=250`. The other units' database tests are run once to show they still pass.
  - `tests/db/session-privacy/spDbHarness.ts`:
    - one database per test file;
    - the bootstrap under the throwaway admin login;
    - `migrations/session-privacy/` under `session_privacy_migrate`, then `migrations/session-feedback-insights/` under its migration login;
    - passwords made in the run set for every login (R-04);
    - a sign-in as each role.
  - `migrations.test.ts`: from empty and again as a no-op; the owner migration succeeds only because of `CREATEROLE`, and the test shows it fails without it.
  - `roles.test.ts`:
    - every statement of the role matrix as each role, including both counter upserts as the app role;
    - each role refused what its row does not list;
    - `remove_expired()` refused to every role but `session_privacy_worker`;
    - `session_privacy_check` refused every table;
    - the timeouts and connection limits read back.
  - `pgStore.test.ts`: the shared port suite against PostgreSQL; the claim taken once under `SKIP LOCKED`; the rate count racing a delete (`SESSION_INVALID`); the wrapper cancelling a slow statement on the server and rolling back a two-statement transaction whose deadline passes between them.
  - `guardedStore.test.ts`: the existing `GuardedSessionStore` suite against PostgreSQL; a close waits for a write under way and every later write sees the marker, from two connections; `seq` order; expired rows ignored on read; `remove_expired()` capped at 1,000 and returning only a count; live markers survive.
  - `sizes.test.ts`: the store-size check (NFR14.5).
- [x] **Step 15. The database job step (CI).** (cicd-pipeline stage 4; R-07)
  - In `.github/workflows/checks.yml`, add a `sessions` path output with the R-07 filter. A match, or the nightly schedule, sets it and the job's `run=true`.
  - The new step runs `npx jest --config jest.db.config.ts --runInBand tests/db/session-privacy` with `APP_BUILD_PROFILE=test` and `CASE_PROCESSING_TIME_SCALE=0.1`, after the case-processing step, with an 8-minute timeout.
  - It is skipped with "no session-privacy paths changed" otherwise. The job always runs and always reports.
- [x] **Step 16. Documentation and traceability for Group 1.**
  - README: the schema, roles, bootstrap, credentials (R-04), settings table (R-11) and the connection minimum of 250 (R-08).
  - The part of `traceability.json` for Group 1's IDs.
  - A run of every Group 1 command in `unit-test-instructions.md`.
  - The founder review stop. The founder reviews, commits and opens the pull request.

### Group 2 — Service, ending runner and routes. Stop for your review after Step 32.

#### Cross-unit changes

- [ ] **Step 17. case-processing `preparationStatus` (implement, then test).** (CN-SP10; BR5.3, BR5.6)
  - `units/case-processing/operations/preparationStatus.ts`: `preparing` as `isPreparing`, and `preparationEndedAt` from `SessionProcessing.idleSince`; writes nothing. Added to its facade and both stores.
  - At least 6 tests in `tests/unit/case-processing/operations/preparationStatus.test.ts`: queued, running, held, none ever, ended at a time, and a store failure.
- [ ] **Step 18. document-intake `checkChunk` (implement, then test).** (NFR7.9; NFR Requirements R-12; security-design section 6)
  - `units/document-intake/uploads/check.ts`:
    - the step-1 checks of `appendChunk`, under the same session lock and in the same order;
    - `detectFormat` on `firstBytes` at offset 0;
    - an unsupported format marks the file `refused` and deletes an abandoned write's keys, as `appendChunk` does today;
    - stores no bytes; every other refusal changes nothing.
  - Added to the C8 facade.
  - At least 10 tests in `tests/unit/document-intake/uploads/check.test.ts`: each code; no bytes stored; the unsupported-format marking; it agrees with `appendChunk` on every refusal case.
- [ ] **Step 19. feedback-insights' owner schema (implement, then test).** (NFR7.3, NFR8.5; security-design sections 3 and 7)
  - `units/feedback-insights/` takes its `GuardedSessionStore` from the container by profile: in memory in `test`, `skeleton` and `reader-test`, and the PostgreSQL library on `session_feedback_insights` elsewhere.
  - Its configuration reads the three owner credentials and refuses the ones the process does not need.
  - `consent/consentedRecordWriter.ts` checks `isClosed` as its last step before the record write. The writer role's existing 4 s limit is kept, with no override.
  - At least 8 tests in `tests/unit/feedback-insights/`: credential refusal per process; store chosen by profile; the closed check last; a write racing `markClosed`.
  - At least 4 database tests in `tests/db/feedback-insights/ownerSchema.test.ts`, against the owner schema through its `_app` and `_worker` roles.

#### Service and ending

- [ ] **Step 20. The C7 operations (implement).** (W1 to W9, W15 to W17; BR1.1 to BR5.6, BR8.1 to BR10.1; CN-SP1 to CN-SP9, CN-SP14, CN-SP15; the NFR Design notes)
  - `service/` builds the following, each through the store port, with the deadline when given:
    - `startSession`: a kept session without moving activity; an over-idle one gets the ENDING write only, with no claim, then a new session; `probe` sets `is_probe` and is not counted; non-probe starts add to `session_start_count`. `replaceExisting` is delegated to Step 23.
    - `resolveSession`: the purposes `discard` and `finish`, with no idle check; ENDING gives `SESSION_INVALID`; at 30:00 the ENDING write only, then `SESSION_INVALID` (CN-SP14); a failed `preparationStatus` below the ceiling serves the request; it never answers live on a store failure.
    - `recordConsent`, `recordDeclaration` and `recordBetaConsent`: version IDs checked against the text catalogue's lookup; `ANSWERS_LOCKED` after the lock; the beta switch.
    - `lockAnswers`: every gate checked and `answers_locked_at` set in one write; safe to repeat.
    - `touchActivity`: clears `idle_warning_shown_at` and `idle_skipped_at`.
    - `idleStatus`: records the first warning time without touching activity.
    - `recordStorageConsent`: only after `progress` answers `reportReady`.
    - `isLive`: always a success `Result`.
    - `betaConsentFor`.
  - Every family write is one conditional write, decided again at most 3 times.
- [ ] **Step 21. Service tests.** At least 15 tests per operation group, in `tests/unit/session-privacy/service/` and `scenarios/`, with the in-memory store, the fake clock and stub case-processing and feedback-insights:
  - BR1 to BR5 and BR8 to BR10, each with a happy path and at least two edge or error cases;
  - scenarios S1 to S14, S20, S22 and S26 to S28, one named test each;
  - two writes racing on one session;
  - a write racing the ENDING write;
  - a store failure never answering live.
- [ ] **Step 22. The ending runner (implement).** (W11, W14 steps 1 and 2; BR6.1 to BR6.6; NFR3.5, NFR3.6, NFR3.8 to NFR3.10, NFR8.4 to NFR8.6; R-14, R-15, R-16; Infrastructure Design R-02)
  - `ending/endingRunner.ts` continues W11 from recorded progress under a claim. Each step's attempt starts only if its full limit fits both budgets it is given. Every write is fenced on the token, and a refused write stops the runner at once. The steps:
    - **Cancel:** 5 s. On failure, `cancel_attempts` + 1 and `next_attempt_at`, `alert.job-cancel-failed` only when `cancel_alerted` flips, then the claim is released.
    - **Record step:** counted attempts, each re-checking the reason and `discardRequestedAt`; `dropped` with `alert.consented-record-dropped` after the 4th.
    - **Owners:** in parallel, each attempt counted and the claim renewed first. `alert.owner-delete-failed` is raised once per owner per ending, when `owners_alerted` gains that owner on its 6th failure (R-14). Then `next_attempt_at` is now plus 60 s.
    - **Own entries:** deleted in one statement.
  - `ending/waitForOwners.ts`:
    - re-reads `owners_confirmed` every 500 ms (scaled) until all owners confirm or the wait ends;
    - a missing session row, or an override or claim write that finds it gone, answers `deletionConfirmed` true with no alert (R-15).
  - **After the answer:** in `available` mode, in-flight attempts finish in `afterOrDetach`'s `after()` branch, are recorded, and the claim is released in the write that records the last of them. In `unavailable` mode they are detached unregistered and the claim expires if the process stops (R-02). No new attempt starts after the answer.
- [ ] **Step 23. Discard, "I'm done" and "Start a new check" (implement).** (W3, W12, W13; BR7.1 to BR7.4; NFR1.5; CN-SP11, CN-SP12, CN-SP15; performance-design section 3)
  - `ending/endRequests.ts`:
    - **Discard:**
      - the ENDING write, or the BR7.1 override on an ENDING session, in one conditional write; if it has not committed by the deadline, 503 and nothing changed;
      - the claim only when free or expired;
      - with the claim, run the steps; without it, `waitForOwners`; when a record attempt may be in flight, feedback-insights' `deleteSessionData` at once, with the atomic append;
      - answer `deleted` by 9.5 s; `alert.session-privacy.deletion-pending` each time it is false.
    - **"I'm done":** the same with reason `finished`, purpose `finish`; a retry answers 202 with the current state.
    - **"Start a new check":** Discard's steps on the old session, with the override committed by 7 s and the owner wait stopped at 7 s, then the new session in the time left; `previousDeleted`.
- [ ] **Step 24. Ending tests.** At least 15 tests in `tests/unit/session-privacy/ending/` and `scenarios/`, with the in-memory store, a deadline clock and stub owners that can hang, fail or succeed:
  - BR6 and BR7, each with a happy path and at least two edge or error cases;
  - scenarios S15 to S19, S21 and S23 to S25;
  - 503 before the ENDING write, with the session still ACTIVE;
  - one owner hanging gives `deleted` false by 10 s;
  - "Start a new check" with a hanging owner gives a new session by 10 s with `previousDeleted` false;
  - a retried "I'm done" gives 202;
  - a Discard while another runner holds the claim makes no attempt and answers truthfully (R-02 of NFR Design);
  - R-15: the row gone during the wait, and before the override write, each give `deleted` true and no alert;
  - R-16: a family claim on a backing-off session nobody holds; `next_attempt_at` after a failed cancel and after the 6th owner attempt;
  - R-14: two runners raise `alert.owner-delete-failed` once per failing owner and `alert.job-cancel-failed` once;
  - after the answer: the claim is held while an attempt started at 9 s runs to its 10 s limit and is released only after it is recorded;
  - Infrastructure Design R-02: in `unavailable` mode, no `after()` call, the answer by 10 s, the attempt detached, and the claim left to expire.

#### Wiring, routes and screens

- [ ] **Step 25. Facade and container wiring (implement).** (Q3 A; W16, W17)
  - `units/session-privacy/index.ts`: `createSessionPrivacy` gives the C7 facade, `SessionLiveness`, `BetaConsentLookup` and the `idleSweep` factory (built in Step 33).
  - `contracts/standins/container.ts`:
    - wires the real unit in place of the three stand-ins;
    - the in-memory session store in `test`, `skeleton` and `reader-test`, and PostgreSQL elsewhere;
    - `launch` refuses the in-memory stores;
    - document-intake gets `isLive` and `betaConsentFor` from this unit.
  - The stand-in files stay until Step 55, used only by their own old tests. Until Step 33 registers the sweep, idle sessions are ended at 30:00 by `resolveSession` and by `POST /session` (CN-SP14). This interim is recorded in the README and the code summary.
- [ ] **Step 26. The routes (implement).** (C1; functional-spec section 12.1; NFR1.5, NFR3.1, NFR7.4 to NFR7.8, NFR13.1; CN-SP1 to CN-SP12; the NFR Design notes)
  - `contracts/standins/familyApi.ts`, per table 12.1:
    - `POST /session`: the `replaceExisting` body, 200 or 201, `previousDeleted`.
    - `DELETE /session`: purpose `discard`, `deadlineMs: 10_000`, 202 `{ deleted }`, cookie cleared.
    - `POST /session/finish`: purpose `finish`, `deadlineMs: 10_000`, 202.
    - `/consent` and `/declaration`: the new bodies and 409.
    - The chunk route: `checkChunk` → `lockAnswers` → `appendChunk` while unlocked.
    - The complete and password routes: gate level `upload`.
    - `/session/keep-alive`, `/session/status` and `/storage-consent`: built.
    - `/beta-consent`: new, with `app/api/beta-consent/route.ts`.
    - The probe route: sends the current version IDs and `probe: true`.
    - The report and letter routes: pass `patientDeceased` as the audience.
  - The rate count, 60 a minute on the five refusable routes with `RATE_LIMITED` (429). Discard and "I'm done" are counted but never refused.
  - `onOutcome` on the nine route operations adds to `session_call_count`, with `failed` for `INTERNAL` and `STORE_UNAVAILABLE`.
  - The end routes and `POST /session` with `replaceExisting` declare `activity: false` where the design says.
  - OpenAPI documents regenerated with `scripts/generate-openapi.ts`.
- [ ] **Step 27. The skeleton consumers (implement).** (CN-SP3, CN-SP4, CN-SP5, CN-SP12; NFR13.1)
  - `app/_skeleton/forms.ts`: `DeclarationAnswers` with `adultDeclaration`, `declarationProblems`, `declarationBody`.
  - `app/_skeleton/screens/StartScreen.tsx`:
    - three adult tick boxes, exactly one;
    - sends the two version IDs of the texts it shows;
    - shows `ANSWERS_LOCKED` and the two discard and finish messages.
  - `text/catalogue.ts`: version IDs for the notice, consent wording, declaration texts and beta text; the lookup that checks them; entries for the new codes and messages. The declaration texts avoid the banned words (BR3.6).
  - `requests.ts` joins the CN-SP3 and CN-SP4 list. Every `data-testid` is kept, and new interactive elements get one.
- [ ] **Step 28. Route and screen tests.** At least 15 route tests in `tests/unit/session-privacy/routes/`, and at least 10 screen and form tests in `tests/unit/session-privacy/screens/`, with the existing family API, forms and catalogue tests updated:
  - each route's documented codes;
  - 429 after 60 calls a minute on each refusable route, and never on Discard or finish;
  - the chunk route's four rows of security-design section 6;
  - gate level `upload` on complete and password;
  - every route `no-store`;
  - `onOutcome` counting each of the nine operations once;
  - the OpenAPI check passes;
  - the adult path refusing zero or two declarations;
  - unknown version IDs refused;
  - the lock message shown.
- [ ] **Step 29. End-to-end checks.** Playwright, on phone and desktop projects, with the in-memory stores (`skeleton`):
  - `tests/e2e/skeleton/journey.spec.ts` and `accessibility.spec.ts` are updated to the new shapes;
  - `tests/e2e/session-privacy/gates.spec.ts`: a direct upload without consent refused; decline then consent; the lock after the first chunk; a change after the lock refused;
  - `tests/e2e/session-privacy/endings.spec.ts`: Discard showing "Your documents were deleted.", "I'm done", two tabs (BR1.3), and the idle end at 30:00 with a mocked clock (CN-SP14).
  - Every spec under `tests/e2e/**` is searched for the old consent and declaration shapes, and none remain.
- [ ] **Step 30. Cross-unit regression run.** The Jest suites of contracts, document-intake, case-processing, feedback-insights and findings-report, the OpenAPI check and the full Playwright suite pass on the new shapes. Any failure is fixed in this group, never skipped.
- [ ] **Step 31. Database tests for the service.** `tests/db/session-privacy/service.test.ts`:
  - the C7 operations against PostgreSQL;
  - the concurrency test (50 sessions × 10 writes from two "tabs"), with no lost write and at most 3 re-decisions each (NFR14.6);
  - `isLive` answering `unavailable` with the store stopped.
- [ ] **Step 32. Documentation and traceability for Group 2.**
  - README: the operations, the end routes, the R-02 modes and the interim without the sweep.
  - The part of `traceability.json` for Group 2's IDs.
  - A run of every Group 2 command in `unit-test-instructions.md`.
  - The founder review stop. The founder reviews, commits and opens the pull request.

### Group 3 — Idle sweep, operator commands and reliability. Stop for your review after Step 42.

- [ ] **Step 33. The idle sweep (implement).** (W10, W14; BR5.5 to BR5.7, BR6.4, BR6.6, BR6.7; NFR1.6, NFR3.4 to NFR3.7, NFR3.13, NFR14.3, NFR14.4; R-16; NFR Design R-01, R-10, R-15)
  - `sweep/marking.ts`: up to 200 ACTIVE sessions idle 30 minutes or more, in `idle_skipped_at NULLS FIRST, last_activity_at` order. `preparationStatus` is asked 10 at a time at 2 s, and a failure counts as paused. Due sessions get the ENDING write with no claim. Skipped ones get `idle_skipped_at`.
  - `sweep/housekeeping.ts`: each registered owner schema's `remove_expired()` once per run; the stuck count with `alert.session-privacy.ending-stuck`; the preparation-unknown count with its alert. The counters and gauges are added in Step 43.
  - `sweep/slots.ts`:
    - 10 slots, 5 reserved for never-attempted sessions;
    - the in-memory worked set;
    - `next_attempt_at <= now() + 5 s`;
    - 15 s per session, no start after 45 s, and every call capped by 55 s;
    - in-flight attempts finished and recorded before the claim is released;
    - the abort signal starts nothing new.
  - `sweep/idleSweep.ts`: the `ScheduledJob` `session-idle-sweep`, 60 s, with `run(signal?)`. It is registered with case-processing's worker through `contracts/standins/workerComposition.ts` and `units/case-processing/worker/registrations.ts`, so it runs under the run lock. It answers `{ processed }`.
- [ ] **Step 34. Sweep tests.** At least 15 tests in `tests/unit/session-privacy/sweep/`, with the in-memory store, the fake clock and stub owners:
  - scenarios S10 to S14 and S16, and BR5.6 and BR5.7;
  - the marking order (R-10): 200 paused sessions plus one newly due, the due one marked in the first run, and every paused one re-checked within a few runs;
  - the slot arithmetic: 30 starts a run and the reserved slots;
  - one visit per run with a fast-failing cancel and a fast-failing owner (R-01);
  - the 5 s tolerance taking a 60 s wait on the next run;
  - the abort signal;
  - `preparationStatus` slowed to 3 s, with every call stopped at 2 s and the run ending by 55 s;
  - `remove_expired()` called once per owner per run.
- [ ] **Step 35. The operator commands (implement).** (W14 step 4; BR6.8; NFR3.9, NFR7.10, NFR10.1; Infrastructure Design R-09)
  - `scripts/session-privacy/stuck-endings.ts`, as the worker role:
    - lists ENDING sessions of 1 hour or more with `endingSince`, reason, unconfirmed owners and attempt counts, on standard output only;
    - refuses to run when standard output is not a terminal, unless `--count-only`, which prints only the count.
  - `scripts/session-privacy/continue-endings.ts <id> | --all`:
    - takes an expired claim;
    - its own worked set, and it respects `next_attempt_at`;
    - refuses a session that is not ENDING.
  - Both log only counts and outcomes, and both are safe to repeat. Neither has an HTTP route.
- [ ] **Step 36. Operator command tests.** At least 10 tests in `tests/unit/session-privacy/operator/`:
  - the listing on a terminal, and the refusal without one;
  - `--count-only` prints only a number;
  - `continue-endings` on one, on `--all`, and on a non-ENDING session (refused);
  - one visit per invocation;
  - logs carry no session ID (log capture).
- [ ] **Step 37. The two-process harness (implement).** `tests/db/session-privacy/processHarness.ts` starts the app side (the C7 facade and end routes) and one or more workers (the sweep under the run lock) as separate Node processes on the throwaway store. Each process has stub owners, a stub case-processing and a stub feedback-insights, each of which can pause at a named point, plus a kill switch per process.
- [ ] **Step 38. Two-process and store-level reliability tests.** In the database job at 1/10, one file at a time (`tests/db/session-privacy/twoProcess.test.ts`):
  - a sweep slot holds the claim with a slow owner attempt in flight, and a Discard, a retried "I'm done" and a "Start a new check" arrive from the app process. Only the holder calls the owner, the discard reason is carried, and each answers truthfully within its wait;
  - R-15: the holder finishes during the wait, and between the request's resolve and its override write. Each answers `deleted` true with no alert;
  - R-16: a Discard on a backing-off session nobody holds takes the claim and makes its attempts; after a failed cancel and after a 6th owner attempt, the next run takes the session;
  - the process killed after the ENDING write, after the cancel, after counting a record attempt, and during an owner attempt. The ending continues from recorded progress, with at most one consented record (S25);
  - one visit per run with a failing cancel and a failing owner, and fencing with two runners racing;
  - the worker's stop signal during a run: nothing new started, attempts recorded, claims released;
  - two workers: the sweep runs once per interval under the run lock, and no session has two runners (NFR14.4).
- [ ] **Step 39. The pooler run (implement, then run).** (R-17; NFR14.7)
  - `scripts/session-privacy/test-pooler.mjs` starts a throwaway PgBouncer, pinned by digest, in transaction mode with `max_prepared_statements = 0`, in front of the job's PostgreSQL, connecting as each role.
  - `pgStore.test.ts` and `guardedStore.test.ts` run again through it (`SESSION_PRIVACY_TEST_VIA_POOLER=1`).
  - A test fails if a named statement or a session-scoped feature is used.
  - The database step runs the pooler pass after the direct pass.
- [ ] **Step 40. The owner list and late writes (verify).** (BR6.4, BR6.5; NFR7.8)
  - The deletion list from the registry is every owner unit other than session-privacy.
  - Each owner's `deleteSessionData` is safe to repeat.
  - With the app and the worker as two processes, a session deleted while an owner write is under way leaves no row in feedback-insights' owner schema.
  - Where another owner has no shared-store marker yet, the test is written, marked as a known gap with its reason, and reported for Build and Test. No other unit's store is built here.
- [ ] **Step 41. Architecture checks.** `tests/unit/session-privacy/architecture/`: the ESLint blocks of Step 1 refuse each fixture under `tests/fixtures/lint/session-privacy/` and allow a correct file. The fixtures are:
  - the worker client imported from outside the sweep;
  - the sweep imported from `app/`;
  - a `pg` query with a `name` in `units/session-privacy/` or `contracts/server/store/`;
  - a usage-reporting package.
- [ ] **Step 42. Documentation and traceability for Group 3.**
  - README: the sweep, its settings, the operator commands and their terminal rule, the pooler.
  - The part of `traceability.json` for Group 3's IDs.
  - A run of every Group 3 command in `unit-test-instructions.md`.
  - The founder review stop. The founder reviews, commits and opens the pull request.

### Group 4 — Observability, configuration check, CI and closing. Stop for your review after Step 57.

- [ ] **Step 43. Counters, gauges and the start surge (implement).** (NFR3.1, NFR7.3, NFR18.1, NFR18.4; observability-design sections 2 and 3; Infrastructure Design R-10)
  - `sweep/counters.ts`, in housekeeping:
    - finished call minutes read and deleted in one statement, then one `session-privacy.calls` line per minute after commit;
    - the start sum of the last ten minutes, with `alert.session-privacy.start-surge` at more than 300, at most once per 10 minutes through `alert_state`;
    - start rows older than 15 minutes deleted;
    - the gauges `session-privacy.active` (probe sessions excluded), `.ending` (with the oldest never-attempted age as `durationMs`) and `.ending-over-1h`;
    - `session-privacy.expired-rows`, with `count` removed and `failed` owner calls (R-10).
  - `session.sweep` carries `processed` and `durationMs`.
- [ ] **Step 44. Telemetry tests.** At least 12 tests in `tests/unit/session-privacy/telemetry/`:
  - the counter test: 100 calls with 3 failures across processes that stop early give one gauge of 100 with 3 failed;
  - a skipped run followed by one emitting both minutes, and a repeated run emitting nothing twice;
  - boundary failures each counted once, with a resolve `STORE_UNAVAILABLE` in `failed`;
  - the surge test: 301 starts across a 10-minute edge raise one alert, 300 raise none, probe starts are not counted, and no second alert within 10 minutes;
  - the expired-rows gauge with a failing owner;
  - no line carries a session ID (log capture).
- [ ] **Step 45. Alert definitions (implement).** `monitoring/alerts/session-privacy.yml`, checked by `scripts/session-privacy/check-alerts.ts` on the shared evaluator `scripts/lib/check-alerts.ts`:
  - sweep not running: no `session.sweep` for 3 minutes;
  - first attempt late: `session-privacy.ending` `durationMs` over 120,000;
  - session call failures: `failed` over 1% of `count` over 60 minutes with at least 200 calls, or 10 or more failed in 10 minutes;
  - expired-row removal failing: `failed` above 0 in 5 consecutive runs (R-10).

  The monitoring README notes that the connection count is read from the server product's own view (R-10).
- [ ] **Step 46. Alert tests.** `tests/unit/session-privacy/alerts/`: each rule fires on its breach and stays quiet just below it. The call-failure rule fires on 10 failures in 10 minutes below 200 calls. The alert tests run in the stage 1 Jest job.
- [ ] **Step 47. The configuration check (implement).** (NFR7.1, NFR8.2, NFR8.3, NFR14.7; security-design section 4; Infrastructure Design R-01, R-08, R-11)
  - `scripts/session-privacy/config-check.ts`, logging in as `session_privacy_check`, with `--profile ci | launch` and `--phase pre-migration | post-migration`.
  - **Pre-migration** reads:
    - `log_statement`, `log_min_duration_statement`, `log_duration`, `log_error_verbosity`, `log_min_error_statement`, `log_lock_waits`, `log_min_duration_sample` and `log_transaction_sample_rate` (R-11);
    - `ssl` and `ssl_min_protocol_version`, with a plain connection refused (`launch` only);
    - `shared_preload_libraries`, `session_preload_libraries` and `pg_extension`;
    - `default_transaction_isolation`;
    - every override of those settings in `pg_db_role_setting`, which must be empty;
    - logical slots and publications, which must be none;
    - each replica's `recovery_min_apply_delay` of 0 (`launch` only);
    - `max_connections` of at least 250 (R-08).
  - **Post-migration** reads, with the rollback rule of R-01:
    - each runtime role owns nothing and has its listed grants, timeouts and connection limit;
    - `PUBLIC` has no right on `session_privacy` or an owner schema;
    - `remove_expired()` is executable only by `session_privacy_worker`;
    - a missing or wrong item fails, and an extra grant is reported by name and passes.
  - It prints setting names and values only, never a row.
- [ ] **Step 48. Configuration-check tests.** At least 12 tests in `tests/unit/session-privacy/config-check/` (each rule against fake catalogue answers) and `tests/db/session-privacy/configCheck.test.ts` and `serverLog.test.ts`:
  - **R-01, first deploy:** the pre-migration phase passes on a bootstrapped server with no migrations, and the post-migration phase then passes after them.
  - **R-01, rollback:** an extra grant left by a "later release" passes with a note; a missing grant fails.
  - A role-level `log_statement = 'all'` fails.
  - `max_connections` below 250 fails.
  - Each R-11 setting wrong fails.
  - `--profile ci` passes on the CI server.
  - **The NFR8.3 log test:** a forced duplicate-key error and a cancelled statement, then the server's log searched for the session ID, which is absent.
- [ ] **Step 49. The deploy gate and the CI changes (implement).** (cicd-pipeline sections 2 to 4; Infrastructure Design R-05, R-06)
  - `scripts/session-privacy/deploy-gate.ts` is the one entry for the staging and production deploy jobs (R-05). It runs, in order:
    1. the pre-migration check;
    2. the shared migration step: document-intake, case-processing, `session-privacy`, then each owner sequence;
    3. the post-migration check.

    It stops on the first failure, and the previous release keeps serving. Until the CI Pipeline stage writes the deploy jobs, it runs only in tests.
  - The `database` step of `checks.yml` runs, after the tests, `config-check --profile ci --phase pre-migration` before and `--phase post-migration` after the harness's migrations.
  - `.github/workflows/case-processing-nightly.yml` gains the job `session-privacy-endings-nightly`:
    - its own throwaway PostgreSQL, the two-process files at scale 1 with `--testTimeout=1800000`, and a 60-minute timeout;
    - its own failure step with `permissions: issues: write`, which opens or updates one issue titled "session-privacy nightly real-timing run failed" with `gh` and `GITHUB_TOKEN` (R-06).
- [ ] **Step 50. Post-deploy and release-gate checks (implement).** (cicd-pipeline sections 3 and 6; Infrastructure Design R-06, R-09)
  - `scripts/session-privacy/post-deploy-check.ts`:
    - `POST /session` gives 403 to a foreign Origin;
    - `GET /session/status` gives 401 without a cookie;
    - every session route answers `no-store`;
    - a probe session's cookie attributes are asserted without printing the value (R-09), and it ends with 202 `deleted` true;
    - `session.sweep` arrives within 2 minutes and the four gauges arrive;
    - the configuration has `launch`, time scale 1, `NEXT_TELEMETRY_DISABLED=1` and the R-02 setting of the hosting decision;
    - `stuck-endings --count-only` is 0 (R-09).
  - `scripts/session-privacy/release-gate.ts` checks:
    - the marker test passed on the release commit;
    - the last successful `session-privacy-endings-nightly` run, read through `gh api`, is on a commit no older than the last change to session-privacy paths (R-06);
    - the timing tests passed when needed;
    - the production settings;
    - the hand checklist record is present for this release;
    - the restore drill has a passing record from the last 12 months.
  - None of these runs against a real environment until hosting is decided.
- [ ] **Step 51. Tests for Steps 49 and 50.** At least 12 tests in `tests/unit/session-privacy/release-gate/` and `tests/db/session-privacy/postDeploy.test.ts`:
  - the deploy gate stops at each phase's failure, and never runs migrations after a failed pre-check;
  - each post-deploy and release-gate check passes and fails as stated;
  - the cookie value never appears in the output (output capture);
  - the release gate refuses when the nightly job's last success is older than the last session-privacy change, using a fixture `gh api` answer.
- [ ] **Step 52. Speed and capacity tests (implement).** (NFR1.1 to NFR1.6, NFR2.1, NFR14.1 to NFR14.4, NFR14.7; cicd-pipeline stage 7) `tests/perf/session-privacy/` with `jest.session-privacy-perf.config.ts`, for Build and Test against a test environment with synthetic data:
  - route timings at twice the NFR14.1 rate, with 600 live and 100 ENDING sessions;
  - end routes within 10 s with healthy and with timing-out stub owners;
  - the sweep within budget with 200 due sessions;
  - the backlog check: 100 stuck sessions on a timing-out owner, then 100 failing cancels;
  - the connection count against each role's limit.

  Here they are written and run once locally at 1/10 on the throwaway store to show they run. The real runs belong to Build and Test.
- [ ] **Step 53. The marker test (implement, then run).** (NFR8.2, NFR7.10, NFR20.2; security-design section 8)
  - A session's ID, a declaration value and a synthetic bill marker are tracked through start, consent, upload, discard, an idle end, a failed owner and the operator commands, in the in-memory and two-process forms.
  - Afterwards none of them is in any log line, gauge, alert or error, or in the server's own log. The session ID appears only on the operator terminal's captured output.
- [ ] **Step 54. The restore drill script (implement).** (NFR3.3; infrastructure-specification "Restore runbook")
  - `scripts/session-privacy/restore-drill.ts`, on a test environment with synthetic sessions only:
    1. drop the `session_privacy` and owner schemas with sessions live and ENDING;
    2. run the bootstrap, the migrations and the configuration check;
    3. time it against 2 hours;
    4. check that a probe session starts and ends, that old cookies answer 401, and that feedback-insights keeps no row of the lost sessions.
  - `tests/db/session-privacy/restoreDrill.test.ts` runs it on the throwaway store.
  - A checklist for the yearly drill goes in the README, with the other owners' clean-up (R-11 founder item).
- [ ] **Step 55. Remove the stand-ins.**
  - Delete `contracts/standins/sessionPrivacy.ts`, `sessionLiveness.ts` and `betaConsentLookup.ts`, and remove `session-privacy` from `contracts/server/registry/standIns.ts`.
  - Move the remaining stand-in-only tests to `tests/unit/session-privacy/`, against the real unit.
  - The whole Jest suite, the database job and the end-to-end checks pass.
- [ ] **Step 56. Change notes and traceability.**
  - Append CN-SP1 to CN-SP17 and the NFR Design change notes to `inception/contract-design/contract-summary.md` (the precedent of the earlier units), with R-08's 250 recorded in CN-SP17.
  - Write `traceability.json` with every AC, BR and NFR ID of this unit, using the N/A reasons of the design traceability for ACs owned by other units.
  - Other units' frozen design files are not edited.
- [ ] **Step 57. Closing records.**
  - `code-summary.md`: files, decisions, coverage, deviations, the R-02 mode the hosting decision must set, and the gate items.
  - `source-manifest.json`, listing every created, modified and deleted path.
  - A final run of every command in `unit-test-instructions.md`.
  - The founder review stop. The founder reviews, commits and opens the pull request.

## Founder items for the stage approval

These are listed here and raised at the stage-wide approval gates. They are not decided by this plan.

- **From the Functional Design, NFR Requirements and NFR Design** (security-design "Founder items carried forward"):
  - approval of the notice, consent, declaration and beta wording (OQ6, FR1.12);
  - the counsel check on declarations for a minor or a patient who has died (AS5);
  - the beta decline (FD Q8 A) against AC9.5.1, and the third beta screen against AC1.1.5;
  - the "has passed away" wording for representatives and professionals;
  - the lock residual;
  - the stored-record residual;
  - the 4 s record window;
  - a discard that meets a running ending waits for it;
  - Discard and "I'm done" are never refused;
  - the whole-server copy settings and their possible paid fallback;
  - the BR6.4 cadence;
  - the 503 before the ending write;
  - other owners' clean-up after a store loss (R-11);
  - "Start a new check" waits 7 s;
  - nothing family-facing works until family-ui (U8);
  - the frozen-wording changes listed in each NFR Design file.
- **From the Infrastructure Design:**
  - the connection minimum, now 250 (R-08), with the pooler-or-paid choice at hosting;
  - `cancel_attempts` and the 5 s tolerance;
  - `alert.owner-delete-failed` once per failing owner per ending;
  - the shared test time scale (12 s claim, 6 s sweep);
  - the check login created by the bootstrap with `pg_monitor`;
  - CN-SP17;
  - the `after()` fallback and the hand checklist.
- **From this plan:**
  - the R-02 setting the hosting decision must set;
  - the interim of Group 2, with no sweep until Group 3;
  - the new rule alert for expired-row removal (R-10);
  - stage-validity drift on contract-design and delivery-planning.

## Assumptions & Open Questions

The founder answered Q1 to Q3 of `code-generation-questions.md` on 2026-12-27, each with the recommended option. Approving the plan confirms them.

- **Q1 A.** Every Infrastructure Design reviewer fix (R-01 to R-11) is built here, each with its test, R-01 and R-02 first.
- **Q2 A.** One plan in four groups, each ending in the founder's review, commit and pull request.
- **Q3 A.** In-memory stores in `test`, `skeleton` and `reader-test`; the stand-ins swapped out in Group 2 and deleted in Group 4.
- **Assumption [assumption]:** the existing shared alert evaluator `scripts/lib/check-alerts.ts` can express the "5 consecutive runs" rule of R-10. If it cannot, Step 45 adds that rule kind to it with its own test and does not drop the alert.
- **Assumption [assumption]:** `gh` and `GITHUB_TOKEN` are available to the release gate's job as they are to the nightly issue step (R-06). The release workflow itself is written in the CI Pipeline stage.
- **Assumption [assumption]:** hosting, the session server product, the app host, the worker host and the alerting service are not chosen. Nothing is deployed, and the deploy gate, post-deploy check, release gate and restore drill run only against throwaway stores in tests.
- **Assumption [assumption]:** raising `max_connections` to 250 on the shared throwaway server does not change the other units' database tests. Step 14 runs them to show it.
- **Known limit:** the speed and capacity figures (Step 52) are meaningful only on the chosen hosts. Their real runs are in Build and Test and the release workflow.
- **Known limit:** between Group 2 and Group 3, no sweep runs, so an idle session that receives no further request stays ACTIVE until Group 3 ships. Nothing is deployed in that time.

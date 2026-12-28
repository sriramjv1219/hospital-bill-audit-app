# Code Summary: session-privacy (U2)

Code Generation for the whole unit, in the four groups of the approved plan (plan Q2 A):

- Group 1 (Steps 1 to 16), commit `f1d2aa1` (#28);
- Group 2 (Steps 17 to 32), commit `12f5c95` (#29);
- Group 3 (Steps 33 to 42), commit `337ddc5` (#30);
- Group 4 (Steps 43 to 57), uncommitted on `feat/session-privacy-g4`, waiting for the founder's review and commit.

Method: test-after, as the plan's Testing Contract says. Each layer was implemented first, then its tests were written and run. Every session, declaration, cookie, bill and marker in the tests is synthetic and made in code. No real bill was used anywhere. Nothing was deployed: the deploy gate, the post-deploy check, the release gate and the restore drill ran only against throwaway stores in tests.

## What was built

### Group 1: contracts, settings, stores, migrations and the CI step

- **Contracts**: CN-SP1 to CN-SP7, CN-SP10 to CN-SP13 and CN-SP15 types and schemas; the request deadline (`contracts/server/deadline.ts`); the route-boundary additions `deadlineMs`, `resolvePurpose` and `onOutcome`; the R-02 `after()` setting and helpers (`contracts/server/config/afterResponseMode.ts`, `contracts/server/routes/afterResponse.ts`); the PostgreSQL deadline transaction (`contracts/server/store/pgTransaction.ts`); the PostgreSQL `GuardedSessionStore` and the owner-schema template.
- **Unit**: configuration and process kinds (`config.ts`), settings and the time scale (`settings.ts`), the pure model (`model/`), the store port with the in-memory and PostgreSQL stores (`store/`, `store/pg/`).
- **Server**: `infra/session-privacy/bootstrap.sql`, `migrations/session-privacy/0001_tables_roles_grants.sql`, feedback-insights' first owner migration (`migrations/session-feedback-insights/`).
- **CI**: the session-privacy step of the `database` job.

### Group 2: service, ending runner and routes

- **C7 operations** (`service/`), the ending runner, the end requests and the owner wait (`ending/`), the facade `createSessionPrivacy` (`index.ts`).
- **Cross-unit**: case-processing `preparationStatus` (CN-SP10), document-intake `checkChunk` (CN-SP18), feedback-insights' owner-schema store and closed-marker check.
- **Wiring and routes**: the container wires this unit as C7; the session routes and `/beta-consent`; the skeleton screens; OpenAPI regenerated.

### Group 3: idle sweep, operator commands and reliability

- **Idle sweep** (`sweep/`): marking, ending slots (claims taken one at a time, R-01 fix), housekeeping; registered as C7's `idleSweep` and in the worker (`sweep/workerParts.ts`).
- **Operator commands**: `stuck-endings` and `continue-endings` (`continue-endings` refuses `launch` until hosting is decided).
- **Reliability**: the two-process harness and tests, the late-write tests, the statement guard and the pooler pass, the architecture checks.

### Group 4: observability, configuration check, CI and closing

- **Counters and gauges** (`sweep/counters.ts`, run by `sweep/housekeeping.ts`; Step 43): `session-privacy.calls` per finished minute with `failed`; the start surge (more than 300 starts in 10 minutes, `alert.session-privacy.start-surge`, at most once in 10 minutes; start rows removed after 15 minutes); the gauges `session-privacy.active` (probe sessions left out), `session-privacy.ending` (count and the age of the oldest never-attempted ending), `session-privacy.ending-over-1h` and `session-privacy.expired-rows` (count, failed). No session ID in any line.
- **Alerts** (`monitoring/alerts/session-privacy.yml`, `scripts/session-privacy/check-alerts.ts`; Steps 45 and 46): rules `a` to `l` on the shared evaluator `scripts/lib/check-alerts.ts`.
- **Configuration check** (`scripts/session-privacy/config-check.ts`; Step 47; R-01, R-08, R-11): pre- and post-migration phases, profiles `ci` and `launch`, the server settings, per-role and per-database overrides, `max_connections` 250, query-capture extensions, replication, TLS and replica apply delay in `launch`, role attributes, limits and timeouts, and the 79 listed grants with the rollback rule.
- **Deploy gate and CI** (`scripts/session-privacy/deploy-gate.ts`, `ci-config-check.ts`, `.github/workflows/checks.yml`; Step 49; R-05): pre-check, migrations (each step with its own credential only), post-check; the CI step runs it with `--profile ci` in the `database` job.
- **Nightly** (`.github/workflows/case-processing-nightly.yml`, `scripts/session-privacy/nightly-issue.mjs`; Step 49): the two-process and marker tests at real timings on `main`; a failure opens or comments on one issue.
- **Post-deploy check and release gate** (`scripts/session-privacy/post-deploy-check.ts`, `release-gate.ts`; Step 50; R-06, R-07, R-09).
- **Speed and capacity tests** (`jest.session-privacy-perf.config.ts`, `tests/perf/session-privacy/`; Step 52).
- **Marker test** (`tests/unit/session-privacy/marker/`, `tests/db/session-privacy/markerTwoProcess.test.ts`; Step 53; NFR8.2, NFR7.10, NFR20.2).
- **Restore drill** (`scripts/session-privacy/restore-drill.ts`, `tests/db/session-privacy/restoreDrill.test.ts`; Step 54; NFR3.3), with the yearly checklist in the unit README.
- **Stand-ins removed** (Step 55): `contracts/standins/sessionPrivacy.ts`, `sessionLiveness.ts`, `betaConsentLookup.ts` and `tests/unit/contracts/standins/sessionPrivacy.test.ts` are deleted; `STAND_INS` no longer lists session-privacy; the stand-in tests moved to `tests/unit/session-privacy/contracts/c7Behaviour.test.ts` against the real unit, and document-intake's liveness and beta-lookup stand-in tests went there too.
- **Records** (Steps 56 and 57): change notes CN-SP1 to CN-SP31 in `inception/contract-design/contract-summary.md`, the full `traceability.json`, this summary and `source-manifest.json`; the unit README.

## Decisions and deviations

### Carried from Groups 1 to 3

1. The unit's ESLint boundary refuses `@/text`; route wording reaches the unit through `app/` and `contracts/` only.
2. The sweep's ending slots take claims one at a time (R-01 fix in Group 3); not undone here.
3. The pooler pass failed once (59 of 60) in 62 runs during Group 3 and never again; it passed here (61 of 61).

### Group 4

1. **New environment name `SESSION_PRIVACY_CHECK_REPLICA_DATABASE_URLS`** (`config.ts`): the configuration check's `launch` profile reads each replica's apply delay through it. It is refused by the app, the worker, the operator commands and every other step.
2. **The shared alert evaluator's `sum-ratio` gains an optional `ofField`** (`scripts/lib/check-alerts.ts`), so the failed-call ratio divides `failed` by `count` of the same line. Additive; case-processing's alert tests still pass.
3. **The call-failure alert is two rules, `c` and `d`, with the same alert name**: above 1% of calls over 60 minutes with at least 200 calls, and 10 failures in 10 minutes at any volume (the plan's "fires on 10 failures in 10 minutes below 200 calls").
4. **Rules `j` to `l` were added** for the ending runner's own alerts (`alert.owner-delete-failed`, `alert.job-cancel-failed`, `alert.consented-record-dropped`), so every alert the unit raises has a rule.
5. **The nightly failure report is its own job** (`report-session-privacy-failure`), because GitHub grants `issues: write` per job; the job uses `gh` with `GITHUB_TOKEN` inside GitHub Actions only. `gh` is not installed locally, so `nightly-issue.mjs` is tested with a fake `gh` on `PATH`.
6. **The CI configuration check is one entry, `ci-config-check.ts`**, which makes a database of its own on the throwaway server, runs the bootstrap, sets passwords made in the run, and runs the real deploy gate over session-privacy's sequences. document-intake's and case-processing's migrations are run by their own database steps.
7. **`post-deploy-check.ts` and `restore-drill.ts` have no command-line entry yet**: their inputs (base URL, probe token, administrator URL) are wired with the hosting decision. Both are tested through their exported functions.
8. **The session count excludes probe sessions from `active`**, and `SessionCounts` gains `oldestNeverAttemptedSince` (both stores), which the `session-privacy.ending` gauge's `durationMs` reports (monitoring rule `b`).
9. **Housekeeping always runs the counters**, even when the session count failed; the run answers the first failure code.
10. **Speed test model (Step 52).** The backlog test first seeded its 100 stuck endings as never attempted, so they competed with the fresh endings for the 5 reserved slots. Stuck endings are ones whose owner has been failing, so they are now seeded as attempted 9 minutes earlier; the assertion was strengthened, not relaxed: each run's 5 fresh endings must each have their first attempt in the very next run.
11. **Marker test, two-process form**: the two-process harness has no document-intake, so the upload is covered by the in-memory form through the real routes; the two-process form tracks the IDs, the declaration and the marker through start, consent, declaration, Discard, an idle end, the failed owner, two sweep runs and the operator commands, and also searches the database server's own log. `StubWorld` gained `failReason` and `spChild.ts` gained the commands `readyAs`, `resolve`, `stuckListing` and `continueOne`.
12. **Restore drill**: it refuses unless `SESSION_PRIVACY_RESTORE_DRILL=test-environment` (a script-only guard, not read by the app). With no hosted app, the database test answers the drill's three requests (`POST /probe/session`, `DELETE /session`, `GET /session/status`) with a small stand-in over the real unit and the real cookie header on the restored store.
13. **Stand-in tests moved to the real unit**: two expectations follow the real design rather than the stand-in's: with the beta switch off, `recordBetaConsent` answers `VALIDATION_FAILED` for an ended session too; and `endSession` for a session that no longer exists answers `deletionConfirmed: true` (NFR Design R-15), where the stand-in answered `SESSION_INVALID`.
14. **Change-note numbers**: the NFR Design change notes (security-design section 11) are entered as CN-SP18 to CN-SP30 and the stand-in removal as CN-SP31, numbered here as case-processing numbered its NFR Design notes (CN-CP8 to CN-CP10). CN-SP17 records R-08's minimum of 250 connections.

## Coverage

| Scope | Lines | Branches | Functions |
|---|---|---|---|
| `units/session-privacy/**/*.ts`, unit tests only (80% floor) | 92.24% (4,723 of 5,120) | 89.10% | 93.13% |
| Whole Jest suite (`npx jest --coverage`) | 92.57% | 91.10% | 91.26% |

## Gaps for Build and Test

- **Late writes for four owners** (BR6.5, NFR7.8): document-intake, bill-analysis, case-processing and findings-report have no shared-store closed marker yet; their late-write tests stay `it.todo` in `tests/db/session-privacy/lateWrites.test.ts`.
- **Real timing figures**: the speed and capacity tests ran at 1/10 on the builder's machine; they must run against the test environment chosen with hosting (NFR1.1 to NFR1.4, NFR14.1, NFR14.2 are PARTIAL); the marking time at scale 1 (NFR3.7).
- **NFR14.6**: a back-to-back hot loop from two tabs can exhaust the 3 write tries (Group 2).
- The case-processing code review items R-01 to R-05 (founder choice 2026-12-25).

## Open points for the founder

- **The R-02 mode the hosting decision must set**: `SESSION_PRIVACY_AFTER_RESPONSE=available` only if the app host runs Next.js `after()` callbacks to their end after the response and gives at least 15 s of stop grace; otherwise `unavailable`, and the hosting decision says so (NFR1.5 is DEFERRED until then).
- **Owners' clean-up after a store loss (R-11)**: bill-analysis, case-processing and findings-report must each show in the yearly restore drill that they keep no row of lost sessions; document-intake cleans up through `isLive`; feedback-insights is checked by the drill.
- **Nothing is deployed until hosting is decided**; the post-deploy check, the restore drill's inputs and `continue-endings` in `launch` wait for it.
- **Replica check**: if the chosen server has replicas, their check URLs go in `SESSION_PRIVACY_CHECK_REPLICA_DATABASE_URLS` for the `launch` check.
- **The nightly job** needs the repository's `GITHUB_TOKEN` with `issues: write` for its report job.
- Carried from earlier groups: approval of the notice, consent, declaration, "has passed away" and deletion wording; NFR14.6 (recommended: out of scope).
- **Gate items**: this group appended CN-SP1 to CN-SP31 to `inception/contract-design/contract-summary.md`, so the stage-validity drift on `contract-design` (and stages that consume it) will show at the gate. The founder reviews, commits and opens the pull request.

## Checks (Group 4 working tree)

All run on 2026-12-28 with `nvm use` (Node v24.19.0) and `NEXT_TELEMETRY_DISABLED=1`, on the throwaway PostgreSQL server (`npm run test:db:up`) and S3 server (`npm run test:s3:up`, `npm run test:s3:intake`), removed at the end.

| Check | Result |
|---|---|
| `npm run lint` | 0 errors; 2 warnings in `tests/unit/case-processing/release-gate/releaseGate.test.ts`, which this group did not touch |
| `npx prettier --check .`, `npm run typecheck`, `npm run openapi:check` | clean; clean; documents match the schemas |
| `npx tsx scripts/session-privacy/check-alerts.ts` | definitions valid: a to l (case-processing's: a to m) |
| `ci-config-check.ts` (`--profile ci`, before and after the migrations) | passed; all 79 listed grants present; no URL or password printed |
| Smoke: `tests/unit/session-privacy/runner-smoke.test.ts`; database `runner-smoke.test.ts` | 1 passed; 1 passed |
| `npx jest tests/unit/session-privacy` | 37 suites, 529 tests passed |
| The ten component commands of `unit-test-instructions.md` | config and architecture 54; contracts and boundary 87; settings and model 46; store 52; service and ending 103; routes and screens 42; sweep and operator 35; telemetry and alerts 41; config-check and release-gate 61; scenarios and marker 34. All passed |
| `npx jest tests/unit/contracts`; case-processing operations; `tests/unit/document-intake`; `tests/unit/feedback-insights`; case-processing alerts and release gate | 715; 75; 747; 357; 55. All passed |
| `npx jest` (whole suite, with coverage) | 420 suites; 6,640 passed, 1 skipped (the existing rules-access timing test) |
| `APP_BUILD_PROFILE=test CASE_PROCESSING_TIME_SCALE=0.1 npx jest --config jest.db.config.ts --runInBand tests/db` (every unit) | 75 suites; 571 passed, 2 skipped, 4 todo (the four owners' late-write tests) |
| Pooler pass (`pgStore`, `guardedStore`, `statementGuard` through PgBouncer) | 3 suites, 61 passed |
| feedback-insights owner schema; configuration check and server log (database) | 4 passed; 9 passed |
| Speed and capacity (`jest.session-privacy-perf.config.ts`, 1/10) | 4 passed; figures below |
| `npx playwright test tests/e2e/session-privacy tests/e2e/skeleton tests/e2e/document-intake` | 66 passed (phone and desktop) |
| Real-timing two-process and marker tests (`CASE_PROCESSING_TIME_SCALE=1`, `--testTimeout=1800000`, the nightly job's pair) | 2 suites, 9 passed in 402 s |

Speed and capacity figures (1/10 scale, builder's machine, stub owners, two app processes with production-shaped pools, 600 live and 100 ENDING sessions, 40 operations a second). **They are not meaningful until the test environment is chosen.**

| Test | Figure |
|---|---|
| Route operations, p95 (ms) | resolveSession 13.8; touchActivity 13.0; idleStatus 13.0; recordConsent 12.3; recordDeclaration 12.8; lockAnswers 11.0; isLive 11.7; betaConsentFor 0.1 |
| Connections | `session_privacy_app`: 2 |
| End routes (deadline 1,000 ms at 1/10) | healthy owners p95 45.3 ms; a hanging findings-report owner answers by 958 ms with `deletionConfirmed` false |
| Sweep, 200 sessions due | 200 marked and 200 ended in 1,495 ms against the 5,500 ms budget |
| Backlog of 100 stuck endings | 5 fresh endings per run each attempted in the next run; all 100 stuck owners attempted within 5 runs; 100 failing cancels visited within 5 runs |

## Records

- `traceability.json` holds one final row for each of 198 IDs: the unit's 57 acceptance criteria (with the ACs owned by other units), the 47 rules of `functional-design/rules.md`, the 55 NFR sub-IDs, the 8 parent NFRs that are N/A here and the change notes CN-SP1 to CN-SP31: 157 OK, 9 PARTIAL, 2 GAP (BR6.5, NFR7.8), 1 DEFERRED (NFR1.5) and 29 N/A, with the N/A reasons of the design traceability. Groups 1 to 3 are kept as written; Group 4 is added. Every row names its tests, except NFR19.1 (no third party; settled by the hosting decision).
- `source-manifest.json` lists the 199 application paths created, modified or deleted across the four groups (141 created, 54 modified, 4 deleted), from `git diff --name-status 49d93fb` and the untracked files of this group. It leaves out the `aidlc/` records and an untracked `.claude/launch.json` that this build did not write.

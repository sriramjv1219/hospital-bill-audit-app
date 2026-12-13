# Code Summary: feedback-insights (U7)

Code Generation, both groups (Steps 1 to 24 of the approved plan). Method: test-after, as the plan's Testing Contract says. Every file is listed in `source-manifest.json`. Every acceptance criterion, NFR and rule is listed in `traceability.json`.

## What was built

- **Session feedback (Bolt 22).** Families can rate a finding, clear a rating, give a plan answer and say they want the Insurance Check. Each family has a limit of 60 calls a minute. The four routes are handled in `contracts/standins/familyApi.ts`, and the rating route file gains `DELETE`. Session rows are written only through the new owner-level `GuardedSessionStore`. It checks the closed-session marker on every write and gives every call a deadline (CN-35).
- **Consented record (Bolt 23).** The pure `RecordBuilder` builds the de-identified record and expands each finding into its group rows (R-14). It cleans the hospital and city names, parses values strictly and keeps only listed standard names for procedures and diagnoses. `ConsentedRecordWriter` holds the guarded write token, allows 10 s per attempt and stores at most one record per session. It writes no log line when a record is stored or when there is nothing to store (BR8.2, BR5.15).
- **Record store.** PostgreSQL migrations in `migrations/records/`: the owner and four function roles, tables, hardened functions, `record_clock` and grants. Each role has its own client in `store/pg/`, and the in-memory store passes the same conformance suite. The unit has its own migration runner.
- **Deletion job, quality view, telemetry.** The deletion job runs every minute in batches of 500 and records each run and the store gauges. The quality view stops after 15 s, folds groups of fewer than 5 records into "Other" and checks the fold for consistency. `telemetry/alerts.json` holds 12 alert rules, checked by a local evaluator.
- **Commands and pipeline.** Four commands: `feedback-insights:migrate`, `:insurance-total`, `:seed-total` and `:store-check`. The `database` job in `checks.yml` watches this unit's paths, runs the short timing form on every run and the heavy full form nightly (60-minute step, 120-minute job limit). Architecture checks read the source files.
- **Bill-analysis and rules-access.** Procedure and diagnosis names are matched to the two new term lists when the bill model is built, and stored as `BillModel.clinicalTerms` (CN-30, CN-31).

## Decisions applied

- Founder decisions after Group 1:
  1. New Jest tests run the `store/pg/*` and `store/migrate.ts` code against a mocked `pg`, so unit-scoped coverage meets the floor without excluding files or lowering it.
  2. `groupedRatings` is the fifth `feedbackOperation` value.
  3. Connection limits stay 30 / 10 / 1 / 4 for writer / reader / total / deletion. Infrastructure Design replaces the NFR Design figures.
  4. `insertIfAbsentIfOpen` also reports whether it inserted (CN-35).
- Plan answers Q1 to Q7 (all A). The routes are built here. `LateWriteGuard` gains `closeWithin` (R-05, CN-36). The unit has its own migration runner. The builder expands group rows. Logging adds only `feedback.call` and `record-store.gauges` (CN-38). The route load test runs in process. The heavy timing form runs nightly in its own step.

## Change notes CN-24 to CN-38

All are applied in code and recorded in `inception/contract-design/contract-summary.md`:

- CN-24: deletion job every 60 s.
- CN-25: five session-keyed entities.
- CN-26: `clearRating`.
- CN-27: feedback bodies and vocabularies.
- CN-28: `GroupedRatings`.
- CN-29: per-unit log validators.
- CN-30: C10 consented extract and clinical terms.
- CN-31: the two term lists.
- CN-32: `StoreConsentedRecordOutput`.
- CN-33: `RATE_LIMITED`.
- CN-34: time-limit exceptions.
- CN-35: `GuardedSessionStore`.
- CN-36: late-write guard.
- CN-37: route rate-limit hook.
- CN-38: feedback events.

## Digest and accuracy run

Step 3 changed `contracts/server/vocabulary/vocabulary.ts`, so the check-logic digest is now `b1607eddf439f40e39aea5c05d702c0de2684ffa63fb7c5587ae2e168db7bf33`. Before this change goes live, a new approved accuracy run is needed (NFR16.1).

## Accepted limits and measurements

- **R-17.** The quality view can show the owner the physical order of rows. This is accepted as a limit, as designed.
- **R-19.** The short timing form stored about 340 bytes per group row against the 400-byte estimate, and 962 bytes per record (15,000 records, 360,000 group rows).
- **Group row count.** The `groupRowCount` gauge is PostgreSQL's estimate, not an exact count.

## Verification (Step 23)

- lint, format check and typecheck pass.
- `npx jest --coverage`: 189 suites, 2,989 passed and 1 skipped. Lines 94.07% project-wide.
- Unit-scoped coverage: 99.41% lines over 26 suites and 357 tests.
- `openapi:check`, `check:client-import` and `check:logic-digest` pass.
- Database tests: 18 suites, 144 passed and 2 skipped. This unit alone: 10 suites, 55 passed, and 1 skipped (the catch-up, which runs only in the full form).
- Playwright: 50 passed.
- Route load, short form: 3,000 calls in 1 minute, p95 5.7 ms, p99 6.1 ms, no calls rate-limited.
- Database timing, short form: quality view p95 347 ms (target 5 s); one batch of 500 in 32 ms (target 4 s).

## Deviations from the plan

- **Record IDs.** A record ID is the random part of `newId("JobId")`. No new ID kind was added.
- **Name cleaning.** Cleaning the hospital and city names keeps brackets, such as "(Unit 2)", and checks for "@" before trimming.
- **Deletion cap.** The deletion job runs at most 200 batches per run.
- **Quiet calls.** The facade makes the consented-record and deletion calls without logging `unit.failure`, so the S20 scenario logs nothing.
- **Failure codes.** `feedback.call` carries the error code when a call fails.
- **Test-only delay.** The container gains a `feedbackStoreDelay` option for tests.
- **Timing targets.** The timing targets fail a test only when `FEEDBACK_INSIGHTS_PERF_STRICT=1` (nightly and release runs).
- **Integration test.** The integration test builds its own unit instance on the container's real bill-analysis and findings-report units. In S17, bill-analysis logs its own `NOT_FOUND` line.
- **Rule count.** `rules.md` defines 45 rules (BR1.1 to BR8.2), not 44, and all 45 are traced.
- **Route files.** The four routes live in three route files.

## Follow-ups

- **Hosting checklist:**
  - The record store runs on its own server with backups off and at most 24 hours of restore history.
  - **Statement and parameter logging is off. This is a hosting setting.**
  - TLS uses `verify-full`, and the five logins live in the secret store.
  - The pooler and the PostgreSQL 18 major version are pinned (R-09).
  - The one-off seed task needs the founder's approval (R-10).
  - The post-deploy checks run `store-check`.
  - The absence alert, the dashboard and the quarterly rebuild drill are set up (NFR3.8).
- **Alerts not yet wired:**
  - No event reports connections in use, so that alert is not wired.
  - The store-size alert uses 70% of 13 GB until the hosting plan's limit is known.
- **Session store.** A real session store's server-side atomicity and cancellation (NFR8.6) are handed to session-privacy.
- **Sign-off corrections to the design documents.** These are listed in the plan under "Follow-ups". Among them: BR4.1 says 5 s, and NFR14.2 gives the storage figure.
- **Release gate:**
  - the third-party security test (NFR7.10);
  - the residency decision (NFR9.1);
  - the incident walk-through (NFR10.1);
  - the provider's terms (NFR19.1);
  - the counsel open point on hospital and city free text (ADR-008).
- **Hosted load runs.** The route load test and the timing runs against a hosted environment belong to Build and Test.

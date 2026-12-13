# Delivery Pipeline — feedback-insights (U7)

This covers how feedback-insights is built, tested, migrated, released and rolled back. The unit ships inside the app and the worker, plus one command that runs on the builder's machine (the monthly Insurance Check total).

Hosting is not decided (OQ2), so the deployment steps below are requirements on the pipeline, not named services. This document adds to the automatic checks in `.github/workflows/checks.yml` and follows the rules-access pipeline (`construction/rules-access/infrastructure-design/cicd-pipeline.md`) wherever the two units share a step. It replaces neither.

## Sources

- What has to be built and protected: `construction/feedback-insights/nfr-design/` (all documents, with the carried points in `reviews/review-02.md`) and `infrastructure-specification.md` and `monitoring-design.md` in this folder.
- Requirement IDs and how each is verified: `construction/feedback-insights/nfr-requirements/` (all files).
- Operations under test: `construction/feedback-insights/functional-design/functional-spec.md` (W1 to W7) and `rules.md`.
- The interfaces, `ScheduledJob` and the change rules: `inception/contract-design/contract-summary.md`.
- The existing database job and migration step: `.github/workflows/checks.yml` (job `database`) and `construction/rules-access/infrastructure-design/cicd-pipeline.md`, section 3.
- Team practice on merges, releases, accepted findings and checks: `aidlc/spaces/default/memory/team.md`.
- Answers Q1 to Q3 and the decisions applied directly: `infrastructure-design-questions.md` in this folder.

## 1. Stages and gates

| # | Stage | Runs when | Gate | Requirements |
|---|---|---|---|---|
| 1 | Existing checks: dependency audit and signatures, exact versions, accepted findings, lint, format, type check, Jest with an 80% line floor, OpenAPI check, Playwright, client-import guard, Gitleaks, CodeQL | Every pull request and every push to `main` | Required checks; block merge | NFR20.1, NFR7.10, team practice |
| 2 | feedback-insights code tests in Jest: `RecordBuilder` property test (same input, same record; no session ID, token or time beyond `deleteBy`); strict record schema and the 64 KB limit; the four routes' Origin, session, rate-limit and strict-schema checks, in order; `Cache-Control: no-store`; the `GuardedSessionStore` behaviour on the in-memory store (refused after `markClosed`, atomic increment, `deleteSession` keeps only the marker); the deletion budget with a fake clock; the log scan for forbidden fields; plan labels through `checkWording` | Every pull request (part of the stage 1 Jest job) | Required check; blocks merge | NFR6.1, NFR7.4 to NFR7.6, NFR7.9, NFR8.1, NFR8.3, NFR8.4, NFR8.6, NFR17.1 |
| 3 | Architecture checks (ESLint restricted imports): only test-set-quality may import `groupedRatings`; no feedback-insights file imports `KeyedStore` (only `GuardedSessionStore`); each record-store credential is read only by the module for its role; every metric event and reason code is on the logger's list; no usage-reporting package | Every pull request | Required check; blocks merge | NFR7.7, NFR7.8, NFR8.4, NFR18.4, NFR21.1 |
| 4 | Database job, extended (Q2 A). The job starts a second throwaway database for the record store, beside the existing rules-access one, on the same pinned PostgreSQL image, and applies the `migrations/records/` sequence from empty (section 3). It then runs this unit's database tests: function hardening (EXECUTE revoked from PUBLIC, `search_path` with `pg_temp` last, the owner cannot sign in); the role matrix, where each role can run only its own functions and no role can select a table; the time bounds and `clock_out_of_bounds`; the BR7.3 fold inside `grouped_counts`; insert-if-absent on `store_record`; the cascade delete in batches of 500; `delete_old_runs`; the total seeded only by the owner; and the `record_clock` offset readable only by the functions and writable only by the migration owner | The job always runs on every pull request. Its steps inside are skipped when neither this unit nor rules-access, nor their migrations and shared database code, changed (section 2). It also runs nightly on `main` | Required check; blocks merge | NFR3.4, NFR3.6, NFR7.2, NFR7.3, NFR7.10, NFR8.2, NFR8.5, NFR20.1 |
| 5 | Timing tests on synthetic records. The short form, on pull requests that change the store functions or their queries, uses 15,000 records at the typical mix: the quality view and one deletion batch. The full form, nightly on `main` and in the release workflow, uses the heavy mix at the 10-times case: about 150,000 records and about 11 million group rows; the quality view, deletion of 2,000 due records, and the batch of 500 | As stated | Results are recorded and compared with the targets. A miss blocks only a release tag, because CI runners are not the final host. A quality-view 95th percentile over 4 s starts the pre-approved summary-table fallback (performance design, section 3) | NFR1.2, NFR2.1, NFR14.2, NFR14.3 |
| 6 | Rebuild drill. Create an empty record store from the migrations, as the store-loss procedure says, then seed the total through the migration step and run the post-deploy checks (section 5). It is timed against the 1-day target. There is no restore, because there are no backups | Before launch, then every quarter, by hand with a checklist | Elapsed time and result are kept with the quarter's records. A failure or an overrun blocks the next release | NFR3.8 |
| 7 | Release workflow (production only): runs the release-gate checks (section 2 of the rules-access pipeline, plus the additions in section 2 here), then creates the tag | Started by hand from `main` when the founder wants a production release | Creates the tag only when every check passes | NFR16.1, NFR9.1 |
| 8a | Staging deployment | Automatically on every merge into `main`, once hosting is decided | Deploys the merged commit after stages 1 to 4 passed on it, runs the migration step (section 3), then the post-deploy checks (section 5) | NFR3.6, NFR18.3, team practice |
| 8b | Production deployment | After stage 7 created a tag, and only once the founder approves the protected production environment | Deploys only a tag with a passed release record that has already run in staging, then runs the migration step and the post-deploy checks | NFR3.6, NFR18.3, team practice |
| 9 | Pre-launch third-party security test | Once, before the first production release that handles real bills. It is the same test as rules-access stage 9, and its scope adds the record store's role matrix and the four feedback routes | The founder does not approve that release until high and critical findings are fixed or accepted | NFR7.10 |

## 2. Database job changes and release-gate additions

**The database job (stage 4).** The existing `database` job in `.github/workflows/checks.yml` is extended. No new job is added:

- **Path filter.** The job's path filter also matches `units/feedback-insights/`, `migrations/records/`, `tests/db/feedback-insights/`, `tests/unit/feedback-insights/`, `tests/fixtures/synthetic/feedback-insights/`, `scripts/feedback-insights/` and `contracts/server/store/`.
- **The second database.** `npm run test:db:up` starts a second database for the record store on the same pinned PostgreSQL image, with a password made in the run, and exports its URL to the test step only. `test:db:down` removes both databases.
- **Test order.** The tests that change `record_clock` run one after another in their own file, with Jest's `--runInBand` for that file, so a moved clock never affects a test running beside it (review-02 R-13). The rest of the record-store tests may run in parallel, each inside its own transaction or its own records.
- **No read-order test.** Record IDs are random and there are no time columns. Instead of the read-order test, the job tests that no function returns a row in insertion order and that no role can select a table (review-02 R-17).
- **Timing results.** They are kept as `feedback-insights-timing.jsonl` beside the rules-access results, through the job's existing upload step.

**Release-gate additions (stage 7).** These run on top of the rules-access release-gate checks:

- **Migrations.** Every file in `migrations/records/` applied cleanly from empty in stage 4. Each one is backward-compatible with the previous release, which is checked by running the previous release's record-store tests against the new schema.
- **Performance.** The latest full stage 5 results on `main` meet NFR1.2, NFR2.1 and NFR14.3. A miss blocks the release workflow until the same test passes in staging, or until the founder records a dated exception with a reason in the release record.
- **Store settings (only when real bills are handled).** The release record names the recorded check of the production record store's settings against the "Record store settings" table in the infrastructure specification: backups off, restore history at most 24 hours, statement and parameter logging off, routine cleanup on, its own server, and the founder's region.
- **Linked accuracy run.** A release that carries CN-FI7 links an approved accuracy run (NFR16.1).

## 3. Record-store migrations

- **Files.** The record store has its own numbered SQL sequence in `migrations/records/`, applied in order and forward only. It has its own migrations table, so it never mixes with the rules-access sequence in `migrations/`. Each file states what it adds and has a test. The files create the tables, indexes, the five roles, the hardened functions, `record_clock` set to 0 and the one-row `insurance_total` starting at 0. They seed no record.
- **Compatibility.** A change is made in two steps over two releases: first add the new structure and write to both, then remove the old one in a later release. The previous release must keep working against the new schema (rollback, section 6).
- **Who applies them.** The same migration step as rules-access applies them, in each deployment (stages 8a and 8b), before the new code starts. It runs as the record store's migration-owner login, which is a member of `hbc_rec_owner` and is the only login allowed to create or change structure, roles, grants or functions. The app, the worker and the builder's machine cannot read that credential. A file whose checksum changed after it was applied is refused.
- **Where the step runs.** It runs on the same two mechanisms as rules-access, recorded once in the hosting decision:
  1. inside the host, as its release command;
  2. from CI in the protected environment, with a credential obtained for that one job through a short-lived identity token, and a network path opened for that job only.
  For production, the credential can be obtained only after the founder's approval. A host that offers neither mechanism fails the hosting checklist.
- **One-off owner tasks.** After a store loss, the total is seeded through the migration step with `set_insurance_total`, from the monthly figure the founder holds. This runs as a one-off task with the migration-owner credential, never from the builder's machine (infrastructure-specification, "Changes to earlier designs"). Moving `record_clock` in a hosted environment is not an allowed task. Its only value there is 0, and the post-deploy check verifies it.
- **Protecting the store from a migration.** The stage 4 role-matrix test asserts the final permissions: only the deletion role can delete records, no role can select a table, and only the owner can write the total and the clock. So a migration that weakens a protection fails the pull request.

## 4. Secrets in CI and at run time

- The code host's CI holds no record-store credential for staging or production, and no long-lived migration-owner credential. The database job uses a throwaway database with a password made inside the run.
- At run time, the writer, reader and deletion credentials come only from the platform's secret store, per environment. The web app identity can read the writer and reader credentials; the worker identity can read the writer and deletion credentials. The total-reader credential exists only in the builder's password manager.
- To rotate a credential, change it in the secret store and then restart. The pipeline never prints a secret, and the Gitleaks scan covers the repository's full history.

## 5. Deployment and post-deploy checks

1. Staging: deploy the merged commit on every merge into `main`, once hosting is decided. Production: deploy the release tag after the founder approves the protected environment.
2. Run the migration step (section 3), then start the new app and worker.
3. Post-deploy checks:
   - the four feedback routes answer `403` to a request with a foreign Origin, and `401` without a session;
   - the deletion job's `scheduled-job.ran` event for `consented-record-deletion` has arrived in the logging service within 2 minutes of the worker starting, and the absence alert of monitoring-design is armed;
   - `record_clock` reads 0;
   - the per-role timeouts and connection limits read as the "Record store settings" table says;
   - TLS at 1.2 or later is enforced to the store, and plain connections are refused;
   - an alert test message reaches the builder;
   - the deployed configuration of the app and the worker has `NEXT_TELEMETRY_DISABLED=1`, read from the host's configuration after the deploy rather than from the build.
4. Production repeats steps 2 and 3, and the founder confirms the post-deploy checks before the release counts as done.

Staging uses its own record store and synthetic records only. No real bill reaches any environment before the founder decides residency (NFR9.1).

## 6. Rollback

- **Code.** The app and the worker roll back by redeploying the previous release tag. Every migration is backward-compatible with the previous release, so the previous code runs against the new schema.
- **Schema.** A migration is never reversed with a down script. A bad change is fixed by a new forward migration.
- **Records.** Records are never restored, because there are no backups. A store that cannot be repaired is rebuilt empty from the migrations (stage 6 procedure), and the total is seeded by the owner. The records lost are at most 90 days of consented feedback, and the privacy notice already says so.
- **Bad release.** A release that fails the post-deploy checks is rolled back before traffic moves to it, and the failure is recorded in the release record.

## 7. Carried review points and change notes

These are changes the earlier stages' reviews and answers asked to have listed at the approval step. None is applied until then.

| Point | Handled by |
|---|---|
| NFR Design review-02 R-05: `LateWriteGuard` needs an async form; `close()` must report failure; a second `markClosed` is a no-op; `incrementIfOpen` returns `Result<number>`; the stand-in `contracts/standins/feedbackInsights.ts` changes | Contract change note at the NFR Design approval; contracts unit's Code Generation |
| NFR Design review-02 R-13 (custom setting for the clock offset) | Settled here: the owner-only `record_clock` table (infrastructure-specification) |
| NFR Design review-02 R-16 (connection limits below the pool sums) | Settled here: writer 30, reader 10, total reader 1, deletion 4 |
| NFR Design review-02 R-17 (read-order test cannot work) | Settled here: replaced by the function and role tests of section 2 |
| NFR Design review-02 R-14, R-15, R-18 and R-19 | Raised at the NFR Design approval. R-18's reason-code spelling `clock-out-of-bounds` is used in monitoring-design, and R-19's 13 to 15 GB figure in the infrastructure specification |
| NFR14.2 storage figure corrected to about 13 to 15 GB | NFR Requirements note at the approval step |
| Functional Design review points R-17 and R-18; NFR Requirements review points R-09 to R-12; change notes CN-FI1 to CN-FI12 | Raised at the Functional Design and NFR Requirements approvals |

## Assumptions & Open Questions

- The record-store migrations use the same small runner as rules-access, pointed at a second directory and database, or a second small runner. This is named at Code Generation. [assumption]
- The CI runner can start a second database container in the same job within the job's 45-minute limit. The heavy-mix full timing test runs only nightly and in the release workflow, so it does not slow pull requests. [assumption]
- The rebuild drill (stage 6) is manual, because it needs the hosted store, which exists only after hosting is decided.

## 8. Changes this stage makes to earlier designs (for the approver)

| Change | Detail | Handled by |
|---|---|---|
| The database job runs a second database | The record store gets its own throwaway database and migration sequence in the existing `database` job, not a new job (Q2 A) | `.github/workflows/checks.yml` change at Code Generation |
| The clock-offset tests run one after another | `record_clock` tests in one serial file (R-13) | Note for the NFR Design approval (security design, section 10) |
| The read-order test is replaced | Function and role tests instead (R-17) | Note for the NFR Design approval (security design, section 10) |
| The rebuild drill | A quarterly by-hand drill, with no restore step | Note for the NFR Design approval (reliability design, section 6) |
| Post-deploy offset and settings checks | `record_clock` = 0, per-role settings, the deletion job's absence alert | New; monitoring-design |

# Delivery Pipeline — case-processing (U5)

This document says how case-processing is checked, released and deployed. It adds to the existing workflow (`.github/workflows/checks.yml`) and the release workflow; it replaces nothing. Hosting is not decided, so deployment steps are written against the hosting checklist of `infrastructure-specification.md`, not a named product. Nothing is deployed until hosting is decided (`team.md`).

The worker is the one long-lived process every unit's scheduled jobs run in, so its deploy order and its post-deploy checks matter to every unit, not only to this one.

## Sources

- The answers Q1 to Q4: `infrastructure-design-questions.md` in this folder.
- What has to be tested: `construction/case-processing/nfr-design/` (the test lists of each design file) and `nfr-requirements/tech-stack-decisions.md` (NFR20.1, NFR20.2, TS-9).
- The existing jobs: `.github/workflows/checks.yml` (`checks`, `secret-scan`, `codeql`, `database` with its path filters and nightly `schedule` run).
- The pattern this unit follows: `construction/document-intake/infrastructure-design/cicd-pipeline.md`.
- Team practice on merges, releases, accepted findings and checks: `aidlc/spaces/default/memory/team.md`.

## 1. Stages and gates

| # | Stage | Runs when | Gate | Requirements |
|---|---|---|---|---|
| 1 | Existing checks: dependency audit and signatures, exact versions, accepted findings, lint, format, type check, Jest with an 80% line floor, OpenAPI check, Playwright, client-import guard, Gitleaks, CodeQL | Every pull request and every push to `main` | Required checks; block merge | NFR20.1, team practice |
| 2 | case-processing code tests in Jest with in-memory stand-ins and synthetic bills only (section 2, "Code tests") | Every pull request (part of the stage 1 Jest job) | Required check; blocks merge | NFR1.5, NFR3.6, NFR3.7, NFR7.3 to NFR7.5, NFR7.7, NFR8.1, NFR13.1, NFR18.4, NFR20.1 |
| 3 | Architecture checks (ESLint restricted imports): the `cp_job` client is built only in the worker's modules; the app's bundle never imports the worker entry; every event and field is on the logger's list; no usage-reporting package | Every pull request | Required check; blocks merge | NFR7.2, NFR7.7, NFR18.4, NFR21.1 |
| 4 | Database job, extended (Q4 A; section 2, "The database job"): store tests and multi-process tests on a throwaway PostgreSQL with shortened timings | The job always runs and always reports; the case-processing step is skipped with "no case-processing paths changed" when none changed. Nightly on `main` it runs in full; the real-timing runs are in the nightly-only `case-processing-worker-nightly` job (section 2) | Required check; blocks merge | NFR3.3, NFR3.4, NFR3.5, NFR3.8, NFR3.9, NFR3.11, NFR7.2, NFR7.6, NFR7.8, NFR8.2, NFR8.3, NFR8.4, NFR14.3, NFR14.5, NFR14.6, NFR20.2 |
| 5 | Alert tests: the definitions in `monitoring/alerts/case-processing.yml` fed synthetic event streams by the local rule evaluator, as Jest tests in the stage 1 Jest job | Every pull request and push to `main`, no path filter | Required check; blocks merge | NFR18.2, NFR18.3 |
| 6 | Timing, load and stress tests against a test environment with synthetic bills (section 2, "Speed and capacity in Build and Test") | In Build and Test, before the first release that turns this unit on, and in the release workflow when this unit's code, the worker settings or bill-analysis's reader changed | A miss blocks only a release tag (section 3) | NFR1.1 to NFR1.6, NFR2.1, NFR14.1, NFR14.2, NFR14.4 |
| 7 | The marker test on a synthetic bill through a full job, a failed step, a retry and a worker kill, searching records, logs, metrics, alerts and the worker host's files | In Build and Test, and in the release workflow | Blocks a release tag | NFR8.1, NFR8.5, NFR7.10 |
| 8 | Recovery drill: drop and recreate the `case_processing` schema, time it against the 2-hour target, and check that a new check runs | Before launch in a test environment, then once a year, by hand with a checklist | Recorded with the release records; a failure blocks the next release | NFR3.10 |
| 9 | Release workflow (production only): the existing release-gate checks, plus section 3, then the tag | Started by hand from `main` | Creates the tag only when every check passes | NFR7.7, NFR9.1, NFR19.1 |
| 10a | Staging deployment | Automatically on every merge into `main`, once hosting is decided | The migration step, then the start-first worker deploy and the post-deploy checks (section 6) | NFR3.1, NFR3.5, team practice |
| 10b | Production deployment | After stage 9 created a tag that already ran in staging, and only once the founder approves the protected production environment | The same as 10a | NFR3.1, NFR3.5, team practice |

## 2. Job changes

### Code tests (stage 2)

Jest, with the in-memory stores and stub steps, synthetic data only:

- Each rule group BR1 to BR9 with a happy path and at least two edge or error cases; scenarios S1 to S32 (NFR20.1).
- Step limits and their outcomes: a slow bill-model or checks step ends `failed` `STEP_TIMEOUT`; a spent read budget records the pages failed and goes on; 15 minutes from `startedAt` ends `timed-out` `JOB_TIMEOUT`; late answers dropped (performance-design section 6; R-13).
- The route boundary: Origin refused with 403, `no-store`, the rate counts with 429 at 31 starts and 61 progress calls a minute, line-fix and upload routes not counted (security-design section 2).
- Route tests for added, unlocked and removed files queuing the right follow-up (NFR3.6).
- A failure of each step with a stub keeps the completed steps and the last good report; Retry starts from the BR2.9 step and completes the job (NFR3.7).
- Start-up settings (review R-03): an out-of-range value stops the start; the in-app worker starts in `test`, `skeleton` and `reader-test` and is refused in `launch`; a time scale other than 1 is refused in every profile but `test`.
- The logger: each `reasonCode`, `step` and `billKind` value kept, an unknown value dropped.
- Reader scheduling (R-16): a slow stub reader at the end of one job's budget; the next job's budget starts only when a reader is free for it, and it loses no page for lack of time.

### The database job (stage 4)

A new step after the document-intake step, using the same throwaway PostgreSQL (`npm run test:db:up`) and the `migrations/case-processing/` sequence applied from empty. Its path filter (review R-07) is `units/case-processing/`, `migrations/case-processing/`, `tests/db/case-processing/`, `tests/unit/case-processing/`, the shared code its tests rely on (`contracts/server/jobs/`, `store/`, `guard/`, `log/`, `config/`), the units whose closed-session refusal NFR7.8 tests (`units/document-intake/`, `units/bill-analysis/`, `units/findings-report/`), and `jest.db.config.ts`, `package-lock.json` and `.github/workflows/checks.yml`. A match sets the step's own output `processing=true` and also the job's `run=true`, as the intake filter does, so Node and PostgreSQL are started.

- **Time scale** (review R-01). The step runs in the `test` profile with a time scale of 1/10, applied by the configuration module to every duration listed under "Test time scale" in the infrastructure specification, SQL intervals included. The tests run one file at a time against the one store. Estimated run time about 6 minutes (the kill and release tests about 2 minutes, the run-lock tests about 2, the drain and the rest about 2); the step's timeout is 15 minutes.
- **Real timings, nightly.** The same tests at scale 1 take about an hour, so they run in a nightly-only job `case-processing-worker-nightly` with a 90-minute timeout, not inside the shared `database` job. It is not a required pull-request check; a failure opens an issue for the builder and blocks the next release tag (section 3).
- **Store tests:** each role's writes from the security-design matrix succeed, and a write outside its list is refused; `SKIP LOCKED` claims each job once; `revision` conflicts re-decide at most 3 times; lease-token fencing refuses a stale worker; the rate-count upsert resets a window in place; the closed-session marker; the rule pin written once, first writer wins (NFR6.1); the store-size check after a run (NFR7.2, NFR14.3, NFR14.5, NFR14.6).
- **Multi-process tests** (app and worker as separate Node processes on the same store):
  - deletion against a `startJob` held open after its marker check: no job or `SessionProcessing` row survives (R-16 of NFR Requirements);
  - kill the worker during each step with a second worker running: resumed once, then `INTERRUPTED` on a second kill;
  - kill the worker at each of the four release steps and during checks after a completed read: every original released once, no page read twice;
  - the R-14 path (review R-04): a read ends and the release marker is written; the worker is killed during the record or release step; `stopRequested` is then set before the lease check runs. The lease check makes no `recordReadResults` or `releaseOriginal` call, ends the job `cancelled` and cancels the held follow-up;
  - a hung `releaseOriginal` stub on a release task: the task ends after its 60 s limit (scaled), the lease runs out and a later check starts a new task; meanwhile another lost job is resumed within 75 s (scaled), because the lease check itself never waits for the task (R-15, review R-12); past the job's 15-minute limit the job is ended without another release try;
  - a page whose result cannot be recorded: it is counted failed, retried once and its file released (NFR8.4);
  - the store stops answering for 30 s (scaled) during a job: the job stops at its next check point without writing and is resumed afterwards (NFR3.9);
  - two lease checkers with slow release calls: no repeated takeover;
  - the drain: a stop signal during a typical job, with a second worker started first; the job completes with `resumeCount` 0 and a queue gauge arrives every minute;
  - the run lock: two workers, each scheduled job once per interval and never on both; kill the holder during a one-minute and an hourly job, a new run on the other worker within 2 minutes; ticks jittered by up to 3 s; the missed-run check across a restart;
  - the other units' writes refused for a closed session, with the app and worker as two processes (NFR7.8).
- A failing registration at worker start-up stops the start and raises the alert.

### Alert tests (stage 5)

The thirteen alerts of monitoring-design are written in `monitoring/alerts/case-processing.yml` and fed synthetic event streams: each fires on its breach, stays quiet just below it, and the pilot-volume fallbacks fire on a single breach with fewer than 10 events.

### Speed and capacity in Build and Test (stage 6)

Against a test environment with the worker host's real settings and synthetic bills:

- whole-job timing at the NFR14.1 load, typed and photographed (first look, full report, queue wait, follow-ups);
- one worker at one third of the 10x load meets the 30 s queue target;
- stub-step timing of this unit's own store work (at most 2 s per job) and the 5 s notice of a queued job (NFR1.3);
- two 60-page typed jobs and one typed with one photographed 30-page job on one worker;
- operation response times; the stress test of 20 queued jobs on two workers; the 50-session concurrency test.

## 3. Release-gate additions (stage 9)

- The marker test (stage 7) passed on the release commit, and the last nightly real-timing run (`case-processing-worker-nightly`) passed on a commit no older than the last change to case-processing paths.
- The timing tests (stage 6) passed when this unit's code, the worker settings or the reader changed since the last release.
- The production configuration has `APP_BUILD_PROFILE=launch`, `maxConcurrentJobs`, the configured worker count and the drain time within range, the time scale 1 and the in-app worker off.
- The worker host's service definition in the infrastructure code has the restart, grace, start-first deploy, swap and core-dump settings of the hosting checklist.

## 4. Migrations

- **Files.** `migrations/case-processing/`, numbered, forward only, with its own migrations table. They create the `case_processing` schema, its tables (`processing_job`, `session_processing`, `processing_rate_count`, `processing_closed_session`, `scheduled_job_run`, `worker_heartbeat`) with the NFR Design fields, the indexes of performance-design section 2, and `cp_owner`, `cp_operations`, `cp_job` with their column grants, per-role timeouts and connection limits. They seed no session.
- **On the shared server (Q2 A; review R-09).** The schema is named `case_processing` everywhere; the `cp.` prefix in the NFR Design's illustrative SQL means this schema. Bootstrapping is part of the infrastructure code that creates the server: it runs once per environment under the server's administrative login, whose secret is readable only by the infrastructure-code apply step. It creates the `case_processing` schema, `cp_owner` (no login) as its owner, and the `cp_migrate` login as a member of `cp_owner` with the right to create roles. From then on the shared migration step runs the document-intake sequence and then this one, each under its own migration login; this unit's migrations create `cp_operations` and `cp_job` and their grants. Neither sequence touches the other's schema. CN-CP7 records the bootstrap step and the amended document-intake row (section 8).
- **One transaction per file.** Each file and its record are applied in one transaction.
- **A failed step stops the deployment.** The new app and worker are not started, and the previous release keeps serving.
- **Compatibility.** Every change is made in two steps over two releases, so the previous worker and app work against the new schema. This matters because, during a start-first deploy, an old and a new worker claim from the same queue.

## 5. Secrets in CI and at run time

- CI holds no long-lived staging or production credential. The database job makes its store credentials inside the run.
- **Where the deploy steps run** (review R-02), using the rules-access mechanisms, one of which the hosting decision records:
  1. **Inside the host (preferred).** The migration step, the start-first worker deploy and the post-deploy checks are the host's own release and post-deploy commands, run inside its private network. The migration step reads `cp_migrate`; the post-deploy checker reads `cp_operations` (select only on the tables it checks). CI only starts the deployment.
  2. **From CI in the protected environment.** The same steps run in a CI job of the staging or production environment, which exchanges the code host's short-lived identity token for credentials that live at most for the job, and opens a network path to the store and the host's control interface for that job only. For production that environment exists only in jobs the founder approved.
- At run time each credential comes only from the secret store, per environment: the app reads `cp_operations`; the worker reads `cp_operations` and `cp_job`; the migration step alone reads `cp_migrate`. Start-up refuses to run if a credential the process does not need is present.
- To rotate a credential: change it in the secret store, then restart the processes start-first. The pipeline never prints a secret, and Gitleaks covers the full history.

## 6. Deployment and post-deploy checks

1. Staging deploys the merged commit on every merge into `main`, once hosting is decided. Production deploys a release tag after the founder approves.
2. Apply any infrastructure-code change and run the migration step (section 4).
3. Deploy the app, then the worker start-first (Q3 A): the host's own start-first deploy, or the release step starts the new worker and waits for its heartbeat row: the new release tag, `startedAt` after the deploy began, `registeredAt` set and `beatAt` under 90 s old. The old worker's row has the old release, so it cannot pass the check. Then the old worker gets `SIGTERM`, drains for up to 300 s and exits. If the new row does not appear within 3 minutes, the deploy fails and the old worker keeps running.
4. Post-deploy checks:
   - `POST /processing` answers `403` to a foreign Origin and `401` without a session;
   - `case-processing.workers` shows the configured count within 2 minutes, and a queue gauge arrived every minute through the deploy;
   - the probe's synthetic job reaches the first look, and its `job.first-look` event arrives;
   - every registered scheduled job has its `scheduled_job_run` row, and the one-minute jobs ran within 2 minutes of the new worker starting;
   - the store, read by the migration step from the catalogue under `cp_migrate`: the per-role timeouts and connection limits as specified; the column grants of security-design section 1 (for example no insert on `processing_job` for `cp_job`); plain connections refused;
   - the worker's configuration read from the host has `APP_BUILD_PROFILE=launch`, `NEXT_TELEMETRY_DISABLED=1`, time scale 1 and the in-app worker off; a test alert reaches the builder.
5. Production repeats steps 2 to 4, and the founder confirms the checks before the release counts as done.
6. If a check fails: in staging, the previous release is redeployed there; in production, the rollback of section 7 starts at once.

If the host cannot deploy start-first, step 3 is stop-then-start with the drain cut to the grace less 10 s (at least 50 s), and the founder's written acceptance of the gap is kept with the hosting decision.

## 7. Rollback

- **Code.** The app and the worker roll back by redeploying the previous release tag, start-first. Jobs running on the newer worker are drained or resumed by the older one through the lease check; the schema is compatible both ways (section 4).
- **Schema.** No down scripts. A bad change is fixed by a new forward migration.
- **Data.** Nothing is restored. A lost store is replaced by an empty one within 2 hours, and families with a check in progress start it again (NFR3.10).
- **Bad release.** A release that fails the post-deploy checks is rolled back before families use it, and the failure is recorded in the release record.

## 8. Carried review points and change notes

None is applied until the approval step; each is applied in Code Generation.

| Point | Handled by |
|---|---|
| NFR Design review-02 R-13 to R-16 | Settled here by Q1 A (infrastructure specification, "Corrections to the NFR Design"); tested in stages 2 and 4 |
| CN-CP7 (new): document-intake's record store row "No other unit's role exists on this server" becomes "each unit's roles have rights only on its own schema"; the infrastructure code's bootstrap creates the `case_processing` schema, `cp_owner` and `cp_migrate`; the server's connection limit is raised to at least 100 | Settled here by Q2 A; listed for the founder |
| NFR Design change notes: `ScheduledRunLock`, `JobRunner`'s optional `lock` and `ScheduledJob.run(signal?)` in contracts (TS-4); CN-CP4 adds 429; CN-CP5 extended; `case-processing` joins `LOG_VALUE_UNITS`; CN-CP6 extended; the registry entries; the new entity fields | Listed in the NFR Design files; applied in Code Generation |
| Start-first deploys, or the shorter drain with the founder's written acceptance | Settled here by Q3 A; a hosting row |
| Infrastructure Design review-01 R-01 to R-12 | Fixed in this design; the changes and additions are listed in the infrastructure specification, "Changes and additions for the approval step" |
| Founder items from the NFR Design: frozen-wording changes, R-20's replaced points, additions lists, the two-large-bills worst cases | Raised at the approval step |
| Functional Design and NFR Requirements carried items | Raised at the approval steps; those settled by the NFR Design are applied in Code Generation |

## Assumptions & Open Questions

- The chosen host can run the release workflow's start-first step, or has its own; otherwise the fallback of section 6 applies. [assumption]
- The local rule evaluator already used for the other units' alert tests can express absence and percentile rules. [assumption]

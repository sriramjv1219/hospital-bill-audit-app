# Infrastructure Design Questions — case-processing (U5)

case-processing is a service unit. It owns the processing records, and it owns the one long-lived worker that every unit's scheduled jobs run in. The worker runs the processing jobs, bill-analysis's reader pool and the scheduled-job run lock. So this stage records:

- what the worker's host must provide: always on, quick restarts, overlapping deploys, a stop grace period, no inbound port, room for the reader pool;
- where the processing records live and the store settings they need;
- the additions to the automatic checks for the worker's multi-process behaviour;
- the alerts and dashboard on the shared logging and alerting service.

Hosting and data residency are not decided (OQ1, OQ2), and nothing is deployed until they are (`team.md`). So the needs are written as rows of the hosting checklist, not as named products. Only the gaps below are asked.

## Sources

- What has to run and be protected: `construction/case-processing/nfr-design/` (security, performance, scalability, reliability and observability designs, `logical-components.md`), with the carried points in `nfr-design/reviews/review-02.md`.
- Requirements: `construction/case-processing/nfr-requirements/` (NFR1.1 to NFR21.1, TS-1 to TS-9).
- Behaviour: `construction/case-processing/functional-design/functional-spec.md` (W1 to W12); the CaseProcessing component in `inception/domain-design/components.md`; C6, CN-49 and the time-limit table in `inception/contract-design/contract-summary.md`.
- The patterns this unit follows: `construction/document-intake/infrastructure-design/` (its no-backup record store), `construction/bill-analysis/infrastructure-design/cicd-pipeline.md` (the worker compute and reader rows), and the `database` job in `.github/workflows/checks.yml`.

## Carried from earlier stages

- **NFR Design review 2 (READY)** left four Minor points open (`nfr-design/reviews/review-02.md`). The NFR Design files are frozen after that review, so a fix is recorded here or in the Code Generation plan. Q1 asks which this stage settles:
  - R-13: the NFR1.5 row of `nfr-design/traceability.json` still says "AbortSignal per step" and counts the 15-minute limit "from the claim";
  - R-14: on the release-marker path, a cancelled job still calls `recordReadResults` and `releaseOriginal`, against frozen BR3.10, BR2.7 and BR3.3;
  - R-15: the lease check's release calls have no time limit, so one hung call could block every later lease check on that worker;
  - R-16: a `readPage` call dropped at the end of a read budget may still hold a reader when the next job's budget starts.
- **Conditions NFR Design placed on this stage** (`logical-components.md` section 5): an always-on worker host that restarts within 60 s, can overlap a deploy and gives at least 60 s of stop grace; no inbound port, secrets from the secret store, swap off or encrypted, core dumps off; the two database roles with column grants, TLS and no backups; a logging and alerting service that can evaluate absence, percentile and count rules; the paid needs.
- **Points for the founder at the approval step,** not changed here: the frozen-wording changes, R-20's replaced points and the "additions beyond the answers" lists in each NFR Design file; the worst cases of two 60-page bills on one worker; the 33-minute idle gap if deploys cannot overlap; the Functional Design and NFR Requirements items carried to the gate.

## Already settled (not asked again)

- **Automatic checks.** Every pull request already runs `.github/workflows/checks.yml`: dependency audit and package signatures, exact versions, accepted findings, lint, format, type check, Jest with an 80% line floor, the OpenAPI check, Playwright, the client-import guard, Gitleaks and CodeQL, plus the `database`, reader, renderer, accuracy-runner and performance jobs. This unit adds to that workflow and replaces none of it.
- **Releases.** Nothing is deployed until hosting is decided. Releases are git tags on `main`, created only by the release workflow. Staging deploys on merge. Production needs the founder's approval after the checks and a post-deploy check pass, and every deployment has a written rollback plan (`team.md`).
- **One worker for every unit.** The long-lived worker is the same process document-intake, rules-access, feedback-insights, test-set-quality and bill-analysis already list in their hosting rows. bill-analysis's key-retirement job runs as its own process, not in the worker (bill-analysis Infrastructure Design).
- **No telemetry.** `NEXT_TELEMETRY_DISABLED=1` in every build and on every host, the worker's included (NFR21.1).

### Applied directly as design decisions

Each of these has one sensible resolution. They are listed in the artifacts.

- **Compute.** The three routes and the operations run in the app's server processes with the `cp_operations` credential only. The worker is one long-running Node process from the same release, holding the `cp_job` and `cp_operations` credentials in two pools (job role up to 6, operations role up to 4). One worker at the pilot, two at 10x (scalability-design section 1).
- **Worker host must-haves** (rows of the hosting checklist): always on; restarted within 60 s; at least 60 s between the stop signal and a forced stop (300 s preferred); room for the worker plus bill-analysis's six reader processes with their own CPU and memory limits; no inbound port except the host's health check; secrets read from the platform's secret store at start-up; swap off or encrypted; core dumps off; the same region as the stores.
- **Health check.** If the host needs one, the worker answers it on a port bound to the host's private health network only, with "healthy" while its last heartbeat write is under 90 s old. It carries no data and no ID.
- **Store settings.** READ COMMITTED; statement and parameter logging off; per-role statement timeout 5 s, lock timeout 5 s and idle-in-transaction timeout 30 s; `pg_advisory_xact_lock` allowed (a transaction-level lock, so it works behind a pooler in transaction mode); TLS 1.2 or later with `sslmode=verify-full`; encryption at rest; no public address where the host allows it.
- **Roles.** `cp_owner` owns the objects and cannot sign in; `cp_operations` and `cp_job` have the column grants of security-design section 1; `cp_migrate` is the only login that changes structure. Connection limits: `cp_job` 18 (6 a worker, up to three workers while a deploy overlaps at 10x); `cp_operations` 24 (4 a worker for up to three workers, plus 3 for each of up to 4 app processes); `cp_migrate` 2.
- **Schema changes.** A numbered SQL sequence `migrations/case-processing/` with its own migrations table, applied by the same migration step as the other units under `cp_migrate`.
- **No queue, cache or scheduler product.** The queue is a table; every answer is `no-store`; the scheduler is the worker's own 60 s tick with the run lock in the store.
- **Logging and alerting.** The same service as the other units: the closed-list events at info level and above, kept 30 days; the alerts and rules of observability-design section 4 paging the builder; the weekly founder summary. If its free plan has no absence, percentile or count rules, that is the paid part and the hosting decision says so.
- **External probe.** The shared probe's one-page synthetic upload is followed through to the first look (reliability-design section 1); no new probe.
- **Environments.** Local runs and automatic checks use throwaway stores and synthetic bills only; the in-app worker runs only in the `development` and `e2e` profiles. Staging and production have their own store and credentials. No real bill reaches any environment before the founder decides residency and hosting (NFR9.1).
- **Speed and capacity tests.** The timing, load and stress tests of the NFR Design run in Build and Test against a test environment with synthetic bills. They do not run on every pull request.

## Q1. Which carried NFR Design points this stage settles

All four sit in design files that are now frozen.

A. (Recommended) Settle all four here, as stated corrections the Code Generation plan applies, each with its test:
- R-13: this stage's traceability states the NFR1.5 rule as built: each call raced against a timer, the 15-minute limit from `startedAt`, late answers dropped. The stale NFR Design row is listed as corrected.
- R-14: on the release-marker path with `stopRequested` set, the lease check ends the job `cancelled` and cancels the held follow-up, with no `recordReadResults` or `releaseOriginal` call. Session deletion removes the originals anyway. Test: a cancel during a read, then a worker kill; no document-intake call is made after the cancel.
- R-15: the lease check's release path has a 60 s limit in all. On expiry it stops renewing that job's lease and ends the check, so the lease runs out and a later check tries again. Test: a hung `releaseOriginal` stub; later lease checks still run and another job is resumed meanwhile.
- R-16: a reader counts as free only when its call settles. A job's read budget starts when it is the earliest reading job and at least one reader is free for it, so a dropped call never eats into the next job's budget. Test: a slow stub reader at the end of one job's budget; the next job loses no page for lack of time.

Reason: each is a small, clear correction, and settling it here keeps it from reaching code unfixed.
B. Settle R-14 and R-15 here (they change behaviour), and carry R-13 and R-16 to the Code Generation plan. Reason: fewer corrections in this stage, but two known gaps would reach code planning.
C. Settle none here; raise all four at the founder's approval. Reason: one place for every open point, but the plan would start with four known gaps.
X. Other (please specify)

[Answer]: A

## Q2. Where the processing records live

The processing records live no longer than a session and are not backed up (NFR3.10). Managed PostgreSQL products turn backups and point-in-time history on or off for a whole server or project, not for one schema. document-intake's records have the same need, and its approved design gives them their own server with backups off.

A. (Recommended) Share document-intake's no-backup server: the `case_processing` schema with its own owner, its three roles and its migration owner, next to `document_intake`. Neither unit's roles get any right on the other's schema. Both hold session-only records with backups, history and statement logging off. document-intake's row "No other unit's role exists on this server" is amended by a change note, listed for the founder. Reason: same settings and no new server, so it stays on a free or lowest tier; the roles keep the two units apart.
B. Its own server or project per environment, with backups and history off. Reason: full separation and no change to document-intake's approved design, but a fifth database server, which on most free plans is the paid part.
C. A schema on a server with backups on, with a restore step that empties the schema. Reason: no extra server, but backups would hold the records, which breaks NFR3.10.
X. Other (please specify)

[Answer]: A

## Q3. How worker deploys overlap

NFR3.5 wants deploys to overlap: the new worker claims before the old one gets its stop signal. Without overlap the drain is cut to 60 s, queued jobs wait during the deploy, and an idle session can be kept up to about 33 minutes against the contract's 31.

A. (Recommended) Start-first. Use the host's own start-first or rolling deploy where it offers one. Otherwise the release workflow starts the new worker, waits until its heartbeat is fresh, then sends the old worker its stop signal. The 60 s drain is the fallback only when neither is possible, and the hosting decision says so. Reason: no gap in processing or the idle sweep, and it does not depend on one host's features.
B. Always stop, then start, with the 60 s drain. Reason: simplest deploy, but every deploy pauses processing for up to a minute and accepts the idle-session gap.
X. Other (please specify)

[Answer]: A

## Q4. How the automatic checks test the worker

The store rules (column grants, `SKIP LOCKED`, the session lock, lease fencing, the run lock) need a real PostgreSQL. The multi-process tests (app and worker as two processes, worker kills, two workers, the drain, the run-lock hand-over) need the store and take minutes at real timings.

A. (Recommended) Add a case-processing step to the existing `database` job, run when case-processing paths change and on the nightly run. It runs the store tests and the multi-process tests with shortened timings set through configuration (for example a 3 s lease renewed every 1 s), so the whole step stays under 5 minutes. The nightly run also runs the multi-process tests at real timings. Reason: one PostgreSQL service, the pattern the other units use, and full timings still checked every night.
B. A new `case-processing-worker` job in the same workflow, with its own PostgreSQL, running every test at real timings on every pull request. Reason: separate and exact, but about 15 extra minutes per pull request and one more required check.
C. Store tests in the `database` job only; the multi-process tests in Build and Test. Reason: fast pull requests, but a fencing or hand-over bug could reach `main`.
X. Other (please specify)

[Answer]: A

## Assumptions & Open Questions

- The worker host, the record store product and the logging and alerting service are chosen with hosting (OQ2). This stage records what each must provide. [assumption]
- bill-analysis's reader pool sizes its own processes; this stage adds only the worker's own share of memory to the host row. [assumption]

## Summary of answers

These answers are used for the case-processing infrastructure design. They were answered in guided mode, and each is the recommended option.

- Q1, carried NFR Design points: all four are settled here as stated corrections for the Code Generation plan, each with its test (A):
  - R-13: this stage's traceability states the NFR1.5 rule as built (each call raced against a timer, the 15-minute limit from `startedAt`, late answers dropped);
  - R-14: a cancelled job on the release-marker path ends `cancelled` with its held follow-up, with no `recordReadResults` or `releaseOriginal` call;
  - R-15: the lease check's release path has a 60 s limit in all; on expiry it stops renewing and ends the check, so a later check tries again;
  - R-16: a reader is free only when its call settles; a job's read budget starts when it is the earliest reading job and at least one reader is free for it.
- Q2, records: the `case_processing` schema shares document-intake's no-backup server, with its own owner, three roles and migration owner, and no rights across the two schemas; document-intake's "no other unit's role" row is amended by a change note listed for the founder (A).
- Q3, deploys: start-first, through the host's own start-first deploy or the release workflow waiting for the new worker's fresh heartbeat before stopping the old one; the 60 s drain only as a stated fallback (A).
- Q4, checks: a case-processing step in the `database` job on case-processing path changes and nightly, with configuration-shortened timings under 5 minutes; the nightly run adds the multi-process tests at real timings (A).
- Applied directly: the points listed under "Applied directly as design decisions" above.
- From the ambiguity check, applied directly:
  - the shared server's total connection limit covers both units' role limits (document-intake's 34 plus case-processing's 44, with room), and the server's size row is raised to match;
  - the shortened test timings are allowed only in the `test` profile; the start-up settings check refuses them in staging and production;
  - the change note to document-intake also lets its migration step create the `case_processing` schema's owner, and is applied in case-processing's Code Generation.

## Consolidated Summary Confirmation

Does this all look correct before I generate the artifact?

- Looks correct
- Request changes


[Answer]: Looks correct

# Infrastructure Specification — case-processing (U5)

case-processing owns the processing records and the one long-lived worker that every unit's scheduled jobs run in. This specification says what runs where, the store it uses, what the worker's host must provide, and the corrections carried from the NFR Design.

Hosting and data residency are not decided (OQ1, OQ2), and nothing is deployed until they are (`team.md`). So this specification names the kind of each resource and the properties the chosen host must provide, not products. Concrete services are picked, and the infrastructure is described in code, once hosting is decided.

## Sources

- The answers Q1 to Q4 and the points applied directly: `infrastructure-design-questions.md` in this folder.
- The NFR Design: `construction/case-processing/nfr-design/` (`security-design.md`, `performance-design.md`, `scalability-design.md`, `reliability-design.md`, `observability-design.md`, `logical-components.md`) and its check `nfr-design/reviews/review-02.md`.
- Behaviour: `construction/case-processing/functional-design/functional-spec.md` (W1 to W12); the CaseProcessing component in `inception/domain-design/components.md`; C6, CN-49 and the time-limit table in `inception/contract-design/contract-summary.md`.
- The server this unit shares: `construction/document-intake/infrastructure-design/infrastructure-specification.md` ("Intake record store settings").
- The worker's other tenants: the hosting rows of `construction/bill-analysis/infrastructure-design/cicd-pipeline.md`, `construction/rules-access/`, `construction/feedback-insights/` and `construction/test-set-quality/` infrastructure designs.

## Deployment

| Facet | Choice | Rationale |
|---|---|---|
| Compute model | The three routes (`POST /processing`, `POST /processing/retry`, `GET /progress`) and the operations run in the Next.js app's server processes. The worker is one long-running Node process from the same release: Claimer, two JobExecutors, ReaderScheduler, ReleaseCoordinator, LeaseKeeper, LeaseChecker, ScheduledJobScheduler, Heartbeat and Gauges, DrainController. It also runs every unit's scheduled jobs and hosts bill-analysis's reader pool | logical-components section 1; NFR7.7 |
| Process count | One worker at the pilot; two at 10x, added when the queue-age alert fires or before about 3,300 checks a month. Up to three for a short time while a deploy overlaps. The app's process count is the app's own | scalability-design section 1; Q3 A |
| Credentials per process | App: `cp_operations` only. Worker: `cp_job` (pool up to 6) and `cp_operations` (pool up to 4). Migration step: `cp_migrate`. Each comes from the secret store at start-up | security-design section 1; NFR7.9 |
| Deploys | Start-first (Q3 A): the host's own start-first or rolling deploy where offered; otherwise the release workflow starts the new worker, waits until its heartbeat is fresh, then sends the old worker its stop signal. The drain without overlap (the grace less 10 s, at least 50 s) is a stated fallback only | reliability-design section 5; NFR3.5 |
| Networking | The record store accepts connections only from the app, the worker and the migration step, over TLS 1.2 or later with `sslmode=verify-full`, with no public address where the host allows it. The worker has no inbound port except the host's private health check | NFR7.1, NFR7.9 |
| Ingress | The three routes are served over TLS 1.2 or later as part of the app, behind the family boundary (session, Origin check on the two `POST` routes, `no-store`) and this unit's own rate counts | security-design section 2; NFR7.3, NFR7.4 |
| Storage | The `case_processing` schema on document-intake's no-backup PostgreSQL-compatible server (Q2 A). Nothing is kept on the worker's or the app's disk | Q2 A; NFR3.10; NFR7.10 |
| Environments | Every environment maps to a real `APP_BUILD_PROFILE` value (`contracts/server/config/runtimeConfig.ts`; review R-03). Jest runs use `test`; local development and the Playwright end-to-end run use `skeleton`; the reader test environment uses `reader-test`; staging and production both use `launch`, the only profile with no stand-ins, and differ only in their own server, credentials and worker. The in-app worker runs only in `test`, `skeleton` and `reader-test`; in `launch` it is refused and the separate worker is required. Synthetic bills only everywhere until the founder decides residency and hosting | `team.md`; NFR9.1; NFR7.7 |
| Region | The one region the founder decides, for the store, the app, the worker, the reader pool and the logging service | NFR9.1; the budgets of performance-design assume one region |
| Infrastructure as code | The worker's service definition (restart, grace period, start-first deploy, resources, health check, swap and core-dump settings, environment), the server's settings and the role definitions are described in code in the repository once the host is chosen, and checked by the automatic checks. No console changes in production. The tool is the host's own or an open-source one with a free plan | `team.md`; org guardrails |
| Resource sizing | Records: a few megabytes at 10x (scalability-design section 4). Worker: at least 512 MB and 1 vCPU for the worker process itself, plus bill-analysis's six reader processes with their own limits on the same host | scalability-design section 4; bill-analysis hosting rows |
| Schema changes | A numbered SQL sequence `migrations/case-processing/` with its own migrations table, applied by the shared migration step under `cp_migrate` (cicd-pipeline.md, section 4) | The rules-access and document-intake pattern |
| Backups and recovery point | None, by design: the server's backups, point-in-time history and snapshots are off. A lost store is replaced by an empty one with the current schema within 2 hours; families whose check was in progress start again | NFR3.10; reliability-design section 9 |
| Region failover | None. One region; an empty store within 2 hours instead | NFR3.10; cost |

## Infrastructure Services

| Service | Role | Configuration | Notes |
|---|---|---|---|
| Processing record store | Database | The `case_processing` schema on document-intake's server; see "Processing record store settings" | Q2 A. A must-have hosting row, already listed by document-intake |
| Worker host | Compute | See "Worker host settings" | Shared by every unit's scheduled jobs and the reader pool |
| Secret store | Secrets | Per environment: the `cp_operations` credential (readable by the app and the worker), the `cp_job` credential (worker only), `cp_migrate` (migration step only) | NFR7.9 |
| Connection pooler | Pooling | Only if the host runs short-lived app instances: transaction mode. The session lock (`pg_advisory_xact_lock`) is held inside one transaction, so it works behind it. The worker connects directly | security-design section 3 |
| Logging service | Logs and metrics | The same service as the other units: closed-list events at info level and above, kept 30 days; the metrics of monitoring-design | Product chosen with hosting |
| Alerting | Notifications | The alerts and rules of monitoring-design page the builder as a phone push; the founder gets the weekly summary | If the free plan has no absence, percentile or count rules, that is the paid part |
| External probe | Synthetic check | The shared probe's one-page synthetic upload, followed through to the first look | reliability-design section 1; no new probe |
| Dashboard | One dashboard | The panels of monitoring-design | Free tier preferred |
| Queue, cache, scheduler, CDN | Not provisioned | The queue is the `processing_job` table; every answer is `no-store`; scheduled jobs run on the worker's own 60 s tick with the run lock in the store | TS-2; `team.md` Code Style |

### Processing record store settings (Q2 A)

| Setting | Value | Requirement |
|---|---|---|
| Server | document-intake's PostgreSQL-compatible server (major version 15 or later), one per environment. The `case_processing` schema sits next to `document_intake`; neither unit's roles have any right on the other's schema, and `PUBLIC` has none on either | Q2 A; NFR7.2 |
| Backups and history | Off for the whole server, as document-intake already requires: no scheduled backup, no point-in-time history, no snapshot, no copy to another region. A live replica for availability is allowed | NFR3.10 |
| Statement and parameter logging | Off. Connection logging is allowed | NFR8.1 |
| Isolation | READ COMMITTED. The claim uses `FOR UPDATE SKIP LOCKED`; session changes are checked against `revision`; work and deletion are serialised by `pg_advisory_xact_lock` on the session (security-design section 3) | NFR14.3, NFR14.6, NFR7.6 |
| Encryption | At rest with the product's managed encryption; TLS 1.2 or later; plain connections refused | NFR7.1 |
| Roles | `cp_owner` owns every table, index and function, cannot sign in and is not a superuser. `cp_operations` and `cp_job` have only the column grants of security-design section 1, and select on the tables they read. `cp_migrate`'s login is a member of `cp_owner` and is the only login that can change structure | security-design section 1 |
| Per-role statement and lock timeout | 5 s each for `cp_operations` and `cp_job`; none for `cp_migrate` during the migration step | reliability-design section 9 |
| Idle-in-transaction timeout | 30 s for every role | Bounds a stuck connection |
| Per-role connection limit | `cp_job` 18 (6 a worker, up to three workers during an overlapping deploy); `cp_operations` 24 (4 a worker for up to three workers, plus 3 for each of up to 4 app processes, which counts both sets during an app deploy: two running and two starting); `cp_migrate` 2 | performance-design section 4 |
| Server connection limit | At least 100: document-intake's 34 and case-processing's 44, plus the product's reserved and administrative connections, with room. The server's size row in document-intake's settings is raised to match. Some free plans allow fewer direct connections; if the chosen plan does, either the app reaches the store through the product's transaction-mode pooler (the worker still connects directly) or the larger limit is the paid part, and the hosting decision says which (review R-10) | Ambiguity check; R-10 |
| Integrity objects | The indexes of performance-design section 2; the primary keys of `processing_rate_count (session_id, route_group)`, `processing_closed_session (session_id)`, `scheduled_job_run (name)`, `worker_heartbeat (worker_id)`. The heartbeat row also holds the worker's `release` tag, `startedAt` and `registeredAt` (set once every scheduled-job registration succeeded), so a deploy can tell the new worker apart (review R-02) | performance-design section 2 |
| Size and plan | The same free or lowest tier as document-intake if it meets the connection row; otherwise the paid part. A few megabytes added | scalability-design section 4; R-10 |

### Worker host settings

| Facet | Setting | Requirement |
|---|---|---|
| Lifetime | Always on; not scaled to zero; restarted by the host within 60 s of exiting or failing its health check | NFR3.2 |
| Stop grace | At least 60 s between the stop signal (`SIGTERM`) and a forced stop; 300 s preferred. The drain is 300 s, or the grace less 10 s if shorter, but never under 50 s: with the minimum 60 s of grace the drain is 50 s (review R-06) | NFR3.5; reliability-design section 5 |
| Deploys | Start-first, so two (or, at 10x, three) workers run for a short time (Q3 A) | NFR3.5 |
| Health check | If the host needs one: a port bound to the host's private health network only, answering healthy while the worker's last heartbeat write is under 90 s old. No data and no ID in the answer | NFR7.9 |
| Inbound network | None except that health check | NFR7.9 |
| Outbound network | The record store, the other units' stores and services the worker's jobs call, the secret store and the logging service, all over TLS | NFR7.1 |
| Memory and CPU | The worker process: at least 512 MB and 1 vCPU. bill-analysis's six reader processes: their own CPU and memory limit each, on the same host (bill-analysis hosting rows) | scalability-design section 1 |
| Disk, swap and dumps | No writes outside a memory-backed temporary folder; swap off or encrypted; core dumps off | NFR7.10; security-design section 7 |
| Environment | `NODE_ENV=production`, `APP_BUILD_PROFILE=launch`, `NEXT_TELEMETRY_DISABLED=1`, the configured worker count, the release tag (written to the worker's heartbeat row) and the secret store's references. No secret in the image or in plain environment values | NFR7.9; NFR21.1; R-02, R-03 |
| Clock | The host's clock synchronised (NTP). Every lease and run-lock time is the store's own `now()`, so a worker clock off by seconds does not break a lease | reliability-design sections 3 and 6 |

### Worker settings (TS-5)

Each is read from the contracts' configuration module and checked at start-up; a value outside its range stops the start.

| Setting | Value | Allowed range |
|---|---|---|
| `maxConcurrentJobs` | 2 | 1 to 4 |
| Configured worker count | 1 at pilot, 2 at 10x | 1 to 4 |
| Queue-age alert | 60 s | 30 to 300 s |
| Drain time | 300 s (the grace less 10 s, at least 50 s, without overlap) | 50 to 600 s |
| Lease, renewal, lease check | 45 s, 15 s, 30 s | fixed; lease at most 60 s (NFR3.3) |
| Run-lock lease, renewal, scheduler tick | 45 s, 15 s, 60 s | fixed |
| Heartbeat, live window | 30 s, 90 s | fixed |
| Time scale | 1 | 1 in every profile but `test`; the `test` profile may set 1/10 for the automatic checks. What it scales is listed under "Test time scale" below. Registration bounds (60 to 86,400 s) are checked on the unscaled interval |

### Test time scale (review R-01)

The `test` profile's time scale is applied in one place: the contracts' configuration module answers every duration below already multiplied by the factor, and both the worker and `JobRunner` read their durations only from it. Durations in SQL are passed as parameters (`make_interval(secs => $n)`), never written as literals, so the scaled values reach the store too. The automatic checks use 1/10.

| Duration | Real | At 1/10 | Scaled |
|---|---|---|---|
| Lease, renewal, self-stop without a renewal | 45 s, 15 s, 40 s | 4.5 s, 1.5 s, 4 s | Yes |
| Lease check, claim look | 30 s, 5 s | 3 s, 0.5 s | Yes |
| Run-lock lease, renewal, scheduler tick, due tolerance | 45 s, 15 s, 60 s, 5 s | 4.5 s, 1.5 s, 6 s, 0.5 s | Yes |
| Registered job intervals as used by the run lock | 60 s to 86,400 s | 6 s to 8,640 s | Yes; registration checks the unscaled value |
| Heartbeat, live window, gauges | 30 s, 90 s, 60 s | 3 s, 9 s, 6 s | Yes |
| Step limits, read budget, job limit | 60 s; 4 or 8 minutes; 15 minutes | 6 s; 24 or 48 s; 90 s | Yes |
| Drain, release-task limit | 300 s, 60 s | 30 s, 6 s | Yes |
| Store-call limit and retry backoffs | 5 s; 100, 200, 400 ms | 0.5 s; 10, 20, 40 ms | Yes |
| Test jitter on scheduler ticks | up to 3 s | up to 0.3 s | Yes |

At 1/10 the self-stop (4 s) still comes before the lease ends (4.5 s), and a local store call takes milliseconds, so the lease margins hold. The due tolerance (0.5 s) stays well under the shortest scaled interval (6 s), so a job is not due at every tick.

## Corrections to the NFR Design (Q1 A)

The NFR Design files are frozen, so these corrections are recorded here and applied by the Code Generation plan. Each has its test in cicd-pipeline.md, section 2.

| Point | Correction | Changes |
|---|---|---|
| R-13 | The NFR1.5 rule as built: each call to another unit is raced against a timer, the 15-minute limit counts from `startedAt`, late answers are dropped. This stage's `traceability.json` states it; the stale row of `nfr-design/traceability.json` is superseded | Traceability only |
| R-14 | On the release-marker path with `stopRequested` set, the lease check ends the job `cancelled` and cancels its held follow-up in one session step, with no `recordReadResults` or `releaseOriginal` call. Session deletion removes the originals (BR2.7, BR3.3, BR3.10) | The lease check's marker path |
| R-15 | The lease check does not do the record-and-release work itself (review R-12). It hands a job with the release marker to a release task, at most two at a time per worker, and goes on with its other checks, so one hung call never delays another job's resume (which stays within about 75 s). The task's worker renews the job's lease while the task runs; the task has a 60 s limit in all. On expiry it stops renewing, so the lease runs out within 45 s and a later check hands it to a new task. Once the job is past its 15-minute limit from `startedAt`, the check ends it with its recorded end (or `JOB_TIMEOUT`) without another release try, and logs the release failure; document-intake's session-end deletion and clean-up job remove the originals (W4 step 5) | The lease check; a release task |
| R-16 | A reader counts as free only when its call settles, including a call dropped at the end of a budget. A job's read budget starts when it is the earliest reading job and it can have every reader it needs: six, or its unread pages if fewer (review R-11). Pages it reads before then on spare readers are a head start. A dropped call can hold a reader for up to the adapter's retry window, so this can delay the next job's first look, but never costs it a page. Where bill-analysis's pool can recycle a reader whose call was dropped, the ReaderScheduler asks it to | The ReaderScheduler |

## Shared Infrastructure

| Shared Resource | Owner Unit | Consumer Units | Access Boundary |
|---|---|---|---|
| Record store server | document-intake | case-processing (its own schema) | Each unit's roles have rights only on its own schema; `PUBLIC` has none. The change note CN-CP7 amends document-intake's "no other unit's role" row (cicd-pipeline.md, section 8) |
| Worker process | case-processing | document-intake, rules-access, feedback-insights, test-set-quality, session-privacy, bill-analysis (reader pool) | Jobs register through `ScheduledJob`; each unit's code uses only its own credentials. One job runs on one worker at a time through `ScheduledJobRun` |
| `ScheduledJobRun` | case-processing | Every unit's scheduled jobs, through the contracts' `ScheduledRunLock` | Written only by `cp_job` in the worker's scheduler; other units never touch the table |
| Web app | family-ui | case-processing (routes and operations) | The app holds `cp_operations` only |
| Secret store, logging, alerting, probe, dashboard | Platform | Every unit | Per-unit secret names and per-identity read access; closed-list log fields only |

## What case-processing needs from the chosen host (hosting checklist)

| Need | Requirement on hosting (OQ2) | Requirements |
|---|---|---|
| Long-lived worker (must have) | Always on; restarted within 60 s; at least 60 s of stop grace (300 s preferred); start-first or rolling deploys, or a way for the release workflow to start a second worker before stopping the first; room for the worker and the six reader processes with per-process limits; swap off or encrypted; core dumps off; no inbound port except a private health check | NFR3.2, NFR3.5, NFR7.9, NFR7.10 |
| Record store (must have) | document-intake's no-backup server row, with room for a second schema and at least 100 connections; `FOR UPDATE SKIP LOCKED`, `pg_advisory_xact_lock` and column-level grants | Q2 A; NFR3.10, NFR7.2 |
| Secret store (must have) | Per-identity read access for the three credentials | NFR7.9 |
| Logging and alerting (must have) | Absence, percentile and count rules on logged events, and phone push to the builder. If the free plan cannot, the paid part is stated | NFR18.2, NFR18.3 |
| Usage reporting off | `NEXT_TELEMETRY_DISABLED=1` on the worker and the app | NFR21.1 |
| Release and post-deploy mechanism (must have) | One of the rules-access mechanisms: a release command run by the host inside its private network (preferred), or a CI job in the protected environment with a short-lived identity token and a network path opened for that job only (cicd-pipeline.md, section 5) | R-02 |
| Weekly report | A saved query with a scheduled report in the logging service; otherwise the builder sends the summary from the dashboard each Monday | NFR18.2; R-08 |
| Paid parts | Likely paid: the always-on worker (two at 10x; also recorded by bill-analysis) and, on some plans, the 100-connection server row and the alerting rules. The hosting decision states each | R-10; `team.md` |
| If no overlap is possible | The shorter drain applies (the grace less 10 s, at least 50 s), and the founder accepts the gap in writing at hosting: processing pauses for up to a minute per deploy and an idle session can be kept up to about 33 minutes | reliability-design section 5 |

A host that cannot provide the long-lived worker row cannot run any unit's scheduled jobs, and cannot run this unit.

## Changes and additions for the approval step

Listed for the founder; none is applied before the approval step.

- **Drain fallback** (review R-06): with only the minimum 60 s of grace the drain is 50 s, not the 60 s of NFR3.5 and reliability-design section 5.
- **Release task** (review R-12): the lease check hands release work to a release task, and a job whose release keeps failing past its 15-minute limit is ended without another try; document-intake's session-end deletion removes the originals.
- **R-16 budget start** (review R-11): the read budget starts when the job can have every reader it needs, not when "at least one reader is free" as Q1 A said.
- **Heartbeat fields** `release`, `startedAt` and `registeredAt` on `worker_heartbeat` (review R-02).
- **New events and alerts** (review R-05): the call-count gauges, the `jobKind` field and duration on job end events, and the queue-wait and follow-up alerts (monitoring-design).
- **Paid parts** named in the hosting checklist (review R-10).

## Assumptions & Open Questions

- The worker host, the record store product and the logging and alerting service are chosen with hosting (OQ2). [assumption]
- bill-analysis's reader pool sets its own per-process limits; this specification adds only the worker's own share. [assumption]
- The chosen store product lets two schemas on one server keep separate owners and role limits, as standard PostgreSQL does. [assumption]

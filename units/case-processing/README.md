# case-processing (U5)

Runs each session's processing job: it reads the pages, builds the bill model, runs the checks and
builds the findings and the report, in five steps, one job at a time per session, in arrival order.
It keeps only IDs, states, counts, times, step names, codes and version labels: never page content,
a line, an amount, a file name or a called unit's reason text (BR1.2). Design:
`aidlc/spaces/default/intents/261026-bill-audit-baseline/construction/case-processing/`.

Synthetic data only, in every environment and every test. No real bill, including a redacted one, is
ever placed in this repository, a fixture, CI, a developer machine or any environment.

## Build state

Groups 1 to 3 of the code generation plan (Bolt 31, Steps 1 to 44) are built. Group 1: the contract
additions, the pure model, the store port with its in-memory and PostgreSQL stores, the bootstrap,
the first migration and the roles, and the database job step in CI. Group 2: the C9 operations, the
job executor and its five steps, the reader scheduler, the release coordinator, the job events and
session milestones, the worker inside the app process, the container wiring and the three routes.
Since Step 26 the container wires this unit as C9 in place of the contracts stand-in; the stand-in
class `contracts/standins/caseProcessing.ts` stays only for the older tests that build it directly.
Group 3: the separate worker process (`npm run case-processing:worker`) with its claimer, lease
keeper, lease check and release tasks, the PostgreSQL run lock and heartbeat rows, the scheduled-job
scheduler, the gauges, the drain and the health check, and the multi-process database tests. Group
4 adds the call counts, the alert definitions, the release checks and the closing records.

| Part                                                                                        | Folder             |
| ------------------------------------------------------------------------------------------- | ------------------ |
| Configuration: process kinds, credentials, worker settings, the refusals                    | `config.ts`        |
| The clock and sleep the unit runs on (server only)                                          | `boundary.ts`      |
| Pure model: records, states, steps, merging starts, retry starts, limits, the progress view | `model/`           |
| Store port, the role grants, the in-memory store                                            | `store/`           |
| PostgreSQL store: pools, the two role clients, row mapping, the rate count, run lock, beats | `store/pg/`        |
| The migration plan                                                                          | `store/migrate.ts` |
| What the unit needs from the other units (contracts interfaces only)                        | `ports.ts`         |
| The C9 operations and the routes' rate count                                                | `operations/`      |
| The job executor, its five steps, the deadlines and the job end                             | `executor/`        |
| Sharing six readers between a worker's reading jobs                                         | `reading/`         |
| Releasing a job's originals once its reading ends; the release tasks of a lease check       | `release/`         |
| Closed-list log values, job events, session milestones                                      | `telemetry/`       |
| The worker: its core, the separate process's entry point, start-up, drain and health check  | `worker/`          |
| The composition point `createCaseProcessing`                                                | `index.ts`         |

## Operations (C9)

| Operation           | What it does                                                                                                                                                                        |
| ------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `startJob`          | Queues the first run, merges a change into the held job, or holds a follow-up; asks `pagesToProcess` first for a run from read; `JOB_RUNNING` only for a first start while one runs |
| `retryJob`          | A run from the latest failed or timed-out job's retry start (BR2.9); `NOT_FOUND`, `JOB_RUNNING`, or `VALIDATION_FAILED` "nothing to retry"                                          |
| `progress`          | The shown job (BR6.1) with `tooLong`; read-only, never activity, no other unit called                                                                                               |
| `isPreparing`       | True while a job is queued, running or held; read-only                                                                                                                              |
| `cancel`            | Queued and held jobs `cancelled`, `stopRequested` on the running one; answers at once                                                                                               |
| `deleteSessionData` | Closes the session, cancels, deletes every record and checks none is left                                                                                                           |
| `checkRate`         | The route boundary's count: 30 a minute for the two `POST` routes together, 60 for `GET /progress`                                                                                  |

Every operation checks its input with the strict schema, logs a failure by its code only and turns
an unexpected fault into `INTERNAL`.

## Routes (C1)

`contracts/standins/familyApi.ts` builds the three routes through the shared boundary
(`app/api/processing`, `app/api/processing/retry`, `app/api/progress` only re-export them):

| Route                        | Answers                                        | Notes                                     |
| ---------------------------- | ---------------------------------------------- | ----------------------------------------- |
| `POST /api/processing`       | 202 (empty), 401, 403, 409, 422, 429, 503      | Origin checked; rate-counted (`start`)    |
| `POST /api/processing/retry` | 202 (empty), 401, 403, 404, 409, 422, 429, 503 | Origin checked; rate-counted (`start`)    |
| `GET /api/progress`          | 200, 401, 403, 404, 429, 503                   | Never activity; rate-counted (`progress`) |

Every answer is `no-store`. CN-CP6: once `progress` no longer answers `NOT_FOUND`, the change routes
queue the follow-up themselves after the change is stored: `POST /uploads/{fileId}/complete` and
`POST /uploads/{fileId}/password` from read with that file; `DELETE /uploads/{fileId}`,
`PUT /case/bill-stage` and `PUT /uploads/{fileId}/type` from the bill model. A failed follow-up
answers its code (the change is kept); these calls are not rate-counted. `openapi/family-api.json`
is regenerated with `npm run openapi:generate` and checked with `npm run openapi:check`.

## The in-app worker

In the `test`, `skeleton` and `reader-test` profiles, `createCaseProcessing` given the other units
starts a worker in the app process (`worker/inAppWorker.ts`) on the in-memory store. It claims while
one of its `maxConcurrentJobs` slots is free, at once when a job is queued in its process or one of
its jobs ends, and otherwise every `claimLook` (5 s) on an unref'd timer. It runs the same executor
and reader scheduler as the separate worker, through the same `WorkerCore` (claimer, lease
keeper, lease check and release tasks), so its leases are renewed and its own lost jobs are taken
over. It is refused in `launch` (NFR7.7), where only the separate worker runs jobs. The scheduled
jobs of every unit are registered on the unit's `runner`; in `skeleton` the dev job driver
(`instrumentation.ts`) runs what is due, as before. Test hooks: `jobSettled(sessionId)` waits until
the session has nothing queued or running; `jobRules(sessionId)` answers the pinned label and
`rulesFallback` from the in-memory store.

Change notes built here: CN-CP1 (`runChecks` answers the run's `purpose`), CN-CP3 (each page to
process names its `source`, `pdf` or `image`), CN-CP5 (the case-processing log events and alerts),
CN-CP7 (the first migration makes the two data roles) and NFR8.4 in document-intake (a released
file's pages with no recorded result are offered for re-upload). The scheduled-job run lock
(`contracts/server/jobs/runLock.ts`) and the processing settings with the test time scale
(`contracts/server/config/processingConfig.ts`) are in the contracts unit.

CN-CP1 changed `units/bill-analysis/checks/runner.ts` (it returns the purpose it already stored;
no decision changed), so the check-logic digest moved from
`1b976e2e2e54ade1f9c75d0fd07b71c091e14aa9c1793ceba81c05c0f7b476ca` to
`1a503e4a59299074cc1f09187a15c9a98da21be6df63a25dd5e7b375fe382649`.

## The separate worker

`npm run case-processing:worker` runs `worker/main.ts` through `tsx` with the `react-server`
condition and the server-only hook, one long-running process from the same release as the app. The
app never imports it (ESLint), and it writes no temporary file.

- **Start-up** (`worker/startup.ts`, W11). It refuses to start, naming the variable only, when the
  profile is unknown, `NEXT_TELEMETRY_DISABLED` is not `1`, `NODE_ENV` is not `production` in
  `launch`, `CASE_PROCESSING_PROCESS` is not `worker`, either credential is missing, the migration
  credential is present, or a setting is out of range. It builds the two pools with verified TLS,
  takes the other units and their scheduled jobs as a `WorkerComposition`, registers every scheduled
  job (60 to 86,400 s, no repeated name) and its run-lock row, and only then writes `registered_at`.
  A failed registration raises `alert.case-processing.registration-failed`; every refusal exits 1,
  so the host restarts the worker. In the stand-in profiles the composition is the contracts
  container's (`contracts/standins/workerComposition.ts`, the worker's own in-memory copy of the
  other units); in `launch` it is refused until hosting decides the other units' stores (OQ2).
- **Running.** The claimer takes up to `maxConcurrentJobs` jobs; the lease keeper renews each lease
  every 15 s and stops a job whose renewal changed no row or that has gone 40 s without one; the
  lease check runs every 30 s and before each claim, one at a time, and resumes a lost job once,
  ends it `INTERRUPTED` on a second loss, ends a job asked to stop `cancelled`, and hands a job
  whose originals were being released to one of at most two release tasks (60 s limit each, Q2
  cut-off after 15 minutes and one try). The scheduler offers every registered job to the
  PostgreSQL run lock every 60 s, without waiting for an earlier tick. The heartbeat row is written
  every 30 s with the release tag; the queue and running gauges go out every 60 s, with the
  queue-age alert at most once per 5 minutes.
- **Drain** (`worker/drain.ts`). On `SIGTERM` (or `SIGINT`) the worker stops claiming and starting
  scheduled runs, keeps its leases, run-lock renewals, heartbeat, gauges and lease check, waits for
  running work for at most the drain time (`CASE_PROCESSING_DRAIN_SECONDS`, 300 s; set it to the
  host's grace less 10 s, at least 50 s, when that is shorter), deletes its heartbeat row and exits
  with code 0. A job still running at the end is resumed by another worker through the lease check.
- **Health check** (`worker/healthCheck.ts`). With `CASE_PROCESSING_HEALTH_PORT` set, `GET /health`
  on that port answers `200 healthy` while the last heartbeat write is under 90 s old and
  `503 unhealthy` otherwise, `no-store`, with no data or ID; any other path is 404. Bind it to the
  host's private network only.
- **Start-first deploys** (cicd-pipeline section 6). The new worker starts first; the deploy waits
  for its heartbeat row (the new release tag, `started_at` after the deploy began, `registered_at`
  set, `beat_at` under 90 s old) for at most 3 minutes, then sends the old worker `SIGTERM`, which
  drains and exits. If the row does not appear, the deploy fails and the old worker keeps running.
  Old and new workers claim from the same queue meanwhile, so every schema change is made in two
  steps over two releases. The waiting script comes in Group 4 (Step 49); nothing is deployed until
  hosting is decided.

## Process kinds

| Kind     | What runs                                                  | Credentials                          |
| -------- | ---------------------------------------------------------- | ------------------------------------ |
| `app`    | The three routes and the operations, in the Next.js server | `cp_operations` (3 connections)      |
| `worker` | The long-running worker process (`case-processing:worker`) | `cp_job` (6) and `cp_operations` (4) |

The migration step is not a process kind: it runs `npm run case-processing:migrate` once per deploy
under `cp_migrate`. The app never holds `cp_job` or `cp_migrate`; the worker never holds
`cp_migrate`. A process given a credential it must not hold refuses to start.

## Environment names

Every credential comes from the platform's secret store through the environment, never from a file
in the repository. No connection string is ever logged.

| Name                                      | Who reads it               | Value                                       |
| ----------------------------------------- | -------------------------- | ------------------------------------------- |
| `CASE_PROCESSING_PROCESS`                 | app, worker                | `app` or `worker`                           |
| `CASE_PROCESSING_OPERATIONS_DATABASE_URL` | app, worker                | `cp_operations`, with `sslmode=verify-full` |
| `CASE_PROCESSING_JOB_DATABASE_URL`        | worker only                | `cp_job`, with `sslmode=verify-full`        |
| `CASE_PROCESSING_MIGRATION_DATABASE_URL`  | the migration command only | `cp_migrate`                                |
| `CASE_PROCESSING_WORKER_COUNT`            | app, worker                | 1 (1 to 4)                                  |
| `CASE_PROCESSING_MAX_CONCURRENT_JOBS`     | worker                     | 2 (1 to 4)                                  |
| `CASE_PROCESSING_QUEUE_AGE_ALERT_SECONDS` | worker                     | 60 (30 to 300)                              |
| `CASE_PROCESSING_DRAIN_SECONDS`           | worker                     | 300 (50 to 600)                             |
| `CASE_PROCESSING_TIME_SCALE`              | app, worker                | 1; 0.1 only in the `test` profile           |
| `CASE_PROCESSING_RELEASE`                 | worker only                | the release tag for the heartbeat row       |
| `CASE_PROCESSING_HEALTH_PORT`             | worker only, optional      | a private port, 1024 to 65535               |
| `NEXT_TELEMETRY_DISABLED`                 | every process and command  | `1` (Next.js usage reporting off)           |

A setting outside its range refuses the start. The time scale multiplies every fixed duration
(leases, limits, budgets, timers, store backoffs); the rate-count window and the 24-hour closed
session marker are never scaled.

## Profiles

| `APP_BUILD_PROFILE` | Store      | Notes                                                     |
| ------------------- | ---------- | --------------------------------------------------------- |
| `test`              | in-memory  | unit tests; the database job uses PostgreSQL at scale 0.1 |
| `skeleton`          | in-memory  | dev and end-to-end checks                                 |
| `reader-test`       | in-memory  | the reader's own checks                                   |
| `launch`            | PostgreSQL | every environment once hosting is decided                 |

## Bootstrap and migration order

1. The platform administrator runs `infra/case-processing/bootstrap.sql` once per environment,
   under the server's administrative login. It makes the `case_processing` schema, `cp_owner` (no
   login, owner of the schema) and the `cp_migrate` login (a member of `cp_owner` through SET ROLE
   only, may create roles, connection limit 2), and revokes everything from `PUBLIC` on the schema.
   It is safe to run again.
2. The infrastructure code sets the `cp_migrate` password from the secret store.
3. The migration step runs `npm run case-processing:migrate` with
   `CASE_PROCESSING_MIGRATION_DATABASE_URL`. The shared runner (`contracts/server/store/migrate.ts`)
   applies `migrations/case-processing/` in order and records each file in
   `case_processing.cp_schema_migrations`; a file changed after it was applied is refused before
   anything runs. `0001_tables_roles_grants.sql` makes `cp_operations` (connection limit 24) and
   `cp_job` (18) as `cp_migrate`, with 5 s statement and lock timeouts and a 30 s
   idle-in-transaction timeout, then, as `cp_owner`, the six tables, the three indexes and the
   column grants of security-design section 1.
4. The infrastructure code sets the `cp_operations` and `cp_job` passwords from the secret store.
5. The app and the worker start with their own credentials.

`cp_migrate`'s connection limit is set by the bootstrap, not by a migration: a role that may create
roles still cannot change its own attributes.

## Tests

- Unit: `npx jest tests/unit/case-processing` (the shared store suite runs on the in-memory store;
  operations, executor, reading, release, telemetry, worker, routes and the scenario index).
- End to end: `npx playwright test tests/e2e/case-processing` (the production build, `skeleton`).
- Database: `npm run test:db:up`, then
  `npx jest --config jest.db.config.ts --runInBand tests/db/case-processing` (bootstrap and
  migrations, roles and grants, the shared store suite on PostgreSQL, claims, fencing, the session
  lock against deletion, the rate count, the store-size and concurrency checks; the run lock and
  heartbeat rows; and, with `CASE_PROCESSING_TIME_SCALE=0.1`, the multi-process tests:
  `processHarness.ts` runs the app side in the Jest process and forks each worker
  (`workerChild.ts`) as its own Node process with stub units over IPC, killed with `SIGKILL` or
  drained with `SIGTERM`), then `npm run test:db:down`. `lateWrites.test.ts` checks that the other
  units refuse late writes from another process (NFR7.8); its `KNOWN GAP` tests are `it.failing`
  until those units share a deletion mark (Q9). The database tests skip with a reason locally
  without the throwaway server and fail in CI.
- Architecture: `npx jest tests/unit/case-processing/architecture` runs ESLint on the fixtures in
  `tests/fixtures/lint/case-processing/`.

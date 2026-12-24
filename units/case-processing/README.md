# case-processing (U5)

Runs each session's processing job: it reads the pages, builds the bill model, runs the checks and
builds the findings and the report, in five steps, one job at a time per session, in arrival order.
It keeps only IDs, states, counts, times, step names, codes and version labels: never page content,
a line, an amount, a file name or a called unit's reason text (BR1.2). Design:
`aidlc/spaces/default/intents/261026-bill-audit-baseline/construction/case-processing/`.

Synthetic data only, in every environment and every test. No real bill, including a redacted one, is
ever placed in this repository, a fixture, CI, a developer machine or any environment.

## Build state

Group 1 of the code generation plan (Bolt 31, Steps 1 to 18) is built: the contract additions, the
pure model, the store port with its in-memory and PostgreSQL stores, the bootstrap, the first
migration and the roles, and the database job step in CI. The operations (C9), the job executor,
the routes and the worker come with Groups 2 and 3; until Step 26 the contracts stand-in
`contracts/standins/caseProcessing.ts` stays the container's C9.

| Part                                                                                        | Folder             |
| ------------------------------------------------------------------------------------------- | ------------------ |
| Configuration: process kinds, credentials, worker settings, the refusals                    | `config.ts`        |
| The clock and sleep the unit runs on (server only)                                          | `boundary.ts`      |
| Pure model: records, states, steps, merging starts, retry starts, limits, the progress view | `model/`           |
| Store port, the role grants, the in-memory store                                            | `store/`           |
| PostgreSQL store: pools, the two role clients, row mapping, the rate count                  | `store/pg/`        |
| The migration plan                                                                          | `store/migrate.ts` |
| Closed-list log values (`reasonCode`, `billKind`, `jobKind`, `fromStep`)                    | `telemetry/`       |
| The Group 1 composition point `createCaseProcessing`                                        | `index.ts`         |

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

## Process kinds

| Kind     | What runs                                                  | Credentials                          |
| -------- | ---------------------------------------------------------- | ------------------------------------ |
| `app`    | The three routes and the operations, in the Next.js server | `cp_operations` (3 connections)      |
| `worker` | The long-running worker process (Group 3)                  | `cp_job` (6) and `cp_operations` (4) |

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

- Unit: `npx jest tests/unit/case-processing` (the shared store suite runs on the in-memory store).
- Database: `npm run test:db:up`, then
  `npx jest --config jest.db.config.ts --runInBand tests/db/case-processing` (bootstrap and
  migrations, roles and grants, the shared store suite on PostgreSQL, claims, fencing, the session
  lock against deletion, the rate count, the store-size and concurrency checks), then
  `npm run test:db:down`. The database tests skip with a reason locally without the throwaway
  server and fail in CI.

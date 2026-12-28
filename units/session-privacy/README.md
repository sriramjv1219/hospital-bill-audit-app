# session-privacy (U2)

Owns the family's session from its first request to the confirmed deletion of everything it held:
the session record and its cookie, the privacy notice and consent, the patient declarations, the
idle and ceiling limits, and the ending that asks every unit to delete its rows for the session. It
keeps only IDs, states, times, counts, version labels and codes: never a declaration's answer, a
cookie value, a storage answer or a bill. Design:
`aidlc/spaces/default/intents/261026-bill-audit-baseline/construction/session-privacy/`.

Synthetic data only, in every environment and every test. No real bill, including a redacted one, is
ever placed in this repository, a fixture, CI, a developer machine or any environment.

## Build state

Group 1 of the code generation plan (Steps 1 to 16) is built: the unit skeleton and its import
rules, the contract additions (CN-SP1 to CN-SP7, CN-SP10 to CN-SP13, CN-SP15), the request deadline
and the route-boundary additions (`deadlineMs`, `resolvePurpose`, `onOutcome`), the R-02
`after()` guard, the settings, the pure model, the store port with its in-memory and PostgreSQL
stores, the bootstrap, the first migration and the roles, the shared PostgreSQL
`GuardedSessionStore` with the owner-schema template and feedback-insights' first owner migration,
the database tests and the database job step in CI.

Group 2 (Steps 17 to 32) is built: the C7 operations (`service/`), the ending runner, the end
requests and the owner wait (`ending/`), the facade and the container wiring, the routes, the
skeleton screens, the cross-unit additions (case-processing `preparationStatus`, document-intake
`checkChunk`, feedback-insights' owner-schema store and its closed-marker check) and their tests.
The container now wires this unit as C7 (`contracts/standins/container.ts`): the in-memory session
store in `test`, `skeleton` and `reader-test`; `launch` refuses it.

Group 3 (Steps 33 to 42) is built: the idle sweep (`sweep/`), registered as C7's `idleSweep` in
the container's scheduled jobs and in the worker; the worker composition
(`sweep/workerParts.ts`); the two operator commands; the two-process harness and its tests; the
late-write test; the pooler pass; and the architecture checks.

Group 4 (Steps 43 to 57) is built: the counters, gauges and start-surge alert of each sweep run
(`sweep/counters.ts`), the alert definitions (`monitoring/alerts/session-privacy.yml`), the
configuration check, the deploy gate and its CI step, the nightly real-timing job, the post-deploy
check, the release gate, the speed and capacity tests, the marker test, the restore drill, and the
removal of the contracts stand-ins (`contracts/standins/sessionPrivacy.ts`, `sessionLiveness.ts`,
`betaConsentLookup.ts`, and `session-privacy` in `contracts/server/registry/standIns.ts`); their
tests now run against this unit (`tests/unit/session-privacy/contracts/c7Behaviour.test.ts`).

| Part                                                                                           | Folder              |
| ---------------------------------------------------------------------------------------------- | ------------------- |
| Configuration: process kinds, the database URLs, beta switch, time scale, the refusals         | `config.ts`         |
| The clock and sleep the unit runs on (server only)                                             | `boundary.ts`       |
| Durations, waits, counts and idle limits, scaled by the test time scale                        | `settings.ts`       |
| Pure model: gates, declarations, idle and ceiling, back-off, the ending steps                  | `model/`            |
| Store port with its row types, the in-memory store                                             | `store/`            |
| PostgreSQL store: the pools, the deadline transaction, the app and worker clients, the queries | `store/pg/`         |
| The migration plan                                                                             | `store/migrate.ts`  |
| The C7 operations, the idle check, the lookups and the route counts                            | `service/`          |
| The ending runner, the end requests and the owner wait                                         | `ending/`           |
| The store a process uses, by profile (Q3 A)                                                    | `store/storeFor.ts` |
| The idle sweep: marking, ending slots, housekeeping, the worker composition                    | `sweep/`            |
| The composition point `createSessionPrivacy`                                                   | `index.ts`          |

Shared contracts code added for this unit (used by other units too):

| Part                                                                         | File                                              |
| ---------------------------------------------------------------------------- | ------------------------------------------------- |
| The request deadline (`after`, `msLeft`, `expired`, `capped`, `run`, `race`) | `contracts/server/deadline.ts`                    |
| The R-02 `after()` setting                                                   | `contracts/server/config/afterResponseMode.ts`    |
| `afterResponse`, `afterOrInline`, `afterOrDetach`                            | `contracts/server/routes/afterResponse.ts`        |
| The deadline transaction wrapper for PostgreSQL (R-05, R-17)                 | `contracts/server/store/pgTransaction.ts`         |
| The PostgreSQL `GuardedSessionStore` for owner schemas                       | `contracts/server/store/pgGuardedSessionStore.ts` |
| The owner-schema template (roles, tables, `remove_expired()`)                | `contracts/server/store/ownerSchemaTemplate.ts`   |

## The operations (C7)

Each operation checks its input against its strict schema, runs through the store port with the
request's deadline when one is given, and logs a failure by its code only. Every family write is
one conditional write on the session's `revision`, decided again at most 3 times, then
`STORE_UNAVAILABLE` (`writeWithRedecide`).

| Operation                                                     | What it does                                                                                                                                                                                         |
| ------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `startSession`                                                | Keeps a live cookie session (no activity); an over-idle one gets the ENDING write only and a new session; `probe` is marked, not counted; `replaceExisting` ends the old one as discarded first      |
| `resolveSession`                                              | Gates, `answersLocked`, `patientDeceased`; ENDING is `SESSION_INVALID` unless the purpose is `discard` or `finish`; at 30:00 the ENDING write, then `SESSION_INVALID`; never live on a store failure |
| `recordConsent`, `recordDeclaration`, `recordBetaConsent`     | Version IDs checked against the catalogue's lookup (injected as `isKnownText`); `ANSWERS_LOCKED` after the lock; the beta only with the switch on                                                    |
| `lockAnswers`                                                 | Every gate checked and `answersLockedAt` set in one write; safe to repeat                                                                                                                            |
| `touchActivity`, `idleStatus`                                 | Activity clears the warning and the skip mark; the status records the first warning time without touching activity                                                                                   |
| `recordStorageConsent`                                        | Only once case-processing's `progress` answers `reportReady`                                                                                                                                         |
| `endSession`, `discardEverything`                             | The end requests below; both take an optional request deadline                                                                                                                                       |
| `isLive`, `betaConsentFor` (for document-intake, W16 and W17) | `isLive` is always a success: `unavailable` on any doubt                                                                                                                                             |

The text catalogue is never imported here (the unit's import rule): the container injects
`isKnownTextVersion` from `text/catalogue.ts`, and the unit records only the IDs.

## The end routes

`DELETE /api/session` (Discard), `POST /api/session/finish` ("I'm done") and `POST /api/session`
with `replaceExisting` ("Start a new check") run under a 10 s request deadline:

1. one conditional write: the ENDING write of an ACTIVE session, taking the free claim in the same
   write, or for a Discard on an ENDING session the BR7.1 override (reason `discarded`,
   `discardRequestedAt`). Not committed by the deadline (7 s for "Start a new check"): 503 and
   nothing changed. When a consented-record attempt may be in flight, feedback-insights is asked to
   delete at once, so its closed marker refuses that attempt's write;
2. the claim, only when it is free or expired; with it the ending runs (cancel, the consented
   record, every owner in parallel, the own entries); without it the request waits for the holder,
   re-reading every 500 ms and making no attempt;
3. the answer by 9.5 s (7 s for "Start a new check"): `{ "deleted": true }` only when every owner
   confirmed. `false` raises `alert.session-privacy.deletion-pending`. A session row found gone
   means the ending finished: `true`, with no alert (R-15).

The end routes and the five other state-changing routes share the call limit: 60 a minute per
session. `POST /consent`, `/declaration`, `/beta-consent`, `/storage-consent` and
`/session/keep-alive` answer `429 RATE_LIMITED` from the 61st call; Discard and "I'm done" count
but are never refused. Every one of the nine route operations adds to `session_call_count` through
the boundary's outcome hook, `failed` for `INTERNAL` and `STORE_UNAVAILABLE`.

**The chunk route** (`PATCH /api/uploads/{fileId}`), while the answers are unlocked, runs
document-intake's `checkChunk`, then `lockAnswers`, and only then `appendChunk`; once locked, only
`appendChunk`. The complete and password routes need gate level `upload` (answers locked).

### Attempts after the answer (R-02)

An attempt that started before the answer runs to its own limit after it, and the claim is released
in the write that records the last of them:

- `available`: the unfinished run is handed to Next.js `after()`, so the host keeps it alive;
- `unavailable`: `after()` is never called; the run is started and not awaited. If the host stops
  the process first, the claim expires after 2 minutes and the idle sweep continues the work.

## The idle sweep (W10, W14)

`session-idle-sweep` runs every 60 s under case-processing's run lock, one run at a time across
workers, within the sweep budget (55 s, 5.5 s at the 1/10 test scale). Each run has three parts, in
this order, all sharing the run's deadline:

1. **Marking** (`sweep/marking.ts`; BR5.5, BR5.6, R-10). Up to 200 ACTIVE sessions idle for 30:00
   or more, the ones never skipped first, across 10 lanes. A session past the 2-hour ceiling is due
   without asking. Otherwise case-processing's `preparationStatus` is asked (capped at 2 s and the
   deadline): `paused` or `unknown` skips the session and stamps `idle_skipped_at`, so the next run
   reaches the others; anything else marks it ENDING (`reason: idle`, no claim) and logs
   `session.ending`.
2. **Ending slots** (`sweep/slots.ts`; BR5.7, NFR Design R-01, R-15, R-16). 10 slots, 5 of them
   reserved for sessions never attempted, each claiming with `SKIP LOCKED`, the 5 s due tolerance and
   the run's own worked set, so a run visits a session at most once. A slot runs the ending runner
   with `startBy` = the earlier of its start plus the per-session budget and the run start plus 45 s,
   and `limitBy` = the earlier of its start plus the per-session budget and the run start plus 55 s.
   At least 30 starts fit a run; claims are always released.
3. **Housekeeping** (`sweep/housekeeping.ts`; BR6.6, BR6.7). Each owner schema's
   `remove_expired()` once (`OWNER_SCHEMAS`: `session_feedback_insights`); the
   `preparation-unknown` alert when marking skipped sessions as `unknown`; the `ending-stuck` alert
   when a session has been ENDING for an hour or more; then the counters (below), which run even
   when the session count failed.

A worker stop signal aborts the run between steps and before each sleep (the job runner aborts only
on a lost run lock). A failing store answers the run with its code and logs no session ID.

**Where it runs.** In `test`, `skeleton` and `reader-test` the container registers it on the
in-memory store with no owner schema. In the worker, `createWorkerSessionPrivacy` builds the worker
pool (`session_privacy_worker`), the PostgreSQL store and one `remove_expired()` caller per owner
schema; it refuses the app process. `launch` wiring comes with the hosting composition (OQ2).

**Settings** (`settings.ts`, scaled by `CASE_PROCESSING_TIME_SCALE` except the idle limits):

| Setting                       | At scale 1                  | At 0.1                |
| ----------------------------- | --------------------------- | --------------------- |
| Interval                      | 60 s                        | 60 s (the job runner) |
| Run budget                    | 55 s                        | 5.5 s                 |
| Start window                  | 45 s                        | 4.5 s                 |
| Per-session budget            | 15 s                        | 1.5 s                 |
| Claim                         | 2 min                       | 12 s                  |
| Back-off after a failed owner | 1, 2, 4, 8, 16 s, then 60 s | one tenth             |
| Due tolerance                 | 5 s                         | 0.5 s                 |
| Idle, idle warning, ceiling   | 1,800 s, 1,500 s, 7,200 s   | never scaled          |
| Marking batch, lanes, slots   | 200, 10, 10 (5 reserved)    | the same              |

### Counters, gauges and alerts (Step 43; observability-design sections 2 to 7)

`sweep/counters.ts`, at the end of each run, with no session ID in any line:

- `session-privacy.calls` once per finished minute, `{ count, failed }`, from the route boundary's
  outcome hook (a call the boundary refuses itself is counted once; a resolve `STORE_UNAVAILABLE`
  counts as failed);
- the start surge: more than 300 session starts in the last 10 minutes raises
  `alert.session-privacy.start-surge` (at most once in 10 minutes); start rows older than 15 minutes
  are removed;
- the gauges `session-privacy.active` (probe sessions left out), `session-privacy.ending` (`count`,
  and `durationMs` = the age of the oldest ending never yet attempted), `session-privacy.ending-over-1h`
  and `session-privacy.expired-rows` (`count`, `failed`).

The alert rules are in `monitoring/alerts/session-privacy.yml` (rules a to l), checked with
`npx tsx scripts/session-privacy/check-alerts.ts`. The session server's connection count is read
from the server product's own view (`pg_stat_activity` or the host's dashboard), not from this
unit's logs (R-10).

## Operator commands (W14 step 4; BR6.8; Infrastructure Design R-09)

Both run on the worker host with `SESSION_PRIVACY_WORKER_DATABASE_URL` only (process kind
`operator`); the app and every other credential are refused, and both write one
`session.operator-command` log line with counts only.

| Command                                                    | Does                                                                                                                     |
| ---------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| `npm run session-privacy:stuck-endings -- --count-only`    | Prints how many sessions have been ENDING for an hour or more                                                            |
| `npm run session-privacy:stuck-endings`                    | Lists them, oldest first (ID, since, reason, unconfirmed owners, cancel and record steps, owner attempts); terminal only |
| `npm run session-privacy:continue-endings -- <session-id>` | Continues one ENDING session now, within the per-session budget; refuses an ACTIVE one                                   |
| `npm run session-privacy:continue-endings -- --all`        | Continues every due ENDING session once, as a sweep's slots would                                                        |

**The terminal rule.** The listing prints session IDs, so it runs by hand only, at a terminal: without
one it refuses (exit 2) and reads nothing. Scripts, alerts and CI use `--count-only`. Neither command
ever prints a cookie, a credential or another unit's reason text. `continue-endings` waits rather than
racing: a session held by another claim or not yet due by its back-off is reported and left. Until
hosting is decided, `continue-endings` refuses `launch`.

## The pooler (R-17; NFR14.7)

The stores use unnamed statements only and no session-scoped feature (no session `SET`, session
advisory lock, `LISTEN`/`NOTIFY`, temporary table, `PREPARE` or `WITH HOLD` cursor), so they work
through a transaction-mode pooler. ESLint refuses a `name` on a `pg` query in this unit and in
`contracts/server/store/`. The pooler pass runs the stores' database suites again through a
throwaway PgBouncer 1.24.1 (`edoburu/pgbouncer`, pinned by digest in `scripts/session-privacy/test-pooler.mjs`)
in transaction mode with `max_prepared_statements = 0`, each role signing in with its own password
(`auth_query` as the throwaway administrator); a statement guard fails any named statement or
session-scoped feature before it reaches the server.

## Processes, profiles and environment

**Process kinds.** `readSessionPrivacyConfig(env, profile, kind)` is told its kind by the entry
point; it is never read from the environment:

- `app`: the Next.js app; holds `SESSION_PRIVACY_APP_DATABASE_URL`, refuses the worker, migration
  and check credentials;
- `worker`: the long-lived sweep process; holds `SESSION_PRIVACY_WORKER_DATABASE_URL`,
  refuses the app, migration and check credentials;
- `operator`: the operator commands; hold the worker credential, refuse the others.

The migration step and the configuration check read only their own credential and refuse every
other session-privacy credential. A refusal names the variable, never its value.

**Profiles** (`APP_BUILD_PROFILE`): `test`, `skeleton` and `reader-test` use the in-memory session
store and the in-memory `GuardedSessionStore`; `launch` refuses to start without the process's own
database credential, so the in-memory stores never run there.

**Environment names**, all read in `config.ts` (or the contracts setting for R-02) and nowhere else:

| Variable                                      | Values                                                                                                  |
| --------------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| `SESSION_PRIVACY_APP_DATABASE_URL`            | The app login's URL (see Credentials)                                                                   |
| `SESSION_PRIVACY_WORKER_DATABASE_URL`         | The worker login's URL                                                                                  |
| `SESSION_PRIVACY_MIGRATION_DATABASE_URL`      | The migration login's URL                                                                               |
| `SESSION_PRIVACY_CHECK_DATABASE_URL`          | The configuration-check login's URL                                                                     |
| `SESSION_PRIVACY_CHECK_REPLICA_DATABASE_URLS` | The configuration check only, `launch`: comma list of each replica's check URL, to read its apply delay |
| `SESSION_PRIVACY_AFTER_RESPONSE`              | `available` (default) or `unavailable` (R-02, below)                                                    |
| `SESSION_PRIVACY_BETA_ENABLED`                | `true` only in `test`; fixed off elsewhere, so `true` is refused                                        |
| `CASE_PROCESSING_TIME_SCALE`                  | `1`, or `0.1` in `test` only; shared with case-processing                                               |

**Usage reporting.** `NEXT_TELEMETRY_DISABLED=1` is set on every developer machine, build server and
host; no usage-reporting package may be imported (ESLint refuses it).

## The `after()` setting (R-02)

`SESSION_PRIVACY_AFTER_RESPONSE` is read once per process and is either `available` (the default)
or `unavailable`; any other value stops the start.

- `available`: the host runs `after()` callbacks to their end after the response. The route
  boundary records each route's outcome after the response, capped at 200 ms and at the time left
  on the request deadline.
- `unavailable`: no code calls `after()`, because Next.js's `after()` throws on a host without
  `waitUntil`. The same work runs inline before the response, under the same cap.

**The hosting decision must set this value.** A host whose runtime provides `waitUntil` for route
handlers sets `available`; any other host sets `unavailable`. Hosting is not decided (Vercel is a
working assumption only), so nothing is deployed until it is, and the deployment record states the
value chosen.

## The store server

One PostgreSQL server holds the `session_privacy` schema and the owner schemas
(`session_<owner>`, first `session_feedback_insights`). Every statement is an unnamed statement with
bound parameters; durations are passed as parameters; no session-scoped feature is used (no session
`SET`, session advisory lock, `LISTEN`/`NOTIFY` or temporary table), so the stores work through a
transaction-mode pooler (R-17).

### Schema

| Table                  | Holds                                                                                 |
| ---------------------- | ------------------------------------------------------------------------------------- |
| `session`              | One row per session: state, revision, gates, times, the ending's claim and progress   |
| `owner_attempt`        | Per ending, per owner unit: attempts, confirmation and alert flags                    |
| `consent_record`       | The consent given: the notice and wording version IDs and the time (never the cookie) |
| `patient_declaration`  | The declaration's verdict fields (no free text)                                       |
| `session_rate_count`   | Per session, per minute: the route call count (cascades with the session)             |
| `session_call_count`   | Per minute: calls, for the `session-privacy.calls` gauge                              |
| `session_start_count`  | Per minute: session starts, for the start-surge alert                                 |
| `alert_state`          | When each alert last fired                                                            |
| `sp_schema_migrations` | The applied migrations                                                                |

The four per-session tables (`owner_attempt`, `consent_record`, `patient_declaration`,
`session_rate_count`) have a `CASCADE` foreign key to `session`, so a session's deletion removes
their rows in the same statement. Four partial indexes serve the idle scan and the ending queue.

### Roles

| Role                                | Kind     | Made by         | Connection limit | Limits                             | Rights                                                           |
| ----------------------------------- | -------- | --------------- | ---------------- | ---------------------------------- | ---------------------------------------------------------------- |
| `session_privacy_migrate`           | login    | bootstrap       | 2                | idle in transaction 30 s           | Owns the schema and its tables; may create roles                 |
| `session_privacy_app`               | login    | migration 0001  | 20               | statement 5 s, lock 2 s, idle 10 s | The family requests' rows (security-design section 2)            |
| `session_privacy_worker`            | login    | migration 0001  | 38               | statement 5 s, lock 2 s, idle 10 s | The sweep's rows, `alert_state`, each owner's `remove_expired()` |
| `session_privacy_check`             | login    | bootstrap       | 2                | statement 5 s                      | `pg_read_all_settings`, `pg_monitor`; no table right             |
| `session_feedback_insights_owner`   | no login | bootstrap       | none             |                                    | Owns the owner schema, its tables and `remove_expired()`         |
| `session_feedback_insights_migrate` | login    | bootstrap       | 2                | idle in transaction 30 s           | `SET ROLE` to the owner role only (no inherit); may create roles |
| `session_feedback_insights_app`     | login    | owner migration | 8                | statement 5 s, lock 2 s, idle 10 s | The owner's guarded rows                                         |
| `session_feedback_insights_worker`  | login    | owner migration | 17               | statement 5 s, lock 2 s, idle 10 s | The owner's guarded rows                                         |

`remove_expired()` is `SECURITY DEFINER`, takes no argument, removes at most 1,000 expired rows and
answers only a count; only `session_privacy_worker` may run it. `PUBLIC` has no right on any schema,
and `CREATE` on `public` is revoked.

### Bootstrap and grant order

1. **Bootstrap**, once per environment, by the platform administrator:
   `infra/session-privacy/bootstrap.sql`. It makes the schemas, the migration logins, the owner
   roles and the check login, and sets the connection limits (a role that may create roles cannot
   change its own attributes). Every statement is safe to run again.
2. **session-privacy's migrations**, under `session_privacy_migrate`:
   `SESSION_PRIVACY_MIGRATION_DATABASE_URL=... npm run session-privacy:migrate`. Migration 0001
   makes `session_privacy_app` and `session_privacy_worker`, the tables and the grants.
3. **Each owner's migrations**, under that owner's migration login, after step 2, because the owner
   migration grants `remove_expired()` to `session_privacy_worker`, which step 2 creates. For
   feedback-insights: `migrations/session-feedback-insights/`. The owner migration needs
   `CREATEROLE` to make its `_app` and `_worker` logins and fails without it (R-04; the migration
   test shows both).

The owner migrations are generated from the template; regenerate or check them with
`npx tsx --conditions=react-server --import ./scripts/lib/server-only-hook.mjs scripts/session-privacy/owner-migration.ts [--check]`.

### Credentials (R-04)

No login gets a password in any file. Once hosting is decided, the infrastructure code sets each
login's credential from the platform's secret store, and the processes read their connection URLs
from the environment only:

| Variable                                 | Login                     | Read by                 |
| ---------------------------------------- | ------------------------- | ----------------------- |
| `SESSION_PRIVACY_APP_DATABASE_URL`       | `session_privacy_app`     | the app process         |
| `SESSION_PRIVACY_WORKER_DATABASE_URL`    | `session_privacy_worker`  | the worker process      |
| `SESSION_PRIVACY_MIGRATION_DATABASE_URL` | `session_privacy_migrate` | the migration step      |
| `SESSION_PRIVACY_CHECK_DATABASE_URL`     | `session_privacy_check`   | the configuration check |

Connections require `sslmode=verify-full`; only the test harness allows a plain connection. In tests,
the database harness sets a password made in the run for each login it signs in as.

### Server settings (R-03, R-08, R-11)

The server must run with these settings; the configuration check (below) refuses a server that
does not, and the throwaway test server (`npm run test:db:up`, `scripts/rules-access/test-db.mjs`)
starts with them:

| Setting                       | Value   | Why                                                                |
| ----------------------------- | ------- | ------------------------------------------------------------------ |
| `max_connections`             | 250     | The minimum (R-08); see below                                      |
| `log_statement`               | `none`  | No statement text, so no session ID, in the server's log (NFR8.3)  |
| `log_min_duration_statement`  | -1      | No slow-statement logging with parameters                          |
| `log_duration`                | `off`   |                                                                    |
| `log_error_verbosity`         | `terse` | No `DETAIL` lines, which carry key values on a duplicate-key error |
| `log_min_error_statement`     | `panic` | No statement text logged with an error                             |
| `log_lock_waits`              | `off`   |                                                                    |
| `log_min_duration_sample`     | -1      | No sampled statement logging (R-11)                                |
| `log_transaction_sample_rate` | 0       | No sampled transaction logging (R-11)                              |

No role may override a logging setting (`ALTER ROLE … SET log_statement` and the like); the
configuration check reads the per-role settings too.

**Connection minimum: 250 (R-08).** The units sharing the server need about 166 connections at their
limits, plus about 10 reserved; two more owner schemas (bill-analysis and findings-report, 27 each)
bring that to about 230, and 250 leaves headroom. This unit moves only feedback-insights to an owner
schema; each later move re-checks the total.

## Release checks (Steps 47 to 51; cicd-pipeline sections 2 to 6; R-01, R-05, R-07, R-09)

Nothing is deployed until hosting is decided. Every script below runs today only against the
throwaway PostgreSQL in tests and in CI.

- **Configuration check** (`scripts/session-privacy/config-check.ts`,
  `--profile ci|launch --phase pre-migration|post-migration`), under `session_privacy_check` only.
  Before the migrations it reads the server settings above, the per-role and per-database
  overrides, `max_connections`, query-capture extensions, replication slots and publications, and
  in `launch` TLS (`sslmode=verify-full` required, plain connections refused) and each replica's
  apply delay (`SESSION_PRIVACY_CHECK_REPLICA_DATABASE_URLS`). After them it also checks every role
  attribute, connection limit, timeout and the 79 listed grants: an extra grant is a note (a
  rollback leaves them), a missing one fails, and any right for `PUBLIC` or beyond `remove_expired()`
  for the worker on an owner schema fails. It prints names and values only.
- **Deploy gate** (`scripts/session-privacy/deploy-gate.ts`): the pre-migration check, the shared
  migration step (document-intake, case-processing, `migrations/session-privacy/`, each owner
  schema), then the post-migration check; each step gets only its own credential, and a failed
  pre-check never migrates. In CI, `scripts/session-privacy/ci-config-check.ts` runs it with
  `--profile ci` over session-privacy's sequences on a database of its own, in the `database` job.
- **Nightly** (`.github/workflows/case-processing-nightly.yml`, job "session-privacy endings at real
  timings"): the two-process and marker tests at scale 1 on `main`; a failure opens or comments on
  one issue (`scripts/session-privacy/nightly-issue.mjs`).
- **Post-deploy check** (`scripts/session-privacy/post-deploy-check.ts`): foreign Origin refused,
  the eight cookie-less routes 401, the probe session (cookie attributes, ended with `deleted: true`),
  the sweep and its gauges within 2 minutes, the configuration, and `stuck-endings --count-only`.
  Its inputs are wired by the host once hosting is decided.
- **Release gate** (`scripts/session-privacy/release-gate.ts`): a release touching the R-07 paths
  needs a green nightly on the release commit or a later one, the timing evidence, the hand
  checklist, the restore drill within a year and the hosting decision.

## Restore drill (Step 54; NFR3.3; infrastructure-specification "Restore runbook")

`scripts/session-privacy/restore-drill.ts` runs on a test environment only (it refuses unless
`SESSION_PRIVACY_RESTORE_DRILL=test-environment`). With synthetic sessions live and ENDING it drops
`session_privacy` and every owner schema, runs the bootstrap and the deploy gate (both checks and
the migrations), times it against 2 hours, and checks that a probe session starts and ends, that
the lost sessions' old cookies answer 401 and that feedback-insights keeps no row of them. It prints
counts and times only. `tests/db/session-privacy/restoreDrill.test.ts` runs it on the throwaway
server.

**Yearly drill checklist** (on a test environment, synthetic sessions only; record the date for the
release gate):

1. Start synthetic sessions: some ACTIVE, some ENDING, one with a feedback-insights answer.
2. Run the drill with the environment's administrator URL, the step credentials and the probe token.
3. Point the app and the worker at the restored store (restart start-first) and check that
   `session.sweep` arrives within 2 minutes (runbook step 4 and 5).
4. Other owners' clean-up (runbook step 6, founder item R-11): document-intake through `isLive`
   (`ended` for an unknown session) removes its rows and objects; bill-analysis, case-processing and
   findings-report each show that they keep no row of the lost sessions; feedback-insights is
   checked by the drill.
5. Record the time taken and tell the founder how many sessions' families must start again (counts
   only).
6. Tick the drill on the release gate's evidence (`restoreDrill`).

## Tests

| Command                                                                                                                                                                                                                                                                                                                                                                                            | Runs                                                                                                                                                                                                                                                                                                                                     |
| -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `npx jest tests/unit/session-privacy`                                                                                                                                                                                                                                                                                                                                                              | The unit tests, including the sweep, the operator commands, the owner list and the architecture checks                                                                                                                                                                                                                                   |
| `npm run test:db:up`, then `APP_BUILD_PROFILE=test CASE_PROCESSING_TIME_SCALE=0.1 npx jest --config jest.db.config.ts --runInBand tests/db/session-privacy`                                                                                                                                                                                                                                        | Migrations, roles, the PostgreSQL stores, the guarded store, sizes, the C7 operations, the two-tab concurrency test, the two-process tests (app and workers as separate Node processes, kill points, the run lock), the late-write test, the configuration check, the server log, the deploy gate, the marker test and the restore drill |
| `node scripts/session-privacy/test-pooler.mjs up`, then `SESSION_PRIVACY_TEST_VIA_POOLER=1 APP_BUILD_PROFILE=test CASE_PROCESSING_TIME_SCALE=0.1 npx jest --config jest.db.config.ts --runInBand tests/db/session-privacy/pgStore.test.ts tests/db/session-privacy/guardedStore.test.ts tests/db/session-privacy/statementGuard.test.ts`, then `node scripts/session-privacy/test-pooler.mjs down` | The pooler pass                                                                                                                                                                                                                                                                                                                          |
| `npx tsx scripts/session-privacy/check-alerts.ts`                                                                                                                                                                                                                                                                                                                                                  | The alert definitions                                                                                                                                                                                                                                                                                                                    |
| `npm run test:db:up`, then `APP_BUILD_PROFILE=test CASE_PROCESSING_TIME_SCALE=0.1 npx jest -c jest.session-privacy-perf.config.ts --runInBand tests/perf/session-privacy`                                                                                                                                                                                                                          | The speed and capacity tests (Step 52), on demand and before a release                                                                                                                                                                                                                                                                   |
| `npx playwright test tests/e2e/session-privacy tests/e2e/skeleton`                                                                                                                                                                                                                                                                                                                                 | The gates, the lock and the endings end to end, phone and desktop                                                                                                                                                                                                                                                                        |
| `npm run test:db:down`                                                                                                                                                                                                                                                                                                                                                                             | Removes the throwaway server                                                                                                                                                                                                                                                                                                             |

In CI the database job runs `tests/db/session-privacy` in its own step when one of its paths
changed (R-07), and nightly, then the pooler pass.

**Known gaps (Step 40).** The late-write test proves that a session deleted while a feedback-insights
write is under way leaves no row in its owner schema. document-intake, bill-analysis,
case-processing and findings-report have no shared-store closed marker yet, so their late-write
tests are written as `it.todo` in `tests/db/session-privacy/lateWrites.test.ts` and carried to Build
and Test.

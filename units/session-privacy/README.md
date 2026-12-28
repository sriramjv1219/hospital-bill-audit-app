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
store in `test`, `skeleton` and `reader-test`; `launch` refuses it. The contracts stand-ins
(`contracts/standins/sessionPrivacy.ts`, `betaConsentLookup.ts`, `sessionLiveness.ts`) stay, used
only by their own old tests, until Group 4 deletes them (Step 55).

The idle sweep, the operator commands and the worker composition come in Group 3.

### Interim without the sweep (until Step 33)

`idleSweep` exists on the facade, as C7 requires, but it is registered nowhere and its run answers
`NOT_IMPLEMENTED`. Until Step 33 registers the real sweep:

- an idle session is ended at 30:00 on its next request: `resolveSession` and `POST /session` make
  the ENDING write (no claim) and answer `SESSION_INVALID` or a new session (CN-SP14);
- an ENDING session is continued only by a family end request (Discard, "I'm done", "Start a new
  check"), which takes the claim when it is free or expired;
- a session that is never requested again is not ended, and an ending left unfinished is not
  resumed. Nothing is deployed until hosting is decided, so this interim never reaches a family.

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
  the process first, the claim expires after 2 minutes and the sweep (Step 33) continues the work.

## Processes, profiles and environment

**Process kinds.** `readSessionPrivacyConfig(env, profile, kind)` is told its kind by the entry
point; it is never read from the environment:

- `app`: the Next.js app; holds `SESSION_PRIVACY_APP_DATABASE_URL`, refuses the worker, migration
  and check credentials;
- `worker`: the long-lived sweep process (Group 3); holds `SESSION_PRIVACY_WORKER_DATABASE_URL`,
  refuses the app, migration and check credentials;
- `operator`: the operator commands (Group 3); hold the worker credential, refuse the others.

The migration step and the configuration check read only their own credential and refuse every
other session-privacy credential. A refusal names the variable, never its value.

**Profiles** (`APP_BUILD_PROFILE`): `test`, `skeleton` and `reader-test` use the in-memory session
store and the in-memory `GuardedSessionStore`; `launch` refuses to start without the process's own
database credential, so the in-memory stores never run there.

**Environment names**, all read in `config.ts` (or the contracts setting for R-02) and nowhere else:

| Variable                                 | Values                                                           |
| ---------------------------------------- | ---------------------------------------------------------------- |
| `SESSION_PRIVACY_APP_DATABASE_URL`       | The app login's URL (see Credentials)                            |
| `SESSION_PRIVACY_WORKER_DATABASE_URL`    | The worker login's URL                                           |
| `SESSION_PRIVACY_MIGRATION_DATABASE_URL` | The migration login's URL                                        |
| `SESSION_PRIVACY_CHECK_DATABASE_URL`     | The configuration-check login's URL                              |
| `SESSION_PRIVACY_AFTER_RESPONSE`         | `available` (default) or `unavailable` (R-02, below)             |
| `SESSION_PRIVACY_BETA_ENABLED`           | `true` only in `test`; fixed off elsewhere, so `true` is refused |
| `CASE_PROCESSING_TIME_SCALE`             | `1`, or `0.1` in `test` only; shared with case-processing        |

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

The server must run with these settings; the configuration check (Group 4) refuses a server that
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

## Tests

| Command                                                                                                                                                     | Runs                                                                                                                   |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| `npx jest tests/unit/session-privacy`                                                                                                                       | The unit tests                                                                                                         |
| `npm run test:db:up`, then `APP_BUILD_PROFILE=test CASE_PROCESSING_TIME_SCALE=0.1 npx jest --config jest.db.config.ts --runInBand tests/db/session-privacy` | Migrations, roles, the PostgreSQL stores, the guarded store, sizes, the C7 operations and the two-tab concurrency test |
| `npx playwright test tests/e2e/session-privacy tests/e2e/skeleton`                                                                                          | The gates, the lock and the endings end to end, phone and desktop                                                      |
| `npm run test:db:down`                                                                                                                                      | Removes the throwaway server                                                                                           |

In CI the database job runs `tests/db/session-privacy` in its own step when one of its paths
changed (R-07), and nightly.

# Security Design — session-privacy (U2)

This file shows how session-privacy meets its security and privacy requirements (`nfr-requirements/security-requirements.md`, NFR7.1 to NFR7.10, NFR8.1 to NFR8.6, NFR9.1, NFR19.1). It covers:

- the store layout and who may touch what;
- how other owners' session rows are kept apart (Q2 A);
- the server settings that keep copies short-lived (Q3 A);
- the fixes carried from the requirements check (R-05, R-12 to R-16, Q1 A).

It is a design: the SQL and code below are short sketches. Code Generation writes the real thing.

Terms used here:

- **Session server:** the shared PostgreSQL-compatible server that also holds document-intake's and case-processing's schemas (TS-1).
- **Owner:** a unit that keeps session-keyed rows and deletes them when asked (contracts registry).
- **Guarded row:** a session-keyed row that an owner writes only while the session is open, through `GuardedSessionStore` (CN-35).

## Sources

- The requirements: `construction/session-privacy/nfr-requirements/` (all seven files) and their checks, `reviews/review-01.md` and `reviews/review-02.md` there.
- The design: `construction/session-privacy/functional-design/functional-spec.md` (W1 to W17, sections 11 and 12), `rules.md`, `entities.md`.
- Contracts: C1, C6, C7, C8, D-CD1, D-CD5, D-CD8, CN-3, CN-35, CN-37: `inception/contract-design/contract-summary.md`.
- The built code this design fits: `contracts/server/store/guardedSessionStore.ts`, `contracts/server/routes/boundary.ts`, `contracts/server/routes/cookie.ts`, `contracts/server/log/logger.ts`, `units/document-intake/uploads/chunks.ts` (`appendChunk`, `detectFormat`), `units/feedback-insights/consent/consentedRecordWriter.ts`.
- The answers Q1 to Q4 and the points applied directly: `nfr-design-questions.md` in this folder. The design check: `reviews/review-01.md` in this folder (R-01 to R-13).
- feedback-insights' roles and limits: `construction/feedback-insights/infrastructure-design/infrastructure-specification.md` (writer 4 s; `record_clock`).

## 1. The `session_privacy` schema (NFR7.2, NFR8.1, NFR8.4, R-05, R-16)

Every table of this unit is in the `session_privacy` schema. Its migrations live under `migrations/session-privacy/`. Every child of a session has a foreign key to `session` with `ON DELETE CASCADE`, so deleting the session row deletes everything of it in one statement (BR6.5).

| Table | Key | Columns (beyond the key) | Indexes |
|---|---|---|---|
| `session` | `session_id` | `state` (ACTIVE or ENDING), `revision`, `created_at`, `last_activity_at`, `idle_warning_shown_at`, `answers_locked_at`, `discard_requested_at`, `is_probe`, `idle_skipped_at` (the last run that skipped it as paused, R-10); ending progress: `ending_reason`, `job_cancelled`, `consented_record_step`, `consented_record_attempts`, `consented_record_attempt_at`, `owners_confirmed`, `owners_alerted`, `cancel_alerted`, `ending_since`, `last_attempt_at`, `next_attempt_at` (the not-before time after a failed attempt, R-01); claim: `ending_claim_token`, `ending_claim_until` | see below |
| `owner_attempt` | (`session_id`, `owner`) | `attempts` | key only |
| `consent_record` | `session_id` | wording versions, `processing_consent`, `notice_shown_at`, `processing_decided_at`, `storage_consent`, `storage_decided_at`, beta answer, `beta_consent_id`, `beta_text_version`, `beta_decided_at` | key only |
| `patient_declaration` | `session_id` | `relationship`, `authorised_to_share`, `patient_is_minor`, `guardian_declared`, `adult_declaration`, `complete`, `declared_at` | key only |
| `session_rate_count` | (`session_id`, `minute_start`) | `count` | key only |
| `session_call_count` | `minute_start` | `calls`, `failed` | key only |
| `session_start_count` | `minute_start` | `count` (non-probe starts) | key only |
| `alert_state` | `alert_name` | `last_raised_at` | key only |

**Sweep indexes** (partial indexes, so they hold only the rows they serve):

| Index | Columns | Rows | Serves |
|---|---|---|---|
| `session_active_idle` | `idle_skipped_at NULLS FIRST`, `last_activity_at` | `state = 'ACTIVE'` | the marking pass: ACTIVE sessions idle 30 minutes or more, never-skipped first (R-10) |
| `session_ending_order` | `last_attempt_at NULLS FIRST`, `ending_since` | `state = 'ENDING'` | the ending slots: never attempted first, then least recent attempt (NFR3.5) |
| `session_ending_claim` | `ending_claim_until` | `state = 'ENDING'` | skipping sessions whose claim has not expired |
| `session_ending_since` | `ending_since` | `state = 'ENDING'` | the 1-hour count and the "first attempt late" gauge |

**The rate count cannot outlive its session (R-05, Q1 A).** `session_rate_count.session_id` references `session` with `ON DELETE CASCADE`. The foreign-key check locks the parent row (`FOR KEY SHARE`) for the inserting statement. So an increment racing a deletion either:

- commits first, and its row is then removed by the cascade; or
- waits for the delete, fails the key check, and is answered `SESSION_INVALID`.

Of the two options NFR7.7 allowed, only this one is safe at PostgreSQL's default isolation level. The "insert only while the row exists" option is dropped (review-02 R-05).

```sql
-- One statement per counted call (sketch).
INSERT INTO session_privacy.session_rate_count (session_id, minute_start, count)
VALUES ($1, date_trunc('minute', now()), 1)
ON CONFLICT (session_id, minute_start)
DO UPDATE SET count = session_rate_count.count + 1
RETURNING count;   -- FK violation (23503) → SESSION_INVALID
```

**Counters hold no session ID (R-16).** `session_call_count` and `session_start_count` have **one row per minute**. Each is written with one insert-or-add statement, which at the 10x load is a few writes a second (applied directly). Call rows are deleted in the same transaction that reads them for the gauge (observability-design section 2). Start rows are kept for 15 minutes, so the start surge can sum the last ten minutes (review-02 R-16). Neither table can be joined to a session.

**Data inventory (NFR8.1).** These are the only tables. The columns beyond `entities.md` are:

- `last_attempt_at`, `next_attempt_at` and `owner_attempt` (the attempt counts the design already had);
- `owners_alerted` (in `entities.md` already) and `cancel_alerted`, which keep the "once per owner per ending" and "once per ending" alerts (R-08);
- `idle_skipped_at`, so paused sessions cannot crowd out newly due ones in the marking pass (R-10);
- `is_probe`;
- the four non-session tables.

There is no column for an IP address, user agent, device identifier, name, contact detail or proof. `patientDeceased` has no column: it is computed from `adult_declaration` on each read. Request headers are never written.

## 2. Roles and grants (NFR7.2)

| Role | Used by | Grants in `session_privacy` | Elsewhere |
|---|---|---|---|
| `session_privacy_app` | The app process | `SELECT, INSERT, UPDATE, DELETE` on `session`, `owner_attempt`, `consent_record`, `patient_declaration`, `session_rate_count`; `SELECT, INSERT, UPDATE` on `session_call_count`, `session_start_count` (R-06: `ON CONFLICT … DO UPDATE SET count = count + 1` reads the existing row, which needs `SELECT` on it) | Nothing |
| `session_privacy_worker` | The worker (sweep, endings, lookups for document-intake's jobs) and the operator commands | As the app role, plus `SELECT, DELETE` on `session_call_count` and `session_start_count`; `SELECT, INSERT, UPDATE` on `alert_state` | `USAGE` on each owner schema and `EXECUTE` on its `remove_expired` function; no right on any of its tables (section 3) |
| `session_privacy_migrate` | Deploy only | Owns the schema; DDL | Nothing |

- Neither runtime role owns a table, so neither can `CREATE`, `ALTER` or `DROP`. Neither has any right on another unit's schema, except the worker role's call of each owner schema's `remove_expired`.
- Each runtime role has its own server-side limits, set by the migration: `ALTER ROLE … SET statement_timeout = '5s'`, `lock_timeout = '2s'` and `idle_in_transaction_session_timeout = '10s'`. A call with a shorter deadline lowers the limit inside its own transaction with `set_config('statement_timeout', …, true)` (reliability-design section 2, R-05).
- **The role test** runs every statement of the role matrix as each role, including both counter upserts (`session_call_count`, `session_start_count`) as the app role, and checks that each role is refused what its row does not list (R-06).
- **Grant order across migrations.** `migrations/session-privacy/` runs first and creates `session_privacy_worker`. Each owner's migrations then grant it `USAGE` and `EXECUTE` on their own `remove_expired` (section 3).
- Credentials for both roles come from the platform's secret store (NFR7.2). The app holds only the app role.
- The conditions a grant cannot express are in each statement's `WHERE` clause and tested by the store tests (NFR3.11): "only this session", "only while ACTIVE", "only with the current revision" and "only with the current claim token".

## 3. Other owners' rows: one schema each, one shared library (NFR7.3, Q2 A)

- **One schema per owner.** Each owner that keeps guarded rows on the session server has its own schema there, for example `session_feedback_insights`. Each schema is created by that owner's own migrations and reachable only by that owner's own roles. session-privacy's roles have no right on its tables, so they can never read its values.
- **The owner role pattern (R-09).** Each owner schema has these roles, created by that owner's migrations:

| Role | Login | Owns or may | Limits | Credential | Pool |
|---|---|---|---|---|---|
| `session_<owner>_owner` | No | Owns the two tables and `remove_expired`; not a superuser | — | — | — |
| `session_<owner>_app` | Yes | `SELECT, INSERT, UPDATE, DELETE` on the two tables | `statement_timeout` 5 s, `lock_timeout` 2 s, `idle_in_transaction_session_timeout` 10 s | Secret store, app host only | at most 2 per app process |
| `session_<owner>_worker` | Yes | The same, for the owner's code running in the worker (for example `deleteSessionData` called by the sweep) | The same | Secret store, worker host only | at most 5 in the worker |
| The owner's migration login | Yes, deploy only | Member of `session_<owner>_owner` | — | Secret store, deploy step only | — |

  For feedback-insights this is `session_feedback_insights_owner`, `_app` and `_worker`. Their credentials are added to its configuration next to its record-store credentials by the change note (section 11). The pools count in the connection total of scalability-design section 6.
- **One shared library.** The PostgreSQL implementation of `GuardedSessionStore` is one library in the contracts unit (`contracts/server/store/`), next to the in-memory one. Every owner uses it with its own role and schema name. Each owner schema has the same two tables, created from the library's migration template:
  - `closed_session` (`session_id` key, `closed_at`, `expires_at`);
  - `guarded_row` (`seq` as `bigint GENERATED ALWAYS AS IDENTITY`, `entity`, `session_id`, `key`, `value` as `jsonb`, `expires_at`; unique on `entity`, `session_id`, `key`).
  Values are checked with the owner's zod schema on every write and read (the `entity<T>(name, schema)` call), so they keep their types.
- **Reads behave like the in-memory store (R-07).**
  - `list` returns rows `ORDER BY seq`, which is insertion order, as the contract requires.
  - A row or marker whose `expires_at` has passed is treated as absent before `remove_expired` removes it. `find`, `list`, `isClosed`, the marker check of every write, and the increment all add `AND (expires_at IS NULL OR expires_at > now())`.
  - An increment on an expired counter starts again from 0.
- **One transaction per operation.** Each operation (`putIfOpen`, `insertIfAbsentIfOpen`, `incrementIfOpen`, `removeIfOpen`, `find`, `list`, `isClosed`, `markClosed`, `deleteSession`) is one explicit transaction. A transaction-scoped advisory lock on the owner and session orders writes against closing: writes take it shared, `markClosed` and `deleteSession` take it exclusive. So a close waits for writes already under way, and every later write sees the marker. This holds whichever process the write comes from.
- **The deadline holds for the whole transaction (R-05).** The library sets the time left with `set_config('statement_timeout', $ms, true)` before each statement. `$ms` is a bound text parameter made from a validated whole number. It checks the time left again before `COMMIT` and rolls back if the deadline has passed. So a call past its deadline is not applied. On PostgreSQL 17 or later, `transaction_timeout` is set the same way as well.

```sql
-- putIfOpen (sketch): one explicit transaction, deadline on the server.
BEGIN;
SELECT set_config('statement_timeout', $ms_left, true);
SELECT pg_advisory_xact_lock_shared(hashtextextended($owner || $session_id, 0));
SELECT 1 FROM s.closed_session WHERE session_id = $sid AND expires_at > now(); -- found → ROLLBACK
SELECT set_config('statement_timeout', $ms_left, true);
INSERT INTO s.guarded_row (entity, session_id, key, value, expires_at) VALUES (...)
  ON CONFLICT (entity, session_id, key) DO UPDATE SET value = EXCLUDED.value;
COMMIT;  -- only if the deadline has not passed; else ROLLBACK
```

- **Expired rows are removed without reading them, by the server's own clock (R-03).** Each owner schema has one function, `remove_expired() RETURNS integer`:
  - **No time argument.** It uses the server's `now()`, so no caller can pass a future time or `infinity` to delete live markers or rows.
  - `SECURITY DEFINER`, owned by `session_<owner>_owner`, with `SET search_path = pg_catalog, session_<owner>, pg_temp`, and every name inside it schema-qualified.
  - It deletes at most 1,000 closed markers and guarded rows whose `expires_at` is before `now()` per call, and returns **only the number removed, never a row value**.
  - The owner's migration issues `REVOKE EXECUTE ON FUNCTION session_<owner>.remove_expired() FROM PUBLIC`, then `GRANT USAGE ON SCHEMA session_<owner>` and `GRANT EXECUTE` on the function to `session_privacy_worker` only.
  - The idle sweep calls each registered owner schema's function once per run. At 60 s a run, an expired row is gone within about a minute, inside NFR7.3's 5 minutes.
  - Tests that need expired rows insert them with a past `expires_at` through the owner's app role. No clock can be moved from outside.

```sql
-- Owner migration (sketch).
CREATE FUNCTION session_feedback_insights.remove_expired() RETURNS integer
LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog, session_feedback_insights, pg_temp
AS $$ WITH m AS (DELETE FROM session_feedback_insights.closed_session WHERE ctid IN (SELECT ctid
      FROM session_feedback_insights.closed_session WHERE expires_at < now() LIMIT 500) RETURNING 1),
     r AS (DELETE FROM session_feedback_insights.guarded_row WHERE ctid IN (SELECT ctid
      FROM session_feedback_insights.guarded_row WHERE expires_at < now() LIMIT 500) RETURNING 1)
  SELECT ((SELECT count(*) FROM m) + (SELECT count(*) FROM r))::integer $$;
REVOKE EXECUTE ON FUNCTION session_feedback_insights.remove_expired() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION session_feedback_insights.remove_expired() TO session_privacy_worker;
```

- **Tests (R-03, R-07):**
  - a role other than `session_privacy_worker` (the app role, an owner's role, a new role) is refused `EXECUTE`;
  - live markers and unexpired rows survive a call;
  - `list` returns insertion order;
  - an expired marker or row is ignored on read before it is removed.
- **feedback-insights** moves from the in-memory store to its own `session_feedback_insights` schema through this library. That is a change note entered with session-privacy's Code Generation (section 11).

## 4. Server settings: no copy outlives a deletion by more than 24 hours (NFR8.3, Q3 A)

Point-in-time history, write-ahead-log archives and replicas cover the **whole session server**. So the settings are set on the shared server. document-intake's and case-processing's schemas there keep no backups either, so they need no longer history (Q3 A).

| Setting (PostgreSQL name or the product's equivalent) | Value | Why |
|---|---|---|
| Automated backups and point-in-time recovery | Off, or kept at most 24 hours | (a) of NFR8.3 |
| Write-ahead-log archive (`archive_mode`, or the product's log retention) | Off, or kept at most 24 hours | (a) |
| Replicas | Only streaming replicas that apply changes at once (`recovery_min_apply_delay = 0`); no delayed replica, no logical replication or change feed to another system | (c): replicas apply deletions |
| `log_statement` | `none` | (b) |
| `log_min_duration_statement`, `log_duration` | `-1`, `off` | (b): no statement text through slow-query logging |
| `log_error_verbosity` | `terse` | (b): no `DETAIL` line, such as a duplicate-key message with a session ID |
| `log_min_error_statement` | `panic` | (b): the text of a failed or cancelled statement is not logged |
| `log_lock_waits` | `off` | (b) |
| `auto_explain` and other query-capture extensions | Not loaded | (b) |
| `ssl` and the minimum protocol (`ssl_min_protocol_version`) | On; `TLSv1.2` | NFR7.1 |

Every query uses bound parameters (`$1`), never values built into the text. So even the server's views of running statements show no session ID.

**The configuration check (R-12).** A script in Build and Test, also run at each deploy, connects as a check-only login, `session_privacy_check`. That login can read settings and replication views and nothing else: it is a member of `pg_read_all_settings` and `pg_monitor`, and has no table rights. The script fails on any value that differs from the table.

| Row of the table | How it is checked |
|---|---|
| Logging settings and `ssl` | `SHOW` |
| Query-capture extensions | `SHOW shared_preload_libraries` and `session_preload_libraries` (readable through `pg_read_all_settings`); `SELECT extname FROM pg_extension` |
| No logical replication or change feed | `pg_replication_slots` has no row of type `logical`; `pg_publication` is empty |
| Replicas | `pg_stat_replication` lists the connected replicas; on each replica, the script reads `SHOW recovery_min_apply_delay` and expects `0` |
| Backups, point-in-time history and log-archive retention set in the product's console | **Manual deploy-record check:** at each deploy the builder compares them with the product's settings page and records the values |

If the chosen product does not allow `pg_monitor` or a connection to a replica, those rows also become manual deploy-record checks.

A test that forces a duplicate-key error and a cancelled statement checks the server's log for a session ID (NFR8.3).

If the chosen product cannot be set this way for the whole server, the fallback is a separate server instance with these settings. That may be a paid need (tech-stack Paid needs). It is a founder item.

## 5. The route boundary, the cookie and IDs (NFR7.4 to NFR7.6, NFR7.8)

- **Routes.** Every session route is a REST route handler under `app/api/**`, described with OpenAPI, built on the family boundary (`contracts/server/routes/boundary.ts`). That gives an Origin check on every state-changing route, `Cache-Control: no-store`, gate levels, `maxBodyBytes` 4 KB, zod strict input, and `Result` answers mapped to the text catalogue's message. The boundary reads the request headers before anything else, so every route is rendered per request; none is prerendered or cached.
- **The order inside the built boundary (R-04), kept as it is:**
  1. `Cache-Control: no-store` on every answer.
  2. The Origin check on state-changing methods (`403 ORIGIN_REJECTED`).
  3. The cookie present, then `resolveSession`, then the gate level (`401 SESSION_INVALID`, `503`/`500` kept, `403 GATE_NOT_PASSED`).
  4. The rate limit (CN-37), so a call with a bad body still counts.
  5. The body read with its size limit, then the strict parse (`422 VALIDATION_FAILED`).
  6. `touchActivity` for activity routes, **before** the call.
  7. The call, with a thrown fault becoming `INTERNAL`.
  8. Mapping the `Result`.

  An unauthenticated body is therefore never parsed. The three end routes declare `activity: false`, so no activity is written on a session about to end.
- **What the boundary gains (R-04)**, by change notes to the contracts unit (section 11). No step moves.
  - **A request deadline.** A spec field `deadlineMs`. The boundary creates the deadline (the contracts `Deadline` helper) when the request arrives and passes it to `resolveSession`, the `rateLimit` hook, `touchActivity` and the call (`RouteCall.deadline`). So the end routes' 10 s covers resolution and the rate count too, and `STORE_POLICY` retries cannot run past it. Routes without `deadlineMs` keep today's behaviour.
  - **A resolve purpose per route.** A spec field `resolvePurpose` (`discard` for `DELETE /session`, `finish` for `POST /session/finish`), passed to `resolveSession` (CN-SP15, extended).
  - **An outcome hook.** A spec field `onOutcome(outcome)`, called exactly once per request on every return path: success, every failure the boundary itself raises (Origin, missing cookie, resolve, gate, rate limit, body, parse), the call's failure and a fault. The outcome is `{ ok: true }` or `{ code }` only. session-privacy's routes use it to add one to `session_call_count`, with `failed` when the code is `INTERNAL` or `STORE_UNAVAILABLE`. The boundary runs the hook in `after()`, so it adds no time to the answer, and a failure inside the hook is logged as `unit.failure` and never changes the answer. So the ratio of NFR3.1 and NFR18.1 now includes resolution failures, the main source of `STORE_UNAVAILABLE`.
- **Cookie.** It is set and cleared only by `cookie.ts` (`HttpOnly; Secure; SameSite=Lax; Path=/`, no `Domain`, no lifetime; `Max-Age=0` to clear). The session ID never appears in a body, a URL or a log line. The staff cookie has another name, and the family boundary never reads it.
- **Words (NFR13.1).** The unit sends no user-facing sentence. It answers with flags, counts and codes, and records only the text catalogue's version IDs, checked against the catalogue's lookup; family-ui shows the words.
- **IDs.** The contracts ID helpers give session IDs and beta consent IDs at least 128 bits from Node's `crypto.randomBytes`. A malformed and an unknown ID take the same path to the same 401, with no difference in the answer.

## 6. The answer lock and the chunk pre-check (NFR7.9, R-12, Q1 A)

`checkChunk` is a new read-only C8 operation of document-intake. It is added by session-privacy's Code Generation under a change note, because document-intake is already built (review-02 R-12).

```ts
// C8, document-intake (sketch). Answers as appendChunk would, storing no bytes.
checkChunk(input: {
  sessionId: SessionId; fileId: FileId; offset: number;
  firstBytes: Uint8Array;   // the chunk's first FORMAT_PROBE_BYTES
  size: number;             // the chunk's byte length
}): Promise<Result<void>>;
// Errors: SESSION_INVALID, NOT_FOUND, UPLOAD_OFFSET_MISMATCH,
//         VALIDATION_FAILED, UNSUPPORTED_FORMAT, STORE_UNAVAILABLE
```

- It runs document-intake's own step-1 checks of `appendChunk` under the same session lock, in the same order: deletion started, file present, file receiving, offset, another chunk being written, past the announced size, chunk size. For an offset of 0 it also runs `detectFormat` on `firstBytes`. It answers with the same codes `appendChunk` would.
- **One exception, so working behaviour is kept.** For an unsupported format, `checkChunk` does what `appendChunk` does today: it marks the file `refused` with `UNSUPPORTED_FORMAT` and deletes any keys an abandoned earlier write left. It stores no bytes. For every other refusal it changes nothing.
- The chunk route, while `answersLocked` is false, runs **`checkChunk` → `lockAnswers` → `appendChunk`**. Once the answers are locked, it calls `appendChunk` only.

| Case | Answers locked? | File |
|---|---|---|
| Refused by `checkChunk` (offset, unknown file, not receiving, size, format) | No | Unchanged, except `refused` for an unsupported format |
| Passed `checkChunk`, `lockAnswers` refused (gate closed, store down) | No | Unchanged |
| Passed both, `appendChunk` fails (store failure; another tab's chunk won the offset) | Yes | As `appendChunk` leaves it |
| Accepted | Yes | Chunk stored |

BR2.4 holds: no byte is accepted before the lock. `answersLockedAt` is never cleared. The third row is the residual founder item of NFR7.9.

## 7. Discard always means no record (NFR8.5, NFR8.6, R-13)

- **"Start a new check"** (`POST /session` with `replaceExisting`) runs `discardEverything` on the cookie's old session, the BR7.1 override, whatever its state:
  - ACTIVE, over-idle or not: ended as `discarded`;
  - ENDING with the record step pending: the reason becomes `discarded`, `discardRequestedAt` is set, and feedback-insights is closed at once if an attempt may be in flight (W12 step 3).
  It waits for the old session's owners **at most 7 s**, then creates the new session in the 3 s left of the 10 s deadline (review-02 R-13; performance-design section 3).
- **The override never steals a claim (R-02).** The reason change and `discardRequestedAt` are written whether or not another runner holds the ending claim. The claim itself is taken only when it is free or expired. A runner that holds it re-checks the reason and `discardRequestedAt` before every record attempt (BR7.1), so it carries the discard (reliability-design section 4).
- **The consented-record write in feedback-insights**, by change note: it checks the closed marker (`isClosed`) as its last step before the record write. The write needs **no extra time limit (R-11)**: feedback-insights' writer role already has a server-side `statement_timeout` of 4 s (its infrastructure specification), which meets "5 s or less". No override is added, because one would loosen it. The caller still waits up to 8 s (`STORE_CALL_LIMIT_MS`). The residual is a write already under way, which cannot land later than 4 s after it started (NFR8.5, founder item).
- **The storage answer** is accepted only when case-processing `progress` says `reportReady` (BR8.1). It is read once, after the ENDING write (W15).

## 8. No leaks (NFR8.2, NFR7.10)

- This unit logs only through the contracts logger, with the closed event, alert, step and count lists. Free text never reaches a log line.
- Calls to other units pass the session ID and nothing else (BR1.4).
- The operator commands print session IDs only to `stdout` of the shell they run in. They log counts and outcomes only. They refuse a session that is not ENDING. They have no HTTP route and need the worker role's credentials, which exist only on the worker host (logical-components section 1).
- **The marker test** (Build and Test) tracks a session's ID, a declaration value and a synthetic bill marker through start, consent, upload, discard, idle end, a failed owner and the operator commands. It then searches every log, metric and alert, and the server's own log, for all three.

## 9. Residency and processors (NFR9.1, NFR19.1)

- The session server and the hosts run in the location the founder decides; no real bill reaches any environment before that (NFR9.1).
- The session server's provider is the same provider that holds the other units' records, covered by the data-processing check at hosting.
- The logging and alerting service receives names, codes, counts and times only.

## 10. Threat coverage

| Threat | Control | Section |
|---|---|---|
| Guessing or stealing a session ID | 128-bit IDs; HttpOnly, Secure, SameSite cookie; never in URL, body or log | 5, 8 |
| Cross-site request | Origin check plus SameSite=Lax | 5 |
| A script skipping consent | Gates checked on the server on every request; no byte before the lock | 5, 6 |
| A page script flooding the store | 60 calls a minute per session; the start-surge alert; 4 KB bodies | 1, 5 |
| A late write after deletion starts | Guarded operations with the advisory lock and marker; the record write's closed check | 3, 7 |
| A copy of deleted data in history, a replica or a log | Whole-server settings and the configuration check | 4 |
| One unit reading another's session rows | Owner schemas and roles; the expiry function returns only a count | 2, 3 |
| A leaked session ID in logs | Closed lists, bound parameters, terse server errors, the marker test | 4, 8 |

## 11. Change notes for Code Generation

Each is entered with session-privacy's Code Generation under change notes in `inception/contract-design/contract-summary.md`, and lands in the same change as every consumer (D-CD4). These come on top of CN-SP1 to CN-SP16.

| Change | Kind | Affects |
|---|---|---|
| **C8 `checkChunk`** with `firstBytes` and `size`, the codes of section 6, and the unsupported-format marking; the chunk route's order `checkChunk` → `lockAnswers` → `appendChunk` (R-12, explicit item) | Additive operation; behavioural route | document-intake (built by U2's change), `familyApi.ts` chunk route |
| **C7 `resolveSession` purpose `finish`**: `POST /session/finish` resolves an ENDING session too, with no reason change, and a retry is answered 202 with the current state (R-13) | Behavioural, optional input | `operations.ts`, `boundary.ts`, the finish route |
| **C7 `startSession` input `probe`**, passed only by `POST /probe/session`; sets `is_probe`; probe starts are not counted | Additive | `operations.ts`, `familyApi.ts` probe route |
| **`startSession` with `replaceExisting`** applies the BR7.1 override to an ACTIVE or ENDING old session and waits at most 7 s (R-13), extending CN-SP11 | Behavioural | `operations.ts`, `POST /session` |
| `SessionRateCount` in the registry, with the cascading foreign key (R-05) | Additive | `sessionKeyed.ts` |
| **Route boundary: `deadlineMs`** (a request deadline passed to `resolveSession`, `rateLimit`, `touchActivity` and the call), **`resolvePurpose`** per route, and **`onOutcome`** (called once per request on every return path, run in `after()`); no step of the CN-37 order moves (R-04 of this review) | Additive spec fields; `RouteCall` gains `deadline` | `contracts/server/routes/boundary.ts` and its tests; every family route keeps working unchanged |
| **The `Deadline` helper** (end time plus injected clock; `capped(policy)`, `msLeft()`), and `resolveSession`, `touchActivity` and the `rateLimit` hook taking an optional deadline (R-04) | Additive | `contracts/server/` (new helper), `units.ts`, `operations.ts` |
| **The PostgreSQL store wrapper**: every call in an explicit transaction with `set_config('statement_timeout', …, true)` before each statement and a deadline check before `COMMIT` (R-05) | Additive | `contracts/server/store/` |
| `lastAttemptAt`, set whenever a runner starts work on a session, the job cancel included (R-15); `nextAttemptAt` after a failed attempt (R-01) | Additive fields | this unit's schema |
| `ownersAlerted` and `cancelAlerted` on the ending progress (R-08); `idleSkippedAt` on the session (R-10) | Additive fields | this unit's schema |
| **The ending claim is taken only when free or expired** by every runner, family requests included; a non-holder records the discard override and waits (R-02) | Behavioural (W11 step 1, W12 step 4 made exact) | `endSession`, `discardEverything`, `startSession` |
| **The over-idle idle end** started by `resolveSession` or `POST /session` makes only the ENDING write, with no claim; the sweep does the rest (R-13 of this review) | Behavioural (W2 step 4, W1 step 2 made exact) | `resolveSession`, `startSession` |
| Tables `session_call_count`, `session_start_count` (one row per minute), `alert_state` (R-16) | Additive | this unit's schema |
| `COUNT_FIELDS` adds `failed`; `ALERT_EVENTS` adds `alert.session-privacy.start-surge`; the log list adds the `session-privacy.calls` gauge | Additive | `logger.ts`, `events.ts` |
| `RATE_LIMITED` (429) on the OpenAPI documents of the five refusable routes | Additive | OpenAPI documents |
| **The PostgreSQL `GuardedSessionStore`** in contracts, its owner-schema migration template (the two tables with `seq`, expiry filters on read), and `remove_expired()` with no argument, `SECURITY DEFINER`, fixed `search_path`, `REVOKE … FROM PUBLIC` and `EXECUTE` for `session_privacy_worker` only (Q2 A; R-03, R-07 of this review) | Additive | `contracts/server/store/` |
| **feedback-insights** moves to `session_feedback_insights`, with the roles `session_feedback_insights_owner`, `_app` and `_worker` (5 s, 2 s and 10 s limits; pools of 2 per app process and 5 in the worker; credentials from the secret store); its record write checks `isClosed` last, and its writer role's existing 4 s limit is kept, with no override (R-09 of the requirements; R-09, R-11 of this review) | Behavioural; new credentials | `units/feedback-insights/`, its configuration |
| The check-only login `session_privacy_check` (`pg_read_all_settings`, `pg_monitor`, no table rights) and the configuration-check script (R-12 of this review) | Additive | `migrations/session-privacy/`, Build and Test |
| The probe route sends the current version IDs; `requests.ts` joins the CN-SP3/CN-SP4 list; every end-to-end spec is checked for the old consent shape (R-03 of the FD review) | Build items | `familyApi.ts`, `requests.ts`, `tests/e2e/**` |

## Changes to the wording of frozen requirements (listed for the founder at the approval step)

- **NFR7.9 and its change note:** `checkChunk` takes the chunk's first bytes and its size, not a format, and for an unsupported format it marks the file `refused` as `appendChunk` does today, so "stores nothing" becomes "stores no bytes" (R-12).
- **NFR7.7 and TS-7:** of the two options, the cascading foreign key is the one used (R-05).
- **NFR8.5 (R-14 bullet):** the record write's server limit is the writer role's existing 4 s, not a new 5 s setting (review-01 R-11).
- **Security data classification and the NFR18.4 text:** `SessionStartCount` is one row per minute, kept 15 minutes, not a 10-minute bucket kept 1 hour. `SessionCallCount` rows are deleted when they are emitted, not kept 1 hour (R-16).

## Added beyond the answers (for the approval step)

- The transaction-scoped advisory lock that orders guarded writes against closing (section 3).
- `remove_expired` removing at most 1,000 rows per call (section 3).
- The per-role `lock_timeout` 2 s and `idle_in_transaction_session_timeout` 10 s (section 2).
- `log_min_error_statement = panic`, `log_lock_waits = off` and no query-capture extensions, beyond Q3 A's list (section 4).
- The `finish` purpose on `resolveSession` (section 11, R-13).
- The three boundary additions (`deadlineMs`, `resolvePurpose`, `onOutcome`) and the `Deadline` helper, all contract change notes (section 5, review-01 R-04).
- The owner role pattern with its limits and pools (section 3, review-01 R-09).
- The check-only login and the replication checks (section 4, review-01 R-12).
- The columns `next_attempt_at`, `owners_alerted`, `cancel_alerted` and `idle_skipped_at` (section 1, review-01 R-01, R-08, R-10).

## Founder items carried forward (for the approval step)

- Approval of the notice, consent, declaration and beta wording (OQ6, FR1.12); the counsel check on declarations for a minor or a patient who has died (AS5); the beta decline (FD Q8 A) against AC9.5.1; the third beta screen against AC1.1.5; the "has passed away" wording for representatives and professionals.
- **Lock residual (R-01, R-12):** a chunk that passes `checkChunk` and then fails in `appendChunk` leaves the answers locked; the family uses Discard to change them.
- **Stored-record residual (R-02):** a record stored, or whose write was accepted, before "Start a new check" stays, unlinked.
- **The 4 s record window (was 8 s):** a record write already under way when a Discard arrives may land, at most 4 s after it started (the writer role's limit).
- **A discard that meets a running ending (review-01 R-02):** it never takes over the runner's claim. It records the override and waits for that runner, so in that case the family is more likely to see "…are being deleted." than "…were deleted." The record is still never stored after the override.
- **Discard and "I'm done" never refused (R-06)**, narrowing Q3 A.
- **Whole-server copy settings (R-10, Q3 A):** they also apply to document-intake's and case-processing's data; the fallback is a separate instance, possibly paid.
- **The BR6.4 cadence:** at least once every 5 runs with 100 stuck sessions.
- **The 503 before the ending write** (NFR1.5).
- **Owners' clean-up after a store loss (R-11):** bill-analysis, case-processing, findings-report and feedback-insights must each show it in the restore drill.
- **"Start a new check" waits 7 s, not 10 s (R-13):** with a slow owner it will answer `previousDeleted` false a little more often.
- Nothing family-facing works until family-ui (U8) is built.

## Assumptions & Open Questions

- The chosen PostgreSQL-compatible product lets the settings of section 4 be read or set, including `log_min_error_statement` and replica apply delay; Infrastructure Design confirms this. [assumption]
- feedback-insights' rows fit the generic `guarded_row` table; if one of its entities needs its own table, its migration may add one, still in its own schema and behind the same library. [assumption]

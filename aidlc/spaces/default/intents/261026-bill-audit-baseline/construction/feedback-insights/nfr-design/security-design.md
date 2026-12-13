# Security Design — feedback-insights (U7)

This design turns the unit's security and privacy requirements (`construction/feedback-insights/nfr-requirements/security-requirements.md`, NFR7.1 to NFR19.1) into concrete controls. The one promise everything here serves is ADR-008: a stored record cannot be traced back to a family or a session. Three more promises follow: nothing is kept without consent, nothing outlives its 90 days, and nothing in the session store keeps the link after the session ends.

## Sources

- Requirements: `construction/feedback-insights/nfr-requirements/security-requirements.md`, `reliability-requirements.md` (NFR3.3, NFR3.9) and `tech-stack-decisions.md` (TS-1 to TS-9).
- Carried points R-09 to R-12: `construction/feedback-insights/nfr-requirements/reviews/review-02.md`.
- Workflows W1 to W7 and the change notes CN-FI1 to CN-FI9: `construction/feedback-insights/functional-design/functional-spec.md`.
- The closed-session marker and the late-write rule: contracts BR5.9 and the ClosedSessionMarker entity in `construction/contracts/functional-design/rules.md` and `entities.md`. The shipped guard and store: `contracts/server/guard/lateWriteGuard.ts` and `contracts/server/store/keyedStore.ts`.
- C1 routes, D-CD8 (Origin check), the error codes and the change-note table: `inception/contract-design/contract-summary.md`.
- Answers Q1 to Q3 and the decisions applied directly: `nfr-design-questions.md` in this folder.

## 1. Trust boundaries and data flows

| Flow | From | To | Crosses | Protection |
|---|---|---|---|---|
| Feedback calls | Family's browser | Feedback route handlers (web app) | Internet | TLS; same-site session cookie; Origin check; rate limit; strict schemas (sections 4 and 5) |
| Session feedback rows and token | Web app or worker | Session store | Internal network | TLS; conditional writes against the closed-session marker (section 3) |
| Store attempt at close | session-privacy's `endSession` (web app or worker) | Record store | Internal network | Writer credential only; one function call (section 2) |
| Deletion runs and metrics | Worker | Record store | Internal network | Deletion credential only; fixed functions (section 2) |
| Quality view | test-set-quality (web app, internal route) | Record store | Internal network | Staff role checked first (NFR7.8); reader credential; one function call |
| Monthly total | Builder's machine | Record store | Builder's connection | Total-reader credential, which reaches only `insurance_total()`; one function call (Q3 A, R-10) |

Nothing crosses from the record store back to the session store, and no flow carries a session ID into the record store.

## 2. The record store: separation, tables and roles (NFR7.2, NFR7.3, NFR7.7)

The record store is its own logical database. It is separate from the session store and has its own credentials (TS-1).

**Tables.** None has a created-at or updated-at column or a trigger that adds one. The record ID is a 128-bit random value (TS-4).

| Table | Columns | Keys and indexes | Notes |
|---|---|---|---|
| `records` | `record_id`, `delete_by`, `schema_version`, `body` (`jsonb`, the whole record as built) | Primary key `records_pkey (record_id)`; index `records_delete_by (delete_by)` | The JSON record is the record of truth (Q2 A) |
| `record_groups` | `record_id` (references `records`, `ON DELETE CASCADE`), `finding_ref`, `procedure`, `check_id`, `hospital_key`, `city_key`, `delete_by`, `rating`, `reason`, `record_first` | Primary key `record_groups_pkey (record_id, finding_ref, procedure, check_id)`, so the cascade finds a record's rows by its leading column (R-01); index `record_groups_view (hospital_key, city_key, procedure, check_id) INCLUDE (delete_by, record_first, rating, reason, record_id)` for the quality view | One row per finding, per procedure of its record and per check ID of the finding: the grouping grain of BR7.2. Written in the same call as the record (Q2 A) |
| `insurance_total` | `count` | one row | One row, one field (NFR8.5) |
| `deletion_runs` | `run_id`, `ran_at`, `records_deleted`, `status` | Primary key `deletion_runs_pkey (run_id)` | Counts only; kept 30 days (BR6.6). `ran_at` is a run time, never a record time |

**The grouping grain (R-03, R-04).** `store_record` explodes each finding into one `record_groups` row for each procedure of the record (or the one `(not recorded)` procedure) and each of the finding's check IDs, with the check IDs first made unique. So a finding falls once into each group it belongs to (BR7.2), and inside one group each finding appears once: the group's finding count is a plain row count. `record_first` is true on exactly one row per record, procedure and check ID: the row with the lowest `finding_ref`. So the group's record count is a plain count of `record_first` rows, which counts each record once (BR7.2). `delete_by` is copied onto each row, so the view needs no join to `records`.

The rows copy only fields already in the JSON record, plus the lower-cased hospital and city keys of BR7.2 and the record's own `delete_by`. They add no new data and no time. `category` and `finding_class` are not copied, because the quality view does not show them (BR7.4).

**Roles.** All tables and functions belong to an owner role that cannot sign in, is not a superuser and does not bypass row security. Each role may execute only its own functions and has no direct table rights. This is narrower than NFR7.2's floor and meets it.

Each function is hardened in the same way (R-09):

- it is `SECURITY DEFINER` and sets `search_path` to the record schema followed by `pg_temp` last;
- `EXECUTE` is revoked from `PUBLIC` on every function and granted only to the role listed below;
- it takes only typed parameters and builds no SQL from text.

| Role | Functions it may execute | Server-side `statement_timeout` |
|---|---|---|
| Writer | `store_record(record_id, delete_by, body, groups)`, which inserts the record and its group rows only if the ID is absent and answers whether it inserted; `increment_insurance_total()` | 4 s |
| Reader | `grouped_counts(now)`, which returns the quality view as shown, with the threshold of 5, the "Other" fold and the hidden total already applied (below) | 15 s (R-09) |
| Total reader | `insurance_total()` only (R-10) | 4 s |
| Deletion | `delete_due_records(now, batch)`; `count_due_records(now, grace)`, `record_store_size()` and `record_store_upkeep()` for the metrics (R-12, R-08); `record_deletion_run(...)` and `delete_old_runs(now)` | 4 s |

Only the owner may run `set_insurance_total(count)`. It is used once, by hand, to seed the total after a store loss (reliability design, section 6).

No function updates a record. No role can update or select a record by ID, so a stolen writer credential cannot read records and a stolen reader credential cannot change them.

**The quality view is computed inside the store (R-02).** `grouped_counts(now)` returns only what the staff view shows (BR7.3, BR7.4):

- each group with at least 5 records, with its keys, record count, finding count, counts per rating and counts per reason;
- one "Other" row: its counts when the small groups together hold at least 5 distinct records, otherwise only the mark `fewer than 5`;
- the total of unexpired records, counted from `records`, or the mark `hidden` when "Other" is not empty and holds fewer than 5 records.

The count for "Other" is the only distinct count, and it runs over the rows of the small groups only. No row the function returns describes fewer than 5 records. The application checks the answer against the strict output schema, and the same fold is tested in memory as a second check.

**Time values are bounded by the store (R-06).** The application passes its injected clock's `now`, so the code and the tests share one clock. The store checks that value against its own clock:

- `delete_due_records`, `count_due_records` and `grouped_counts` refuse a `now` more than 5 minutes away from the store's clock, in either direction;
- `store_record` refuses a `delete_by` earlier than the store's clock plus 89 days, or later than the store's clock plus 90 days and 1 hour;
- a refusal raises an error and writes or deletes nothing. The caller answers `INTERNAL` and logs the reason code `clock_out_of_bounds`, and the alert for record-store errors fires.

The store's clock is `now()` plus an offset kept in a database setting that only the owner can change. The offset is zero in every hosted environment, and the health check fails if it is not. The automatic tests move the offset to test time-dependent behaviour against the real container.

So a stolen deletion credential can delete only records that are due, a stolen writer credential cannot keep a record past its 90 days, and a stolen reader credential cannot read expired records. This refines the decision in `nfr-design-questions.md` that the database clock is not used: the store's clock is used only as a bound, never as a value that is stored.

**Limits bound honest clients (R-09).** Each role's `statement_timeout` is set on the role. A client holding the credential can change it for its own session with `SET`, so the limit bounds honest clients only. A stolen credential could run long queries. That is a load risk, not a data risk, because the credential still reaches only its own functions. Each role also has a connection limit on the server, which caps that load: writer 20, reader 4, total reader 1, deletion 4.

**Store settings.** Statement and parameter logging are off for this database. Restore history is the shortest the product allows, at most 24 hours. No backups are made (NFR3.7). The store's routine cleanup (autovacuum, which reclaims the space of deleted rows) stays on for every table (NFR8.2). Infrastructure Design checks all four against the chosen product.

**Credentials (NFR7.7).** Each role credential is its own entry in the platform's secret store:

- The web app holds the writer and the reader credentials.
- The worker holds the writer and the deletion credentials.
- The builder's machine holds the total-reader credential for the monthly total command (Q3 A, R-10). It is kept in the builder's password manager, never in a file in the repository, and it can read the one total and nothing else. The command needs a network path from the builder's machine to the record store. That depends on the hosting choice and is handed to Infrastructure Design.

**One process holds the writer and the reader (accepted, R-09).** The web app runs both the family routes and test-set-quality's internal route, so a compromise of the web app reaches both credentials. This is accepted because, after R-02, the reader credential returns only what the staff view shows, and the writer cannot read. Infrastructure Design revisits splitting the internal route into its own process when the host is chosen.

An import-boundary lint rule keeps each client in its module:

- the writer client only in `ConsentedRecordWriter` and `InsuranceCounter`;
- the reader client only in `QualityViewQuery`;
- the total-reader client only in the monthly command;
- the deletion client only in `DeletionJob`.

**The staff check comes first (NFR7.8).** `groupedRatings` is exported only to test-set-quality. Its internal route checks the staff role with rules-access `requireRole` and logs the access, both before `QualityViewQuery` runs. An import-boundary lint rule refuses an import of `groupedRatings` from any other unit.

## 3. The session-store side of the link (NFR8.3, NFR8.4, NFR8.6; R-10, R-11)

The write token, the ratings, the plan answer, the Insurance Check flag and the rate counter live in the session store, keyed by session. contracts BR5.9 already places a ClosedSessionMarker in each owner's store when deletion starts, and keeps it for 24 hours. What the shipped interface lacks is a way to check that marker and write in one atomic step, and a time limit on each call. Change note CN-FI12 adds both.

**CN-FI12: an owner-level guarded session store (R-05).** The shipped `KeyedStore<T>` is one instance per entity type, with synchronous calls and no expiry, while the ClosedSessionMarker belongs to the owner as a whole. So the change does not put new operations on `KeyedStore<T>`. It adds one new owner-level interface beside it, in `contracts/server/store/guardedSessionStore.ts`:

| Part | Meaning |
|---|---|
| `GuardedSessionStore` | One instance per owning unit. It holds that owner's ClosedSessionMarker and every session-keyed entity of the owner, so all of them see one marker |
| `entity<T>(name, schema)` | Answers a `GuardedEntity<T>` for one session-keyed entity of the owner. The name must be in the session-keyed registry (CN-FI2) |
| `markClosed(sessionId, { now, deadlineMs })` | Records the owner's marker, which holds the session ID and the time only. It is safe to repeat: each call keeps the first `closedAt` and sets the expiry to `now` plus 24 hours |
| `isClosed(sessionId)` | True while the marker is kept |
| `deleteSession(sessionId, { now, deadlineMs })` | Removes every row of every entity of the owner for the session, except the marker, and sets the marker's expiry to `now` plus 24 hours. So the marker always outlives the last deletion by 24 hours, even after a session that stayed `ENDING` and was deleted by hand a day later (NFR3.9) |
| `GuardedEntity<T>.putIfOpen(sessionId, key, value, { deadlineMs })` | Writes only if the owner's marker is absent, in one atomic step; otherwise `SESSION_INVALID` |
| `GuardedEntity<T>.insertIfAbsentIfOpen(sessionId, key, value, { deadlineMs })` | As above, and keeps an existing value. It answers the stored value, which serves the write token (BR5.9) |
| `GuardedEntity<T>.incrementIfOpen(sessionId, key, { expiresAt, deadlineMs })` | Adds one and sets an absolute expiry from the injected clock, only if the marker is absent. It serves the rate counter |
| `GuardedEntity<T>.find`, `list`, `removeIfOpen` | Reads, and a guarded removal for clearing a rating |

Every operation is asynchronous and answers a contracts `Result`. When its deadline is reached it answers `STORE_UNAVAILABLE`, the code `STORE_POLICY` already uses for a time-out. No new error code is added. The default deadline is `STORE_POLICY.attemptTimeoutMs` (5 s).

**How it relates to the shipped guard.** `LateWriteGuard` gains an optional constructor argument, a `GuardedSessionStore`. With it, `close` calls `markClosed` and then waits for in-flight writes as today, and `isClosed` and `marker` read the store's marker, so the guard and the store never disagree. Without it, the guard keeps its own in-memory map as shipped. Existing callers are unchanged.

**Expiry.** The shipped in-memory implementation keeps an expiry time per row and removes expired rows when it reads them and in a sweep every minute. A real session store uses its own row expiry.

**Atomicity.** The in-memory implementation does each operation as one synchronous step inside its promise, so it is atomic inside one Node.js process. A real session store must do each as one atomic operation on the server, such as a transaction or a conditional write, and must cancel the operation on the server at its deadline. session-privacy's design picks the product against this interface (NFR8.6). This unit builds the interface in the contracts code with its own Bolt, as D-CD4 requires. Existing callers of `KeyedStore<T>` are unchanged, because the change only adds code.

**No unguarded writes.** feedback-insights writes session-keyed rows only through `GuardedEntity<T>`. An import-boundary lint rule refuses an import of `KeyedStore` from this unit, and a test checks that every session-keyed entity of the unit is created through `entity<T>`.

**How the token stays safe.** `deleteSessionData` calls `markClosed` first. It then waits for the in-process guard, and then deletes, all inside the 10 s budget of NFR3.3 (reliability design, section 1). Every write of this unit goes through a guarded operation, so after `markClosed` no write can land:

- the token, through `insertIfAbsentIfOpen`;
- ratings, the plan answer and the flag, through `putIfOpen`;
- the rate counter, through `incrementIfOpen`.

This holds whichever process the write comes from. The in-process guard's wait only keeps deletion from racing a write that was already accepted.

**The rate counter (R-11).** The key is the session and the minute window. The counter expires 2 minutes after its window starts, so it never outlives its use. It is in the session-keyed registry (CN-FI2) and is deleted with the session.

**What remains after deletion.** Only the owner's ClosedSessionMarker remains, for 24 hours after the last `deleteSession` call, as contracts' functional spec states. The deletion tests (S14, S19, S20, NFR14.5) check that no session-keyed row remains apart from that marker.

**Session-store copies (NFR8.6).** These are handed to session-privacy's design as conditions:

- no backup or restore history that outlives a session's deletion by more than 24 hours;
- no statement, query or key logging of session-keyed rows;
- replicas apply deletions as the main store does.

## 4. Request checks on the family routes (NFR7.4, NFR7.5, NFR7.9)

The four routes are `PUT` and `DELETE /findings/{findingId}/rating`, `PUT /plan` and `POST /insurance-interest`. Each runs its checks in this order, and the first failure answers:

1. **Origin** against our own site (D-CD8): `ORIGIN_REJECTED`.
2. **Session** from the same-site cookie through session-privacy: `SESSION_INVALID`.
3. **Rate limit:** `incrementIfOpen` on the session's counter for this minute. Above 60 the answer is HTTP 429 `RATE_LIMITED` (CN-FI10). Every call counts, including invalid ones, so a flood of bad requests is limited too.
4. **Strict schema:** enums for rating, reason and plan choice (CN-FI4), the contracts' ID form for finding IDs, unknown fields refused, a body limit of 1 KB: `VALIDATION_FAILED`.
5. **The operation** (W1 to W3).

Responses are JSON only, with `Cache-Control: no-store` and `X-Content-Type-Options: nosniff`. The routes are dynamic and never prerendered or prefetched. The screens and their content security policy belong to family-ui.

## 5. Encryption and transport (NFR7.1)

- Both stores are encrypted at rest with the product's managed encryption.
- Connections use TLS 1.2 or later with full certificate checking (`sslmode=verify-full` for the record store), and plain connections are refused on the store side.
- Infrastructure Design confirms both for the chosen products.

## 6. Logging without links (NFR7.6, NFR8.4, NFR8.5)

Logs go only through the contracts' allow-list logger, with the closed event, step and reason lists (CN-FI6). A request carries a request ID made at the route layer. No log, metric or error carries any of these:

- a session ID next to feedback;
- a record ID or the token;
- `storedHour` or `deleteBy`;
- record content.

A successful store writes no line, so nothing in the logs marks when a record was written. A log-scan test runs over every scenario.

## 7. Consent, retention and the privacy notice (NFR8.1 to NFR8.3, NFR3.7)

- `storeConsentedRecord` is wired only into session-privacy's `endSession` and is not reachable from any route.
- The record is built field by field and checked by the strict record schema, at most 64 KB (NFR8.1).
- Expired records are hidden by every function, which takes `now` from the injected application clock and refuses one more than 5 minutes from the store's clock (section 2). They are removed by the deletion job (reliability design, section 4).
- `store_record` refuses a `delete_by` outside the store's clock plus 89 days to plus 90 days and 1 hour, so no record can be stored to outlive its 90 days (section 2).
- The store's routine cleanup stays on, so deleted rows' space is reclaimed. `record_store_upkeep()` answers how long ago each record table was last cleaned, and the observability design alerts when that passes 24 hours (NFR8.2).
- The privacy notice states three things: the 24-hour restore history; that a stored record cannot be withdrawn after the session ends; and that it is deleted 90 days after storing (NFR8.2).

## 8. Location, providers, wording and accuracy (NFR9.1, NFR10.1, NFR16.1, NFR17.1, NFR19.1)

- Both stores are placed where the founder decides. No real bill reaches any environment before that decision (NFR9.1).
- The store provider is used on its standard data-processing terms with a no-training term (NFR19.1).
- The plan choices' labels pass findings-report's `checkWording` in a test (NFR17.1).
- A release that carries CN-FI7 links an approved accuracy run (NFR16.1).
- For an incident, the records name no one, and the alerts of the observability design reach the builder within 5 minutes (NFR10.1).

## 9. Threats and controls (STRIDE)

| Threat | Control in this design |
|---|---|
| Spoofing a session | Cookie resolved by session-privacy; Origin check; another session's finding is `NOT_FOUND` |
| Tampering with records or the total | No update function exists; the writer only inserts, with `delete_by` bounded by the store's clock; the total changes only by `increment_insurance_total()`, and is set only by the owner after a store loss |
| Repudiation | Not needed for anonymous feedback; staff access to the quality view is logged by test-set-quality |
| Information disclosure (linking) | Separate database; functions only, with `EXECUTE` revoked from `PUBLIC`; no time columns; token only in the session store behind guarded writes; no IDs in logs; threshold of 5 applied inside the store, so even the reader credential sees no group under 5 |
| Denial of service | Rate limit per session; body limit; 15 s stop; small pools per role (performance design); a connection limit per role on the server, because a stolen credential can lift its own `statement_timeout` |
| Elevation of privilege | Functions only, no table rights; owner not a superuser and without row-security bypass; `search_path` with `pg_temp` last; four credentials mapped to processes; staff role checked by the caller |

## 10. Security tests and the outside test (NFR7.10, NFR20.1)

These run in the automatic checks against a real PostgreSQL-compatible container (TS-9):

- each role can execute only its own functions, and a direct select, update or delete is refused;
- `PUBLIC` cannot execute any function; each function's `search_path` ends with `pg_temp`; the owner is not a superuser and does not bypass row security;
- the reader's limit is 15 s, and the other roles' limits are 4 s; each role's connection limit is as in section 2;
- the total-reader credential can run `insurance_total()` and nothing else;
- `grouped_counts` never returns a group under 5; with an "Other" of 3 records it hides both "Other" and the total; a finding with several check IDs and a record with several procedures are counted as BR7.2 says;
- a `now` more than 5 minutes from the store's clock is refused by each function that takes it, and a `delete_by` outside the bounds is refused by `store_record`;
- the clock offset is zero in the hosted settings, and the health check fails when it is not;
- read-order test (NFR7.3): 1,000 records are written in sequence, then read back as the owner in key order and in storage order; neither order matches the write order beyond what chance allows;
- routine cleanup is on for every record table, and `record_store_upkeep()` reports it;
- a guarded write after `markClosed` is refused, even from a second process using the same store; `markClosed` twice keeps the first `closedAt`; a late `deleteSession` extends the marker by 24 hours;
- every session-keyed entity of the unit is created through `entity<T>`, and no unguarded write path exists;
- the rate counter expires and is refused after close;
- headers and the order of checks are as above.

The third-party security test before launch covers the four routes, the Origin and rate-limit checks, the store roles and functions, and the separation of the two stores.

## Change notes raised by this stage

| ID | Contract | Change | Kind | Who must know |
|---|---|---|---|---|
| CN-FI12 | contracts session stores (`contracts/server/store/`, a new `guardedSessionStore.ts`), the late-write guard (`contracts/server/guard/lateWriteGuard.ts`) and contracts BR5.9 | A new owner-level `GuardedSessionStore` with `GuardedEntity<T>`, as in section 3: asynchronous guarded writes, a deadline on each call answering `STORE_UNAVAILABLE`, absolute row expiry, and an idempotent `markClosed`. The marker is kept until 24 hours after the last `deleteSession`. `LateWriteGuard` gains an optional store argument and then reads and writes the store's marker. A real session store must make each operation atomic on the server and cancel it at its deadline | Additive: a new interface and an optional argument; `KeyedStore<T>` and existing guard callers unchanged | contracts (built in this unit's Bolt), session-privacy (U2, chooses the product), every owner of session-keyed data |

## Assumptions & Open Questions

- The chosen PostgreSQL-compatible product supports `SECURITY DEFINER` functions, per-role `statement_timeout` and connection limits, a database setting only the owner can change, and turning statement logging off. Infrastructure Design confirms this. [assumption]
- The real session store, chosen by session-privacy, can make a conditional write atomic and cancel it at a time limit. Most key-value and relational stores can. If the chosen one cannot, session-privacy's design must raise it before this unit's token is stored there. [assumption]
- Hospital and city stay free text after the scrub, and rare combinations stay in the store. These remain open for counsel with ADR-008.

# Logical Components — session-privacy (U2)

This file lists the logical parts of session-privacy: where each runs, what it holds, what it shares, and what fails with it. It bridges the NFR design files and Infrastructure Design. Nothing here depends on a particular host; the session server's product, the worker host and the alerting service are chosen with hosting (OQ2), and Vercel is a working assumption only.

## Sources

- The requirements: `construction/session-privacy/nfr-requirements/` (all seven files) and their checks, `reviews/review-01.md` and `review-02.md` there.
- The design: `construction/session-privacy/functional-design/functional-spec.md` (sections 2, 11, 12), `rules.md`, `entities.md`.
- The other NFR design files in this folder.
- The contracts: `contracts/server/routes/boundary.ts`, `cookie.ts`, `contracts/server/store/guardedSessionStore.ts`, `contracts/server/jobs/scheduledJobs.ts`, `contracts/server/retry/policies.ts`, `contracts/server/log/`.
- The answers Q1 to Q4 and the points applied directly: `nfr-design-questions.md` in this folder.
- The design check: `reviews/review-01.md` in this folder (R-01 to R-13).

## 1. Components

| Component | Runs in | Does | Holds | NFRs |
|---|---|---|---|---|
| SessionRoutes (route handlers) | App process | The nine session route operations and the probe route under `app/api/**`, on the family boundary in its real order (security-design section 5): `no-store`, Origin, cookie present, `resolveSession` with the deadline and the route's purpose, gate, rate count, body size, strict schema, activity (end routes declare `activity: false`), the operation, the answer; the cookie through `cookie.ts`; the boundary's new `deadlineMs`, `resolvePurpose` and `onOutcome` (run in `after()`, counting every outcome including boundary failures) as contract change notes (review-01 R-04); the 10 s deadline of the end routes and `after()` for attempts in flight | Nothing between requests | NFR1.1 to NFR1.5, NFR7.4, NFR7.5, NFR7.7, NFR7.8 |
| SessionService | App process; worker process | The C7 operations (`startSession`, `resolveSession`, the consent and declaration writes, `lockAnswers`, `touchActivity`, `idleStatus`, `recordStorageConsent`, `discardEverything`, `isLive`, `betaConsentFor`); the gates; the idle computation with the injected clock | Nothing between calls | NFR2.1, NFR3.4, NFR3.10 to NFR3.12, NFR7.6, NFR7.9, NFR8.1, NFR8.5, NFR8.6 |
| EndingRunner | App process (a family request's ending); worker (sweep slots, `continue-endings`) | W11 from recorded progress under the claim: cancel, record step, owners in parallel, own entries. Takes the claim **only when it is free or expired**; a Discard or "Start a new check" that finds a live claim records the override, waits for the holder by re-reading every 500 ms, and answers truthfully, never taking the claim over (review-01 R-02). Own store calls are capped by the deadline; attempts on other units keep their own policy limits and start only before the answer (R-13). After an attempt it sets `next_attempt_at`; the sweep's per-run worked set stops it running the same session twice in one run (R-01). Releases the claim after in-flight attempts are recorded | The claim token of the session it runs | NFR3.5, NFR3.6, NFR3.8, NFR3.9, NFR8.4 |
| SessionStore (store adapter) | App and worker, through `pg` | Every statement on `session_privacy`: conditional writes with `revision` and claim token, the sweep selections on partial indexes (claim query excludes the run's worked set and sessions whose `next_attempt_at` is in the future), the rate-count upsert with its cascading key, the counters. Each call runs in an explicit transaction that first sets `set_config('statement_timeout', <ms left>, true)`, so the server stops the statement when the deadline passes (review-01 R-05) | Pools: 5 per app process, 12 in the worker | NFR1.1 to NFR1.4, NFR3.2, NFR3.11, NFR7.1, NFR7.2, NFR14.2, NFR14.6, NFR14.7 |
| IdleSweepJob | Worker, every 60 s under case-processing's run lock | Marking (no claim, `preparationStatus` 10 at a time at 2 s; sessions skipped with an alert are taken last, ordered by `idle_skipped_at`, R-10), housekeeping, the 10 ending slots with 5 reserved, the in-memory worked set of the run (R-01), the abort signal | The run's deadline and its worked set | NFR1.6, NFR3.4 to NFR3.7, NFR3.13, NFR14.3, NFR14.4 |
| CountersEmitter (part of the sweep's housekeeping) | Worker | Reads and deletes finished call minutes in one statement and emits `session-privacy.calls`; sums the last ten start minutes for the surge with `alert_state`; deletes old start minutes; sends the gauges | Nothing | NFR3.1, NFR18.1, NFR18.4 |
| GuardedStoreLibrary | Contracts library, used in the app and worker by each owner with its own `_app` and `_worker` roles | The PostgreSQL `GuardedSessionStore`: one transaction per operation with `set_config('statement_timeout', …, true)` (R-05), advisory lock against closing, rows read in `seq` order with expired rows filtered out on read (R-07); the owner-schema migration template with the owner role pattern (R-09) and `remove_expired()` | Nothing | NFR7.3, NFR8.3 |
| OwnerExpiry (inside each owner schema) | The session server | `remove_expired()`: takes no argument and uses the server's `now()`; `SECURITY DEFINER`, owned by `session_<owner>_owner`, with a fixed `search_path` and schema-qualified names; EXECUTE revoked from PUBLIC and granted only to `session_privacy_worker`; deletes at most 1,000 expired rows and returns only the count; called by the sweep (review-01 R-03) | Nothing | NFR7.3, NFR14.5 |
| OperatorCommands | A shell on the worker host, from the worker's build | `stuck-endings` lists ENDING sessions of 1 hour or more on the terminal only; `continue-endings` runs EndingRunner for one listed session or `--all`; worker role; counts-only logs; refuses non-ENDING sessions | Nothing | NFR3.9, NFR7.10, NFR10.1 |
| ChunkPreCheck (`checkChunk` in document-intake, added by U2's change) | App process | document-intake's own step-1 checks and `detectFormat` on the first bytes; stores no bytes; marks an unsupported file `refused` | Nothing | NFR7.9 |
| session_privacy schema | The session server | The tables and indexes of security-design section 1, behind the app, worker and migration roles | Session rows until the session ends; counters up to 15 minutes | NFR7.1, NFR7.2, NFR8.1, NFR8.3, NFR14.5 |

## 2. Shared resources

| Resource | Shared with | How sharing is bounded |
|---|---|---|
| The session server | document-intake, case-processing, and each owner schema (feedback-insights first) | One schema and role set per unit; this unit's pools capped (5 per app process, 12 in the worker); each owner's pools capped (2 per app process, 5 in the worker, R-09), about 7 connections per app process and 17 in the worker in all (scalability-design section 6); per-role statement, lock and idle-transaction limits; whole-server copy settings (security-design section 4) |
| The worker process | Every unit's scheduled jobs | case-processing's non-awaiting driver and run lock; the sweep's 55 s budget |
| case-processing (`preparationStatus`, `progress`, `cancel`) | family-ui and case-processing itself | 10 calls at a time from the marking pass, each 2 s; cancel 5 s |
| Every owner's `deleteSessionData` | Each owner's own callers | At most one attempt per owner per session at a time (the claim); at most 30 sessions started a run |
| The log and alert service | Every unit | Names, codes, counts and times only |

## 3. Failure domains and blast radius

| Failure | What it affects | What happens | NFR |
|---|---|---|---|
| The session server is slow | Every family request (all resolve a session) | Calls capped by their deadlines; 503 answers; end routes answer 503 before the ENDING write, never `deleted: false`; the sweep stops starting work at 45 s | NFR3.2, NFR1.5, NFR1.6 |
| The session server is down | The whole family service | 503 everywhere; the probe fails; nothing is answered as live or ended; endings wait | NFR3.1, NFR3.2, NFR3.12 |
| The session server is lost | Every live and ending session | Empty schemas within 2 hours; old cookies 401; each owner removes rows of sessions that no longer exist | NFR3.3 |
| One owner is down | Endings only (not live sessions) | That owner retried at the sweep's cadence; other owners confirm in parallel; new endings still get first attempts within 2 minutes; page at 1 hour | NFR3.5, NFR3.9 |
| The job cancel fails | Endings of sessions with a job | No owner asked until it succeeds; recorded as an attempt so it cannot block new endings (R-15) | NFR3.5, NFR3.9 |
| `preparationStatus` fails or is slow | Idle ends only | Treated as paused; skipped with an alert; the 2-hour ceiling still applies | NFR3.7 |
| An app process stops mid-ending | That one session | Its claim expires within 2 minutes; the sweep continues from recorded progress | NFR3.8 |
| A Discard arrives while another runner holds the claim | That one session | The override is recorded and the holder is left to finish; the Discard waits and answers "…are being deleted." if the holder is not done in time (R-02) | NFR3.8, NFR1.5 |
| The worker stops | Idle ends and continued endings | Restarted by the host; runs resume on any worker via the run lock; requests past 30:00 still refused | NFR3.4, NFR3.13 |
| A page script floods one session | That session | 429 after 60 calls a minute on the five refusable routes | NFR7.7 |
| A flood of new sessions | Store load | The start-surge alert; no per-visitor data | NFR18.4 |

## 4. Isolation strategy

- The app holds only the app role, and the worker holds the worker role. Neither can change the schema or read another unit's tables. The worker can only call each owner schema's count-returning `remove_expired()`: it has USAGE on the schema and EXECUTE on that one function, and no table rights. The configuration check uses its own login, `session_privacy_check`, which can read settings and replication views and no tables (R-12).
- Each owner's session rows sit in its own schema behind its own role and the shared library (Q2 A).
- Endings are fenced by the claim token, and family writes by `revision`. Sessions never lock each other.
- The operator commands have no network surface and need the worker's credentials, which exist only on the worker host.

## 5. For Infrastructure Design

- **The session server:** PostgreSQL-compatible, in the founder's chosen location, with TLS 1.2 or later, the whole-server settings of security-design section 4, and a connection limit that fits every unit's pools. The fallback is a separate instance (possibly paid).
- **Roles:** `session_privacy_app`, `session_privacy_worker`, `session_privacy_migrate` and the check-only login `session_privacy_check`, with their per-role limits. Credentials come from the secret store.
- **Owner schemas:** one per owner (first `session_feedback_insights`) with the roles `session_<owner>_owner` (no login), `_app` and `_worker` and their 5 s, 2 s and 10 s limits, created by the owners' migrations.
- **Hosts:**
  - an app host that runs `after()` callbacks before a graceful stop;
  - the worker host from case-processing's design, which gives the builder a shell for the operator commands;
  - `NEXT_TELEMETRY_DISABLED=1` everywhere.
- **The alerting service:** absence and ratio rules over logged gauges, and paging. The paid need, if any, is stated then.
- **Runbooks:**
  - the restore runbook of reliability-design section 11;
  - the configuration check of security-design section 4, run in Build and Test and at each deploy.

## 6. Founder items carried forward (for the approval step)

The full list is in security-design.md ("Founder items carried forward"). In short:

- the wording approval and the counsel check;
- the beta decline and the third screen;
- the "has passed away" wording;
- the lock residual;
- the stored-record residual;
- the record window, now 4 s (the writer role's limit) rather than 8 s;
- a discard that meets a running ending waits for it, so "…are being deleted." is shown more often (review-01 R-02);
- Discard and "I'm done" never refused;
- the whole-server copy settings and their possible paid fallback;
- the BR6.4 cadence;
- the 503 before the ending write;
- other owners' clean-up after a store loss;
- the 7 s wait for "Start a new check";
- nothing family-facing before family-ui.

## Added beyond the answers (for the approval step)

- ChunkPreCheck shown as a component of document-intake built by this unit's change (section 1).
- The blast-radius table (section 3), including the row for a Discard that meets a held claim (R-02).

## Assumptions & Open Questions

- The store product, the worker host, the app host and the alerting service are chosen with hosting (OQ2). [assumption]
- The app host runs `after()` callbacks; if not, endings started by family requests rely on the claim expiring, which still meets every bound (performance-design section 3). [assumption]

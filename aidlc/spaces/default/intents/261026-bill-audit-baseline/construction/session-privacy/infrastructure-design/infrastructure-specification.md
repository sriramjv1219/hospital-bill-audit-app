# Infrastructure Specification — session-privacy (U2)

session-privacy owns the session store: the `session_privacy` schema, the owner schemas that other units use through `GuardedSessionStore`, the session routes in the app, and the idle sweep that runs in case-processing's long-lived worker. This specification says:

- what the shared session server must provide (its whole-server copy settings, roles, per-role limits and connection total);
- what the app host and the worker host must provide for this unit;
- the four corrections carried from the NFR Design (R-14 to R-17), for the Code Generation plan;
- the restore runbook, the paid needs and the founder items.

Hosting and data residency are not decided (OQ1, OQ2), and nothing is deployed until they are (`team.md`). So this specification names the kind of each resource and the properties the chosen host must provide, written as hosting-checklist rows, not products. Vercel is a working assumption only, and no row depends on it or on any other named host. Concrete services are picked, and the infrastructure is described in code, once hosting is decided.

## Sources

- The answers Q1 to Q4, the settled list and the points applied directly: `infrastructure-design-questions.md` in this folder.
- The NFR Design: `construction/session-privacy/nfr-design/` (`security-design.md` sections 1 to 4 and 11 and "Founder items carried forward"; `performance-design.md` sections 1 to 3; `scalability-design.md` section 6; `reliability-design.md` sections 3, 4, 10 and 11; `observability-design.md`; `logical-components.md` section 5) and its check `nfr-design/reviews/review-02.md` (R-14 to R-17).
- The requirements: `construction/session-privacy/nfr-requirements/` (NFR1.1 to NFR21.1).
- Behaviour: `construction/session-privacy/functional-design/functional-spec.md` (W10 to W14, sections 11 and 12); the SessionPrivacy component in `inception/domain-design/components.md`; C1, C6, C7 and the time-limit table in `inception/contract-design/contract-summary.md`.
- The server this unit shares and its existing rows: `construction/document-intake/infrastructure-design/infrastructure-specification.md` ("Intake record store settings") and `construction/case-processing/infrastructure-design/infrastructure-specification.md` ("Processing record store settings", "Worker host settings", "Test time scale").
- The first owner's expectations of the session store: `construction/feedback-insights/infrastructure-design/infrastructure-specification.md` (the "Session store" rows: CN-FI12 operations atomic on the server and cancelled at their deadline; no copy more than 24 hours past a session's deletion).

## Deployment

| Facet | Choice | Rationale |
|---|---|---|
| Compute model | The nine session route operations and the probe route (`POST /probe/session`) run in the Next.js app's server processes, as REST route handlers under `app/api/**`. The idle sweep (marking, housekeeping, counters, the 10 ending slots) runs in case-processing's long-lived worker every 60 s under its run lock. The operator commands `stuck-endings` and `continue-endings` run from the worker's build in a shell on the worker host | logical-components section 1; case-processing Infrastructure Design Q3 A |
| Process count | The app's own count (up to 4 app processes counted while an app deploy overlaps: two running and two starting, as case-processing counts). The worker: one at the pilot, two at 10x, up to three while a worker deploy overlaps | Applied directly (connection limits); case-processing scalability |
| Credentials per process | App: `session_privacy_app` and each owner's `session_<owner>_app`. Worker: `session_privacy_worker` and each owner's `session_<owner>_worker`. Migration step: `session_privacy_migrate` and each owner's migration login. Configuration-check step: `session_privacy_check` only. Each comes from the secret store at start-up | security-design sections 2 and 3; applied directly (secrets) |
| Work after the answer | Next.js `after()` finishes deletion attempts already in flight and the outcome hook's counter write. A "preferred" hosting row, not a must-have (Q4 A). On a host without it, the claim expires (2 minutes) and the sweep continues the ending within about 3 minutes; the outcome hook then runs before the answer (see "App host settings") | Q4 A; performance-design section 3; NFR1.5, NFR3.6 |
| Deploys | The app: the host's own rolling or start-first deploy, with a graceful stop that lets `after()` work finish. The worker: case-processing's start-first deploy; on the stop signal the sweep's abort signal starts nothing new, lets attempts in flight finish (at most 10 s), records them and releases its claims | NFR3.13; reliability-design section 10 |
| Networking | The session server accepts connections only from the app, the worker, the migration step and the configuration-check step, over TLS 1.2 or later with `sslmode=verify-full`, with no public address where the host allows it. The worker has no inbound port except the host's private health check; the operator shell is reached only through the host's own console | NFR7.1, NFR7.10 |
| Ingress | The session routes are served over TLS 1.2 or later as part of the family app, behind the family boundary (`no-store`, Origin check on every state-changing route, cookie, gates, the 60-a-minute rate count, 4 KB bodies) | security-design section 5; NFR7.4, NFR7.7 |
| Storage | The `session_privacy` schema and one schema per owner (first `session_feedback_insights`) on the shared PostgreSQL-compatible server of document-intake and case-processing. No cache, in the process or shared. Nothing is kept on the app's or the worker's disk | Settled (NFR Requirements Q2 A, NFR Design Q2 A and Q3 A); `team.md` Code Style |
| Environments | See "Environments" below | Applied directly; NFR9.1 |
| Region | The one region the founder decides, for the session server, the app, the worker and the logging service | NFR9.1; performance-design budgets assume one region |
| Infrastructure as code | The server's whole-server settings, the bootstrap of the `session_privacy` schema, the owner schemas and the check login, the app host's stop grace and the worker host's shell access are described in code in the repository once the host is chosen, and checked by the automatic checks. No console changes in production; the console-only settings are checked by hand (cicd-pipeline.md, section 3). The tool is the host's own or an open-source one with a free plan | `team.md`; org guardrails |
| Resource sizing | Store: a few kilobytes per session, a few megabytes at 10x (NFR14.5). Connections: see "Connection total" below. Worker: this unit's share is the sweep's 12 connections and a few megabytes of memory inside case-processing's worker sizing | scalability-design sections 1, 4 and 6 |
| Schema changes | A numbered SQL sequence `migrations/session-privacy/` with its own migrations table, applied by the same migration step as the other units under `session_privacy_migrate`. Each owner applies the owner-schema template through its own sequence (first `migrations/session-feedback-insights/`) under its own migration login | Applied directly (schema changes) |
| Backups and recovery point | None: the shared server already has backups, point-in-time history and snapshots off (document-intake's must-have row), which is stricter than NFR8.3's "at most 24 hours". A lost store is replaced by an empty one within 2 hours; old cookies then answer 401 | NFR3.3, NFR8.3; reliability-design section 11 |
| Region failover | None. One region; an empty store within 2 hours instead | NFR3.3; cost |

### Environments

| Environment | Session store | `APP_BUILD_PROFILE` | Data |
|---|---|---|---|
| Jest code tests | The in-memory session store and `GuardedSessionStore` | `test` | Synthetic only |
| Database job and nightly run (CI) | A throwaway PostgreSQL started in the run (`npm run test:db:up`), migrated from empty; a throwaway PgBouncer in transaction mode for the pooler run | `test` | Synthetic only; credentials made inside the run |
| Local development and Playwright | The in-memory stand-ins | `skeleton` | Synthetic only |
| Staging | Its own session server (shared with document-intake and case-processing), its own credentials and worker | `launch` | Synthetic only until the founder decides residency and hosting |
| Production | Its own session server, credentials and worker | `launch` | No real bill before the founder decides residency and hosting (NFR9.1) |

In `launch` the in-memory session store is refused at start-up; only the PostgreSQL store runs. Staging and production differ only in their own server, credentials and worker, never in topology.

## Infrastructure Services

| Service | Role | Configuration | Notes |
|---|---|---|---|
| Session server | Database | document-intake's shared PostgreSQL-compatible server (major version 15 or later), one per environment, holding `document_intake`, `case_processing`, `session_privacy` and the owner schemas. See "Session server settings", "Roles and per-role limits" and "Connection total" | Settled. A must-have hosting row, already listed by document-intake and case-processing; this unit raises its connection row and adds the copy settings |
| `session_privacy` schema | Database schema | The tables and partial indexes of security-design section 1, owned by `session_privacy_migrate`, behind the app, worker and check roles | Session rows until the session ends; counters up to 15 minutes |
| Owner schemas | Database schemas | One per owner (first `session_feedback_insights`): `closed_session`, `guarded_row` and `remove_expired()`, from the contracts library's template, owned by `session_<owner>_owner` | Each owner's own migrations; see "Owner schemas" |
| App host | Compute | The Next.js app's server processes; see "App host settings" | `after()` preferred (Q4 A) |
| Worker host | Compute | case-processing's worker host; see "Worker host additions" | The sweep and the operator shell |
| Secret store | Secrets | Per environment, per identity: see "Secrets" | Applied directly |
| Connection pooler | Pooling | Only if the host runs short-lived app instances: transaction mode, connecting as each role so the role's limits apply; a pool of 1 per role per instance. The worker, the migration step and the configuration check connect directly. Works with this unit because of the R-17 correction (unnamed statements only); see "Pooler compatibility" | The product's own pooler, or open-source PgBouncer; free |
| Logging and alerting service | Logs, metrics, alerts | The same service as the other units: the closed-list events and gauges of observability-design at info level and above, kept 30 days; the alerts of monitoring-design paging the builder; the weekly founder summary | Product chosen with hosting. If its free plan has no absence, ratio or count rules, that is the paid part, stated when it is chosen |
| External probe | Synthetic check | The shared probe already starts a probe session (`POST /probe/session`, marked `is_probe`) every 5 minutes, uses it and ends it with `DELETE /session`. No new probe | Applied directly; reliability-design section 1 |
| Dashboard | One dashboard | The panels of monitoring-design | Free tier preferred |
| Queue, cache, scheduler, CDN | Not provisioned | Endings are rows in `session`; no session data is cached anywhere (BR1.6, `team.md`); the sweep runs on case-processing's 60 s scheduler with the run lock; every answer is `no-store` | |

### Session server settings (whole-server copy settings)

Point-in-time history, log archives and replicas cover the whole server, so these are set on the shared server and also apply to document-intake's and case-processing's schemas (NFR Design Q3 A; founder item).

| Setting (PostgreSQL name or the product's equivalent) | Value | How it is checked | Requirement |
|---|---|---|---|
| Automated backups, point-in-time recovery, snapshots, copies to another region | Off (document-intake's must-have; stricter than "at most 24 hours") | Console only: the hand checklist (cicd-pipeline.md, section 3) | NFR8.3 (a); NFR3.3 |
| Write-ahead-log archive (`archive_mode`, or the product's log retention) | Off, or kept at most 24 hours where the product needs it for its own availability | `SHOW archive_mode` where visible; otherwise the hand checklist | NFR8.3 (a) |
| Replicas | Only streaming replicas that apply changes at once (`recovery_min_apply_delay = 0`); no delayed replica; no logical replication, publication or change feed | `pg_replication_slots` has no `logical` row; `pg_publication` empty; `SHOW recovery_min_apply_delay` on each replica; otherwise the hand checklist | NFR8.3 (c) |
| Database branching, forks or clones offered by the product | Not used; none kept | Hand checklist | NFR8.3 |
| `log_statement` | `none` | `SHOW` | NFR8.3 (b), NFR8.2 |
| `log_min_duration_statement`, `log_duration` | `-1`, `off` | `SHOW` | NFR8.3 (b) |
| `log_error_verbosity` | `terse` | `SHOW` | NFR8.3 (b) |
| `log_min_error_statement` | `panic` | `SHOW` | NFR8.3 (b) |
| `log_lock_waits` | `off` | `SHOW` | NFR8.3 (b) |
| `auto_explain` and other query-capture extensions; the product's own query-insight or statement-capture features | Not loaded; off | `SHOW shared_preload_libraries`, `session_preload_libraries`; `pg_extension`; the product's features on the hand checklist | NFR8.3 (b) |
| Server log retention and export | Kept at most 30 days; not exported anywhere outside the logging service | Hand checklist | NFR8.2 |
| `ssl`, `ssl_min_protocol_version` | On; `TLSv1.2`; plain connections refused | `SHOW`; a plain connection attempt from the check step is refused | NFR7.1 |
| Encryption at rest | The product's managed encryption with the provider's key service | Hand checklist | NFR7.1 |
| Isolation | READ COMMITTED (the default) | `SHOW default_transaction_isolation` | NFR3.11, NFR14.6 |
| Server connection limit | At least 200 (see "Connection total") | `SHOW max_connections` | NFR14.7 |

If the chosen product cannot be set this way for the whole server, the fallback is a separate server instance for the `session_privacy` and owner schemas with these settings, possibly paid (NFR Design Q3; founder item).

### Roles and per-role limits

| Role | Login | Used by | Rights | Statement / lock / idle-in-transaction timeout | Per-role connection limit |
|---|---|---|---|---|---|
| `session_privacy_migrate` | Yes, deploy only | The migration step | Owns `session_privacy`; DDL; creates `session_privacy_app` and `session_privacy_worker` (created with the right to create roles by the bootstrap) | None during the migration step | 2 |
| `session_privacy_app` | Yes | App processes | The grants of security-design section 2; no right on any other schema | 5 s / 2 s / 10 s | 20 (5 per app process, up to 4 app processes) |
| `session_privacy_worker` | Yes | The worker's sweep and endings; the operator commands | The app role's grants plus `SELECT, DELETE` on the two counter tables and `SELECT, INSERT, UPDATE` on `alert_state`; `USAGE` on each owner schema and `EXECUTE` on its `remove_expired()` only | 5 s / 2 s / 10 s | 38 (12 per worker, up to three workers, plus 2 for an operator command) |
| `session_privacy_check` | Yes, check step only | The configuration check | Member of `pg_read_all_settings` and `pg_monitor`; no table rights. Created by the bootstrap, because granting `pg_monitor` needs the server's administrative login | 5 s / 2 s / 10 s | 1 |
| `session_<owner>_owner` | No | — | Owns the owner schema's two tables and `remove_expired()`; not a superuser | — | 0 |
| `session_<owner>_app` | Yes | App processes (the owner's code) | `SELECT, INSERT, UPDATE, DELETE` on the owner's two tables | 5 s / 2 s / 10 s | 8 (2 per app process, up to 4) |
| `session_<owner>_worker` | Yes | The worker (the owner's `deleteSessionData` called by the sweep); an operator command | The same | 5 s / 2 s / 10 s | 17 (5 per worker, up to three, plus 2 for an operator command) |
| The owner's migration login | Yes, deploy only | The migration step | Member of `session_<owner>_owner` | None | 2 |

The conditions a grant cannot express ("only this session", "only while ACTIVE", "only with the current revision", "only with the current claim token") are in each statement's `WHERE` clause and checked by the store tests (NFR3.11). feedback-insights' consented-record writer role keeps its existing 4 s server limit, with no override (NFR8.5).

### Connection total (applied directly)

| Unit | Roles | Limit |
|---|---|---|
| document-intake | `di_web` 26, `di_worker` 6, `di_migrate` 2 | 34 |
| case-processing | `cp_job` 18, `cp_operations` 24, `cp_migrate` 2 | 44 |
| session-privacy | app 20, worker 38, migrate 2, check 1 | 61 |
| First owner (feedback-insights) | `session_feedback_insights_app` 8, `_worker` 17, migration login 2 | 27 |
| All units | | 166 |
| The product's reserved and administrative connections | | about 10 |
| **Server connection limit** | 166 plus reserved, with room for one more owner schema (27) | **at least 200** |

The server's size row in document-intake's settings is raised from case-processing's "at least 100" to at least 200. Every further owner schema adds 27, and its Infrastructure Design re-checks the total. Some free plans allow fewer direct connections. If the chosen plan does, either the app reaches the server through a transaction-mode pooler (the worker, migrations and check still connect directly; the direct connections are then about 100 at three workers: 91 worker connections across the units, 8 migration and 1 check) or the larger limit is the paid part; the hosting decision says which.

### Owner schemas

| Item | Setting | Requirement |
|---|---|---|
| Schema | `session_<owner>`, first `session_feedback_insights`, on the session server | NFR7.3; NFR Design Q2 A |
| Created by | The bootstrap (infrastructure code, administrative login) creates the schema, `session_<owner>_owner` (no login) as its owner and the owner's migration login as a member. The owner's migrations then create `_app` and `_worker`, the two tables from the contracts template, `remove_expired()`, and the grants to `session_privacy_worker` | security-design section 3 |
| Order | After `migrations/session-privacy/`, which creates `session_privacy_worker`, so the owner's `GRANT EXECUTE … TO session_privacy_worker` succeeds | security-design section 2 |
| `remove_expired()` | No argument; the server's `now()`; `SECURITY DEFINER`; `SET search_path = pg_catalog, session_<owner>, pg_temp`; at most 1,000 rows a call; returns only the count; `EXECUTE` revoked from `PUBLIC` and granted to `session_privacy_worker` only | NFR7.3, NFR14.5 |
| Access boundary | session-privacy's roles have no right on an owner's tables; the owner's roles have no right on `session_privacy` | NFR7.2, NFR7.3 |

### Pooler compatibility (R-17)

| Feature this unit uses | Scope | Works in a transaction-mode pooler |
|---|---|---|
| Unnamed statements with bound parameters (no named prepared statements) | One statement | Yes (the R-17 correction) |
| `set_config('statement_timeout', $ms, true)` | Transaction | Yes |
| `pg_advisory_xact_lock` and `pg_advisory_xact_lock_shared` | Transaction | Yes |
| `FOR UPDATE SKIP LOCKED`, conditional `UPDATE … RETURNING`, `INSERT … ON CONFLICT` | Statement | Yes |
| Role-level `ALTER ROLE … SET` timeouts | Connection log-in | Yes, when the pooler connects as each role |
| Session-level `SET`, session advisory locks, `LISTEN`/`NOTIFY`, temporary tables, `WITH HOLD` cursors | Session | Not used by this unit's store code or by `GuardedSessionStore`; a check in the store tests fails if one appears |

### App host settings

| Facet | Setting | Requirement |
|---|---|---|
| `after()` callbacks | Preferred (Q4 A): the host runs `after()` callbacks to their end after the response, and before a graceful stop | NFR1.5, NFR3.6, NFR3.13 |
| Fallback without `after()` | The end routes still answer within 10 s. Attempts still running at the answer stop with the process; their claim expires within 2 minutes and the sweep continues the ending within about 3 minutes. The route boundary's outcome hook runs before the answer instead of in `after()` (one single-row upsert, about 1 to 2 ms), set by one start-up setting so the good-call counts are not lost. The hosting decision records which applies | Q4 A; NFR3.1, NFR18.1 |
| Stop grace | At least 15 s between the stop signal and a forced stop, so an attempt in flight (at most 10 s) is finished and recorded | NFR3.13 |
| Rendering | Every session route is rendered per request; none prerendered, cached or prefetched | `team.md` Code Style; NFR7.4 |
| Environment | `NODE_ENV=production`, `APP_BUILD_PROFILE=launch`, `NEXT_TELEMETRY_DISABLED=1`, the secret store's references; no secret in the image or in plain environment values | NFR21.1; applied directly |
| Disk | Nothing of this unit written to disk | NFR8.1 |

### Worker host additions (on top of case-processing's "Worker host settings")

| Facet | Setting | Requirement |
|---|---|---|
| Operator shell | A shell on the worker host for `stuck-endings` and `continue-endings`, reached only through the host's own console, with the builder's sign-in and two-step check. No public SSH port | Applied directly; NFR7.10 |
| Shell recording | The host may log who opened a shell and when. Terminal output is not recorded or kept anywhere, because the commands print session IDs to that terminal only | NFR7.10, NFR8.2 |
| Shell idle limit | The shell closes after at most 15 minutes without input | Added (NFR7.10) |
| Credentials in the shell | The worker's own `session_privacy_worker` and owner worker credentials, read from the secret store by the command; never typed or pasted | NFR7.10 |
| Connections | The sweep's pools (12 for this unit, 5 per owner) within case-processing's worker; an operator command opens at most 2 more per role | Connection total |
| Clock | Every claim, `next_attempt_at`, idle and expiry time is the store's own `now()`, so a worker clock off by seconds changes nothing | reliability-design sections 3 and 4 |

### Secrets

| Secret (per environment) | Readable by | Never readable by |
|---|---|---|
| `session_privacy_app` | App processes | Worker, CI |
| `session_privacy_worker` | Worker processes (including the operator commands on the worker host) | App, CI |
| `session_privacy_migrate`; each owner's migration login | The migration step only | App, worker |
| `session_privacy_check` | The configuration-check step of the release workflow (and the Build and Test run against the test environment) | App, worker |
| `session_<owner>_app` | App processes | Worker |
| `session_<owner>_worker` | Worker processes | App |

Every credential comes from the platform's secret store at start-up; nothing is in the repository, the image or plain environment values. Start-up refuses to run when a credential the process does not need is present. Rotation: change it in the secret store, then restart the processes start-first; at once on any suspicion of a leak (`team.md`).

### Test time scale (Q2 A)

The `test` profile scales this unit's durations through the same contracts configuration module and the same factor that case-processing's worker uses (`CASE_PROCESSING_TIME_SCALE`, 1/10 in the database job). One factor keeps the sweep's run lock, its interval and the claim in step. Durations in SQL are passed as parameters, never written as literals.

| Duration | Real | At 1/10 |
|---|---|---|
| Sweep interval (through case-processing's scheduler) | 60 s | 6 s |
| Claim length | 2 minutes | 12 s |
| Sweep start window, run budget, per-session budget | 45 s, 55 s, 15 s | 4.5 s, 5.5 s, 1.5 s |
| Owner attempt limit; waits | 10 s; 1, 2, 4, 8, 16 s, then 60 s | 1 s; 0.1, 0.2, 0.4, 0.8, 1.6 s, then 6 s |
| Job cancel; `preparationStatus` | 5 s; 2 s | 0.5 s; 0.2 s |
| End-route deadline, answer by, "Start a new check" wait | 10 s, 9.5 s, 7 s | 1 s, 0.95 s, 0.7 s |
| Re-read of `owners_confirmed` by a waiting request | 500 ms | 50 ms |
| `next_attempt_at` due tolerance (R-16) | 5 s | 0.5 s |

The idle limits (1,500 s, 1,800 s, 7,200 s) are not scaled: they are tested with the injected fake clock in Jest (NFR3.4, NFR20.2). The nightly run uses scale 1. Q2 A gave a 6 s claim and a 10 s sweep as an example; the one shared factor gives 12 s and 6 s, so the claim still outlasts one attempt plus one wait (2.6 s at 1/10).

## Corrections to the NFR Design (Q1 A)

The NFR Design files are frozen, so these corrections are recorded here and applied by the Code Generation plan. Each has its test in cicd-pipeline.md, section 2.

| Point | Correction | Test |
|---|---|---|
| R-14 | The alert de-duplication paragraph of observability-design section 4 is corrected: `owners_alerted` records which owners have already raised **`alert.owner-delete-failed`**, which is raised once per owner per ending, when that owner's sixth counted attempt fails (reliability-design section 5). `alert.session-privacy.deletion-pending` is raised by an end route each time it answers `deleted` false, and is not de-duplicated per owner. The columns are in security-design **section 1**, not section 2. monitoring-design.md uses the correct names | The de-duplication test: two runners ending the same session raise `alert.owner-delete-failed` once per failing owner and `alert.job-cancel-failed` once |
| R-15 | A Discard or "Start a new check" (or a retried "I'm done") that waits on another runner and finds the session row gone answers `deletionConfirmed: true` (`deleted` true; `previousDeleted` true for "Start a new check"). The holder deletes the row only after every owner has confirmed (W11 step 5), so a missing row, after this request resolved the session, means deletion is confirmed. The same holds when the override or claim write finds the row already gone. No `deletion-pending` alert is raised then | The two-process test: the holder finishes during the wait; and the holder finishes between the request's resolve and its override write. Each answers `deleted` true and raises no alert |
| R-16 | The `next_attempt_at` filter and the run's worked set apply to the sweep only (and `continue-endings`). A family request takes a claim that is free or expired regardless of `next_attempt_at`. After a failed job cancel, `next_attempt_at` is now plus the next wait (1, 2, 4, 8, 16 s, then 60 s), counted in a new `cancel_attempts` column of the session row. After an owner's sixth counted attempt, it is now plus 60 s (the next sweep run). The sweep's filter allows a due tolerance of 5 s (`next_attempt_at <= now() + 5 s`), so a 60 s wait is always reached by the next run despite tick jitter | Two tests: a Discard on a backing-off session that nobody holds takes the claim and makes its attempts; after a failed cancel and after a sixth owner attempt, `next_attempt_at` has the stated value and the next run (or the next but none later) takes the session |
| R-17 | The store adapter and `GuardedSessionStore` use unnamed statements only (no `name` on `pg` queries), so they work behind a pooler in transaction mode. This replaces "statements are prepared once per connection (named `pg` queries)" in performance-design section 1; the extra parse costs well under a millisecond per statement. `set_config(..., true)` and `pg_advisory_xact_lock` are transaction-scoped and work there too | A step of the database job runs the store tests through a throwaway PgBouncer in transaction mode with named prepared statements turned off (`max_prepared_statements = 0`); a test fails if a named statement or a session-scoped feature is used |

The family request's claim (R-16), as a sketch:

```sql
-- A family request's runner takes the claim only when free or expired (no next_attempt_at
-- filter, no worked set). Zero rows: another runner holds it; record the override and wait.
UPDATE session_privacy.session
SET ending_claim_token = ending_claim_token + 1,
    ending_claim_until = now() + make_interval(secs => $2), last_attempt_at = now()
WHERE session_id = $1 AND state = 'ENDING'
  AND (ending_claim_until IS NULL OR ending_claim_until < now())
RETURNING ending_claim_token;
```

## Restore runbook (open item R-11)

There are no backups. The target is an empty, working store within 2 hours (NFR3.3).

| Step | Action | Who |
|---|---|---|
| 1 | Create an empty server, or drop and recreate the lost schemas, with the whole-server settings above | Builder, through the infrastructure code |
| 2 | Run the bootstrap, then the migration step: document-intake, case-processing, `migrations/session-privacy/`, then each owner schema's sequence | Migration step |
| 3 | Run the configuration check; tick the hand checklist | Release workflow |
| 4 | Point the app and the worker at it (restart start-first) | Builder |
| 5 | Check: a probe session starts and ends; `session.sweep` arrives within 2 minutes; old cookies answer 401 | Post-deploy checks |
| 6 | Other owners clean up rows of sessions that no longer exist: document-intake through `isLive` (`ended` for an unknown session); bill-analysis, case-processing, findings-report and feedback-insights each show theirs in the drill (founder item R-11) | Each owner's own clean-up |
| 7 | Record the time taken and tell the founder which sessions' families must start again (counts only) | Builder |

If only `session_privacy` or an owner schema is lost (for example a bad change), steps 2 to 6 apply to that schema alone. If the whole server is lost, document-intake's and case-processing's schemas are rebuilt empty too, and their own runbooks apply; the intake bucket's leftover objects are removed by document-intake's clean-up job. The drill, on synthetic sessions only, drops the store with sessions live and ENDING and checks that no owner keeps a row of them (cicd-pipeline.md, stage 8).

## Shared Infrastructure

| Shared Resource | Owner Unit | Consumer Units | Access Boundary |
|---|---|---|---|
| Session server | document-intake | case-processing, session-privacy (`session_privacy`), each owner (`session_<owner>`) | Each unit's roles have rights only on its own schema; `PUBLIC` has none. One stated exception: `session_privacy_worker` has `USAGE` on each owner schema and `EXECUTE` on its count-returning `remove_expired()` only. This amends CN-CP7's row by a new change note (CN-SP17) |
| `session_privacy` schema | session-privacy | family-ui and the units that call C7 (`resolveSession`, `isLive`, `betaConsentFor`) in process | Reached only through session-privacy's code and its own roles |
| Owner schemas (`GuardedSessionStore`, PostgreSQL) | Each owner (first feedback-insights); the library and template are in contracts | session-privacy's sweep (`remove_expired()` only) | Rows read and written only by the owner's `_app` and `_worker` roles |
| Worker process | case-processing | session-privacy (the idle sweep), and every other unit's jobs | Registered through `ScheduledJob`; one run at a time through the run lock; the sweep's 55 s budget |
| Web app | family-ui | session-privacy (routes, boundary hooks) | The app holds the app roles only |
| Secret store, logging, alerting, probe, dashboard | Platform | Every unit | Per-identity secret access; closed-list log fields only, never a session ID |

## What session-privacy needs from the chosen host (hosting checklist)

| Need | Requirement on hosting (OQ2) | Requirements |
|---|---|---|
| Session server (must have) | document-intake's no-backup server row, now with at least 200 connections; room for the `session_privacy` schema and the owner schemas with separate owners; every setting of "Session server settings" settable for the whole server; `FOR UPDATE SKIP LOCKED`, `pg_advisory_xact_lock`, `SECURITY DEFINER` functions, role-level timeouts and connection limits; `pg_read_all_settings` and `pg_monitor` grantable to a check login. In the founder's region, on data-processing terms | NFR7.1, NFR7.2, NFR7.3, NFR8.3, NFR9.1, NFR14.7, NFR19.1 |
| Separate instance (fallback) | If the whole-server copy settings cannot be set: a separate PostgreSQL-compatible instance for `session_privacy` and the owner schemas with those settings | NFR8.3; founder item |
| App host: work after the answer (preferred) | Runs `after()` callbacks to their end after the response and before a graceful stop; at least 15 s stop grace. Without it the fallback of "App host settings" applies, and the hosting decision says so | Q4 A; NFR1.5, NFR3.6, NFR3.13 |
| App host: per-request rendering (must have) | Route handlers rendered per request with `no-store`; no edge or shared cache of `/api/**` answers | NFR7.4; `team.md` |
| Worker host (must have) | case-processing's long-lived worker row, plus a shell for the operator commands reached through the host's own console with the builder's sign-in and two-step check; no public SSH port; terminal output not recorded | NFR7.10, NFR3.9 |
| Connection pooler (if short-lived app instances) | Transaction mode, connecting as each role; named prepared statements not needed | R-17; NFR14.7 |
| Secret store (must have) | Per-identity read access for the credentials of "Secrets" | Applied directly |
| Logging and alerting (must have) | Absence, ratio and count rules on logged gauges and events, phone push to the builder, a saved query for the weekly summary. If the free plan cannot, the paid part is stated | NFR18.2, NFR18.3 |
| Release mechanism (must have) | One of the rules-access mechanisms (a release command inside the host's private network, preferred; or a CI job in the protected environment with short-lived credentials), able to run the configuration check under `session_privacy_check` before the deploy and stop it on failure | Q3 A |
| Usage reporting off | `NEXT_TELEMETRY_DISABLED=1` on the app and the worker | NFR21.1 |

A host that cannot provide the session server row, the worker row or the release mechanism row cannot run this unit as designed.

## Paid needs

Free options are preferred; each possibly paid need is stated so the hosting decision can confirm or avoid it.

| Need | When it is paid | Free alternative |
|---|---|---|
| Session server with at least 200 connections | If the chosen plan allows fewer | The app through the product's free transaction-mode pooler, or open-source PgBouncer |
| A separate session instance | Only if the whole-server copy settings cannot be set on the shared server | None: the settings are required (NFR8.3) |
| Alerting rules (absence, ratio, count) and phone push | If the logging service's free plan has none | None found that is guaranteed; stated at hosting |
| Always-on worker | Already recorded by case-processing and bill-analysis; this unit adds no host | — |

## Founder items carried forward (for the approval step)

From Functional Design, NFR Requirements and NFR Design (security-design "Founder items carried forward"), not changed here:

- approval of the notice, consent, declaration and beta wording (OQ6, FR1.12); the counsel check on declarations for a minor or a patient who has died (AS5); the beta decline (FD Q8 A) against AC9.5.1; the third beta screen against AC1.1.5; the "has passed away" wording;
- the lock residual (a chunk that passes `checkChunk` and fails in `appendChunk` leaves the answers locked);
- the stored-record residual (a record stored before "Start a new check" stays, unlinked);
- the 4 s record window (was 8 s);
- a discard that meets a running ending waits for it, so "…are being deleted." is shown more often;
- Discard and "I'm done" are never refused;
- the whole-server copy settings, which also apply to document-intake's and case-processing's data, and their possible paid fallback;
- the BR6.4 cadence (at least once every 5 runs with 100 stuck sessions);
- the 503 before the ending write;
- other owners' clean-up after a store loss (R-11), shown in the restore drill;
- "Start a new check" waits 7 s, not 10 s;
- nothing family-facing works until family-ui (U8) is built.

Added by this stage, for the same approval step:

- the server's connection limit raised to at least 200, with the paid-or-pooler choice at hosting;
- the `after()` fallback (endings continued by the sweep within about 3 minutes; the outcome hook before the answer);
- the console-only copy settings ticked by hand before each production release.

## Added beyond the answers (for the approval step)

- The operator command's 2 extra connections in the worker and owner worker role limits (38 and 17), and the 200-connection total with room for one more owner schema.
- The `session_privacy_check` login created by the bootstrap rather than by `migrations/session-privacy/`, because granting `pg_monitor` needs the administrative login (security-design section 11 placed it in the migrations).
- The outcome hook running before the answer on a host without `after()`, so the good-call counts are not lost (NFR3.1, NFR18.1).
- The 15 s minimum stop grace on the app host.
- The `cancel_attempts` column, which picks the wait after a failed cancel (R-16).
- The 5 s due tolerance on `next_attempt_at` in the sweep's filter (R-16), so a 60 s wait is never missed by milliseconds.
- One shared test time scale with case-processing (12 s claim and 6 s sweep at 1/10) in place of Q2 A's example values.
- The hand-checklist rows for database branching or clones, the product's query-insight features and server log export.
- The operator shell's 15-minute idle limit and the rule that terminal output is not recorded.
- The store-code check that no session-scoped feature (session `SET`, session advisory locks, `LISTEN`/`NOTIFY`, temporary tables) is used (R-17).
- CN-SP17: the shared server's access row gains the `remove_expired()` exception.
- The configuration check also reads per-role and per-database overrides of the logging settings (`pg_db_role_setting`), because a role-level `log_statement = 'all'` would not show in the check login's own `SHOW` (cicd-pipeline.md, section 3).
- The check's `--profile ci` in the database job, which differs from `launch` only in the `ssl` and replica rows; and the role-rights part run again after the migration step (cicd-pipeline.md, sections 2 and 3).
- The nightly real-timing job `session-privacy-endings-nightly` placed in the existing nightly workflow rather than inside the shared `database` job (cicd-pipeline.md, section 2).

## Assumptions & Open Questions

- The session server product, the app host, the worker host and the logging and alerting service are chosen with hosting (OQ2). This specification records what each must provide. [assumption]
- Whether the chosen product allows every whole-server copy setting (including the replica apply delay and `pg_monitor` for a check login) is open until hosting is chosen; the fallback is a separate instance, possibly paid. [assumption]
- The other owners' clean-up after a store loss (R-11) is shown in the restore drill in Build and Test. [assumption]
- Up to 4 app processes overlap during an app deploy, as case-processing counts; if the chosen host runs more long-lived app processes, the app role limits are raised and the total re-checked. [assumption]

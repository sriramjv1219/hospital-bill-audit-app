# Delivery Pipeline — session-privacy (U2)

This document says how session-privacy is checked, released and deployed. It adds to the existing workflows (`.github/workflows/checks.yml` and `.github/workflows/case-processing-nightly.yml`) and to the release workflow; it replaces nothing. Hosting is not decided, so deployment steps are written against the hosting checklist of `infrastructure-specification.md`, not a named product. Nothing is deployed until hosting is decided (`team.md`).

The session store decides whether a family's documents are deleted, and its server settings decide whether any copy outlives that deletion. So two things are checked before every deploy, not after: the server's copy settings (Q3 A) and the role rights.

## Sources

- The answers Q1 to Q4 and the points applied directly: `infrastructure-design-questions.md` in this folder.
- What has to be tested: the test lists of `construction/session-privacy/nfr-design/` (security-design sections 2 to 4 and 8; reliability-design section 13; observability-design section 7; scalability-design section 7) and `nfr-requirements/tech-stack-decisions.md` (NFR20.1, NFR20.2).
- The existing jobs: `.github/workflows/checks.yml` (`checks`, `secret-scan`, `codeql`, and `database` with its path filters, its per-unit steps and its nightly `schedule` run) and `.github/workflows/case-processing-nightly.yml` (the real-timing job and its issue job).
- The pattern this unit follows: `construction/case-processing/infrastructure-design/cicd-pipeline.md`.
- Team practice on merges, releases, accepted findings and checks: `aidlc/spaces/default/memory/team.md`.

## 1. Stages and gates

| # | Stage | Runs when | Gate | Requirements |
|---|---|---|---|---|
| 1 | Existing checks: dependency audit and signatures, exact versions, accepted findings, lint, format, type check, Jest with an 80% line floor, OpenAPI check, Playwright, client-import guard, Gitleaks, CodeQL | Every pull request and every push to `main` | Required checks; block merge | NFR20.1, team practice |
| 2 | session-privacy code tests in Jest with the in-memory stores, the fake clock and synthetic data only (section 2, "Code tests") | Every pull request (part of the stage 1 Jest job) | Required check; blocks merge | NFR3.4, NFR3.10, NFR3.12, NFR7.4 to NFR7.9, NFR8.5, NFR8.6, NFR13.1, NFR18.4, NFR20.1, NFR20.2 |
| 3 | Architecture checks (ESLint restricted imports and rules; section 2) | Every pull request | Required check; blocks merge | NFR7.2, NFR7.10, NFR18.4, NFR21.1, R-17 |
| 4 | Database job, session-privacy step (Q2 A; section 2, "The database job"): migrations from empty, roles, store, guarded store, two-process tests at the 1/10 time scale, the configuration check, and the store tests through a transaction-mode pooler | The job always runs and always reports; the step runs when a session-privacy or contracts store path changed, and on the nightly schedule. Otherwise it is skipped with "no session-privacy paths changed". Under 5 minutes | Required check; blocks merge | NFR3.2, NFR3.5 to NFR3.9, NFR3.11, NFR3.13, NFR7.1 to NFR7.3, NFR7.7, NFR8.3, NFR8.4, NFR14.5 to NFR14.7, NFR20.2 |
| 5 | Nightly real timings: the two-process tests at scale 1, in the new job `session-privacy-endings-nightly` of the nightly workflow (section 2) | Every night on `main` | Not a pull-request check; a failure opens an issue and blocks the next release tag (section 3) | NFR3.5, NFR3.6, NFR3.8, NFR3.13 |
| 6 | Alert tests: the rule-based alerts in `monitoring/alerts/session-privacy.yml` fed synthetic event streams by the local rule evaluator, as Jest tests in the stage 1 Jest job | Every pull request and push to `main`, no path filter | Required check; blocks merge | NFR18.2, NFR18.3 |
| 7 | Timing, load, burst and backlog tests against a test environment with synthetic data (section 2, "Speed and capacity in Build and Test") | In Build and Test, before the first release that turns this unit on, and in the release workflow when this unit's code, the sweep settings or the server size changed | A miss blocks only a release tag | NFR1.1 to NFR1.6, NFR2.1, NFR14.1 to NFR14.4, NFR14.7 |
| 8 | The marker test (security-design section 8) and the restore drill (infrastructure-specification "Restore runbook"), on synthetic sessions only | In Build and Test; the marker test also in the release workflow; the drill before launch and then once a year, by hand with a checklist | Blocks a release tag; the drill's result is recorded with the release records | NFR8.2, NFR3.3, NFR10.1 |
| 9 | Release workflow (production only): the existing release-gate checks, plus section 3, then the tag | Started by hand from `main` | Creates the tag only when every check passes | NFR8.3, NFR9.1, NFR19.1 |
| 10a | Staging deployment | Automatically on every merge into `main`, once hosting is decided | **The configuration check first (blocking, Q3 A)**, then the migration step, the role-rights check, the app and the start-first worker, then the post-deploy checks (section 6) | NFR8.3, NFR3.13, team practice |
| 10b | Production deployment | After stage 9 created a tag that already ran in staging, and only once the founder approves the protected production environment | The same as 10a, plus the hand checklist ticked for this release (section 3) | NFR8.3, team practice |

## 2. Job changes

### Code tests (stage 2)

Jest, with the in-memory stores, the injected fake clock and stub owners, synthetic data only:

- Each rule group BR1 to BR11 with a happy path and at least two edge or error cases; the business scenarios of functional-spec section 10 (NFR20.1).
- Timers with the fake clock: the warning at 1,500 s and not at 1,499 s, the end at 1,800 s, the ceiling at 7,200 s, preparation pausing the clock (NFR3.4, NFR20.2).
- The boundary order and its additions: `no-store`, Origin 403, 401 for a malformed and an unknown ID alike, gates 403, 429 after 60 calls a minute, 4 KB bodies, strict parse 422, `deadlineMs`, `resolvePurpose`, `onOutcome` called once on every return path (security-design section 5).
- R-15 at the unit level: a waiting request that finds the row gone answers `deleted` true and raises no `deletion-pending` alert.
- R-16 at the unit level: the family claim ignores `next_attempt_at`; the wait after the first to the sixth failed cancel (1, 2, 4, 8, 16 s, then 60 s, from `cancel_attempts`) and after the sixth owner attempt (60 s).
- The outcome-hook setting: in `after()` by default; before the answer when the host has no `after()` (infrastructure-specification "App host settings"), with the counts the same in both.
- Start-up: the in-memory session store is refused in `launch`; a credential the process does not need stops the start; a time scale other than 1 is refused in every profile but `test`.
- The logger: every new event, gauge, count field and `reason` value kept, an unknown one dropped.
- The alert de-duplication test, corrected for R-14: two runners ending the same session raise `alert.owner-delete-failed` once per failing owner and `alert.job-cancel-failed` once.

### Architecture checks (stage 3)

- The `session_privacy_worker` and owner worker clients are built only in the worker's modules and the operator command entry; the app's bundle never imports them, and the operator commands have no route under `app/`.
- No `pg` query in `units/session-privacy/` or `contracts/server/store/` passes a `name` (R-17: unnamed statements only).
- Every event, gauge and field is on the logger's closed lists; no usage-reporting package (NFR21.1).

### The database job (stage 4)

A new step after the case-processing step, using the same throwaway PostgreSQL (`npm run test:db:up`). Its path filter is:

- `units/session-privacy/`, `migrations/session-privacy/`, `migrations/session-feedback-insights/`, `infra/session-privacy/`, `tests/db/session-privacy/`, `tests/unit/session-privacy/`, `scripts/session-privacy/`;
- the contracts code it relies on: `contracts/server/(store|routes|jobs|retry|log|config)/`;
- the units it calls or that own rows in its server: `units/feedback-insights/`, `units/case-processing/`, `units/document-intake/`;
- `jest.db.config.ts`, `package-lock.json` and `.github/workflows/checks.yml`.

A match, or the nightly schedule, sets the step's own output `sessions=true` and also the job's `run=true`, as the other unit filters do, so Node and PostgreSQL are started. The general `test:db` step leaves `tests/db/session-privacy` out, as it does for document-intake and case-processing.

```yaml
# Sketch of the step (the real step is written in Code Generation).
- name: session-privacy migrations, roles, store, two-process tests and configuration check
  if: steps.paths.outputs.sessions == 'true'
  timeout-minutes: 8
  env:
    CI: "true"
    APP_BUILD_PROFILE: test
    CASE_PROCESSING_TIME_SCALE: "0.1"
  run: npx jest --config jest.db.config.ts --runInBand tests/db/session-privacy
```

What the step runs, one file at a time against the one store:

- **Migrations.** The bootstrap (`infra/session-privacy/bootstrap.sql`, as the administrator), `migrations/session-privacy/` under `session_privacy_migrate` from empty and again as a no-op, then `migrations/session-feedback-insights/` under its migration login.
- **Role tests.** Every statement of the role matrix as each role, both counter upserts as the app role, and each role refused what its row does not list; `remove_expired()` refused to every role but `session_privacy_worker`; `session_privacy_check` refused every table; the per-role timeouts and connection limits read back (NFR7.2, NFR7.3).
- **Store tests.** Conditional writes on `revision` and the claim token; the claim taken once under `SKIP LOCKED`; the cascading rate count against a racing delete (`SESSION_INVALID`); the guarded operations with the advisory lock against closing; reads in `seq` order with expired rows ignored; `remove_expired()` with no argument, at most 1,000 rows, returning only a count; the deadline wrapper cancelling a slow statement on the server and rolling back a transaction whose deadline passed; the store-size check (NFR3.2, NFR3.11, NFR7.7, NFR14.5, NFR14.6).
- **Two-process tests** (the app and the worker as separate Node processes on the same store, at 1/10):
  - a sweep slot holds the claim with a slow owner attempt in flight; a Discard, a retried "I'm done" and a "Start a new check" arrive from the app process: only the holder calls the owner, the discard reason is carried, each answers truthfully within its wait (R-02);
  - **R-15:** the holder finishes during the wait, and between the request's resolve and its override write: each answers `deleted` true with no alert;
  - **R-16:** a Discard on a backing-off session nobody holds takes the claim and makes its attempts; after a failed cancel and after a sixth owner attempt the next run takes the session;
  - the process killed after the ENDING write, after the cancel, after counting a record attempt and during an owner attempt: the ending continues from recorded progress, with at most one consented record (NFR3.8);
  - one visit per run with a cancel and an owner that fail at once (R-01); fencing with two runners racing;
  - the worker's stop signal during a run: nothing new started, attempts in flight recorded, claims released (NFR3.13);
  - two workers: the sweep runs once per interval under the run lock, and no session has two runners (NFR14.4).
- **The configuration check** against the job's PostgreSQL, which `test:db:up` starts with the logging settings of the infrastructure specification (`log_error_verbosity=terse`, `log_min_error_statement=panic`, and the rest as defaults already give). It runs with `--profile ci`, whose only difference from `launch` is that `ssl` and the replica rows expect the CI values (no TLS, no replica); those rows are checked in `launch` at every deploy. A case that sets a logging override on one role (`ALTER ROLE … SET log_statement = 'all'`) must make the check fail. The NFR8.3 log test forces a duplicate-key error and a cancelled statement and searches the server's log for the session ID.
- **The pooler run (R-17).** A throwaway PgBouncer in transaction mode, pinned by digest, with `max_prepared_statements = 0`, is started in front of the job's PostgreSQL (`scripts/session-privacy/test-pooler.mjs`), and the store and guarded-store test files run again through it, connecting as each role.

Estimated run time about 4.5 minutes: migrations and role tests about 30 s, store tests about 1 minute, the two-process tests about 2.5 minutes (about ten scenarios of 12 to 15 s at 1/10), the configuration check about 10 s, the pooler run about 40 s. The target is under 5 minutes; the step's timeout is 8 minutes. If the measured time passes 5 minutes, the two-process scenarios are split across two files run in parallel against two databases, not cut.

### Nightly real timings (stage 5)

The same two-process test files at scale 1 take about 45 minutes (each scenario waits for a 2-minute claim or a 60 s sweep), so they run in a new job `session-privacy-endings-nightly` in `.github/workflows/case-processing-nightly.yml`, next to `case-processing-worker-nightly`, with its own throwaway PostgreSQL and a 60-minute timeout, not inside the shared `database` job, whose nightly time is mostly used. It is not a required pull-request check. A failure opens or updates one issue for the builder through the workflow's existing issue job (its `needs` gains this job) and blocks the next release tag. The shared `database` job's nightly run still runs the stage 4 step at 1/10.

### Alert tests (stage 6)

The three rule-based alerts (sweep not running, first attempt late, session call failures) are written in `monitoring/alerts/session-privacy.yml` and fed synthetic event streams by the local rule evaluator: each fires on its breach and stays quiet just below it, and the call-failure rule fires on 10 failures in 10 minutes below 200 calls. The alerts raised in code are tested in stage 2 and stage 4.

### Speed and capacity in Build and Test (stage 7)

Against a test environment with the session server's real settings and synthetic data:

- the route timings at the NFR14.1 load at twice the expected rate, with 600 live and 100 ENDING sessions seeded (NFR1.1 to NFR1.4, NFR14.2);
- the end routes within 10 s with healthy and with timing-out stub owners (NFR1.5);
- the sweep run within its budget, and 200 sessions due at once, with healthy owners and with one timing-out owner (NFR1.6, NFR14.3);
- the backlog check: 100 sessions stuck on a timing-out owner plus new endings at the busy-hour rate, then the same with 100 failing cancels: each new one attempted within 2 minutes, each stuck one at least once every 5 runs;
- the concurrency test (50 sessions × 10 writes from two tabs) and the connection count under load against each role's limit (NFR14.6, NFR14.7);
- the configuration check against the test environment's server with `--profile launch`.

## 3. Release-gate additions (stage 9) and the configuration check (Q3 A)

**The configuration check before every deploy.** In the release workflow, before each staging and each production deploy, a blocking step runs `scripts/session-privacy/config-check.ts --profile launch`, logging in as `session_privacy_check` with the credential from the secret store. It reads:

- the logging, `ssl`, extension and isolation settings (`SHOW`), and every per-role or per-database override of them (`pg_db_role_setting`), which must be empty for those settings;
- logical replication slots and publications (none); each replica's `recovery_min_apply_delay` (0);
- the server's connection limit (at least 200);
- the role rights: each runtime role owns nothing, has only its listed grants, and has its timeouts and connection limit; `PUBLIC` has no right on `session_privacy` or an owner schema; `remove_expired()` is executable only by `session_privacy_worker`.

A failure stops the deploy before the migration step, so no session data is written under a wrong setting. After the migration step the role-rights part runs again (`--roles-only`) before the new app and worker start; a failure there stops the deploy too, and the previous release keeps serving. The check prints setting names and values only, never a row.

**The hand checklist (console-only settings).** Some settings are visible only in the product's console. Before each production release the builder ticks this list in the release checklist, and the release record keeps the values seen:

| Item | Expected |
|---|---|
| Automated backups, point-in-time recovery, snapshots | Off |
| Copies or backups to another region | None |
| Log-archive or write-ahead-log retention | Off, or at most 24 hours |
| Delayed replicas; replicas the check cannot reach | None delayed; each applies at once |
| Database branches, forks or clones | None |
| The product's query-insight or statement-capture features | Off |
| Server log retention and export | At most 30 days; no export |
| Encryption at rest | On |

**Release-gate additions.** On top of the existing release-gate checks:

- the marker test (stage 8) passed on the release commit;
- the last nightly `session-privacy-endings-nightly` run passed on a commit no older than the last change to session-privacy paths;
- the timing tests (stage 7) passed when this unit's code, the sweep settings or the server size changed since the last release;
- the production configuration has `APP_BUILD_PROFILE=launch`, the time scale 1, the outcome-hook setting matching the hosting decision, and `NEXT_TELEMETRY_DISABLED=1`;
- the hand checklist is ticked for this release, and the restore drill has a passing record from the last 12 months.

## 4. Migrations

- **Files.** `migrations/session-privacy/`, numbered, forward only, with its own migrations table. They create the tables and partial indexes of security-design section 1 (with `cancel_attempts` for R-16), `session_privacy_app` and `session_privacy_worker` with their grants, timeouts and connection limits. They seed no session.
- **Owner schemas.** Each owner's own sequence, first `migrations/session-feedback-insights/`, with its own migrations table: the two tables from the contracts template, `_app` and `_worker` with their limits, `remove_expired()`, the `REVOKE … FROM PUBLIC` and the grants to `session_privacy_worker`.
- **Bootstrap.** Part of the infrastructure code that creates the server, run once per environment under the server's administrative login, whose secret is readable only by the infrastructure-code apply step. It creates the `session_privacy` schema owned by `session_privacy_migrate` (with the right to create roles), each owner schema with `session_<owner>_owner` (no login) and the owner's migration login as a member, and `session_privacy_check` with `pg_read_all_settings` and `pg_monitor`.
- **Order.** The configuration check, then the shared migration step runs document-intake, case-processing, **`session-privacy`**, then **each owner schema** (session-privacy first, because the owners grant to `session_privacy_worker`), then the role-rights check. Each sequence runs under its own migration login; none touches another's schema.
- **One transaction per file.** Each file and its record are applied in one transaction.
- **A failed step stops the deployment.** The new app and worker are not started, and the previous release keeps serving.
- **Compatibility.** Every change is made in two steps over two releases, so the previous app and worker work against the new schema; during a start-first deploy an old and a new worker can both run sweep slots.

## 5. Secrets in CI and at run time

- CI holds no long-lived staging or production credential. The database job and the nightly job make their store credentials inside the run, and the throwaway PgBouncer's too.
- **Where the deploy steps run**, using the rules-access mechanisms, one of which the hosting decision records:
  1. **Inside the host (preferred).** The configuration check, the migration step and the post-deploy checks are the host's own release and post-deploy commands, run inside its private network. The check reads `session_privacy_check`; the migration step reads `session_privacy_migrate` and each owner's migration login. CI only starts the deployment.
  2. **From CI in the protected environment.** The same steps run in a CI job of the staging or production environment, which exchanges the code host's short-lived identity token for credentials that live at most for the job, and opens a network path to the server for that job only. For production that environment exists only in jobs the founder approved.
- At run time each credential comes only from the secret store, per environment and per identity (infrastructure-specification "Secrets"). The pipeline never prints a secret, and Gitleaks covers the full history.
- To rotate a credential: change it in the secret store, then restart the processes start-first; for `session_privacy_check`, the next deploy uses the new one.

## 6. Deployment and post-deploy checks

1. Staging deploys the merged commit on every merge into `main`, once hosting is decided. Production deploys a release tag after the founder approves.
2. Apply any infrastructure-code change. Run the configuration check (section 3); on failure, stop.
3. Run the migration step (section 4), then the role-rights check.
4. Deploy the app (rolling, with at least 15 s of stop grace so `after()` work finishes), then the worker start-first as case-processing's pipeline describes.
5. Post-deploy checks:
   - `POST /session` answers `403` to a foreign Origin; `GET /session/status` answers `401` without a cookie; each session route answers with `Cache-Control: no-store`;
   - a probe session started through `POST /probe/session` gets a cookie with `HttpOnly; Secure; SameSite=Lax; Path=/` and no `Domain`, and is ended with `DELETE /session` answering 202 with `deleted` true;
   - a `session.sweep` event arrives within 2 minutes of the new worker starting, and the four gauges arrive;
   - the worker's and the app's configuration have `APP_BUILD_PROFILE=launch`, time scale 1, `NEXT_TELEMETRY_DISABLED=1` and the outcome-hook setting of the hosting decision; a test alert reaches the builder;
   - from the worker shell, `stuck-endings` runs and lists nothing older than 1 hour.
6. Production repeats steps 2 to 5, and the founder confirms the checks before the release counts as done.
7. If a check fails: in staging, the previous release is redeployed there; in production, the rollback of section 7 starts at once.

## 7. Rollback

| What failed | Rollback |
|---|---|
| The configuration check, before the deploy | Nothing to roll back: nothing was deployed. Fix the setting through the infrastructure code (or the console item), record it, and run the deploy again |
| The migration step or the role-rights check | The new app and worker are not started; the previous release keeps serving. A bad migration is fixed by a new forward migration; no down scripts |
| The app or worker after deploy (a post-deploy check failed) | Redeploy the previous release tag, the worker start-first. Endings started by the newer release continue from recorded progress under the older one, because claims expire within 2 minutes and the schema is compatible both ways |
| A setting found wrong later (drift) | Treat as an incident: fix it at once, tell the founder what copies may exist and for how long, and record it with the release records |
| Lost store | Nothing is restored; the restore runbook gives an empty store within 2 hours, and families with an open check start again (NFR3.3) |

## 8. Carried review points and change notes

None is applied until the approval step; each is applied in Code Generation.

| Point | Handled by |
|---|---|
| NFR Design review-02 R-14 to R-17 | Settled here by Q1 A (infrastructure specification, "Corrections to the NFR Design"; monitoring-design for R-14); tested in stages 2 and 4 |
| CN-SP17 (new): the shared server's access row ("each unit's roles have rights only on its own schema", CN-CP7) gains the exception of `session_privacy_worker`'s `USAGE` and `EXECUTE` on each owner schema's `remove_expired()`; the bootstrap creates `session_privacy`, the owner schemas and `session_privacy_check`; the server's connection limit is raised to at least 200 | Settled here by the points applied directly; listed for the founder |
| NFR Design change notes (security-design section 11) | Listed in the NFR Design files; applied in Code Generation |
| `after()` preferred, with the fallback | Settled here by Q4 A; a hosting row |
| Founder items from Functional Design, NFR Requirements and NFR Design | Raised at the approval step (infrastructure specification, "Founder items carried forward") |

## Assumptions & Open Questions

- The release workflow is written in the CI Pipeline stage, together with the other units' release-gate additions; it does not exist in the repository yet. [assumption]
- The local rule evaluator already used for the other units' alert tests can express the absence, ratio and count rules. [assumption]
- `test:db:up` can start the throwaway PostgreSQL with the two extra logging settings without changing the other units' tests. [assumption]

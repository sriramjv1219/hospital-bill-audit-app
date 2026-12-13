# Delivery Pipeline — rules-access (U9)

This describes how rules-access is built, tested, migrated, released and rolled back. rules-access ships inside the app and the worker, plus a set of commands that run on the builder's machine. Hosting is not decided (OQ2), so deployment steps are stated as requirements on the pipeline, not as named services. This document adds to the existing automatic checks in `.github/workflows/checks.yml`; it does not replace them.

## Sources

- What has to be built and protected: `construction/rules-access/nfr-design/` (all documents) and `infrastructure-specification.md`, `monitoring-design.md` in this folder.
- Requirement IDs and their verification: `construction/rules-access/nfr-requirements/` (all files).
- Operations under test: `construction/rules-access/functional-design/functional-spec.md` (W1 to W11) and `rules.md`.
- The interfaces, `ScheduledJob` and the change rules: `inception/contract-design/contract-summary.md`.
- Team practice on merges, releases, accepted findings and checks: `aidlc/spaces/default/memory/team.md`.
- Answers Q1 to Q3 and the decisions applied directly: `infrastructure-design-questions.md` in this folder.

## 1. Stages and gates

| # | Stage | Runs when | Gate | Requirements |
|---|---|---|---|---|
| 1 | Existing checks: dependency audit and signatures, exact versions, accepted findings, lint, format, type check, Jest with an 80% line floor, OpenAPI check, Playwright, client-import guard, Gitleaks, CodeQL | Every pull request and push to `main` | Required checks; block merge | NFR20.1, NFR7.10, team practice |
| 2 | rules-access code tests in Jest: in-force rule and snapshot determinism (property tests), change set rules, approval and stale cases, import validation, step-up and callback checks with a fake provider, session and cookie tests, rate limiting, log scan, role matrix over every route | Every pull request (part of the stage 1 Jest job) | Required check; blocks merge | NFR6.1, NFR7.2 to NFR7.7, NFR7.9, NFR7.14, NFR15.1 |
| 3 | Architecture checks (ESLint restricted imports): only test-set-quality may import `setCheckLive`; rules-access imports neither bill-analysis nor test-set-quality; every metric event name is on the logger's list; no user-facing string in the unit | Every pull request | Required check; blocks merge | NFR4.1, NFR18.4, NFR13.1 |
| 4 | Database job (Q2 A): start a real PostgreSQL service container (the same major version as the store, pinned by digest), apply the full migration sequence from empty (section 3), then run the database tests: one transaction per approval, two approvals at once, the 30-second lock wait, unique keys, the role-permission test (no role but retention can delete a log row; the app role cannot update a closed change), the closed-record trigger, the outbox and retention job | The job always runs on every pull request and skips its steps inside when this unit, its migrations and the shared database code are untouched (a required check that does not run would leave the pull request pending); nightly on `main` | Required check; blocks merge | NFR3.4, NFR3.6, NFR7.8, NFR15.1, BR2.5, BR3.5 |
| 5 | Timing and memory tests on a synthetic library of launch size and of the 100,000-entry limit: pin cached and built, 100-edit and 50,000-edit approvals, cache bound | Short form on pull requests that change the snapshot code or its queries; full form nightly on `main` and in the release workflow | Recorded and compared with the targets; blocks only a release tag, because CI runners are not the final host | NFR1.1, NFR1.2, NFR14.2 |
| 6 | Restore drill: restore the latest backup (staging before launch; the production backup once real data exists) into a clean store, recreate roles, grants and triggers by applying the migrations, time the whole drill against the 4-hour recovery target, rebuild a snapshot byte for byte, run the label check (only against other units' run and consented records when those exist) and the log re-creation | Before launch, then every quarter, by hand with a checklist | Elapsed time and result kept with the quarter's records; a failure or an overrun blocks the next release | NFR3.3 |
| 7 | Release workflow (production only): runs the release-gate checks, then creates the tag | Started by hand from `main` when the founder wants a production release | Creates the tag only when every check in section 2 passes | NFR4.1, NFR16.1, NFR9.1 |
| 8a | Staging deployment | Automatically on every merge into `main`, once hosting is decided; no tag and no manual start | Deploys the merged commit after stage 1 to 4 checks passed on it; runs the migration step (section 3), then the post-deploy checks of section 5 | NFR3.2, NFR7.1, NFR18.2, team practice |
| 8b | Production deployment | After stage 7 created a tag, and only after the founder approves the protected production environment | Deploys only a tag with a passed release record that has already run in staging; runs the migration step, then the post-deploy checks of section 5 | NFR3.2, NFR7.1, NFR18.2, team practice |
| 9 | Pre-launch third-party security test | Once, before the first production release that handles real bills | The founder does not approve that release until the report lists the scope in security design 10 and its high and critical findings are fixed or accepted | NFR7.13 |

## 2. Release-gate checks (stage 7)

- **Pinned versions.** The lock file, the migration list (its last number and checksum) and the declared-check list digest of the release commit are written into a release record kept in the repository's release notes (not as an expiring build artifact).
- **Migrations.** Every migration in the release applied cleanly to a throwaway database in stage 4, and each is backward-compatible with the previous release (the check applies the previous release's own database tests to the new schema).
- **Performance.** The latest full stage 5 results on `main` meet NFR1.1, NFR1.2 and NFR14.2. A miss blocks the release workflow until the same test passes in staging, or the founder records a dated exception with a reason in the release record.
- **Identity provider (only when real bills are handled).** The release configuration names the provider and the recorded verification that it makes a second factor mandatory and returns `amr` and `auth_time` (TS-2), and the decided-region setting is present (NFR9.1).
- **Declarations.** The declared-check list is the one the deployment's sync step (section 5) will compare with the library; migrations seed nothing.

There are two deployment paths. **Staging** follows every merge into `main` (stage 8a): the merged commit is deployed as it is, with its migration step and post-deploy checks; it needs no tag, no release record and no manual start, and the nightly timing results do not hold it back. **Production** follows a release (stage 7 then 8b): the release workflow runs the release-gate checks, creates the tag and then waits at the protected production environment until the founder approves; only then does it deploy that tag, so no long-lived token is needed to start a deploy from a tag. A release tag points at a commit that has already been deployed to staging and passed its post-deploy checks there. Where the code host's plan allows it, a tag-protection rule lets only the release workflow create release tags; where not, the production deployment deploys only a tag that workflow created, with a passed release record.

## 3. Database migrations (Q1 A)

- **Files.** Numbered SQL files in the repository, applied in order, forward-only; each file states what it adds and has a test. Roles, grants, the closed-record trigger and the insert-only rules are created by migrations, so every environment has the same security.
- **Compatibility.** A change is made in two steps over two releases: add the new column or table and write to both, then remove the old one in a later release. The previous release must keep working against the new schema (rollback, section 6).
- **Who applies them.** One migration step in each deployment (stages 8a and 8b), run before the new code starts under a fifth store role, the **migration owner**. It owns the schema objects and is the only role with the right to create tables, roles, grants and triggers; the set-up role keeps only the narrow writes of the builder's commands and has no right to change structure. The app, worker and builder commands cannot read the migration owner's credential, and the builder's machine never changes a deployed schema by hand. Each applied file and its checksum is recorded in a migrations table; a changed file that was already applied is refused.
- **Where the step runs and how it gets the credential.** The chosen host must support one of these two mechanisms; the hosting decision records which (hosting checklist row "Migration step"):
  1. **Inside the host (preferred).** The migration step is the host's own release or pre-start command, run by the host inside its private network before the new version takes traffic. The migration-owner credential is read from the host's secret store by that command only, so it never leaves the host and the store keeps no public address. The code host's CI only triggers the deployment.
  2. **From CI with a short-lived token.** The migration job runs in the code host's CI inside the protected environment for that deployment (staging or production). It exchanges the code host's short-lived identity token for a credential that lives at most for the job (a federated login to the host or the store, or a secret released by the host's secret store only to that environment's identity), and the network path to the store is opened for that job only (for example a tunnel or an allow-list entry the job adds and removes). No long-lived migration credential is stored in CI.
- **The founder's approval gates the production credential.** For production the migration step is part of stage 8b, after the protected environment's approval: under mechanism 1 the host runs the release command only for a deployment that the approved workflow started; under mechanism 2 the production environment's identity, the only one allowed to obtain the production migration credential, exists only in jobs that passed the founder's approval. Staging uses its own migration-owner credential, which never grants anything in production.
- **A host that offers neither mechanism fails the hosting checklist** for this unit; the migration step is never moved to the builder's machine or to a long-lived CI secret as a workaround.
- **Structure only.** Migrations create structure, roles and grants only. They seed no library, check or account row: library data enters only through approved changes (NFR15.1; BR2, BR4.2, BR6.6).
- **Protecting the log from a migration.** The database job's role-permission test asserts the final permission matrix (no role but retention can delete a log row; no role can update a closed change or a library revision), so a migration that weakens a protection fails the pull request. Migrations are also code-reviewed like any code.
- **Checks.** Stage 4 applies the whole sequence to an empty database on every relevant pull request and the previous release's tests are run against it.

## 4. Secrets in CI and at run time

- The code host's CI holds no provider secret, no HMAC key and no store credential for staging or production, and no long-lived migration-owner credential (section 3): the migration step either runs inside the host or obtains a credential for one job through a short-lived identity token in the protected environment. The database job uses a throwaway database with a generated password inside the run; provider flows are tested with a fake provider.
- Image or artifact signing, if the host needs it, uses the code host's short-lived identity token, so no long-lived signing key is stored.
- At run time the provider client secret, the login-cookie HMAC key and the per-role store credentials come only from the platform's secret store, per environment. The worker and app identities cannot read the set-up credential; that credential is held only on the builder's machine.
- Rotating a secret is a change to the secret store followed by a restart; the pipeline never prints a secret. The Gitleaks scan covers the repository's full history.

## 5. Deployment and post-deploy checks

1. Staging: deploy the merged commit on every merge into `main` (once hosting is decided). Production: deploy the release tag after the founder's approval of the protected environment.
2. Run the migration step (section 3), then start the new app and worker.
3. Run the **declaration sync** as the builder's deployment step after a release that changes the check declarations (BR4.2 c): a named ops account runs the sync command, which adds shadow rows for new checks and retirements for removed ones.
4. Post-deploy checks: the health route answers and touches the store without a session; the sign-in start route answers with a redirect to the provider (a one-off manual test sign-in on staging follows the provider's second factor, since it cannot be automated past it); TLS at 1.2 or later is enforced; no declared check lacks a stored row (otherwise the deployment is not complete and the production approval waits for the sync, or records the founder's explicit confirmation that it ran); a pin returns a snapshot that parses with bill-analysis's reader; an alert test message reaches the builder; the deployed configuration of the app and the worker has `NEXT_TELEMETRY_DISABLED=1` (read from the host's configuration after deploy, not from the build); the worker's `worker.heartbeat` event has arrived in the logging service within 2 minutes of the worker starting (monitoring-design).
5. Production repeats steps 2 to 4 and the founder confirms the post-deploy checks before the release is called done.

Staging uses its own store, its own provider application and synthetic library data only; no real bill reaches any environment before the founder decides residency (NFR9.1).

## 6. Rollback

- **Code.** The app and worker roll back by redeploying the previous release tag. Because every migration is backward-compatible with the previous release (section 3), the previous code runs against the new schema.
- **Schema.** A migration is never reversed by a down script; a bad change is fixed by a new forward migration. A release that cannot be backward-compatible (a drop) is rolled forward, and its release notes say so.
- **Library data.** A bad library change is fixed by a new change (or by the pause command for a check); library versions are never deleted. A restore is the last resort and follows the restore procedure of reliability design 4.
- **Sign-in.** A bad provider configuration is fixed by restoring the previous provider application settings; the builder's commands still work without the web sign-in.
- **Bad release.** A release that fails the post-deploy checks is rolled back before traffic moves to it, and the failure is recorded in the release record.

## 7. Carried review points and change notes

These are changes the earlier stages' reviews and answers asked to be listed at the approval step. None is applied until then.

| Point | Handled by |
|---|---|
| New contract answers `STEP_UP_REQUIRED` and `LIBRARY_BUSY`; `pinSnapshot` returns `{ snapshot, usedFallback }`; operations that need step-up take the staff session record ID | Contract change notes for C2 and C13 at the Functional Design approval |
| The fallback relaxation of BR5.8, a chain hash on library versions, runs and consented records, and a version-number jump of 1,000 after a restore | Functional Design and Contract Design notes at the approval step |
| New builder-machine commands: first account and recovery, large import, large approval (over 2,000 edits), deployment sync and pause check; a `channel` field on access-log entries | Functional Design note at the approval step |
| New ops operations and jobs: anonymise a deactivated account, daily retention job, audit relay | Functional Design note at the approval step |
| `ReferenceItems` gains the optional `grievanceTimelines`; the shared vocabulary and declarations move to the contracts unit | Contract change note CN-13 and the contracts unit's Code Generation |
| Functional Design review points R-21 and R-15 | Raised at the Functional Design approval step |

## Assumptions & Open Questions

- The migration tool is plain SQL files with a small runner written in the repository or an open-source runner with a free licence; it is named at Code Generation. [assumption]
- The code host's plan decides whether tag protection is available; the release record is the fallback gate (section 2).
- The restore drill (stage 6) is manual because it needs the real store and backups, which exist only after hosting is decided.

## 8. Changes this stage makes to earlier designs (for the approver)

| Change | Detail | Handled by |
|---|---|---|
| A fifth store role, the migration owner | Owns the schema and creates roles, grants and triggers; the set-up role keeps its narrow writes and loses any structural right (NFR design security section 8 listed four roles) | Note for the NFR Design approval; infrastructure-specification Infrastructure Services |
| The refused-sign-in cap | At most 100 `sign-in-refused` entries a day per client address for unknown accounts, later ones counted only (against BR11.6) | Functional Design note at the approval step |
| The health route | A route that touches the store without data or a session (monitoring-design) | Contract note for C2 at the approval step |
| Probe narrowed | The per-minute probe calls the health route only; the sign-in start route moves from every minute to every 15 minutes (monitoring-design), and is also checked at each deployment. No separate liveness route is defined; the questions file's mention of one is superseded | Note for the observability design approval |
| Two new logger events | `worker.heartbeat` (every 60 seconds from the worker, carrying cache bytes and labels held) and `library.gauges` (every 5 minutes from the worker, carrying count-only store-query results); they join the logger's closed event list and need a code change | Carried to Code Generation for rules-access as a change note (no reviewed code is changed in this stage) |
| Audit relay interval | Every 60 seconds, as CN-1, CN-15 and the built `relay.ts` say; the questions file's "every 10 seconds" is superseded | Correction only |
| Two deployment paths | Staging on every merge into `main`; production only from a release tag after the founder's approval (sections 1 and 2) | Matches team practice; no upstream change |
| Migration step mechanism | Inside the host, or from CI with a short-lived token in the protected environment (section 3) | New hosting checklist row |


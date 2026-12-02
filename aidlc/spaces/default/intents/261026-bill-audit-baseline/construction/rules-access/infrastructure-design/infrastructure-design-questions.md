# Infrastructure Design Questions — rules-access (U9)

rules-access is a service unit: its design needs a store, a worker job, an identity provider connection and a delivery pipeline. Hosting and data residency are not decided (OQ1, OQ2), and nothing is deployed until they are (`team.md`). So this stage names the kind of each resource and what the chosen host must provide, and fixes the parts that do not depend on the host: the schema changes, the database tests and the environment layout. Concrete products and a code-based infrastructure description (IaC) wait for the hosting decision. Only the gaps below are asked.

## Already settled (not asked again)

- **Automatic checks.** Every pull request already runs the checks in `.github/workflows/checks.yml`: dependency audit and signatures, exact versions, accepted findings, lint, format, type check, Jest with an 80% line floor, OpenAPI check, Playwright, the client-import guard, Gitleaks and CodeQL. Third-party steps are pinned to full commit identifiers. This unit adds to that workflow; it does not replace it.
- **Releases.** Nothing is deployed until hosting is decided. Releases are git tags on `main`. Staging deploys on merge, production needs the founder's approval after the checks and a post-deploy check pass, and every deployment has a written rollback plan (`team.md`).
- **Store kind and roles.** A relational, PostgreSQL-compatible store with four roles: app, worker, retention and set-up (TS-1; NFR design security section 8). Free tiers are preferred.
- **Identity provider.** OpenID Connect with an enforced second factor; the provider is chosen only after it is shown to return `amr` and `auth_time` and allow `prompt=login` and `max_age` on a free plan (TS-2).
- **Where things run.** The internal routes run in the Next.js app; the pin cache, warm-up, retention job and audit relay run in the worker; the builder's commands run on the builder's machine (logical-components).
- **Backups and restore.** A daily backup kept 30 days, the launch import files and an exported snapshot in the founder's own storage, and a restore test before launch and quarterly (NFR3.3, reliability design 4).
- **Secrets.** The provider client secret, the login-cookie HMAC key and the store credentials for each role come from the platform's secret store; each role has its own credential; the set-up role's credential lives only on the builder's machine (security design 7 and 8).
- **Scaling.** One worker process is enough at launch; more can be added without a change of design (scalability design). The app and worker share one codebase.

Applied directly as design decisions (one sensible resolution each, listed in the artifacts):
- **Three environments of data, two of hosting.** Local development and automatic-check runs use a throwaway database with synthetic data only; staging and production are separate stores, separate identity-provider applications and separate secrets. Staging holds only synthetic library data; no real bill reaches any environment before the founder decides residency (NFR9.1).
- **Region.** Store, worker, app, logging service and backups sit in the one region the founder decides, with the store in the same region as the worker (NFR1.1 assumes 20 ms).
- **Network.** The store accepts connections only from the app and the worker, over TLS, with no public address where the host allows it; the builder's machine reaches it through the host's allow-listed or tunnelled route. The identity provider and logging service are reached over outbound TLS only.
- **Scheduled jobs.** The worker runs three: the retention job (daily), the audit relay (continuous, every 10 seconds) and the overdue-items refresh is not a job (it is a query). The jobs are registered through the contracts unit's `ScheduledJob` interface, like feedback-insights' deletion job.
- **Health.** The monitoring probe calls one read route and the sign-in start route every minute; a separate liveness route answers only that the process is up (observability design).
- **Cost.** The unit is designed to run on free or lowest tiers of the chosen host's store, worker and logging service; the only growth cost is the store's size (about 100 MB for the library at launch) and the logging service's 180-day audit stream (a few megabytes).
- **IaC.** When the host is chosen, the infrastructure is described in code in the repository and checked by the automatic checks; the tool is the host's own or an open-source one with a free plan, and is named in the hosting decision. No console changes are allowed in production.

## Q1. How the database schema is changed over time

The library, accounts, log, outbox and counters live in one PostgreSQL-compatible store with a role split and a trigger that makes closed records immutable (NFR design security section 8). Those details must be created and changed in the same, repeatable way in every environment, and the first library version must not be lost by a schema change.

A. (Recommended) Numbered SQL migration files kept in the repository, applied in order by one migration step that the deploy pipeline runs under the set-up role before the new code starts. Each migration is forward-only and backward-compatible with the previous release (add first, remove in a later release), and the automatic checks apply the whole sequence to a throwaway database on every pull request. Reason: one history for every environment, plain SQL gives full control of roles, triggers and constraints, and a previous release keeps working during a rollback.
B. The application's data tool creates and alters tables automatically at start-up. Reason: no files to write, but it cannot express the role split and triggers exactly, and a schema change can happen at the wrong moment.
C. The builder runs SQL by hand on each environment. Reason: nothing to build, but environments drift apart and nothing records what was changed.
X. Other (please specify)

[Answer]: A

## Q2. What the automatic checks test the database with

The unit's key promises depend on a real database: one transaction per approval, the library-wide lock and its 30-second wait, the unique account and version keys, the role split (a role that must not update the log really cannot), and the trigger that stops a closed change being edited. A fake in-memory store cannot prove any of these.

A. (Recommended) Start a real PostgreSQL in the automatic checks as a service container on every pull request that touches this unit or its migrations, apply the migrations, and run the database tests against it, including a role-permission test and a two-approvals-at-once test. Reason: it proves the promises that matter most, it is free in the existing workflow, and a slow test would only run when this unit changes.
B. Use an in-memory fake for every test and rely on staging for the real database. Reason: faster checks, but role, trigger and lock bugs would only be found after merge.
C. Run the database tests only nightly. Reason: lighter pull requests, but a broken migration or permission could sit on `main` until the next night.
X. Other (please specify)

[Answer]: A

## Q3. How staging and production sign-in are separated

Each environment's staff sign-in goes through the identity provider. If staging and production share one provider application, a staging login could be mistaken for a production one, and a leaked staging secret would open production sign-in.

A. (Recommended) Separate provider applications for staging and production, each with its own client ID, secret, registered redirect address and its own staff list; the staging staff list holds only the builder. Reason: a staging mistake or leak cannot reach production sign-in, and the exact redirect address check (NFR7.14) differs per environment by design.
B. One provider application with two redirect addresses. Reason: one thing to set up, but the same secret and users cover both environments.
C. No provider in staging: staging uses a fixed test identity. Reason: no second application to keep, but staging would then not test the real sign-in flow, and a fixed test identity is a way in if it ever reached production.
X. Other (please specify)

[Answer]: A

## Assumptions & Open Questions

- The store product, host, worker host, logging service, alerting service and identity provider are chosen with hosting (OQ2); this stage records what each must provide.
- Whether the access log shares a database with the library is decided with the store product; the design holds either way.

## Summary of answers

Answers used for the rules-access infrastructure design:

- Q1, schema changes: numbered SQL migration files in the repository, forward-only and backward-compatible, applied by one migration step in the deploy pipeline under the set-up role, and applied in full to a throwaway database on every pull request (A).
- Q2, database tests: a real PostgreSQL service container in the automatic checks on every pull request that touches this unit or its migrations, with role-permission and two-approvals-at-once tests (A).
- Q3, sign-in per environment: separate identity-provider applications for staging and production, each with its own client ID, secret, redirect address and staff list; staging lists only the builder (A).
- Applied directly: the points listed under "Applied directly as design decisions" above.

## Consolidated Summary Confirmation

Does this all look correct before I generate the artifact?

- Looks correct
- Request changes

[Answer]: Looks correct

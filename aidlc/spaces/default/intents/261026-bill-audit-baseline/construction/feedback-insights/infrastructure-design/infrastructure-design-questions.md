# Infrastructure Design Questions — feedback-insights (U7)

feedback-insights is a service unit. Its design needs these pieces:

- a record store of its own;
- session-keyed rows in session-privacy's session store;
- a deletion job in the shared worker;
- one command on the builder's machine;
- additions to the delivery pipeline.

Hosting and data residency are not decided (OQ1, OQ2), and nothing is deployed until they are (`team.md`). So this stage names the kind of each resource and what the chosen host must provide. It also fixes the parts that do not depend on the host: the record store's place, its migrations, its database tests and the environment layout. Concrete products and a code-based infrastructure description wait for the hosting decision. Only the gaps below are asked.

## Carried from earlier stages

- **NFR Design review 2 (READY)** left two Major points and six Minor ones (`construction/feedback-insights/nfr-design/reviews/review-02.md`):
  - R-05: the late-write guard's synchronous methods cannot read the new asynchronous session store, and "existing callers unchanged" is not true;
  - R-13: the store-clock offset kept as a database setting can be changed by any login;
  - R-14 to R-19: the Minor points.
  Q3 asks which of these this stage settles.
- Still carried to the approval gates and not changed here:
  - Functional Design wording fixes R-17 and R-18;
  - NFR Requirements wording fixes R-09 to R-12;
  - change notes CN-FI1 to CN-FI12;
  - the corrected NFR14.2 storage figure.

## Already settled (not asked again)

- **Automatic checks.** Every pull request already runs the checks in `.github/workflows/checks.yml`:
  - dependency audit and signatures, exact versions, accepted findings;
  - lint, format, type check;
  - Jest with an 80% line floor, the OpenAPI check, Playwright, the client-import guard;
  - Gitleaks and CodeQL;
  - the `database` job, which starts a throwaway PostgreSQL and applies `migrations/` from empty.

  This unit adds to that workflow. It does not replace it.
- **Releases.** Nothing is deployed until hosting is decided. Releases are git tags on `main`. Staging deploys on merge. Production needs the founder's approval after the checks and a post-deploy check pass, and every deployment has a written rollback plan (`team.md`).
- **Store kind, roles and functions.** The record store is PostgreSQL-compatible and is its own logical database (TS-1). It has four roles that can execute functions only (writer, reader, total reader and deletion), owned by a role that cannot sign in (NFR Design security section 2).
- **Retention.** The record store has no backups, and any restore history covers at most 24 hours. Its statement and parameter logging are off, and its routine cleanup stays on (NFR3.7, NFR7.3, NFR8.2).
- **Where things run.**
  - The feedback routes, the store attempt at close and the quality view run in the Next.js app.
  - The deletion job and resumed session ends run in the shared worker, through `ScheduledJob`.
  - The monthly total command runs on the builder's machine (logical-components; Q3 A of NFR Design).
- **Session store.** Session-keyed rows live in the session store that session-privacy chooses, under change note CN-FI12. This stage adds nothing there.
- **Migrations and the migration step.** These follow the rules-access pattern:
  - numbered SQL files, forward-only and backward-compatible;
  - applied by one migration step before the new code starts;
  - the step runs inside the host, or from a protected CI job with a short-lived credential (rules-access cicd-pipeline section 3).

### Applied directly as design decisions

Each of these has one sensible resolution. They are listed in the artifacts.

- **Environments.**
  - Local development and automatic-check runs use a throwaway database with synthetic records only.
  - Staging and production each have their own record store and their own credentials.
  - Staging holds only synthetic records. No real bill reaches any environment before the founder decides residency (NFR9.1).
- **Region.** The record store sits in the one region the founder decides, beside the app and the worker. The latency budgets assume this (performance design, assumptions).
- **Network.**
  - The record store accepts connections only from the app and the worker, over TLS with full certificate checking, and has no public address where the host allows it.
  - The builder's machine reaches it for the monthly total through the host's allow-listed or tunnelled route, as rules-access's builder commands do (R-10's network path).
- **Short-lived instances.** If the chosen host runs short-lived app instances, a pooler in transaction mode sits in front of the record store, with a pool of 1 per role per instance. This unit keeps no session state on a connection, so transaction pooling is safe (performance design, section 5).
- **Seeding the total after a store loss.** This runs as a one-off task through the migration-step mechanism, under the migration owner. It never runs from the builder's machine (R-10 and R-13: the owner cannot sign in, and only the migration owner's login may act as it).
- **Timing tests.**
  - The short form runs on pull requests that change this unit's store code or migrations: 15,000 records.
  - The full heavy-mix form runs nightly on `main` and in the release workflow: 150,000 records, about 11 million group rows.
  - The results block only a release tag, because CI runners are not the final host.
- **Cost.** The unit is designed to run on a free or lowest tier at the pilot, at about 260 MB at typical sizes. The 10-times case (about 2.6 GB typical, up to about 13 to 15 GB) may need a paid plan. That is stated in the hosting decision (NFR14.2).
- **Infrastructure as code.** When the host is chosen, the infrastructure is described in code in the repository and checked by the automatic checks. No console changes are allowed in production.

## Q1. Where the record store lives

The record store must have no backups and at most 24 hours of restore history (NFR3.7), with statement logging off (NFR7.3). The rules-access library store needs the opposite: a daily backup kept 30 days (rules-access NFR3.3). On most managed PostgreSQL products, backups, restore history and logging are set for a whole server, not per database.

A. (Recommended) Its own PostgreSQL-compatible server or project, separate from the library store. It has the no-backup, short-restore-history and logging-off settings, and its own migration owner and four roles. Staging and production each have one. Reason: the retention settings it needs cannot be set per database on most products, and a compromise of the library server does not reach the records. Several free plans allow more than one project or server. If the chosen product's free plan allows only one, the second server is the paid part, and the hosting decision says so.
B. A separate database on the library store's server. Use this only if the chosen product can turn backups and logging off for one database while keeping them for the other. Reason: one server to run and one free tier, but few products allow this, and the hosting checklist would then have to prove it.
C. A separate schema inside the library database. Reason: simplest to run, but the records would inherit the library's 30-day backups, breaking NFR3.7, and TS-1's "own logical database" would no longer hold.
X. Other (please specify)

[Answer]: A

## Q2. How the automatic checks test the record store

The unit's key promises need a real PostgreSQL to prove:

- the role and function matrix;
- the function hardening (no `PUBLIC` execute, `pg_temp` last);
- the time bounds;
- the 500-record deletion batch within 4 s;
- the BR7.3 fold inside `grouped_counts`;
- guarded writes;
- the clock offset.

A fake in-memory store proves none of these.

A. (Recommended) Extend the existing `database` job. The same throwaway PostgreSQL container gets a second, empty database for records, and the record-store migrations are applied to it from empty. This unit's database tests then run against it. The job's path filter gains this unit's store code, its migrations and its tests. Reason: one required check and one container at no extra cost, and the job already always reports, so it can stay required.
B. A separate `records-database` job with its own container. Reason: failures are easier to place, but it adds a second container and another required check to keep in step.
C. Run the record-store database tests only nightly. Reason: lighter pull requests, but a broken migration, grant or time bound could sit on `main` until the next night.
X. Other (please specify)

[Answer]: A

## Q3. Which carried NFR Design points this stage settles

Two of the review points are about roles, settings and limits, which this stage owns:

- R-13: the clock offset can be changed by any login, and no administrative identity is named;
- R-16: the per-role connection limits are below the pool sums: reader 8 against a limit of 4, writer 22 against 20.

R-05 (the guard's interface) and R-14, R-15 and R-17 to R-19 are about code and wording. They belong to the NFR Design approval and the Code Generation plan.

A. (Recommended) Settle R-13 and R-16 here, and carry the rest. Then:
- the clock offset lives in a one-row table that only the migration owner can write, and only the functions read it;
- the migration owner's login is the administrative identity for the offset and for seeding the total;
- each deletion run reports the offset, and a non-zero offset in a hosted environment pages;
- the tests that move the offset run one after another in the database job;
- the connection limits are set from the pool sums with room to spare: writer 30, reader 10, total reader 1, deletion 4.

Reason: these are infrastructure facts the build needs, and leaving them open would let a weak setting reach the migrations.
B. Leave every carried point for the approval gate and settle nothing here. Reason: one place for all the open points, but the migrations would be planned against limits and an offset known to be wrong.
X. Other (please specify)

[Answer]: A

## Assumptions & Open Questions

- The store product, host, worker host, logging service and alerting service are chosen with hosting (OQ2). This stage records what each must provide. [assumption]
- The session store is session-privacy's choice. This unit's only requirement on it is the CN-FI12 interface (NFR8.6). [assumption]

## Summary of answers

These answers are used for the feedback-insights infrastructure design. They were answered in guided mode.

- Q1, where the record store lives: its own PostgreSQL-compatible server or project, separate from the library store. It has no backups, at most 24 hours of restore history and statement logging off, with its own migration owner and four roles. Staging and production have one each. If the chosen product's free plan allows only one server, the second is the paid part, and the hosting decision says so (A).
- Q2, database tests: extend the existing `database` job. The same throwaway PostgreSQL container gets a second, empty records database, the record-store migrations are applied from empty, and this unit's database tests run there. The path filter gains this unit's store code, migrations and tests (A).
- Q3, carried points: R-13 and R-16 are settled here (A):
  - the clock offset is in a one-row table that only the migration owner writes and only the functions read;
  - the migration owner's login is the administrative identity for the offset and the total seed;
  - each deletion run reports the offset, and a non-zero offset in a hosted environment pages;
  - the offset-moving tests run one after another;
  - the connection limits are writer 30, reader 10, total reader 1 and deletion 4.

  R-05, R-14, R-15 and R-17 to R-19 are carried to the NFR Design approval and the Code Generation plan.
- Applied directly: the points listed under "Applied directly as design decisions" above.

## Consolidated Summary Confirmation

Does this all look correct before I generate the artifact?

- Looks correct
- Request changes

[Answer]: Looks correct

# Infrastructure Design Questions — test-set-quality (U10)

test-set-quality is a service unit. Its design needs these pieces:

- a database of its own;
- a private file area with five prefixes (`bills/`, `quarantine/`, `uploads/`, `exports/`, `health/`);
- five jobs in the shared worker, two of which start background tasks;
- a renderer that turns PDF pages into pictures, run as an isolated child of the web app and of the worker;
- additions to the delivery pipeline.

Hosting and data residency are not decided (OQ1, OQ2), and nothing is deployed until they are (`team.md`). So this stage names the kind of each resource and what the chosen host must provide. It fixes the parts that do not depend on the host: where the store lives, the recovery point of the file area, how the renderer is isolated, and how the automatic checks test all of it. Concrete products and a code-based infrastructure description wait for the hosting decision. Only the gaps below are asked.

## Carried from earlier stages

- **NFR Design review 2 (READY)** left four Minor points open (`construction/test-set-quality/nfr-design/reviews/review-02.md`). The NFR design files are frozen after that review, so a fix is recorded here or in the Code Generation plan. Q1 asks which this stage settles:
  - R-10: the file-area planning figure of 20 GB is below the sum of its own parts, about 21.4 GB;
  - R-12: the export claim does not enforce one build at a time, and neither builds nor render tasks have an attempt limit or a failed state;
  - R-13: the build's final transaction does not lock the TestBill rows, so a still-open withdrawal leaves a tiny window;
  - R-14: a part is recorded in `partsServed` before its body has been sent, and the bit set is not updated atomically.
- **Conditions placed on this stage by NFR Design** (security design section 5): outbound network blocked for the renderer, and an operating-system memory limit of 1 GiB on it. If the host cannot give both, the founder decides whether to accept the risk in writing or to choose another host. Q4 covers this.
- **Points for the founder at the approval step,** not changed here:
  - the renderer's residual risk (it could leak the one unredacted original it renders);
  - an original's page opened before it is rendered takes about 3 s;
  - a lost response for the final export part means the export is rebuilt;
  - the relaxation of NFR7.7(b) to "never parsed by the app or worker process itself".
- Still carried to the approval gates and not changed here: Functional Design Minors R-12 to R-14 and the NFR Requirements wording fixes.

## Already settled (not asked again)

- **Automatic checks.** Every pull request already runs the checks in `.github/workflows/checks.yml`:
  - dependency audit and signatures, exact versions, accepted findings;
  - lint, format, type check;
  - Jest with an 80% line floor, the OpenAPI check, Playwright, the client-import guard;
  - Gitleaks and CodeQL;
  - the `database` job (throwaway PostgreSQL, migrations from empty), the `reader-checks` job (image build, Trivy scan, isolation tests with network mode "none") and the `accuracy-runner` job.

  This unit adds to that workflow. It does not replace it.
- **Releases.** Nothing is deployed until hosting is decided. Releases are git tags on `main`. Staging deploys on merge. Production needs the founder's approval after the checks and a post-deploy check pass, and every deployment has a written rollback plan (`team.md`).
- **Store kinds, roles and prefixes.** A PostgreSQL-compatible database and a private S3-compatible file area of the unit's own, with the five process roles and the prefix rights of security design section 1 (TS-1, TS-11).
- **Backups.** The database has daily backups kept 30 days. The file area's recovery point covers `bills/` only, for 30 days. `quarantine/`, `uploads/`, `exports/` and `health/` are never in a recovery point (reliability design section 8).
- **Where things run.** Routes, the beta sink, the health route and on-demand renders in the Next.js app; the five jobs, export builds and render tasks in the one long-lived worker, through `ScheduledJob`; renderer children started by both (logical-components).
- **Migrations and the migration step.** These follow the rules-access pattern: numbered SQL files, forward-only and backward-compatible, applied by one migration step before the new code starts, inside the host or from a protected CI job with a short-lived credential (rules-access cicd-pipeline section 3).

### Applied directly as design decisions

Each of these has one sensible resolution. They are listed in the artifacts.

- **Environments.**
  - Local development and automatic-check runs use throwaway stores with synthetic bills only.
  - Staging and production each have their own database, file area and credentials.
  - Staging holds only synthetic bills. Real intake is refused in every environment until a residency decision is in force, and no real bill reaches any environment before the founder decides residency and hosting (NFR7.12, NFR9.1).
- **Region.** The database and the file area sit in the one region the founder decides, beside the app and the worker. The latency budgets assume this (performance design, assumptions).
- **Network.** The database and the file area accept connections only from the app and the worker, over TLS with full certificate checking, and have no public address or public bucket policy where the host allows it. The builder's machine reaches them only for the restore checklist, through the host's allow-listed or tunnelled route.
- **One worker process for three credentials.** The job, export and render credentials stay in the one worker process, separated by module and an ESLint import rule. Security design section 1 left a split to this stage "if the host makes it cheap". A split would add little: the web app already holds read rights on every prefix, and the code that opens untrusted files already runs in a separate child with no credential. It is reviewed again if the chosen host gives separate worker processes at no cost.
- **Request limiting on the health route.** Where the chosen host offers request limiting, it is set in front of `GET /internal/api/test-set/health` at 60 calls a minute per address. The 30-second cached answer stays as the backstop (security design section 9).
- **The R-10 sizing.** The file-area quota is planned at 25 GB at 2,000 bills (the parts add up to about 21.4 GB, plus room), and about 7 GB at 500 bills. The 80% alert follows the quota.
- **Short-lived app instances.** If the host runs short-lived app instances, a pooler in transaction mode sits in front of the test-set database, with a pool of 1 per role per instance. This unit keeps no session state on a connection.
- **Infrastructure as code.** When the host is chosen, the infrastructure is described in code in the repository and checked by the automatic checks. No console changes are allowed in production.
- **Cost.** The unit is designed to run on a free or lowest tier at the pilot. The database stays under about 5 GB at 2,000 bills. The file area's 25 GB at 2,000 bills is likely beyond a free plan, so the file area may be the paid part, and the hosting decision says so.

## Q1. Which carried NFR Design points this stage settles

All four are small and sit in the design files that are now frozen.

A. (Recommended) Settle all four here, as stated corrections the Code Generation plan applies, each with its test:
- R-10: the 25 GB planning figure above;
- R-12: the claim adds "and no other `building` archive has progress within the last 30 minutes", so one build runs at a time; each archive gets `attempts` with a limit of 3 claims, after which it moves to a new state `failed` and pages; each original gets `renderAttempts` with a limit of 3 claims, after which it stops being claimed and pages, and an on-demand render still works;
- R-13: the build's final transaction reads the TestBill rows `FOR SHARE` after locking the archive row, so a withdrawal that has not committed yet makes the build wait;
- R-14: a part is recorded only after its whole body has been sent, with one atomic `partsServed = partsServed | bit` update, and `downloaded` is set in the same statement when every bit is set.

Reason: they change the jobs, the claim SQL and the tests this stage plans, so leaving them open would let the pipeline be planned against known gaps.
B. Settle R-10 here, and carry R-12 to R-14 to the Code Generation plan. Reason: this stage stays about infrastructure only, but the job limits and pages the pipeline tests would be decided later.
C. Settle none here; raise all four at the NFR Design approval. Reason: one place for every open point, but the quota and alerts would be set from a figure known to be short.
X. Other (please specify)

[Answer]: A

## Q2. Where the test-set database lives

The test-set database needs the same backups as the rules-access library store (daily, kept 30 days), so either server could hold it. BR11.5 asks for "a separate encrypted store" for the test set. A restore of the test set (reliability design section 8) must not roll back the library or the access log.

A. (Recommended) Its own PostgreSQL-compatible server or project, one per environment, apart from the library store and the feedback record store. Statement and parameter logging off, daily backups kept 30 days, its own migration owner and five roles. Reason: it holds real-bill labels and reconciliations, the most sensitive data the project keeps, so a separate server keeps a compromise or a mistake on another store away from it, and a restore affects only the test set. If the chosen product's free plan does not allow a third server, that server is the paid part, and the hosting decision says so.
B. A separate database on the library store's server. Reason: one server fewer and the backups already match, but a restore means building a whole server from a backup and copying out only the test-set database, and the server's logging settings are shared.
C. A separate schema inside the library database. Reason: simplest to run, but it breaks BR11.5's separate store and TS-1's own logical database, and every restore would also roll back the library.
X. Other (please specify)

[Answer]: A

## Q3. How the file area keeps its recovery point for `bills/` only

S3-compatible stores turn versioning on for a whole bucket, not for one prefix. If `quarantine/` were versioned, a deleted unredacted original would stay readable as an old version past its 7 days and 1 hour, and a withdrawn or expired archive past its 2 hours.

A. (Recommended) Two private buckets per environment, with the same key patterns and rights:
- a **pages** bucket holding only `bills/`, with versioning on and a rule that deletes old versions after 30 days; no runtime role may read or delete an old version, and only a restore-only credential, kept in the builder's password manager, may;
- a **working** bucket holding `quarantine/`, `uploads/`, `exports/` and `health/`, with versioning off.

Reason: the recovery point covers exactly `bills/`, deletions elsewhere are final at once, and versioning costs little, because pages are rarely replaced.
B. One unversioned bucket, plus a daily job that copies new `bills/` objects to a second private bucket and deletes copies older than 30 days. Reason: one area for the app, but it adds a job, a credential and copy logic, and a withdrawal must also delete the copies.
C. One versioned bucket, with rules that delete old versions under `quarantine/`, `uploads/` and `exports/` after 1 day. Reason: simplest, but deleted originals and archives stay readable as old versions for up to about 2 days, beyond the 7 days and 1 hour and the 2 hours.
X. Other (please specify)

[Answer]: A

## Q4. How the renderer is isolated on the host

NFR Design made two host controls conditions of this stage: no outbound network for the renderer, and an operating-system memory limit of 1 GiB. Node's permission model gives neither. The project already isolates the bill reader this way: its own image, run with network mode "none", tested by the `reader-checks` job.

A. (Recommended) The same pattern as the bill reader. The renderer is its own small pinned image (Node, `pdfjs-dist` and `@napi-rs/canvas` only), run unprivileged with a read-only file system, network mode "none" (or an operating-system firewall rule denying all outbound traffic for a dedicated renderer user), a 1 GiB memory limit and the 20 s time limit. Both the web app host and the worker host must be able to start it; that is a must-have row of the hosting checklist. A new `renderer-checks` job builds it, scans it with Trivy and runs isolation tests with synthetic PDFs: no socket can be opened, it is killed above 1 GiB and after 20 s, and it holds no variable from its parent. If the web app's host cannot give both controls, the upload check and on-demand renders move to the worker, and the founder is told that page uploads and the first opening of an original's page get slower. If neither host can, the founder accepts the risk in writing or chooses another host. Reason: it turns the stated residual risk into a tested control, using a pattern already in the repository.
B. Keep the renderer as a child process and require only operating-system controls: its own operating-system user with a firewall rule denying outbound traffic, and a memory limit through `prlimit` or a control group. Reason: no extra image, but it is harder to test in the automatic checks and depends on the host allowing firewall rules per user.
C. Record the founder's written acceptance of the risk now, with only Node's permission model and `prlimit`. Reason: least work, but an exploited renderer could send out an unredacted original.
X. Other (please specify)

[Answer]: A

## Q5. How the automatic checks test the test-set stores

The unit's key promises need a real PostgreSQL and a real S3-compatible store to prove: the role and prefix matrix, the export race and generations, the withdrawal locks, the orphan sweep, the idempotent beta sink and the two-bucket recovery point (TS-11).

A. (Recommended) Extend the existing `database` job. The same throwaway PostgreSQL container gets a third, empty database for the test set, and the `migrations/test-set/` sequence is applied from empty. A free, open-source S3-compatible server image, pinned by digest, runs beside it with the two buckets and the prefix policies of section 1. This unit's store and concurrency tests run against both. The job's path filter gains this unit's code, its migrations and its tests. Reason: one required check and no extra cost, and the job already always reports, so it can stay required.
B. A separate `test-set-store` job with its own containers. Reason: failures are easier to place, but it adds another required check to keep in step.
C. Run the store and concurrency tests only nightly. Reason: lighter pull requests, but a broken grant, lock or sweep could sit on `main` until the next night.
X. Other (please specify)

[Answer]: A

## Assumptions & Open Questions

- The store products, the host, the worker host, the logging service and the alerting service are chosen with hosting (OQ2). This stage records what each must provide. [assumption]
- The chosen object store can scope rights by key pattern (`bills/*/render/*`), as S3-compatible stores do. If it cannot, the pictures go under their own prefix `render/` with the same rights (security design, assumptions). [assumption]

## Summary of answers

These answers are used for the test-set-quality infrastructure design. They were answered in guided mode.

- Q1, carried NFR Design points: all four are settled here as stated corrections for the Code Generation plan, each with its test (A):
  - R-10: the file-area quota is planned at 25 GB at 2,000 bills, about 7 GB at 500;
  - R-12: one build at a time (the claim also requires no other `building` archive with progress in the last 30 minutes); `attempts` on an archive with a limit of 3 claims, then a new state `failed` that pages; `renderAttempts` on an original with a limit of 3 claims, then no further claims and a page, with on-demand renders still working;
  - R-13: the build's final transaction reads the TestBill rows `FOR SHARE` after locking the archive row;
  - R-14: a part is recorded only after its whole body is sent, by one atomic bit-set update that also sets `downloaded` when every bit is set.
- Q2, the database: its own PostgreSQL-compatible server or project per environment, apart from the library store and the feedback record store, with statement and parameter logging off, daily backups kept 30 days, its own migration owner and five roles. If the free plan does not allow a third server, it is the paid part (A).
- Q3, the file area: two private buckets per environment, with the same key patterns and rights. A versioned pages bucket holds only `bills/`, old versions are deleted after 30 days, and only a restore-only credential in the builder's password manager can read or delete an old version. An unversioned working bucket holds `quarantine/`, `uploads/`, `exports/` and `health/` (A).
- Q4, the renderer: its own small pinned image, like the bill reader, run unprivileged with a read-only file system, no network (network mode "none" or an outbound-deny firewall rule for a dedicated user), a 1 GiB memory limit and the 20 s limit. Both the web host and the worker host must be able to start it (a must-have hosting row). A new `renderer-checks` job builds, scans and isolation-tests it with synthetic PDFs. If only the web host cannot, its renders move to the worker and the founder is told uploads and first openings get slower; if neither can, the founder accepts the risk in writing or picks another host (A).
- Q5, store tests: the existing `database` job gains a third throwaway database for the test set, with `migrations/test-set/` applied from empty, and a free, open-source S3-compatible server image pinned by digest, with the two buckets and the prefix policies. The path filter gains this unit's code, migrations and tests (A).
- Applied directly: the points listed under "Applied directly as design decisions" above.
- Follow-up from the ambiguity check, applied directly: "started for one file at a time" is kept with the image. Each process keeps up to 2 warm renderer containers; each takes one file and then exits, and a fresh one is started in its place, so the start-up time stays off the request path.

## Consolidated Summary Confirmation

Does this all look correct before I generate the artifact?

- Looks correct
- Request changes

[Answer]: Looks correct

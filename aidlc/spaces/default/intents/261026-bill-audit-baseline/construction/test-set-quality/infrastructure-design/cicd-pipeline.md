# Delivery Pipeline — test-set-quality (U10)

This covers how test-set-quality is built, tested, migrated, released and rolled back. The unit ships inside the app and the worker, plus one image of its own: the renderer.

Hosting is not decided (OQ2), so the deployment steps below are requirements on the pipeline, not named services. This document adds to the automatic checks in `.github/workflows/checks.yml` and follows:

- the rules-access pipeline (`construction/rules-access/infrastructure-design/cicd-pipeline.md`) for the database job, the migration step and the release gate;
- the bill-analysis pipeline (`construction/bill-analysis/infrastructure-design/cicd-pipeline.md`) for an isolated image: the `reader-checks` job, image signing and publishing by digest.

It replaces neither.

## Sources

- What has to be built and protected: `construction/test-set-quality/nfr-design/` (all documents, with the carried points in `reviews/review-02.md`), and `infrastructure-specification.md` and `monitoring-design.md` in this folder.
- Requirement IDs and how each is verified: `construction/test-set-quality/nfr-requirements/` (all files).
- Operations under test: `construction/test-set-quality/functional-design/functional-spec.md` (W1 to W12, scenarios S1 to S23) and `rules.md`.
- The interfaces, `ScheduledJob`, `BetaHandoverSink` and the change rules: `inception/contract-design/contract-summary.md`.
- The existing jobs: `.github/workflows/checks.yml` (`checks`, `secret-scan`, `codeql`, `reader-checks`, `accuracy-runner`, `database`, `findings-report-performance`).
- Team practice on merges, releases, accepted findings and checks: `aidlc/spaces/default/memory/team.md`.
- Answers Q1 to Q5 and the decisions applied directly: `infrastructure-design-questions.md` in this folder.

## 1. Stages and gates

| # | Stage | Runs when | Gate | Requirements |
|---|---|---|---|---|
| 1 | Existing checks: dependency audit and signatures, exact versions, accepted findings, lint, format, type check, Jest with an 80% line floor, OpenAPI check, Playwright, client-import guard, Gitleaks, CodeQL | Every pull request and every push to `main` | Required checks; block merge | NFR20.1, team practice |
| 2 | test-set-quality code tests in Jest, with synthetic bills only: every rule group BR1 to BR11 with a happy path and at least two edge or error cases; scenarios S1 to S23; strict schemas, `UNLISTED_FIELD` and `SCHEMA_VERSION_UNKNOWN`; body limits read before the body; the Origin check; `no-store`, `nosniff`, `frame-ancestors 'none'` and the file headers of security design section 5; content checks (a) and (b) by signature; the result-file read order; the difference order and exact-decimal gate; the promotion two-read sequence against a fake rules-access, including `LIBRARY_CHANGED` and a `setCheckLive` time-out; the settle step with a fake clock; the log scan with canary strings; `TEST_SET_STORE_CLOSED=1` closing routes, sink, health and jobs; start-up refusing an unneeded credential; the renderer pool's limits (2 at a time, queue of 10, 10 s wait) against a fake renderer; R-14's part recording only after a complete, unaborted send | Every pull request (part of the stage 1 Jest job) | Required check; blocks merge | NFR3.4, NFR3.5, NFR6.1, NFR7.3 to NFR7.9, NFR7.14, NFR18.4, NFR20.1 |
| 3 | Architecture checks (ESLint restricted imports): each test-set credential's store client is built only in its own module (web, sweep jobs, export builder, render job); `checkAccess` only in the export module; the rules-access promotion facade only in the promotion module; the renderer started only through the renderer pool; every event and field on the logger's list; no usage-reporting package | Every pull request | Required check; blocks merge | NFR7.2, NFR7.3, NFR7.8, NFR16.1, NFR18.4, NFR21.1 |
| 4 | Database job, extended (Q5 A; section 2). A third throwaway database for the test set, beside the rules-access and record-store ones, on the same pinned PostgreSQL image, with `migrations/test-set/` applied from empty; and an S3-compatible server beside it with the two buckets and the per-credential policies. It runs this unit's store and concurrency tests (section 2) | The job always runs on every pull request. Its test-set steps are skipped when none of the test-set paths of section 2 changed. It also runs nightly on `main` | Required check; blocks merge | NFR3.3, NFR3.6, NFR3.9, NFR3.10, NFR7.2, NFR7.10, NFR7.11, NFR8.2 to NFR8.6, NFR20.1 |
| 5 | Renderer checks, a new job `renderer-checks` (Q4 A; section 2). Builds the renderer image and the renderer bundle once, checks the renderer lock, scans the image with Trivy, and runs the isolation tests and the short renderer timing test with synthetic PDFs on that same image and bundle. On a push to `main` it then signs and publishes that exact image by digest, with a record of the passed test run | Always runs and always reports; skipped inside with "no renderer paths changed" when none changed. Nightly on `main` it runs in full | Required check; blocks merge | NFR7.7, NFR7.13, NFR1.2 |
| 6 | Timing, load and alert tests on synthetic bills, in two places (section 2). **Alert tests:** the alert definitions in `monitoring/alerts/test-set-quality.yml` are fed synthetic event streams by the local rule evaluator `scripts/test-set-quality/check-alerts.ts`, as Jest tests in the stage 1 Jest job. **Timing and load:** a new job `test-set-quality-performance`, written like `findings-report-performance`. Its short form: page open, chunk, page completion with a 25,000,000-byte PDF, a list at 2,000 bills, an export of 200 MB, a 10-minute hourly job beside the one-minute jobs on a fake clock. Its full form also runs a 2 GiB export, the coverage report and dashboard at 2,000 bills, and 5 staff at once at 10 times the pilot volume | Alert tests: every pull request and every push to `main`, with no path filter. Timing job: always runs and always reports; the short form when a test-set path of section 2 changed, otherwise it reports "no test-set paths changed"; the full form nightly on `main` and in the release workflow | Alert tests: required check; block merge. Timing job: a required check that fails only when a test errors. Timing results are recorded and compared with performance design section 9; a miss blocks only a release tag (section 3), because CI runners are not the final host | NFR1.1 to NFR1.6, NFR2.1, NFR2.2, NFR14.1, NFR18.2 |
| 7 | Restore drill. The restore checklist of reliability design section 8 against a synthetic hosted store: close the store, restore the database and the pages bucket's versions to a time, re-apply withdrawals and deletion events, then steps 3 to 7, with a withdrawal, an identifier check and a beta hand-over after the backup time. Timed against the 4-hour recovery target. The drill also checks, with the restore-only credential, that no old version older than 30 days is left in the pages bucket | Before launch, then every quarter, by hand with the checklist. Its automated part (the re-apply and step 6 delete logic against synthetic stores) runs in stage 4 | Elapsed time and result kept with the quarter's records. A failure or an overrun blocks the next release | NFR3.3, NFR8.3 |
| 8 | Release workflow (production only): the release-gate checks of the rules-access pipeline, plus the additions of section 3 here, then the tag | Started by hand from `main` when the founder wants a production release | Creates the tag only when every check passes | NFR7.12, NFR9.1, NFR16.1 |
| 9a | Staging deployment | Automatically on every merge into `main`, once hosting is decided | Deploys the merged commit after stages 1 to 6 passed on it, runs the migration step (section 4), then the post-deploy checks (section 6) | NFR3.7, NFR18.1, team practice |
| 9b | Production deployment | After stage 8 created a tag, and only once the founder approves the protected production environment | Deploys only a tag with a passed release record that has already run in staging, then the migration step and the post-deploy checks | NFR3.7, NFR18.1, team practice |
| 10 | Pre-launch third-party security test | Once, before the first production release that handles real bills. The same test as rules-access stage 9. Its scope adds: the renderer and its isolation on the real host; the two buckets' policies, including old-version access; the export build race and downloads; the beta sink; the health route's caching | The founder does not approve that release until high and critical findings are fixed or accepted with a written reason that expires within 90 days | NFR7.13 |

## 2. Job changes

### The database job (stage 4)

The existing `database` job in `.github/workflows/checks.yml` is extended. No new job is added for the stores (Q5 A).

- **Path filter.** The job's path filter also matches `units/test-set-quality/`, `migrations/test-set/`, `tests/db/test-set-quality/`, `tests/unit/test-set-quality/`, `tests/fixtures/synthetic/test-set-quality/`, `scripts/test-set-quality/` and `contracts/server/store/`.
- **The third database.** `npm run test:db:up` starts a third database for the test set on the same pinned PostgreSQL image, with a password made in the run, and exports its URL to the test step only. `test:db:down` removes all three.
- **The S3-compatible server.** A free, open-source S3-compatible server image, pinned by digest, runs as a second container. The set-up script creates the pages bucket with versioning on and the working bucket unversioned, applies the lifecycle rules, and creates one credential per role with the prefix policies of security design section 1, plus the restore-only credential. The same policy definitions are used later by the infrastructure code, so the tests check the policies that ship.
- **Choosing the S3-compatible server.** The Code Generation plan names the server against these criteria, and records its licence and that it is free to use in CI:
  - per-bucket versioning, with one bucket left unversioned;
  - policies per credential scoped by key pattern (`bills/*`, `bills/*/render/*` and the working prefixes);
  - separate policy actions for old versions, so a credential can be refused listing, reading or deleting an old version while it can use the current one;
  - lifecycle rules for old versions, for prefixes and for incomplete multipart uploads, readable back through the API;
  - ranged reads and streamed multipart writes.

  The set-up script ends with a self-check that fails the job if the server does not enforce them: a runtime credential's read of an old version must be refused, the restore-only credential's must succeed, a key-pattern denial must hold, and the lifecycle rules must read back as set. So a server that ignores policies cannot make the matrix tests pass.
- **What CI cannot test.** Lifecycle expiry takes days, so CI checks only that the rules are set as written. The post-deploy check reads them from the real buckets (section 6), and the quarterly restore drill (stage 7) also checks that an old version older than 30 days is gone.
- **What it tests** (against both containers):
  - **The role and prefix matrix.** One test per row: each listed right succeeds, and a sample of unlisted ones is refused. The sample includes the web credential writing under `exports/`, the job credential reading a page, the render credential deleting a page or an original outside `*/render/`, any role deleting a DeletionEvent, and any runtime credential listing or reading an old version in the pages bucket.
  - **The recovery point.** A deleted object in the working bucket leaves no old version. A deleted page leaves an old version that only the restore-only credential can read.
  - **The export race (R-03, R-13).** A withdrawal injected before the claim, during the stream, between the archive lock and the bill check, between the check and the update, and paused after its bill update but before its commit while a new archive is created. The paused withdrawal is tested twice: committing after 2 s, and committing after 6 to 8 s, past the 5 s that other roles allow and within the export role's 10 s lock wait. Each ends with no downloadable `ready` archive, no AccuracyExport row and no file after the next sweep, and none deadlocks. A withdrawal held past 10 s makes the build fail with a lock time-out and raise `attempts`, and the archive never reaches `ready`.
  - **Generations and one build at a time (R-12).** Two claim ticks during one build give one generation. A second `building` archive is not claimed while the first makes progress. Two claimers started at the same moment on two different archives, as during a deploy overlap of two workers, end with exactly one claim. A taken-over build that wakes up changes nothing. A third stall moves the archive to `failed`, and the sweep deletes its generations.
  - **Render claims (R-12).** A render task that dies is claimed again after 10 minutes and continues from the next page. After 3 claims the original is not claimed again and the gave-up gauge counts it.
  - **Parts (R-14).** Parts fetched at once by two requests all end in `partsServed`. The state becomes `downloaded` exactly once, and the file is deleted only then.
  - **Deletions.** Withdrawal, identifier found, redaction, quarantine expiry, archive expiry and upload abandonment, each with the file area down for one run and then the hourly retry.
  - **The orphan sweep.** A withdrawal during a render, during an upload completion, and a sink crash after its temporary write: each leaves no file after the next sweep, and nothing younger than 1 hour is removed.
  - **The beta sink.** Two identical hand-overs at once leave one bill; identical bytes 11 minutes later make a second bill. With the working bucket's test quota at 95%, a hand-over and an upload completion answer `STORE_UNAVAILABLE` and store nothing.
  - **Promotions.** Two promotions at once leave one pending record and one `LIBRARY_BUSY`. The trigger refuses an update from any status but `pending`.
  - **Restore logic.** The automated parts of the restore checklist (re-applying withdrawals and deletion events, step 4 and step 6) against a synthetic store.
  - **Migrations.** Every file applies from empty and is re-applied as a no-op. A deliberately failing test migration stops halfway and leaves the schema exactly as before it started, and the runner reports the failure and exits non-zero.
- **Test order.** The tests that use the fake clock across transactions or inject a withdrawal at a set point run one after another in their own files, with Jest's `--runInBand` for those files. The rest run in parallel, each with its own bills.
- **No timing here.** The timing and load tests run in their own job (below), so this job's nightly 120-minute limit is not shared with them.

### The test-set-quality-performance job (stage 6)

A new job, written like `findings-report-performance`. It always runs and always reports, so it can be a required check.

- **Path filter.** The test-set paths of the database job above, plus `tests/perf/test-set-quality/`, `jest.test-set-quality-perf.config.ts`, `package-lock.json` and `.github/workflows/checks.yml`. A schedule event or a release-workflow call sets the full form; a matching change sets the short form; otherwise it reports "no test-set paths changed".
- **Stores.** Its own throwaway test-set database and S3-compatible server, started with the same set-up scripts as the database job, so the timing runs against the same settings and policies.
- **Steps.** Check out, set up Node from `.nvmrc`, `npm ci` from the committed lockfile, start the stores, seed synthetic bills (2,000 for the list and dashboard tests), run `jest -c jest.test-set-quality-perf.config.ts --runInBand` with the form as an argument, then keep `perf-results/test-set-quality.json` as an artifact for 30 days.
- **Time limit.** 45 minutes for the short form; 90 minutes for the full form, where the 2 GiB export takes the most. It runs beside the database job and the other performance jobs, not inside them.
- **Release workflow.** The release workflow (stage 8) calls the same job in its full form on the release commit and reads its results file.

### The alert tests (stage 6)

- The alert rules live as definitions in `monitoring/alerts/test-set-quality.yml`, written against the event and metric names of monitoring-design.
- `scripts/test-set-quality/check-alerts.ts` is a small local evaluator for those definitions, with no service behind it. Jest tests in `tests/unit/test-set-quality/alerts/` feed it synthetic event streams and check that each alert (a) to (l) fires at its threshold and clears afterwards, including the cases of monitoring-design ("Alert tests").
- They run in the stage 1 Jest job, so they need no path filter and always report. When hosting is chosen, the same definitions are translated into the alerting service's format, and a test checks that the translation names every alert.

### The renderer-checks job (stage 5)

A new job, `renderer-checks`, written like `reader-checks`. It always runs and always reports, so it can be a required check.

- **Path filter.** `renderer/`, `units/test-set-quality/render/`, `tests/renderer/` and the renderer lock file.
- **Steps:**
  1. Check out, set up Node from `.nvmrc`, `npm ci` from the committed lockfile.
  2. Renderer lock: the installed `pdfjs-dist` and `@napi-rs/canvas` match their exact pinned versions, and `@napi-rs/canvas` is the only native module in the renderer's dependency tree.
  3. Build the renderer bundle once (`renderer-bundle.tgz`) and record its SHA-256. Build the renderer image once from `renderer/Dockerfile`, copying in that same bundle, with the Node base pinned by digest, an unprivileged user and a read-only program folder. Load it into the runner and record its image ID. Nothing is rebuilt after this step.
  4. Scan that image with Trivy, and block unaccepted high and critical findings through `scripts/check-trivy.mjs` and `security/accepted-findings.json`.
  5. Run the isolation tests with `jest -c jest.renderer.config.ts tests/renderer` on that image and that bundle, in both forms:
     - **container form:** the image with network mode "none", a 1 GiB memory limit with swap off, a read-only file system, no capabilities and at most 64 processes;
     - **process form:** the same bundle (checked by its SHA-256) started by the launcher of the infrastructure specification as a child under its own user, inside a test container that plays the host's part: it applies an outbound-deny rule for that user and a control-group memory limit. The test checks that the app side holds none of those rights and asks only the launcher.
  6. Write `renderer-tested.json`: the image ID, the bundle's SHA-256, the commit, the run ID and "isolation tests passed". Keep it and the timing results as build artifacts for 30 days.
  7. On a push to `main` only, and only after steps 4 and 5 passed: push that same loaded image to the code host's container registry, which gives its digest; sign the digest with the code host's keyless signing; attach `renderer-tested.json`, now with the digest, to it as a signed attestation; and publish the bundle with its SHA-256 as a release artifact of the same run.
- **What the isolation tests check,** each with synthetic PDFs only:
  - no DNS lookup and no TCP or UDP connection can be made;
  - a PDF that makes the renderer allocate past 1 GiB ends with outcome `memory`;
  - a page that takes over 20 s ends with outcome `timeout`;
  - the environment is empty and holds no variable of the parent;
  - no file can be written and no child process started;
  - crafted PDFs with JavaScript, XFA, embedded files, launch actions and embedded fonts render without running any of it, or are refused for an upload check;
  - the output is PNG only, within 4,000 pixels on its longer side;
  - the warm pool replaces each renderer after one file.
- **Timing.** The short form renders synthetic 1 MB, 5 MB and 25 MB PDF pages and records the times (NFR1.2). The full form, nightly, adds a 60-page original. A typical page over 1 s is reported in the run summary; it does not fail the job (performance design, assumptions).
- **Publishing.** Build once, test that build, scan it, sign it, push it (step 7). The published digest is therefore the image the isolation tests ran on, and its signed attestation says so. Images are tagged only by digest, as for the reader image. A follow-up pull request sets the pinned digest and bundle SHA-256, goes through the normal checks, and the image is used nowhere until it merges.
- **The process form ships the tested bundle.** When hosting is chosen and the app and worker images are built, their build takes the bundle from the published release artifact and refuses it unless its SHA-256 matches the pinned one. The post-deploy renderer self-test (section 6) also reports the bundle's SHA-256, and the check compares it. The bill-analysis pipeline's open review point R-04 on that follow-up pull request (required checks on bot pull requests and job permissions) applies here too and is settled with it in the CI Pipeline stage.

## 3. Release-gate additions (stage 8)

These run on top of the rules-access release-gate checks:

- **Migrations.** Every file in `migrations/test-set/` applied cleanly from empty in stage 4. Each one is backward-compatible with the previous release, which is checked by running the previous release's test-set store tests against the new schema.
- **Performance.** The full form of the `test-set-quality-performance` job, run by the release workflow on the release commit, meets performance design section 9. A miss blocks the release workflow until the same test passes in staging, or until the founder records a dated exception with a reason in the release record.
- **Renderer.** The release names the pinned renderer image digest and bundle SHA-256. The check verifies the digest's signature and reads its signed `renderer-tested.json` attestation: it must name that digest, that bundle SHA-256 and "isolation tests passed". A digest without that attestation fails the release.
- **Store settings (only when real bills are handled).** The release record names the recorded check of the production stores against the infrastructure specification: the database's own server, backups daily kept 30 days, statement and parameter logging off; the pages bucket versioned with the 30-day rule; the working bucket never versioned; public access blocked; the per-credential policies matching the tested ones; everything in the founder's region.
- **Renderer isolation on the host (only when real bills are handled).** The release record names the post-deploy renderer check (section 6) passing on the production host, or the founder's written decision from the hosting checklist.
- **Residency.** No release that handles real bills is tagged before a residency decision exists, and production start-up refuses a test-only decision (NFR7.12).
- **Restore drill.** The last stage 7 drill passed within its quarter.

## 4. Test-set migrations

- **Files.** The test set has its own numbered SQL sequence in `migrations/test-set/`, applied in order and forward only. It has its own migrations table, so it never mixes with `migrations/` (rules-access) or `migrations/records/`. Each file states what it adds and has a test. The files create the tables of `entities.md` with the additions of security design section 14 and of the infrastructure specification (ExportArchive `attempts` and the `failed` state; BillFile `renderAttempts`), the indexes, the owner and the four process roles, the column-level grants, the partial unique index and the trigger. They seed no bill.
- **One transaction per file.** The runner applies each file, and records it in the migrations table, inside one transaction, so a file that fails halfway leaves the schema as it was. PostgreSQL runs table, index, role, grant and trigger changes inside a transaction. A statement that cannot run in one (such as `CREATE INDEX CONCURRENTLY`) is not used; if one is ever needed, it goes alone in its own file, marked as such, and its test checks that a retry after a failure is safe.
- **A failed step stops the deployment.** If the migration step fails, the deployment stops there: the new app and worker are not started, the previous release keeps serving against the unchanged schema, the post-deploy checks do not run, and the failure is recorded in the release record. The fix is a new commit or a corrected file before it was ever applied.
- **Compatibility.** A change is made in two steps over two releases: first add the new structure and write to both, then remove the old one in a later release. The previous release must keep working against the new schema (rollback, section 7).
- **Who applies them.** The same migration step as rules-access applies them, in each deployment (stages 9a and 9b), before the new code starts. It runs as the test-set database's migration-owner login, a member of `hbc_ts_owner` and the only login allowed to change structure, roles, grants or triggers. The app, the worker and the builder's machine cannot read that credential. A file whose checksum changed after it was applied is refused.
- **Where the step runs.** On the same two mechanisms as rules-access, recorded once in the hosting decision: inside the host as its release command, or from CI in the protected environment with a one-job credential through a short-lived identity token and a network path opened for that job only. For production, the credential can be obtained only after the founder's approval.
- **Buckets are not migrated.** The buckets, their versioning, lifecycle rules, policies and `health/probe` are created and changed only by the infrastructure code, never by a migration or the app. A change to them goes through a pull request like any code.
- **Protecting the stores from a change.** The stage 4 matrix tests assert the final rights in both stores, so a migration or a policy change that weakens a protection fails the pull request.

## 5. Secrets in CI and at run time

- The code host's CI holds no test-set credential for staging or production, and no long-lived migration-owner credential. The database job uses throwaway stores with credentials made inside the run. The renderer job holds no secret and reads the repository only.
- At run time, each credential comes only from the platform's secret store, per environment: the web app identity can read the app role and the web file credential; the worker identity can read the job, export and render database credentials and their three file credentials. Start-up refuses to run if a credential the process does not need is present.
- The renderer is given no credential and no environment at all.
- The restore-only credential exists only in the builder's password manager. Every use is written in the restore record.
- To rotate a credential, change it in the secret store and then restart. The pipeline never prints a secret, and the Gitleaks scan covers the repository's full history.

## 6. Deployment and post-deploy checks

1. Staging: deploy the merged commit on every merge into `main`, once hosting is decided. Production: deploy the release tag after the founder approves the protected environment.
2. Apply any infrastructure-code change, run the migration step (section 4), then start the new app and worker with the pinned renderer digest.
3. Post-deploy checks:
   - the health route answers `{ "status": "ok" }`, and the probe's result arrives in the logging service;
   - a test-set route answers `403` to a request with a foreign Origin, and `401` without a session;
   - `TEST_SET_STORE_CLOSED` is not set;
   - the renderer self-test on the host: the deployed renderer renders a synthetic PDF, is refused a network connection, and is killed above its memory limit, in both the web app and the worker (or the worker only, where renders moved there); it reports the image digest or bundle SHA-256, which must match the pinned one;
   - the pages bucket has versioning on with the 30-day rule; the working bucket has versioning off; the lifecycle rules of both read back as the infrastructure specification says; public access is blocked on both; `health/probe` exists; a runtime credential is refused an old-version read;
   - the bucket-size metrics (`test_set_file_area_bytes`) are present for both buckets;
   - the database's role timeouts and connection limits read as the infrastructure specification says; TLS 1.2 or later is enforced and plain connections are refused;
   - the one-minute jobs' first `scheduled-job.ran` events arrive within 2 minutes of the worker starting;
   - a test alert reaches the builder;
   - the deployed configuration of the app and the worker has `NEXT_TELEMETRY_DISABLED=1`, read from the host's configuration after the deploy rather than from the build.
4. Production repeats steps 2 and 3, and the founder confirms the post-deploy checks before the release counts as done.
5. A failed post-deploy check, the renderer self-test included: in staging, the deployment counts as failed, the previous release is redeployed there, and nothing from that commit can be tagged until a later commit passes in staging. In production, the rollback of section 7 starts at once, before staff use the release.

Staging uses its own stores and synthetic bills only. No real bill reaches any environment before the founder decides residency and hosting (NFR9.1).

## 7. Rollback

- **Code.** The app and the worker roll back by redeploying the previous release tag. Every migration is backward-compatible with the previous release, so the previous code runs against the new schema.
- **Renderer.** The previous release's renderer digest is redeployed with it. Digests are never overwritten, so the previous image is always there.
- **Schema.** A migration is never reversed with a down script. A bad change is fixed by a new forward migration. A file that failed is never half-applied, because each file runs in one transaction (section 4).
- **Bucket settings.** A bad policy or lifecycle change is reverted by a pull request to the infrastructure code. If a change ever turned versioning on in the working bucket, that bucket is replaced: a new unversioned bucket is created, its live objects are copied, and the old one is emptied of every version and deleted, because versioning cannot be turned off once on.
- **Data.** A lost or damaged store is restored with the restore checklist (reliability design section 8), with the store closed by `TEST_SET_STORE_CLOSED=1` throughout.
- **Bad release.** A release that fails the post-deploy checks is rolled back before staff use it, and the failure is recorded in the release record.

## 8. Carried review points and change notes

These are changes the earlier stages' reviews and answers asked to have listed at the approval step. None is applied until then.

| Point | Handled by |
|---|---|
| NFR Design review-02 R-10 (file-area figure) | Settled here: 25 GB at 2,000 bills, about 10 GB at 500 (infrastructure specification, "File-area sizing") |
| NFR Design review-02 R-12 (one build at a time; attempt limits; failed state) | Settled here: the claim condition, `attempts` and `failed`, `renderAttempts`, alerts (j) and (k); tested in stage 4 |
| NFR Design review-02 R-13 (bill rows not locked in the final transaction) | Settled here: `FOR SHARE` after the archive lock; the paused-withdrawal test in stage 4 |
| NFR Design review-02 R-14 (part recorded before its body was sent) | Settled here: recorded after a complete, unaborted send by one atomic statement; tested in stages 2 and 4 |
| The two host controls on the renderer (security design section 5) | Settled here by Q4 A: the renderer image, its tests in stage 5 and the post-deploy self-test |
| Founder items: the renderer's residual risk; about 3 s for an original's page not yet rendered; a lost final export part means a rebuild; the NFR7.7(b) relaxation; renders moving to the worker on a host that cannot isolate them; the new alerts (j), (k) and (l); new originals refused at 95% of the working bucket's quota | Raised at the approval step |
| bill-analysis Infrastructure Design R-04 (follow-up digest pull request) | Shared with the renderer's publishing; settled in the CI Pipeline stage |
| Functional Design Minors R-12 to R-14; NFR Requirements wording fixes; the change notes of functional-spec section 10 and CN-TQ1 to CN-TQ6 | Raised at the Functional Design, NFR Requirements and NFR Design approvals; applied in Code Generation |

## Assumptions & Open Questions

- The test-set migrations use the same small runner as rules-access, pointed at a third directory and database. This is named at Code Generation. [assumption]
- The CI runner can start a third database and an S3-compatible container in the same job within its time limit. The timing and load tests have their own job, and its 2 GiB export and 2,000-bill tests run only nightly and in the release workflow, so they do not slow pull requests or share the database job's time limit. [assumption]
- There is no release workflow in the repository yet. Stage 8 adds to the rules-access release gate, which is written in the CI Pipeline stage together with this unit's additions.
- Hosted Linux runners can run a container with network mode "none" and, for the process-form test, a test container allowed to set an outbound-deny rule. The `reader-checks` job already relies on the first. [assumption]
- The restore drill (stage 7) is manual, because it needs the hosted stores, which exist only after hosting is decided.

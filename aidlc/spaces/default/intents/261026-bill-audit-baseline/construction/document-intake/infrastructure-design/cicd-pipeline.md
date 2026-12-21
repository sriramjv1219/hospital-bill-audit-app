# Delivery Pipeline — document-intake (U3)

This document covers how document-intake is built, tested, migrated, released and rolled back. The unit ships inside the app and the worker. It replaces the stand-in `contracts/standins/documentIntake.ts` behind the same contracts. It has no image of its own: its renderer modes are added to the one renderer image and bundle that test-set-quality built.

Hosting is not decided (OQ2), so the deployment steps below are requirements on the pipeline, not named services. This document adds to the automatic checks in `.github/workflows/checks.yml` and follows two earlier pipelines. It replaces neither:

- the rules-access pipeline (`construction/rules-access/infrastructure-design/cicd-pipeline.md`) for the database job, the migration step and the release gate;
- the test-set-quality pipeline (`construction/test-set-quality/infrastructure-design/cicd-pipeline.md`) for the S3-compatible server, the `renderer-checks` job, the renderer's publishing by digest, and the alert tests.

## Sources

- What has to be built and protected: `construction/document-intake/nfr-design/` (all documents, with the carried points in `reviews/review-02.md`), and `infrastructure-specification.md` and `monitoring-design.md` in this folder.
- Requirement IDs and how each is verified: `construction/document-intake/nfr-requirements/` (all files).
- Operations under test: `construction/document-intake/functional-design/functional-spec.md` (W1 to W16, scenarios S1 to S27).
- The interfaces, `ScheduledJob`, `SessionLiveness`, `BetaHandoverSink`, the time-limit table and the change rules: `inception/contract-design/contract-summary.md`.
- The existing jobs: `.github/workflows/checks.yml` (`checks`, `secret-scan`, `codeql`, `reader-checks`, `renderer-checks`, `accuracy-runner`, `database`, `findings-report-performance`, `test-set-quality-performance`).
- Team practice on merges, releases, accepted findings and checks: `aidlc/spaces/default/memory/team.md`.
- Answers Q1 to Q4 and the decisions applied directly: `infrastructure-design-questions.md` in this folder.

## 1. Stages and gates

| # | Stage | Runs when | Gate | Requirements |
|---|---|---|---|---|
| 1 | Existing checks: dependency audit and signatures, exact versions, accepted findings, lint, format, type check, Jest with an 80% line floor, OpenAPI check, Playwright, client-import guard, Gitleaks, CodeQL | Every pull request and every push to `main` | Required checks; block merge | NFR20.1, team practice |
| 2 | document-intake code tests in Jest, with script-generated synthetic files only (section 2, "Code tests") | Every pull request (part of the stage 1 Jest job) | Required check; blocks merge | NFR3.3, NFR3.11, NFR4.1 to NFR4.3, NFR5.1, NFR6.1, NFR7.3 to NFR7.6, NFR7.14 to NFR7.16, NFR8.1, NFR8.6, NFR8.7, NFR11.1, NFR11.2, NFR13.1, NFR16.1, NFR18.1, NFR18.4, NFR20.1, NFR20.2 |
| 3 | Architecture checks (ESLint restricted imports): each intake credential's client is built only in its own module (web routes, the sweep, the reading calls); the renderer is started only through the intake renderer client (LC-6) or test-set-quality's pool; every event and field on the logger's list; no usage-reporting package; the stand-in no longer imported by the production container | Every pull request | Required check; blocks merge | NFR7.2, NFR7.8, NFR18.4, NFR21.1 |
| 4 | Database job, extended (Q4 A; section 2). A fresh throwaway database holding only the `document_intake` schema, with `migrations/document-intake/` applied from empty, and an intake bucket on the pinned S3-compatible server. It runs this unit's store, lock, permit and deletion tests | The job always runs on every pull request. Its intake steps are skipped when none of the intake paths of section 2 changed. It also runs nightly on `main` | Required check; blocks merge | NFR3.2 to NFR3.10, NFR7.2, NFR7.4, NFR7.15, NFR8.2 to NFR8.5, NFR14.5 to NFR14.8 |
| 5 | Renderer checks, extended (Q4 A; section 2). The intake modes are tested on the same built image and bundle, in both forms | Always runs and always reports; skipped inside with "no renderer paths changed" when none changed, its filter now including the intake paths. Nightly on `main` it runs in full | Required check; blocks merge | NFR1.2, NFR1.3, NFR4.1 to NFR4.3, NFR7.7 to NFR7.11, NFR7.16, NFR7.17 |
| 6 | Alert tests. The definitions in `monitoring/alerts/document-intake.yml` fed synthetic event streams by the local rule evaluator, as Jest tests in the stage 1 Jest job (monitoring-design, "Alert tests") | Every pull request and every push to `main`, with no path filter | Required check; blocks merge | NFR18.2, NFR18.3 |
| 7 | Timing, load and stress tests (section 2, "Speed and capacity in Build and Test") against a test environment with synthetic files | In Build and Test, before the first release that turns this unit on, and in the release workflow when this unit's code, the renderer or the record-store settings changed | A miss blocks only a release tag (section 3) | NFR1.1 to NFR1.6, NFR2.1, NFR14.1 to NFR14.4, NFR14.7 |
| 8 | Recovery drill: drop and recreate the intake record store and the bucket, time it against the 2-hour target, and check that a new upload works (NFR3.2) | Before launch in a test environment, then once a year, by hand with a checklist. The automated part (a job in progress when the records vanish) runs in stage 4 | The time and result are kept with the release records. A failure blocks the next release | NFR3.2 |
| 9 | Release workflow (production only): the rules-access release-gate checks, plus the additions of section 3, then the tag | Started by hand from `main` when the founder wants a production release | Creates the tag only when every check passes | NFR7.13, NFR9.1, NFR19.1 |
| 10a | Staging deployment | Automatically on every merge into `main`, once hosting is decided | Deploys the merged commit after stages 1 to 6 passed on it, runs the migration step (section 4), then the post-deploy checks (section 6) | NFR3.1, NFR18.5, team practice |
| 10b | Production deployment | After stage 9 created a tag, and only once the founder approves the protected production environment | Deploys only a tag with a passed release record that has already run in staging, then the migration step and the post-deploy checks | NFR3.1, NFR18.5, team practice |
| 11 | Pre-launch third-party security test, the same as rules-access stage 9. Its scope adds: crafted files against the upload path (NFR7.12); the renderer's intake modes and their isolation on the real host; the bucket's per-credential rights; the chunk route's limits; the Origin check and the rate limit | Once, before the first production release that handles real bills | The founder does not approve that release until high and critical findings are fixed or accepted with a written reason that expires within 90 days | NFR7.12, NFR7.13 |

## 2. Job changes

### Code tests (stage 2)

Every rule group with a happy path and at least two edge or error cases, against fakes of the stores and the renderer. They cover:

- scenarios S1 to S27;
- the route boundary: session, gate, the Origin check, body limits read before the body, `no-store`;
- the rate limit's fixed window;
- the input and content checks by signature;
- chunk offsets and resume;
- the answer-by-state table;
- the replacement rules;
- the stable page IDs and the same-files-same-result rule;
- the zod schemas against the OpenAPI document;
- the closed log lists;
- the marker test (S27), with script-generated synthetic files only;
- the production profile refusing the beta;
- start-up refusing a credential the process does not need.

The Q1 corrections also have tests here:

- **R-11:** a waiter takes a free permit past an older ticket whose session already holds one, and not past any other.
- **R-12:** the `burst` label against a fake clock, at 4 and at 5 arrivals in 10 s.
- **R-13:** a platform failure deletes its `a<n>/` keys and leaves `splitAttempt` unchanged; a failed key deletion keeps the number.
- **R-14:** the cut stopped 80 s after taking its permit; holder fields cleared on release.

### The database job (stage 4)

The existing `database` job in `.github/workflows/checks.yml` is extended. No new job is added (Q4 A).

- **Path filter.** A third switch beside the test-set one matches:
  - `units/document-intake/`;
  - `migrations/document-intake/`;
  - `tests/db/document-intake/` and `tests/unit/document-intake/`;
  - `tests/fixtures/synthetic/document-intake/` and `scripts/document-intake/`;
  - `infra/document-intake/` and `contracts/server/store/`.

  It is set on a match and nightly. Otherwise it reports "no intake paths changed".
- **The database.** `npm run test:db:up` starts one more throwaway database on the same pinned PostgreSQL image, with a password made in the run, and exports its URL to the test step only. The `document_intake` schema in it starts empty. The set-up creates `di_owner`, `di_web`, `di_worker` and the migration login with the per-role timeouts and connection limits of the infrastructure specification. `test:db:down` removes it with the others.
- **The intake bucket.** The pinned S3-compatible server gains an unversioned intake bucket. Its lifecycle rules and per-credential policies are applied from `infra/document-intake/s3-policies/`: web, worker, and worker with the Q3 fallback's put rights. These are the same definitions the infrastructure code uses later, as for `infra/test-set/`. The set-up self-check fails the job in four cases:
  - the web credential can list;
  - the worker credential can put outside the fallback policy;
  - the lifecycle rules do not read back as set;
  - deleting an absent key answers anything but success or "not found".
- **What it tests,** against both containers:
  - **The role matrix.** Each listed right succeeds, and a sample of unlisted ones is refused, including `di_web` changing structure and the web credential listing.
  - **The intake lock.** 21 parallel announcements across two processes give exactly one `LIMIT_FILES`. A removal sent to one process waits for a cut in the other, at most 5 s (NFR3.5, NFR3.11).
  - **Permits.** Eight completions across two processes never hold more than 4 permits. A session never holds two. Arrival order holds except for the R-11 skip. An 11th waiter answers `busy` with its file still `receiving`. A dead ticket is skipped after 15 s. A permit whose holder died is taken again after its 90 s lease. The `NOTIFY` wake-up works, and so does the 250 ms retry with the listening connection cut.
  - **Completion.** Steps 1 to 10, with the process killed before the commit, between the commit and the original's deletion, and after both. The stuck reset (`WHERE state='splitting' AND split_attempt=m`) racing a slow cut gives a reset file or a complete one, never both. A replacement in `splitting` keeps its `one_pending_replacement` row.
  - **The key space.** After every scenario, the bucket holds only `c/0..c/<chunkCount-1>`, `o` and `a1/..a5/` keys, and a sixth split attempt is refused.
  - **Deletion.** Release, removal, refusal, session end and the cap, each with the object store down once and then the retry. Session deletion deletes keys first and records last. It waits at most 5 s for live writes, then goes on. A write arriving after deletion started is refused. An empty session is deleted without error. A full synthetic session (20 files, 60 pages) is deleted within 10 s.
  - **The sweep.** 300 synthetic sessions take two runs. Backdated files in every state are deleted at the cap. Tickets older than 15 s and `completion_arrival` rows older than 1 minute are deleted.
  - **The rate count.** The 301st call in a minute across two processes gets 429.
  - **Session-keyed entities.** A test fails when an intake table holding `sessionId` is missing from `listSessionKeyedEntities`.
  - **Migrations.** Every file applies from empty and is re-applied as a no-op. A deliberately failing test migration leaves the schema as before.
- **Test order.** The tests that kill a process, use a fake clock across transactions or hold permits run one after another with `--runInBand` for those files. The rest run in parallel, each with its own session.

### The renderer-checks job (stage 5)

The existing `renderer-checks` job is extended. Its steps, image build and publishing stay as built.

- **Path filter.** It also matches `units/document-intake/render/`, `renderer/intake/` and `tests/renderer/document-intake/`.
- **Renderer lock.** It also checks that `@neslinesli93/qpdf-wasm` 0.3.1 and `libheif-js` (libheif 1.23.7) are installed at their exact pinned versions with their integrity hashes. Their `.wasm` files are copied into the read-only program folder, and the LGPL notices sit beside them. `@napi-rs/canvas` stays the only native module.
- **Intake-mode tests,** on that image and bundle, in both forms (container and launcher), with script-generated synthetic files only:
  - **Route test first:** the qpdf build runs under `--permission --allow-fs-read=<program folder>` with a password through `--password-file` on the in-memory file system. If it fails, the job fails and the point goes back to the NFR Design (security-design section 7).
  - PDFs of 1, 10 and 60 pages, at 1 MB, 5 MB and 25,000,000 bytes, including producer-style files from common office and scanner tools.
  - The strict check: no `/S` naming a PDF 2.0 action survives, and the structure `/A` and `/PieceInfo` are allowed. Crafted PDFs with JavaScript, embedded files, launch actions and XFA come out clean or are refused.
  - Passwords: a wrong password, a right one, and owner-password-only files.
  - Photos: JPEG, PNG, WebP and HEIC at 1 MB and 12 MB, with each EXIF orientation. A photo over 50 megapixels is refused.
  - Limits: memory above 1 GiB ends `memory`, a cut over 30 s ends `timeout`, parts stay within their bounded sizes, and the answer is streamed part by part.
  - Isolation: no network and no inherited environment in the intake modes too.
  - The launcher with `MaxConnections` set to 12 serves test-set-quality's 8 and the intake client's 4 at once, and refuses the 13th.
- **Timing (short form).** It records the cut times of the synthetic PDFs and photos (NFR1.2). The full form, nightly, adds the 60-page PDF, the 50-megapixel HEIC and the at-limit PDF. It reports any over 25 s as a point for the founder. A typical cut over 2 s is reported in the run summary. Neither fails the job.

### The alert tests (stage 6)

- The rules live in `monitoring/alerts/document-intake.yml`.
- The evaluator is shared with test-set-quality where its rule kinds suffice (moved to `scripts/lib/`). Otherwise `scripts/document-intake/check-alerts.ts` is added.
- Jest tests in `tests/unit/document-intake/alerts/` check that each alert (a) to (l) fires at its threshold and clears afterwards, including the cases listed in monitoring-design.
- When hosting is chosen, the definitions are translated into the alerting service's format, and a test checks that the translation names every alert.

### Speed and capacity in Build and Test (stage 7)

These tests do not run on every pull request (`team.md`, Testing Posture). They run against a test environment with its own stores, the renderer in the form the host will use, and synthetic files only:

- **timing:** NFR1.1 to NFR1.6;
- **load:** 10 sessions with 5 files of about 3 pages each, at most 3 at once, while reads run (NFR14.1);
- **burst:** 10 completions started within 1 s, split unevenly over two processes (NFR14.2);
- **stress and bytes held:** NFR14.3, NFR14.4;
- **the sweep:** NFR1.6, NFR14.7;
- **memory:** a 25 MB completion and a 60-part answer each raise the web process's memory by less than 64 MB (NFR1.3).

The results are compared with performance-design section 2 and scalability-design sections 2 and 3. A miss of the burst target starts the step-up rule (6 permits, `MaxConnections` 18) rather than a looser target.

## 3. Release-gate additions (stage 9)

These run on top of the rules-access release-gate checks:

- **Migrations.** Every file in `migrations/document-intake/` applied cleanly from empty in stage 4. Each one is backward-compatible with the previous release, which is checked by running the previous release's intake store tests against the new schema.
- **Speed and capacity.** The last stage 7 run, on this release's intake code and renderer, meets its targets. A miss blocks the release until the same test passes in staging, or until the founder records a dated exception with a reason in the release record.
- **Renderer.** The release names the pinned renderer digest and bundle SHA-256. Its signed `renderer-tested.json` attestation must say that the intake-mode tests passed as well as the isolation tests.
- **Store settings (only when real bills are handled).** The release record names the recorded check of the production stores against the infrastructure specification:
  - the record store on its own server, with backups, point-in-time history and snapshots off, and statement and parameter logging off;
  - the intake bucket unversioned, with no replication, its two lifecycle rules and public access blocked;
  - the per-credential policies matching the tested ones;
  - everything in the founder's region.
- **Renderer isolation on the host (only when real bills are handled).** The release record names the post-deploy renderer self-test passing on each host that cuts, or the founder's written decision from the hosting checklist.
- **Residency and processors.** No release that handles real bills is tagged before a residency decision exists and each processor has passed the data-processor check (NFR9.1, NFR19.1).
- **Beta.** The production profile has the beta off and no sink wired, unless the founder has turned on the closed beta in writing.
- **Recovery drill.** The last stage 8 drill passed within its year.

## 4. Intake migrations

- **Files.** The unit has its own numbered SQL sequence in `migrations/document-intake/`, applied in order and forward only, with its own migrations table. It never mixes with `migrations/`, `migrations/records/` or `migrations/test-set/`. Each file states what it adds and has a test. The files create:
  - the `document_intake` schema and the tables of `entities.md`, with the NFR Design additions (`chunkSize`, `chunkCount`, the 5-attempt cap, `renderer_permit` with its 4 rows, `renderer_ticket`) and the Q1 addition (`completion_arrival`);
  - the indexes and the partial unique index `one_pending_replacement`;
  - `di_owner` and the two process roles with their grants, per-role timeouts and connection limits.

  They seed no session. The step-up to 6 permits is a later migration that inserts two rows.
- **One transaction per file.** As for test-set-quality: each file and its record in the migrations table are applied in one transaction. `CREATE INDEX CONCURRENTLY` is not used.
- **A failed step stops the deployment.** The new app and worker are not started, and the previous release keeps serving against the unchanged schema.
- **Compatibility.** A change is made in two steps over two releases, so the previous release works against the new schema (section 7).
- **Who applies them.** The same migration step as rules-access, before the new code starts, as the migration login of the intake record store, a member of `di_owner`. It runs on the mechanism recorded in the hosting decision. The app, the worker and the builder's machine cannot read that credential. A file whose checksum changed after it was applied is refused.
- **The bucket is not migrated.** The bucket, its versioning left off, its lifecycle rules and its policies are created and changed only by the infrastructure code, never by a migration or the app.

## 5. Secrets in CI and at run time

- The code host's CI holds no intake credential for staging or production, and no long-lived migration credential. The database job uses throwaway stores with credentials made inside the run. The renderer job holds no secret.
- At run time each credential comes only from the platform's secret store, per environment:
  - the web app identity can read `di_web` and the web object-store credential;
  - the worker identity can read `di_worker` and the worker object-store credential;
  - the migration step alone can read the migration credential.

  Start-up refuses to run if a credential the process does not need is present.
- The renderer is given no credential and no inherited environment.
- To rotate a credential, change it in the secret store and then restart. The pipeline never prints a secret, and the Gitleaks scan covers the repository's full history.

## 6. Deployment and post-deploy checks

1. Staging deploys the merged commit on every merge into `main`, once hosting is decided. Production deploys the release tag after the founder approves the protected environment.
2. Apply any infrastructure-code change and run the migration step (section 4). Then start the new app and worker with the pinned renderer digest and the launcher's `MaxConnections` and memory cap for the host's layout.
3. Post-deploy checks:
   - an intake route answers `403` to a foreign Origin and `401` without a session;
   - the probe's first upload succeeds, and its result arrives in the logging service;
   - the renderer self-test on each host that cuts:
     - an intake cut of a synthetic PDF and a synthetic HEIC succeeds;
     - a network connection is refused;
     - going over the memory limit ends `memory`;
     - it reports the image digest or bundle SHA-256, which must match the pinned one;
   - the bucket: versioning off, both lifecycle rules read back, public access blocked, and the web credential is refused a listing;
   - deleting an absent synthetic key answers success or "not found" on the chosen store;
   - the record store:
     - backups and point-in-time history are off;
     - the per-role timeouts and connection limits read as specified;
     - plain connections are refused;
     - the permit table holds 4 rows, or 6 after a step-up;
   - the first `scheduled-job.ran` event for `document-intake-sweep` arrives within 6 minutes of the worker starting;
   - `document_intake_bytes_held` and `document_intake_render_permits_held` are present;
   - a test alert reaches the builder;
   - the deployed configuration of the app and the worker has `NEXT_TELEMETRY_DISABLED=1`, read from the host after the deploy;
   - the production profile has the beta off.
4. Production repeats steps 2 and 3, and the founder confirms the post-deploy checks before the release counts as done.
5. If any post-deploy check fails:
   - in staging, the deployment counts as failed and the previous release is redeployed there;
   - in production, the rollback of section 7 starts at once.

Staging uses its own stores and synthetic files only. No real bill reaches any environment before the founder decides residency and hosting (NFR9.1).

## 7. Rollback

- **Code.** The app and the worker roll back by redeploying the previous release tag. Every migration is backward-compatible with the previous release. Turning this unit off before its first release means putting back the stand-in, which deletes originals for real.
- **Renderer.** The previous release's renderer digest and launcher settings are redeployed with it. Digests are never overwritten.
- **Schema.** A migration is never reversed with a down script. A bad change is fixed by a new forward migration.
- **Bucket settings.** A bad policy or lifecycle change is reverted by a pull request to the infrastructure code. If a change ever turned versioning on, that bucket is replaced: a new unversioned bucket is created, live objects are not copied, and the old bucket is emptied of every version and deleted. Families in progress add their files again.
- **Data.** Nothing is restored. A lost store is replaced by an empty one with the current schema within 2 hours (NFR3.2), and families in progress add their files again.
- **Bad release.** A release that fails the post-deploy checks is rolled back before families use it, and the failure is recorded in the release record.

## 8. Carried review points and change notes

These are changes the earlier stages' reviews and answers asked to have listed at the approval step. None is applied until then.

| Point | Handled by |
|---|---|
| NFR Design review-02 R-11 to R-14 | Settled here by Q1 A (infrastructure specification, "Corrections to the NFR Design"); tested in stages 2 and 4; applied in Code Generation |
| The launcher's `MaxConnections` raised from 8 to 12, and the 8.5 GiB host-wide memory cap | Settled here (infrastructure specification, "Renderers on a host"); tested in stage 5 |
| The intake record store: own server, backups and history off | Settled here by Q2 A; a must-have hosting row |
| Cuts on the worker's host if only the web host cannot isolate the renderer | Settled here by Q3 A; designed in Code Generation only if such a host is chosen. A worker outage then stops completions |
| Alert (l), probe absent | New here; raised at the approval step |
| Founder items: the wording-changes and additions lists of security-design; photos over 50 megapixels refused; the 7 s in-burst target; the HEVC patent point for HEIC; the renderer's residual risk for every family's original | Raised at the approval step |
| Functional Design carried items (R-03, R-06, R-09, R-14 to R-20) and NFR Requirements carried items (R-03, R-04, R-14 to R-19) | Raised at the approval steps; those settled by the NFR Design are applied in Code Generation |
| bill-analysis Infrastructure Design R-04 (the follow-up digest pull request) | Shared with the renderer's publishing; settled in the CI Pipeline stage |

## Assumptions & Open Questions

- The intake migrations use the same small runner as rules-access and test-set-quality, pointed at a fourth directory and database. This is named at Code Generation. [assumption]
- The CI runner can start one more database and one more bucket in the database job within its time limit. The speed and capacity tests run in Build and Test, not in that job. [assumption]
- There is no release workflow in the repository yet. Stage 9 adds to the rules-access release gate, which is written in the CI Pipeline stage together with this unit's additions.
- The recovery drill (stage 8) is manual, because it needs the hosted stores, which exist only after hosting is decided.

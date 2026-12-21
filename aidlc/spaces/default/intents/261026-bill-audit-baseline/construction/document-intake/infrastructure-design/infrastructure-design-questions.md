# Infrastructure Design Questions — document-intake (U3)

document-intake is a service unit. Its infrastructure needs:

- a record store for the intake schema, with no backups;
- a private object-store area for chunks, originals and pages, with no versions or copies;
- the renderer's intake modes, with 4 service-wide permits, on the hosts that serve completions;
- the clean-up job in the shared worker;
- an external upload probe;
- additions to the automatic checks.

Hosting and data residency are not decided (OQ1, OQ2), and nothing is deployed until they are (`team.md`). So this stage names the kind of each resource and what the chosen host must provide, as test-set-quality's infrastructure design did. Concrete products and the code that describes the infrastructure wait for the hosting decision. Only the gaps below are asked.

## Sources

- What has to run and be protected: `construction/document-intake/nfr-design/` (performance, security, scalability, reliability and observability designs, `logical-components.md`), with the carried points in `reviews/review-02.md`.
- Requirements: `construction/document-intake/nfr-requirements/` (NFR1.1 to NFR21.1, TS-1 to TS-11).
- Behaviour: `construction/document-intake/functional-design/functional-spec.md`; the DocumentIntake component in `inception/domain-design/components.md`; C1, C6, CN-6 and the time-limit table in `inception/contract-design/contract-summary.md`.
- The patterns this unit follows: `construction/test-set-quality/infrastructure-design/` (stores, the renderer image and launcher, the `renderer-checks` job) and the `database` job in `.github/workflows/checks.yml`.

## Carried from earlier stages

- **NFR Design review 2 (READY)** left four Minor points open (`nfr-design/reviews/review-02.md`). The NFR Design files are frozen after that review, so a fix is recorded here or in the Code Generation plan. Q1 asks which this stage settles:
  - R-11: strict ticket order plus one permit per session can hold the queue behind a session's own second file while a permit is free;
  - R-12: the `burst` label is read from the ticket and permit tables, which do not keep completions that finished in the last 10 s;
  - R-13: a cut that fails for a platform reason (renderer unreachable, object-store error) uses up one of the file's 5 attempts;
  - R-14: the step 9 revert can fail when the record store is the cause; permit rows keep stale session IDs after a lease ends; the 90 s lease is never renewed; and a duplicate empty table header in performance-design section 2.
- **Conditions NFR Design placed on this stage:** which renderer form the host allows, the launcher's connection limit and the host-wide renderer memory cap (security-design section 6, scalability-design section 2); backups off for the intake records (TS-1); and the check that deleting an absent key answers success or "not found" (security-design section 12). Q2 and Q3 cover the parts that are a choice.
- **Points for the founder at the approval step,** not changed here:
  - the wording changes and additions listed at the end of `nfr-design/security-design.md`;
  - the 7 s target inside a burst (Q2 C);
  - photos over 50 megapixels refused (Q4 B);
  - the renderer's residual risk, now for every family's original;
  - the HEVC patent point for HEIC photos;
  - the Functional Design and NFR Requirements items still carried to the gates.

## Already settled (not asked again)

- **Automatic checks.** Every pull request already runs `.github/workflows/checks.yml`:
  - dependency audit and signatures, exact versions, accepted findings;
  - lint, format, type check;
  - Jest with an 80% line floor, the OpenAPI check, Playwright, the client-import guard;
  - Gitleaks and CodeQL;
  - the `database` job (throwaway PostgreSQL and a pinned S3-compatible server, migrations from empty);
  - the `renderer-checks` job (lock, bundle and image build, Trivy, isolation and timing in the container and launcher forms).

  This unit adds to that workflow. It does not replace it.
- **Releases.** Nothing is deployed until hosting is decided. Releases are git tags on `main`. Staging deploys on merge. Production needs the founder's approval after the checks and a post-deploy check pass, and every deployment has a written rollback plan (`team.md`).
- **The renderer.** One image and one launcher for both units, as built: `renderer/Dockerfile` (no network, 1 GiB with swap off, read-only, no capabilities, at most 64 processes) and `renderer/launcher/` (systemd socket and service). The app is never given a general container-runtime socket (test-set-quality Q4 A).
- **Store kinds.** A PostgreSQL-compatible record store and an S3-compatible object store (TS-1, TS-2). The roles `di_web`, `di_worker`, `di_migrate` and the two object-store credentials (security-design section 1).
- **Migrations.** The rules-access pattern: numbered SQL files, forward-only and backward-compatible, applied by one migration step before the new code starts.
- **The upload probe** every 5 minutes from outside the host (reliability-design section 1).

### Applied directly as design decisions

Each of these has one sensible resolution. They are listed in the artifacts.

- **Environments.** Local and automatic-check runs use throwaway stores with synthetic bills only. Staging and production each have their own record store, object-store area and credentials. Staging holds synthetic bills only. No real bill reaches any environment before the founder decides residency and hosting (NFR9.1).
- **Region.** The record store, the object-store area, the app, the worker and the renderer sit in the one region the founder decides. The latency budgets assume it (performance-design, assumptions).
- **Network.** Both stores accept connections only from the app and the worker, over TLS 1.2 or later with full certificate checking, with no public address or public bucket policy where the host allows it. The renderer has no network.
- **The object-store area.** Its own private bucket per environment, holding only `intake/`, created with versioning never turned on, excluded from replication and from any backup or copy job; a lifecycle rule deleting objects older than 2 days and aborting incomplete multipart uploads after 1 day; public access blocked; HTTPS only. The web credential has put, get and delete with no listing; the worker credential has get and delete, with listing for the clean-up job (security-design section 1, NFR8.4).
- **Deleting an absent key.** A configuration check in the automatic checks and at hosting: a batch delete naming a key that is not there answers success or "not found", never another error. If the chosen store answers otherwise, the adapter's mapping is changed before the first deploy (security-design section 12).
- **The launcher's connection limit and memory cap,** by the formula of scalability-design section 2. With 2 server processes on one host and 4 permits: `MaxConnections=12` and a host-wide renderer memory cap of 8.5 GiB. With 6 permits on 3 processes: 18 connections. The change to `hbc-renderer.socket` is additive (CN-DI5).
- **Short-lived app instances.** If the host runs short-lived instances, the permit wake-up's listening connection cannot be kept. The waiter then relies on its 250 ms retry, which the design already has. A pooler in transaction mode sits in front of the record store, with a pool of 1 per instance; the listening connection, where kept, bypasses it.
- **Infrastructure as code.** Once the host is chosen, the infrastructure is described in code in the repository and checked by the automatic checks. No console changes are allowed in production.
- **Cost.** The unit is designed to run on free or lowest tiers at the pilot. The records are a few kilobytes a session. The object-store area peaks at about 400 MB at 10 sessions and about 2 GB at the stress figure (scalability-design section 5), which a free plan may cover.
- **Speed and capacity tests.** The timing, load and stress tests of performance-design and scalability-design run in Build and Test against a test environment with synthetic bills, as `team.md` sets. They do not run on every pull request.

## Q1. Which carried NFR Design points this stage settles

All four are small and sit in design files that are now frozen.

A. (Recommended) Settle all four here, as stated corrections the Code Generation plan applies, each with its test:
- R-11: a waiter may take a free permit when every older live ticket belongs to a session that already holds a permit; tickets otherwise keep arrival order. Test: one session's second file waits while another session's file takes the free permit.
- R-12: each completion writes one row with its arrival time to a small `document_intake.completion_arrival` table (no session or file ID), and the `burst` label counts the rows of the 10 s before it; the clean-up job deletes rows older than 1 minute. Test: a burst of 10 is labelled `yes`, a lone completion `no`.
- R-13: a cut that fails for a platform reason first deletes its own `a<n>/` keys, then, in the one statement that puts the file back, also lowers `splitAttempt` to `n - 1`. Only a cut whose keys could not be deleted keeps its number. The 5-attempt limit then counts renderer failures and crashes only, and the key space stays bounded. Test: three renderer-unreachable failures in a row, then a success, leave `splitAttempt = 1`.
- R-14: if the step 9 revert itself fails, the file stays `splitting` and the clean-up job resets it, as for a dead process; a released or expired permit has its holder fields cleared; the intake client stops a cut 80 s after taking its permit, so a 90 s lease never ends under a live holder and needs no renewal; the duplicate table header is a typo with no effect on the design. Test: a cut forced past 80 s is stopped and its permit freed.

Reason: they change the permit SQL, the metric and the tests this stage plans, so leaving them open would plan the checks against known gaps.
B. Settle R-14 here, and carry R-11 to R-13 to the Code Generation plan. Reason: this stage stays about infrastructure only, but the queue and attempt rules the timing tests depend on would be decided later.
C. Settle none here; raise all four at the founder's approval. Reason: one place for every open point, but Code Generation would start without a rule for them.
X. Other (please specify)

[Answer]: A

## Q2. Where the intake records live

TS-1 puts the records in their own schema and excludes them from backups and point-in-time copies; if the product cannot exclude one schema, the records go in a database of their own with backups off. Managed PostgreSQL products back up and keep point-in-time history for a whole server or project, not for one schema, so the fallback applies.

A. (Recommended) Their own PostgreSQL-compatible server or project per environment, with backups and point-in-time history turned off, holding only the `document_intake` schema, its three roles and its migration owner. A live replica for availability is allowed (NFR8.4). This becomes a must-have row of the hosting checklist: a product that cannot turn backups and history off is not used for these records, and the founder is told. Reason: it is the only way to keep NFR8.4 on a managed product, and the records are a few kilobytes a session, so a free or lowest tier is enough.
B. A database of its own on a server shared with the other family-side units, accepting that the server's backups hold the intake rows (file records, hashes, page counts, no bytes) for the backup window. Reason: one server fewer, but it breaks NFR8.4 for as long as the backups are kept, and a restore would bring back deleted sessions' records.
C. The schema on the shared server, with a step in the restore checklist that empties the intake schema after any restore. Reason: simplest to run, but the backups still hold the rows, so it also breaks NFR8.4.
X. Other (please specify)

[Answer]: A

## Q3. What happens if the web app's host cannot isolate the renderer

A completion is answered within the call (5 s, or 7 s inside a burst). test-set-quality moved its renders to the worker if the web host could not give both controls (no network, 1 GiB), because its renders could wait about a minute. A family's upload cannot.

A. (Recommended) Cuts run on the web app's hosts when they can isolate the renderer, which is a must-have row of the hosting checklist. If only the web app's host cannot, cuts run on the worker's host instead: the ticket row in the record store carries the request, the worker's intake client takes it at once on the permit notification, joins the chunks, cuts and writes the parts, and the web call waits on the ticket's result within the same limits. The worker credential then gains put rights under `intake/` for `o` and the parts. The design is written into the Code Generation plan only if that host is chosen. If neither host can, the founder accepts the risk in writing or chooses another host. Reason: the family's timing barely changes (about 0.1 s more), the isolation never weakens, and nothing is built unless it is needed.
B. No fallback: if the web app's host cannot isolate the renderer, the founder accepts the risk in writing or chooses another host. Reason: no extra path to design, but a host that suits everything else could be ruled out for this one reason.
C. Always cut on the worker's host. Reason: one place for every renderer, but uploads then stop whenever the worker is down, which the failure-domain table rules out ("the worker is down: uploads go on").
X. Other (please specify)

[Answer]: A

## Q4. How the automatic checks test this unit's stores and renderer modes

The unit's key promises need a real PostgreSQL, a real S3-compatible store and the real renderer to prove: the role matrix, the per-session lock, the permits, the bounded key space and its deletion order, the absent-key delete, the qpdf and libheif modes under `--permission`, the two-parser check and the memory peaks.

A. (Recommended) Extend the two existing jobs:
- the `database` job gets an empty `document_intake` schema in a fresh database, applies `migrations/document-intake/` from empty, adds an intake bucket to the pinned S3-compatible server, and runs this unit's store, lock, permit and deletion tests. Its path filter gains this unit's code, migrations and tests;
- the `renderer-checks` job gains the intake-mode tests in both forms: the route test under `--permission` with `--password-file`, the producer-style synthetic PDFs, the strict check, photos and HEIC, the 50-megapixel refusal, and the memory and time limits at the file limits. Its path filter gains the intake client and the intake renderer code.

Reason: no extra required check and no extra cost, and both jobs already always report.
B. A separate `document-intake-stores` job with its own containers. Reason: failures are easier to place, but it adds another required check to keep in step, and the renderer tests still belong in `renderer-checks`.
C. Run the store and renderer-mode tests only nightly. Reason: lighter pull requests, but a broken grant, lock or cleaner could sit on `main` until the next night.
X. Other (please specify)

[Answer]: A

## Assumptions & Open Questions

- The store products, the host, the worker host, the logging service, the alerting service and the probe runner are chosen with hosting (OQ2). This stage records what each must provide. [assumption]
- The chosen object store supports per-bucket versioning left off, lifecycle rules by age and for incomplete uploads, and per-credential rights without listing, as S3-compatible stores do. [assumption]

## Summary of answers

These answers are used for the document-intake infrastructure design. They were answered in guided mode, and each is the recommended option.

- Q1, carried NFR Design points: all four are settled here as stated corrections for the Code Generation plan, each with its test (A):
  - R-11: a waiter may take a free permit when every older live ticket belongs to a session that already holds one; otherwise arrival order holds;
  - R-12: a `completion_arrival` table with one row per completion (no session or file ID) feeds the `burst` label; rows older than 1 minute are deleted by the clean-up job;
  - R-13: a cut that fails for a platform reason deletes its `a<n>/` keys first, then lowers `splitAttempt` back to `n - 1` in the statement that puts the file back; only a cut whose keys could not be deleted keeps its number;
  - R-14: a failed revert leaves the file `splitting` for the clean-up job to reset; released or expired permits have their holder fields cleared; the intake client stops a cut 80 s after taking its permit, so the 90 s lease needs no renewal; the duplicate table header is a typo with no effect.
- Q2, the records: their own PostgreSQL-compatible server or project per environment, holding only the `document_intake` schema, with backups and point-in-time history off; a live replica is allowed. A must-have hosting row; a product that cannot turn them off is not used for these records (A).
- Q3, renderer fallback: cuts run on the web app's hosts, a must-have hosting row. If only the web app's host cannot isolate the renderer, cuts run on the worker's host through the permit ticket, the worker credential gains put rights for `o` and the parts, and the web call waits on the result; this is designed in the Code Generation plan only if that host is chosen. If neither host can, the founder accepts the risk in writing or chooses another host (A).
- Q4, automatic checks: the `database` job gains the `document_intake` schema, its migrations from empty, an intake bucket and this unit's store, lock, permit and deletion tests; `renderer-checks` gains the intake-mode tests in both forms. Both path filters gain this unit's paths (A).
- Applied directly: the points listed under "Applied directly as design decisions" above.
- From the ambiguity check, applied directly: in the Q3 fallback, a worker outage also stops completions on that host. The failure-domain row "the worker is down: uploads go on" then holds only for announcements and chunks, and the founder is told this if such a host is chosen.

## Consolidated Summary Confirmation

Does this all look correct before I generate the artifact?

- Looks correct
- Request changes

[Answer]: Looks correct

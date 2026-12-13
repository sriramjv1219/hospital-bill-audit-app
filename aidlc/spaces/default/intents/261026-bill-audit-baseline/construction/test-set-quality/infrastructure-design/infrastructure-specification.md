# Infrastructure Specification — test-set-quality (U10)

Hosting and data residency are not decided (OQ1, OQ2), and nothing is deployed until they are. So this specification names the kind of each resource and the properties the chosen host must provide, rather than products. Concrete services are picked, and the infrastructure is described in code, once hosting is decided. Free or lowest tiers are preferred throughout. The places where a paid plan may be needed are stated: a third database server, and the file area's 25 GB at 2,000 bills.

The unit's infrastructure has two promises to keep above all:

- a real bill's content is reachable only by the staff and processes the role matrix names, and a deleted bill stays deleted, even after a restore;
- the code that opens untrusted PDFs cannot send out what it opens.

## Sources

- What has to run and be protected: `construction/test-set-quality/nfr-design/`, which holds the security, performance, scalability, reliability and observability designs and `logical-components.md`, with the carried points in `reviews/review-02.md`.
- Requirements: `construction/test-set-quality/nfr-requirements/` (NFR1.1 to NFR21.1, TS-1 to TS-11).
- Behaviour:
  - `construction/test-set-quality/functional-design/functional-spec.md` (W1 to W12, the error table);
  - the TestSetQuality and InternalAccess components in `inception/domain-design/components.md`;
  - the interfaces C2, C6, C12, C13 and C14, `ScheduledJob` and `BetaHandoverSink`, and the time limits in `inception/contract-design/contract-summary.md`.
- The patterns this unit follows:
  - stores, migrations and the database job: `construction/rules-access/infrastructure-design/` and `construction/feedback-insights/infrastructure-design/`;
  - an isolated image with no network, tested in the automatic checks: `construction/bill-analysis/infrastructure-design/cicd-pipeline.md` (the reader) and the `reader-checks` job in `.github/workflows/checks.yml`.
- Team practice on environments, releases and secrets: `aidlc/spaces/default/memory/team.md`.
- Answers Q1 to Q5 and the decisions applied directly: `infrastructure-design-questions.md` in this folder.

## Deployment

| Facet | Choice | Rationale |
|---|---|---|
| Compute model | The internal routes, the beta sink (an in-process call from document-intake), the health route, upload checks and on-demand renders run in the Next.js app. The five jobs, export builds and render tasks run in the one long-lived worker, through the contracts unit's `ScheduledJob`. PDF pages are turned into pictures only by the renderer, which runs as its own isolated container or process (see "The renderer" below) | logical-components; Q4 A |
| Process count | One worker. The app as the host runs it, long-lived processes or short-lived instances. Up to 2 renderers per web process and 2 in the worker, with a queue of at most 10 and a 10 s wait in the web app | scalability design, sections 1 and 2; security design, section 5 |
| Credentials per process | Web app: the app role and the web file credential. Worker: the job, export and render credentials, each built only inside its own module and kept apart by an ESLint import rule. Renderer: none | security design, section 1. A split of the worker was considered and kept for later: the web app already holds read rights on every prefix, and the code that opens untrusted files already runs with no credential. It is reviewed again if the host gives separate worker processes at no cost |
| Networking | The test-set database and both buckets accept connections only from the app and the worker, over TLS 1.2 or later with full certificate checking (`sslmode=verify-full`; HTTPS-only store endpoints), with no public address or public bucket policy where the host allows it. The builder's machine reaches them only to run the restore checklist, through the host's allow-listed or tunnelled route. The renderer has no network at all | NFR7.1; security design, sections 5 and 10; reliability design, section 8 |
| Ingress | The internal routes are served over TLS 1.2 or later as part of the app, behind rules-access's internal boundary (Origin check, 120 calls a minute per staff session). Where the host offers request limiting, `GET /internal/api/test-set/health` is limited to 60 calls a minute per address, with the 30-second cached answer as the backstop | NFR7.5, NFR7.14; security design, sections 3 and 9 |
| Storage | One PostgreSQL-compatible test-set database on its own server or project (Q2 A). Two private S3-compatible buckets with the key patterns of security design section 1 (Q3 A): a versioned **pages** bucket holding only `bills/`, and an unversioned **working** bucket holding `quarantine/`, `uploads/`, `exports/` and `health/`. Nothing is kept on the app's, the worker's or the renderer's disk | TS-1, TS-11; BR11.5; reliability design, section 8 |
| Environments | Local development and automatic-check runs use throwaway stores with synthetic bills only. Staging has its own database, its own two buckets, its own credentials and synthetic bills only. Production has its own database, buckets and credentials. Real intake is refused in every environment until a residency decision is in force | `team.md`; NFR7.12, NFR9.1 |
| Region | The one region the founder decides, for the database, both buckets, the app, the worker, the renderer, the logging service and the backups | NFR9.1; the latency budgets in performance design assume one region |
| Infrastructure as code | Everything is described in code in the repository once the host is chosen, and checked by the automatic checks: both buckets with their versioning, lifecycle rules and per-credential prefix policies; the database server and its settings; the renderer's run settings. The environment provisioning step also creates `health/probe`. There are no console changes in production. The tool is the host's own or an open-source one with a free plan, named in the hosting decision | Repeatable environments; security design, section 1 (`health/probe`); free-tools preference |
| Resource sizing | Database: under about 5 GB at 2,000 bills (NFR14.3). File area: planned at 25 GB at 2,000 bills, split as about 19 GB for the pages bucket and 6 GB for the working bucket, and about 10 GB at 500 bills (see "File-area sizing"). Worker: a few chunk buffers for one build, plus up to 1 GiB for each of 2 renderers. Web app: up to 1 GiB for each of 2 renderers per process, on top of its own tier | scalability design, section 1; R-10 (Q1 A) |
| Schema changes | A separate numbered SQL migration sequence, `migrations/test-set/`, with its own migrations table. It is applied by the same migration step as rules-access, under the test-set database's migration owner: inside the host as its release command, or from CI with a short-lived credential in the protected environment (cicd-pipeline.md, section 4). Each file runs in one transaction, and a failed step stops the deployment with the previous release still serving | The rules-access pattern; keeps the store private and CI free of long-lived credentials |
| Backups and recovery point | Database: the product's daily backup kept 30 days. Pages bucket: versioning, with old versions deleted after 30 days. The working bucket, `quarantine/`, `uploads/`, `exports/` and `health/`, is never in a recovery point. Restore follows reliability design section 8, with step 1 using `TEST_SET_STORE_CLOSED=1` | NFR3.3; Q3 A |
| Region failover | None. One region, daily backups and a tested restore instead | NFR3.3; cost |

### File-area sizing (R-10, Q1 A)

| Part | At 2,000 bills | At 500 bills | Bucket |
|---|---|---|---|
| Redacted pages (NFR14.2) | 10 GB | 2.5 GB | Pages |
| Rendered pictures of PDF pages, at 0.5 MB each if every page is a PDF | 5 GB | 1.25 GB | Pages |
| Old versions kept 30 days, planned at 10% of the above | 1.5 GB | 0.4 GB | Pages |
| Up to 50 quarantined originals with their pictures (NFR14.4), at a typical 55 MB each (5 pages of 10 MB plus 5 pictures of 0.5 MB, rounded up) | 2.75 GB | 2.75 GB | Working |
| One export archive of at most 2 GiB | 2.15 GB | 2.15 GB | Working |
| **Sum of the parts** | **about 21.4 GB** | **about 9.1 GB** | |
| **Planning figure (quota)** | **25 GB**: pages 19 GB, working 6 GB | **about 10 GB** | |

The quarantine and export parts do not shrink with the number of bills, so the figure at 500 bills is about 10 GB, not the 6 GB of scalability design section 1. (The questions file's "about 7 GB at 500 bills" repeated the same slip; this table is the corrected figure.) The quotas are set per bucket from the start: pages 19 GB and working 6 GB, whatever the number of bills. About 10 GB is the expected use at 500 bills, not a third quota. The 80% alert of monitoring-design (f) follows each bucket's quota. A free plan is unlikely to cover 25 GB, so the file area may be the paid part, and the hosting decision says so.

The quarantine row is a typical-case planning figure. NFR14.4 permits each of the 50 originals up to 60 pages of 25,000,000 bytes, about 1.5 GB each and 75 GB in all, which the working bucket's 6 GB cannot hold. That case is handled, not planned for:

- the alert (f) pages the builder at 80% of the working bucket's quota;
- at 95% of that quota, the beta sink and the upload completion refuse a new original or page with `STORE_UNAVAILABLE`, before any byte is stored. document-intake treats the refusal as it treats any sink refusal (alert (h)), and the family's own analysis is not affected. Existing originals are still deleted on time by the quarantine sweep, which frees the space;
- the builder raises the quota, or waits for the sweep, and the refusals stop on their own once use falls below 95%.

## Infrastructure Services

| Service | Role | Configuration | Notes |
|---|---|---|---|
| Test-set database | Database | See "Test-set database settings" below. In short: PostgreSQL-compatible, a supported major version of at least 15 (the automatic checks use the same major version, pinned by digest); its own server or project; encryption at rest; TLS required; READ COMMITTED; the owner role plus four process roles and the migration owner; daily backups kept 30 days; statement and parameter logging off | One server per environment (Q2 A). If the free plan does not allow a third server, this one is the paid part |
| Pages bucket | Object store | Private; holds only `bills/`; versioning on, with old versions deleted after 30 days; see "Bucket settings" | The recovery point of reliability design section 8 |
| Working bucket | Object store | Private; holds `quarantine/`, `uploads/`, `exports/` and `health/`; created with versioning never turned on; lifecycle backstops behind the sweeps; see "Bucket settings" | A deletion here is final at once (Q3 A) |
| Renderer | PDF-to-picture sandbox | Its own pinned image, run with no network, a 1 GiB memory limit and the 20 s limit; see "The renderer" | Q4 A |
| Container registry | Image store | The code host's container registry, holding the renderer image by digest, signed with the code host's keyless signing, as for the bill reader | cicd-pipeline.md, section 2 |
| Secret store | Secrets | Holds, per environment: the app role and web file credential (web app); the job, export and render database credentials and their three file credentials (worker); the migration owner's credential (migration step only). The restore-only file credential is held only in the builder's password manager | security design, sections 1 and 10 |
| Worker scheduler | Scheduled jobs | The five jobs run through `ScheduledJob`, driven every 60 s without awaiting the previous `runDue`. No separate scheduler service | reliability design, section 7 |
| Connection pooler | Pooling | Needed only if the host runs short-lived app instances: transaction mode, a pool of 1 per role per instance, connecting as each role. This unit holds no session state on a connection and uses no session-level advisory lock (the library lock lives in rules-access) | performance design, section 1 |
| Logging service | Logs and metrics | The same service as the other units: allow-listed events at info level and above, kept 30 days; gauges, counts, ratios and 95th percentiles over 5-minute, 1-hour, 1-day and calendar-month windows; data-processing terms with a no-training term, in the founder's region | Product chosen with hosting |
| External probe | Uptime check | Calls the health route once a minute from outside the host; a minute is down when the answer is `degraded`, the call fails or takes over 2 s | observability design, section 4; may be part of the logging or alerting product |
| Alerting | Notifications | Every alert of monitoring-design pages the builder within 5 minutes, as a phone push. The founder gets the weekly summary | observability design, sections 3 and 6 |
| Dashboard | One dashboard | The panels of monitoring-design, from the logging service's queries | Free tier preferred |
| Cache, queue, search, CDN | Not provisioned | Nothing is cached: every response is `no-store`, and the team rule forbids shared caches for bill data. The jobs read the database directly | `team.md` Code Style; NFR7.9 |

### Test-set database settings

| Setting | Value | Requirement |
|---|---|---|
| Server | Its own PostgreSQL-compatible server or project, one per environment, apart from the rules-access library store and the feedback record store | Q2 A; BR11.5 |
| Backups | Daily, kept 30 days. Point-in-time recovery, where offered, within the same 30 days | NFR3.3; BR6.3 (backups expire 30 days after a withdrawal) |
| Statement and parameter logging | Off: no statement, duration-with-statement, parameter or plan logging. Connection logging is allowed | NFR7.6 (no content in logs), as labels and reconciliations sit in the rows |
| Isolation | READ COMMITTED, the default. The export race relies on a `FOR UPDATE` read returning the committed row (security design, section 6) | R-03 |
| Encryption | At rest with the product's managed encryption; TLS 1.2 or later; plain connections refused | NFR7.1 |
| Roles | `hbc_ts_owner` owns every table, index, trigger and function. It cannot sign in and is not a superuser. Four process roles with their own logins: `hbc_ts_app`, `hbc_ts_job`, `hbc_ts_export` and `hbc_ts_render`, granted exactly the rights of security design section 1, with column-level grants where it names columns. The migration owner's login is a member of `hbc_ts_owner` and is the only login that can act as it | security design, sections 1 and 8 |
| Per-role server timeout (`statement_timeout`) | 5 s for the app, job and render roles, matching the 5 s call limit. 15 s for the export role, which serves no request and must outlast its own lock wait, because PostgreSQL counts the time a statement waits for a lock against `statement_timeout` | reliability design, section 1; R-13 |
| Per-role lock timeout (`lock_timeout`) | App 5 s, export 10 s, job 5 s, render 5 s. The export role's longer lock wait, below its 15 s statement limit, lets a build's final transaction wait out a withdrawal's transaction. A withdrawal held longer makes the build fail safely: `attempts` rises and the archive never reaches `ready` | R-03, R-13 |
| Idle-in-transaction timeout | 30 s for every role | Bounds a stuck connection |
| Per-role connection limit | App 25 (5 per web process, up to 4 long-lived processes, plus room), job 4 (a pool of 2, twice over while an old and a new worker overlap during a deploy), export 2, render 2 (a pool of 1 each, twice over), migration owner 2. On a short-lived host the pooler holds the limit | performance design, section 1; logical-components, section 3 |
| Integrity objects | The partial unique index `UNIQUE (checkId) WHERE status = 'pending'`; the trigger refusing a PromotionRecord update from any status but `pending`; the primary key on BetaHandoverKey `sha256`; the indexes of performance design section 1 | security design, section 8; reliability design, section 6 |
| Size and plan | Pilot on a free or lowest tier, under about 5 GB at 2,000 bills | NFR14.3 |

### Bucket settings

| Setting | Pages bucket (`bills/`) | Working bucket (`quarantine/`, `uploads/`, `exports/`, `health/`) |
|---|---|---|
| Public access | Blocked at the bucket and account level; no public policy, no presigned links | The same |
| Encryption | The provider's encryption at rest; HTTPS only, with plain requests refused by policy | The same |
| Versioning | On. Old versions are deleted 30 days after they stop being current | Never turned on. The bucket is created unversioned, because on most stores versioning can only be suspended once turned on |
| Lifecycle rules | Old versions deleted after 30 days. Incomplete multipart uploads aborted after 1 day | Backstops behind the sweeps, never the main path: `exports/` objects deleted after 1 day; `uploads/` after 2 days; `quarantine/tmp/` after 1 day; `quarantine/` after 8 days. Incomplete multipart uploads aborted after 1 day |
| Runtime rights | Exactly the prefix rights of security design section 1, as one policy per credential, scoped by key pattern (`bills/*`, `bills/*/render/*`). No runtime credential may list, read or delete an old version | The same, for `quarantine/*`, `quarantine/*/render/*`, `quarantine/tmp/*`, `uploads/*`, `exports/*` and `health/probe` |
| Restore-only credential | Lists, reads and restores old versions, and nothing else. Kept in the builder's password manager, used only for the restore checklist, and every use is recorded in the restore record | None: nothing in this bucket is ever restored |
| Access logging | The store's own access log, if kept, records keys and credentials only. Keys carry IDs, never names or content | The same |

The renderer pictures stay under each bill's own prefix (`bills/<id>/render/`, `quarantine/<id>/render/`). If the chosen store cannot scope rights by key pattern, the pictures move to a `render/` prefix in the same bucket as their source, with the same rights (security design, assumptions).

### The renderer (Q4 A)

| Facet | Setting |
|---|---|
| Image | Its own image, built from a pinned Node 24 base by digest, holding only the renderer entry point, `pdfjs-dist` (exact version, `isEvalSupported: false`, `enableXfa: false`, `disableFontFace: true`, `useSystemFonts: false`, no scripting) and `@napi-rs/canvas`. Built, scanned and signed like the bill reader image; used only by digest |
| How it runs | One file per renderer. PDF bytes on standard input, PNG bytes or a page count with flags on standard output, a code on failure. It logs nothing |
| Network | None: network mode "none" for the container form, or an operating-system rule denying all outbound traffic for the dedicated renderer user in the process form |
| Memory | 1 GiB for the whole renderer, set by the container runtime or a control group, with swap off. Above it, the renderer is killed and the outcome is `memory` |
| Time | 20 s per page, after which its parent kills it (outcome `timeout`) |
| Privileges | Unprivileged user; read-only file system; no capabilities; no privilege escalation; at most 64 processes; Node's permission model as in security design section 5 still applies inside it |
| Environment | Empty: no credential, no secret, no address, and no arguments that vary by request. The request ID arrives on the first line of standard input, ahead of the PDF bytes, so a warm renderer started before any request can still receive it. The renderer only echoes it back with its outcome; it logs nothing |
| Warm pool | Each process keeps up to 2 renderers started and waiting. Each takes one file and exits, and a fresh one is started in its place, so start-up time stays off the request path. In the process form, start-up is fast enough that no warm pool is needed |
| How the host starts it | Container form (preferred): the host starts the image as a sibling container through an interface whose credential can start only this image with these settings. Process form: the renderer bundle is installed in the app and worker images, and a separate **renderer launcher** starts it. The launcher is a small root-owned helper run by the host's service manager, outside the app and the worker. It is the only part that holds the rights to switch to the renderer user, apply the outbound-deny rule and place the child in its control group. The app and the worker reach it only through a local socket that accepts one request, "render this file", and returns the renderer's output; they hold none of those rights themselves. Either way, the app and the worker are never given a general container-runtime socket, because that would let a flaw in them start anything |
| The self-test after a deploy | The post-deploy check (cicd-pipeline.md, section 6) renders a synthetic PDF, tries a network connection and goes over the memory limit, in each place renders run. In staging, a failed self-test fails the deployment and the previous release is redeployed. In production, it starts the rollback of cicd-pipeline.md section 7 |
| If the host cannot | If the web app's host cannot give both controls, the upload check and on-demand renders move to the worker. The web app then records the request in the database and the worker's one-minute render job does it, so a PDF page upload completes within about a minute instead of 5 s, and an original's page not yet rendered appears within about a minute instead of about 3 s. The founder is told this before that host is chosen, and the mechanism is designed in the Code Generation plan only if it is. If neither host can give both controls, the founder accepts the risk in writing or chooses another host |

## Shared Infrastructure

| Shared Resource | Owner Unit | Consumer Units | Access Boundary |
|---|---|---|---|
| Test-set database | test-set-quality | None directly. internal-ui calls its routes through C2; document-intake calls `BetaHandoverSink` in process (C6) | Only this unit's code holds test-set credentials, one per process role |
| Pages bucket and working bucket | test-set-quality | None | The same. The restore-only credential is held by the builder alone |
| Worker process | case-processing | test-set-quality (five jobs, builds and render tasks), rules-access, session-privacy and feedback-insights (their jobs) | Jobs are registered through `ScheduledJob`. The worker holds this unit's job, export and render credentials, each used only in its own module. Long work runs as background tasks, and the driver does not await `runDue` (performance design, section 8) |
| Web app | family-ui and internal-ui | test-set-quality (routes, sink, health route, upload checks, on-demand renders) | The app holds the app role and the web file credential |
| Renderer | test-set-quality | Started by this unit's code in the web app and the worker | Holds no credential and has no network. Receives one file's bytes from its parent |
| rules-access access log | rules-access | Every staff tool, including this unit through `authorize` | This unit writes entries only through `authorize`; volume within rules-access's sizing (scalability design, section 3) |
| Container registry | Platform | The bill reader, the accuracy runner and this unit's renderer | Images by digest only, signed; pull rights for the hosts, push rights for the publish job only |
| Secret store | Platform | Every unit | Per-unit secret names and per-identity read access. The migration owner's credential is readable only by the migration step |
| Logging, alerting, probe and dashboard | Platform | Every unit | Allow-listed fields only. No staff ID, session ID, consent ID, reference code or file name |

## What test-set-quality needs from the chosen host (hosting checklist, checked when hosting is chosen)

| Need | Requirement on hosting (OQ2) | Requirements |
|---|---|---|
| Test-set database server | A PostgreSQL-compatible server or project (major version 15 or later) of its own per environment, with: daily backups kept 30 days; statement and parameter logging off; per-role `statement_timeout`, `lock_timeout` and connection limits; column-level grants; triggers; a role without login that owns the objects; encryption at rest; TLS with plain connections refused. In the founder's region, on standard data-processing terms with a no-training term | NFR3.3, NFR7.1, NFR7.2, NFR7.6, NFR7.10, NFR9.1, NFR19.1 |
| Two private buckets | An S3-compatible store with: per-bucket versioning, where one bucket can stay unversioned (the daily-copy alternative of reliability design section 8 is not kept open: Q3 A chose versioning, so a store without it needs a new decision by the founder); lifecycle rules for old versions, prefixes and incomplete uploads; policies per credential scoped by key pattern; a credential that can read old versions while runtime credentials cannot; ranged reads; streamed writes; encryption at rest and HTTPS only; public access blocked. In the founder's region, on the same terms | NFR3.3, NFR7.1, NFR7.2, NFR8.2, NFR8.5, NFR9.1, NFR19.1 |
| Renderer isolation (must have) | For both the web app's host and the worker's host: a way to run the renderer image, or its bundle as a child under its own user, with no outbound network, a 1 GiB memory limit with swap off, a read-only file system and no capabilities, without giving the app or the worker a general container-runtime socket. For the process form, the host must let a root-owned renderer launcher run under its service manager beside the app and the worker, holding the user-switch, outbound-rule and control-group rights they do not hold. If only the web app's host lacks it, renders move to the worker. If neither has it, the founder decides in writing (security design, section 5) | NFR7.7, NFR7.13 |
| Long-lived worker | A process that stays up between runs, restarts within 60 s of failing, has room for 2 renderers of 1 GiB plus one build, and can start background tasks that outlive one job run. The same worker the other units need | NFR3.7, NFR1.5, NFR2.2 |
| Web app memory | Room for 2 renderers of 1 GiB per web process, unless renders move to the worker | NFR1.2 |
| Request body and streaming | Request bodies of at least 4 MiB on the internal routes, streamed responses, and ranged reads passed through | NFR1.2, NFR1.5, NFR3.9 |
| Pooler for short-lived instances | If app instances are short-lived, a transaction-mode pooler in front of the test-set database that connects as each role | performance design, section 1 |
| Builder's route to the stores | An allow-listed or tunnelled path from the builder's machine to the database and the pages bucket, used only for the restore checklist | reliability design, section 8 |
| Migration step | A release or pre-start command inside the host's private network with the migration owner's credential; or a protected-environment CI job with a one-job credential through the code host's short-lived identity token and a network path opened for that job only. For production, only after the founder's approval | NFR7.8; cicd-pipeline.md, section 4 |
| Secret store | Per-environment secrets with per-identity read access, one secret per credential | NFR7.8 |
| Logs, alerts, probe | A logging service with 30 days of application logs, gauges and percentiles; an external probe once a minute; an alerting service delivering pages within 5 minutes; all on terms with a no-training term in the founder's region | NFR18.1 to NFR18.3, NFR3.1, NFR19.1 |
| Request limiting (nice to have) | Request limiting in front of the health route | NFR7.14 |
| Usage reporting off | `NEXT_TELEMETRY_DISABLED=1` on every host of the app and the worker | NFR21.1 |
| Region | Everything in the one region the founder decides | NFR9.1 |

A host that cannot provide the database row, the two-bucket row or the long-lived worker row cannot run this unit as designed. The renderer row is handled as stated in that row.

## Changes to earlier designs (for the approver)

These correct or complete the frozen NFR design. The Code Generation plan applies them, each with its test (cicd-pipeline.md, section 1).

| Change | Detail | Handled by |
|---|---|---|
| R-10: file-area planning figure | 25 GB at 2,000 bills, split pages 19 GB and working 6 GB; about 10 GB at 500 bills. The quota alert follows each bucket | Q1 A; "File-area sizing" above. Note for the NFR Design approval (scalability design, sections 1 and 4) |
| R-12: one build at a time | The claim transaction first takes a transaction-level advisory lock on one fixed key for export claims (`pg_advisory_xact_lock`, released at commit, so it works through a transaction-mode pooler). Then its inner `SELECT` also requires `NOT EXISTS` another `building` archive whose `lastProgressAt` is within the last 30 minutes. Claims are therefore serialized even when two workers overlap during a deploy, and a second build waits until the first ends or stalls | Q1 A. Note for the NFR Design approval (security design, section 6; performance design, section 3) |
| R-12: build attempts and a failed state | ExportArchive gains `attempts` (raised by each claim) and the state `failed`. A stalled archive with `attempts` at 3 is set to `failed` by the claim job instead of being claimed again, and pages (`alert.test-set.export-failed`). A `failed` archive counts as closed: it blocks no new export, the export sweep deletes all its generations, and the job role deletes the row 30 days later. The export role's update right adds the move from `building` to `failed` | Q1 A. Entity and role-matrix note for the NFR Design approval (security design, sections 1, 6 and 14) |
| R-12: render attempts | BillFile gains `renderAttempts` (raised by each claim). An original is claimed only while `renderAttempts` is below 3. An original with 3 attempts and pages still missing is counted by the hourly sweep and pages (`alert.test-set.render-gave-up`). On-demand renders still work for its pages, and the 7-day quarantine still deletes it. The render role's update right adds `renderAttempts` | Q1 A. Same note (security design, sections 1, 5 and 14) |
| R-13: bill rows locked in the final transaction | After locking the ExportArchive row `FOR UPDATE`, the build reads its TestBill rows (through ExportArchiveBill) `FOR SHARE` before checking them. A withdrawal that has updated the bill but not committed makes the build wait, and the build then sees the bill withdrawn. Both sides lock the archive first and the bill second, so they cannot deadlock. The export role's `lock_timeout` is 10 s, under a `statement_timeout` of 15 s for that role only | Q1 A. Note for the NFR Design approval (security design, section 6) |
| R-14: parts recorded after a full send, atomically | A part is recorded only after its response stream has finished without the request being aborted. The record is one statement: `partsServed = partsServed \| bit`, with the state set to `downloaded` in the same statement when every bit is set, and only while the state is `ready` with the same `readyGeneration`. The web app deletes the file only when that statement answers `downloaded` | Q1 A. Note for the NFR Design approval (security design, section 6; reliability design, section 5) |
| Two buckets instead of one file area | The pages bucket (versioned) holds `bills/`; the working bucket (unversioned) holds the rest. The prefixes, keys and rights are unchanged. This picks versioning from reliability design section 8's two options, and keeps `quarantine/`, `uploads/` and `exports/` out of any recovery point | Q3 A. Note for the NFR Design approval (security design, section 1; reliability design, section 8) |
| A restore-only credential | Reads and restores old versions in the pages bucket only, held by the builder alone. It is the sixth credential, beside the five of the role matrix | Q3 A. Same note (security design, section 1) |
| The renderer becomes its own image | The child process of security design section 5 is now an image run with no network and a 1 GiB memory limit, or its bundle run as a child under its own user with the same controls. The host's two controls are therefore met by design and tested, not assumed. "Started for one file at a time" is kept: each renderer takes one file and exits, and a warm pool of 2 per process keeps start-up off the request path | Q4 A. Note for the NFR Design approval (security design, section 5; logical-components) |
| Renders may move to the worker | Only if the web app's host cannot isolate the renderer | Q4 A. Founder item at the approval step |
| Worker credentials kept in one process | Reviewed as security design section 1 asked, and kept | Applied directly. Note for the NFR Design approval |
| New alerts | `alert.test-set.export-failed` and `alert.test-set.render-gave-up` (from R-12), and `alert.test-set.health-absent` (a probe that has stopped), in monitoring-design | Founder item at the approval step |
| Refusing new originals near the working quota | At 95% of the working bucket's quota, the beta sink and upload completion answer `STORE_UNAVAILABLE` before storing anything ("File-area sizing") | Applied directly. Note for the NFR Design approval (scalability design, section 1) |
| The renderer launcher and request ID on standard input | The process form's launcher holds the rights the app does not; the request ID reaches a warm renderer on standard input ("The renderer") | Applied directly. Same note (security design, section 5) |

## Assumptions & Open Questions

- Which products meet this checklist is decided with the hosting decision; none is assumed. A free or lowest tier is expected to cover the database at the pilot. The file area's 25 GB at 2,000 bills is likely beyond a free plan. [assumption]
- The existing migration runner (`scripts/rules-access/migrate.ts`) can be pointed at a third directory and database, as it is for `migrations/records/`. This is decided in the Code Generation plan. [assumption]
- The chosen store can keep old versions readable by one credential and not by others. S3-compatible stores do this with separate version actions in their policies. [assumption]
- The 0.5 MB per picture and the 10% for old versions are planning figures, replaced by the bucket-size gauges after the first month of labelling (scalability design, assumptions).

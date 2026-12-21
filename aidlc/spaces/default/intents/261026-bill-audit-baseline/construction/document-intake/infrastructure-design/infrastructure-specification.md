# Infrastructure Specification — document-intake (U3)

Hosting and data residency are not decided (OQ1, OQ2), and nothing is deployed until they are. So this specification names the kind of each resource and the properties the chosen host must provide, not products. Concrete services are picked, and the infrastructure is described in code, once hosting is decided. Free or lowest tiers are preferred throughout. One place may need a paid plan: a record-store product that lets backups and point-in-time history be turned off, if no free plan allows it.

The unit's infrastructure keeps three promises above all:

- a family's original and its pages exist only in the intake area, for as long as the design allows, and in no backup, version or copy;
- the code that opens an uploaded file cannot send out what it opens;
- every byte sits in a bounded key space that deletion can always reach.

## Sources

- What has to run and be protected: `construction/document-intake/nfr-design/` (performance, security, scalability, reliability and observability designs, `logical-components.md`), with the carried points in `reviews/review-02.md`.
- Requirements: `construction/document-intake/nfr-requirements/` (NFR1.1 to NFR21.1, TS-1 to TS-11).
- Behaviour: `construction/document-intake/functional-design/functional-spec.md` (W1 to W16, section 2a on the renderer); the DocumentIntake component and its callers in `inception/domain-design/components.md`; C1, C6, CN-6, `ScheduledJob`, `SessionLiveness`, `BetaHandoverSink` and the time-limit table in `inception/contract-design/contract-summary.md`.
- The patterns this unit follows: `construction/test-set-quality/infrastructure-design/` (stores, the renderer image and launcher, the hosting checklist) and the `database` and `renderer-checks` jobs in `.github/workflows/checks.yml`.
- The renderer as built: `renderer/Dockerfile`, `renderer/launcher/hbc-renderer.socket`, `renderer/launcher/hbc-renderer@.service`.
- Team practice on environments, releases and secrets: `aidlc/spaces/default/memory/team.md`.
- Answers Q1 to Q4 and the decisions applied directly: `infrastructure-design-questions.md` in this folder.

## Deployment

| Facet | Choice | Rationale |
|---|---|---|
| Compute model | The C1 routes, the intake renderer client (LC-6) and the session-data owner run in the Next.js app. The clean-up job `document-intake-sweep`, the reading calls of case-processing and the beta hand-over at release run in the one long-lived worker, through the contracts unit's `ScheduledJob`. Files are opened only by the renderer, in its isolated form (see "The renderer") | logical-components section 1 |
| Process count | At least 2 web processes for availability; the permit count, not the process count, sets renderer capacity. One worker. The 4 renderer permits are service-wide, in the record store (scalability-design section 2) | Q2 C of NFR Design; R-03 |
| Where cuts run | On the web app's hosts, which must be able to isolate the renderer (a must-have hosting row). If only the web app's host cannot, cuts run on the worker's host through the permit ticket (Q3 A; see "Worker-host fallback") | Q3 A |
| Credentials per process | Web app: `di_web` and the web object-store credential (put, get, delete, no listing). Worker: `di_worker` and the worker object-store credential (get, delete, listing for the clean-up job only; put on `o` and parts only in the Q3 fallback). Migration step: `di_migrate`. Renderer: none | security-design section 1 |
| Networking | The record store and the intake bucket accept connections only from the app and the worker, over TLS 1.2 or later with full certificate checking (`sslmode=verify-full`; HTTPS-only store endpoints), with no public address or public bucket policy where the host allows it. The renderer has no network at all | NFR7.1; security-design sections 6 and 15 |
| Ingress | The C1 routes are served over TLS 1.2 or later as part of the app, behind the family boundary (session, gate, Origin check, 300 calls a minute per session). Request bodies of at least 4 MiB plus framing reach the chunk route, and are streamed | NFR7.3, NFR7.4, NFR11.2 |
| Storage | One PostgreSQL-compatible record store holding only the `document_intake` schema, on its own server or project per environment, with backups and point-in-time history off (Q2 A). One private S3-compatible bucket per environment holding only `intake/`, never versioned (see "Intake bucket settings"). Nothing is kept on the app's, the worker's or the renderer's disk: the renderer's files are in memory only | TS-1, TS-2; NFR8.4; Q2 A |
| Environments | Local development and automatic-check runs use throwaway stores with synthetic files only. Staging has its own record store, bucket and credentials and synthetic files only. Production has its own. No real bill reaches any environment before the founder decides residency and hosting | `team.md`; NFR9.1 |
| Region | The one region the founder decides, for the record store, the bucket, the app, the worker, the renderer, the logging service and the probe's target | NFR9.1; the latency budgets of performance-design assume one region |
| Infrastructure as code | Everything is described in code in the repository once the host is chosen, and checked by the automatic checks: the bucket with its versioning left off, lifecycle rules, public-access block and per-credential policies; the record-store server with backups and history off and its settings; the renderer's run settings and the launcher units. No console changes in production. The tool is the host's own or an open-source one with a free plan, named in the hosting decision | Repeatable environments; free-tools preference |
| Resource sizing | Record store: a few kilobytes a session, under 100 MB at the stress figure. Bucket: about 400 MB at 10 sessions uploading, about 2 GB at 50, 2.5 GB worst case for one session (scalability-design section 5); quota planned at 5 GB. Web host: the app's own tier plus the renderer memory cap of "Renderers on a host". Worker: the clean-up job's few connections; up to 4 renderers of 1 GiB in the Q3 fallback | scalability-design sections 2 and 5 |
| Schema changes | A separate numbered SQL sequence, `migrations/document-intake/`, with its own migrations table, applied by the same migration step as rules-access under `di_migrate` (cicd-pipeline.md, section 4) | The rules-access pattern |
| Backups and recovery point | None, by design. The record store has backups and point-in-time history off; a live replica for availability is allowed. The bucket has no versioning, replication, backup or copy. A lost store is replaced by an empty one with the current schema within 2 hours, and nothing is restored | NFR3.2, NFR8.4; Q2 A |
| Region failover | None. One region; an empty store within 2 hours instead | NFR3.2; cost |

## Infrastructure Services

| Service | Role | Configuration | Notes |
|---|---|---|---|
| Intake record store | Database | See "Intake record store settings". PostgreSQL-compatible, a supported major version of at least 15 (the automatic checks pin the same major version by digest); its own server or project; backups and history off; encryption at rest; TLS required; READ COMMITTED; three roles and the migration owner | Q2 A. A must-have hosting row |
| Intake bucket | Object store | Private; holds only `intake/`; never versioned; no replication; lifecycle: objects older than 2 days deleted, incomplete multipart uploads aborted after 1 day; see "Intake bucket settings" | NFR3.10, NFR8.4 |
| Renderer | File sandbox | The shared image and launcher, with the intake modes `intake-inspect` and `intake-cut`; no network, 1 GiB with swap off; 30 s a cut; see "The renderer" | security-design sections 6 and 17 |
| Container registry | Image store | The code host's registry, holding the renderer image by digest, signed, as for test-set-quality | cicd-pipeline.md, section 2 |
| Secret store | Secrets | Holds, per environment: `di_web` and the web object-store credential (web app); `di_worker` and the worker object-store credential (worker); `di_migrate` (migration step only) | security-design section 15 |
| Worker scheduler | Scheduled jobs | `document-intake-sweep` every 5 minutes through `ScheduledJob`; no overlap; failures and missed runs reported. No separate scheduler service | reliability-design section 9 |
| Connection pooler | Pooling | Only if the host runs short-lived app instances: transaction mode, a pool of 1 per instance. The permit wake-up's listening connection bypasses it where kept; without it, waiters use their 250 ms retry | performance-design section 1; scalability-design section 2 |
| Logging service | Logs and metrics | The same service as the other units: the closed-list events at info level and above, kept 30 days; the metrics of monitoring-design; data-processing terms with a no-training term, in the founder's region | Product chosen with hosting |
| External probe | Synthetic upload | Every 5 minutes from outside the host: announce, one chunk, complete, list, then end its session, with a tiny one-page synthetic PDF | reliability-design section 1; may be part of the alerting product |
| Alerting | Notifications | Every alert of monitoring-design pages the builder as a phone push. The founder gets the weekly summary | observability-design section 2 |
| Dashboard | One dashboard | The panels of monitoring-design | Free tier preferred |
| Cache, queue, search, CDN | Not provisioned | Every answer is `no-store`, and the team rule forbids shared caches for bill data. The permit queue lives in the record store | `team.md` Code Style; security-design section 2 |

### Intake record store settings (Q2 A)

| Setting | Value | Requirement |
|---|---|---|
| Server | Its own PostgreSQL-compatible server or project per environment, holding only the `document_intake` schema, apart from every other unit's store | TS-1; Q2 A |
| Backups and history | Off: no scheduled backup, no point-in-time history, no snapshot, no copy to another region. A live replica for availability is allowed, because it follows every deletion at once. A product that cannot turn these off is not used for these records, and the founder is told | NFR3.2, NFR8.4 |
| Statement and parameter logging | Off: no statement, duration-with-statement, parameter or plan logging. Connection logging is allowed | NFR7.14 |
| Isolation | READ COMMITTED. The per-session lock is `SELECT ... FOR UPDATE` on the checklist row; the permits use `FOR UPDATE SKIP LOCKED` | reliability-design section 4; scalability-design section 2 |
| Encryption | At rest with the product's managed encryption; TLS 1.2 or later; plain connections refused | NFR7.1 |
| Roles | `di_owner` owns every table, index and function, cannot sign in and is not a superuser. `di_web` and `di_worker` have select, insert, update and delete on the intake tables and no schema rights. `di_migrate`'s login is a member of `di_owner` and is the only login that can change structure. No other unit's role exists on this server | security-design section 1; NFR7.2 |
| Per-role statement timeout | `di_web` 5 s (route queries also set 2 s per statement in the client); `di_worker` 5 s; `di_migrate` none during the migration step | performance-design section 1; reliability-design section 2 |
| Per-role lock timeout | 5 s for `di_web` and `di_worker`, matching the session lock's 5 s bound | reliability-design section 4 |
| Idle-in-transaction timeout | 30 s for every role | Bounds a stuck connection |
| Per-role connection limit | `di_web` 26 (5 pooled plus 1 listening per web process, up to 4 long-lived processes, plus room); `di_worker` 6 (a pool of 3, twice over while an old and a new worker overlap during a deploy); `di_migrate` 2. On a short-lived host the pooler holds the limit | scalability-design section 4 |
| Notifications | `LISTEN`/`NOTIFY` allowed on the channel `renderer_permit` | scalability-design section 2 |
| Integrity objects | The partial unique index `one_pending_replacement`; the `renderer_permit` rows (4 at start, 6 after a step-up); the indexes of performance-design section 1 | reliability-design section 7 |
| Size and plan | A free or lowest tier at the pilot; under 100 MB at the stress figure | scalability-design section 5 |

### Intake bucket settings

| Setting | Value |
|---|---|
| Content | Only `intake/<sessionId>/<fileId>/…` keys: chunks `c/<index>`, the original `o`, parts `a<attempt>/p<n>` (security-design section 1) |
| Public access | Blocked at the bucket and account level; no public policy; no presigned or pre-authorised link ever made |
| Encryption | The provider's encryption at rest; HTTPS only, with plain requests refused by policy |
| Versioning | Never turned on. The bucket is created unversioned, because on most stores versioning can only be suspended once turned on |
| Replication and copies | None: excluded from cross-region replication, from any backup or copy job and from any inventory export that holds keys and sizes beyond the account |
| Lifecycle rules | Objects older than 2 days deleted; incomplete multipart uploads aborted after 1 day. A backstop behind the 24-hour cap and the clean-up job, never the main path |
| Runtime rights | Web credential: put, get and delete on `intake/*`, no listing. Worker credential: get and delete on `intake/*`, and listing for the clean-up job; put on `intake/*/o` and `intake/*/a*/p*` only in the Q3 fallback |
| Deleting an absent key | Batch delete naming a key that is not there must answer success or "not found", never another error. Checked by the automatic checks against the test server and by the post-deploy check against the chosen store (security-design section 12) |
| Quota | Planned at 5 GB; the 80% alert follows it |
| Access logging | The store's own access log, if kept, records keys and credentials only. Keys hold random IDs, never names or content |

### The renderer

| Facet | Setting |
|---|---|
| Image and bundle | The one renderer image (`renderer/Dockerfile`) and bundle shared with test-set-quality. The intake modes add `qpdf.wasm` (qpdf 12.2.0 from `@neslinesli93/qpdf-wasm` 0.3.1) and `libheif.wasm` (libheif 1.23.7 from `libheif-js`) as files in the read-only program folder, with the LGPL notices for libheif and libde265 beside them. Pinned by exact version and integrity hash in the renderer lock; signed and used only by digest |
| Network | None: network mode "none" in the container form; `PrivateNetwork=yes` and `IPAddressDeny=any` in the launcher form |
| Memory | 1 GiB for the whole renderer with swap off (`--memory 1g --memory-swap 1g`; `MemoryMax=1G`, `MemorySwapMax=0`). Above it the renderer is killed and the outcome is `memory` |
| Time | 30 s a cut for the intake modes, then one retry in a fresh renderer on the same permit; the intake client stops any cut 80 s after taking its permit (Q1 A, R-14) |
| Privileges | Unprivileged user; read-only file system; no capabilities; no privilege escalation; at most 64 processes; Node's permission model inside (`--permission --allow-fs-read=/app --allow-addons`) |
| Environment | No inherited environment: only `NODE_ENV=production` and `NEXT_TELEMETRY_DISABLED=1`, set by the image. The request ID and any password arrive on standard input |
| Warm pool | None for intake: the intake client starts a fresh renderer for each cut once it holds a permit. test-set-quality keeps its own 2 warm renderers per process |
| How the host starts it | Container form (preferred where the host allows it): the host starts the image as a sibling container through an interface whose credential can start only this image with these settings. Launcher form: the root-owned launcher under the host's service manager, reached through its local socket only. The app is never given a general container-runtime socket |
| The self-test after a deploy | The post-deploy check runs an intake cut of a synthetic PDF and a synthetic HEIC, tries a network connection and goes over the memory limit, on each host that cuts (cicd-pipeline.md, section 6) |

### Renderers on a host

The launcher's connection limit and the host-wide renderer memory cap count both units' renderers (scalability-design section 2):

| Layout | test-set-quality renderers | Intake permits on the host | `MaxConnections` | Host-wide renderer memory cap |
|---|---|---|---|---|
| 2 web processes on one host, 4 permits | 2 in flight + 2 warm, per process: 8 | 4 | 12 | 8 GiB (8 in flight × 1 GiB) + 0.5 GiB (4 warm × 128 MB) = 8.5 GiB |
| 2 web processes on two hosts, 4 permits | 4 per host | up to 4 per host (a permit runs where its holder is) | 8 | 6 GiB + 0.25 GiB = 6.25 GiB per host |
| 3 web processes on one host, 6 permits (step-up) | 12 | 6 | 18 | 12 GiB + 0.75 GiB = 12.75 GiB |

- `hbc-renderer.socket` gets its `MaxConnections` from the chosen layout, raised from 8. The change is additive under CN-DI5, and test-set-quality's own tests still pass with it.
- The host-wide cap is a control group (or the container runtime's equivalent) holding every renderer together, so renderers at their limit cannot starve the web process.
- Each host's memory must hold the app's own tier plus that cap. The hosting decision records the layout and its two figures.

### Worker-host fallback (Q3 A)

Used only if the web app's host cannot isolate the renderer and the worker's host can. It is designed in the Code Generation plan only if such a host is chosen.

| Facet | Setting |
|---|---|
| Hand-over | The web call inserts its permit ticket with the file's IDs and the attempt it would start, then waits on the ticket's result within the same limits (10 s for a permit, 45 s in all, 75 s on the failure path) |
| Worker side | The worker's intake client listens on `renderer_permit`, takes the ticket at once, runs steps 2 and 4 to 7 of the completion (reliability-design section 3) with the same permit rules, and writes the result to the ticket |
| Rights | The worker object-store credential gains put on `intake/*/o` and `intake/*/a*/p*`. The web app keeps its own rights |
| Timing | About 0.1 s more per completion, for the notification and the result read |
| Trade-off | A worker outage then also stops completions on that host; announcements and chunks still work. The founder is told this before such a host is chosen |
| If neither host can | The founder accepts the residual risk in writing or chooses another host (security-design section 6) |

## Corrections to the NFR Design (Q1 A)

The NFR Design files are frozen, so these corrections are recorded here and applied by the Code Generation plan. Each has its test in cicd-pipeline.md, stage 2.

| Point | Correction | Changes |
|---|---|---|
| R-11 | A waiter may take a free permit when every older live ticket belongs to a session that already holds a permit. Otherwise tickets keep arrival order. So one family's second file never holds a free permit away from another family | The permit-claim query |
| R-12 | Each completion writes one row to `document_intake.completion_arrival` (arrival time only, no session or file ID) when it starts. The `burst` label is `yes` when at least 5 rows fall in the 10 s before it. The clean-up job deletes rows older than 1 minute | One table; the metric label; the sweep |
| R-13 | A cut that fails for a platform reason (renderer unreachable, object-store error) first deletes its own `a<n>/` keys, then, in the one statement that puts the file back, also sets `splitAttempt = n - 1`. Only a cut whose keys could not be deleted keeps its number. The 5-attempt limit then counts renderer failures and crashes only, and the key space stays bounded | Step 9 of the completion |
| R-14 | If the step 9 revert itself fails (the record store is the cause), the file stays `splitting` and the clean-up job resets it, as for a dead process. A released permit, and an expired one at the next sweep, has its holder fields (`file_id`, `session_id`, process ID) cleared. The intake client stops a cut 80 s after taking its permit, so the 90 s lease never ends under a live holder and needs no renewal. The duplicate empty table header in performance-design section 2 is a typo with no effect | The revert path; permit release; the client's deadline |

## Shared Infrastructure

| Shared Resource | Owner Unit | Consumer Units | Access Boundary |
|---|---|---|---|
| Intake record store | document-intake | None directly. family-ui calls C1 routes; session-privacy calls `deleteSessionData` (C6); case-processing calls the reading calls in process | Only this unit's code holds `di_web` or `di_worker`; no other unit's role exists on the server |
| Intake bucket | document-intake | None | The same. test-set-quality receives a beta original only through `acceptBetaOriginal`, streamed from `o` (security-design section 14) |
| Renderer image, bundle and launcher | test-set-quality (built first) | document-intake (intake modes and its own client) | Holds no credential and has no network. The intake modes and the streaming entry point are additive under CN-DI5; test-set-quality's pool is unchanged |
| Web app | family-ui and internal-ui | document-intake (routes, renderer client, session-data owner) | The app holds `di_web` and the web object-store credential |
| Worker process | case-processing | document-intake (clean-up job, reading calls, release), and other units' jobs | Jobs are registered through `ScheduledJob`. The worker holds `di_worker` and the worker object-store credential, used only in this unit's modules |
| Container registry | Platform | The bill reader, the accuracy runner and the renderer | Images by digest only, signed; pull rights for the hosts, push rights for the publish job only |
| Secret store | Platform | Every unit | Per-unit secret names and per-identity read access. `di_migrate` is readable only by the migration step |
| Logging, alerting, probe and dashboard | Platform | Every unit | Closed-list fields only. No session, file, document or page ID, file name, password or text |

## What document-intake needs from the chosen host (hosting checklist)

| Need | Requirement on hosting (OQ2) | Requirements |
|---|---|---|
| Intake record store (must have) | A PostgreSQL-compatible server or project (major version 15 or later) of its own per environment, with backups, point-in-time history and snapshots turned off; statement and parameter logging off; per-role timeouts and connection limits; `LISTEN`/`NOTIFY`; a role without login that owns the objects; encryption at rest; TLS with plain connections refused. In the founder's region, on data-processing terms with a no-training term | NFR3.2, NFR7.1, NFR7.2, NFR8.4, NFR9.1, NFR19.1 |
| Intake bucket (must have) | An S3-compatible store with: a bucket that stays unversioned and outside replication and backups; lifecycle rules by age and for incomplete uploads; per-credential rights where one credential cannot list; batch deletes of up to 1,000 keys that answer success or "not found" for an absent key; ranged reads and streamed writes; encryption at rest and HTTPS only; public access blocked. In the founder's region, on the same terms | NFR3.10, NFR7.1, NFR7.2, NFR8.2, NFR8.4, NFR9.1, NFR19.1 |
| Renderer isolation on the web app's hosts (must have, or the Q3 fallback) | A way to run the renderer image, or its bundle under the launcher, with no outbound network, 1 GiB with swap off per renderer, a read-only file system, no capabilities and a host-wide renderer memory cap, without giving the app a general container-runtime socket; and a launcher connection limit set from "Renderers on a host". If only the web app's host lacks it, cuts move to the worker's host (Q3 A). If neither has it, the founder decides in writing | NFR7.7, NFR7.17, NFR14.2 |
| Web app memory | Room for the app's own tier plus the host-wide renderer memory cap of the chosen layout | NFR1.3, NFR14.2 |
| Long-lived worker | A process that stays up between runs, restarts within 60 s of failing, and runs `document-intake-sweep` every 5 minutes. The same worker the other units need. In the Q3 fallback, also room for 4 renderers of 1 GiB | NFR3.9, NFR14.7 |
| Request body and streaming | Request bodies of at least 4 MiB plus framing on the chunk route, streamed request and response bodies, and no buffering proxy that holds a whole file | NFR1.3, NFR11.2 |
| Long-lived connections | Web processes that can keep one listening database connection open; if the host runs short-lived instances, the 250 ms retry is used instead | scalability-design section 2 |
| Usage reporting off | `NEXT_TELEMETRY_DISABLED=1` set in the host's configuration for the app and the worker | NFR21.1 |

## Assumptions & Open Questions

- The store products, the hosts, the logging service, the alerting service and the probe runner are chosen with hosting (OQ2). This specification records what each must provide. [assumption]
- A free plan may not let backups and point-in-time history be turned off. If so, the record store is the paid part, and the hosting decision says so. [assumption]
- The bucket's 5 GB quota is a planning figure above the 2.5 GB worst case for one session plus the stress figure of about 2 GB; it is revisited once live volumes are measured. [assumption]

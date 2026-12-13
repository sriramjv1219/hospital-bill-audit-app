# Infrastructure Specification — feedback-insights (U7)

Hosting and data residency are not decided (OQ1, OQ2), and nothing is deployed until they are. So this specification names the kind of each resource and the properties the chosen host must provide, rather than products. Concrete services are picked, and the infrastructure is described in code, once hosting is decided. Free or lowest tiers are preferred throughout, and the one place a paid plan may be needed is stated.

The unit's infrastructure has one job above all: keep ADR-008's promise. A stored record cannot be traced back to a family or a session, nothing is kept without consent, and nothing outlives its 90 days.

## Sources

- What has to run and be protected: `construction/feedback-insights/nfr-design/`, which holds the security, performance, scalability, reliability and observability designs and `logical-components.md`, with the carried points in `reviews/review-02.md`.
- Requirements: `construction/feedback-insights/nfr-requirements/` (NFR1.1 to NFR21.1, TS-1 to TS-9).
- Behaviour:
  - `construction/feedback-insights/functional-design/functional-spec.md` (W1 to W7);
  - the ConsentedInsights and Feedback components in `inception/domain-design/components.md`;
  - the interfaces, `ScheduledJob` and the time limits in `inception/contract-design/contract-summary.md`.
- The pattern this unit follows for stores, migrations and the database job: `construction/rules-access/infrastructure-design/` and `.github/workflows/checks.yml` (job `database`).
- Team practice on environments, releases and secrets: `aidlc/spaces/default/memory/team.md`.
- Answers Q1 to Q3 and the decisions applied directly: `infrastructure-design-questions.md` in this folder.

## Deployment

| Facet | Choice | Rationale |
|---|---|---|
| Compute model | The four feedback routes, the store attempt at close (through session-privacy's `endSession`) and the quality view run in the Next.js app. The deletion job and resumed session ends run in the one long-lived worker, through the contracts unit's `ScheduledJob`. The monthly total command runs on the builder's machine | logical-components; Q3 A of NFR Design. The deletion job needs a process that runs every 60 s (NFR3.6) |
| Process count | One worker; the app as the host runs it, long-lived processes or short-lived instances | scalability design, sections 1 and 2 |
| Networking | The record store accepts connections only from the app and the worker, over TLS 1.2 or later with full certificate checking (`sslmode=verify-full`), and has no public address where the host allows it. The builder's machine reaches it through the host's allow-listed or tunnelled route, for the monthly total only. The session store is reached as session-privacy sets it up | NFR7.1; security design, sections 1 and 5; R-10's network path |
| Ingress | The feedback routes are served over TLS 1.2 or later as part of the family service, behind the host's own request limiting where it is offered. The session's rate counter stays as the backstop (NFR7.5) | NFR7.1, NFR7.5 |
| Storage | One relational, PostgreSQL-compatible record store on its own server or project, apart from the rules-access library store and the session store (Q1 A). It holds the records, their group rows, the Insurance Check total and the deletion-run history. Nothing is kept on the worker's or the app's disk | TS-1; ADR-008; NFR3.7 |
| Environments | Local development and automatic-check runs use a throwaway database with synthetic records. Staging has its own record store, its own credentials and synthetic records only. Production has its own record store and its own credentials | `team.md`; NFR9.1 |
| Region | The one region the founder decides, for the record store, the app, the worker, the logging service and the session store. The record store sits beside the app and the worker | NFR9.1; the latency budgets in performance design assume the same region |
| Infrastructure as code | Everything is described in code in the repository once the host is chosen, and checked by the automatic checks. There are no console changes in production. The tool is the host's own or an open-source one with a free plan, named in the hosting decision | Repeatable environments; free-tools preference |
| Resource sizing | Record store at the pilot: about 260 MB at typical sizes, at most about 1.3 GB at 64 KB a record. At the 10-times case: about 2.6 GB typical, up to about 13 to 15 GB. Worker: the deletion job adds a few MB to the shared worker. App: no change to its tier | performance design, section 3; review-02 R-19; NFR14.2 |
| Schema changes | A separate numbered SQL migration sequence for the record store, `migrations/records/`, with its own migrations table. It is applied by the same migration step as rules-access, under the record store's migration owner: inside the host as its release command, or from CI with a short-lived credential in the protected environment (cicd-pipeline.md, section 3) | Q1 A; the rules-access pattern; keeps the store private and CI free of long-lived credentials |
| Backups and restore history | No backups. The restore history is switched off, or set to the shortest the product allows and at most 24 hours. After a store loss an empty store is created from the migrations within 1 day | NFR3.7, NFR3.8 |
| Region failover | None. One region, and a lost store is rebuilt empty | NFR3.8 (RTO 1 day, no recovery point) |

## Infrastructure Services

| Service | Role | Configuration | Notes |
|---|---|---|---|
| Record store | Database | See "Record store settings" below. In short: PostgreSQL-compatible, a supported major version of at least 15 (the automatic checks use the same major version, pinned by digest); its own server or project; encryption at rest; TLS required; five roles; no backups; restore history of at most 24 hours; statement and parameter logging off; routine cleanup on | One server per environment (Q1 A) |
| Session store | Session-keyed rows | Provided and chosen by session-privacy. This unit needs the CN-FI12 operations, each atomic on the server and cancelled at its deadline, plus no backup or copy that outlives a session's deletion by more than 24 hours (NFR8.6) | No resource is added here |
| Secret store | Secrets | Holds, per environment, one record-store credential per login: writer, reader, deletion and the migration owner's login. The total-reader credential is held only in the builder's password manager | security design, section 2; NFR7.7 |
| Worker scheduler | Scheduled job | The deletion job `consented-record-deletion` runs every 60 s through `ScheduledJob`. No separate scheduler service is used | One run at a time (contracts BR6.2) |
| Connection pooler | Pooling | Needed only if the host runs short-lived app instances. It runs in transaction mode in front of the record store, with a pool of 1 per role per instance. This unit keeps no session state on a connection, and each role's settings apply because the pooler connects as that role | performance design, section 5; R-12 |
| Logging service | Logs and metrics | The same service as the other units: allow-listed events at info level and above, kept 30 days; absence alerts, counts, ratios and 95th percentiles over 10-minute, 1-day, 30-day and calendar-month windows; data-processing terms with a no-training term, in the founder's region | Product chosen with hosting |
| Alerting | Notifications | Pages reach the builder within 5 minutes, as a phone push. Tickets go to the builder's list. The founder gets a weekly summary of dropped records and failed deletion runs | NFR18.2; NFR10.1 |
| Dashboard | One dashboard | Shows the metrics in monitoring-design from the logging service's queries | Free tier preferred |
| Cache, queue, search, CDN | Not provisioned | None is needed. Nothing is cached, because the team rule forbids it for a user's data. The deletion job reads the store directly | `team.md` Code Style; NFR7.9 |

### Record store settings

| Setting | Value | Requirement |
|---|---|---|
| Server | Its own PostgreSQL-compatible server or project, one per environment. If the chosen product's free plan allows only one server, this second one is the paid part, and the hosting decision says so | Q1 A; NFR3.7 |
| Backups | Off | NFR3.7 |
| Restore history (point-in-time recovery) | Off, or the shortest the product allows and at most 24 hours. The privacy notice states the 24 hours | NFR3.7, NFR8.2 |
| Statement and parameter logging | Off for this server: no statement, duration-with-statement or parameter logging. Connection logging is allowed | NFR7.3 |
| Routine cleanup (autovacuum) | On for every table, and reported by `record_store_upkeep()` | NFR8.2 |
| Encryption | At rest with the product's managed encryption; TLS 1.2 or later; plain connections refused | NFR7.1 |
| Roles | `hbc_rec_owner` owns every table and function. It cannot sign in, is not a superuser and does not bypass row security. Four function-only roles: `hbc_rec_writer`, `hbc_rec_reader`, `hbc_rec_total` and `hbc_rec_deletion`. The migration owner's login is a member of `hbc_rec_owner` and is the only login that can act as it | security design, section 2; R-13 (Q3 A) |
| Per-role server timeout (`statement_timeout`) | Writer 4 s, reader 15 s, total reader 4 s, deletion 4 s, set on each role | TS-2; NFR3.3, NFR1.2 |
| Per-role connection limit | Writer 30, reader 10, total reader 1, deletion 4. These are the pool sums plus room: at 4 long-lived web processes the writer uses 22 and the reader 8 (R-16, Q3 A). On a short-lived host the pooler holds the limit | R-16; performance design, section 5 |
| Idle-in-transaction timeout | 30 s for every role | Bounds a stuck connection |
| The store's clock offset | A one-row table `record_clock (offset_seconds)`, owned by `hbc_rec_owner`, written only by the migration owner's login and read only by the functions. It is 0 in staging and production. This replaces the database setting in security design section 2, which any login could have set for its own session (R-13, Q3 A) | R-06, R-13 |
| Indexes | `records_pkey`, `records_delete_by`, `record_groups_pkey (record_id, finding_ref, procedure, check_id)` and `record_groups_view`, as security design section 2 lists | R-01; NFR1.2, NFR2.1 |
| Size and plan | Pilot on a free or lowest tier. A capacity ticket fires at 70% of the plan's limit, against a planning figure of about 13 to 15 GB at the 10-times case | NFR14.2; scalability design, section 3 |

## Shared Infrastructure

| Shared Resource | Owner Unit | Consumer Units | Access Boundary |
|---|---|---|---|
| Record store | feedback-insights | test-set-quality, which asks for `groupedRatings` through C12 and never touches the store | Only this unit's code holds record-store credentials. Each credential reaches only its own functions |
| Session store | session-privacy | feedback-insights (ratings, plan answer, flag, write token, rate counter), with every other owner of session-keyed data | This unit's rows are listed in the session-keyed registry (CN-FI2) and written only through its own `GuardedSessionStore` (CN-FI12) |
| Worker process | case-processing | feedback-insights (the deletion job and resumed `endSession`), rules-access and session-privacy (their jobs) | Jobs are registered through `ScheduledJob`. The worker holds the writer and deletion credentials of this unit and no reader credential |
| Web app | family-ui and internal-ui | feedback-insights (routes, store attempt, quality view) | The app holds the writer and reader credentials of this unit. The shared pairing is accepted and revisited here (security design, section 2): see "Changes to earlier designs" below |
| Secret store | Platform | every unit | Per-unit secret names and per-identity read access. This unit's migration-owner credential is readable only by the migration step |
| Logging, alerting and dashboard | Platform | every unit | Allow-listed fields only. No session ID next to feedback, no record ID, token, `storedHour` or `deleteBy` |

## What feedback-insights needs from the chosen host (hosting checklist, checked when hosting is chosen)

| Need | Requirement on hosting (OQ2) | Requirements |
|---|---|---|
| Record store server | A PostgreSQL-compatible server or project (major version 15 or later) of its own per environment. It must allow, all on that server alone: backups off; restore history off or at most 24 hours; statement and parameter logging off; routine cleanup on; per-role `statement_timeout` and connection limits; `SECURITY DEFINER` functions; a role without login that owns the objects; encryption at rest; TLS with plain connections refused. It must be in the founder's region, on standard data-processing terms with a no-training term | NFR3.7, NFR7.1 to NFR7.3, NFR8.2, NFR9.1, NFR19.1 |
| Long-lived worker | A process that stays up between runs and restarts within 60 s of failing, so the deletion job runs every 60 s. The same worker rules-access needs | NFR3.6, NFR14.3 |
| Session store | session-privacy's choice must provide the CN-FI12 operations, each atomic on the server and cancelled at its deadline, with no copy kept more than 24 hours past a session's deletion | NFR3.3, NFR8.6 |
| Pooler for short-lived instances | If app instances are short-lived, a transaction-mode pooler in front of the record store that connects as each role | R-12; performance design, section 5 |
| Builder's route to the store | An allow-listed or tunnelled path from the builder's machine to the record store, used only by the monthly total command with the total-reader credential | R-10; Q3 A of NFR Design |
| Migration step | Either a release or pre-start command that the host runs inside its private network, with the record-store migration-owner credential from its secret store; or a protected-environment CI job that obtains a one-job credential through the code host's short-lived identity token, with a network path to the store opened for that job only. For production, the credential is obtainable only after the founder's approval | NFR7.7; cicd-pipeline.md, section 3 |
| Secret store | Per-environment secrets with per-identity read access | NFR7.7 |
| Logs, alerts and an outside absence check | A logging service with 30 days of application logs, absence alerts over 5 minutes, counts, ratios and percentiles; an alerting service delivering pages within 5 minutes; both on terms with a no-training term in the founder's region | NFR18.1 to NFR18.3, NFR10.1, NFR19.1 |
| Usage reporting off | `NEXT_TELEMETRY_DISABLED=1` set on every host of the app and the worker | NFR21.1 |
| Region | Everything in the one region the founder decides | NFR9.1 |

A host that cannot provide the record store row, the long-lived worker row or the migration step row cannot run this unit as designed. A session store that cannot provide the CN-FI12 row cannot hold this unit's token.

## Changes to earlier designs (for the approver)

| Change | Detail | Handled by |
|---|---|---|
| The clock offset moves from a database setting to the owner-only table `record_clock` | Any login could set the database setting for its own session and defeat the time bounds (R-13). The table is written only by the migration owner's login, read only by the functions, reported on every deletion run and paged when non-zero in a hosted environment. The tests that move it run one after another | Q3 A. Note for the NFR Design approval (security design, section 2) |
| The record store's administrative identity is the migration owner's login, a member of `hbc_rec_owner` | The owner role cannot sign in. Seeding the Insurance Check total after a store loss (`set_insurance_total`) runs as a one-off task through the migration step, never from the builder's machine | R-13, R-10. Note for the NFR Design approval (reliability design, section 6) |
| Connection limits raised | Writer 30, reader 10, total reader 1, deletion 4, from the pool sums (R-16) | Q3 A. Note for the NFR Design approval (security design, section 2) |
| A fifth record-store role, the owner, made explicit | Four function roles plus the object owner; the migration owner's login is a member of the owner | Matches the rules-access pattern |
| Its own server, not only its own logical database | Backups, restore history and logging are server-wide on most products (Q1 A) | Note for the NFR Design approval (TS-1 in NFR Requirements says "own logical database") |
| Web-app credential pairing | Revisited here, as security design section 2 asked. The internal route stays in the same app for now, because the reader returns only what the staff view shows. It is reviewed again if hosting gives the internal tools their own deployment | Accepted. Note for the NFR Design approval |

## Assumptions & Open Questions

- Which products meet this checklist is decided with the hosting decision; none is assumed. A free or lowest tier is expected to cover the pilot. [assumption]
- The existing migration runner (`scripts/rules-access/migrate.ts`) can be pointed at a second directory and a second database, or a small runner is added for `migrations/records/`. This is decided in the Code Generation plan. [assumption]
- The row size of about 300 to 400 bytes, and so the 13 to 15 GB planning figure, are estimates. The store-size gauge replaces them after the pilot (review-02 R-19).
- The session store's product is session-privacy's decision. Until it is chosen, the shipped in-memory store meets CN-FI12 inside one process only.

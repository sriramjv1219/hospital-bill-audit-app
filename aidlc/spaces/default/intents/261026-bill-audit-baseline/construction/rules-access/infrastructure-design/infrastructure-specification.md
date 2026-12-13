# Infrastructure Specification — rules-access (U9)

Hosting and data residency are not decided (OQ1, OQ2), and nothing is deployed until they are. So this specification names the kind of each resource and the properties the chosen host must provide, rather than products. Concrete services are picked, and the infrastructure is described in code, once hosting is decided. Free or lowest tiers are preferred throughout.

## Sources

- What has to run and be protected: `construction/rules-access/nfr-design/` (security, performance, scalability, reliability and observability designs, and `logical-components.md`).
- Requirements: `construction/rules-access/nfr-requirements/` (NFR1.1 to NFR21.1, TS-1 to TS-11).
- Behaviour: `construction/rules-access/functional-design/functional-spec.md`; the component catalogue `inception/domain-design/components.md`; the interfaces and time limits in `inception/contract-design/contract-summary.md`.
- Team practice on environments, releases and secrets: `aidlc/spaces/default/memory/team.md`.
- Answers Q1 to Q3 and the decisions applied directly: `infrastructure-design-questions.md` in this folder.

## Deployment

| Facet | Choice | Rationale |
|---|---|---|
| Compute model | The internal routes run in the Next.js app; the pin cache, warm-up, retention job and audit relay run in one long-lived worker process built from the same codebase; the builder's commands run on the builder's own machine | Pins happen only in the long-lived worker so the cache and the store-down fallback work (NFR3.1); the app may use short-lived instances (D-UG3) |
| Process count | One worker at launch, one app deployment; more workers can be added with no design change | NFR14.1, NFR14.4; scalability design |
| Networking | The store accepts connections only from the app and the worker over TLS, with no public address where the host allows it; the builder's machine reaches it by the host's allow-listed or tunnelled route; the identity provider and logging service are reached over outbound TLS | Least exposure (security design 7) |
| Ingress | Internal routes served over TLS 1.2 or later behind the host's own request limiting where offered; the client address is read from the one forwarding header the host sets itself | NFR7.1, NFR7.11 |
| Storage | One relational, PostgreSQL-compatible store for the library, changes, accounts, sessions, access log, outbox and counters; no file storage and nothing on the worker's disk | TS-1; Q2 A of NFR Design (nothing kept on disk) |
| Environments | Local development and automatic-check runs (throwaway database, synthetic data); staging (own store, own identity-provider application, synthetic library data only); production (own store, own provider application, own secrets) | `team.md`; Q3 A; NFR9.1 |
| Region | One region decided by the founder for store, worker, app, logging service and backups; the store in the same region as the worker | NFR9.1; NFR1.1 assumes 20 ms |
| Infrastructure as code | Everything is described in code in the repository once the host is chosen, checked by the automatic checks, with no console changes in production; the tool is the host's own or an open-source one with a free plan, named in the hosting decision | Repeatable environments; free-tools preference |
| Resource sizing | Worker: memory for 8 cached snapshots, capped at 256 MB for the cache, plus the process itself (about 512 MB in all); store: a small tier, about 100 MB of data at launch and room to 1 GB; app: the smallest tier | NFR14.2; scalability design |
| Schema changes | Numbered SQL migrations applied by one deployment step under the migration-owner role; the step runs inside the host as its release command, or from CI with a short-lived token in the protected environment, with the network path to the store opened for that step only (cicd-pipeline.md section 3) | Q1 A; keeps the store private and CI free of long-lived credentials |
| Region failover | None: one region, backups and a tested restore instead | NFR3.3 (RPO 24 h, RTO 4 h); cost |

## Infrastructure Services

| Service | Role | Configuration | Notes |
|---|---|---|---|
| Library store | Database | PostgreSQL-compatible, a supported major version of at least 15 (the automatic checks use the same major version, pinned by digest); encryption at rest; TLS required; five roles (app, worker, retention, set-up and the migration owner) with separate credentials, where the retention role is the owner of one function and has no login; statement timeout 5 s, lock timeout 30 s and idle-in-transaction timeout 120 s; the library lock is a session-level advisory lock, so the approval path needs a direct or session-pooled connection (not transaction pooling); unique keys on account subject, library version number and change ID; an insert-only rule and a trigger for closed records (security design 8); an index on item key, start day and revision; a daily backup kept 30 days | One database holds all tables; whether the access log is a separate database is decided with the product (logical-components) |
| Identity provider | External sign-in | OpenID Connect; mandatory second factor; returns `amr` and `auth_time`; allows `prompt=login` and `max_age`; free plan for 5 staff; separate application per environment | Product chosen in the hosting decision and only after verification (TS-2) |
| Secret store | Secrets | Holds, per environment: the provider client secret, the login-cookie HMAC key and one store credential per role that can log in (app, worker, set-up, migration owner) | Read access for the app and worker identities; the migration-owner credential is readable only by the migration step (inside the host, or by that environment's protected deployment identity); the set-up credential is held only on the builder's machine (security design 7) |
| Worker scheduler | Scheduled jobs | The worker runs the retention job (daily), the audit relay (every 60 seconds, the shortest interval `ScheduledJob` allows; CN-1, CN-15), the gauge job (every 5 minutes, emitting `library.gauges`) and the heartbeat (every 60 seconds, emitting `worker.heartbeat`) through the contracts unit's `ScheduledJob` interface; no separate scheduler service | One process; runs of one job never overlap (contracts BR6.2); a missing heartbeat pages (monitoring-design) |
| Logging service | Logs and audit copy | Receives allow-listed application events at info level and above (30 days, so the success events behind the SLIs are kept) and the `accesslog.entry` audit stream (180 days) over TLS; supports alert rules, absent-data alerts, counts, ratios and 95th percentiles over 15-minute, 1-hour, 30-day and calendar-month windows; data-processing terms with a no-training term and processing in the founder's region | Product chosen with hosting; the audit stream is a separate stream or index |
| External probe | Uptime checks | Calls the health route every minute and the sign-in start route every 15 minutes from outside the host; alerts after two failures in a row | Free tier preferred; may be part of the logging or alerting product |
| Dashboard | One health dashboard | Shows the metrics in monitoring-design from the logging service's queries | Free tier preferred; may be part of the logging product |
| Alerting | Notifications | Delivers page-level alerts to the builder within 5 minutes and ticket-level ones to a list; a phone push for pages; it receives staff IDs and labels only, under data-processing terms with a no-training term and in the founder's region | Product chosen with hosting; free tier preferred |
| Backup | Store backups | The store's own daily backup, 30 days; the launch import files and an exported snapshot kept in the founder's own storage | NFR3.3; restore test before launch and quarterly |
| Host request limiting | First line of rate limiting | The host's own request limiting in front of the app, where offered | Q1 A of NFR Design; the store counter remains as the backstop |
| Cache | Not provisioned | The cache is in the worker's memory only | TS-5 |
| Queue, search, CDN | Not provisioned | None needed: pins read the store, and no unit queues work for this one | Cost |

## Shared Infrastructure

| Shared Resource | Owner Unit | Consumer Units | Access Boundary |
|---|---|---|---|
| Library store (library tables) | rules-access | case-processing, findings-report and test-set-quality (through C13 only); accuracy-runner (through the exported snapshot file, never the store) | Only rules-access's own code touches the tables; other units call C13; the worker role is read-only on the library |
| Access log and outbox | rules-access | test-set-quality (appends through `authorize`) | Append-only for every role except the retention role's one delete; no other unit reads it except ops through the tools |
| Secret store | Platform | rules-access, bill-analysis (identifier keys), others | Per-unit secret names and per-role access; rules-access reads only its own secrets |
| Worker process | case-processing | rules-access (cache, warm-up, retention job, audit relay), feedback-insights and session-privacy (their jobs) | Jobs are registered through `ScheduledJob`; each job has its own store role |
| Logging and alerting services | Platform | every unit | Allow-listed fields only; rules-access's audit stream is a separate stream with its own retention |
| Identity provider | rules-access | internal-ui (through the sign-in routes), test-set-quality (through `authorize`) | Staff only; no family data; separate application per environment |

## What rules-access needs from the chosen host (hosting checklist, checked when hosting is chosen)

| Need | Requirement on hosting (OQ2) | Requirements |
|---|---|---|
| Long-lived worker | A process that stays up between runs and restarts within 60 seconds of failing, with at least 512 MB | NFR3.1, NFR14.2 |
| Store | PostgreSQL-compatible (major version 15 or later) with transactions, session-level advisory locks over a direct or session-pooled connection, multiple roles with separate credentials, functions owned by a role without login, triggers, settable statement, lock and idle-in-transaction timeouts, encryption at rest, TLS, daily backups kept 30 days, a free or lowest tier, in the founder's region | NFR7.1, NFR3.3, NFR9.1, NFR3.4 |
| Request limiting and client address | A request limiter in front of the app, and one forwarding header that the host sets itself and clients cannot forge, named by `STAFF_CLIENT_ADDRESS_HEADER`; the connection address is never used (NFR7.11, CN-16) | NFR7.11 |
| Request size | A request body limit of at least 4,000,000 bytes for the screen import (D-CD16 notes a 4.5 MB limit on the working-assumption host) | NFR7.7 |
| Secret store | Per-environment secrets with per-identity read access | NFR7.10 |
| Logs and alerts | A logging service keeping 30 days of application logs at info level and above and a 180-day audit stream, with absent-data alerts, counts, ratios, 95th percentiles and 30-day and calendar-month windows; an alerting service with delivery within 5 minutes; both under data-processing terms with a no-training term and in the founder's region | NFR18.1, NFR18.2, NFR7.8, NFR19.1, NFR9.1 |
| Probe and dashboard | An external probe running every minute (and every 15 minutes for the sign-in start route) with an alert on two failures, and a dashboard over the logging service's queries | NFR3.2, NFR18.1, NFR18.3 |
| Migration step | Either a release or pre-start command run by the host inside its private network with the migration-owner credential from its secret store, or a protected-environment CI job that obtains a one-job credential through the code host's short-lived identity token and a network path to the store opened for that job only; for production, the credential is obtainable only after the founder's approval | NFR7.8, NFR7.10 (cicd-pipeline section 3) |
| Identity provider | A free plan with a mandatory second factor, `amr`, `auth_time`, `prompt=login`, `max_age`, per-environment applications, data-processing terms with a no-training term | NFR7.2, NFR19.1 |
| Scheduled jobs | The worker's own scheduler is enough; no host scheduler is needed | NFR7.8 |
| Region | Everything in the one region the founder decides | NFR9.1 |

A host that cannot provide the store row, the long-lived worker row, the identity-provider row or the migration-step row cannot run this unit as designed.

## Assumptions & Open Questions

- Which products meet this checklist is decided with the hosting decision; none is assumed. Free or lowest tiers are expected to cover the launch library and five staff. [assumption]
- The 512 MB worker figure is an estimate (256 MB cache plus the process); the timing and memory tests of NFR1.1 and NFR14.2 confirm it.
- The access log may share a database with the library; if hosting puts it in a separate one, only the connection settings change.

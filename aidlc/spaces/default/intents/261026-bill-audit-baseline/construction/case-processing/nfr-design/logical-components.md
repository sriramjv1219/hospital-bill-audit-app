# Logical Components — case-processing (U5)

This file lists the logical parts of case-processing, where each one runs, what it shares, and what fails with it. It bridges the NFR design files and Infrastructure Design. Nothing here depends on a particular host; the host, the store product and the alerting service are chosen with hosting (OQ2).

## Sources

- The requirements: `construction/case-processing/nfr-requirements/` (all seven files) and their check, `reviews/review-02.md` there.
- The design: `construction/case-processing/functional-design/functional-spec.md` (W1 to W12), `rules.md`, `entities.md`.
- The answers Q1 to Q4 and the points applied directly: `nfr-design-questions.md` in this folder.
- The contracts: `contracts/server/jobs/scheduledJobs.ts`, `jobDriver.ts`, `contracts/server/store/guardedSessionStore.ts`, `contracts/server/log/`.

## 1. Components

| Component | Runs in | Does | Holds | NFRs |
|---|---|---|---|---|
| ProcessingOperations | App process; worker process (when another unit's job calls it) | `startJob`, `retryJob`, `progress`, `isPreparing`, `cancel`, `deleteSessionData`; every write one transaction checked against `revision` and the closed-session marker | Nothing between calls | NFR1.4, NFR3.8, NFR7.6, NFR8.2 |
| ProcessingRoutes | App process (route handlers built with family-ui) | `POST /processing`, `POST /processing/retry`, `GET /progress`: session, Origin, `no-store`, the rate count | Nothing | NFR7.3, NFR7.4 |
| Claimer | Worker | Claims the oldest queued job when a slot is free (every 5 s and when a slot frees), with `FOR UPDATE SKIP LOCKED` | Free slot count | NFR1.2, NFR1.3, NFR14.2, NFR14.3 |
| JobExecutor (one per slot, 2 per worker) | Worker | Runs a job's steps in order with the time limits and stop points; ends the job and queues or cancels the held follow-up in one transaction | The run's check outcomes, in memory, for one run | NFR1.5, NFR3.7, NFR8.5 |
| ReaderScheduler | Worker | Hands pages of the reading jobs to bill-analysis's six readers, earliest-started job first (Q2 A); starts a job's read budget when it becomes the earliest reading job on the worker (performance-design section 3) | Page queues per reading job (IDs only) | NFR1.6 |
| ReleaseCoordinator | Worker | Mark, record, release, end, in that order (security-design section 5) | Nothing | NFR8.3, NFR8.4, NFR3.4 |
| LeaseKeeper | Worker | Renews each running job's lease every 15 s (45 s lease, Q3 A) | Lease tokens of its own jobs | NFR3.3 |
| LeaseChecker | Worker | Every 30 s, one check at a time: takes over with a fresh 45 s lease; expired leases, the release-marker path, resume or `INTERRUPTED`, recovery of stranded held jobs | Nothing | NFR3.3, NFR3.4, NFR3.8 |
| ScheduledJobScheduler | Worker | Every 60 s through the non-awaiting driver (CN-49): takes each due job's run lock in `ScheduledJobRun` (Q4 A), runs it, renews the lock every 15 s, clears it; the missed-run check reads the stored last start | Nothing beyond the run in progress | NFR3.11, NFR14.3 |
| Heartbeat and Gauges | Worker | Heartbeat row every 30 s; gauges every 60 s | Nothing | NFR18.1, NFR18.3 |
| DrainController | Worker | On the stop signal: stops claims and new scheduled runs, keeps leases, heartbeat, gauges and the lease check, exits after the drain | The drain deadline | NFR3.5 |
| ProcessingStore | Record store (this unit's schema) | `ProcessingJob`, `SessionProcessing`, `ProcessingRateCount`, `ProcessingClosedSession`, `ScheduledJobRun`, `WorkerHeartbeat`, behind two roles | Session processing records until session end; markers for 24 hours | NFR7.1, NFR7.2, NFR14.5 |

## 2. Shared resources

| Resource | Shared with | How sharing is bounded |
|---|---|---|
| The record store | Every unit (each in its own schema and roles) | Two small pools in the worker: job role up to 6 connections, operations role up to 4 (performance-design section 4); the app's pools are sized in Infrastructure Design |
| The reader pool (six processes per worker) | The worker's two job slots | ReaderScheduler, earliest-started job first (Q2 A) |
| The worker process | Every unit's scheduled jobs | The non-awaiting driver and the run lock; a slow job never holds back processing |
| The log and alert service | Every unit | Counts, codes and times only |

## 3. Failure domains and blast radius

| Failure | What it affects | What happens | NFR |
|---|---|---|---|
| One worker stops | Its running jobs and scheduled runs | Leases run out; jobs resume within about 75 s on any worker; the run lock passes on within 2 minutes; worker-missing page within about 4.5 minutes | NFR3.2, NFR3.3, NFR3.11 |
| Every worker stops | All processing and every scheduled job | Restart within 60 s; "no worker" page after 3 minutes; progress keeps answering from the store | NFR3.2, NFR18.3 |
| The record store is slow or down | Every operation and job | `STORE_UNAVAILABLE` after 5 s and 3 retries; running jobs stop at their next check point and resume later; lease renewal survives one missed or slow renewal | NFR3.9 |
| The record store is lost | Every in-progress session | An empty schema within 2 hours; families start again | NFR3.10 |
| A called unit fails or is slow | That one step of that one job | Step failed with Retry; step limits stop a slow call; nothing else is affected | NFR1.5, NFR3.7 |
| The reader pool fails | Reading for jobs on that worker | Pages recorded failed; bill-analysis restarts its readers within 60 s | NFR3.7 |
| A deploy | Running jobs on the old worker | Overlap: the new worker claims while the old one drains; nothing fails | NFR3.5 |

## 4. Isolation strategy

- The app process never runs a step (NFR7.7); only the worker does. The app holds only the operations role.
- The job role cannot delete, insert a job, or write `stopRequested` (security-design section 1).
- A worker write applies only with the current lease token and while the session's records exist (NFR7.6); a session's deletion writes a closed-session marker that every later operations-role write checks (security-design section 3).
- Sessions never lock each other: each session's changes are one transaction on its own `SessionProcessing` row (NFR14.6).

## 5. For Infrastructure Design

- An always-on host for the worker that restarts it within 60 s, can overlap a deploy (two workers for a short time), and gives at least 60 s of grace on a stop signal (NFR3.2, NFR3.5). It must run bill-analysis's reader pool.
- No inbound port on the worker except the host's health check; secrets from the platform's secret store; swap off or encrypted; core dumps off (NFR7.9, NFR7.10).
- `NEXT_TELEMETRY_DISABLED=1` on the worker host and its build, as on every other host; no library used by the worker sends usage data (NFR21.1).
- Two database roles for this schema, with column grants as in security-design section 1; TLS on every connection; the schema excluded from backups.
- A log and alert service that can evaluate absence, percentile and count rules and page the builder (observability-design). If its free plan cannot, the paid need is stated then.
- Paid needs: two always-on workers at 10x (already recorded by bill-analysis); possibly the alerting plan.

## Assumptions & Open Questions

- bill-analysis's reader pool lets the caller choose the order of pages (Q2 A). If it takes pages first-come, ReaderScheduler hands it one page per free reader in the chosen order, which gives the same result. [assumption]
- The store product, the worker host and the alerting service are chosen with hosting (OQ2). [assumption]

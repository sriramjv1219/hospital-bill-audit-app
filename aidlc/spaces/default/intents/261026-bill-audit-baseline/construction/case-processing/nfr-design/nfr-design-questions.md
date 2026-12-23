# NFR Design Questions — case-processing (U5)

NFR Design turns the unit's requirements (`construction/case-processing/nfr-requirements/`, NFR1.1 to NFR21.1) into patterns and logical components. The requirements, the functional design and the tech-stack decisions (TS-1 to TS-9) already settle most of it. This file asks only what is still a real choice. It also lists the open points carried from the NFR Requirements check (`nfr-requirements/reviews/review-02.md`, terminal NOT-READY).

## Already settled (not asked again)

- Records live in a PostgreSQL-compatible store, in this unit's own schema with an operations role and a job role, with no backups (TS-1, NFR7.2, NFR3.10). The queue is a table claimed with `FOR UPDATE SKIP LOCKED`; each session change is one transaction checked against `SessionProcessing.revision` (TS-2, BR2.8).
- Two jobs at once per worker; two workers at 10x, one at pilot volume, the second added at one third of the 10x load (Q2 A, NFR14.2). The worker shares bill-analysis's pool of six reader processes.
- Queue wait target 30 s at the 90th percentile; queue-age alert at 60 s (Q3 A).
- Deploys overlap; a draining worker keeps its leases, gauges and lease check for up to 5 minutes; 60 s without overlap (Q4 A, NFR3.5).
- The lease check runs every 30 s on its own timer; the lease is at most 60 s and renewed at least three times per lease (NFR3.3).
- Scheduled jobs take a store-held run lock through a contracts interface (NFR3.11, TS-4).
- Originals are released in the order mark, record, release, end (NFR8.3).
- Alerts and events as in `observability-requirements.md`; the builder is paged and the founder gets a weekly summary.
- Free tools are preferred. Where only a paid option exists, that is said. The AWS knowledge files in this stage's context are used only for their general pillars (security, reliability, cost), because hosting is not decided. No design here depends on AWS.

## Open points from the NFR Requirements check

The requirement files are frozen after their check, so these eight points are settled in this design or carried on. Q1 asks how to handle the seven with one sensible fix; R-05 is a real choice and is Q2.

- **R-15 (Major), the release marker is never cleared.** Fix: the marker and the recorded end apply only while the read step is open. The write that ends the read step (`done`, with `originalsReleased`) clears the marker in the same statement. When the lease check finds the marker set, it finishes the release, applies the recorded end and then, if that end does not end the job (a completed read), carries on with BR5.2: resume from the first step not done, count the resume, end `INTERRUPTED` on the second loss. A fault test kills the worker during checks.
- **R-16 (Major), this unit's own late writes.** Fix: `deleteSessionData` first writes a closed-session marker (`ProcessingClosedSession`: session ID and time, kept 24 hours, the `GuardedSessionStore` pattern of CN-35) and then deletes. Every operations-role insert or update (`startJob`, `retryJob`, the merge, the rate count) checks in the same statement that no marker exists for the session. A two-process test runs `startJob` (held inside `pagesToProcess`) against deletion.
- **R-17, role matrix and rate count.** Fix: the matrix lists every column each role writes, including the held job's `fromStep` and `onlyFileIds` at job end (BR2.9), `failedPages`, `runPurpose`, `ruleLibraryVersion` and `failureCode`. The rate count is taken at the route boundary of the three routes only, not inside `startJob`, so the line-fix and upload routes do not count. CN-CP4 adds 429 `RATE_LIMITED` to the documented answers of the three routes.
- **R-18, missed scheduled runs.** Fix: the missed-run check reads the last start time from `ScheduledJobRun`, not from the runner's memory; tested with two workers and across a restart.
- **R-19, worker-missing timing.** Fix: each worker writes its heartbeat every 30 s; a worker counts as live when its heartbeat is under 90 s old; the alert fires after 3 minutes below the configured count. A dead worker is paged within about 4.5 minutes; the test allows 5.
- **R-20, the approval list.** Fix: the design's approval list says which confirmed points the revision replaced: this unit's own rate limits replace the "300 a minute family limit" point, and the operations and job roles replace the "app role never writes a step" wording.
- **R-21, session milestones.** Fix: `job.first-look` and `job.report-ready` are sent once per session, the first time each ready time is set (a later full run does not send them again). Both use system time: from the first `startJob`, minus the time when the session had no job queued, running or held, so the family's wait before Retry is not counted. `job.claimed` measures queue wait from the job's latest entry to the queue (a resume or a release sets that time), not from its first `queuedAt`.

## Q1. How to handle the seven points with one sensible fix (R-15 to R-21)

A. (Recommended) Apply the seven fixes above in this design, list each in the design files with its review ID, and list R-20's replacements for the approval step. Reason: each is a small, clear correction that the reviewer said needs only a text change, and settling them here keeps them from reaching code unfixed.
B. Apply R-15 and R-16 (the Major ones) here, and carry the five Minor points to Code Generation.
C. Carry all seven to Code Generation.
X. Other (please specify)

[Answer]: A

## Q2. How jobs on one worker share its six readers (carried point R-05, Major)

The admission rule in the requirements (performance NFR1.6) does not work as written: it refuses its own mixed test, measures every job's budget "from now", and a job that does not fit blocks the queue. The goal it must meet stays: no read step loses pages for lack of time because another job shares its readers, and arrival order holds (BR2.4).

A. (Recommended) **Earlier job first, and the budget starts with the first reader.** Jobs are claimed in arrival order as today, with no admission rule. Inside a worker, readers take pages from the earliest-started reading job first; a later job only gets readers the earlier one does not need, so it can never slow the earlier job down. A job's read budget starts when its first page gets a reader, not when its step starts, so a job waiting behind a large bill loses no page. The page count comes from `pagesToProcess` when the read step starts, so no count is stored at queue time. Waiting for readers shows as a longer first look, which the timing test and the first-look alerts measure; two large bills on one worker at once are rare. The worst case, two 60-page photographed bills on one worker, makes the second wait about 7.5 minutes for readers, so it can reach the 15-minute job limit and time out with Retry offered; that case is listed for the approval step, because the read limit now counts from the first reader rather than from the step's start. Reason: the simplest rule that loses no page, keeps arrival order and never blocks the queue.
B. **Keep an admission rule, corrected.** Readers serve the earlier job first; a worker claims a read job only if, after the earlier jobs' remaining pages, the new job still finishes within its own budget; otherwise the job stays first in the queue for another worker. Arrival order holds, but at pilot volume (one worker) a large bill can hold every job behind it, including follow-ups that read nothing, for several minutes.
C. **One reading job per worker.** A worker's second slot takes only jobs that start from the bill model or checks. Simple, but a read job queued behind another read job waits for a whole read step even when the readers are mostly free.
X. Other (please specify)

[Answer]: A

## Q3. The lease length and renewal

The requirements allow a lease of at most 60 s, renewed at least three times per lease, with the lease check every 30 s (NFR3.3). A store call may take up to about 16 s with its retries (5 s, plus 100, 200 and 400 ms backoffs, three times), so a renewal can be late without the worker being dead.

A. (Recommended) **45 s lease, renewed every 15 s.** Two renewals in a row can fail before the lease runs out, which covers one slow store call with its retries. A stopped worker's job is resumed within about 75 s (45 s plus one 30 s check). Reason: it tolerates a slow store without false resumes and stays well inside the 90 s requirement.
B. **60 s lease, renewed every 20 s.** Tolerates a longer store outage, but a resume can take up to 90 s, the edge of the requirement.
C. **30 s lease, renewed every 10 s.** Fastest resume (about 60 s), but one slow store call with retries can lose a living worker's lease and use up the job's one resume.
X. Other (please specify)

[Answer]: A

## Q4. How the scheduled-job run lock is held

Each scheduled job run takes a lock so one job never runs on two workers at once (NFR3.11). The last start time is kept in the store either way, for the interval and the missed-run check (R-18).

A. (Recommended) **A row lease in `ScheduledJobRun`.** A worker takes the lock with one conditional update (free, or its lease has run out), renews it every 15 s while the run lasts, and clears it at the end. Works on any PostgreSQL-compatible product, including those reached through a connection pooler that shares connections between clients. Reason: it does not depend on how connections are pooled, which is not known until hosting is chosen.
B. **PostgreSQL advisory locks** (`pg_try_advisory_lock`), held on one connection for the run, plus the table for the last start. The lock is released at once if the worker dies, but it breaks behind a pooler that shares connections, and it ties one connection to every long run.
X. Other (please specify)

[Answer]: A

## Applied directly (one sensible resolution each, listed in the design files)

- **Worker structure.** One Node process with these logical parts: Claimer, JobExecutor (one per slot), LeaseKeeper, LeaseChecker, ReleaseCoordinator, ScheduledJobScheduler with the run lock, Heartbeat and Gauges, and DrainController. They share one connection pool per role.
- **Connection pools.** The worker has two small pools: job role up to 6 connections, operations role up to 4. The app's operations-role pool is shared with the rest of the app's per-unit pools as Infrastructure Design sizes them.
- **Timers.** Claimer looks for work every 5 s and at once when a slot frees; LeaseChecker every 30 s; Heartbeat and Gauges every 30 s and 60 s; ScheduledJobScheduler every 60 s (CN-49).
- **Step time limits** are enforced with an abort signal passed into each called unit's operation, and a late answer is dropped (NFR1.5).

## Assumptions & Open Questions

- The reader pool of bill-analysis can serve pages in an order chosen by the caller (earliest job first, Q2 A). If its pool takes pages first-come, this unit queues pages per job and hands them to the pool in that order. [assumption]
- The store product, the worker host and the alerting service are chosen with hosting (OQ2). [assumption]

## Summary of answers

- **Q1, the seven carried points (A).** Applied in this design, each listed with its review ID:
  - R-15: the release marker and recorded end apply only while the read step is open; the read step's end clears them; a lease check that finds the marker set finishes the release, applies the recorded end, and for a completed read carries on with BR5.2 (resume from the first step not done, count the resume, `INTERRUPTED` on the second loss).
  - R-16: `deleteSessionData` writes a closed-session marker (`ProcessingClosedSession`, kept 24 hours) before deleting; every operations-role insert or update checks it in the same statement; a two-process test against deletion.
  - R-17: the role matrix lists every column each role writes; the rate count sits at the three routes' boundary only; CN-CP4 adds 429 `RATE_LIMITED`.
  - R-18: the missed-run check reads the last start from `ScheduledJobRun`.
  - R-19: heartbeat every 30 s, live when under 90 s old, alert after 3 minutes below the configured count (about 4.5 minutes in all; the test allows 5).
  - R-20: the approval list says which confirmed points the revision replaced.
  - R-21: `job.first-look` and `job.report-ready` once per session, in system time; `job.claimed` measures from the job's latest entry to the queue.
- **Q2, sharing readers (A).** Jobs are claimed in arrival order with no admission rule. Readers take pages from the earliest-started reading job first. A job's read budget starts when its first page gets a reader. The page count comes from `pagesToProcess` at the start of the read step. The worst case (two 60-page photographed bills on one worker) can reach the 15-minute job limit; this and the changed start of the read limit are listed for the approval step.
- **Q3, lease (A).** 45 s lease, renewed every 15 s; a stopped worker's job is resumed within about 75 s.
- **Q4, scheduled-job lock (A).** A row lease in `ScheduledJobRun`, taken by one conditional update, renewed every 15 s during the run, cleared at the end.
- **Applied directly:** the points listed under "Applied directly" above.

## Consolidated Summary Confirmation

Does this all look correct before I generate the artifact?

- Looks correct
- Request changes

[Answer]: Looks correct

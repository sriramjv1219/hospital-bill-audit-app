# Scalability Design — case-processing (U5)

This file designs how case-processing grows from pilot volume to ten times that (`nfr-requirements/scalability-requirements.md`, NFR14.1 to NFR14.6). Growth is by adding workers, which share nothing but the record store.

## Sources

- Requirements: `construction/case-processing/nfr-requirements/scalability-requirements.md` (load model, the Erlang C table, NFR14.1 to NFR14.6).
- Design: `construction/case-processing/functional-design/rules.md` (BR2.4, BR2.5, BR2.8, BR6.2, BR9.1).
- This design's other files: `performance-design.md` (claiming, reader sharing), `reliability-design.md` (leases, run lock).
- Answers Q2 to Q4: `nfr-design-questions.md` in this folder.

## 1. Capacity per worker (NFR14.1, NFR14.2)

| Setting | Value | Where it is set |
|---|---|---|
| Job slots (`maxConcurrentJobs`) | 2 | contracts configuration module, checked at start-up (at least 1) |
| Readers | 6, shared by the two slots, earliest job first | bill-analysis reader pool; performance-design section 3 |
| Configured worker count | 1 at pilot, 2 at 10x | configuration; used by the worker-missing alert |

The busy-hour load at 10x is about 55 first runs, 110 follow-ups and 830 pages, about 2 jobs running at once on average. Two workers give 4 slots and 12 readers, so the 10x load test runs with two workers. One worker meets the 30 s queue target up to about one third of the 10x load (6% of jobs waiting more than 30 s, against the 10% allowed); at one half it does not (15%).

**When to add the second worker.** The builder adds it when the queue-age alert fires (oldest queued job older than 60 s), or before monthly checks reach about 3,300, whichever comes first. The monthly count comes from the `job.first-look` events on the dashboard (observability-design section 5). Adding a worker is a configuration change: start a second process and raise the configured worker count.

## 2. Scaling out with no code change (NFR14.3)

| Shared thing | How two or more workers stay correct |
|---|---|
| The processing queue | The claim takes the oldest queued row with `FOR UPDATE SKIP LOCKED` (performance-design section 2), so each job is claimed once and workers never wait on each other |
| A running job | Lease-token fencing: only the holder's writes apply (security-design section 4) |
| Scheduled jobs | The `ScheduledJobRun` row lease: one conditional update takes a free or expired lock (Q4 A, reliability-design section 6), so one job runs on one worker at a time |
| Worker liveness | One `WorkerHeartbeat` row per worker (observability-design section 3) |

Workers keep nothing between jobs that another worker needs. A worker's slot count bounds its own claims: the Claimer claims only while a slot is free.

## 3. Stress (NFR14.4)

With 20 jobs queued at once on two workers, four run and sixteen wait in arrival order. The queue-age alert fires once the oldest has waited 60 s. Each job's 15-minute running limit counts from its `startedAt`, set on its first claim, so waiting in the queue never uses it up. Progress marks a job `tooLong` as BR6.2 says. After the run, a check confirms every job is in a final state and no held job is left behind.

The stress test uses typical synthetic bills (about 15 pages). The reader-sharing worst case of two 60-page photographed bills on one worker (performance-design section 3) is covered by its own test, not by the stress test.

## 4. Records stay small (NFR14.5)

| Table | Rows | Size | Removed |
|---|---|---|---|
| `ProcessingJob` | a few per session | a few kilobytes each (`steps` is a short list) | with the session (`deleteSessionData`) |
| `SessionProcessing` | one per session | under 1 KB | with the session |
| `ProcessingRateCount` | at most two per session (one per route group); a new window resets the row in place | tiny | with the session |
| `ProcessingClosedSession` | one per ended session | tiny | after 24 hours |
| `ScheduledJobRun` | one per registered scheduled job | tiny | never (fixed size) |
| `WorkerHeartbeat` | one per worker | tiny | a worker's row is removed at clean exit; a stale row is ignored after 90 s and removed after a day |

At 10x, about 330 sessions a day leave about 330 closed-session markers at any time. The schema stays under a few megabytes. The store-size check runs after the load test and again after every session has ended.

## 5. Sessions never wait for each other (NFR14.6)

Each change to a session's jobs is one transaction that reads `SessionProcessing.revision`, decides, writes, and raises `revision` with `WHERE revision = $read` (BR2.8). Two changes to the same session race on one row; the loser re-decides, at most 3 times, then answers `STORE_UNAVAILABLE`. Changes to different sessions touch different rows and never wait for each other. The claim and the lease check lock only the job row they change (`SKIP LOCKED`, `FOR UPDATE` on one row).

Test: 50 sessions each sending 10 changes at once; fewer than 1% of steps need a second try and none exhausts its 3.

## 6. Tests

- Load test at the NFR14.1 rate with two workers, synthetic bills (NFR14.1).
- One worker at one third of the 10x load meets NFR1.2 (NFR14.2).
- Three workers and 30 jobs queued at once: each runs once, in queue order, no worker over `maxConcurrentJobs`; two workers and the scheduled jobs: each runs once per interval, never on both at once (NFR14.3).
- Stress test of section 3 (NFR14.4); store-size check (NFR14.5); concurrency test of section 5 (NFR14.6).

## Additions beyond the confirmed answers (listed for the founder at the approval step)

- The monthly check count for the second-worker trigger is read from the `job.first-look` events (section 1).
- Heartbeat rows are removed at clean exit and after a day when stale (section 4).

## Assumptions & Open Questions

- Busy-hour traffic is about four times the hourly average, as the load model assumes; the dashboard shows the real figure once the pilot runs. [assumption]

# Scalability Requirements — case-processing (U5)

case-processing must carry 10 times pilot volume without missing NFR1 or NFR2 (NFR14). Its own work is small (store writes around each step); what it scales is the number of jobs running at once, which is bounded by the readers on each worker. This file sets that sizing (Q2 A) and the queue behaviour under load.

## Sources

- Inception requirement NFR14: `inception/requirements-analysis/requirements.md`.
- The arrival model: `construction/bill-analysis/nfr-requirements/security-requirements.md` NFR14.1 (about 830 pages an hour) and `construction/findings-report/nfr-requirements/security-requirements.md` NFR14.1 (about 3 report builds per check); the reader pool of six processes per worker: `construction/bill-analysis/nfr-design/logical-components.md`.
- Rules BR2.4, BR2.5, BR2.8 and BR5.1: `construction/case-processing/functional-design/rules.md`.
- Answer Q2: `nfr-requirements-questions.md` in this folder. The design check: `reviews/review-01.md` in this folder.

## Load model

| Figure | Value | How it is derived |
|---|---|---|
| Checks a month at 10x | 10,000 | NFR14 |
| First runs in the busy hour | about 55 | 10,000 / 30 / 24 × 4 |
| Follow-up runs in the busy hour | about 110 | about 2 per check (3 report builds per check, findings-report NFR14.1) |
| Pages in the busy hour | about 830 | 55 × 15 |
| Typical job time | about 1.5 minutes (first run); about 0.3 minutes (follow-up) | performance budget table |
| Jobs running at once, busy-hour average | about 2 | 55 × 1.5 / 60 + 110 × 0.3 / 60 ≈ 1.4 + 0.55 |

## When to add the second worker

With one worker and 2 jobs at once, the chance that a job waits more than 30 s (Erlang C, mean job time about 0.7 minutes over all runs):

| Share of the 10x load | Runs an hour | Load (jobs at once) | Chance of waiting at all | Chance of waiting more than 30 s |
|---|---|---|---|---|
| One third | about 55 | about 0.64 | about 16% | about 6% |
| One half | about 83 | about 0.96 | about 31% | about 15% |

NFR1.2 allows 10% of jobs to wait more than 30 s, so one worker is enough up to about one third of the 10x load (about 3,300 checks a month) and not at one half (review-01 R-10).

## Requirements

| ID | Requirement | Verification | Source |
|---|---|---|---|
| NFR14.1 | **Load.** The unit meets every target in `performance-requirements.md` at the busy-hour load above: about 55 first runs and 110 follow-up runs an hour, about 830 pages, with two workers. | Basic load test at that rate in the test environment, with synthetic bills. | NFR14; Q2 A |
| NFR14.2 | **Jobs per worker (Q2 A).** `maxConcurrentJobs` is 2 to start with, set in configuration (at least 1). The 10x load test runs with two workers: four jobs at once and twelve readers. At pilot volume one worker is enough. The builder adds the second worker when the queue-age alert (observability) fires, or before the load reaches one third of the 10x figure (about 3,300 checks a month), whichever comes first. | Configuration review; the load test of NFR14.1 with two workers; a test with one worker at one third of the load meets NFR1.2. | NFR14; BR2.5; Q2 A; review-01 R-10 |
| NFR14.3 | **Scaling out.** Adding a worker needs no code change. Workers share nothing but the record store. Processing jobs are claimed with a row lock that skips rows another worker holds, so no job is claimed twice (BR2.4). Each scheduled job run is taken through a run lock in the store (reliability NFR3.11), so one scheduled job never runs on two workers at once. | Test with three workers and 30 jobs queued at once: each job runs exactly once, in queue order, and no worker runs more than `maxConcurrentJobs`. Two-worker test: each scheduled job runs once per interval, never on both workers at once. | NFR14; BR2.4; BR2.5; review-01 R-02 |
| NFR14.4 | **Stress.** With 20 jobs queued at once on two workers, jobs wait in arrival order, none is lost, duplicated or stuck, every one ends within its 15-minute running limit, and the queue-age alert fires. Progress shows `tooLong` where BR6.2 says. | Stress test, then a check that every job is in a final state and no held job is left. | NFR14; BR2.4; BR6.2 |
| NFR14.5 | **Records.** One session has a few jobs of a few kilobytes each, deleted at session end, so the schema stays under a few megabytes and does not grow from month to month. Finished jobs are never kept past their session. The scheduled-job and heartbeat tables hold one row per job name and per worker. | Store-size check after the load test, and again after every session has ended: no processing record remains. | NFR14; BR9.1 |
| NFR14.6 | **Sessions never wait for each other's changes.** Each session's job changes are one transaction checked against that session's `revision` (BR2.8), so there is no lock across sessions. Under the NFR14.1 load, fewer than 1% of session steps need a second try, and none exhausts its 3 tries. | Concurrency test: 50 sessions each sending 10 changes at once; count the re-tries. | NFR14; BR2.8 |

## Added beyond the answers (for the approval step)

- NFR14.6 (fewer than 1% second tries) and the one-third trigger for the second worker in NFR14.2.

## Assumptions & Open Questions

- The arrival model of bill-analysis and findings-report holds; the load test is the check. [assumption]
- The worker host can run two always-on workers with the reader at 10x; this is likely a paid need, already recorded by bill-analysis, and is decided with hosting (OQ2). [assumption]

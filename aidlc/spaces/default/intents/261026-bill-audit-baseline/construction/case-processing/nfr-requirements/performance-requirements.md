# Performance Requirements — case-processing (U5)

case-processing owns the clock the family waits on: from the moment the check starts to the first look (NFR1) and the full report (NFR2). The steps' own work belongs to bill-analysis, document-intake and findings-report, which have set their targets. This unit adds the queue wait and the time between steps, and it must keep the total inside the inception targets. The targets below hold at the load of `scalability-requirements.md` NFR14.1 (10 times pilot volume).

## Sources

- Inception requirements NFR1 and NFR2: `inception/requirements-analysis/requirements.md`.
- The contract time-limit table and D-CD15: `inception/contract-design/contract-summary.md`.
- Workflows W1 to W9 and section 7 (step limits): `construction/case-processing/functional-design/functional-spec.md`; rules BR2.4, BR2.5, BR3.2, BR3.7, BR3.8, BR6.2 in `rules.md` there.
- The step targets of the called units: `construction/bill-analysis/nfr-requirements/security-requirements.md` (NFR1.1, NFR1.2, NFR2.1), `construction/findings-report/nfr-requirements/security-requirements.md` (NFR1.1), `construction/document-intake/nfr-requirements/performance-requirements.md` (NFR1.4, NFR2.1).
- Answers Q2 and Q3, and the targets applied directly: `nfr-requirements-questions.md` in this folder. The design check: `reviews/review-01.md` in this folder.

## Clocks

- **First look** is measured from the first `startJob` of the session to `firstLookReadyAt` (document-intake NFR2.1: every file is complete by then).
- **Full report** is measured as **system time** (review-01 R-11): from the first `startJob` to `reportReadyAt`, minus the time when the session had no job queued, running or held, which is the family reading, confirming details or fixing lines. The family's own time is not the system's to meet.
- Urgent cases are not put first in the queue: that part of NFR2 is Phase 1.5 (US11.3).

## The time budget

| Part | Typed or PDF bill | Photographed bill | Owner |
|---|---|---|---|
| Queue wait (90th percentile) | 30 s | 30 s | this unit (NFR1.2) |
| Read step | within 4 min (at most 22 s a page, 6 at a time) | within 8 min (at most 45 s a page) | bill-analysis NFR1.1; this unit runs it (NFR1.6) |
| Bill model and checks | about 15 s | about 15 s | bill-analysis NFR1.2 |
| First-look findings and report | about 5 s | about 5 s | findings-report NFR1.1 |
| Between steps (this unit's own writes) | at most 2 s in total | at most 2 s in total | this unit (NFR1.3) |
| **First look** | **within 5 min** (about 292 s in the worst case) | **within 10 min** | NFR1 |
| A full run after confirmation (from checks) | under 1 min of system time | under 1 min | NFR2.1 |
| **Full report, system time** | **within 15 min** | **within 15 min** | NFR2 |

## Requirements

| ID | Requirement | Verification | Source |
|---|---|---|---|
| NFR1.1 | **End to end.** At the load of scalability NFR14.1, 90% of checks reach the first look within 5 minutes for typed or PDF bills and within 10 minutes for photographed bills, and 90% reach the full report within 15 minutes of system time, counting the follow-up runs the family's confirmations queue. | Timing test of whole jobs on synthetic bills (15 pages typical, 60 pages largest) in the test environment, with the reader, at that load. The test script confirms details after a scripted delay of 2 minutes; that delay is not counted. | NFR1; NFR2; review-01 R-11 |
| NFR1.2 | **Queue wait (Q3 A).** At that load, 90% of jobs start (are claimed by a worker) within 30 seconds of being queued. | The timing test reports queue wait from the `job.claimed` event (observability NFR18.1). | NFR1; NFR2; Q3 A |
| NFR1.3 | **This unit's own time.** The store work around the steps (claiming, starting and ending each step, ending the job and queuing the held follow-up) adds at most 2 s per job at the 95th percentile. A worker with a free slot notices a queued job within 5 s (BR2.5), and at once when one of its own jobs ends. | Timing test with stub steps that return at once: a 5-step job completes within 2 s of store time; a job queued to an idle worker starts within 5 s. | NFR1; BR2.5 |
| NFR1.4 | **Operation response times**, at the server, 95th percentile, at the NFR14.1 load: <br>• `progress` within 200 ms (it is polled every 3 s and calls no other unit); <br>• `isPreparing` and `cancel` within 200 ms; <br>• `startJob` and `retryJob` within 1 s (`startJob` includes `pagesToProcess`, 500 ms); <br>• `deleteSessionData` within 2 s, inside the 10 s owner limit. | Timing tests in the test environment at that load. | NFR1; NFR2; contract time-limit table; applied directly |
| NFR1.5 | **Step limits hold.** No step runs past its limit: read 4 min (8 with photos), bill model 60 s, checks 60 s, findings and report one shared 60 s, the whole job 15 minutes of running time (BR3.7, BR3.8). A late answer from a called unit is ignored. | Tests with delayed stub steps for each limit. | NFR1; NFR2; contract time-limit table |
| NFR1.6 | **Reading never overruns its budget because readers are shared (Q2 A; review-01 R-05).** A job reads up to 6 pages at once (D-CD15), and the jobs running on one worker share its six reader processes, so a worker never has more than six pages in flight. To keep every read step inside its own budget, a worker claims a job that starts from read only when the reading fits: the estimated reader time of all its reading jobs, including the new one (unread pages × the bill-analysis NFR1.1 page time, 22 s typed or 45 s photo), divided by six readers, is within the shortest read budget among them (4 or 8 minutes) measured from now. The page count and photo flag are stored on the job when it is queued, from the `pagesToProcess` call `startJob` already makes. A job that does not fit stays first in the queue and is claimed by the next worker with room, or by this worker when its reading ends; claim order is unchanged (BR2.4). A job from the bill model or checks reads nothing and always fits. One job alone always fits, because 60 pages are within budget (220 s typed, 450 s photo). NFR Design sets the exact formula. | Concurrency tests: two 60-page typed jobs on one worker: the second waits for the first's reading, and both read steps finish within 4 minutes of their own starts; two 30-page jobs, one typed and one photographed, run side by side within their budgets; no page is recorded failed for lack of time. | NFR1; D-CD15; bill-analysis NFR Design (reader pool); Q2 A; review-01 R-05 |
| NFR2.1 | **Follow-up runs.** A run from checks (after a line fix or a confirmation) is ready within 1 minute of system time from being queued, at the 90th percentile at the NFR14.1 load, so the family sees an updated report quickly. | Timing test of follow-up runs from checks and from bill-model. | NFR2; FR10.5 |

## Added beyond the answers (for the approval step)

- NFR1.3 (at most 2 s of this unit's store time per job), NFR2.1 (a follow-up within 1 minute) and the system-time clock for the full report.
- The read admission rule of NFR1.6, which changes how a worker claims a job from read (with fields added to `ProcessingJob` by a change note).

## Assumptions & Open Questions

- The page times of bill-analysis NFR1.1 hold on the chosen worker host; if they do not, NFR Design of bill-analysis tunes the reader and this unit's targets are unchanged. [assumption]
- A typical bill is about 15 pages; the largest is 60 (document-intake's page limit). [assumption]

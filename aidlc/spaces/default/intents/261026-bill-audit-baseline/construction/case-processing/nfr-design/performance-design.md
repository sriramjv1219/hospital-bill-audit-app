# Performance Design — case-processing (U5)

This file designs how case-processing keeps the family's wait inside the first-look and full-report targets (`nfr-requirements/performance-requirements.md`, NFR1.1 to NFR2.1). The steps' own work belongs to bill-analysis, document-intake and findings-report; this unit owns the queue wait, the store work between steps, the step limits and how jobs on one worker share the six readers. It settles the open point R-05 (Q2 A).

## Sources

- Requirements: `construction/case-processing/nfr-requirements/performance-requirements.md`, `scalability-requirements.md` (NFR14.1, NFR14.2) and their check `reviews/review-02.md` (R-05).
- Design: `construction/case-processing/functional-design/functional-spec.md` (W2 to W7), `rules.md` (BR2.4, BR2.5, BR3.7, BR3.8, BR6.2).
- Called units' targets: bill-analysis NFR1.1 (22 s a PDF page, 45 s a photographed page, 99th percentile; six readers a worker), bill-analysis NFR1.2 (bill model and checks about 15 s), findings-report NFR1.1 (about 5 s), document-intake NFR1.4 (`pagesToProcess` 500 ms).
- Answers Q2 and Q3 and the points applied directly: `nfr-design-questions.md` in this folder.

## 1. The time budget of one job

| Part | Typed or PDF bill | Photographed bill | Design |
|---|---|---|---|
| Queue wait (90th percentile) | 30 s | 30 s | section 2 |
| Read step, 60 pages, alone on the worker | 220 s (60 × 22 s ÷ 6) | 450 s (60 × 45 s ÷ 6) | section 3 |
| Bill model and checks | about 15 s | about 15 s | bill-analysis |
| Findings and report | about 5 s | about 5 s | findings-report |
| This unit's store work | at most 2 s | at most 2 s | section 4 |
| **First look, worst case of a 60-page bill** | **about 4.5 min (target 5)** | **about 8.4 min (target 10)** | NFR1.1 |

A follow-up run from checks: 30 s queue + 15 s + 5 s + 2 s = about 52 s, inside NFR2.1's minute. A follow-up from the bill model adds the bill-model share of the same 15 s.

**The clocks (R-21).** The first look and the full report are measured in system time: from the session's first `startJob` (`SessionProcessing.createdAt`), less the time the session had no job queued, running or held (`idleMs`), so the family's time to read a report or decide on Retry is not counted (observability-design section 2).

## 2. Claiming (NFR1.2, NFR1.3)

The Claimer of each worker looks for work every 5 s, and at once when one of its own jobs ends. With a free slot it runs one transaction:

```sql
-- illustrative
WITH next AS (
  SELECT job_id FROM cp.processing_job
   WHERE state = 'queued'
   ORDER BY queued_at, job_id
   LIMIT 1 FOR UPDATE SKIP LOCKED)
UPDATE cp.processing_job j
   SET state = 'running', lease_holder = $1, lease_token = j.lease_token + 1,
       lease_expires_at = now() + interval '45 seconds',
       started_at = coalesce(j.started_at, now())  -- first claim only (BR3.8)
  FROM next WHERE j.job_id = next.job_id
RETURNING j.*;
```

- Claim order is arrival order (`queuedAt`, then `jobId`); a resumed job keeps its `queuedAt` and so its place (BR5.2). There is **no admission check** (Q2 A): NFR1.6's admission rule is replaced by the reader sharing of section 3.
- `SKIP LOCKED` lets two workers claim at once without waiting on each other or taking the same job (BR2.4).
- The claim is logged as `job.claimed` with the wait from `requeuedAt` (the job's latest entry to the queue), or `queuedAt` if it has none (R-21).

Indexes (all in this unit's schema):

| Index | Serves |
|---|---|
| `processing_job (queued_at, job_id) WHERE state = 'queued'` | The claim and the queue gauge |
| `processing_job (session_id)` | Progress and every session change |
| `processing_job (lease_expires_at) WHERE state = 'running'` | The lease check |
| `session_processing (session_id)` primary key; `processing_rate_count (session_id, route_group)` primary key; `processing_closed_session (session_id)` primary key | Session reads, the rate count, the closed-session check |

## 3. Sharing the six readers (NFR1.6 as replaced, Q2 A, R-05)

The two jobs on one worker share bill-analysis's six reader processes. The ReaderScheduler hands out pages so that a job's reading is never slowed by a later job:

1. When a read step starts, the JobExecutor calls `pagesToProcess` and gives the ReaderScheduler the page list and the photo flag. Nothing is stored at queue time.
2. Reading jobs are ordered by the time their read step started. When a reader is free, it gets the next unread page of the **earliest** job that has one. A job never has more than six pages in flight (D-CD15).
3. A later job gets only readers the earlier jobs cannot use (when an earlier job has fewer than six pages left to hand out).
4. **The read budget's start.** A job's read budget (4 minutes, or 8 with photographed pages) starts when it becomes the earliest reading job on its worker: at the start of its read step if no other job is reading, otherwise when every earlier job's reading has ended. Pages it read before then on spare readers are a head start, never a loss. When the budget runs out, the pages not answered are recorded failed (BR3.7). The budget start is held in the executor's memory; a resumed read starts a new budget.
5. The whole job's 15-minute running limit still counts from `startedAt`, set on the first claim and kept through a resume (BR3.8).

So a job alone, or the earliest one, always has all six readers, and 60 pages fit inside its budget (220 s of 240 s typed, 450 s of 480 s photographed). Pages from a second job never take a reader the first needs.

**Worst case (listed for the approval step).** Two 60-page photographed bills claimed at once on one worker: the second waits about 7.5 minutes for readers, then reads for about 7.5 minutes. Its read ends about 15 minutes after its `startedAt`, so with the bill model and checks still to run it reaches the 15-minute job limit and ends `timed-out` `JOB_TIMEOUT` with Retry offered: expect a time-out, not only a risk of one. Two 60-page typed bills on one worker have a milder form of the same problem: the second waits about 3.7 minutes and reads for about 3.7 more, so its first look comes after about 8 minutes, against the 5-minute target. Both cases need two large bills on the same worker within minutes of each other. How often that happens is not known before the pilot; the first-look alerts and the dashboard show it, and a second worker (scalability-design section 1) halves the chance.

**Why the budget does not start at the first reader.** Q2 A said the budget starts "when its first page gets a reader". Taken literally, a job that gets one spare reader while the earlier job finishes its last pages would lose up to one page time (45 s) of its budget, and 60 photographed pages need 450 s of the 480. Starting the budget when the job becomes the earliest reader removes that loss; it is listed under the additions below.

## 4. This unit's own store time (NFR1.3) and connection pools

Each step boundary is one short transaction (end the step, start the next, renew nothing extra); the job end and the held follow-up's queueing are one transaction (W3 step 9). Each takes a few milliseconds on an indexed row, so the 2 s at the 95th percentile is mostly headroom for a busy store.

The worker holds two pools (applied directly):

| Pool | Size | Users |
|---|---|---|
| `cp_job` | up to 6 | two JobExecutors, the Claimer, the LeaseKeeper, the ScheduledJobScheduler's run lock and the Heartbeat; gauges share it |
| `cp_operations` | up to 4 | the LeaseChecker and other units' scheduled jobs that call this unit's operations (for example the idle sweep's `deleteSessionData`) |

Waiting for a connection counts inside the 5 s store-call limit (NFR3.9). The app's operations-role pool is sized with the other units' pools in Infrastructure Design.

## 5. Operation response times (NFR1.4)

| Operation | Work | Target (95th percentile) |
|---|---|---|
| `progress` | One read of `SessionProcessing` and the session's jobs by index; no other unit | 200 ms |
| `isPreparing`, `cancel` | One read; `cancel` one transaction | 200 ms |
| `startJob`, `retryJob` | `pagesToProcess` (500 ms) for a read run, then one transaction | 1 s |
| `deleteSessionData` | Four short transactions (security-design section 3) | 2 s, inside the 10 s owner limit |

The rate count adds one indexed upsert at the route boundary (security-design section 2).

## 6. Step limits (NFR1.5)

The JobExecutor races each call to another unit against a deadline timer and drops a late answer without recording it (review R-10): no contract operation takes a signal, so no contract change is needed. The limits and what they do (BR3.2, BR3.7, BR3.8, review R-04):

| Limit | Value | When it passes |
|---|---|---|
| Read budget | 4 minutes, 8 with photographed pages, from the budget start of section 3 | Every unanswered page is recorded failed and counted; the read step ends `done` and the job goes on (BR3.2, W4 step 4) |
| Bill-model step | 60 s | The job ends `failed` with `STEP_TIMEOUT` (BR3.7) |
| Checks step | 60 s | The job ends `failed` with `STEP_TIMEOUT` |
| Findings and report steps | one shared 60 s from the start of the findings step; `buildFindings` is not called with less than 50 s left | The job ends `failed` with `STEP_TIMEOUT` |
| The whole job | 15 minutes of running time since `startedAt` | The job ends `timed-out` with `JOB_TIMEOUT` (BR3.8) |

A cancel is seen at the next check point, before each step and after each call (W3 step 5).

## 7. Tests

- Timing test of whole jobs on synthetic bills at the NFR14.1 load, typed and photographed, reporting the first look, the full report and queue wait (NFR1.1, NFR1.2, NFR2.1).
- Stub-step timing test for this unit's store time and the 5 s notice (NFR1.3).
- Reader-sharing tests: two 60-page typed jobs on one worker, both read steps within 4 minutes of their budget starts and no page failed for lack of time; one typed and one photographed 30-page job side by side; the earliest job is never slowed when a second job starts reading (NFR1.6 as replaced).
- Delayed-stub tests for every step limit and the job limit; a late answer is dropped (NFR1.5).
- Operation timing at load (NFR1.4).

## Changes to the wording of frozen requirements (listed for the founder at the approval step)

- **NFR1.6** (R-05, Q2 A): the admission rule, its stored page count and its "measured from now" budget are replaced by section 3. Its concurrency tests change with it: the mixed test now runs both jobs side by side, and "the second waits for the first's reading" holds through reader order rather than an admission check.
- **NFR1.5**, functional design **BR3.2** and **W4 step 2**, and the read row of the contract time-limit table (D-CD15): the read budget counts from the budget start of section 3, not from the start of the read step.
- **NFR1.1** in the rare case of two large bills on one worker at once: the second's first look can miss its target (about 8 minutes typed) or the job can time out (photographed), section 3.

## Additions beyond the confirmed answers (listed for the founder at the approval step)

- The read budget starts when the job becomes the earliest reading job on its worker, which makes Q2 A's "when its first page gets a reader" exact (section 3).
- The worst cases of two 60-page bills on one worker (section 3).
- Step limits are enforced by racing each call against a timer, with no signal passed into other units (section 6, review R-10).
- The indexes of section 2 and the pool sizes of section 4.

## Assumptions & Open Questions

- bill-analysis's page times (NFR1.1) hold on the chosen worker host; if not, bill-analysis tunes its reader and these targets are unchanged. [assumption]
- bill-analysis's reader pool accepts pages one at a time in the order this unit chooses, or this unit hands it one page per free reader (logical-components assumptions). [assumption]

# Reliability Design — case-processing (U5)

This file designs how case-processing keeps checks moving when a worker stops, a deploy runs, a step fails or the store is slow (`nfr-requirements/reliability-requirements.md`, NFR3.1 to NFR3.11). It settles the lease length (Q3 A), the scheduled-job run lock (Q4 A) and the open points R-15 and R-18 (Q1 A).

## Sources

- Requirements: `construction/case-processing/nfr-requirements/reliability-requirements.md` and its check `reviews/review-02.md` (R-15, R-18).
- Design: `construction/case-processing/functional-design/functional-spec.md` (W3, W8, W10, W11), `rules.md` (BR2.8, BR2.9, BR3.9, BR5.1 to BR5.3, BR7.1).
- Contracts: `contracts/server/jobs/scheduledJobs.ts` (`JobRunner`, in-memory `running` and `lastStartedAt`), `jobDriver.ts` (the non-awaiting driver, CN-49); the time-limit table in `inception/contract-design/contract-summary.md`.
- Answers Q1, Q3 and Q4: `nfr-design-questions.md` in this folder.

## 1. Availability (NFR3.1)

This unit's share of the family service's 99.5% a month is its good-call ratio: calls of `startJob`, `retryJob`, `progress`, `isPreparing`, `cancel` and `deleteSessionData` that do not answer `INTERNAL` or `STORE_UNAVAILABLE`, over all calls. Processing counts as available while at least one worker is claiming. The external probe's synthetic check (document-intake NFR3.1) uploads its one-page synthetic bill and follows it through to the first look, so a stuck worker shows in the probe as well as in the absence alert.

## 2. Worker restart (NFR3.2)

The host restarts a stopped worker within 60 s (Infrastructure Design). A start-up failure (configuration, a failed scheduled-job registration) exits with a non-zero code and is restarted in the same way; a failed registration also raises `alert.case-processing.registration-failed` (section 6). The "no worker" and "worker missing" alerts are designed in observability-design section 3.

## 3. Leases and resume (NFR3.3, Q3 A)

| Setting | Value | Why |
|---|---|---|
| Lease length | 45 s | Shorter than every step limit (60 s and up) and inside NFR3.3's 60 s bound |
| Renewal | every 15 s by the LeaseKeeper | One missed or slow renewal is tolerated: a store call with all its tries takes at most about 21 s (four tries of 5 s plus 0.7 s of backoff), so a renewal started at 15 s still lands before 45 s, and if it fails the one at 30 s does (review R-09) |
| Lease check | every 30 s by the LeaseChecker, and each time the Claimer looks for work | Runs whether or not the worker has a free slot |
| Resume after a worker stops | within about 75 s (45 s plus one 30 s check) | Inside NFR3.3's 90 s |

A renewal is `UPDATE … SET leaseExpiresAt = now() + 45 s WHERE jobId = $1 AND leaseToken = $2`. If it changes no row, the lease is lost: the LeaseKeeper fires the job's stop signal and the JobExecutor drops the job without writing. If no renewal has succeeded for 40 s (the store is unreachable), the JobExecutor stops the job in the same way, because it can no longer tell whether it holds the lease. Lease-token fencing (security-design section 4) makes a stale worker's writes harmless in any case.

The LeaseChecker takes over an expired job in one statement (security-design section 4). Without a release marker it applies BR5.2: the job is queued again from its first step not done, keeping its `queuedAt` (its place in the queue) and setting `requeuedAt`; `resumeCount` goes to 1 and `job.resumed` is logged. A job that already has `resumeCount` 1 ends `failed` `INTERRUPTED` with Retry offered, and `alert.case-processing.job-interrupted` is raised.

## 4. Release and resume order (NFR3.4, R-15)

The four steps (mark, record, release, end) and the lease check's path are in security-design section 5. In short:

- The release marker and the recorded end exist only while the read step is open; the write that ends the read step clears them.
- A lease check that finds the marker set finishes the release itself and applies the recorded end. If that end was a completed read, it then continues with BR5.2: resume from the bill model, count the resume, or end `INTERRUPTED` on a second loss.
- A job with `originalsReleased` set never reads again.

Fault tests kill the worker at each of the four steps, during the read step, and during the checks step (after a completed read), with a second worker running: every original is released once, no page is read twice, and the job ends or resumes as above.

## 5. Deploys and the drain (NFR3.5)

The DrainController handles the host's stop signal (`SIGTERM`):

1. Stop claiming processing jobs and stop starting scheduled runs.
2. Keep renewing leases and scheduled-run locks, keep the heartbeat and gauges, keep the lease check.
3. Wait for running jobs and scheduled runs to end, for at most the drain time: 300 s, or the host's grace period less 10 s if that is shorter.
4. Remove this worker's heartbeat row and exit. A job still running is resumed by another worker through section 3.

Deploys overlap: the new worker starts and claims before the old worker gets its stop signal, so the idle sweep and other scheduled jobs keep their one-minute pace and no "no worker" alert fires. The drain time is a setting (TS-5). If the chosen host cannot overlap a deploy, the drain is set to 60 s and the gap is listed for the founder at hosting: queued jobs wait during the deploy and the idle sweep can be up to about 2 minutes late, so a session can be kept up to about 33 minutes idle against the contract's 31. The host must give at least 60 s between the stop signal and a forced stop.

## 6. Scheduled jobs: one run per interval, one worker at a time (NFR3.11, Q4 A, R-18)

`ScheduledJobRun` has one row per registered job: `name`, `holder`, `lockToken`, `lockExpiresAt`, `lastStartedAt` and `lastFinishedAt`. Registration inserts the row if it is missing. The contracts declare the interface (TS-4; a change note in Code Generation):

```ts
export interface ScheduledRunLock {
  /** Takes the lock when it is free and the job is due; answers a token, or null. */
  take(name: string, intervalMs: number, holder: string): Promise<number | null>;
  /** Renews a held lock; false when it was lost. */
  renew(name: string, token: number): Promise<boolean>;
  /** Ends the run: clears the lock and sets lastFinishedAt. */
  finish(name: string, token: number): Promise<void>;
  /** The last start, for the missed-run check (R-18). */
  lastStartedAt(name: string): Promise<Date | null>;
}
```

`JobRunner` takes an optional `lock` in its options. With one, it asks `take`, `renew` and `finish` instead of its in-memory `running` and `lastStartedAt`; without one (unit tests, the development profile) it keeps today's in-memory behaviour. Every 60 s the ScheduledJobScheduler calls `take` for each registered job, which case-processing implements as:

```sql
-- take the run lock (illustrative)
UPDATE cp.scheduled_job_run
   SET holder = $2, lock_token = lock_token + 1,
       lock_expires_at = now() + interval '45 seconds', last_started_at = now()
 WHERE name = $1
   AND (lock_expires_at IS NULL OR lock_expires_at < now())
   AND (last_started_at IS NULL
        OR last_started_at <= now() - $3::interval + interval '5 seconds'
        OR last_finished_at IS NULL OR last_finished_at < last_started_at)
RETURNING lock_token;
```

- **Due, with a tolerance (review R-07).** A job is due 5 s before its interval has fully passed, so a 60 s job ticked every 60 s is not skipped when timer drift makes the gap a little short; the idle sweep keeps its one-minute pace on one worker.
- **A lost run is taken at once (review R-06).** When the last run started but never finished (`lastFinishedAt` missing or older than `lastStartedAt`) and its lock has run out, the next tick takes a new run whatever the interval, so an hourly or daily job whose holder died is not skipped until its next interval.

- One row back means this worker runs the job now, through the non-awaiting driver (CN-49), so a slow job never holds back the one-minute jobs or processing.
- The holder renews the lock every 15 s (`WHERE name AND lockToken`) and clears `holder` and `lockExpiresAt` when the run ends. If a renewal changes no row, the runner logs the lost lock and fires the optional stop signal that the change note adds to `ScheduledJob.run(signal?)`; a job that does not watch it finishes its run. Every scheduled job in this project is safe to repeat, so the short overlap this allows, only when a holder cannot reach the store for 45 s, does no harm.
- If the holder stops, the lock runs out within 45 s and the next scheduler tick on any worker (within 60 s) takes a new run: within about 105 s, inside NFR3.11's 2 minutes, for every interval.
- **Missed runs (R-18).** The runner's missed-run check reads `lastStartedAt` from the store through the same interface, not from its own memory, so it is right across restarts and with two workers.
- A failed registration stops the worker's start and raises the alert (BR7.1).
- The in-memory lock stays for unit tests and the development profile.

Tests: S21 (an hourly job taking 10 minutes; the idle sweep still runs every minute and processing goes on); two workers, each job once per interval and never on both; kill the lock holder during a run of a one-minute job and of an hourly job, and a new run happens on the other worker within 2 minutes; ticks jittered by up to 3 s on one worker, and the one-minute jobs still run every tick; the missed-run check across a restart; a failing registration at start-up.

## 7. The report follows the current files (NFR3.6)

Once processing has started, the upload-complete, password and remove-file routes call `startJob` on the server: a newly complete or unlocked file queues a read of that file, a removed file queues a rebuild from the bill model (CN-CP6, extended by a change note in Code Generation). These calls are not rate-counted (security-design section 2). The held-job rules (BR2.9) merge them with any job already queued or running.

## 8. Partial failure and no lost work (NFR3.7, NFR3.8)

- A failed or timed-out step keeps every completed step and the last good report revision; no step is retried automatically. Retry and the one resume are the only ways a step runs again.
- Every change to a session's jobs is one transaction checked against `revision`, re-decided at most 3 times (scalability-design section 5). The job end and the held follow-up's queueing are one transaction, so a follow-up is never stranded.
- The LeaseChecker also queues any held job whose blocking job is already final. This is only a safety net (for example after a manual repair of the records); because the job end and the follow-up are one transaction, in normal running it finds none.

## 9. Store calls and store loss (NFR3.9, NFR3.10)

- Every store call has a 5 s statement and connection-wait limit and up to 3 retries (100, 200 and 400 ms), then `STORE_UNAVAILABLE`. A running job that meets it stops at its next check point without writing; its lease runs out and it is resumed (section 3). Operations answer `STORE_UNAVAILABLE` to their caller.
- The processing schema is not backed up: its records live no longer than a session. If the store is lost, the deploy's migrations create an empty schema with the current tables, roles and grants within 2 hours (RTO 2 hours, no recovery point). Families whose check was in progress start again. The restore drill is planned in Infrastructure Design.

## 10. Tests

Kill-worker tests for each step and twice in a row (section 3); the release fault tests (section 4); the deploy test with a typical synthetic job and with a 10-minute stub step (section 5); the scheduled-job tests (section 6); route tests for added, unlocked and removed files (section 7); a failure test per step with Retry (section 8); a 30 s store outage during a job (section 9).

## Changes to the wording of frozen requirements (listed for the founder at the approval step)

- **NFR3.4** (R-15): the release marker is cleared when the read step ends, and the lease check continues with BR5.2 after a completed read (section 4).
- **NFR3.11** (R-18): the missed-run check reads the last start from the store (section 6).
- **NFR3.2** (R-19, review R-12): the worker-missing alert fires after 3 minutes below the configured count, not 5, and its test allows 5 minutes, not 6 (observability-design section 3).
- **Q3 A's wording**: "two renewals in a row can fail" is corrected to one missed or slow renewal (section 3, review R-09).

## Additions beyond the confirmed answers (listed for the founder at the approval step)

- A job stops itself when no renewal has succeeded for 40 s (section 3).
- The drain is the host's grace period less 10 s when that is shorter than 300 s (section 5).
- The scheduled-run lock lease is 45 s, like a job lease; the `ScheduledRunLock` signature and `JobRunner`'s optional `lock`; `lastFinishedAt`, the 5 s due tolerance and the lost-run rule; an optional stop signal on `ScheduledJob.run` (section 6, reviews R-06, R-07, R-10).
- The lease check queues a held job whose blocking job is already final (section 8).

## Assumptions & Open Questions

- Every scheduled job registered on the worker is safe to repeat and to overlap briefly (their owners' designs say their sweeps and clean-ups act per record and repeat safely); Build and Test confirms it for each job. [assumption]
- The chosen host can overlap a worker deploy and gives at least 60 s of grace; otherwise the 60 s drain and its gap apply (section 5). [assumption]

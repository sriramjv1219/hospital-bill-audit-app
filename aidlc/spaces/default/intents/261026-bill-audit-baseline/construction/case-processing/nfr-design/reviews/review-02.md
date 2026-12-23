## Review

**Verdict:** READY
**Reviewer:** aidlc-architecture-reviewer-agent
**Date:** 2026-12-23T20:32:36Z
**Iteration:** 2

### Findings

| ID | Severity | Location | Finding | Required action | Status |
|---|---|---|---|---|---|
| R-01 | Major | aidlc/spaces/default/intents/261026-bill-audit-baseline/construction/case-processing/nfr-design/security-design.md > 1. Roles and grants | `photoPagesSeen` and `pagesAnswered` are now in the `cp_operations` lists. I walked W1 to W12 and the release-marker path against the matrix and found no missing write. A store test per write is stated. | None. | Resolved |
| R-02 | Major | aidlc/spaces/default/intents/261026-bill-audit-baseline/construction/case-processing/nfr-design/security-design.md > 4. Fencing and the lease check; 5. Releasing originals | The takeover sets a fresh 45 s lease, the lease is renewed while releasing, one check runs at a time per worker, the grants include the new columns, and `stopRequested` is read first. The repeat-takeover loop is gone. Side effects of the fix are R-14 and R-15. | None. | Resolved |
| R-03 | Major | aidlc/spaces/default/intents/261026-bill-audit-baseline/construction/case-processing/nfr-design/security-design.md > 3. No late writes after deletion starts | A per-session transaction lock now serialises every work-creating transaction with deletion step 1. The marker is checked inside the lock. Cancel, deletion and job ends are exempt. Job ends only update rows that already exist. The two-process test holds `startJob` open. | None. | Resolved |
| R-04 | Major | aidlc/spaces/default/intents/261026-bill-audit-baseline/construction/case-processing/nfr-design/performance-design.md > 6. Step limits | The table now matches BR3.2, BR3.7 and BR3.8: step limit gives `failed`, job limit gives `timed-out`, and an ended read budget marks pages failed and goes on. | None. | Resolved |
| R-05 | Major | aidlc/spaces/default/intents/261026-bill-audit-baseline/construction/case-processing/nfr-design/performance-design.md > 2. Claiming; 3. point 5; 6. Step limits | The claim sets `started_at = coalesce(...)`. The design files count the 15 minutes from `startedAt`. A stale line in `traceability.json` is R-13. | None. | Resolved |
| R-06 | Major | aidlc/spaces/default/intents/261026-bill-audit-baseline/construction/case-processing/nfr-design/reliability-design.md > 6. Scheduled jobs | `lastFinishedAt` and the lost-run condition let a dead holder's job run again as soon as its lock expires (at most about 105 s). | None. | Resolved |
| R-07 | Major | aidlc/spaces/default/intents/261026-bill-audit-baseline/construction/case-processing/nfr-design/reliability-design.md > 6. Scheduled jobs | A 5 s due tolerance is in the SQL, with a jitter test. | None. | Resolved |
| R-08 | Minor | aidlc/spaces/default/intents/261026-bill-audit-baseline/construction/case-processing/nfr-design/logical-components.md > 1. Components, ReaderScheduler | The wording now matches performance design section 3. | None. | Resolved |
| R-09 | Minor | aidlc/spaces/default/intents/261026-bill-audit-baseline/construction/case-processing/nfr-design/reliability-design.md > 3. Leases and resume | One missed or slow renewal is now stated, with a worst case of about 21 s. | None. | Resolved |
| R-10 | Minor | aidlc/spaces/default/intents/261026-bill-audit-baseline/construction/case-processing/nfr-design/performance-design.md > 6; reliability-design.md > 6 | Calls are raced against a timer, so no contract signal is needed. The `ScheduledRunLock` signature, the `JobRunner` option and the optional signal on `ScheduledJob.run` are written and listed. | None. | Resolved |
| R-11 | Minor | aidlc/spaces/default/intents/261026-bill-audit-baseline/construction/case-processing/nfr-design/performance-design.md > 2; scalability-design.md > 4 | The key is session and route group, and a new window resets the row. The two files agree. | None. | Resolved |
| R-12 | Minor | aidlc/spaces/default/intents/261026-bill-audit-baseline/construction/case-processing/nfr-design/performance-design.md > Changes to the wording of frozen requirements | The approval lists now name the read-budget start (with BR3.2, W4 and the contract row), both NFR1.1 cases and NFR3.2. The frequency claim is gone. | None. | Resolved |
| R-13 | Minor | aidlc/spaces/default/intents/261026-bill-audit-baseline/construction/case-processing/nfr-design/traceability.json > coverage NFR1.5 | The target still says "AbortSignal per step, 15-minute job deadline from the claim". The design now says no signal, and counts from `startedAt`. A developer reading the trace would get the old rule. | Change the target to "each call raced against a timer; 15-minute limit from `startedAt`; late answers dropped". | New |
| R-14 | Minor | aidlc/spaces/default/intents/261026-bill-audit-baseline/construction/case-processing/nfr-design/security-design.md > 5. Releasing originals | On the marker path with `stopRequested` set, the design still calls `recordReadResults` and `releaseOriginal`. Frozen BR3.10 says no call or write after a stop, BR2.7 and S9 say no page result is recorded, and BR3.3 says a cancelled job releases nothing. The first sentence of section 5 also says release does not run on cancellation. The change is not in the approval list. The harm is small, because the session is being deleted. | On a stop, end the job `cancelled` and cancel the held job, with no steps 2 and 3 (session deletion removes the originals). Or list this as a change to BR3.3 and BR3.10. | New |
| R-15 | Minor | aidlc/spaces/default/intents/261026-bill-audit-baseline/construction/case-processing/nfr-design/security-design.md > 4. Fencing and the lease check | The checker's document-intake calls are not raced against any timer (performance design section 6 covers only the JobExecutor). If one call hangs, the lease is renewed for ever, and "one check at a time" stops every later lease check on that worker. At pilot volume there is one worker, so no lost job would be recovered until a restart. | Give the release path a time limit per call or in total. On expiry, stop renewing and end the check, so a later check can try again. Add it to the slow-release test. | New |
| R-16 | Minor | aidlc/spaces/default/intents/261026-bill-audit-baseline/construction/case-processing/nfr-design/performance-design.md > 3. Sharing the six readers; 6. Step limits | A dropped `readPage` call keeps running after the budget ends and may still hold a reader. The design does not say when the ReaderScheduler counts that reader as free. The next job's budget can start while readers are still busy, which eats its margin (30 s for 60 photographed pages). | State that a reader is free only when its call settles, and that the next job's budget starts when it can get the readers. Or state the small loss. Add it to the reader-sharing tests. | New |

### Carried review points and confirmed answers

- R-05 (Q2 A): settled. The budget start differs from the confirmed wording and is listed for approval. Two large photographed bills on one worker will time out the second job, and this is stated plainly. See R-16.
- R-15: settled. The marker lives only while the read step is open, and BR5.2 follows a completed read. See R-14 and R-15 for the small gaps.
- R-16: settled by the session lock and the closed-session marker.
- R-17: settled. Matrix, route-boundary count and 429 are consistent.
- R-18: settled. The missed-run check reads the store, and the two run-lock defects are fixed.
- R-19, R-20, R-21: settled, as in iteration 1.
- Q1 A, Q3 A, Q4 A: reflected. Q2 A: reflected, with the listed change to the budget start.

Coverage: the NFR IDs in `traceability.json` match those checked in iteration 1. One target is stale (R-13).

Not verified: a read-scope hook blocked the workspace-root `contracts/server/` files other than the two job files (`scheduledJobs.ts` and `jobDriver.ts`, which I read and which fit the design). The guarded-store marker, the route boundary, the registry and the logger are accepted as quoted. Other units' page times, repeat-safe calls, closed-session markers and reader pool page order are also accepted as quoted. No validation tools were run.

### Summary

All seven Major findings from iteration 1 are fixed. Four new Minor points remain. They can go to the approval step or Code Generation.

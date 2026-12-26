# Reliability Design — session-privacy (U2)

This file shows how session-privacy keeps sessions open while they are used and finishes every deletion once they end, through store failures, slow or failing owners, a failing job cancel, a case-processing that cannot answer, and processes that stop (`nfr-requirements/reliability-requirements.md`, NFR3.1 to NFR3.13, NFR10.1). It uses the contracts unit's retry policies as they are built. The new parts are:

- one deadline object that caps them;
- the sweep's slots and per-session budget;
- the claim rules of R-14 and R-15.

## Sources

- The requirements: `construction/session-privacy/nfr-requirements/reliability-requirements.md` ("Sweep arithmetic" included), `performance-requirements.md`, and the checks `reviews/review-01.md` and `review-02.md` there (R-13 to R-16).
- The design: `construction/session-privacy/functional-design/functional-spec.md` (W2, W9 to W14, W16, section 11), `rules.md` (BR1.5, BR1.6, BR5, BR6, BR7.4, BR10.1).
- The built policies and runner: `contracts/server/retry/policies.ts`; `contracts/server/jobs/scheduledJobs.ts`; case-processing's run lock (`construction/case-processing/nfr-design/reliability-design.md` section 6).
- The answers Q1 and Q4: `nfr-design-questions.md` in this folder. The design check: `reviews/review-01.md` in this folder (R-01, R-02, R-04, R-05, R-10, R-13).

## 1. Availability (NFR3.1, R-16)

- **The good-call ratio** is `failed` over `calls` from the `session_call_count` counters (observability-design section 2). They count exactly this unit's nine route operations:
  - `POST /session` and `DELETE /session`;
  - `POST /session/finish` and `POST /session/keep-alive`;
  - `GET /session/status`;
  - `POST /consent`, `POST /declaration`, `POST /beta-consent` and `POST /storage-consent`.
  NFR3.1 and NFR18.1 therefore count the same calls (review-02 R-16). `resolveSession` called inside other units' routes is not counted here; those routes count their own.
- **The probe.** document-intake's external probe starts a probe session every 5 minutes through `POST /probe/session` (marked `is_probe`), uses it, and ends it through `DELETE /session`. A store outage, when the counters cannot be written either, shows here and in the sweep alerts.

## 2. Deadlines and store calls (NFR3.2)

Every operation runs with a **deadline**, a small contracts helper that holds an end time and the injected clock. Each call gets the smaller of its policy's limit and the time left:

| Policy (built) | Per attempt | Retries | Capped by |
|---|---|---|---|
| `STORE_POLICY` | 5 s | 100, 200, 400 ms | The route's or run's deadline |
| `OWNER_DELETION_POLICY` | 10 s | 1, 2, 4, 8, 16 s waits | The deadline and the session's 15 s per run (section 3) |
| `CONSENTED_RECORD_POLICY` | 10 s (feedback-insights' own 8 s wait inside) | 1, 2, 4 s waits | The deadline and the 15 s |
| `preparationStatus` in the marking pass | 2 s | none | The run's deadline |
| Job `cancel` | 5 s | none in one run; the next run tries again | The deadline and the 15 s |

- **A retry that would not fit is not made.** The policy's next wait plus its next attempt must fit in the time left. If not, the call answers its last failure at once.
- **Server-side cancellation (R-05).** `SET LOCAL` takes no bound parameter and has no effect outside a transaction. So the store adapter runs every call, single statements included, inside an explicit transaction:
  1. `BEGIN`;
  2. `SELECT set_config('statement_timeout', $1, true)`, where `$1` is the capped time left, a validated whole number of milliseconds passed as text;
  3. the statement or statements, setting the time left again before each one;
  4. a deadline check before `COMMIT`, rolling back if the deadline has passed.
  On PostgreSQL 17 or later, `transaction_timeout` is set the same way as well. The role's 5 s default stays as a backstop. So a statement the caller gave up on is cancelled on the server, and a transaction past its deadline is not applied (security-design section 3). The extra round trips cost about a millisecond each on the same network, inside the budgets of performance-design section 1.
- **The deadline reaches the boundary (R-04).** The route boundary creates the end routes' deadline when the request arrives and passes it to `resolveSession`, the rate limit and `touchActivity` (security-design section 5). So `STORE_POLICY` retries there are capped as well.
- **Fail safe.** `STORE_UNAVAILABLE` is never turned into "live" or "ended": `resolveSession` answers 503, and `isLive` answers `unavailable` (section 9).

## 3. The sweep's ending slots (NFR3.5, NFR3.6, Q4 A, R-15)

The values (Q4 A):

| Value | Setting |
|---|---|
| Claim length | 2 minutes |
| Slots | 10 endings at once |
| Reserved slots | 5, for sessions never attempted |
| Start window | no new work after 45 s |
| Per-session budget | at most 15 s in one run |

**Picking a session.** A free slot claims its next session in one statement. The statement also sets `last_attempt_at`, so a session counts as attempted as soon as a runner starts work on it, the job cancel included (review-02 R-15). A session whose cancel keeps failing therefore moves behind new ones and cannot hold the reserved slots.

**One visit per session per run (R-01).** Two rules keep a session from being taken again in the same run:

- **The run's worked set.** The run keeps, **in memory only**, the IDs of the sessions it has already worked on in this run, and passes them to the claim statement, which excludes them. A session released part-way therefore waits for the next run, however fast its cancel or owner fails. The set is dropped when the run ends and is never logged.
- **A not-before time.** A failed attempt sets `next_attempt_at` to `last_attempt_at` plus the policy's next wait (1, 2, 4, 8 or 16 s for an owner; the next run for a cancel). The claim statement skips a session until that time. Fast failures cannot loop even across a run boundary, or through `continue-endings`. `continue-endings` keeps its own worked set, so it visits each listed session once per invocation and respects `next_attempt_at`.

```sql
-- One slot claims its next session (sketch). Reserved slots add: AND last_attempt_at IS NULL
-- first, and fall back to the plain order only when nothing never-attempted is waiting.
UPDATE session_privacy.session s
SET ending_claim_token = ending_claim_token + 1,
    ending_claim_until = now() + interval '2 minutes', last_attempt_at = now()
WHERE s.session_id = (
  SELECT session_id FROM session_privacy.session
  WHERE state = 'ENDING' AND (ending_claim_until IS NULL OR ending_claim_until < now())
    AND (next_attempt_at IS NULL OR next_attempt_at <= now())
    AND NOT (session_id = ANY ($1::text[]))          -- $1: this run's worked set
  ORDER BY last_attempt_at NULLS FIRST, ending_since
  LIMIT 1 FOR UPDATE SKIP LOCKED)
RETURNING s.session_id, s.ending_claim_token;
```

**Working on a session within 15 s.** The runner continues W11 from the recorded progress:

- cancel if not done;
- then the record step if pending;
- then every unconfirmed owner, **in parallel**.

An attempt (or a wait followed by an attempt) starts only if its full limit fits in both the session's 15 s and the run's 55 s. With healthy owners a whole ending takes about 2 s. With an owner that times out, one 10 s attempt fits, and its waited retries continue in later runs, keeping their count in `owner_attempt`.

**Releasing the claim.** When the runner stops on an unfinished session, it waits for its in-flight attempts (each at most 10 s), records them, and releases the claim (`ending_claim_until = NULL`) in that same write. Reasons it stops: its 15 s is used, the 45 s window has passed, or the abort signal fired. So the next run can take the session again.

**The arithmetic holds (reliability requirements, "Sweep arithmetic"):**

| Figure | Value |
|---|---|
| Starts per slot per run | 3 (at 0, 15 and 30 s) |
| Starts per run | 30 |
| New endings at the 10x busy hour | about 1 a run |
| Starts left for 100 stuck sessions | at least 25 a run |
| Each stuck session | retried at least every 4 runs |
| A new ending | attempted in the run that marks it, about 1 minute after it became due, within the 2 minutes |

The worker holds at most 12 connections for this (performance-design section 2). Q4 B (20 slots) would need about 22 and double the calls to a failing owner. Q4 C (5 slots) would break NFR3.6.

## 4. Claims and crash recovery (NFR3.8, R-14)

- **Who claims.** The marking pass makes the ENDING write with **no claim** (`ending_claim_until` NULL), so a marked session is free for the first slot. A claim is taken only by a runner that starts work: a sweep slot, a family request's ending, or `continue-endings`. The claim is renewed (same token, now plus 2 minutes) in each attempt-counting write, so it always outlasts one attempt plus one wait (26 s).
- **Every runner takes the claim the same way (R-02).** That means only when it is free or expired, with the conditional update of section 3. This includes Discard, "I'm done", a retried "I'm done" and "Start a new check". No runner ever overwrites a claim another runner holds.
- **A family request that finds the claim held (R-02).** This happens for a Discard, a retried "I'm done" or "Start a new check" when the sweep, another tab or an earlier request is already running the session.
  - **It records what it must, without the claim.** For a Discard or "Start a new check", one conditional write sets the BR7.1 override (reason `discarded`, `discardRequestedAt`) whatever the claim. The holder re-checks both before every record attempt, so it carries the discard reason and stores no record. When a record attempt may be in flight (W12 step 3), the request also asks feedback-insights' `deleteSessionData` at once. That is the one owner call a non-holder makes: it is safe to repeat, and its confirmation is added to `owners_confirmed` with an atomic append that needs no claim.
  - **It waits, without making attempts.** It re-reads `owners_confirmed` every 500 ms until all owners have confirmed or its wait ends (9.5 s, or 7 s for "Start a new check").
  - **It answers truthfully.** It answers `deleted` (`deletionConfirmed`) from what it last read, and never makes an attempt itself.
- **Fencing.** Every ending write has `AND ending_claim_token = $token` in its `WHERE` clause. A refused write means another runner took over, and this one stops at once. With the rule above, two runners never make attempts for one session at the same time. A **two-process test** checks it: a sweep slot holds the claim with a slow owner attempt in flight, and a Discard from the app process arrives. Exactly one runner calls the owner, the reason becomes `discarded`, no record is stored, and the Discard answers within 10 s.
- **A family request's runner (R-14).** After the route has answered, attempts already in flight run to their end in `after()`. Each is recorded, and the claim is released in the write that records the last of them. No new attempt starts after the answer. If the process stops first, the claim is left to expire, and the sweep continues after it (performance-design section 3).
- **The over-idle idle end (R-13).** When `resolveSession` or `POST /session` finds an ACTIVE session past its idle end (W2 step 4, W1 step 2), it makes **only the ENDING write, with no claim**, and answers. No attempt runs in the request or in `after()`. The sweep's next run, at most about 60 s later, attempts it with the never-attempted sessions first, inside NFR3.5's 2 minutes.
- **Recovery after a crash.** The claim expires after at most 2 minutes. The next run selects the session and continues from the recorded progress: `job_cancelled`, `consented_record_step`, `owners_confirmed` and the counts in `owner_attempt`. So no step is repeated and at most one consented record exists (S25). Each owner's `deleteSessionData` is safe to repeat, so an attempt that finished on the owner but was never recorded here is harmless when it is made again.

## 5. Ending steps, failures and the 1-hour page (NFR3.9)

| Failure | What happens | Alert |
|---|---|---|
| Job `cancel` fails or times out | Recorded as an attempt (`last_attempt_at`, `next_attempt_at` set to the next run); no owner is asked; the claim is released; the next run tries again | `alert.job-cancel-failed`, once per ending (kept in `cancel_alerted`) |
| Consented record fails | Up to 4 counted attempts in all, across runs if needed; then `dropped`, and deletion goes ahead | `alert.consented-record-dropped` |
| One owner fails | Its 6 counted attempts are spread over runs as they fit the 15 s; then it is retried at the cadence of section 3; the other owners are not held back, because owners run in parallel | `alert.owner-delete-failed`, once per owner per ending (kept in `owners_alerted`) |
| An ending lasts 1 hour | The sweep counts ENDING sessions with `ending_since` 1 hour or more ago (index `session_ending_since`) | `alert.session-privacy.ending-stuck`, page |

After the page, the builder fixes the owner and runs `continue-endings` within 1 day (logical-components section 1).

## 6. `preparationStatus` in the sweep (NFR3.7)

- The marking pass asks `preparationStatus` for **every** due session, 10 at a time with a 2 s limit each (performance-design section 4).
- It applies the 30-minute limit and the 2-hour ceiling to the later of last activity and the end of preparation.
- A failed or timed-out call counts as paused. The session is skipped and counted for `alert.session-privacy.preparation-unknown`, unless the ceiling is already reached on last activity alone (BR5.6).
- **Paused sessions cannot crowd out due ones (R-10).** A session skipped as paused, or because the call failed, gets `idle_skipped_at = now()` in a one-column write that does not touch `last_activity_at` or `revision`. The marking pass selects in the order `idle_skipped_at NULLS FIRST, last_activity_at` (index `session_active_idle`). Sessions never skipped come first, and among skipped ones the longest-waiting come next. So 200 paused sessions cannot keep a newly due session out of the 200 taken per run, and every paused session is re-checked in turn. Activity clears `idle_skipped_at`.

## 7. Timers (NFR3.4)

- The idle limits are constants in code: 1,500 s, 1,800 s and 7,200 s.
- Every rule reads an injected clock, so the tests set time exactly.
- There is no maximum length (Q4 A of the requirements): only activity, preparation, the ceiling, Finish and Discard decide.
- A missed run raises `alert.scheduled-job-missed` from the job runner. Requests past 30:00 are refused by `resolveSession` anyway.

## 8. Truthful answers (NFR3.10)

- `deleted` is true only when `owners_confirmed` holds every owner on the registry's list at the moment of answering.
- Before the ENDING write commits, the end routes answer 503, never `deleted: false` (performance-design section 3).

## 9. Two processes, one truth, and safe lookups (NFR3.11, NFR3.12)

- **One conditional write per change.** Every family write is one statement with `WHERE state = 'ACTIVE' AND revision = $read_revision` that raises the revision. Zero rows changed means: read again and decide again, at most 3 times, then `STORE_UNAVAILABLE`. A session no longer ACTIVE answers `SESSION_INVALID`.
- **No cross-session locks.** Nothing locks across sessions: the sweep uses `SKIP LOCKED`, and the end routes lock only their own row.
- **`isLive`** answers `live` for ACTIVE, `ended` for ENDING or no row, and `unavailable` on any error, time-out or missing wiring.
- **`betaConsentFor`** answers `STORE_UNAVAILABLE` on a store failure.

## 10. Deploys and the abort signal (NFR3.13)

- On the worker's stop signal, the job runner fires the sweep's abort signal. The sweep then starts nothing new, lets in-flight attempts finish (at most 10 s), records them, releases the claims, and returns.
- Endings started by family requests drain through `after()`, which `next start` finishes before exiting on a graceful stop.
- The 33-minute worst case of a non-overlapping worker deploy stays as listed under case-processing NFR3.5.

## 11. Store loss (NFR3.3)

There are no backups. The restore runbook (Infrastructure Design):

1. Create an empty server or schema.
2. Run `migrations/session-privacy/` and every owner schema's migrations.
3. Set the roles and server settings of security-design sections 2 and 4.
4. Point the app and the worker at it.

The target is within 2 hours. Old cookies then answer 401.

The lost sessions' rows at other owners are removed by each owner's clean-up of sessions that no longer exist. document-intake does this through `isLive`, which answers `ended` for an unknown session. The others confirm or add theirs in their own designs. The drill, on synthetic sessions only, drops the store with sessions live and ENDING, and checks that no owner keeps a row of them.

## 12. Incident evidence (NFR10.1)

- The events and alerts of observability-design (endings by reason, failures, stuck counts, surges, sweep runs) tell how many sessions were affected and whether their deletion finished.
- `stuck-endings` gives the session-level detail on the builder's terminal only.

## 13. Tests

- **Deadline and policy tests:** a stalled store, a hanging owner, a slow `preparationStatus` and a failing cancel, each with a fake clock.
- **Separate-process crash tests:** the process killed after the ENDING write, after the cancel, after counting a record attempt, and during an owner attempt.
- **Fencing:** two runners racing on one session.
- **The two-process claim test (R-02):** a sweep slot holds the claim with a slow owner attempt in flight. A Discard, a retried "I'm done" and a "Start a new check" each arrive from the app process. Only the holder calls the owner, the discard reason is carried, and each request answers truthfully within its wait.
- **One visit per run (R-01):** one session with a cancel that fails at once, and one with an owner that fails at once. Each is worked on once per sweep run, and `next_attempt_at` is respected by the next run and by `continue-endings`.
- **The deadline wrapper (R-05):** a statement slowed past the time left is cancelled on the server; a two-statement transaction whose deadline passes between the statements is rolled back.
- **The marking order (R-10):** 200 paused sessions plus one newly due session. The due one is marked in the first run, and every paused one is re-checked within a few runs.
- **The over-idle path (R-13):** a request at 30:00 makes only the ENDING write; the next sweep run makes the first attempt.
- **The Build and Test backlog check:**
  - 100 sessions stuck on a timing-out stub owner, plus new endings at the busy-hour rate: each new one is attempted within 2 minutes, and each stuck one at least once every 5 runs;
  - the same with **100 failing cancels** (R-15).
- **After the answer:** the claim is held during the attempt in flight and released only after it is recorded (R-14).
- **The restore drill** of section 11.

## Changes to the wording of frozen requirements (listed for the founder at the approval step)

- **NFR3.1:** the good-call ratio counts this unit's nine route operations, the same calls as NFR18.1, not "operations and routes" (R-16).
- **NFR3.5 and the `lastAttemptAt` change note:** `lastAttemptAt` is set whenever a runner starts work on a session, the job cancel included, not only in the write that counts an attempt (R-15).
- **NFR3.6:** a family request's runner releases its claim only after its in-flight attempts are finished and recorded; if its process cannot carry them, the claim expires (R-14).
- **FD W2 step 4 and W1 step 2 ("start `endSession(idle)` without waiting"):** the request makes only the ENDING write; the sweep makes the attempts within about a minute (review-01 R-13).
- **FD W11 step 1 and W12 step 4:** a family request takes the claim only when it is free or expired; otherwise it records the discard override and waits for the holder (review-01 R-02).

## Added beyond the answers (for the approval step)

- The 5 s limit on the job `cancel` call (section 2).
- `alert.job-cancel-failed` once per ending (section 5).
- The rule that a retry which would not fit the time left is not made (section 2).
- The restore runbook steps (section 11).
- The per-run worked set and `next_attempt_at` (section 3, review-01 R-01).
- The 500 ms re-read of `owners_confirmed` by a request that finds the claim held (section 4, review-01 R-02).
- `idle_skipped_at` and the marking order (section 6, review-01 R-10).

## Assumptions & Open Questions

- case-processing's run lock gives one sweep run at a time across workers (its reliability-design section 6). [assumption]
- Each owner's `deleteSessionData` stays safe to repeat (contracts BR5.4), which crash recovery relies on. [assumption]

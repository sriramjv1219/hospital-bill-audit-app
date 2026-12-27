# Performance Design — session-privacy (U2)

This file shows how session-privacy meets its response targets (`nfr-requirements/performance-requirements.md`, NFR1.1 to NFR1.6, NFR2.1). The design is simple on purpose:

- every family request costs one or two indexed statements on the session server, with no cache;
- the slow work, ending a session and asking every owner to delete, runs against one deadline in the end routes and in the sweep, never in front of other requests.

## Sources

- The requirements: `construction/session-privacy/nfr-requirements/performance-requirements.md`, `reliability-requirements.md` ("Sweep arithmetic"), `scalability-requirements.md`, and their check `reviews/review-02.md` there (R-13, R-14).
- The design: `construction/session-privacy/functional-design/functional-spec.md` (W2, W8, W9, W10 to W13).
- The contract time-limit table and the built policies: `inception/contract-design/contract-summary.md`; `contracts/server/retry/policies.ts` (`STORE_POLICY`, `OWNER_DELETION_POLICY`, `CONSENTED_RECORD_POLICY`).
- Running work after the answer: `node_modules/next/dist/docs/01-app/03-api-reference/04-functions/after.md` and the self-hosting guide (`after` finishes before a graceful shutdown).
- The answers Q1 and Q4 and the points applied directly: `nfr-design-questions.md` in this folder. The design check: `reviews/review-01.md` in this folder (R-02, R-04, R-09, R-10, R-13).
- The built route boundary: `contracts/server/routes/boundary.ts`.

## 1. Per-operation work and budgets (NFR1.1 to NFR1.4)

There is **no cache** of session data, in the process or shared. The team rule forbids a user's data in a shared cache, and an in-process copy may never decide a session's fate (BR1.6). Every read goes to the store by primary key or a partial index (security-design section 1). Statements are prepared once per connection (named `pg` queries).

| Operation | Store work | Other calls | Target (95th percentile, at the server) |
|---|---|---|---|
| `resolveSession` | One statement: `session` joined to `consent_record` and `patient_declaration` by `session_id` | None, except the rare over-idle path (`preparationStatus`, 2 s limit) | 50 ms; over-idle 200 ms |
| `touchActivity` | One conditional `UPDATE` (state ACTIVE, revision) | None | 50 ms |
| `lockAnswers` | One conditional `UPDATE` that checks every gate and sets `answers_locked_at` | None | 50 ms |
| `GET /session/status` | One read (from resolve), then at most one conditional `UPDATE` for the first warning | `preparationStatus` | 100 ms |
| Consent, declaration, beta consent, keep-alive | Resolve, the rate-count upsert, one conditional write, the call counter | None | 200 ms |
| `POST /storage-consent` | As above | `progress` | 200 ms |
| `POST /session` (new or kept) | Resolve if a cookie came; one `INSERT`; the start counter | None | 200 ms |
| `isLive`, `betaConsentFor` | One read by key | None | 100 ms |

The rate count, the call counter and the start counter are each one insert-or-add statement on a single row (security-design section 1). The call counter is written by the boundary's outcome hook in `after()`, so it adds nothing to the answer, and a failure there never fails the request (security-design section 5, review-01 R-04). Every store call runs in an explicit transaction with its time limit set by `set_config` (reliability-design section 2). That adds about two short round trips per call, which fit the budgets above. At the 10x load this is a few counter writes a second (applied directly), so no counter row needs spreading.

## 2. Connection pools (NFR14.7, applied directly)

| Process | Pool | Size | Why |
|---|---|---|---|
| Each app process | `session_privacy_app` | at most 5 | A route holds a connection for one or two short statements; 40 resolves a second at a few milliseconds each keeps under one connection busy |
| The worker (session-privacy's jobs) | `session_privacy_worker` | at most 12 | 10 ending slots, the marking pass, and the counters and housekeeping |
| Each app process, per owner schema | `session_<owner>_app` (feedback-insights first) | at most 2 | The owner's guarded reads and writes, and its `deleteSessionData` called from the end routes (review-01 R-09) |
| The worker, per owner schema | `session_<owner>_worker` | at most 5 | The owner's `deleteSessionData` called from up to 10 sweep slots; one call takes a few milliseconds, so 5 rarely wait |

A route waits at most 50 ms for a connection, then answers `STORE_UNAVAILABLE`. Infrastructure Design checks the sum of every unit's pools against the chosen product's connection limit (scalability-design section 6).

## 3. The end routes under one 10 s deadline (NFR1.5, R-13, R-14)

Each end route declares `deadlineMs: 10_000`. The boundary creates the deadline when the request arrives and passes it to `resolveSession`, the rate limit and the route's call (security-design section 5, review-01 R-04). The answer is sent by **9.5 s** of waiting, leaving 0.5 s to write it.

**Which limit applies to what (review-01 R-13).** There are two kinds of call:

- **This unit's own store calls before the answer** (resolve, rate count, the ENDING or override write, the claim, progress writes) are capped by the time left to the deadline.
- **Attempts on other units** (a job cancel, a record store, an owner's `deleteSessionData`) keep their **own** limit (5, 8 or 10 s). An attempt starts only before the answer is sent, and a wait starts only if it ends before then. An attempt still running at the answer finishes in `after()`, at most 10 s after it started, and is recorded there.

So the answer is never late, and an attempt is never cut short. Cutting one short could leave an owner's deletion half-recorded.

**`DELETE /session` (Discard):**

| Step | Bound |
|---|---|
| 1. Boundary: Origin, `resolveSession` with purpose `discard`, the rate count (counted, never refused), the body | Store calls capped by the time left |
| 2. `discardEverything`: one conditional write that ends an ACTIVE session or sets the BR7.1 override on an ENDING one. A second conditional write takes the claim **only if it is free or expired**, and sets `last_attempt_at` (review-01 R-02) | If the first write has not committed by the deadline: **503 `STORE_UNAVAILABLE`**; nothing deleted, the session as it was |
| 3a. Claim taken: the runner makes the job cancel, then (record step `not-needed`) every unconfirmed owner's `deleteSessionData` in parallel, under the rules above | Until every owner confirms or 9.5 s |
| 3b. Claim held by another runner: no attempt; re-read `owners_confirmed` every 500 ms (reliability-design section 4) | Until every owner confirms or 9.5 s |
| 4. Answer 202 `{ deleted }`, clear the cookie; `alert.session-privacy.deletion-pending` when false | By 10 s |

**`POST /session/finish` ("I'm done"):** the same steps with reason `finished`. The consented record is stored first when the storage answer is yes. Each attempt is bounded by the caller's 8 s wait and the writer role's 4 s server limit. Owners start after it. With a slow record store the answer is therefore often `deleted` false, and the ending goes on.

**A retried "I'm done" (R-13).** The finish route resolves with purpose `finish`, which answers an ENDING session too. A retry finds the claim held or free. If held, it waits as in step 3b; if free, it runs as in step 3a. Either way it is answered 202 with the current `{ deleted }`, as a retried Discard is. family-ui shows the same two messages as for Discard ("Your documents were deleted." or "…are being deleted."). An unknown or ended session gets 401, and family-ui shows the ended screen.

**`POST /session` with `replaceExisting` ("Start a new check", R-13):**

| Step | Bound |
|---|---|
| 1. The old session: steps 1 to 3 of Discard, including 3b when another runner holds the claim | The override write must commit by **7 s**, else 503 and no new session; the owner wait stops at **7 s** |
| 2. The new session: one `INSERT` and the start counter | The 3 s left |
| 3. Answer 201 with `previousDeleted`, set the new cookie | By 10 s |

**After the answer (R-14).** No new attempt starts once the answer is sent. Attempts already in flight keep running in the framework's after-response hook (`after()` in Next.js). Each one finishes within its own limit (at most 10 s) and is recorded. Only then does the runner release its claim, in the write that records the last of them. If the process stops first, for example on a host that ends the request with the response, the claim is left to expire (2 minutes) and the sweep continues the session after it (reliability-design section 4).

**The over-idle path (review-01 R-13).** When `resolveSession` (or `POST /session` with a kept cookie) finds a session past its idle end, it makes only the ENDING write, with no claim, inside its own deadline, and answers. Nothing runs in `after()`; the sweep's next run makes the attempts (reliability-design section 4).

```ts
// End route call (sketch); `deadline` comes from the boundary (deadlineMs 10_000).
const ended = await sessions.markEndingOrOverride(id, reason, deadline);
if (!ended.ok) return answer503();                       // nothing deleted yet
const claim = await sessions.claimIfFree(id, deadline);  // null when another runner holds it
const answerAt = deadline.at(9_500);
const confirmed = claim
  ? await endings.run(id, claim, { startAttemptsBefore: answerAt }).untilConfirmedOr(answerAt)
  : await sessions.waitForOwners(id, answerAt);          // re-read every 500 ms, no attempts
if (claim) after(() => endings.finishInFlightRecordThenRelease(id, claim));
return answer202({ deleted: confirmed });
```

## 4. A sweep run in time (NFR1.6, Q4 A)

The sweep runs every 60 s on case-processing's worker under its run lock. One run has three parts on one 55 s budget, with no new work after 45 s.

| Part | What | Bound with healthy dependencies |
|---|---|---|
| 1. Marking | Select up to 200 ACTIVE sessions idle 30 minutes or more (index `session_active_idle`), in the order `idle_skipped_at NULLS FIRST, last_activity_at`, so sessions skipped as paused go last and cannot crowd out newly due ones (review-01 R-10; reliability-design section 6). Ask `preparationStatus` 10 at a time, each with a 2 s limit; a failure or time-out counts as paused (BR5.6). Make the ENDING write for each due session, **taking no claim** | 200 sessions: about 20 rounds of a few tens of milliseconds, plus 200 short writes, so about 1 s; within 10 s |
| 2. Housekeeping | Emit and delete the finished call counters, check the start surge, run each owner schema's `remove_expired`, count stuck endings, send the gauges (observability-design section 2) | about 1 s |
| 3. Endings | 10 slots, 5 reserved for never-attempted sessions; each session at most 15 s of the run; a slot starts a session only before 45 s; an attempt starts only if its full limit fits in both the session's 15 s and the run's 55 s (reliability-design section 3) | Ends by 55 s |

With slow dependencies, the bound is the start window. No new marking or ending starts after 45 s, and every call is capped by the time left to 55 s. What is left is selected again by the next run (NFR1.6). Sessions left unmarked are still refused at 30:00 by `resolveSession` (BR5.5).

## 5. Preparation never counts as idle (NFR2.1)

- The idle start is computed on each read from `last_activity_at` and case-processing's `preparationEndedAt` (W9). Nothing about preparation is stored here, so a stale value cannot end a session early.
- `GET /progress` and `GET /session/status` declare activity false in the boundary, so they never call `touchActivity`.

## 6. Tests

- Timing tests in the test environment at the NFR14.1 load, one per row of section 1, plus the over-idle path of `resolveSession`.
- End-route fault tests with a deadline clock:
  - the store stalled before the ENDING write: 503 by 10 s, session still ACTIVE;
  - one owner hanging: 202 `deleted` false by 10 s;
  - "Start a new check" with one owner hanging: a new session by 10 s, with `previousDeleted` false;
  - a retried "I'm done": 202;
  - the store stalled during `resolveSession` and during the rate count: the answer still arrives by 10 s (the boundary's deadline, review-01 R-04);
  - a Discard while a sweep slot holds the claim: no attempt by the Discard, a truthful answer by 10 s (review-01 R-02).
- An after-the-answer test: the claim is still held while the in-flight owner attempt runs, and is released only after it is recorded. An owner attempt started at 9 s runs to its own 10 s limit after the answer, and is not cut short (review-01 R-13).
- Sweep timing: the `session.sweep` duration over the load and backlog tests; marking 200 due sessions within 10 s; `preparationStatus` slowed to 3 s, so every call stops at 2 s and the run ends by 55 s.

## Changes to the wording of frozen requirements (listed for the founder at the approval step)

- **NFR1.5:** "Start a new check" stops waiting for the old session's owners at 7 s (not 10 s), so the new session can be created inside the deadline (R-13). A retried "I'm done" is answered 202 with the current state; the sentence about retries no longer holds for Discard only (R-13).
- **NFR3.6 (used here):** a family request's runner releases its claim only after the attempts in flight are finished and recorded, not when its wait ends (R-14).
- **NFR1.5 ("every store call … capped by the time left"):** this unit's store calls are capped; attempts on other units keep their own limits and only start before the answer (review-01 R-13).

## Added beyond the answers (for the approval step)

- The 9.5 s answer time inside the 10 s deadline (section 3).
- The 50 ms wait for a pool connection (section 2).
- Up to 200 sessions marked per run (section 4); more wait for the next run, and are refused at 30:00 in the meantime.
- Using Next.js `after()` for attempts in flight after the answer (section 3).
- Owner attempts keep their own limits and only start before the answer; this unit's store calls are capped by the deadline (section 3, review-01 R-13).
- The owner-schema pools: 2 per app process and 5 in the worker (section 2, review-01 R-09).

## Assumptions & Open Questions

- The host keeps a route's process alive for `after()` callbacks, as `next start` does on a graceful shutdown. If it does not, the claim expires and the sweep continues within about 3 minutes, which still meets every bound. Infrastructure Design confirms this with the host. [assumption]
- case-processing's `preparationStatus` answers in tens of milliseconds when healthy (its NFR1.4 allows 200 ms). [assumption]

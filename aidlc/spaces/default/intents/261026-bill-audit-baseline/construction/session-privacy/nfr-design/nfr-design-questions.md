# NFR Design Questions — session-privacy (U2)

NFR Design turns the unit's requirements (`construction/session-privacy/nfr-requirements/`) into patterns and logical components. The requirements, the functional design and the tech-stack decisions already settle most of it. This file asks only what is still a real choice. It also lists the open points carried from the NFR Requirements check (`nfr-requirements/reviews/review-02.md`, READY with one Major and five Minor points).

## Already settled (not asked again)

- Sessions live in a `session_privacy` schema with its own roles on the same PostgreSQL-compatible server as document-intake and case-processing, reached with `pg`, with no backups; an empty store with the current schema is in place within 2 hours (Q2 A of NFR Requirements; TS-1; NFR3.3).
- This unit provides the server-side `GuardedSessionStore` for feedback-insights and later owners: each operation one server-side transaction, cancelled at its deadline; expired rows removed by the idle sweep, which cannot read their values (NFR7.3).
- Response targets: `resolveSession` 50 ms, status 100 ms, other routes 200 ms, the end routes within one 10 s deadline (503 before the ending write commits), a sweep run within 55 s with healthy dependencies (NFR1.1 to NFR1.6).
- The sweep: the marking pass takes no claim; at most 15 s per session per run; 5 of 10 slots kept for sessions never attempted; each stuck session retried at least once every 5 runs with 100 stuck; first attempt within 2 minutes of marking (reliability "Sweep arithmetic", NFR3.5, NFR3.6).
- Call limits: 60 a minute per session across the state-changing routes, Discard and "I'm done" counted but never refused; the start-surge alert from one-minute counters with no session ID; the error rate from `SessionCallCount` emitted by the worker (NFR7.7, NFR18.1).
- The `checkChunk` pre-check before the answer lock; the discard override for "Start a new check" on an ACTIVE or ENDING session whose record step has not started (NFR7.9, NFR8.5).
- Logging, alerts, paging, dashboard and tests as in the requirement files; no session ID, cookie value or answer value outside the store.
- Free tools are preferred. Where only a paid option exists, that is said. The AWS knowledge in this stage's context is used only for its general pillars (security, reliability, cost), because hosting is not decided. No design here depends on AWS.

Applied directly (one sensible resolution each, listed in the design files):

- **Connection pools:** the app uses at most 5 store connections per process; the worker's session-privacy jobs use at most 12 (10 sweep slots, the marking pass and the counters). Infrastructure Design checks the total against the chosen product's limit (NFR14).
- **Counters:** one row per minute for `SessionCallCount` and `SessionStartCount`, written with an insert-or-add statement. At the 10x load that is a few writes a second, so the row is not spread over several rows.
- **Operator commands** (`stuck-endings`, `continue-endings`): a command-line entry in the worker's build, run in a shell on the worker host, printing session IDs only to that terminal and logging counts only (FD §11). Infrastructure Design says how the builder reaches the host.

## Open points from the NFR Requirements check

The requirement files are frozen after their check, so these six points are settled in this design or carried on. Q1 asks how to handle them.

- **R-12 (Major), the chunk pre-check does not fit the built code.** Fix: `checkChunk` takes the session, the file ID, the offset and the chunk's first bytes (not a format), detects the format with document-intake's own detection (`detectFormat` in `units/document-intake/uploads/chunks.ts`), and answers with the same refusal codes `appendChunk` uses. For an unsupported format it does what `appendChunk` does today (marks the file `refused` with `UNSUPPORTED_FORMAT` and deletes its keys) but stores no bytes; for every other refusal it changes nothing. session-privacy's Code Generation adds the operation to document-intake under a change note, with a test that an unsupported first chunk leaves the file `refused` and the answers unlocked.
- **R-05, the rate-count row could outlive its session.** Fix: `SessionRateCount` has a foreign key to the session row with `ON DELETE CASCADE`. A count written while the session is being deleted either waits for the delete and then fails the key check, which is answered `SESSION_INVALID`, or is removed with the session. The racing test stays.
- **R-13, "Start a new check" and a retried "I'm done".** Fix: "Start a new check" stops waiting for the old session's owners at 7 s, which leaves 3 s to create the new session inside the 10 s deadline. The old session goes on ending in the sweep. A retried `POST /session/finish` that finds its session ENDING is answered 202 with the current deletion state, as Discard is.
- **R-14, a claim released with a call still running.** Fix: a family request's runner releases its claim only after the attempt in flight has finished and been recorded. If the request ends first, the claim is left to expire and the sweep picks the session up after it.
- **R-15, failing cancels hold the reserved slots.** Fix: `lastAttemptAt` is set whenever a runner starts work on a session, the job cancel included. A test with a backlog of failing cancels shows new sessions still get their first attempt within 2 minutes.
- **R-16, counter gaps.** Fix: the sweep reads each finished minute's counters, emits them and deletes them in the same transaction, so a missed or repeated run neither loses nor double-counts a minute. The start surge is the sum of the last ten one-minute counters, so a burst across a 10-minute edge is still seen. NFR3.1's good-call ratio counts the same routes as NFR18.1.

## Q1. How to handle the six carried points (R-05, R-12 to R-16)

A. (Recommended) Apply the six fixes above in this design, list each in the design files with its review ID, and carry R-12's new operation to Code Generation as an explicit item. Reason: each is a clear correction the reviewer said this stage can settle, and R-12 keeps document-intake's working refusal behaviour.
B. Apply R-12 (the Major one) here, and carry the five Minor points to Code Generation.
C. Carry all six to Code Generation.
X. Other (please specify)

[Answer]: A

## Q2. Where other owners' session rows sit on the session server

feedback-insights keeps its session-keyed rows (ratings, plan answer, flag, write token, rate counter) in the session store session-privacy chose, through `GuardedSessionStore` (its infrastructure specification). Later owners may do the same. The requirements leave the layout to this stage (NFR7.3).

A. (Recommended) Each owner gets its own schema on the session server (for example `session_feedback_insights`), created by that owner's migrations and reachable only by that owner's role. The `GuardedSessionStore` implementation is one shared library in the contracts unit that every owner uses with its own role. The sweep removes expired rows through one server-side function per schema that deletes without returning values. Reason: it matches the one-schema-per-unit rule, each owner still deletes only its own data, and session-privacy's role never sees another owner's values.
B. Tables for each owner inside the `session_privacy` schema, with grants per owner. Fewer schemas, but session-privacy's migrations would own other units' tables and every new owner changes this unit.
C. One shared key-value table for every owner (owner, session, key, value, expiry) with row-level security per owner. Simplest to add owners, but values lose their types and checks, and one mistake in the row rules exposes every owner's rows.
X. Other (please specify)

[Answer]: A

## Q3. How the store meets "no copy outlives a deletion by more than 24 hours"

On PostgreSQL, point-in-time history, write-ahead-log archives and replicas cover the whole server, not one schema (NFR8.3, review R-10). The session server also holds document-intake's and case-processing's schemas, which have no backups either.

A. (Recommended) Set the shared server so point-in-time history and log archives are kept for at most 24 hours (or turned off), replicas apply deletions, statement logging is off and error logging is terse. A configuration check in Build and Test reads these settings. Reason: it is free, and the other schemas on that server do not need longer history because they keep no backups either.
B. Put the session store on its own server instance with these settings, leaving the shared server free to keep longer history. Better isolation, but one more instance to run, and it may be a paid need.
X. Other (please specify)

[Answer]: A

## Q4. The sweep's tuning values

The requirements fix the constraints. Each run is shorter than its 60 s interval. The claim lasts longer than one attempt plus one wait (26 s). Each stuck session is retried at least once in 5 runs with 100 stuck. New endings get a first attempt within 2 minutes.

A. (Recommended) Keep today's values: a 2-minute claim, 10 endings at once with 5 kept for new ones, no new attempt after 45 s, at most 15 s per session per run. Reason: they meet every constraint with room to spare, and they keep the load on a failing owner low.
B. 20 endings at once with 10 kept for new ones. A backlog of 100 stuck sessions clears about twice as fast, but it needs about 22 connections for the worker and doubles the calls to a failing owner.
C. 5 endings at once with 3 kept for new ones. Lighter, but 100 stuck sessions would be retried only about once in 10 runs, which breaks NFR3.6.
X. Other (please specify)

[Answer]: A

## Assumptions & Open Questions

- The store product, worker host, logging service and alerting service are chosen with hosting (OQ2); Infrastructure Design maps the design onto them. [assumption]
- The founder items from NFR Requirements stay open for the approval step. They are the wording approval (OQ6), the AS5 counsel check, the Q8 A beta decline, the third beta screen, the "has passed away" wording, the lock residual (R-01), the stored-record residual (R-02), Discard and "I'm done" never refused (R-06), the whole-server copy settings (R-10), the 8 s record window, the BR6.4 cadence, the 503 before the ending write, and the other owners' clean-up after a store loss (R-11). [assumption]

## Summary of answers

- **Q1, the carried points (A).** The six fixes listed under "Open points" are applied in this design, each named with its review ID: R-12 (`checkChunk` takes the first bytes, uses document-intake's format detection and refusal codes, keeps marking unsupported files `refused`, and is carried to Code Generation as an explicit item), R-05 (the rate count has a cascading foreign key to the session), R-13 ("Start a new check" stops waiting at 7 s; a retried "I'm done" on an ENDING session is answered 202), R-14 (a claim is released only after the attempt in flight is recorded), R-15 (`lastAttemptAt` is set whenever a runner starts, cancel included) and R-16 (counters are emitted and deleted in one transaction; the surge sums ten one-minute counters; NFR3.1 and NFR18.1 count the same routes).
- **Q2, other owners' rows (A).** Each owner gets its own schema on the session server, created by its own migrations and reachable only by its own role; one shared `GuardedSessionStore` library in the contracts unit; the sweep removes expired rows through one server-side function per schema that returns no values.
- **Q3, copies (A).** The shared server keeps point-in-time history and log archives for at most 24 hours (or none), replicas apply deletions, statement logging is off and error logging is terse; a configuration check in Build and Test reads these settings.
- **Q4, sweep tuning (A).** A 2-minute claim, 10 endings at once with 5 kept for new ones, no new attempt after 45 s, at most 15 s per session per run.
- **Applied directly:** the connection pools (5 per app process, 12 for the worker's session-privacy jobs), one counter row per minute, and the operator commands on the worker host.

## Consolidated Summary Confirmation

Does this all look correct before I generate the artifact?

- Looks correct
- Request changes

[Answer]: Looks correct

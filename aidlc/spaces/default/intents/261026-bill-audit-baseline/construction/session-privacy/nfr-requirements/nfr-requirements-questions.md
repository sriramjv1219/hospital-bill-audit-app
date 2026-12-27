# NFR Requirements Questions — session-privacy (U2)

session-privacy runs each family's one check session. It shows the notice, records consent, declarations and the storage answer, keeps the idle clock (warning at 25 minutes, end at 30, a 2-hour ceiling), and ends every session by cancelling its job, storing the consented record when allowed, and asking every owner to delete the session's data. Its design is in `construction/session-privacy/functional-design/` (rules BR1 to BR11, workflows W1 to W14, change notes CN-SP1 to CN-SP16). This stage turns the inception non-functional requirements (NFR1 to NFR21) into measurable targets for this unit and picks its technology. The unit is tagged a service unit, so all five requirement areas apply. Most of what it needs is already settled upstream, so only the gaps below are asked.

## Already settled (not asked again)

- Idle limits: warning at 25 minutes, end at 30, "Keep going" resets the clock (G-10, FR2.8). Keep-alive at most once per 60 s; status and progress polling never count as activity (D-CD2, CN-SP9). The 2-hour ceiling from the later of last activity and the end of preparation (CN-SP16, FD Q3 A).
- The idle sweep runs every 60 s on case-processing's worker under the store-held run lock (D-CD13, CN-1, CN-CP8). A session is marked as ending within 31 minutes of its last activity while runs are on time; each missed run adds up to a minute and raises `alert.scheduled-job-missed` (W10).
- Time limits and retries from Contract Design: any store call 5 s with up to 3 retries; owner deletion 10 s per attempt; consented record 10 s per attempt; beta hand-over 30 s (time-limit table, `contracts/server/retry/policies.ts`). The family-facing end answers within 10 s and says truthfully whether deletion is confirmed (BR7.4, CN-SP12). A session still ending after 1 hour pages the builder; hand-run deletion within 1 day (BR6.7, BR6.8, feedback-insights NFR3.9).
- The cookie `hbc_session` is `HttpOnly; Secure; SameSite=Lax`, path `/`, no lifetime (it ends with the browser), never in a URL; the staff cookie is separate (C1, `contracts/server/routes/cookie.ts`). Every state-changing route checks Origin (D-CD8) and every answer is `Cache-Control: no-store` (FR2.10). REST route handlers described with OpenAPI.
- Session IDs are opaque, typed, at least 128 bits (CN-3). Every operation returns `Result`; the browser sees only catalogue text (D-CD5, CN-2). Inputs are checked with strict zod schemas (contracts TS-1).
- Logging: pino behind the allow-list wrapper, closed event and alert lists, the marker test, and no session ID, cookie value or answer value anywhere outside the store (contracts NFR8.1, TS-3; BR1.4, BR11.1, CN-SP13).
- Alerts: the builder owns every alert and is paged for each; the founder gets a weekly summary; each unit has one dashboard; absence alerts are rules in the service chosen with hosting, and its paid need is stated then (case-processing NFR18.2 to NFR18.5, document-intake TS-10).
- Availability: the family service's 99.5% a month, measured as a good-call ratio plus the external probe (NFR3, case-processing NFR3.1).
- The record store is PostgreSQL-compatible, reached with `pg`, one schema per unit with its own least-privilege roles and migrations under `migrations/<unit>/`, encrypted at rest and over TLS 1.2 or later, with a server-side statement time limit (NFR7; case-processing TS-1, NFR7.1, NFR7.2; feedback-insights TS-2). The product is chosen with hosting (OQ2); Vercel is a working assumption only.
- A worker deploy without overlap can leave a session about 33 minutes idle instead of 31; that gap is already listed for the founder under case-processing NFR3.5.
- Tests: Jest, Playwright and fast-check; store tests on real PostgreSQL in throwaway containers; separate-process tests for crashes and late writes; a fake clock for timers; synthetic bills only; at least 80% coverage (NFR20, case-processing TS-9). Next.js usage reporting is off (NFR21).
- No real bill reaches any environment until the founder decides residency (NFR9). No abuse controls at launch; identity-free abuse controls are Phase 1.5 (AS3).
- Free tools are preferred in every choice. Where only a paid option exists, this file says so.

Applied directly as requirements (one sensible resolution each, listed in the artifacts):

- **Response targets**, measured at the server at the 95th percentile at the 10x load: `resolveSession` within 50 ms, because it runs in front of every family request, including progress every 3 s (case-processing allows progress 200 ms); `GET /session/status` within 100 ms; every other session route within 200 ms, except the end routes (`DELETE /session`, `POST /session/finish`), which answer within the settled 10 s; a sweep run within 55 s.
- **Sizing at 10 times pilot volume:** about 10,000 sessions a month, a busy hour at 4 times the average (about 55 new sessions an hour), as case-processing and document-intake sized it. The store must hold at least 10 times the busy hour's live sessions (about 600) without slowing.
- **No backups of the session store.** Sessions live at most about 31 minutes idle (or 2 hours while a report is prepared), then everything is deleted. If the store is lost, an empty store with the current schema is in place within 2 hours, as for document-intake (NFR3.2) and case-processing (NFR3.10). Every live session ends with it, and families start a new check. No backup, snapshot or replica copy may outlive a deletion by more than 24 hours, and replicas apply deletions (feedback-insights NFR8.6).
- **Store roles:** the app's role and the worker's role can read and write only this unit's schema, with the operations each needs; neither can drop or alter tables. Nothing logs statements, query values or keys for session rows (feedback-insights NFR8.6).
- **Timer and deletion tests:** the warning at 1500 s and not at 1499, the end at 1800 s, the ceiling at 7200 s, the keep-alive limit and the sweep's 31-minute bound are tested with a fake clock; a crash during an ending is tested in a separate process and the sweep finishes it from recorded progress.

## Q1. How to handle the points carried from the Functional Design review

The Functional Design passed its second review (review-02.md), with one major and six minor points left open. The design was frozen once it passed, so they could not be fixed there:

- **R-11 (Major):** the sweep continues ending sessions oldest first, at most 10 at once, with no new attempt after 45 s. During a long outage of one owner, the stuck sessions are always the oldest and come back each run, so with about a hundred of them, newer sessions are never reached: their job is not cancelled and their other owners do not delete for as long as the outage lasts.
- **R-06:** when a session reaches the 2-hour ceiling on its last activity alone, the sweep skips `preparationStatus`, so a session whose report finished a few minutes earlier can be ended without its full 25 and 30 minutes.
- **R-12:** the 2-minute claim on an ending session is not released after a failed attempt, so the next run 60 s later skips it and "once per sweep run" does not happen.
- **R-13:** the answers are locked before the first chunk is checked, so a refused first chunk (wrong offset, unknown file, unsupported format) leaves them locked, although the founder chose "answers lock after the first accepted file" (FD Q2 A).
- **R-14:** a Discard that arrives between feedback-insights' token write and its record write still stores the record, because the record write checks no closed marker. The design states a smaller window than the code gives.
- **R-15:** "Start a new check" on a session already past 30 minutes idle replaces the cookie but leaves the old session to the sweep, which ends it as idle and may store its record, although the family confirmed "This will delete your current check".
- **R-03:** the probe route `POST /probe/session` records consent without the new version IDs, and `contracts/server/schemas/requests.ts` is missing from the list of files the breaking changes touch; other end-to-end specs may post the old consent shape.

A. (Recommended) Settle these here as requirements:
   - R-11: the sweep tries ending sessions that have never had an attempt first (oldest first), then the rest by least recent attempt. At the 10x load, with one owner down and a backlog of 100 stuck sessions, every newly ended session has its first attempt (job cancel and every healthy owner's deletion) within 2 minutes of being marked as ending. A Build and Test check reproduces that backlog.
   - R-06: the sweep asks `preparationStatus` for every due session and applies the idle limits and the ceiling to the later of last activity and the end of preparation; it uses last activity alone only when that call fails.
   - R-12: a runner releases the claim whenever it stops on a session that is not finished (an owner still failing, or the 45 s reached), so the next run retries it.
   - R-13: a first chunk that is refused leaves the answers unlocked, so the lock matches "after the first accepted file".
   - R-14: the consented-record write in feedback-insights also refuses once the session's deletion has started, by a change note entered in Code Generation, so the window stated in the design is the true one (a record whose write was already accepted).
   - R-15: "Start a new check" on an over-idle session ends the old one as discarded, so its record is never stored.
   - R-03: carried to Code Generation as explicit items: the probe route sends the current version IDs, `requests.ts` joins the list, and every end-to-end spec is checked for the old consent shape.

   Reason: each settled point is a measurable privacy or deletion guarantee that tests can check, and R-03 is a build-time edit list.
B. Reopen the Functional Design to fix all of them there, with a third design review.
C. Carry every point to Code Generation unchanged.
X. Other (please specify)

[Answer]: A

## Q2. Where the session store lives

No real session store exists yet: the stand-in keeps sessions in memory. Other units have left this choice to session-privacy. feedback-insights needs its guarded operations (`GuardedSessionStore`) to run atomically on the server in this store, with an expiry on its rows (feedback-insights NFR8.6, its infrastructure specification). The store needs one-session conditional writes, a query of active sessions by last activity and of ending sessions by claim expiry, and a deadline on every call (BR1.6).

A. (Recommended) A `session_privacy` schema on the same PostgreSQL-compatible server as document-intake and case-processing, with its own roles. The guarded operations feedback-insights needs are built on it as server-side transactions, and expired rows are removed by the sweep. Reason: it is free, it gives real transactions for the conditional writes and the claim, the worker and the app already reach that server, and it adds no new product or data-processing check.
B. A separate PostgreSQL database only for session data. Stronger isolation, but one more database to run, size and secure, and the guarded operations still need the same work.
C. A hosted key-value store (for example Redis). Native row expiry, but a new product and a new data processor to check, weaker multi-row transactions and server-side cancellation, and likely a paid plan at the 10x size.
X. Other (please specify)

[Answer]: A

## Q3. Limits on how often session routes can be called

The design leaves rate limits on the keep-alive and other session routes to this stage (FD Assumptions, CN-37). `POST /session` has no cookie yet, so it cannot be counted per session; counting it by network address would need an IP address, which this unit never stores. No abuse controls are planned for launch (AS3).

A. (Recommended) Each session may make at most 60 calls a minute across session-privacy's state-changing routes (consent, declarations, beta consent, storage answer, keep-alive, finish, discard), counted in the session store in a fixed one-minute window; further calls get 429 `RATE_LIMITED`. `POST /session` is not limited at launch, but a new alert, `alert.session-privacy.start-surge`, fires when more than 300 sessions start in 10 minutes (about 25 times the busy hour), added by a change note. Reason: it follows the per-session limits other units chose, a real family sends a handful of these calls a minute, and the surge alert warns of misuse without storing anything about the visitor.
B. The same per-session limit, with no alert on session starts. Simplest, but a flood of new sessions would only show as load.
C. No limits on session-privacy's routes at launch. Least work, but a single page script could flood the store with keep-alives.
X. Other (please specify)

[Answer]: A

## Q4. Whether a session has an absolute maximum length

Today a session that keeps being used never ends by itself: only 30 minutes without activity, the 2-hour ceiling while a report is prepared, Finish or Discard end it (FR2.8 as written).

A. (Recommended) No absolute maximum. Reason: activity needs a real tap, scroll or keypress (BR5.2), so a session only stays open while a person is working on it, and a fixed cap could cut off a family reviewing a long bill.
B. An absolute maximum of 8 hours from the start, after which the session ends as idle. Bounds how long any data can live, but adds a timer, a warning and wording that the product does not have.
C. An absolute maximum of 4 hours from the start, with the same consequences as B and a higher chance of cutting off a real family.
X. Other (please specify)

[Answer]: A

## Assumptions & Open Questions

- The record store product, the worker host, the logging service and the alerting service are chosen with hosting (OQ2). This stage records what each must provide. [assumption]
- The 10x sizing uses the arrival model case-processing and document-intake used: about 10,000 checks a month, one session each, a busy hour of 4 times the average. [assumption]
- The claim length (2 minutes) and the sweep limits (10 at once, 45 s) are tuned in NFR Design, keeping each run shorter than its 60 s interval and the claim longer than one attempt plus one wait (BR5.7, BR6.6). [assumption]
- Founder items carried from the Functional Design, for the approval step: approval of the notice, consent, declaration and beta wording (OQ6, FR1.12); a counsel check that a parent's declaration is enough for a minor (AS5); a beta tester who declines can still run a check (FD Q8 A) although AC9.5.1 says upload is blocked until they agree; the third beta screen against AC1.1.5's two-screen limit; the "has passed away" wording for an authorised representative or a professional helping the family; and nothing family-facing (warning, keep-alive, storage answer) works until family-ui (U8) is built.

## Summary of answers

- **Q1, the carried design points (A).** Settled here as requirements:
  - R-11: the sweep tries never-attempted ending sessions first (oldest first), then the rest by least recent attempt. At the 10x load, with one owner down and 100 stuck sessions, every newly ended session has its first attempt within 2 minutes of being marked as ending; a Build and Test check reproduces that backlog.
  - R-06: the sweep asks `preparationStatus` for every due session and uses the later of last activity and the end of preparation; last activity alone only when that call fails.
  - R-12: a runner releases the claim whenever it stops on an unfinished session, so the next run retries it.
  - R-13: a refused first chunk leaves the answers unlocked.
  - R-14: feedback-insights' consented-record write also refuses once deletion has started, by a change note entered in Code Generation.
  - R-15: "Start a new check" on an over-idle session ends the old one as discarded, so its record is never stored.
  - R-03: carried to Code Generation as explicit items (probe route version IDs, `requests.ts` in the list, every end-to-end spec checked for the old consent shape).
- **Q2, the session store (A).** A `session_privacy` schema with its own roles on the same PostgreSQL-compatible server as document-intake and case-processing. feedback-insights' guarded operations are built on it as server-side transactions; the sweep removes expired rows.
- **Q3, call limits (A).** At most 60 calls a minute per session across session-privacy's state-changing routes, counted in the store in a fixed one-minute window, then 429 `RATE_LIMITED`. `POST /session` is not limited; `alert.session-privacy.start-surge` fires when more than 300 sessions start in 10 minutes, added by a change note.
- **Q4, maximum length (A).** No absolute maximum; a session ends after 30 minutes idle, at the 2-hour ceiling while a report is prepared, or on Finish or Discard.
- **Applied directly:** the points listed under "Applied directly as requirements" above.

## Consolidated Summary Confirmation

Does this all look correct before I generate the artifact?

- Looks correct
- Request changes

[Answer]: Looks correct

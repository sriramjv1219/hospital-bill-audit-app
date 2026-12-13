# NFR Design Questions — feedback-insights (U7)

NFR Design turns the unit's requirements (`construction/feedback-insights/nfr-requirements/`, NFR1.1 to NFR21.1) into patterns and logical components. Almost everything is settled already, by the requirements, the functional design and the tech-stack decisions (TS-1 to TS-9). Only the gaps below are asked.

## Carried from NFR Requirements

The NFR Requirements check passed at iteration 2. It left four points that could not be applied there, because the documents are frozen once the check passes (`nfr-requirements/reviews/review-02.md`):

- **R-10 (Major):** the atomic token write needs the keyed-store interface to offer a conditional write and a time limit. No change note records this yet.
- **R-09:** the 4 s server-side limit is stated for "each role". It must be 15 s for the reader.
- **R-11:** the per-session rate counter is written outside the late-write guard, and it does not expire.
- **R-12:** no role can read the counts behind the "records past due" metric.

Q1 asks how to handle them.

## Already settled (not asked again)

- The record store is its own PostgreSQL-compatible database with three roles and no backups. Restore history is at most 24 hours. Statement logging is off (NFR7.2, NFR7.3, NFR3.7, TS-1).
- A store attempt answers within 10 s. Each call inside it has 5 s and no retries, and a record-store query also has a server-side `statement_timeout`. The token write is refused once deletion has started. Session deletion waits at most 5 s for the guard, then deletes in the remaining 5 s (NFR3.3).
- The quality view is counted in the store on each request: 5 s at the 95th percentile at 150,000 records, stopped at 15 s, with no partial counts (NFR1.2, Q4 A of NFR Requirements).
- Alerts page the builder, and the founder gets a weekly summary. The outside check is an absence alert in the log service (NFR18.2, NFR18.3).
- Free tools are preferred, and a paid-only need is stated. The AWS knowledge files in this stage's context are used only for their general pillars (security, reliability, cost). Hosting is not decided, and no design here depends on AWS.

Applied directly as design decisions (one sensible resolution each, listed in the artifacts):

- **Connection pools.** Each process has one small pool per record-store role it holds:
  - the web app: writer at most 5 connections, reader at most 2;
  - the worker: writer at most 2, deletion role at most 2.

  Getting a connection waits at most 1 s, inside the 5 s call limit. Idle connections close after 10 minutes. Separate pools per role act as bulkheads, so a slow quality view cannot hold back a store attempt at close.
- **No circuit breaker.** Every call already has a short limit and a small pool. A failed feedback call fails on its own and never blocks the check (NFR1.3). The feedback path is degraded, not protected by a breaker: the family can retry.
- **Hiding expired records.** Every read filters on `deleteBy` after the clock time. The clock is the injected application clock, passed as a query parameter, so tests control time (AC7.7.1). The database clock is not used.
- **Deletion in batches.** The deletion job calls `delete_due_records(now, 500)` repeatedly until it deletes fewer than 500 records. Each call is one short statement under the 4 s limit.
- **Family route headers.** The routes take and return JSON only, with `Cache-Control: no-store` and `X-Content-Type-Options: nosniff`. There are no pages here: the screens and their `Content-Security-Policy` belong to family-ui.
- **Correlation.** The route layer makes a request ID and puts it on every log event of the request. A job run uses the job runner's run. No session ID, record ID or token is logged (NFR7.6).

## Q1. How to handle the four points carried from NFR Requirements

A. (Recommended) Settle all four in this design and list them as decisions:
   - **R-10:** change note CN-FI12 adds two things to the contracts keyed store: a conditional write that is refused once the owner's ClosedSessionMarker is set, and a time limit on every call. contracts BR5.9 already places the marker in the owner's store and keeps it 24 hours.
   - **R-09:** the reader's limit is 15 s, and the writer's and deletion role's are 4 s.
   - **R-11:** the rate counter is written through that conditional write, keyed by session and minute, and expires after 2 minutes.
   - **R-12:** the deletion role gains two counting functions, and the job publishes their results after each run.

   The NFR Requirements wording is then corrected at the approval gate, together with the Functional Design's R-17 and R-18.

   Reason: each point has one clear fix that this stage is the place to design, and recording them now keeps them from being lost.
B. Leave all four for the approval gate, and design around the NFR Requirements wording as it stands. Reason: this stage stays smaller, but it would design a reader limit that is known to be wrong, and the gate would carry one more Major.
X. Other (please specify)

[Answer]: A

## Q2. How the quality view reads findings fast enough

The quality view groups up to 150,000 records, each with up to 50 findings: about 7.5 million findings at the 10-times case. They must be grouped in under 5 s at the 95th percentile. Today the findings sit inside each record as a JSON list. Grouping them means unpacking every list on every request.

A. (Recommended) Keep the JSON record as the record of truth. In the same insert, also write one plain row per finding into a findings table, with the record ID, check ID, rating, reason and the record's group keys, and one row per procedure into a procedures table. Both are deleted together with the record (`ON DELETE CASCADE`), so retention is unchanged, and the grouping becomes an ordinary indexed count. Reason: it meets 5 s with room at the 10-times case. It is still raw per-record data, not a summary table (scalability approach), and it adds no new field and no time.
B. Keep only the JSON record and unpack the lists in the query. Test at 150,000 records, and move to A only if the target is missed. Reason: one table and one write, but the unpacking is likely to take several seconds at the 10-times case, so the change may be needed in the pilot anyway.
C. Keep a running count per group, updated on each insert and delete. Reason: the fastest reads, but it is a summary table, which the requirements rule out without a new decision, and every delete must update the counts correctly.
X. Other (please specify)

[Answer]: A

## Q3. How the Insurance Check total reaches the founder each month

NFR3.7 says the total, a single number, is copied to the founder's own records once a month, so a lost store loses at most a month of it. Nothing yet says how the copy is made.

A. (Recommended) A command on the builder's machine prints the total, using the reader credential the builder already holds for the other set-up commands. On the first working day of each month, a recurring ticket reminds the builder, who sends the number to the founder. Reason: free, no new outbound call or email service, and nothing new in the app; a missed month is caught by the ticket.
B. A monthly job in the worker writes the total as a log event with the count, and the log service keeps it. Reason: automatic, but it needs a new event in the contracts' closed list, and the log service keeps lines for only 30 days, so the founder must still copy it.
C. Show the total on the internal quality view, and the founder copies it monthly. Reason: no command, but it adds a field to the `GroupedRatings` shape (CN-FI5) and work in test-set-quality and internal-ui, both still unbuilt.
X. Other (please specify)

[Answer]: A

## Assumptions & Open Questions

- The store product, the host's limits and the log and alert service are named in Infrastructure Design (OQ2). [assumption]
- The session store is session-privacy's (U2, not designed yet). The conditional write and time limit of Q1 A are interface requirements on it, built in the contracts code with this unit's Bolt (D-CD4). [assumption]

## Summary of answers

Answers used for the feedback-insights NFR design:

- **Q1, carried points (A).** All four are settled in this design.
  - R-10: change note CN-FI12 adds two things to the contracts keyed store: a conditional write that is refused once the owner's ClosedSessionMarker is set, and a time limit on every call.
  - R-09: the reader's limit is 15 s; the writer's and deletion role's are 4 s.
  - R-11: the rate counter goes through the conditional write, keyed by session and minute, and expires after 2 minutes.
  - R-12: the deletion role gains two counting functions, and the job publishes their results after each run.

  The NFR Requirements wording is corrected at the approval gate, with R-17 and R-18.
- **Q2, quality view (A).** The JSON record stays the record of truth. In the same insert, one row per finding and one per procedure are written into plain tables, deleted with the record (`ON DELETE CASCADE`). The grouping is an indexed count.
- **Q3, monthly total (A).** A command on the builder's machine prints the total with the reader credential. A recurring ticket on the first working day of each month reminds the builder to send it to the founder.
- **Applied directly:** the points under "Applied directly as design decisions" above (pools per role, no circuit breaker, the injected clock for hiding expired records, batched deletion, the family route headers, correlation by request ID).

## Consolidated Summary Confirmation

Does this all look correct before I generate the artifact?

- Looks correct
- Request changes

[Answer]: Looks correct

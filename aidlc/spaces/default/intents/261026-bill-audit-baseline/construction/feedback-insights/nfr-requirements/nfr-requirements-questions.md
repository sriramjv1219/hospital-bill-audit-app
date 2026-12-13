# NFR Requirements Questions — feedback-insights (U7)

feedback-insights holds the family's ratings, the plan answer and the Insurance Check count during a session. With consent, it also stores a de-identified record at close, deletes it 90 days later and gives staff a grouped view of the ratings. Its design is in `construction/feedback-insights/functional-design/` (rules BR1 to BR8). This stage turns the inception non-functional requirements (NFR1 to NFR21) into measurable targets for this unit and picks its technology. The unit is tagged a service unit, so all five requirement areas apply. Most of what it needs is already settled upstream, so only the gaps below are asked.

## Already settled (not asked again)

- Every store is encrypted at rest and every connection uses TLS (NFR7).
- Personal and health data are stored and processed where the founder decides, and no real bill reaches any environment until then (NFR9).
- Hosting is not decided. Vercel is a working assumption only, so no requirement here depends on one host. The store product, the scheduler and the alerting service are chosen with hosting (OQ2).
- Code coverage is at least 80% with Jest and Playwright on synthetic data only (NFR20). Next.js usage reporting is off (NFR21).
- Every component reports at least one health metric and one error-rate metric (NFR18, `phases/operation.md`).
- Retention and what the record holds come from Functional Design: the record is kept 90 days from its storing hour (Q4 C, Q4a A), it holds only the listed fields (BR5), and the quality view hides groups under 5 records (BR7.3).
- Time limits from Contract Design: storing the record at close takes at most 10 s, with up to 3 retries by session-privacy (`CONSENTED_RECORD_POLICY`). Session deletion takes at most 10 s per owner, with up to 5 retries.
- Logs use only the contracts' closed lists of events, steps and reason codes, with codes and counts only (BR8).
- Free tools are preferred in every choice, and where only a paid option exists, this file says so.

Applied directly as requirements (one sensible resolution each, listed in the artifacts):

- The family's feedback calls (rate, clear, plan, Insurance Check) answer within 300 ms at the 95th percentile and 1 s at the 99th, measured at the server. They are part of the family service, so they share its 99.5% monthly availability (NFR3). A failed feedback call never stops or slows the check itself.
- The quality view is an internal tool, so it targets 99% availability each calendar month, the same as rules-access.
- Each family session may make up to 60 feedback calls a minute. Excess calls get HTTP 429. A family rates at most a few dozen findings, so this limit only stops scripted abuse.
- Sizing: the pilot plans about 10,000 audits a month (NFR14). Assuming at most half the families consent, that is up to 5,000 records a month, or about 15,000 records held at once over 90 days. The 10-times case (NFR14) is up to 150,000 records held at once, each with up to 200 lines and 50 findings.
- The record store gets its own credentials and its own logical database, separate from the session store (ADR-008). The app's account for it may insert, read and delete records, but never update one.
- No store-level time sits next to a record or the total: no created-at or updated-at columns, record IDs are random (never a sequence), and reads never return rows in write order (functional-spec section 11).
- Metrics: feedback call counts and errors per operation, Insurance Check total, records stored, dropped and nothing-to-store, record store size, deletion run time, records deleted and records past due, quality-view time and errors. Every metric is a count or a time. None carries a session ID, a record ID or a finding ID.

## Q1. How to handle the two points carried from the Functional Design review

The Functional Design passed its review (review-04.md) with two minor points that could not be fixed there, because the design was frozen once it passed:

- **R-17:** The design says session deletion never waits longer than 8 s for a store attempt. But one attempt makes up to three store calls in a row (reading, saving the write token, saving the record), so it can hold deletion back for about 24 s.
- **R-18:** One sentence in change note CN-FI1 is garbled, and scenario S22 is listed out of order.

The timing is a non-functional matter, so this stage can settle R-17 as a requirement. The design shows a per-call limit of 8 s with no retries. The Contract Design rule for store calls is 5 s per call, with up to 3 short retries.

A. (Recommended) Settle R-17 here as a requirement. Each store call inside a store attempt has the contracts' 5 s limit but makes no retries of its own, because session-privacy already retries the whole attempt. Once the attempt has answered (at the latest at 10 s), it starts no further store call. So session deletion waits only for the one call still in flight: at most 5 s, inside deletion's own 10 s limit. The Functional Design wording (BR4.1, functional-spec section 6, S19, and the R-18 cosmetic points) is corrected at the Functional Design approval, where the review points are raised anyway. Reason: it gives a true, testable bound now, keeps the contracts' 5 s limit, and avoids reopening the Functional Design of every unit.
B. Settle R-17 here, but keep the design's 8 s per call. Reason: no change to the number in the design, but 8 s goes beyond the contracts' 5 s store-call limit with no stated reason, and deletion could wait up to 8 s.
C. Leave both points as they are and only note them for the Functional Design approval. Reason: least work now, but code generation would start from a time bound that is known to be wrong.
X. Other (please specify)

[Answer]: A

## Q2. Which kind of store holds the stored records and the Insurance Check total

The records must be written whole or not at all, with an insert that does nothing when the ID already exists (BR5.9). Expired records are deleted in batches every minute (BR6.4), and the quality view counts by group (BR7). The ratings, plan answer, flag and write token are session data and live in the session store, chosen by session-privacy with hosting. This question is only about the long-lived records and the total. Hosting is not decided, so only the kind of store is chosen here; the product comes with Infrastructure Design. Free tiers are preferred.

A. (Recommended) A relational store, PostgreSQL-compatible: the same kind rules-access chose, as a separate logical database with its own credentials. Records go in a table keyed by the random record ID, with an index on the delete-by time. Lines and findings are kept as JSON inside the record row. Reason: insert-if-absent, atomic increments and batch deletes by time are built in. The grouped counts can be computed in the store, several hosts offer a free tier, and one store kind means one backup and one monitoring set-up for the builder.
B. A document store, with one document per record. Reason: the record is naturally one document, but batch deletes by time and grouped counts are weaker, and the free offers are more limited.
C. The same store and database as the session data. Reason: one less thing to run, but ADR-008 requires that nothing links a record to a session, and sharing the database with the session tables weakens that separation.
X. Other (please specify)

[Answer]: A

## Q3. Whether the stored records are backed up

The records are de-identified quality data, and no family's check depends on them. Families are told the records are deleted after 90 days (FR2.9). A backup made on day 89 that is kept for 30 days would hold the record well past that promise. Losing the records would lose quality insights only. Losing the Insurance Check total would lose a demand signal for Phase 2.

A. (Recommended) Make no backups of the records. If the chosen store product keeps its own restore history that cannot be turned off, it is set to the shortest period it allows, at most 24 hours, and that is stated in the privacy notice. The Insurance Check total is copied to the founder's own records once a month (a single number). Loss of records is accepted. If the store is lost, an empty store is created within 1 day. Reason: it keeps the 90-day promise exact, costs nothing, and what could be lost does not affect any family.
B. A daily backup kept for 7 days, with the privacy notice saying records are gone from backups within 97 days. Reason: insights survive a store loss, but the promise becomes 97 days and needs counsel's agreement.
C. A daily backup kept for 30 days. Reason: the usual default, but records would outlive the 90-day promise by up to a month.
X. Other (please specify)

[Answer]: A

## Q4. How fast the quality view must be, and how it is computed

test-set-quality shows the grouped ratings to staff (BR7). At the 10-times case there can be about 150,000 records held at once. The view is used by at most 5 staff, a few times a week.

A. (Recommended) Compute the view on each request, in the store, from the records' findings only (lines are never read). Targets: answered within 5 s at the 95th percentile at 150,000 records, with a hard limit of 15 s, after which the view answers `INTERNAL` and shows an error with no partial counts. Reason: the counts are always current and need no extra stored table, and 5 s is fine for a staff page opened a few times a week.
B. Keep a summary table that a scheduled job rebuilds every hour, and read that. Reason: fast to open, but the counts can be up to an hour old, and it adds a second job and a second copy of grouped data to protect and delete.
C. Compute on each request in the app, after reading every record. Reason: simplest code, but it moves every record (with its lines) into memory, which is slow and wasteful at 150,000 records.
X. Other (please specify)

[Answer]: A

## Q5. Who gets the alerts, and where the outside "deletion job has not run" check lives

Functional Design left two points here (functional-spec section 11). First, who receives this unit's alerts: `alert.scheduled-job-failed`, `alert.scheduled-job-missed`, `alert.consented-record-dropped`, and the outside check that fires when the deletion job has not run for 5 minutes. Second, where that outside check runs. The team is one builder plus the founder. The alerting service is chosen with hosting (OQ2).

A. (Recommended) The builder is the owner and receives every alert as a page (a phone notification). The founder gets a weekly summary of dropped records and failed runs. The outside check is an absence alert in the log and alert service chosen with hosting: it fires when no `scheduled-job.ran` line for step `consented-record-deletion` has appeared for 5 minutes. The chosen service must support absence alerts on its free plan, or the paid need is stated when it is chosen. Reason: one person who can act gets the pages, the founder sees the trend, and the check reads the log line the design already writes, so the worker needs no new outbound call.
B. The same owner and pages, but the outside check is a heartbeat: after each successful run, the worker calls a free cron-monitoring service, which alerts when no call arrives for 5 minutes. Reason: works whatever log service is chosen, but adds a vendor and an outbound call from the worker, and the design would change from a log line to a ping.
C. Both the builder and the founder receive every page. Reason: no single point of failure, but the founder is paged for things only the builder can fix.
X. Other (please specify)

[Answer]: A

## Assumptions & Open Questions

- The consent rate of half the families is an assumption for sizing only. The real rate is measured in the pilot, and the targets use the upper estimate.
- The store product, the alerting service and the log service are chosen with hosting (OQ2) in Infrastructure Design.
- Counsel review of ADR-008 (hospital and city kept as free text after the scrub, rare combinations) stays open from Functional Design.

## Summary of answers

Answers used for the feedback-insights NFR requirements (answered in guided mode):

- Q1, the carried review points: R-17 is settled here. Each store call inside a store attempt has the contracts' 5 s limit and no retries of its own. Once the attempt has answered (at the latest at 10 s), it starts no further store call, so session deletion waits at most 5 s for the one call still in flight. The Functional Design wording (BR4.1, functional-spec section 6, S19) and the R-18 points (the CN-FI1 sentence, the S22 order) are corrected at the Functional Design approval (A).
- Q2, the record store: a PostgreSQL-compatible relational store, as a separate logical database with its own credentials. Records are keyed by the random record ID and indexed on delete-by, with lines and findings as JSON in the row. The product is chosen with hosting (A).
- Q3, backups: no backups of the records. Any restore history the product cannot turn off is set to its shortest period, at most 24 hours, and the privacy notice says so. The Insurance Check total is copied to the founder's own records once a month. If the store is lost, an empty one is created within 1 day (A).
- Q4, the quality view: counted in the store on each request, from the records' findings only. It answers within 5 s at the 95th percentile at 150,000 records, with a hard limit of 15 s, after which it answers `INTERNAL` with no partial counts (A).
- Q5, alerts: the builder owns every alert and receives each as a page; the founder gets a weekly summary of dropped records and failed runs. The outside check is an absence alert in the log and alert service chosen with hosting, firing when no `scheduled-job.ran` line for step `consented-record-deletion` has appeared for 5 minutes. If the service's free plan lacks absence alerts, the paid need is stated when it is chosen (A).
- Applied directly: the points listed under "Applied directly as requirements" above.

## Consolidated Summary Confirmation

Does this all look correct before I generate the artifact?

- Looks correct
- Request changes

[Answer]: Looks correct

# Business Rules — feedback-insights (U7)

These rules govern the data in `entities.md`. They add to the contracts unit's rules (BR1 to BR10 in `construction/contracts/functional-design/rules.md`), which feedback-insights keeps in full: every operation returns a `Result`, money is whole paise, IDs are typed, and no bill content enters a log or an error.

## Sources

- Unit definition, the R-02 answer (drop and alert) and ADR-008: `inception/units-generation/unit-of-work.md`, U7, and `inception/domain-design/decisions.md`.
- Stories: `inception/user-stories/stories.md` (US6.4, US6.5, US6.6, US7.2, US7.7) and `inception/units-generation/unit-of-work-story-map.md`.
- C1 routes, C6 (`ScheduledJob`, `SessionDataOwner`), C7 `endSession`, C12, CN-1, CN-6, the time limits and the error codes: `inception/contract-design/contract-summary.md`.
- Requirements FR1.4, FR2.4 to FR2.6, FR2.9, FR12.1 to FR12.4, NFR8: `inception/requirements-analysis/requirements.md`.
- The extracts read at close: `consentedExtractOf` in `units/bill-analysis/views/views.ts`; `ConsentedFinding` in `contracts/server/schemas/reportContent.ts`.
- The shipped contracts code the rules rely on: the closed log, alert and step lists (`contracts/server/log/events.ts`), the validated labels (`contracts/server/log/logger.ts`), the retry policy `CONSENTED_RECORD_POLICY` (`contracts/server/retry/policies.ts`), the job runner (`contracts/server/jobs/scheduledJobs.ts`) and the session's `consentedRecordStep` (`contracts/server/schemas/shapes.ts`).
- Answers Q1 to Q6 and Q4a, and the decisions applied directly, in `functional-design-questions.md` in this folder; the R-02 repair choice (known-term lists) after review iteration 1 (`reviews/review-01.md`).

## Rules (source of truth)

```yaml
rules:
  # ---------- BR1 Ratings ----------
  - id: BR1.1
    statement: "A rating is one of helpful, not helpful or wrong."
    category: validation
    appliesTo: "FindingRating.rating; rateFinding"
    trigger: "rateFinding is called"
    logic: "IF rating is not one of helpful, not-helpful, wrong THEN refuse with VALIDATION_FAILED naming the field."
    violation: "Any other value is refused and nothing changes; a test sends each allowed value and one other value."
    source: "AC6.4.1; FR12.1"
  - id: BR1.2
    statement: "Only a finding in this session's current report can be rated."
    category: validation
    appliesTo: "FindingRating.findingId; rateFinding, clearRating"
    trigger: "rateFinding or clearRating is called"
    logic: "Read the finding IDs of the session from findings-report's consentedExtract. IF the finding ID is not among them, or the session has no report, THEN refuse with NOT_FOUND. A finding of another session is NOT_FOUND too, never a different error."
    violation: "A rating for an unknown finding, or for another session's finding, is refused and nothing is stored."
    source: "AC6.4.1; C12; contracts BR3.3 (cross-session NOT_FOUND)"
  - id: BR1.3
    statement: "A reason is optional, is one code from the fixed list, and must belong to the rating. Helpful takes no reason."
    category: validation
    appliesTo: "FindingRating.fixedReason"
    trigger: "rateFinding is called with a reason"
    logic: "IF rating is helpful AND a reason is given THEN refuse with VALIDATION_FAILED. IF the reason is not a RatingReason code, OR its rating is not the rating given, THEN refuse with VALIDATION_FAILED."
    violation: "'too-small' with wrong, 'amount-wrong' with not-helpful, any reason with helpful and any unknown code are each refused in a test."
    source: "Q2 A; AC6.4.1"
  - id: BR1.4
    statement: "The last answer counts. A new rating of the same finding replaces the earlier one, reason included."
    category: constraint
    appliesTo: "FindingRating"
    trigger: "rateFinding is called for a finding that already has a rating"
    logic: "Replace the row for (sessionId, findingId) in one write. A replacement without a reason removes the earlier reason."
    violation: "After two ratings of one finding, exactly one row exists and it holds the second."
    source: "Decision applied directly (last answer counts)"
  - id: BR1.5
    statement: "A family can clear a rating. Clearing a finding with no rating succeeds and changes nothing."
    category: constraint
    appliesTo: "FindingRating; clearRating"
    trigger: "clearRating is called"
    logic: "Delete the row for (sessionId, findingId) if it exists; answer success either way."
    violation: "After clearing, the finding has no rating and the stored record shows it unrated."
    source: "Decision applied directly (a rating can be cleared); change note CN-FI3"
  - id: BR1.6
    statement: "No free text is accepted with a rating."
    category: validation
    appliesTo: "rateFinding input"
    trigger: "rateFinding is called"
    logic: "The input holds only sessionId, findingId, rating and fixedReason; any other field is refused with VALIDATION_FAILED by the strict input schema."
    violation: "An input with a comment field is refused."
    source: "AC6.4.1; D-US19"

  # ---------- BR2 The plan answer ----------
  - id: BR2.1
    statement: "The plan answer is one code from the fixed list of five choices."
    category: validation
    appliesTo: "PlanAnswer.answer; recordPlan"
    trigger: "recordPlan is called"
    logic: "IF answer is not one of talk-to-billing-desk, ask-family-or-adviser, pay-as-billed, not-decided, something-else THEN refuse with VALIDATION_FAILED (the /plan route answers 422)."
    violation: "Each code is accepted and one other value is refused, in tests."
    source: "Q1 A; FR12.2; C1 /plan"
  - id: BR2.2
    statement: "The last plan answer counts."
    category: constraint
    appliesTo: "PlanAnswer"
    trigger: "recordPlan is called again"
    logic: "Replace the session's single PlanAnswer row."
    violation: "After two answers exactly one row exists and it holds the second."
    source: "Decision applied directly"
  - id: BR2.3
    statement: "The plan answer says only what the family plans to do next. No choice and no field asks whether an already-paid bill was revised, and no choice suggests withholding payment."
    category: policy
    appliesTo: "PlanChoice"
    trigger: "the fixed list is changed"
    logic: "A change to PlanChoice is a contract change (CN-FI4) and its labels pass findings-report's checkWording before release. No choice mentions revision of a paid bill, an insurer or a TPA, or withholding payment."
    violation: "A wording test runs every label through checkWording; a review of the list finds no revision question."
    source: "AC6.5.1; FR12.2; C10; AC4.13.1"

  # ---------- BR3 The Insurance Check count ----------
  - id: BR3.1
    statement: "A click counts only when the case's payment mode is cashless or reimbursement at the time of the click."
    category: policy
    appliesTo: "addInsuranceInterest"
    trigger: "addInsuranceInterest is called"
    logic: "Read the case with bill-analysis viewCase. IF paymentMode.value is cashless or reimbursement THEN go on to BR3.2; OTHERWISE (self-pay, missing, or no case) answer { counted: false } and store nothing."
    violation: "A self-pay case, a case with no payment mode and a session with no case each leave the total unchanged and no flag."
    source: "AC6.6.1; FR12.4; decision applied directly"
  - id: BR3.2
    statement: "Each session is counted at most once."
    category: constraint
    appliesTo: "InterestClickFlag; addInsuranceInterest"
    trigger: "an eligible click"
    logic: "Insert the session's InterestClickFlag only if absent. IF it was already present THEN answer { counted: false } and leave the total alone. IF it was inserted THEN increase the total (BR3.3) and answer { counted: true }."
    violation: "Two clicks in one session, one after the other or at the same moment, raise the total by exactly 1."
    source: "AC6.6.3"
  - id: BR3.3
    statement: "The total is increased by exactly one in a single atomic step."
    category: calculation
    appliesTo: "InsuranceInterestTotal.count"
    trigger: "a flag was inserted (BR3.2)"
    logic: "count = count + 1 as one atomic increment in the store, never read-then-write. IF the increment fails THEN delete the flag just inserted, so a later click can count, and answer the error (INTERNAL). A crash between the flag insert and the increment leaves the session uncounted; this small undercount is accepted, because over-counting is the failure AC6.6.3 forbids."
    violation: "Ten sessions clicking at once raise the total by exactly 10; a failed increment leaves neither the count nor the flag changed."
    source: "AC6.6.3; decision applied directly"
  - id: BR3.4
    statement: "The total is a single number with nothing else beside it."
    category: constraint
    appliesTo: "InsuranceInterestTotal"
    trigger: "always"
    logic: "The total row holds only count. No session ID, case ID, payment mode or time is written with it, and no log line for a click carries the session ID together with the count."
    violation: "A test reads the whole total row and finds one field."
    source: "AC6.6.2; FR12.4"

  # ---------- BR4 The session's own data ----------
  - id: BR4.1
    statement: "Once deletion of a session has started here, every write for it is refused."
    category: constraint
    appliesTo: "rateFinding, clearRating, recordPlan, addInsuranceInterest, storeConsentedRecord (the whole attempt, reads included)"
    trigger: "a write arrives after deleteSessionData has started for the session"
    logic: "The late-write guard is closed first in deleteSessionData, which then waits for every write already under way. A later rating, plan or click answers SESSION_INVALID and stores nothing. A store attempt that starts after deletion has started answers STORE_FAILED, logs nothing and writes no token and no record. A store attempt already under way holds the guard (beginWrite to endWrite) until all its store calls have settled, so deletion removes any token it wrote. Each store call aborts on its own 8 s timeout, so deletion never waits longer than that."
    violation: "A rating sent after deletion has started is refused and no row reappears; a slow store attempt overlapping deletion leaves no session-keyed row behind (S19, S20)."
    source: "CN-6; contracts BR5.9 (late-write guard)"
  - id: BR4.2
    statement: "deleteSessionData deletes all of the session's data in this unit and is safe to repeat."
    category: constraint
    appliesTo: "FindingRating, PlanAnswer, InterestClickFlag, RecordWriteToken"
    trigger: "session-privacy's endSession asks every SessionDataOwner to delete"
    logic: "Close the guard, delete every row of the four entities for the session, answer { deleted: true }. A repeat call answers the same. The Insurance Check total and stored records are never touched."
    violation: "After deletion, no row of the four entities exists for the session; the total and the record store are unchanged by it."
    source: "C6 SessionDataOwner; FR2.4; AC6.4.2; AC6.5.3; AC6.6.3"
  - id: BR4.3
    statement: "listSessionKeyedEntities names exactly the four session-keyed entities this unit owns."
    category: constraint
    appliesTo: "listSessionKeyedEntities"
    trigger: "the registry check at start-up and in tests"
    logic: "Answer FindingRating, PlanAnswer, InterestClickFlag, RecordWriteToken; the registry in contracts lists the same four for feedback-insights (CN-FI2)."
    violation: "The contracts registry test fails if the two lists differ."
    source: "contracts BR5.2 and BR5.3 (registry); CN-FI2"
  - id: BR4.4
    statement: "Without storage consent nothing from the session is kept. feedback-insights stores a record only when session-privacy asks."
    category: authorization
    appliesTo: "storeConsentedRecord"
    trigger: "session close"
    logic: "storeConsentedRecord is wired to session-privacy's endSession only, which calls it only when the reason is finished or idle and storage consent is yes. No other unit is given the operation. With no call, deleteSessionData removes the ratings and the plan answer and no record exists."
    violation: "A decline, no answer, and 'Discard everything' each end with no stored record and no session rows (session-privacy and feedback-insights tests together)."
    source: "AC6.4.2; AC6.5.3; AC7.2.2; AC7.2.6; C7; C12"

  # ---------- BR5 Building the stored record ----------
  - id: BR5.1
    statement: "The record holds only the listed fields."
    category: constraint
    appliesTo: "StoredCaseRecord, RecordLine, RecordFinding"
    trigger: "a record is built"
    logic: "The record is built field by field from the extracts, never by copying a whole input object; the record schema is strict and refuses any other field."
    violation: "A test feeds extracts with extra fields and finds none of them in the record."
    source: "AC7.2.3; D-US21; FR2.6"
  - id: BR5.2
    statement: "No session, case, line or finding ID survives in the record. Lines and findings get record-local refs."
    category: constraint
    appliesTo: "RecordLine.lineRef, RecordFinding.findingRef, RecordFinding.lineRefs"
    trigger: "a record is built"
    logic: "Number lines L1, L2, ... in bill and line order and findings F1, F2, ... in the order given; map each finding's line IDs to the refs; drop a line ID with no matching line."
    violation: "A test searches the stored record for every ID from the session and finds none."
    source: "ADR-008; decision applied directly"
  - id: BR5.3
    statement: "A line is dated by the day of the stay, never by calendar date."
    category: calculation
    appliesTo: "RecordLine.dayOfStay"
    trigger: "a record is built"
    logic: "IF admission date and service date both parse as calendar dates (BR5.8) THEN d = serviceDate - admissionDate in whole days; IF d >= 0 THEN dayOfStay = d + 1 ELSE 'before-admission'. OTHERWISE 'unknown'."
    violation: "Admission 3 March: a line of 3 March is day 1, 5 March day 3, 1 March 'before-admission', an undated line 'unknown'."
    source: "AC7.2.3; D-US21; decision applied directly"
  - id: BR5.4
    statement: "The stay is kept as admission month and length of stay."
    category: calculation
    appliesTo: "StoredCaseRecord.admissionMonth, lengthOfStay"
    trigger: "a record is built"
    logic: "admissionMonth = year and month of the admission date. lengthOfStay = dischargeDate - admissionDate in whole days (0 for a same-day stay). Leave out admissionMonth when the admission date does not parse; leave out lengthOfStay when either date does not parse or the result is negative."
    violation: "Admission 30 March, discharge 2 April: month 2026-03, length 3. Same day: 0. No discharge date: no length."
    source: "AC7.2.3; decision applied directly"
  - id: BR5.5
    statement: "No bill line text is stored."
    category: constraint
    appliesTo: "RecordLine.description"
    trigger: "a record is built"
    logic: "IF the line has a standard description (matched to the catalogue) THEN use it; OTHERWISE use 'Unmatched <category> line'. The line's description as read is never copied."
    violation: "A synthetic line 'Dr visit - Ramesh Kumar 9876543210' that is unmatched is stored as 'Unmatched Professional Fees line'."
    source: "Q3 A; AC7.2.4"
  - id: BR5.6
    statement: "Hospital and city are scrubbed, and a value that still looks like an identifier is left out."
    category: validation
    appliesTo: "StoredCaseRecord.hospital, city"
    trigger: "a record is built"
    logic: "1) Remove email addresses. 2) Remove every run that holds six or more digits, counting digits separated only by single spaces, hyphens, dots or slashes (this covers phone numbers, PIN codes and long ID numbers). 3) Collapse spaces and trim spaces and punctuation left at either end. 4) Leave the value out IF it is empty, holds four or more digits in a row, holds '@', holds a label word (UHID, MRN, IP, IPD, UID, Reg, Registration, Policy, Mobile, Phone, Ph, Tel, Email, Address, Patient, Name, case-insensitive, as whole words), holds an honorific or title (Mr, Mrs, Ms, Miss, Master, Smt, Shri, Sri, Kumari, Dr, Baby of, B/O, as whole words), or is longer than its limit. The remaining risk that a name sits in these header fields is an open point for counsel (functional-spec.md, Assumptions & Open Questions)."
    violation: "Synthetic values carrying a name with an honorific or 'Dr', a phone number, a UHID, a PIN code, an email address and a policy number are each scrubbed or left out; the synthetic 'Sunrise Hospital, Banjara Hills' and 'Hyderabad' are kept unchanged."
    source: "Q3 A; AC7.2.4; FR2.6; NFR8; review-01 R-02"
  - id: BR5.7
    statement: "Age is kept only as a 10-year band, and gender only as female, male or other."
    category: validation
    appliesTo: "StoredCaseRecord.ageBand, gender"
    trigger: "a record is built"
    logic: "Copy ageBand only IF it matches a band of the form 'n0-n9' (for example 30-39); otherwise leave it out. Copy gender only IF it is one of the three values."
    violation: "A band '30-39' is kept; '34' or '30-45' is left out."
    source: "AC7.2.4; FR2.6"
  - id: BR5.8
    statement: "A value is stored only when it parses strictly. Anything else is left out, because the extract can fall back to text as printed on the bill."
    category: validation
    appliesTo: "RecordLine amounts, quantity, dayOfStay inputs; admission and discharge dates"
    trigger: "a record is built"
    logic: "An amount is kept only IF it is the exact output of the contracts amount format and parses back to whole paise; a quantity only IF it is a plain decimal number; a date only IF it is a valid calendar date in the model's date form (YYYY-MM-DD). IF a value fails THEN leave that field out (a date becomes 'unknown' for BR5.3); the raw text is never kept."
    violation: "A line whose amount fell back to the printed 'Rs. 1,2O0/-' has no amount in the record and no copy of that text."
    source: "BR5.1; AC7.2.4; `shown()` fallback in units/bill-analysis/views/views.ts"
  - id: BR5.9
    statement: "Each record gets a new random ID, every attempt for a session writes under that one ID, and the record store holds nothing that points to the session."
    category: constraint
    appliesTo: "StoredCaseRecord.recordId; RecordWriteToken"
    trigger: "storeConsentedRecord is called"
    logic: "Inside the late-write guard (BR4.1), save a new 128-bit random ID as the session's RecordWriteToken with one atomic insert-if-absent that returns the stored ID; IF an earlier or overlapping attempt saved one first, its ID wins and is used. Write the record with insert-if-absent on recordId: IF a record with that ID already exists THEN answer { stored: true } without writing. So session-privacy's retries, overlapping attempts, an attempt that committed but timed out, and a resumed endSession all leave exactly one record. The token is deleted with the session (BR4.2) and never logged."
    violation: "Four attempts for one session, one of which committed after its timeout, leave one record; the record store holds no session ID."
    source: "ADR-008; C12; CONSENTED_RECORD_POLICY; review-01 R-03"
  - id: BR5.10
    statement: "One call is one attempt, written whole or not at all. A failed attempt stores nothing and answers STORE_FAILED; session-privacy retries and raises the alert."
    category: constraint
    appliesTo: "storeConsentedRecord"
    trigger: "any step of building or writing fails"
    logic: "Build the whole record in memory, check it against the record schema (schemaVersion 1), then write it in one atomic write. The attempt answers by 10 s at the latest, and calls inside it (extract reads, store writes) make no retries of their own. IF an extract read fails (other than BR5.15), the schema check fails, or the write fails THEN store nothing, log unit.failure with step consented-record and a registered reason code (extract-failed, schema-failed, write-failed), and answer STORE_FAILED. session-privacy applies CONSENTED_RECORD_POLICY: up to 4 attempts of 10 s each, with waits of 1, 2 and 4 s, so at most 47 s in all. A transient read or write fault is covered by those retries. After the last failed attempt, session-privacy marks the step dropped, raises alert.consented-record-dropped and goes on with deletion (R-02)."
    violation: "A store fault on every attempt leaves no record; one alert.consented-record-dropped is raised by session-privacy; the session data is still deleted."
    source: "R-02 answer; D-CD13; CONSENTED_RECORD_POLICY; review-01 R-01, R-05; review-02 R-14"
  - id: BR5.11
    statement: "Marks are not kept."
    category: constraint
    appliesTo: "RecordFinding"
    trigger: "a record is built"
    logic: "The 'Will ask' and 'Not pursuing' mark in findings-report's extract is ignored."
    violation: "A finding marked 'Will ask' in the session has no mark in the record."
    source: "Q6 A; AC7.2.3"
  - id: BR5.12
    statement: "The record holds each finding's final rating, and a rating for a finding that no longer exists is left out."
    category: calculation
    appliesTo: "RecordFinding.rating, ratingReason"
    trigger: "a record is built"
    logic: "For each finding in findings-report's extract, attach the session's FindingRating for that finding ID if one exists. A rating whose finding ID is not in the extract (removed by a re-run) is dropped."
    violation: "A rated finding removed by a re-run leaves no trace in the record; a finding rated then cleared is unrated."
    source: "Decision applied directly; AC6.4.2"
  - id: BR5.13
    statement: "The plan answer is kept with the record when given."
    category: calculation
    appliesTo: "StoredCaseRecord.planAnswer"
    trigger: "a record is built"
    logic: "Copy the session's PlanAnswer code if one exists; otherwise leave the field out."
    violation: "AC6.5.2 test: an answer given before consent is found in the stored record."
    source: "AC6.5.2; FR12.2"
  - id: BR5.14
    statement: "Procedures and diagnoses are kept only as standard names from the rule library's term lists. Text as read from the clinical summary never reaches this unit."
    category: constraint
    appliesTo: "StoredCaseRecord.procedures, diagnoses, proceduresNotOnList, diagnosesNotOnList"
    trigger: "a record is built"
    logic: "bill-analysis's consented extract gives, for the clinical summary, the matched standard names and the number not matched, never the strings as read (CN-FI7). It matches each value against the procedure-term and diagnosis-term lists of the snapshot the case was checked with (CN-FI8): lower-cased, punctuation and spaces collapsed, equal to a term's name or one of its listed synonyms. feedback-insights copies at most 10 names of each kind, without duplicates, and the two counts."
    violation: "Synthetic diagnoses 'Dengue fever' (listed) and 'Ramesh Kumar - Dengue fever' (not listed) give diagnoses ['Dengue fever'] and diagnosesNotOnList 1; no name appears."
    source: "AC7.2.4; AC7.2.3; review-01 R-02 (founder's choice A, known-term lists)"
  - id: BR5.15
    statement: "A consented session with no case has nothing to store, and this is not a failure."
    category: policy
    appliesTo: "storeConsentedRecord"
    trigger: "bill-analysis's consentedExtract answers NOT_FOUND"
    logic: "Answer { stored: false, reason: 'nothing-to-store' } (CN-FI9) with no write, no token and no failure log. session-privacy records the step as not-needed and raises no alert."
    violation: "A consented session that ended before a case was built gives no record and no alert."
    source: "review-01 R-08; consentedRecordStep 'not-needed' in contracts/server/schemas/shapes.ts"

  # ---------- BR6 Retention ----------
  - id: BR6.1
    statement: "Only the hour a record was stored is kept, rounded down."
    category: calculation
    appliesTo: "StoredCaseRecord.storedHour"
    trigger: "a record is built"
    logic: "storedHour = the injected clock's time with minutes, seconds and fractions set to zero (UTC)."
    violation: "Stored at 14:59:59 UTC: storedHour is 14:00:00."
    source: "Q4a A"
  - id: BR6.2
    statement: "A record's delete-by time is exactly 90 days after its storing hour."
    category: calculation
    appliesTo: "StoredCaseRecord.deleteBy"
    trigger: "a record is built"
    logic: "deleteBy = storedHour + 90 x 24 hours (UTC); the record schema refuses a record whose two times disagree. Because storedHour is rounded down, a record is deleted at most one hour early, never late."
    violation: "storedHour 1 January 14:00 UTC gives deleteBy 1 April 14:00 UTC (non-leap year)."
    source: "Q4 C; Q4a A; FR2.9; AC7.7.1"
  - id: BR6.3
    statement: "From its delete-by time on, a record is never read, served or counted, even before the job removes it."
    category: constraint
    appliesTo: "every read of the record store"
    trigger: "any read"
    logic: "Every read filters deleteBy > now (injected clock)."
    violation: "With the job stopped, a record one second past deleteBy is absent from groupedRatings."
    source: "AC7.7.1; Q4a A"
  - id: BR6.4
    statement: "The deletion job runs every 60 seconds and removes every record that is due, not only new ones."
    category: policy
    appliesTo: "deletionJob"
    trigger: "the worker runs the job"
    logic: "name consented-record-deletion; intervalSeconds 60; schedule label 'every minute'. Each run deletes every record with deleteBy <= now, in batches, until none is due, and answers { processed: <records deleted> }. Runs never overlap and a missed run is caught up (contracts BR6.1 to BR6.3; CN-1). The worker calls the job runner at least every 15 s, so an early tick only delays a run by one tick. Change note CN-FI1."
    violation: "After the clock passes a record's deleteBy, the next run removes it; a record missed by a failed run is removed by the next good run."
    source: "Q4a A; D-CD9; CN-1; contracts BR6.1 to BR6.3; AC7.7.2"
  - id: BR6.5
    statement: "A failed or missed deletion run raises an alert, raised by the worker's job runner."
    category: policy
    appliesTo: "deletionJob"
    trigger: "a run fails, or no run starts on time"
    logic: "IF the store fails during a run THEN stop, keep what was already deleted, record a DeletionRun with status failed if the store allows, log unit.failure with step consented-record-deletion and reason code deletion-failed, and answer the failure. The job runner then raises alert.scheduled-job-failed. While the worker is running, the job runner raises alert.scheduled-job-missed when its ticks stall so that 2 minutes or more pass since the job's last start. The last start is kept in memory, so a restarted worker runs the job at once with no missed alert, and that run catches up every record that fell due. Two checks cover the rest: a worker start-up test that the job is registered, and a check outside the worker that alerts when no scheduled-job.ran line for step consented-record-deletion has appeared for 5 minutes (owner and placement set in NFR Requirements). The runner logs scheduled-job.ran with the count on success. feedback-insights adds no event of its own."
    violation: "A store fault in a run gives one alert.scheduled-job-failed and no lost deletions on the next run; a worker stopped for 6 minutes gives the outside alert at 5 minutes and a catch-up run on restart (S18); a live worker's ticks stalling for 2 minutes give alert.scheduled-job-missed (S22)."
    source: "AC7.7.2; contracts BR6.4; contracts/server/jobs/scheduledJobs.ts; review-01 R-01, R-06; review-02 R-06"
  - id: BR6.6
    statement: "Run history holds counts only and is kept 30 days."
    category: constraint
    appliesTo: "DeletionRun"
    trigger: "each run"
    logic: "Record ranAt, recordsDeleted and status; the same run removes DeletionRun rows older than 30 days."
    violation: "No DeletionRun row holds a record ID; a 31-day-old row is gone after the next run."
    source: "AC7.7.2; decision for the operations view"

  # ---------- BR7 The quality view ----------
  - id: BR7.1
    statement: "Grouped ratings use consented, unexpired records only."
    category: constraint
    appliesTo: "groupedRatings"
    trigger: "test-set-quality asks for the dashboard"
    logic: "Read only the consented-record store, filtered by BR6.3. Session data is never read."
    violation: "Ratings from a live session never appear; an expired record never appears."
    source: "AC7.2.5; FR12.3"
  - id: BR7.2
    statement: "Records are grouped by hospital, city, procedure and finding type."
    category: calculation
    appliesTo: "groupedRatings"
    trigger: "groupedRatings is called"
    logic: "Each finding of a record falls into one group per (hospital, city, procedure, checkId) it carries: hospital and city compared lower-cased with spaces collapsed; procedure is the standard name; a missing value is '(not recorded)'; a record with several procedures counts under each; a finding with several check IDs counts under each. A group's record count counts each record once."
    violation: "Two records at one hospital, one city, one procedure with the same check fall in one group with a record count of 2."
    source: "AC7.2.5; FR12.3; Q5 A"
  - id: BR7.3
    statement: "A group of fewer than 5 records is not shown on its own, and no shown count lets a hidden small count be worked out by subtraction."
    category: policy
    appliesTo: "groupedRatings"
    trigger: "groupedRatings is called"
    logic: "IF a group's record count < 5 THEN move it into 'Other'. 'Other' shows its counts only IF it has at least 5 distinct records; otherwise it shows 'fewer than 5' and no breakdown. totalRecords is shown only IF 'Other' is empty or has at least 5 records; otherwise it shows 'hidden', so the total minus the shown groups cannot reveal a count under 5."
    violation: "A group of 4 records is absent from the list and counted in 'Other'; with an 'Other' of 3 records, both 'Other' and the total are hidden."
    source: "Q5 A; ADR-008; review-01 R-07"
  - id: BR7.4
    statement: "The quality view holds counts only."
    category: constraint
    appliesTo: "groupedRatings output"
    trigger: "groupedRatings is called"
    logic: "Each shown group gives its keys, record count, finding count, counts per rating (helpful, not-helpful, wrong, unrated) and counts per reason code. No record ID, line, amount, day, age band, gender or plan answer is in the output."
    violation: "A test checks the output schema is strict and holds only these fields."
    source: "FR12.3; ADR-008"
  - id: BR7.5
    statement: "Staff access to the quality view is checked by the caller."
    category: authorization
    appliesTo: "groupedRatings"
    trigger: "groupedRatings is called"
    logic: "test-set-quality checks the staff role with rules-access requireRole and logs the access before calling; feedback-insights is wired only to test-set-quality for this operation."
    violation: "The internal route test refuses a caller without the role before groupedRatings runs."
    source: "C12; C13 requireRole; FR15"

  # ---------- BR8 Logs and errors ----------
  - id: BR8.1
    statement: "Logs use only the contracts' closed lists, and carry codes and counts only."
    category: policy
    appliesTo: "every operation"
    trigger: "an event is logged or an error answered"
    logic: "feedback-insights logs only unit.failure and unit.fault, with the steps consented-record and consented-record-deletion and a reason code from its registered list. The logger merges each unit's check for a label, so these codes and bill-analysis's both pass (CN-FI6). No log line carries a rating with a finding ID, the plan answer, a reason code with a session ID, record content or extract content."
    violation: "A test captures the logger during every scenario and finds only listed events and no record or rating content."
    source: "contracts/server/log/events.ts; contracts logger rules (CN-9); NFR8; review-01 R-01"
  - id: BR8.2
    statement: "Nothing logged can join a record to a session."
    category: policy
    appliesTo: "storeConsentedRecord, deletionJob"
    trigger: "an event is logged"
    logic: "No log line carries the record ID, storedHour or deleteBy. A successful store writes no log line of its own; session-privacy's step record says only that the step was stored."
    violation: "The captured logs of a store hold no record ID."
    source: "ADR-008; Q4a A"
```

## Summary

| ID | Rule | Category |
|---|---|---|
| BR1.1 | Rating is helpful, not helpful or wrong | validation |
| BR1.2 | Only a finding of this session's report can be rated | validation |
| BR1.3 | Reason optional, fixed, matching the rating; none for helpful | validation |
| BR1.4 | Last rating counts | constraint |
| BR1.5 | A rating can be cleared | constraint |
| BR1.6 | No free text | validation |
| BR2.1 | Plan answer is one of five codes | validation |
| BR2.2 | Last plan answer counts | constraint |
| BR2.3 | Plan choices never ask about revision or suggest withholding | policy |
| BR3.1 | Insurance Check counts only for cashless or reimbursement | policy |
| BR3.2 | Counted once per session | constraint |
| BR3.3 | Atomic increment; flag undone on failure | calculation |
| BR3.4 | The total is one number | constraint |
| BR4.1 | Writes refused after deletion starts | constraint |
| BR4.2 | deleteSessionData removes the four session entities | constraint |
| BR4.3 | The registry lists the four entities | constraint |
| BR4.4 | Record only on session-privacy's consented close | authorization |
| BR5.1 | Record holds only the listed fields | constraint |
| BR5.2 | Record-local refs replace IDs | constraint |
| BR5.3 | Day of the stay | calculation |
| BR5.4 | Admission month and length of stay | calculation |
| BR5.5 | No bill line text | constraint |
| BR5.6 | Hospital and city scrubbed; identifier-like values left out | validation |
| BR5.7 | Age band and gender only | validation |
| BR5.8 | Strict parsing; printed text never kept | validation |
| BR5.9 | One record ID per session; exactly one record | constraint |
| BR5.10 | One attempt per call; whole or nothing; session-privacy retries and alerts | constraint |
| BR5.11 | No marks | constraint |
| BR5.12 | Final ratings; dropped for gone findings | calculation |
| BR5.13 | Plan answer kept | calculation |
| BR5.14 | Procedures and diagnoses only as listed standard names | constraint |
| BR5.15 | No case means nothing to store, no alert | policy |
| BR6.1 | Storing hour, rounded down | calculation |
| BR6.2 | Delete-by exactly 90 days later | calculation |
| BR6.3 | Expired records never read | constraint |
| BR6.4 | Job every 60 s, processes all due | policy |
| BR6.5 | Failed or missed run raises the runner's alert | policy |
| BR6.6 | Run history: counts, 30 days | constraint |
| BR7.1 | Consented, unexpired records only | constraint |
| BR7.2 | Group keys | calculation |
| BR7.3 | Groups under 5 folded into Other; no subtraction leak | policy |
| BR7.4 | Counts only | constraint |
| BR7.5 | Staff role checked by the caller | authorization |
| BR8.1 | Closed log lists; codes and counts | policy |
| BR8.2 | No log joins a record to a session | policy |

## Assumptions & Open Questions

- [assumption] The model's dates reach the extract as `YYYY-MM-DD` and amounts as the contracts amount format; BR5.8 relies on both. Code generation confirms them against `units/bill-analysis/views/views.ts` and the contracts formatter. An additive change asking bill-analysis to put the parsed numbers in the extract would remove the parsing; it is listed as a need, not a change, in `functional-spec.md` section 11.
- [assumption] The scrub word lists in BR5.6 are English and Indian-English labels and titles. More may be added with the accuracy work on synthetic bills; each addition is a rule change, not a code-only change.
- [assumption] session-privacy applies `CONSENTED_RECORD_POLICY` around `storeConsentedRecord` and raises `alert.consented-record-dropped` after the last failed attempt, as the shipped policy and the session's `consentedRecordStep` imply. session-privacy's own Functional Design confirms it.
- Open, for counsel with ADR-008: hospital and city stay free text after the scrub (BR5.6). The threshold of 5 (BR7.3) limits what the quality view shows, not what the store keeps.

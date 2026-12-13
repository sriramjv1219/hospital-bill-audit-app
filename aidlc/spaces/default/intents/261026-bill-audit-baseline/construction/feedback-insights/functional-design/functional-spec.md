# Functional Specification — feedback-insights (U7)

This is the behavioural specification of feedback-insights. It gives the ordered steps each operation of its interface (C12) follows, and the life of a session's feedback and of a stored record. It is the source of truth for workflows and state transitions. `entities.md` is the source of truth for data shape and `rules.md` for decisions (BR1 to BR8). The entity diagram and the rules summary near the end are derived views.

The unit has two parts:

- **Feedback during the session** (sections 2 to 5): ratings, the plan answer, the Insurance Check count and session deletion.
- **Consented insights** (sections 6 to 8): the record stored at close, its deletion after 90 days, and the grouped view for quality work.

## Sources

- Unit definition, boundaries and the R-02 answer: `inception/units-generation/unit-of-work.md`, U7. Unit dependencies: `inception/units-generation/unit-of-work-dependency.md` (feedback-insights reads bill-analysis and findings-report; family-ui, session-privacy and test-set-quality call it).
- Stories and acceptance criteria: `inception/user-stories/stories.md` (US6.4, US6.5, US6.6, US7.2, US7.7) and `inception/units-generation/unit-of-work-story-map.md`.
- Behaviour of Feedback and ConsentedInsights: `inception/domain-design/components.md`; ADR-008 in `inception/domain-design/decisions.md`.
- C1 routes (`/findings/{findingId}/rating`, `/plan`, `/insurance-interest`, `PlanAnswer`), C6 (`ScheduledJob`, `SessionDataOwner`), C7 `endSession`, C12, D-CD9, D-CD13, CN-1, CN-6, the time-limit table, the Change Notes table and the error codes: `inception/contract-design/contract-summary.md`.
- Requirements FR1.4, FR2.4 to FR2.6, FR2.9, FR12.1 to FR12.4 and NFR8: `inception/requirements-analysis/requirements.md`.
- The extracts read at close: `consentedExtractOf` and `shown()` in `units/bill-analysis/views/views.ts`; `CaseView` and `LineView` in `contracts/server/schemas/shapes.ts`; `ConsentedFinding` in `contracts/server/schemas/reportContent.ts`.
- Shipped contracts code: the stand-in this unit replaces (`contracts/standins/feedbackInsights.ts`), the session-keyed registry (`contracts/server/registry/sessionKeyed.ts`), the closed log, alert and step lists (`contracts/server/log/events.ts`, `logger.ts`), `CONSENTED_RECORD_POLICY` (`contracts/server/retry/policies.ts`), the job runner (`contracts/server/jobs/scheduledJobs.ts`) and the session's `consentedRecordStep` (`shapes.ts`). The contracts unit's rules: `construction/contracts/functional-design/rules.md`.
- The rule library's reference lists: `construction/rules-access/functional-design/entities.md` (ReferenceItem).
- Answers Q1 to Q6 and Q4a, and the decisions applied directly, in `functional-design-questions.md` in this folder. Review iteration 1 (`reviews/review-01.md`) and the founder's repair choice for R-02 (known-term lists).

## 1. Scope and boundaries

feedback-insights owns:

- FindingRating, PlanAnswer, InterestClickFlag and RecordWriteToken (session-keyed);
- InsuranceInterestTotal;
- StoredCaseRecord and DeletionRun;
- the fixed lists PlanChoice and RatingReason.

It does not own:

- The screens, the wording of the plan and storage questions, or whether the Insurance Check button is shown. These belong to family-ui (AC6.5.1 wording, AC7.2.1, AC7.2.7).
- Storage consent, the decision to store at close, the retries of the store call and the dropped-record alert. These belong to session-privacy (C7 `endSession`, `CONSENTED_RECORD_POLICY`).
- The case, the lines, the clinical summary and the findings. It reads them from bill-analysis (`viewCase`, `consentedExtract`) and findings-report (`consentedExtract`), and never changes them. The matching of procedures and diagnoses to the term lists is done by bill-analysis, which already holds the case's rule snapshot (CN-FI7). So the approved unit dependency map is unchanged.
- The staff role check for the quality view. test-set-quality makes it (BR7.5).
- Running the deletion job and its alerts. case-processing's worker runs it through the contracts job runner (D-CD9).

Who calls what:

| Caller | Operation | Through |
|---|---|---|
| family-ui | `rateFinding`, `clearRating`, `recordPlan`, `addInsuranceInterest` | C1 routes; the route layer resolves the session from the cookie and checks Origin (D-CD8) |
| session-privacy | `storeConsentedRecord`, then `deleteSessionData` | C7 `endSession` |
| test-set-quality | `groupedRatings` | in process, after `requireRole` and `logAccess` |
| case-processing's worker | `deletionJob.run` | C6 `ScheduledJob`, through the contracts job runner |

Every operation takes an injected clock and store, so tests control time (AC7.7.1) and can make the store fail.

## 2. Workflow W1: rating a finding (`rateFinding`, `clearRating`)

Input: the session ID, the finding ID, the rating and an optional reason code (C12; C1 `PUT /findings/{findingId}/rating`).

1. Check the input against the strict schema: rating one of three values (BR1.1), no other field (BR1.6). Otherwise `VALIDATION_FAILED`.
2. Check the reason: none with helpful; a RatingReason code that belongs to the rating (BR1.3). Otherwise `VALIDATION_FAILED`.
3. Enter the late-write guard for the session. If deletion has started, answer `SESSION_INVALID` and stop (BR4.1).
4. Read the session's finding IDs from findings-report `consentedExtract`. If the finding is not there, or the session has no report, answer `NOT_FOUND` (BR1.2). If the read itself fails, answer that failure as `INTERNAL`.
5. Write the row for (session, finding), replacing any earlier rating and reason (BR1.4). Answer success; the route answers 204.

`clearRating` (session ID and finding ID; C1 `DELETE /findings/{findingId}/rating`, change note CN-FI3) runs steps 3 and 4. It then deletes the row if one exists and answers success either way (BR1.5).

Leave the guard in every path, so a deletion waiting on this write can go on (contracts BR5.9).

## 3. Workflow W2: the plan answer (`recordPlan`)

Input: the session ID and a PlanChoice code (C12; C1 `PUT /plan`).

1. Check that the code is one of the five (BR2.1). Otherwise answer `VALIDATION_FAILED`; the route answers 422.
2. Enter the late-write guard. If deletion has started, answer `SESSION_INVALID` (BR4.1).
3. Write the session's single PlanAnswer row, replacing any earlier one (BR2.2). Answer success; the route answers 204.

The plan answer does not need a report to exist. family-ui shows the question with the report (AC6.5.1). The choices never ask about the revision of a paid bill and never suggest withholding payment (BR2.3).

## 4. Workflow W3: the Insurance Check count (`addInsuranceInterest`)

Input: the session ID (C12; C1 `POST /insurance-interest`).

1. Enter the late-write guard. If deletion has started, answer `SESSION_INVALID` (BR4.1).
2. Read the case with bill-analysis `viewCase`.
   - If the session has no case, or `paymentMode.value` is not cashless or reimbursement, answer `{ counted: false }` and store nothing (BR3.1).
3. Insert the session's InterestClickFlag if it is absent.
   - If it was already there, answer `{ counted: false }` (BR3.2).
4. Increase InsuranceInterestTotal by one in one atomic step (BR3.3).
   - If the increment fails, delete the flag just inserted and answer `INTERNAL`.
5. Answer `{ counted: true }`.

The route answers 204 for both `counted: true` and `counted: false`, as C1 states ("counted or already counted"). So the browser cannot tell an eligible session from an ineligible one through this route. Two clicks at the same moment both reach step 3, and the insert-if-absent lets only one through. A crash between steps 3 and 4 leaves the session uncounted; that small undercount is accepted (BR3.3).

### State machine: a session's Insurance Check

```mermaid
stateDiagram-v2
    [*] --> NotCounted
    NotCounted --> NotCounted : click, not cashless or reimbursement
    NotCounted --> Counted : click, eligible, flag inserted, total +1
    NotCounted --> NotCounted : increment failed, flag removed
    Counted --> Counted : click again (counted false)
    NotCounted --> [*] : session deleted
    Counted --> [*] : session deleted (flag removed, total kept)
```

Text fallback: a session starts not counted. An eligible click inserts the flag and adds one to the total, so the session becomes counted. An ineligible click, or a failed increment (the flag is then removed), leaves it not counted. A click on a counted session changes nothing. Session deletion removes the flag in either state, and the total is never reduced.

## 5. Workflow W4: deleting the session's data (`deleteSessionData`)

Input: the session ID (C6 `SessionDataOwner`; called by session-privacy's `endSession`).

1. Close the late-write guard for the session, then wait for writes already under way to finish (contracts BR5.9).
2. Delete every FindingRating, the PlanAnswer, the InterestClickFlag and the RecordWriteToken of the session (BR4.2).
3. Answer `{ deleted: true }`. A repeat call deletes nothing more and answers the same (contracts BR5.4).
4. If the store fails, answer the failure. session-privacy retries within its time limit (10 s, up to 5 retries) and alerts on a final failure (contracts BR5.6).

The total, the stored records and the run history are never touched. `listSessionKeyedEntities` answers the four entity names (BR4.3).

### State machine: a session's feedback

```mermaid
stateDiagram-v2
    [*] --> Open
    Open --> Open : rate, clear, plan, click
    Open --> Stored : storeConsentedRecord succeeds (consent yes)
    Open --> Deleting : deleteSessionData starts (no consent, discard, nothing to store, or store dropped)
    Stored --> Deleting : deleteSessionData starts
    Deleting --> [*] : all four entities deleted
```

Text fallback: while the session is open, the family can rate, clear, answer the plan question and click the Insurance Check. If consent is yes and the close is finished or idle, the record is stored first. The session then moves to deleting whatever happened to the store. In deleting, every write is refused, and the session's rows are removed.

## 6. Workflow W5: storing the consented record (`storeConsentedRecord`)

Input: the session ID (C12). It is called only by session-privacy's `endSession`, before owners are asked to delete, when the reason is finished or idle and storage consent is yes (BR4.4; C7).

One call is one attempt, with a time limit of 10 s. session-privacy wraps the call in `CONSENTED_RECORD_POLICY`: up to 4 attempts, with waits of 1, 2 and 4 s between them, so at most 47 s in all (BR5.10). It records the outcome as the session's `consentedRecordStep`: stored, dropped or not-needed.

The whole attempt runs inside the session's late-write guard and stops at 10 s (R-11, R-14):

- The attempt enters the guard with `beginWrite` before its first read and leaves it with `endWrite` once every store call it made has settled. It does not use the guard's single-write `run` helper, because that releases the guard as soon as one write settles. The 10 s answer timer sits outside the guard.
- If deletion of the session has already started, `beginWrite` refuses. The attempt answers `STORE_FAILED` at once, logs nothing and writes nothing, not even a token.
- Otherwise the attempt holds the guard until its store calls have settled, even after it has answered at its 10 s limit. `deleteSessionData` waits for that (contracts BR5.9). So a late attempt can never write a token or a record after the session's data has been deleted, and any token it wrote is deleted with the session.
- Every store call inside the attempt aborts on its own timeout of 8 s, so the guard is always released within about 8 s of the call. `deleteSessionData` therefore waits no longer than that, inside its own 10 s limit (contracts BR5.6).
- Calls inside the attempt (the extract reads and the store writes) make no retries of their own. The only retries are session-privacy's, under `CONSENTED_RECORD_POLICY`.

1. Read in parallel:
   - bill-analysis `consentedExtract` (case without identifiers, age band and gender, checked lines, and matched procedure and diagnosis names with not-on-list counts, CN-FI7);
   - findings-report `consentedExtract` (findings);
   - the session's ratings and plan answer.
2. If bill-analysis answers `NOT_FOUND` (no case was built), answer `{ stored: false, reason: "nothing-to-store" }`. Write nothing and log nothing (BR5.15; CN-FI9). If any other read fails, go to step 7.
3. Build the record in memory (section 6.1) and check it against the strict record schema, `schemaVersion` 1. The schema also checks that `deleteBy` is `storedHour` plus 90 days (BR5.1, BR6.2). If it fails, go to step 7.
4. Save a new 128-bit random ID as the session's RecordWriteToken with one atomic insert-if-absent, which returns the ID that is stored. If an earlier or overlapping attempt saved one first, its ID wins and this attempt uses it (BR5.9).
5. Write the record under the token's ID as one atomic insert-if-absent. If a record with that ID already exists, an earlier attempt or an earlier `endSession` stored it, so do not write again.
6. Answer `{ stored: true }`. A successful store logs nothing of its own (BR8.2).
7. On any failure, store nothing. Log `unit.failure` with step `consented-record` and a registered reason code (`extract-failed`, `schema-failed`, `write-failed`; CN-FI6), then answer `STORE_FAILED`. session-privacy retries under its policy. After the last attempt fails, it marks the step dropped, raises `alert.consented-record-dropped` and goes on with deletion (R-02; D-CD13).

Because every attempt uses the one ID in the token, none of these leaves a second record:

- an attempt that committed but timed out, followed by a retry;
- a resumed `endSession` after a crash;
- a write that commits after session-privacy has given up.

In the last case the record is kept, though the step reads dropped. Consent was yes, so keeping it is allowed, and the alert is a false alarm. Two overlapping attempts share the one token ID that won the insert, so they write one record.

The token is in the session store, which already holds the whole bill. Because the attempt holds the late-write guard, session deletion always runs after the attempt's last write and removes the token. The record store holds nothing that leads back to the session (ADR-008).

### 6.1 Building the record

These steps are pure: they take the extracts, the session's answers and the clock, and give the record.

| Record field | From | Rule |
|---|---|---|
| `storedHour`, `deleteBy` | the clock | rounded down to the hour; plus 90 days (BR6.1, BR6.2) |
| `hospital`, `city` | `case.hospitalName.value`, `case.hospitalCity.value` | scrubbed; left out if identifier-like (BR5.6) |
| `ageBand`, `gender` | `case.patientAgeBand`, `case.patientGender` | band form and allowed values only (BR5.7) |
| `admissionMonth`, `lengthOfStay` | `case.admissionDate.value`, `case.dischargeDate.value` | strict date parse (BR5.8); year-month; whole days (BR5.4) |
| `procedures`, `diagnoses` | the extract's matched standard names (CN-FI7) | at most 10 each, without duplicates (BR5.14) |
| `proceduresNotOnList`, `diagnosesNotOnList` | the extract's not-on-list counts | copied (BR5.14) |
| `planAnswer` | the session's PlanAnswer | code, if any (BR5.13) |
| `lines[]` | checked lines in order | `lineRef` L1…; standard description or "Unmatched <category> line"; category; line kind; day of stay; values that parse strictly (BR5.2, BR5.3, BR5.5, BR5.8) |
| `findings[]` | findings in order | `findingRef` F1…; check IDs, category, class, confidence, amount, route; `lineRefs` mapped from line IDs; final rating and reason; no mark (BR5.2, BR5.11, BR5.12) |

Nothing else from either extract is copied. These are never copied:

- the line's description as read and `sourcePage`;
- confidences and confirmation flags;
- `insurerOrTpa`, `paymentMode`, `treatmentType` and `billStage`;
- admission and discharge times;
- the finding's mark.

A worked example with synthetic data is in section 9, scenario S5.

## 7. Workflow W6: deleting old records (`deletionJob`)

The job is `consented-record-deletion`. It runs every 60 seconds; its schedule label is "every minute" (BR6.4; change note CN-FI1). The worker registers it with the contracts job runner at start-up. The runner never runs two at once (contracts BR6.2).

1. Take `now` from the clock.
2. Delete records with `deleteBy <= now`, in batches of up to 500, until none is due. A missed run's records are caught up here (contracts BR6.3).
3. Delete DeletionRun rows older than 30 days (BR6.6).
4. Record a DeletionRun with status succeeded and the number deleted. Answer `{ processed: <count> }`. The job runner logs `scheduled-job.ran` with the count.
5. If the store fails at any step:
   - keep what was already deleted;
   - record a failed DeletionRun if the store allows it;
   - log `unit.failure` with step `consented-record-deletion` and reason code `deletion-failed`;
   - answer the failure. The job runner then raises `alert.scheduled-job-failed` (BR6.5).

The job runner raises `alert.scheduled-job-missed` only while the worker is running: it fires when a live worker's ticks stall, so that 2 minutes or more pass since the job last started (BR6.5; contracts BR6.4). The runner keeps the last start in memory. A restarted worker therefore has no last start: it runs the job at once with no missed alert, and that first run catches up every record that fell due. The missed alert never covers a job that was not registered (R-06). Two more checks close those gaps:

- **Registration:** case-processing's worker start-up test checks that `consented-record-deletion` is registered, next to the idle sweep.
- **A stopped worker:** a check outside the worker alerts when no `scheduled-job.ran` line for step `consented-record-deletion` has appeared for 5 minutes. NFR Requirements names its owner (operations) and where it runs.

Reads still hide expired records throughout (BR6.3).

The job is not the only guard. Every read ignores a record from its `deleteBy` on (BR6.3), so a run that fails or is late never makes an expired record visible.

### State machine: a stored record

```mermaid
stateDiagram-v2
    [*] --> Live : written whole (storedHour, deleteBy)
    Live --> Expired : clock reaches deleteBy
    Expired --> [*] : next deletion run removes it
```

Text fallback: a record is live from the moment it is written. When the clock reaches its delete-by time, it is expired, and every read ignores it. The next successful deletion run removes it, normally within a minute. A failed or missed run raises an alert.

## 8. Workflow W7: the quality view (`groupedRatings`)

Input: none (C12). test-set-quality calls it after checking the staff role and logging the access (BR7.5).

1. Read the unexpired records (BR6.3, BR7.1).
2. For each finding of each record, add it to every group (hospital, city, procedure, check ID) it falls in. Hospital and city are lower-cased with spaces collapsed, procedure is the standard name, and a missing key is "(not recorded)" (BR7.2).
3. For each group, count:
   - distinct records;
   - findings;
   - findings per rating (helpful, not-helpful, wrong, unrated);
   - findings per reason code.
4. Fold every group of fewer than 5 records into "Other" (BR7.3).
   - "Other" shows its counts only if it has at least 5 distinct records. Otherwise it shows "fewer than 5".
   - The total record count is shown only if "Other" is empty or has at least 5 records. Otherwise it shows "hidden", so subtracting the shown groups from the total cannot reveal a small count.
5. Answer the output below (BR7.4). The typed shape is change note CN-FI5.

```yaml
GroupedRatings:
  threshold: 5
  totalRecords: "whole-number | 'hidden'"
  groups:
    - { hospital, city, procedure, checkId, records, findings,
        ratings: { helpful, notHelpful, wrong, unrated }, reasons: { "<code>": count } }
  other: { records: "whole-number | 'fewer than 5'", findings?, ratings?, reasons? }
```

The output holds no record ID, line, amount, day of stay, age band, gender or plan answer. Plan answers are not in the quality view at this stage; adding a count of them by group would be a new design decision.

## 9. Business scenarios (synthetic data)

All names and numbers below are made up.

| # | Scenario | Expected outcome | Rules |
|---|---|---|---|
| S1 | The family rates finding F-a "wrong" with "amount-wrong", then changes it to "not-helpful" with no reason | One row: not-helpful, no reason | BR1.3, BR1.4 |
| S2 | The family rates "helpful" with reason "too-small" | `VALIDATION_FAILED`; nothing stored | BR1.3 |
| S3 | A rating for a finding of another session | `NOT_FOUND`, the same as for an unknown ID | BR1.2 |
| S4 | A cashless case: two clicks at the same moment, then a third | Total +1; answers counted true, false, false | BR3.1 to BR3.3 |
| S5 | Consent yes; admission 2026-03-03, discharge 2026-03-06. Line 1 "Dr visit - Ramesh Kumar 9876543210" is unmatched, Professional Fees, dated 2026-03-04, net ₹1,500.00. Line 2 "Inj. Ceftriaxone 1g" matched "Ceftriaxone 1 g injection", Pharmacy, dated 2026-03-02. Line 3 is undated. Hospital "Sunrise Hospital, Banjara Hills, 500034". Age band 40-49. Diagnosis listed as "Dengue fever". Finding F-a on line 1, rated wrong with amount-wrong and marked "Will ask". Plan answer talk-to-billing-desk | Record: hospital "Sunrise Hospital, Banjara Hills"; admissionMonth 2026-03; lengthOfStay 3; diagnoses ["Dengue fever"]. L1 "Unmatched Professional Fees line", day 2, net 150000 paise. L2 "Ceftriaxone 1 g injection", "before-admission". L3 "unknown". F1 with lineRefs [L1], rating wrong, reason amount-wrong, no mark. Plan talk-to-billing-desk. No name, phone, PIN, calendar date or session ID anywhere | BR5.2 to BR5.6, BR5.11 to BR5.14 |
| S6 | Diagnoses read as "Mr. R. Kumar - Dengue fever" and "Ramesh Kumar typhoid" | Neither matches a listed term, so bill-analysis sends no text for them and diagnosesNotOnList is 2. No name appears | BR5.14 |
| S7 | A line's amount fell back to the printed text "Rs. 1,2O0/-" | The line is stored without that amount; the text is not kept | BR5.8 |
| S8 | The store write fails on all 4 attempts | Each attempt answers `STORE_FAILED` and logs `unit.failure`; no record; session-privacy raises one `alert.consented-record-dropped` and deletes the session | BR5.10 |
| S9 | Attempt 1 commits but times out; attempt 2 runs | Attempt 2 finds the record under the token's ID and answers `{ stored: true }`; one record in the store | BR5.9 |
| S10 | Stored at 2026-01-01 14:59:59 UTC; the clock is moved to 2026-04-01 14:00:00 UTC | `storedHour` 14:00; `deleteBy` 2026-04-01 14:00. From then on, reads ignore it, and the next run removes it | BR6.1 to BR6.4 |
| S11 | A deletion run fails partway | Records already deleted stay deleted; the job runner raises `alert.scheduled-job-failed`; the next run deletes the rest | BR6.5 |
| S12 | 7 records at one hospital, city and procedure for check C-dup; 2 records at a rare procedure | One group with 7 records; the 2 records go into "Other", which shows "fewer than 5"; the total shows "hidden" | BR7.2, BR7.3 |
| S13 | A rating arrives after deletion has started | `SESSION_INVALID`; no row reappears | BR4.1 |
| S14 | The family declines storage, or never answers, or uses "Discard everything" | `storeConsentedRecord` is not called; after deletion, no rating, plan answer, flag or token remains, and no record exists | BR4.2, BR4.4 |
| S15 | A rated finding is removed by a re-run before close | The record has no finding or rating for it | BR5.12 |
| S16 | The hospital name is read as "Dr Rao Clinic" | Left out ("Dr" is a title); the record has no hospital | BR5.6 |
| S17 | Consent yes, but the session ended before a case was built | `{ stored: false, reason: "nothing-to-store" }`; no record, no log line, no alert; session-privacy records not-needed | BR5.15 |
| S18 | The worker is stopped for 6 minutes, then restarts | The outside check alerts at 5 minutes; on restart the job runs at once with no missed alert, and that run deletes every record that fell due; reads ignore expired records throughout | BR6.3, BR6.5 |
| S22 | A live worker's ticks stall for 2 minutes | The job runner raises `alert.scheduled-job-missed` on the next tick, then runs the job | BR6.5 |
| S19 | A store attempt is slow; session-privacy gives up and starts deletion while the attempt is still writing | Deletion waits for the attempt's store calls to settle, then deletes the token; at most one record exists; no session-keyed row remains | BR4.1, BR5.9 |
| S20 | A store attempt starts after deletion of the session has started | `STORE_FAILED` at once; no token and no record written | BR4.1 |
| S21 | The worker's tick lands 5 ms before 60 s have passed since the job's last start | The job runs on the next tick, 15 s later; no missed alert | BR6.4 |

## 10. Error handling and recovery

| Operation | Error | When | Recovery |
|---|---|---|---|
| rateFinding, clearRating, recordPlan | `VALIDATION_FAILED` | bad rating, reason, code or field | none; the family picks again |
| rateFinding, clearRating | `NOT_FOUND` | finding not in this session's report | none |
| all writes | `SESSION_INVALID` | deletion has started (CN-6) | none; the session is ending |
| all | `INTERNAL` | a store or read fault | the family can retry; no partial write is left |
| addInsuranceInterest | `INTERNAL` | increment failed | the flag is removed, so a retry can count |
| storeConsentedRecord | `STORE_FAILED` | extract read, schema check or write failed | session-privacy retries (up to 4 attempts); then drop and alert (R-02), and deletion goes ahead |
| storeConsentedRecord | none (`stored: false`) | no case | not a failure; nothing to store |
| deleteSessionData | the store failure | store fault | session-privacy retries and alerts (contracts BR5.6) |
| deletionJob.run | the store failure | store fault | the next run catches up; the job runner alerts (BR6.5) |
| groupedRatings | `INTERNAL` | store fault | the dashboard shows an error; no partial counts |

A recoverable failure (a store fault) leaves nothing half-written: each write is a single atomic step, and retries are idempotent. A fatal input failure (validation) is refused before any write.

## 11. Changes to shared shapes and needs from other units

These are entered as change notes in `contract-summary.md` with this unit's build, as D-CD4 requires. Their numbers are given when they are entered (the next free number from CN-24). The kind follows the classes in the contract-summary Change Notes table.

| Note | Contract | Change | Kind | Consumers affected |
|---|---|---|---|---|
| CN-FI1 | C12 `deletionJob`; C6 comment; D-CD9 | "3-month deletion, daily" becomes "90 days from the storing hour, every 60 seconds". `intervalSeconds` goes from 86,400 to 60 and the schedule label becomes "every minute". The interface shape does not change. The stand-in's value is replaced | Changed value (meaning). The worker reads `intervalSeconds` and runs two 60-second jobs instead of one. It needs code only for the 15 s tick, if that is not already in place: the worker must call the job runner at least every 15 s, and its start-up test checks this next to the registration test. With that tick, so a tick that lands slightly early only delays a run by one tick and never raises a false missed alert (R-13) | case-processing (U5) |
| CN-FI2 | contracts registry (`contracts/server/registry/sessionKeyed.ts`) | `RecordWriteToken` is added for feedback-insights. session-privacy's deletion list is derived from the registry (contracts BR5.2) | Additive | session-privacy (U2), with no code change |
| CN-FI3 | C12 and C1 | New operation `clearRating({ sessionId, findingId })`, with its input schema `ClearRatingInput` in `contracts/server/schemas/operations.ts`, and a new route `DELETE /findings/{findingId}/rating` that answers 204. Origin is checked as on every state-changing route (D-CD8) | Additive | family-ui (U8) |
| CN-FI4 | C1 schemas (`PlanBody`, `RatingBody` in `contracts/server/schemas/requests.ts`) | `PlanAnswer.answer` becomes the enum of the five PlanChoice codes, which settles the C1 open question. `fixedReason` becomes the enum of the nine RatingReason codes. Both were free strings of 1 to 64 characters. The fixed lists live in the contracts vocabulary, so family-ui and feedback-insights share them | Narrowed type: breaking. No consumer is built yet | family-ui (U8) |
| CN-FI5 | C12 `groupedRatings` | The output type moves from `object` to `GroupedRatings` (section 8) | Additive (a more precise type for a shape no consumer reads yet) | test-set-quality (U10) |
| CN-FI6 | contracts logger (`registerLogValueValidator` in `contracts/server/log/logger.ts`) | Today a second registration for a label replaces the first, so bill-analysis's and feedback-insights' reason codes would knock each other out (R-12). The logger changes so that each unit registers its check under its own name, and a value passes if any registered check for that label accepts it. A unit registering again replaces only its own check. feedback-insights then registers `extract-failed`, `schema-failed`, `write-failed` and `deletion-failed` for `reasonCode`. It uses only the existing events (`unit.failure`, `unit.fault`) and steps (`consented-record`, `consented-record-deletion`), and adds no event, count field or step. A contracts test shows that both units' codes pass and that an unregistered code is still dropped | Changed behaviour of a shared function. Compatible: every value accepted today is still accepted. The registration call gains a unit name, so the existing callers (bill-analysis, findings-report, rules-access, accuracy-runner) are updated in the same commit (D-CD4) | contracts logger and every unit that registers a check |
| CN-FI7 | C10 bill-analysis `consentedExtract` | `clinicalSummary` stops carrying the diagnosis and procedure strings as read. It carries the matched standard names and the counts not on the list. bill-analysis matches against the term lists of the snapshot the case was checked with | Changed shape: breaking. feedback-insights is the only consumer and is not built yet. The change is in `units/bill-analysis/views/`, which is in the check-logic digest, so any real-bill release needs a new approved accuracy run | bill-analysis (U4), feedback-insights (U7) |
| CN-FI8 | C13 snapshot content; rules-access ReferenceItem lists | Two new reference lists: `procedure-term` and `diagnosis-term`. Each has a key, a standard name and a list of synonyms, with the usual provenance. They are built from public sources (D22). A new list is a contract change note under the rules-access design | Additive | rules-access (U9), bill-analysis (U4), internal-ui (U11) |
| CN-FI9 | C12 `storeConsentedRecord` | The output widens from `{ stored: true }` to `{ stored: true } \| { stored: false, reason: "nothing-to-store" }` (BR5.15) | Widened output: breaking. session-privacy, the only caller, is not built yet; it maps `stored: false` to `not-needed` | session-privacy (U2) |

Needs that are not changes:

- **bill-analysis:** the extract gives dates and amounts as display text, which can fall back to printed text (`shown()`). feedback-insights parses strictly (BR5.8). An additive field with the parsed values would remove that parsing. It is noted for bill-analysis's next change.
- **session-privacy (already in C7 and the shipped policy):**
  - call `storeConsentedRecord` before deletion, only when the reason is finished or idle and consent is yes;
  - retry under `CONSENTED_RECORD_POLICY`;
  - raise `alert.consented-record-dropped` after the last failure;
  - go on with deletion.
- **case-processing:** register `deletionJob` with the job runner at worker start-up, next to the idle sweep; call the job runner at least every 15 s (CN-FI1); and a start-up test that the job is registered (R-06).
- **NFR Requirements and NFR Design:**
  - who receives the alerts;
  - the owner and placement of the outside check that alerts when the deletion job has not run for 5 minutes (R-06);
  - encryption at rest and the separation of the record store;
  - making sure no store-level write time sits next to a record or the total;
  - the time limits of `groupedRatings`.

## 12. Entity relationships (derived from `entities.md`)

```mermaid
erDiagram
    Session ||--o{ FindingRating : "has"
    Session ||--o| PlanAnswer : "has"
    Session ||--o| InterestClickFlag : "has"
    Session ||--o| RecordWriteToken : "has"
    FindingRating }o--|| Finding : "rates"
    StoredCaseRecord ||--|{ RecordLine : "holds"
    StoredCaseRecord ||--o{ RecordFinding : "holds"
    RecordFinding }o--o{ RecordLine : "refers to by lineRef"
    InsuranceInterestTotal {
        int count
    }
    DeletionRun {
        instant ranAt
        int recordsDeleted
        text status
    }
```

Text fallback:

- A session has many finding ratings and at most one plan answer, one Insurance Check flag and one record write token. Each rating rates one finding, which findings-report owns.
- A stored record holds its lines and findings, and its findings refer to its lines by record-local refs.
- The Insurance Check total and the deletion runs stand alone.
- The record store has no relationship to a session, by design (ADR-008). The only pointer, the write token, sits on the session side and is deleted with it.
- `Session` and `Finding` belong to session-privacy and findings-report and are referenced by ID only.

## 13. Rules summary (derived from `rules.md`)

| Group | Rules | What they settle |
|---|---|---|
| Ratings | BR1.1 to BR1.6 | three ratings; fixed reasons that match; last answer counts; clearing; no free text |
| Plan answer | BR2.1 to BR2.3 | five codes; last answer counts; no revision question, no withholding |
| Insurance Check | BR3.1 to BR3.4 | cashless or reimbursement only; once per session; atomic; a bare total |
| Session data | BR4.1 to BR4.4 | late writes refused; four entities deleted; registry; store only on consented close |
| The record | BR5.1 to BR5.15 | listed fields only; local refs; day of stay; month and length; no line text; scrub of hospital and city; strict parse; one ID per session; one attempt per call; no marks; final ratings; plan answer; listed procedure and diagnosis names only; nothing to store without a case |
| Retention | BR6.1 to BR6.6 | hour rounding; 90 days exactly; reads ignore expired; job every 60 s; failed and missed runs alert; run history |
| Quality view | BR7.1 to BR7.5 | consented records only; keys; threshold of 5, Other and the hidden total; counts only; role checked by caller |
| Logs | BR8.1, BR8.2 | closed lists, codes and counts only; nothing joins a record to a session |

## Assumptions & Open Questions

- [assumption] session-privacy calls `storeConsentedRecord` before it asks owners to delete, as C7 lists the steps. If the order changed, the extracts would be gone and every store would fail.
- [assumption] session-privacy applies `CONSENTED_RECORD_POLICY` around the call, records `consentedRecordStep` and raises `alert.consented-record-dropped`, as the shipped contracts code implies. session-privacy's own Functional Design confirms it.
- [assumption] The late-write guard in `contracts/server/guard/lateWriteGuard.ts` lives in one process's memory. The family routes and `endSession` run in the app process, so the store attempt and session deletion share one guard. If hosting splits them across processes, contracts BR5.9's "deletion has started" marker must be checked in the owner's store as well. NFR Design confirms this with hosting.
- [assumption] findings-report `consentedExtract` can be read during the session for the rating check in W1 step 4, not only at close. It holds no wording and no line text, so reading it earlier exposes nothing new. The shipped code reads the served revision and returns an empty list before any report.
- [assumption] Reading the case with `viewCase` at click time is enough for the eligibility check. A family who changes the payment mode after clicking stays counted, because the count holds nothing to undo.
- [assumption] The procedure-term and diagnosis-term lists start small. Until they grow, most procedures and diagnoses are counted as not on the list. The quality view's procedure grouping is thin until then, which is the accepted cost of the founder's choice for R-02.
- Open, for counsel with ADR-008:
  - Hospital and city remain free text from the bill header, kept after the scrub in BR5.6. A patient name is not expected there, but the scrub cannot prove its absence the way the term lists do for procedures and diagnoses.
  - Hospital and exact procedure for rare combinations stay in the store, as the accepted ADR-008 risk.
  - The threshold of 5 only limits what the quality view shows.
- Open: who receives the alerts is settled in NFR Requirements with the operations dashboards.
- The questions file (`functional-design-questions.md`) has no Sources or Assumptions section. This follows every earlier unit's questions file, which is a record of questions and answers rather than a design artifact. Its sources are listed in this file instead.

# Functional Design Questions — feedback-insights (U7)

feedback-insights keeps the family's ratings of findings, the "what do you plan to do next" answer and the anonymous Insurance Check count. With storage consent, it builds one de-identified record at session close, keeps it in a separate store, deletes it after 3 months and groups records for internal quality work (`inception/units-generation/unit-of-work.md`, U7). It owns five stories: US6.4, US6.5, US6.6, US7.2 and US7.7 (`unit-of-work-story-map.md`). Its interface (C12) is fixed in `inception/contract-design/contract-summary.md`. The fixed list of plan choices is due in this stage, before the family screens are built (contract-summary, Open Questions).

Most of what this unit needs is settled upstream. Only the gaps below are asked.

## Already settled (not asked again)

- A rating is helpful, not helpful or wrong, with an optional reason picked from a fixed list. There is no free-text box (AC6.4.1, D-US19).
- The plan question asks only what the family plans to do next. It never asks whether an already-paid bill was revised (AC6.5.1, FR12.2).
- "I want the Insurance Check" is shown only for cashless or reimbursement cases. It adds one to a single total with no session ID, case ID or exact time. A per-session flag stops double counting and is deleted with the session (AC6.6.1 to AC6.6.3).
- Ratings and the plan answer are kept only with storage consent. Without consent, or with no answer by session end, nothing from the session is kept anywhere (AC6.4.2, AC6.5.3, AC7.2.2, AC7.2.6).
- The record holds only: line items with categories, quantities, rates and amounts, each dated by day of the stay; hospital; city; findings; ratings with their fixed reasons; age band (10 years); gender; admission month; length of stay; procedure; diagnosis; and the plan answer (AC7.2.3, D-US21).
- The record gets a new random ID and holds no session ID, case ID or link back to the session. It lives in a store apart from session data, encrypted at rest (ADR-008).
- Only session-privacy's `endSession` asks for the record, when the session finished or went idle and storage consent is yes, never after "Discard everything". A failed store drops the record and raises an alert, and session deletion still goes ahead (R-02, C7, C12).
- A daily deletion run removes old records and raises an alert when a run fails. It is a `ScheduledJob` registered with case-processing's worker; runs never overlap (D-CD9, CN-1, AC7.7.2).
- Grouping for quality work uses consented records only, by hospital, city, procedure and finding type (AC7.2.5, FR12.3).
- Every write is refused with `SESSION_INVALID` once deletion of the session has started (CN-6). Keeping hospital and exact procedure for rare combinations is an accepted risk for counsel review before launch (ADR-008).
- The storage question's wording and buttons belong to the family screens (AC7.2.7, family-ui).

Applied directly as design decisions (one sensible resolution each, listed in the artifacts):
- The last answer counts. A family can change a rating or the plan answer, or clear a rating, until the session ends. Only the final state goes into the record.
- A rating for a finding that no longer exists after a re-run is left out of the record. A finding keeps its ID across re-runs (findings-report), so its rating stays with it.
- Inside the record, line IDs and finding IDs are replaced by record-local numbers (L1, L2, …; F1, F2, …), so no ID from the session survives in the store.
- A line's day of the stay is its service date minus the admission date, plus one (day 1 is the admission day). A line dated before admission is "before admission"; a line with no date is "day unknown". Calendar dates are never stored.
- The admission month is stored as year and month. Length of stay is the number of days from the admission date to the discharge date, 0 for a same-day stay, and is left out when either date is missing.
- The Insurance Check is counted only when the case's payment mode is cashless or reimbursement at the time of the click. Otherwise the answer is "not counted" and nothing is stored. The total is increased in one atomic step, so two clicks at once count correctly.
- The record is written whole or not at all. A partial record is never kept.

## Q1. The fixed list of plan choices

The report asks "What do you plan to do next?" (FR12.2). The family screens need the exact choices, and the stored record keeps the answer. Report wording never suggests withholding payment (C10), and follow-up actions in the report name only the hospital's billing desk, patient relations or the medical superintendent, never an insurer or TPA (AC4.13.1).

A. (Recommended) One answer from five choices: "Talk to the hospital's billing desk", "Ask a family member or adviser for help", "Pay the bill as it is", "Not decided yet", "Something else". Stored as fixed codes. Reason: short, covers what families actually do, keeps to the report's own guidance and says nothing about withholding payment.
B. A yes-or-no question: "Will you ask the hospital about any of these points?" with "Yes", "No" and "Not sure". Reason: simplest to answer and to group, but it says little about what families do instead.
C. Pick all that apply from the five choices in A. Reason: captures mixed plans, but the answers are harder to group and the screen is busier.
X. Other (please specify)

[Answer]: A

## Q2. The fixed reasons for a rating

A rating may carry one optional reason from a fixed list, for example "the hospital already explained this" or "the amount is wrong" (AC6.4.1). The list is needed for the family screens and for grouping.

A. (Recommended) Reasons only for "Not helpful" and "Wrong", one pick each. Wrong: "The amount is wrong", "This charge is not on my bill", "The bill was read wrongly", "The hospital already explained this", "Something else". Not helpful: "Hard to understand", "I already knew this", "Too small to ask about", "Something else". "Helpful" has no reason. Stored as fixed codes. Reason: the reasons tell the team what to fix in the checks and the reading, and asking why something helped adds little.
B. One shared list for both "Not helpful" and "Wrong" (the nine reasons in A together). Reason: one list to maintain, but a family sees reasons that do not fit their rating.
C. Reasons for all three ratings, adding for "Helpful": "Clear explanation", "Found money to ask about", "Something else". Reason: fuller picture, but a longer screen for little gain.
X. Other (please specify)

[Answer]: A

## Q3. Keeping names out of line descriptions

Stored records must hold none of the patient's name, UHID or IP number, phone, address or policy number, even when one appears inside a line description (AC7.2.4). By design, feedback-insights never receives the patient's name or other identifiers: bill-analysis's close-time extract leaves them out. So it cannot remove them by exact match. A name inside free text cannot be found reliably by pattern alone.

A. (Recommended) Store no line text read from the bill. A line matched to the standard catalogue keeps its standard description. An unmatched line keeps its category only (for example "Unmatched consumables line"). The free-text fields that must be kept (hospital, city, procedure, diagnosis) pass a scrub that removes runs of six or more digits, email addresses and PIN codes. A field that still looks like an identifier after the scrub is left out. Reason: this is the only way to show AC7.2.4 holds for names, and the standard descriptions are what quality work groups by anyway.
B. Keep each line's text as read, after the same scrub. Reason: richer data for quality work, but a name inside a line (for example a doctor's visit with the patient's name) would be kept, which fails AC7.2.4.
C. Ask bill-analysis to hand over the patient's identifiers privately at close time, remove them by exact match, then keep the scrubbed text. Reason: catches the patient's own name, but it moves identifiers to another unit, changes contract C10, and misses misspellings and family members' names.
X. Other (please specify)

[Answer]: A

## Q4. What "deleted after 3 months" means exactly

No stored record may be older than 3 months, allowing for how often deletion runs (AC7.7.1, FR2.9). The deletion run is daily. The exact rule decides each record's delete-by date and what the tests check.

A. (Recommended) A record's delete-by date is 89 days after the day it was stored. The daily run removes every record whose delete-by date has passed, and every read ignores such records. So, with one run a day, no record reaches 90 days. Only the storing date is kept, never the exact time, so a record cannot be matched to when a session ended. Reason: a fixed day count is simple to test with an injected clock, and the one-day margin covers the run interval.
B. Three calendar months from the storing date (for example 15 January to 15 April), removed by the next daily run. Reason: matches the wording "3 months" literally, but month lengths vary, and a record can live up to a day past the date.
C. 90 days from the exact storing time, removed by a run that wakes at that moment. Reason: most precise, but it needs a scheduler that runs per record, which hosting has not settled, and it keeps exact times.
X. Other (please specify)

[Answer]: C

## Q4a. How "90 days to the moment" works (follow-up to Q4)

Q4 C replaces the daily deletion run that was settled before (D-CD9). The worker's `ScheduledJob` accepts any interval from 60 seconds to one day (CN-1), and the idle sweep already needs a scheduler that runs every 60 seconds. Keeping each record's exact storing time also lets someone match a record to the moment a session ended, for example from the app's logs. That would weaken "no link back to the session".

A. (Recommended) A record's delete-by time is exactly 90 days after its storing time, which is kept to the hour only, rounded down. The deletion job runs every 60 seconds, and every read ignores a record from its delete-by time on. So a record is never served after 90 days, is removed within a minute, and cannot be matched to the minute its session ended. Reason: as close to "to the moment" as the scheduler allows. Rounding down means deletion is at most an hour early, never late.
B. Keep the exact storing time; the job runs every 60 seconds; reads ignore expired records. Reason: deletion exactly 90 days after storing, but a record can be matched to when its session ended.
C. Keep the exact storing time; the job runs every hour; reads ignore expired records. Reason: lighter on the scheduler, but a record can sit in the store up to an hour past 90 days, and it can still be matched to its session's end.
X. Other (please specify)

[Answer]: A

## Q5. Small groups in the quality view

Grouped ratings by hospital, city, procedure and finding type are read by the internal quality dashboard (FR12.3, test-set-quality). A group with one or two records, for example a rare procedure at one hospital, could point to one family, which is the accepted risk in ADR-008.

A. (Recommended) Show counts only for groups of at least 5 records. Smaller groups are shown as "fewer than 5" and folded into "Other". Reason: cheap, and it lowers the re-identification risk that ADR-008 flags without hiding the common cases quality work needs.
B. Show every group, however small. The dashboard is internal and behind staff roles. Reason: the most detail for quality work, but rare combinations stay visible.
C. Like A with a threshold of 10. Reason: safer still, but in a small pilot most groups would be hidden.
X. Other (please specify)

[Answer]: A

## Q6. Whether "Will ask" and "Not pursuing" marks go into the record

findings-report's close-time extract also gives each finding's mark, "Will ask" or "Not pursuing" (FR11.1). The consent wording and AC7.2.3 list findings and ratings, but not marks.

A. (Recommended) Leave the marks out. The record keeps each finding's category, class, confidence, amount, route and lines, and its rating. Reason: the record stays exactly within what the family agreed to, and the plan answer already says what they intend to do.
B. Keep the marks with each finding. Reason: shows which points families chose to raise, but it goes beyond the listed fields, so the consent wording and AC7.2.3 would need to change.
X. Other (please specify)

[Answer]: A

## Consolidated Summary Confirmation

What I will design from these answers:
- **Plan answer (Q1 A):** one choice from "Talk to the hospital's billing desk", "Ask a family member or adviser for help", "Pay the bill as it is", "Not decided yet" and "Something else", stored as fixed codes. This settles the open `PlanAnswer` list in the contracts.
- **Rating reasons (Q2 A):** optional, one pick, only for "Wrong" (amount is wrong; charge not on my bill; bill read wrongly; hospital already explained this; something else) and "Not helpful" (hard to understand; already knew this; too small to ask about; something else). "Helpful" takes no reason. A reason that does not belong to the rating is refused.
- **No bill text in the record (Q3 A):** matched lines keep the standard catalogue description, unmatched lines keep their category only. Hospital, city, procedure and diagnosis are scrubbed of runs of six or more digits, email addresses and PIN codes, and a field that still looks like an identifier is left out.
- **Deletion at 90 days (Q4 C, Q4a A):** the storing time is kept to the hour, rounded down. The delete-by time is exactly 90 days later. The deletion job runs every 60 seconds instead of daily, and every read ignores a record from its delete-by time on. A failed run raises an alert. This changes only the "daily" note on the C12 deletion job in the contracts, not any interface shape.
- **Quality view (Q5 A):** grouped ratings by hospital, city, procedure and finding type, from consented records only. Groups of fewer than 5 records show as "fewer than 5" and are folded into "Other".
- **No marks in the record (Q6 A):** each stored finding keeps category, class, confidence, amount, route, its lines and its rating, but no "Will ask" or "Not pursuing" mark.
- **Applied directly:** the last answer counts and a rating can be cleared; ratings for findings gone after a re-run are left out; record-local line and finding numbers replace session IDs; day of the stay, admission month and length of stay as listed above; the Insurance Check counts only for cashless or reimbursement cases, in one atomic step; the record is written whole or not at all.

Does this all look correct before I generate the artifact?

[Answer]: Looks correct

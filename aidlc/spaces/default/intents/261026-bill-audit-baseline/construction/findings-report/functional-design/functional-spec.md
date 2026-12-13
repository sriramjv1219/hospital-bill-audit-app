# Functional Specification — findings-report (U6)

This file is the source of truth for findings-report's workflows and state machines. The data shapes are in `entities.md` and the decision logic is in `rules.md`. The entity diagram and rules summary at the end are derived views of those two files.

## Sources

- Unit definition: `inception/units-generation/unit-of-work.md`, U6. Dependency map: `inception/units-generation/unit-of-work-dependency.md`. Stories: `unit-of-work-story-map.md` and `inception/user-stories/stories.md`.
- Components FindingsReport and LettersGuidance: `inception/domain-design/components.md`. Decisions ADR-002, ADR-007 and ADR-010.
- C1, C11 and C13, the cross-cutting rules, the time limits and the error mapping: `inception/contract-design/contract-summary.md`.
- Requirements FR8.12 to FR8.20, FR9, FR10, FR11.1, FR11.2, FR13.1 to FR13.3, NFR5, NFR6 and NFR13: `inception/requirements-analysis/requirements.md`.
- bill-analysis's handover (its `functional-spec.md`, sections 9 and 16) and the contracts unit's design (`construction/contracts/functional-design/`).
- Answers Q1 to Q10 in `functional-design-questions.md` in this folder.

Rule references written "contracts rule x.y" or "bill-analysis rule x.y" point to those units' own `rules.md`; a bare "BRx.y" is a rule in this unit's `rules.md`.

## 1. Scope and boundaries

findings-report is a library that runs in three places:
- In the worker, case-processing calls `buildFindings` and `buildReport` after every check run: the first look, and every full run after a confirmation, correction or new document.
- In the app's server, family-ui calls `firstLook`, `reportContent`, `setMark` and `generateLetter`.
- In the family's browser, family-ui bundles `checkWording`, a pure function with its wording rules built in, and runs it on letters the family edits. Edited text never leaves the device (ADR-007, BR12.6).

It reads nothing from bill-analysis or session-privacy. Everything it needs about the bill arrives with the build call:
- the check run's ID, purpose and rule library version;
- the check outcomes, unchanged;
- the pinned rule snapshot;
- a read-only copy of the bill details, taken from bill-analysis's new `reportDetails` view, called by case-processing (Q10 A, R-01).

The family screens pass the audience (whether the patient has passed away) with each read. The only unit it calls is rules-access, for the grievance timelines at the pinned rule version (C13).

What it does not do:
- It never runs a check or changes a check's class or confidence; those come from bill-analysis.
- It never stores a letter or a PDF (ADR-007).
- It never draws a screen or a PDF. family-ui draws `ReportContent` exactly as given.
- It never sends anything to a hospital (FR11.3).

Every operation returns a `Result`, and nothing from a bill enters a log or an error (BR1.5).

## 2. Workflow W1: building findings (`buildFindings`)

Called by case-processing in the "build findings and report" step (time limit 60 seconds for this step and W2 together). Input: `run { checkRunId, purpose, ruleLibraryVersion }`, the outcomes, the snapshot and the bill details.

1. Refuse with `SESSION_INVALID` if deletion of the session has started (BR1.6). Validate the input: every line the outcomes name is in the bill details, and the run's rule library version is the snapshot's (BR1.4). Otherwise return `VALIDATION_FAILED`.
2. Open a new revision in state `building`, with the next revision number and the run's `checkRunId`, and clear any older `building` revision of the session, left by a worker that stopped mid-build (BR8.1). From here on the build writes only while its revision is the latest one opened for the session. Store the bill details copy with it (`ReportBillDetails`).
3. Take the live outcomes only. Shadow outcomes go to the checks list as "still being tested", and outcomes that could not run go to the checks list with their reason (BR1.1, BR8.7).
4. Make one candidate per check result (BR2.1). Merge candidates that share a group key: the same check, the same bill and the same item. Class and confidence are not part of the key (BR2.2). A merged finding takes each line's largest share, the strongest class and the lowest confidence within that class (BR2.3).
5. For each candidate:
   - place its money on its lines from the result's `lineShares` (BR3.1);
   - set its category (BR2.6), class and confidence (BR4.3), route and Complex label (BR6.1, BR6.2), settling document (BR6.5), effort from the check's setting (BR9.2) and folding (BR4.4);
   - word it from its check profile and facts, once, with the catalogue version stamped on the revision: plain name, explanation, observation, concern, follow-up actions, its desk sentence and its letter sentence, and set the letter kinds it needs and whether it is a price finding (BR1.3, BR9.3, BR10.1, BR10.2, BR12.8). This stored text is all that is ever served for it; the facts are not kept.
6. Check each finding: all eight fields present (BR1.2), the amounts match (BR3.2), and the wording, desk sentence and letter sentence pass the internal checks: banned words and phrases, hedging, and citations, each with the finding's class, confidence and expected location as context (BR12.3, BR12.4, BR12.5). A finding that fails is stored as a `WithheldFinding` (check ID, reason, line IDs, line shares, affected amount and unallocated difference) and logged as `finding-withheld` with the check ID and field name only.
7. Derive each finding's ID from the session and group key (BR2.5), and store the findings with the building revision.
8. Return `{ findingIds, revision }`: the finding IDs and the number of the revision just opened, which case-processing passes to W2 (CN-19). The first look is not written here; it is written when W2 makes the revision current (W2 step 7).

## 3. Workflow W2: building the report (`buildReport`)

Called right after W1 in the same step. Input (CN-19): `{ sessionId, checkRunId, revision, snapshot }`, where `revision` is the number W1 returned and `snapshot` is the same pinned rule snapshot W1 was given.

1. Refuse with `SESSION_INVALID` if deletion has started. Read the named revision. If it does not exist, is not `building`, carries another `checkRunId`, or the snapshot's rule library version is not the one the revision was opened with, return `VALIDATION_FAILED` (BR1.4). W2 never searches for "the building revision of a check run": it completes exactly the revision it is given.
2. Read the grievance timelines from rules-access (C13) for the rule library version the revision was opened with, which step 1 has just matched to the snapshot. The store time limit and retries apply. A step with no timeline gets the fallback text and a `timeline-missing` log event, and the build goes on. Only when the call itself fails after its retries does W2 return `STORE_UNAVAILABLE`, leaving the previous revision current so the coordinator can offer a retry (BR13.1).
3. Build the parts in order (BR8.3):
   - **limitations;**
   - **summary**, with the scope statement and the reconciled total (BR3.4); its Top 3 (BR9.1, BR9.2) depends on the marks and is ranked when served (W4);
   - **Bill Breakdown** (BR5.1 to BR5.7);
   - **findings by category**, with the folded group (BR4.1, BR4.2, BR4.4);
   - **line appendix** (BR8.8);
   - **checks performed and not possible**, with withheld checks under "something went wrong" (BR8.7, BR8.9);
   - **next steps**: letter offers in order (BR10.2, BR10.3), the NPPA pointer when there is a price finding (BR10.4), the escalation ladder (BR13.1, BR13.2), the tips (BR13.3) and the Complex note (BR6.3);
   - **disclaimers** (BR8.4).
4. Store the parts that do not depend on marks or the audience as the revision's report head: the Bill Breakdown figures, the checks part, the ladder, the letter offers, the NPPA pointer and the Complex note. The Top 3, the Billing Desk Summary and the checklist depend on the marks, so W4 builds them from the stored findings each time content is served (BR9.3, BR11.2, BR11.4).
5. Mark the parts' states (BR8.5). A first-look revision marks the parts that need the full run as "Still checking", and those parts carry no finding data: no amounts, no class labels, no finding names. Its next steps carry only the ladder and the tips.
6. Stamp `schemaVersion` 1 and the rule, reference-data and content versions (BR8.2). Record the outcomes digest for the repeatability test (BR1.7).
7. In one step, make the revision `current` and, if the run's purpose is `first-look`, replace the session's `FirstLookSummary` with the count and topics (BR7.1, BR7.2) and the bill's own figures (BR7.4). The switch succeeds only while this revision is the latest one opened. Then delete the older revisions with their findings, withheld findings and bill details (BR8.1). Marks are kept. If any step fails or the time runs out, W2 deletes its own revision, and the previous revision and the previous first look stay as they were.
8. Return the report ID and revision.

## 4. State machine: a report revision

| From | Event | To | Notes |
|---|---|---|---|
| (none) | W1 starts | building | Numbered and tagged with its `checkRunId`; holds findings, withheld findings and the bill details copy; never served. W1 returns its number |
| building | a later W1 starts for the same session | (deleted) | Clears a build a stopped worker left behind; its late writes are refused (BR8.1) |
| building | W2 completes, given this revision's number and `checkRunId` and a matching snapshot | current | For a first-look run the `FirstLookSummary` is replaced in the same step; the previous current revision becomes superseded |
| building | W2 is given a revision or `checkRunId` that does not match | building | Refused with `VALIDATION_FAILED`; nothing changes (BR1.4) |
| building | W1 or W2 fails, or the step times out | (deleted) | The previous current revision and the previous first look stay current |
| current | the next revision completes | superseded | Deleted with its findings and bill details in the same step |
| any | session data deleted | (deleted) | BR14.1 |

```mermaid
stateDiagram-v2
    [*] --> building: buildFindings
    building --> [*]: next buildFindings clears it
    building --> current: buildReport for this revision and checkRunId completes
    building --> [*]: build fails or times out
    current --> superseded: next revision completes
    superseded --> [*]: deleted in the same step
    current --> [*]: session data deleted
```

Text fallback: a revision is `building` from `buildFindings`, which returns its number, until `buildReport` is given that number and the same check run ID and completes, then `current`; a first look is written in that same step. A `buildReport` naming another revision or check run is refused and changes nothing. A failed build is deleted and the earlier revision and first look stay current. A building revision left behind by a stopped worker is deleted when the next `buildFindings` starts, so at most one building revision exists per session. When a newer revision completes, the old one is superseded and deleted in the same step. Deleting the session removes every revision.

A finding's mark has its own small life: none → will-ask or not-pursuing, and either can change to the other. Any finding can be marked. The mark is kept by finding ID across revisions. A mark whose finding is not in the current revision is kept but not shown; it shows again if the finding returns, and it is deleted with the session.

## 5. Workflow W3: the first look (`firstLook`)

1. Read the session's `FirstLookSummary`. If there is none, return `NOT_FOUND`; family-ui answers 409 while a job runs (C1 `/first-look`).
2. Return the count and topics, with no class and no finding amount (BR7.3), and the bill's own figures: total billed, advances paid, balance due and the three largest categories by amount read (BR7.4). These come from the bill details copy, so family-ui needs no other call for the first look screen (AC3.3.4).

## 6. Workflow W4: serving report content (`reportContent`)

1. Read the current revision. If there is none, return `NOT_FOUND` (BR8.6).
2. If the revision's purpose is `first-look`, serve it exactly as built: the still-checking parts with no finding data and no finding IDs, the ladder and the tips (with the audience variant, step 4), limitations and disclaimers. No Top 3, no Billing Desk Summary items, no checklist items, no marks and no dispute pack are added, whatever marks exist or `includeDisputePack` says (BR8.5). Go to step 6.
3. Apply the marks held now. The candidates are the revision's stored findings that meet BR9.1 with these marks; rank them and keep three (BR9.2), so a finding just marked Not pursuing drops out and the next one moves up. Build the Billing Desk Summary from the eligible Will ask findings, or from that Top 3 (BR9.3), and set each finding's mark and the checklist (BR11.2, BR11.4). Every finding text comes from what W1 stored: plain name, explanation, observation, concern, follow-up actions, the Top 3's what-to-do (the first follow-up ask) and the desk sentences. Nothing is re-worded from the catalogue.
4. Apply the audience: when the patient has passed away, use the bereaved variants of the tips and other guidance (BR13.3).
5. If the dispute pack was asked for, add the evidence index, every offered letter generated as in W6, and the ladder (BR11.3). These letters are not stored.
6. Check the result against the `ReportContent` shape and return it. family-ui draws it on screen and builds the PDF on the device from it. Nothing is written.

## 7. Workflow W5: marking a finding (`setMark`)

1. Refuse with `SESSION_INVALID` after deletion has started. Return `NOT_FOUND` if the finding is not in the current revision (BR11.1).
2. Record or replace the mark with the time. Any finding can be marked, Explained and low-confidence ones included. Return.

The next `reportContent` shows the change in the findings, the Top 3, the checklist and the Billing Desk Summary. Nothing is rebuilt. A first-look revision's content carries no finding ID, so the family has nothing to mark until the full report is current, and a first-look revision is served without marks (W4 step 2). A Will ask mark on a guidance, Explained or low-confidence finding puts it in the checklist only; it never enters the Billing Desk Summary or a letter (BR9.3, BR10.2).

## 8. Workflow W6: generating a letter (`generateLetter`)

1. Read the current revision. If there is none, return `NOT_FOUND`. If its purpose is `first-look`, return `VALIDATION_FAILED` with "letters are ready once the full check has finished" (BR8.5). If this letter type is not offered for these findings and marks, return `VALIDATION_FAILED` (BR10.2).
2. Choose the findings for the letter (BR10.2): only findings of kind finding and class Likely error or Worth asking, so a guidance or Explained finding marked Will ask never reaches a letter. Fill the template:
   - the date in IST;
   - the hospital name, or a placeholder;
   - the bill numbers and dates;
   - each chosen finding's stored letter sentence, which cites its line, page and amount and was checked at W1;
   - placeholders for the family's own details;
   - the bereaved variant where the audience says so (BR10.1, BR10.7, BR12.4).
3. Run the internal wording checks on the template's own words and the disclaimer (BR12.5); the finding sentences were checked at W1. A failure here is a defect: return `INTERNAL` and log `letter-wording-failed` with the template ID only.
4. Return the title, the editable body, the disclaimer kept apart from it (BR10.5), the full text and the content version. Nothing is stored or logged (BR10.6).

## 9. Workflow W7: checking an edited letter (`checkWording`)

`checkWording` is a pure function: text in, result out, with the wording rules built in from the text catalogue. family-ui bundles it into the browser and runs it on the family's device. No route carries edited letter text to the server (ADR-007).

1. Take the edited text.
2. Find:
   - banned words at a word start (BR12.1);
   - withholding-payment phrases and their common forms (BR12.2).
3. Return whether it passes, and the problems (`banned-term` or `withholding-phrase`) with their positions. The text is never stored, logged or sent. The screen shows a gentle note naming the word and never blocks the download or copy (BR12.6).

The hedge and citation checks need a finding's class, confidence and location, so they are not part of `checkWording`. They are internal to findings-report and run only on text it generates (BR12.3, BR12.4, BR12.5).

## 10. Workflow W8: session data

- `deleteSessionData(sessionId)` deletes every finding, withheld finding, mark, first look, revision and bill details copy for the session. It is safe to repeat (BR14.1).
- `listSessionKeyedEntities()` names the six entities findings-report owns (BR14.3).
- `consentedExtract(sessionId)` gives feedback-insights the findings without wording or line text, only when called at close with storage consent (BR14.2).

## 11. Worked examples (synthetic)

**Placing money on lines (BR3.1).** bill-analysis fills each result's `lineShares`. A duplicate result covers 12 identical glove lines of ₹150 each, with an affected amount of ₹1,650 (11 repeats): lines 2 to 12 each carry ₹150 and line 1 carries ₹0. A price result for one drug on three days carries each day's own overcharge: ₹200, ₹200 and ₹400 for a day with double the quantity. The shares add up to the result's amount, and no share is above its line's net amount.

**One rupee counted once (BR3.3).** Two cases on one line of ₹2,000:
- A duplicate finding with a share of ₹2,000 (Likely error, high) and a price finding with a share of ₹300 (Worth asking, medium). Likely error goes first and takes ₹2,000; Worth asking gets max(0, 300 − 2,000) = ₹0. The line counts ₹2,000, all under Likely error.
- A price finding with a share of ₹300 (Likely error, high) and a stay finding with a share of ₹2,000 (Worth asking, medium). Likely error goes first and takes ₹300; Worth asking gets 2,000 − 300 = ₹1,700. The line counts ₹2,000 once: ₹300 Likely error and ₹1,700 Worth asking.

**Bill Breakdown (BR5).** A bill total of ₹1,00,000 has an unread amount of ₹4,000, so the read lines come to ₹96,000 and the gap is ₹0. After BR3.3, the line money by suggested class is ₹6,500 Likely error and ₹2,300 Worth asking. ₹800 of the Likely error money is from a low-confidence finding, which counts as Worth asking (AC4.11.6), so the classes after the move are ₹5,700 and ₹3,100. The parts are:
- Likely errors ₹5,700;
- Worth asking ₹3,100;
- Could not be assessed ₹4,000;
- Explained ₹96,000 − ₹8,800 = ₹87,200.

They add up to ₹1,00,000.

**A printed total above its lines (BR5.3).** Same bill, but the lines read come to ₹95,000, so the gap is ₹1,00,000 − ₹95,000 − ₹4,000 = ₹1,000. A calculation finding (Likely error, high) carries that ₹1,000 as an unallocated difference. Totals money is ₹1,000, capped at the gap. The unread amount stays ₹4,000, because bill-analysis never puts a calculation difference in it. The parts are:
- Likely errors ₹5,700 + ₹1,000 = ₹6,700;
- Worth asking ₹3,100;
- Could not be assessed ₹4,000;
- Explained ₹95,000 − ₹8,800 + (₹1,000 − ₹1,000) = ₹86,200.

They add up to ₹1,00,000, and the ₹1,000 is counted once.

**A withheld totals finding (BR5.2).** Same bill and gap of ₹1,000, but the calculation finding is withheld (say its wording failed). It carries no line share; its ₹1,000 is an unallocated difference held on the `WithheldFinding`. No shown finding has totals money, so the withheld ₹1,000 takes the gap. The parts are:
- Likely errors ₹5,700;
- Worth asking ₹3,100;
- Could not be assessed ₹4,000 + ₹1,000 = ₹5,000;
- Explained ₹95,000 − ₹8,800 = ₹86,200.

They add up to ₹1,00,000. The ₹1,000 never shows under Explained, and the message does not reassure.

**A gap no finding explains (BR5.3).** Same bill and gap of ₹1,000, but the calculation check is still in shadow, so there is no calculation finding at all. Nothing in this unit can show that the ₹1,000 is only rounding, so it is the part of the total that could not be matched to read lines (Q3 A). The parts are Likely errors ₹5,700, Worth asking ₹3,100, Could not be assessed ₹5,000 and Explained ₹86,200, adding up to ₹1,00,000.

**A withheld finding (BR1.2, BR5.2).** Same bill as the first breakdown example, but a ₹500 Worth asking finding is missing its regulatory reference and is withheld. It is not shown; its check is listed under "Something went wrong" with "We found something here but could not show it". The parts become Likely errors ₹5,700, Worth asking ₹2,600, Could not be assessed ₹4,500 and Explained ₹87,200.

**Top 3 (BR9.2).** Three findings:
- A: ₹2,000, Likely error, high, effort Low: 2,000 × 900 ÷ 1 = 1,800,000.
- B: ₹6,000, Worth asking, medium, effort High: 6,000 × 350 ÷ 3 = 700,000.
- C: ₹4,000, Likely error, medium, effort Medium: 4,000 × 700 ÷ 2 = 1,400,000.

The order is A, C, B. The comparison uses cross-multiplied whole numbers, so no rounding can change the order. If the family then marks A Not pursuing, the next `reportContent` shows C and B only (BR11.4).

## 12. Business scenarios (synthetic bills)

| # | Scenario | Expected |
|---|---|---|
| S1 | 12 identical glove lines on one day | One Likely error finding with 12 evidence lines; its amount equals its shares (AC4.10.1, AC4.10.3) |
| S2 | The same drug above its ceiling on three days in one bill | One finding with three evidence lines, each carrying that day's own overcharge (Q2 A, BR3.1) |
| S3 | A duplicate ICU charge | Route "Complex — consider professional advice"; the wording suggests asking the treating doctor or patient relations, with no clinical view (AC4.13.2, AC4.13.5) |
| S4 | A bill with no findings and nothing withheld | Likely errors and Worth asking are ₹0, the message reassures, and the checks that could not run are listed (AC4.11.3) |
| S5 | Only low-confidence findings | All of them in "Other things you may ask about (n)"; the Top 3 is empty with plain text; the breakdown counts them under Worth asking (AC4.12, AC4.11.6) |
| S6 | Case marked "Already paid" | The revised bill or refund letter is offered first; the ladder says issues can still be raised after payment (AC5.6.5, AC5.8.3) |
| S7 | The patient has passed away | The tips are phrased for the family; the letters use the bereaved variant (AC5.9.3) |
| S8 | A line correction after marks were made | A new revision; marks on findings that return are kept; a finding that no longer appears keeps its mark hidden (BR2.5) |
| S9 | The discharge summary is removed and the report rebuilt | The checks that need it are under "Needs a document you can add", with an "Add a document" action (AC4.14.2, AC4.14.5) |
| S10 | A launch check still in shadow | Listed as "not yet available"; no finding from it (AC4.14.3) |
| S11 | The printed total is ₹1,000 above the lines | A calculation finding; Likely errors rise by ₹1,000, Could not be assessed is unchanged, and the ₹1,000 is counted once (BR5.3) |
| S12 | The family adds "this is a scam" to a letter | A gentle note names the word, from the check on their device; download and copy still work; the disclaimer stays; no request carries the text (Q9 A, BR12.6) |
| S13 | A price finding above MRP | The NPPA pointer appears; with no price finding it does not (AC5.7.1, AC5.7.3) |
| S14 | 11 eligible Will ask findings | The Billing Desk Summary shows 8 in ranking order, "please correct" first, and says 3 more are in the full report (AC5.3.4) |
| S15 | An implant billed above its device price cap | Route "Ask the hospital", no Complex label, the NPPA pointer appears (BR6.2) |
| S16 | A drug's confidence moves from medium to high after the family confirms the stay dates | The finding keeps its ID and its Will ask mark (BR2.2, BR2.5) |
| S17 | The top Top 3 finding is marked Not pursuing | It leaves the Top 3 and the Billing Desk Summary at the next read; the next candidate moves up (BR11.4) |
| S18 | A bill whose total cannot be read | The breakdown shows Likely errors, Worth asking and Could not be assessed only, says the total could not be read, and the report still builds (BR5.7) |
| S19 | A finding missing its regulatory reference, on a bill with no other findings | Not shown; its check is under "Something went wrong"; its money is under Could not be assessed; the message does not reassure (BR1.2, BR5.5, BR8.7) |
| S20 | The rule snapshot has no timeline for the State authority step | That step says "No deadline is published for this step; ask when you can expect a reply"; `timeline-missing` is logged; the report builds (BR13.1) |
| S21 | The first-look revision is served, with marks in the store and the dispute pack asked for | The still-checking parts hold no class label, rupee amount, finding name or finding ID; there is no Top 3, desk item, checklist item, mark or dispute pack; next steps show only the ladder and tips; every letter request returns VALIDATION_FAILED (BR8.5) |
| S22 | The calculation finding for a ₹1,000 totals gap is withheld | Its check is under "Something went wrong"; Could not be assessed rises by ₹1,000; Explained is unchanged; the message does not reassure (BR5.2) |
| S23 | The printed total is ₹1,000 above the lines and the calculation check is in shadow | No calculation finding; the ₹1,000 is under Could not be assessed, never Explained (BR5.3) |
| S24 | The family marks a guidance finding and an Explained finding Will ask, and nothing else | Both are in the checklist; neither is in the Billing Desk Summary or any letter; the query letter falls back to the actionable findings and generates without error (BR10.2, BR11.2) |
| S25 | The same duplicate result arrives with its lineRefs in another order on a re-run | Same group key, same finding ID, the mark kept (BR2.2) |

## 13. Error handling and recovery

| Situation | Behaviour | Code |
|---|---|---|
| Session deletion has started | Nothing written | SESSION_INVALID |
| Outcomes, run, snapshot and bill details do not belong together | Nothing written; the current revision stays | VALIDATION_FAILED |
| `buildReport` names a revision that does not exist, is not building, carries another check run, or does not match the snapshot's rule version | Nothing written; the current revision stays | VALIDATION_FAILED |
| A later build has opened, so this build no longer holds the latest revision | Its writes and its switch are refused; it deletes its own revision | VALIDATION_FAILED |
| `generateLetter` on a first-look revision | Refused: letters are ready once the full check has finished | VALIDATION_FAILED |
| A finding is missing a field, a profile, a fact or line shares, or fails the wording check | That finding is withheld, its check listed under "Something went wrong", its money under Could not be assessed; `finding-withheld` is logged with the check ID and field name; the others are built | — |
| The bill total could not be read | The breakdown shows three parts and says why; the build goes on | — |
| A ladder step has no timeline in the snapshot | The fallback text is shown and `timeline-missing` is logged; the build goes on | — |
| The Bill Breakdown fails an assertion other than the credit shortfall | Build fails; the earlier revision stays; the coordinator offers a retry | INTERNAL |
| The grievance timelines call fails after its retries | Build fails as above | STORE_UNAVAILABLE |
| The store does not answer within 5 seconds after 3 retries | The operation fails; nothing half-written is served | STORE_UNAVAILABLE |
| No revision yet | `reportContent`, `generateLetter` and `firstLook` return NOT_FOUND; family-ui shows "still checking" while the job runs | NOT_FOUND |
| A mark for a finding not in the current revision | Refused | NOT_FOUND |
| A letter type not offered for these findings | Refused | VALIDATION_FAILED |
| A generated letter fails the wording check | Not returned; `letter-wording-failed` is logged with the template ID | INTERNAL |

Recoverable failures (store, timelines call) are retried at the store edge and then by the coordinator's retry offer. A failed build never replaces a good revision (BR8.1).

## 14. ReportContent for the family screens

This section fixes the C1 `/report` schema that family-ui builds against (the C11 and C1 open question in `contract-summary.md`). The fields are in `entities.md`, Part 2. In short:

- `schemaVersion` 1, `reportId`, `revision`, `purpose`, and `versions` (rule, reference-data and content versions, and the generation time in IST). The skeleton stub carried no `schemaVersion` and is told apart by its kind `stand-in-test-report`. The version is stored with the revision's content, so a stored report says which shape it is.
- `limitations` comes first, then the seven parts in order: `summary` (scope statement, Top 3, reconciled total), `billBreakdown` (whether the total was read, the amounts, the text rows, message), `findingsByCategory` (category groups and the folded group), `lineAppendix`, `checks` (performed, and not run grouped by plain reason, each check by plain name with its check ID after it), `nextSteps` (letter offers, NPPA pointer, ladder, tips, Complex note) and `disclaimers`.
- `billingDeskSummary` (please correct, please explain, more count, and the choose text when it falls back to the Top 3), `checklist`, and `disputePack` when asked for.
- Each part has a `state` of `ready` or `still-checking`. A still-checking part carries its state and empty lists only; every field that holds finding data is optional and absent. The summary's scope statement, which holds no finding data, is the one field present in every state.
- All text is final: amounts are formatted and times show IST.
- Paragraphs are lists of segments, so a glossary term carries its inline explanation.

family-ui adds no wording of its own. Its labels for controls ("Show full screen", "Close", "Save or share", "Add a document") come from its own part of the text catalogue.

## 15. Changes to shared shapes and needs from other units

Following the contracts unit's change rules (contracts rule 4.4, D-CD4), the changes below are entered as change notes in `contract-summary.md` in the same commit as the code. The consumers of the breaking ones are case-processing and family-ui (neither yet built) and the findings-report stand-in from the first build slice, which this unit replaces.

| Shape or operation | Change | Kind | Consumers |
|---|---|---|---|
| C11 `buildFindings` input and output | Input adds required `run { checkRunId, purpose (first-look or full), ruleLibraryVersion }` and `billDetails` (the `ReportBillDetails` input shape). Output becomes `{ findingIds, revision }` (CN-19, R-10) | Breaking: change note | case-processing (U5) |
| C11 `buildReport` input | Becomes `{ sessionId, checkRunId, revision, snapshot }`, `revision` a positive whole number: it completes exactly the revision `buildFindings` returned and never resolves "the building revision for a check run" (CN-19, R-10) | Breaking: change note | case-processing (U5) |
| C11 `firstLook` output and C1 `FirstLook` | Add optional `totalBilled`, `advancesPaid`, `balanceDue` and `largestCategories` (BR7.4) | Additive | family-ui (U8) |
| C11 `reportContent` input | From `SessionId` to `{ sessionId, audience: { patientDeceased }, includeDisputePack }` | Breaking: change note | family-ui (U8) |
| C11 `generateLetter` | Input adds optional `audience`. Output adds `title`, `body`, `disclaimer` and `contentVersion`; `text` stays | Additive | family-ui |
| `LetterType` | From the minimal three values to `itemised-bill-request`, `billing-query-list`, `implant-package-request`, `revised-bill-or-refund`, `grievance-escalation` | Breaking: change note | family-ui, stand-in |
| C11 `checkWording` | Becomes a pure function that family-ui bundles for the browser, with no server call. It covers banned terms and withholding phrases only; `problems` is typed as `WordingProblem { kind: banned-term or withholding-phrase, term, start, end }` (CN-19). The hedge and citation checks are internal to findings-report | Change note (where it runs; shape narrowed) | family-ui |
| C7 `resolveSession` output (session-privacy) | Adds `patientDeceased` (boolean), added without breaking the output, so family-ui can pass the audience to `reportContent` and `generateLetter`. Not yet in `contract-summary.md`: the change note is owned by session-privacy (U2) and is to be entered when U2 is designed; findings-report needs only the audience it is given | Additive: change note owed by U2 | family-ui (U8); owner session-privacy (U2) |
| `ReportContent` | The skeleton stub (kind `stand-in-test-report`, no `schemaVersion`) is replaced by the shape in section 14, `schemaVersion` 1 | Breaking: change note | family-ui, stand-in |
| C11 `consentedExtract` | `findings` is typed as in BR14.2 | Tightening, additive | feedback-insights (U7) |
| `FindingId` | Formation becomes derived (BR2.5), as an exception to contracts rule 3.2, which makes every ID random. The wire form is unchanged: `fnd_` plus 22 URL-safe base64 characters, so the shared ID pattern and every parser still accept it | Change note to the contracts ID kinds | family-ui, feedback-insights, session-privacy (they read or pass finding IDs and need no code change) |
| `GrievanceTimeline.step` | Keys fixed as `billing-desk`, `patient-relations`, `medical-superintendent`, `state-authority`, `nppa`, `consumer-commission` (BR13.1) | Change note | rules-access (U9) |
| Logger events and labels | Adds events `finding-withheld`, `timeline-missing` and `letter-wording-failed`, and labels `fieldName` and `templateId`, none carrying bill content | Additive | contracts logger, operations dashboards |
| Session-keyed entity registry | `ReportContent` entry becomes `ReportRevision` with children `ReportBillDetails` and `WithheldFinding`; adds `FirstLookSummary` | Registry change | session-privacy (deletion list) |
| C1 `/report` | Adds the query `disputePack=true`; the 200 body is `ReportContent` | Additive | family-ui |
| C1 `/letters/{letterType}` | The 200 body is `GeneratedLetter` | Additive | family-ui |

Acceptance criterion refined by this design: AC4.10.3 says a grouped amount "equals the sum of its evidence lines". Under Q3 A and BR3.1, each evidence line carries a share of the finding's money, so a duplicate's first line carries ₹0. An arithmetic difference no line carries is the finding's unallocated difference. The amount therefore equals the sum of the shares plus that difference, to the paisa.

Needs from other units:
- **bill-analysis (U4):**
  - a report-details view for case-processing, `reportDetails(sessionId)`, added to C10 without breaking it. It returns the bill documents (number, date, kind, whether in the case total, and `billKey`), the case total when read, the advances paid and the balance due when printed, the could-not-be-assessed amount, and each line's `lineKey`, bill document, page, reading order, description as read, standard description, catalogue entry key, category, kind, service date and net amount in paise. Patient name and UHID are left out;
  - an additive `lineShares` field on `CheckResult` (line ID → paise), filled by check kind as bill-analysis rule 6.10 computes the affected amount (BR3.1).
- **case-processing (U5):** after every check run (first look and full), call `reportDetails`, then `buildFindings` with the run, outcomes, snapshot and bill details, then `buildReport` with the same check run ID, the revision number `buildFindings` returned and the same snapshot, all within the one 60-second step.
- **rules-access (U9):**
  - hold an optional `effort` (low, medium or high) in each check's settings thresholds;
  - return grievance timelines keyed by the six step keys above, and refuse to publish a launch snapshot that lacks any of the six;
  - keep `complexCategories` values equal to the category names.
- **session-privacy (U2):** let family-ui read whether the patient has passed away, through `patientDeceased` added to the C7 `resolveSession` output without breaking it (the row in the table above; the change note is U2's to enter).
- **family-ui (U8):**
  - pass the audience with every `reportContent` and `generateLetter` call;
  - draw `ReportContent` as given;
  - keep the letter disclaimer outside the edit box;
  - bundle `checkWording` into the browser and run it on edited letters there, never sending edited text to the server;
  - answer 409 for `NOT_FOUND` while a job runs.
- **feedback-insights (U7):** read the extract shape in BR14.2.

## 16. Entity relationships (derived from `entities.md`)

```mermaid
erDiagram
    ReportRevision ||--|| ReportBillDetails : "built from"
    ReportRevision ||--o{ Finding : "holds"
    ReportRevision ||--o{ WithheldFinding : "accounts for"
    Finding ||--o{ EvidenceLine : "cites"
    Finding ||--o{ FollowUpAction : "suggests"
    Finding ||--o| FindingMark : "marked by"
    ReportRevision ||--|| ReportContent : "assembled at each read"
    ReportBillDetails ||--o{ LineDigest : "lists"
    ReportBillDetails ||--o{ BillDocumentRef : "lists"
    FirstLookSummary }o--|| ReportRevision : "same session"
    TextCatalogue ||--o{ CheckProfile : "contains"
    TextCatalogue ||--o{ LetterTemplate : "contains"
    TextCatalogue ||--o{ GuidanceText : "contains"
    TextCatalogue ||--o{ GlossaryTerm : "contains"
    TextCatalogue ||--o{ WordingRule : "contains"
    CheckProfile ||--o{ Finding : "words"
```

Text fallback:
- A report revision is built from one bill details copy, holds many findings, accounts for any withheld findings, and stores a report head; its report content is assembled from these at each read.
- A finding cites evidence lines, suggests follow-up actions, and may have one mark.
- The bill details copy lists bill documents and lines.
- The first look belongs to the same session as the revisions.
- The text catalogue contains check profiles, letter templates, guidance, glossary terms and wording rules. Each finding is worded by its check's profile.

## 17. Rules summary (derived from `rules.md`)

| Group | Rules | In short |
|---|---|---|
| Inputs | BR1.1 to BR1.7 | Live outcomes only; eight fields or withheld and accounted for; inputs and run must match; no bill content in logs; repeatable |
| Grouping | BR2.1 to BR2.6 | One finding per result, merged by check, bill and item, not by class or confidence; derived IDs keep marks |
| Amounts | BR3.1 to BR3.4 | Line shares from bill-analysis; each line counted once, the stronger class taking only its own share |
| Order | BR4.1 to BR4.5 | Class, then amount; low confidence folded; plain names, check ID only in evidence, appendix and beside the plain name in the checks part |
| Breakdown | BR5.1 to BR5.7 | Four parts that add up exactly; unread money, withheld money on lines or not, and any gap no finding explains are could-not-be-assessed; totals differences counted once; no readable total |
| Routes | BR6.1 to BR6.5 | Four routes; Complex from rule data, never for a price finding by category alone; only hospital contacts; name the settling document |
| First look | BR7.1 to BR7.4 | Count and category topics, no class and no finding amount; the bill's own totals and largest categories |
| Report | BR8.1 to BR8.9 | Revisions named by number and check run and switched whole with the first look; one rule version; seven parts; still-checking parts with no finding data, as built and as served; checks run and not run |
| Top 3 and summary | BR9.1 to BR9.5 | Score with fixed tie-break; eligible Will ask or Top 3; 8 items, one page |
| Letters | BR10.1 to BR10.7 | Fixed templates with stored finding sentences; marked or actionable Likely error and Worth asking findings only; full revisions only; refund first when paid; disclaimer apart; never stored |
| Marks | BR11.1 to BR11.4 | Any finding can be marked; checklist in one total order; dispute pack; Top 3 recomputed when served from stored text only |
| Wording | BR12.1 to BR12.11 | Banned words and phrase forms, delay forms included; text as read in evidence, no images; hedging and citations at build; edited letters checked on the device; reading ease 60; glossary; ₹ and IST formats |
| Ladder and tips | BR13.1 to BR13.3 | Six steps in order; deadlines from rules-access with a fallback; issues can be raised after payment; bereaved tips |
| Session data | BR14.1 to BR14.3 | Deletion, consented extract, registry |

## Assumptions & Open Questions

- The likelihood weights (900, 700, 500 and 350 thousandths) and the effort weights (1, 2 and 3) are starting values. They sit in the text catalogue's scoring settings, so a reviewed change can tune them after the beta. The per-check effort itself is rule data (Q1 A).
- The 220-character item limit and the 8-item cap are checked against one A4 page at the report's print size in Code Generation (BR9.5). If the chosen print size does not fit, the cap is lowered, never the font size.
- `reportDetails` and `lineShares` on bill-analysis are added in this unit's Code Generation, together with the change notes in section 15, because bill-analysis is already built.
- The Flesch formula is for English. Hindi and regional languages are out of Phase 1, so no other reading measure is needed now.
- Known gaps between this design and the code built in commit c5519b1, carried to findings-report Build and Test (the code is not changed in this design stage):
  - BR5.3: `report/breakdown.ts` sends the gap no finding explains to Explained; this design, following Q3 A, puts it under Could not be assessed (S23).
  - BR12.2: `wording/wordingRules.ts` lacks the delay and conditional-payment forms (delay, postpone, hold back, hold off, pay only after, wait to pay).
  - BR12.2 and FollowUpAction.byWhen: a check profile in `wording/profiles/define.ts` sets byWhen to a timing tied to paying the final bill; it needs a timing not tied to payment.
  - The served version stamp: `report/assemble.ts` stamps the deployed catalogue's content version, while finding text was worded under the revision's stored `contentVersion`; the stamp should show the revision's.
  - Tests for S21 (first look served with marks and the dispute pack asked for), S22 to S25, and the served-output scan in BR8.5.
- The `resolveSession` change (`patientDeceased`, section 15) has no change note in `contract-summary.md` yet. It is session-privacy's to enter when U2 is designed; this design records the need only.

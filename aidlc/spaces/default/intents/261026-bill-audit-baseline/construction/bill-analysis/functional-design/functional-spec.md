# Functional Specification — bill-analysis (U4)

This is the behavioural specification of bill-analysis: the ordered steps each operation of its interface (C10) follows, and the state machines of a page reading, a value and the case. It is the source of truth for workflows and state transitions. Data shapes are in `entities.md` and decision logic is in `rules.md`; the entity diagram and rules summary at the end are derived from those two files.

The unit has three parts, designed in three sections: **reading** (sections 2 and 3), the **bill model** (sections 4 to 8) and the **checks** (sections 9 to 11).

## Sources

- Unit definition, boundaries and responsibilities: `inception/units-generation/unit-of-work.md`, U4. Its 18 stories and their order: `inception/units-generation/unit-of-work-story-map.md` and `inception/user-stories/stories.md`.
- Behaviour of BillReading, BillModel and CheckEngine, and the interaction "a check, from upload to report, and a line fix": `inception/domain-design/components.md`; ADR-003, ADR-005, ADR-006, ADR-011.
- Interface C10, adapter C3, `RuleSnapshot`, the time-limit table, the error codes and D-CD15 (the first look): `inception/contract-design/contract-summary.md`.
- Requirements FR3, FR5 to FR8, FR9.8, FR14.4, NFR1, NFR2, NFR5, NFR6: `inception/requirements-analysis/requirements.md`. Check definitions: PRD §13.6 and §13.8.
- Build order of this unit's slices (Bolts 2 to 10): `inception/delivery-planning/bolt-plan.md`.
- Answers Q1 to Q8 in `functional-design-questions.md` in this folder.

## 1. Scope and boundaries

bill-analysis calls no other unit. Its callers and what each uses (C10):

| Caller | Operations | When |
|---|---|---|
| case-processing (U5) | `readPage`, `buildBillModel`, `runChecks` | In the fixed step order of a job: read, build bill model, check (ADR-003) |
| family-ui (U8) | `viewCase`, `viewLines`, `applyCaseConfirmation`, `applyLineCorrection` | Case details and lines screens; then it asks case-processing to re-run from the check step |
| session-privacy (U2) | `deleteSessionData`, `listSessionKeyedEntities` | Session end (ADR-002) |
| feedback-insights (U7) | `consentedExtract` | Session close, with storage consent only |
| accuracy-runner (U12) | `runChecksOnLabelled` | Offline accuracy runs on labelled bills |

What it does not do: it never chooses which checks are live (rules-access and test-set-quality do), never words a finding for the family (findings-report does, from `CheckResult`), never deletes an original file (document-intake does), and never queues or retries a job (case-processing does). Every operation returns a `Result`, and nothing from a bill enters a log or an error (contracts BR1.4).

## 2. Workflow W1: reading one page (`readPage`)

Called by case-processing for each page, up to 6 pages of one job at a time (D-CD15).

1. Validate the input (session, file, page, page number, document type, adapter); an invalid input returns `VALIDATION_FAILED`. The file ID and page number are new inputs of `readPage` that case-processing takes from document-intake's `pagesToProcess`, which already returns both (change note CN-7, section 16). Refuse with `SESSION_INVALID` if the session's deletion has started (contracts BR5.9).
2. Call `adapter.readPage` with the page image, the page number from step 1 and the document type. The adapter owns its time limit and retries (120 s per attempt, at most 3 retries within 6 minutes; contracts BR9.2).
3. If the adapter fails, store an ExtractionResult with state `failed` and its failure code, and return `READ_FAILED` (BR1.2).
4. Validate the returned PageReading against its schema; a reading that does not parse is treated as a failure with code `INTERNAL`.
5. If legibility is below `pageLegibilityMin`, store state `unreadable` with the legibility and page-of-page marker only, and return success with state `unreadable`, so case-processing can report page quality to document-intake for the re-upload prompt (BR1.3).
6. Move every row that contains an Indian script, or that the reader reported unread, into `unreadLines`, keeping only its amount text (BR1.4).
7. Compute the page fingerprint over the reading's ordered values (BR1.6).
8. Store the ExtractionResult with state `read`, replacing any earlier result for the same page, and return it with its line count and legibility.

Nothing in steps 2 to 8 writes page content to a log, a temporary file or an error reason. The page image is not kept by this unit.

## 3. State machine: a page reading (ExtractionResult)

```mermaid
stateDiagram-v2
    [*] --> Reading : readPage called
    Reading --> Read : reading returned and legible
    Reading --> Unreadable : legibility below the minimum
    Reading --> Failed : adapter gave up
    Read --> Reading : page read again (re-upload or retry)
    Unreadable --> Reading : page uploaded again
    Failed --> Reading : retry of the job
    Read --> [*] : session data deleted
    Unreadable --> [*] : session data deleted
    Failed --> [*] : session data deleted
```

<!-- Text fallback: a page reading starts when readPage is called and ends Read (legible reading returned), Unreadable (legibility below the minimum) or Failed (the adapter gave up). Any of the three can go back to Reading when the page is read again after a re-upload or a job retry. All three end when the session's data is deleted. -->

| From | Event | To | Effect |
|---|---|---|---|
| (none) | `readPage` called | Reading | Not stored until the reader answers |
| Reading | Legible reading | Read | Stored with values as printed (BR1.1) |
| Reading | Legibility below minimum | Unreadable | No values kept; legibility returned (BR1.3) |
| Reading | Adapter failure | Failed | No values; `READ_FAILED` returned (BR1.2) |
| Read, Unreadable, Failed | Page read again | Reading | The new result replaces the old one for the same page |
| Any | Session deletion | (deleted) | Removed with the session (BR16.2) |

A page is part of the bill model only while it is Read. The bill model is built from what is Read when `buildBillModel` runs; a page that becomes Read later reaches the model only when case-processing rebuilds it.

## 4. Workflow W2: building the bill model (`buildBillModel`)

Called by case-processing after the read step, and again after an added document is read (FR4.11). Deterministic: the same readings, corrections and snapshot give the same model. Time limit 60 s (Contract Design).

1. Validate the input and the snapshot; refuse with `SESSION_INVALID` once deletion has started.
2. Load every Read ExtractionResult of the session, ordered by file then page number.
3. **Duplicate pages.** Find exact copies by page fingerprint and near copies by bill, page number and matching line rows; keep the one read first (earliest read time, ties by file order then page number) and raise a `duplicate-page` issue for the rest (BR1.6).
4. **Documents.** Assign each reading to a bill document or a supporting record by its document type (BR3.3). Join bill files that share a bill number or that document-intake ordered as one document.
5. **Lines.** For each bill document, walk its rows in page order: skip repeated table headings, merge rows split by a page break, take section headings as `billSection`, send subtotal and total rows to BillTotals, and make every other row with a description and an amount a BillLine with a stable `lineKey` (BR1.5, BR4.1, BR3.2).
6. **Values.** Parse every amount, date, time and quantity (BR2.1 to BR2.4) and mark each value low or not against the snapshot's lines (BR2.5).
7. **Standard descriptions and categories.** Match each line to the catalogue in the fixed order code, name, keyword, unmatched (BR4.3 to BR4.6), then add drug, consumable, implant and fee details (BR4.7 to BR4.10). Raise an `unmatched-line` issue for each line in Other with no entry.
8. **Supporting records.** Build PaymentReceipts, the ClinicalSummary, PackageTerms (with the kind of price, BR3.12) and ImplantEvidence from their documents.
9. **Case details.** Fill each case field from the documents with its confidence; derive the age band and gender; leave absent fields empty (BR3.9, BR3.10). Patient identifiers stay in the ExtractionResults (BR1.7).
10. **Primary bill and bill stage.** Choose the primary bill in a fixed order: a final bill whatever the stage answer, else the latest interim bill, else none (then the case total is absent and checks needing it could not run). Then apply the bill stage passed in (or kept from the family's last confirmation) to decide which interim bills are reference-only, and set `billStageMismatch` when the bills do not fit the answer; the flag never changes the primary bill (BR3.4, BR3.5).
11. **Carried-in bills and totals.** Mark separate bills carried in by a primary-bill line (BR3.7), then compute the case total and each checked bill's unassessed amount, measured before bill-level discounts so none hides an unread line (BR3.6, BR3.8).
12. **Re-apply the family's work.** Re-apply every case confirmation and LineCorrection by key; drop corrections whose line no longer exists (BR3.1, BR3.2, BR5.5 to BR5.7).
13. **Consistency.** Compare identity and dates across documents (BR5.3, BR5.4) and run the arithmetic pre-test on the values as read to raise `possible-misread` issues (BR5.1).
14. Record the snapshot's versions and `builtAt`, store the model, and return the case ID and the open consistency issues.

If any step fails unexpectedly, nothing is stored (the previous model, if any, stays), and the operation returns `INTERNAL`; case-processing marks the step failed and offers a retry (FR7.3).

## 5. Workflow W3: confirming case details (`applyCaseConfirmation`)

1. Validate the fields (the C1 `CaseConfirmationBody` shape); refuse once deletion has started.
2. For each submitted field: if the value equals what was read, mark it confirmed with source `read`; otherwise set it with source `family`. Either way confidence becomes 1 (BR2.6, BR3.11).
3. A changed bill stage or payment mode is stored on the case. It takes effect when case-processing rebuilds the model and re-runs the checks, so the checklist and the letter order follow the new value (AC3.1.4).
4. Recompute `detailsConfirmed` (BR3.11) and store. Only the fields the family can submit are in this confirmation gate: hospital name and city, admission and discharge dates, treatment type, payment mode and insurer or TPA. Admission and discharge times are comparison values (DOC-04, and stated in LOS-01's facts), so a low-confidence time never holds the case unconfirmed. The caller then asks case-processing to re-run from the check step (or from the bill-model step when the bill stage changed).

## 6. Workflow W4: fixing or confirming a line (`applyLineCorrection`)

1. Validate the field and value against the line-correction contract; a line outside the session's case is `NOT_FOUND` (BR5.8).
2. Parse the new value as the field's type. If it does not parse, return `VALIDATION_FAILED` and change nothing.
3. If the parsed value equals the current value, record a LineCorrection of kind `confirmation` and mark the value confirmed (BR5.6).
4. Otherwise record a LineCorrection of kind `correction` with old value, new value and time, set the value, mark it confirmed and the line `correctedByUser` (BR5.5).
5. For a description fix, re-match the line to the catalogue unless the family has set its category; for a category fix, keep the family's category (BR5.7).
6. Recompute the line's `toConfirm` and confidence, re-check any `possible-misread` issue that names this line (BR5.2), and return the correction ID.

The caller then asks case-processing to re-run from the check step, so the findings and the report update in the same session (AC3.5.2, FR10.5).

## 7. State machine: a value as read

Applies to every amount, quantity, rate, date and time on a line, every case field, and every value a consistency issue names.

```mermaid
stateDiagram-v2
    [*] --> Settled : read at or above its low line
    [*] --> ToConfirm : read below its low line, or ambiguous
    ToConfirm --> Confirmed : family submits it unchanged
    ToConfirm --> Corrected : family submits a new value
    Settled --> Confirmed : family submits it unchanged
    Settled --> Corrected : family submits a new value
    Confirmed --> Corrected : family changes it later
    Corrected --> Corrected : family changes it again
```

<!-- Text fallback: a value starts Settled when it was read at or above its low-confidence line, or ToConfirm when it was below the line or ambiguous. Submitting it unchanged makes it Confirmed; submitting a new value makes it Corrected. A Settled value can also be confirmed or corrected, and a Confirmed or Corrected value can be corrected again. -->

| State | Used by checks? | Shown to the family as |
|---|---|---|
| Settled | Yes | The value with its confidence |
| ToConfirm | No: results that need it wait (BR6.5) | Marked to confirm, in text and not only by colour (AC3.4.1, family-ui) |
| Confirmed | Yes, confidence 1 | The value, confirmed |
| Corrected | Yes, confidence 1 | The new value, marked "corrected by you" (AC3.5.3) |

## 8. State machine: the case

| State | Meaning | Entered when | Leaves when |
|---|---|---|---|
| Not built | No bill model yet | Session starts | The first `buildBillModel` succeeds |
| Built, to confirm | Model exists; a line is to confirm, or a gate case field (BR3.11) is low and unconfirmed, or the family has not yet submitted the case details | A build, or a correction that leaves values to confirm | No line is to confirm, no gate field is low and unconfirmed, and the family has submitted the case details |
| Confirmed | Nothing left to confirm; empty gate fields may remain, and checks needing them could not run | The last confirmation | A rebuild adds values to confirm (an added document) |
| Deleted | Session ended | `deleteSessionData` | (end) |

A rebuild keeps the same case ID and every confirmation and correction (BR3.1). The run purpose follows the values, not the submission: first-look while a line is to confirm or a gate field is low and unconfirmed, full once none is (BR6.6). A family who has not yet pressed confirm on fully settled details therefore gets a full run, while the case stays "Built, to confirm" until they submit.

## 9. Workflow W5: running the checks (`runChecks`)

Called by case-processing after the bill model is built, and again after every confirmation, fix or added document. Time limit 60 s. Deterministic (NFR6).

1. Validate the input; refuse once deletion has started. Load the case; if there is none, return `NOT_FOUND`.
2. Read `AnalysisSettings` and the check states from the snapshot.
3. Compute the input digest over the values the checks read, and decide the run purpose (BR6.6, BR6.11).
4. For each check in code, in checkId order: skip it if its state is off or it is absent from the snapshot (BR6.1); otherwise run it on the checked bills only, with unread lines and reference-only bills excluded (BR6.7).
5. Within a check: test its required inputs and record "could not run" with the reason and the missing input if one is absent (BR6.4); compute candidate results; drop results that need a value still to confirm (BR6.5); keep a difference only above the tolerance (BR6.8); give each result its class, confidence, route, lines, amounts, reference and facts (BR6.9, BR6.10, BR6.12).
6. If a check faults, record "could not run - internal error" for it and continue (BR6.13).
7. Store a new CheckRun with the next run number and its outcomes (sorted by checkId, results by resultKey), recording the snapshot's versions.
8. Return the run ID and the outcomes, shadow ones included and marked. findings-report receives them from case-processing and never shows a shadow outcome (BR6.2).

The first-look run (D-CD15) is this same workflow on the lines as read: results that need unconfirmed low values wait, and findings-report shows only a count and topics (D-US14).

## 10. Check specifications

Every check below reads its numbers from the snapshot and its state from the snapshot (ADR-006). Two tolerances apply (BR6.8): `calculationTolerancePaise`, starting at ₹1.00 (Q4 A), for the calculation checks, the package price and total matching; and `priceTolerancePaise`, starting at 0, for per-unit prices and rates, so a price even one paisa above its limit is reported. All amounts are compared in whole paise.

### 10.1 Calculation checks (launch; Likely error, High; ask the hospital)

| Check | Compares | Could not run when | Rule |
|---|---|---|---|
| CAL-01 Line amount | quantity × rate with gross (or net); gross − discount + tax with net | quantity, rate or amount missing | BR7.1 |
| CAL-02 Section subtotals | lines under a section with its printed subtotal | no section subtotals printed | BR7.2 |
| CAL-03 Grand total | subtotals (or lines) + round-off with the bill total | no bill total printed | BR7.3 |
| CAL-04 Discounts | stated rate × base with the printed discount; line discounts with the total discount | no discount printed | BR7.4 |
| CAL-06 Credits | receipts with advances and amount paid on the bill | no receipts uploaded | BR7.5 |
| CAL-07 Balance due | total − discounts − advances − payments − insurer-approved with the balance printed | no balance printed | BR7.6 |

A comparison that fails on a value still to confirm is a possible misread for the family, not a finding (BR5.1). CAL-02 and CAL-03 could not run for a section or bill that holds an unread line, because its money is counted under "could not be assessed" instead (BR3.8).

### 10.2 Duplicate checks

| Check | Wave | Finds | Class | Rule |
|---|---|---|---|---|
| DUP-01 Exact duplicates | launch | same item, date, quantity, rate and amount on two lines of one bill | Likely error for once-a-day items or same hospital code and time; otherwise Worth asking (Q6 A) | BR8.1 |
| DUP-06 Cross-bill duplicates | launch | same item on the hospital bill and a separate pharmacy bill not carried in | Likely error | BR8.2 |
| DUP-07 Interim carry-forward | launch | an interim bill's amount counted twice in the final bill | Likely error | BR8.3 |
| DUP-03 Repeated investigations | shadow | same test on two days in the window with no mention in the discharge summary | Worth asking | BR8.4 |
| DUP-04 Duplicate professional visits | shadow | same doctor, same day, more visits than the daily number | Worth asking | BR8.5 |
| DUP-05 Package and itemised | shadow | a package line plus itemised lines for what it covers | Worth asking | BR8.6 |

### 10.3 Stay and room checks

| Check | Wave | Finds | Class | Rule |
|---|---|---|---|---|
| LOS-01 Room days vs stay | launch | more bed days billed than calendar days including both ends (Q5 A) | Likely error; states the convention | BR9.1, BR9.2 |
| LOS-03 Out-of-window charges | launch | charges dated before admission or after discharge | Likely error | BR9.3 |
| RM-02 Room rate consistency | launch | different daily rates within one room category | Likely error; a category change is not a finding | BR10.1 |

Still in hospital, LOS-01 counts the stay to the bill date and LOS-03 checks only the before-admission side.

### 10.4 Price checks

| Check | Wave | Limit | Could not run when | Rule |
|---|---|---|---|---|
| RX-01 Above MRP | launch | printed MRP of the billed unit | no MRP printed (DOC-06 reports it) | BR11.1, BR11.2 |
| RX-02 Above ceiling price | launch | NPPA ceiling per unit plus GST, times pack size | pack size or unit cannot be matched; list or GST rate absent | BR11.3 |
| RX-03 Rate inconsistency | launch | the same drug's other rates in the bill | drug identity unknown and no normalised match | BR11.4 |
| CON-04 Consumables above MRP | launch | printed MRP | no MRP printed | BR12.1 |
| IMP-02 Price cap | launch | NPPA device cap plus GST for stents and knee implants; MRP otherwise | no invoice, sticker or printed MRP (DOC-05 asks for the invoice) | BR12.2 |

A charge exactly at its limit gives no finding. No price finding gives CGHS, PM-JAY or an internal benchmark as its reason (BR6.12).

### 10.5 Package checks

| Check | Wave | Finds | Class | Rule |
|---|---|---|---|---|
| PKG-01 Package rate | launch | billed package price differing from a stated fixed price | Likely error | BR13.1 |
| PKG-01 Package rate | launch | billed package price above a non-binding estimate's upper figure | Worth asking (Q7 A) | BR13.2 |
| PKG-02 Inclusions billed separately | shadow | itemised lines for items the hospital's own terms include | Worth asking | BR13.4 |
| PKG-03 Stay beyond package | shadow | bed days beyond the package days | Worth asking | BR13.5 |

Outcomes for each combination (BR13.3, ADR-011):

| Package line on the bill | Package letter, estimate or package price on the bill | Outcome |
|---|---|---|
| Yes | Yes | PKG-01 as above; PKG-02 and PKG-03 when inclusions or package days are stated |
| Yes | No | Could not run, naming the package letter or estimate (AC4.7.3) |
| No | Yes | Could not run: no package charge found on the bill |
| No | No | No finding: the bill has no package |

### 10.6 Document checks (guidance from launch)

| Check | Gives guidance when | Settling document | Rule |
|---|---|---|---|
| DOC-01 Itemised bill available | summary-only bill; lines with no dates or quantities; fees with no doctor's name | itemised bill | BR14.2 |
| DOC-02 Missing pages and page totals | a page missing by its numbering; page totals not carrying into the grand total | the missing page (you can sort this out) | BR14.3 |
| DOC-03 Identity consistency | patient name, age, gender or UHID differ between documents | the right document | BR5.3, BR14.4 |
| DOC-04 Date consistency | admission or discharge dates differ between bill and summary | the right document | BR5.4, BR14.4 |
| DOC-05 Implant documentation | an implant billed with no invoice or sticker | implant invoice or sticker | BR14.5 |
| DOC-06 Pharmacy detail sufficiency | drug lines missing batch, MRP or quantity | pharmacy bill with details | BR14.6 |
| DOC-07 Discharge summary completeness | diagnosis, procedure, dates or signatures missing | complete discharge summary | BR14.7 |
| DOC-08 Payment evidence | receipts not matching the amount paid; amount paid with no receipt | payment receipts | BR14.8 |

### 10.7 Shadow capabilities for FR8.6 and FR8.7

| Check | Finds | Until ranges are loaded | Rule |
|---|---|---|---|
| CLN-01 Profile-inconsistent items | an item restricted to another gender or age band than the patient's | could not run — no reference data | BR15.1 |
| CON-03 Consumable quantity | a consumable's quantity per day of stay above its typical range | could not run — no reference data | BR15.2 |

## 11. Workflow W6: checks on a labelled bill (`runChecksOnLabelled`)

1. Read the labelled bill's `schemaVersion`; refuse an unknown version with `SCHEMA_VERSION_UNKNOWN` (BR6.14).
2. Validate it against the LabelledBill shape; a field outside the shape is `VALIDATION_FAILED`.
3. Build an in-memory bill model with every value confirmed; nothing is stored and no session is involved.
4. Run W5 steps 2 to 6 unchanged, so live and shadow checks behave exactly as for a family's bill.
5. Return every outcome, shadow included. The runner turns them into precision and missed-issue scores against the answer key (US9.4).

## 12. Workflow W7: views and the consented extract

- `viewCase`: returns each case field with its value, confidence and confirmation, the bill stage and `billStageMismatch`; an empty field is returned without a value so the screen shows "Please fill in" (AC3.1.3).
- `viewLines`: returns every line of the checked bills with original and standard description, page, category, amounts with confidence, and whether it was corrected; the "could not be read" list with page and reason; and the line IDs to confirm. An empty unread list is returned empty, so no list is shown (BR16.3, AC3.6.3).
- `consentedExtract`: returns the case without identifiers, with age band and gender, the lines and the clinical summary (BR16.4). feedback-insights then replaces dates with the day of the stay (D-US21).

All three refuse with `NOT_FOUND` when the session has no case.

## 13. Workflow W8: deleting a session's data

1. session-privacy calls `deleteSessionData` after cancelling the job (contracts BR5.7).
2. Mark the session closed in this unit; every later write for it returns `SESSION_INVALID` (contracts BR5.9).
3. Wait for any write already under way to finish.
4. Delete every ExtractionResult, the Case with all its children (BillDocument, BillLine, BillTotals, PaymentReceipt, ClinicalSummary, PackageTerms, ImplantEvidence, LineCorrection, ConsistencyIssue) and every CheckRun with its outcomes.
5. Answer `deleted`, also when nothing was held (idempotent, contracts BR5.4).

## 14. Business scenarios (synthetic bills)

Each scenario is a test on a synthetic bill with its answer key and the recorded-output adapter.

| # | Scenario | Path | Expected |
|---|---|---|---|
| S1 | Clean digital PDF final bill, discharge summary, no errors | W1 → W2 → W5 | All lines read and categorised; no consistency issue; calculation checks give no finding (AC4.1.7) |
| S2 | One amount misread with low confidence breaks a subtotal | W2 → W5 → W4 → W5 | First run: `possible-misread` and CAL-02 waits; family confirms the right value; second run: no finding (AC3.4.2) |
| S3 | High-confidence subtotal that does not add up | W2 → W5 | CAL-02 Likely error naming the section and difference; nothing to confirm (AC3.4.4) |
| S4 | A line partly in Devanagari | W1 → W2 → W5 | Line in "could not be read"; in no result; its amount in the unassessed amount (AC3.6.1, AC3.6.2) |
| S5 | At discharge: final bill, two interim bills, a pharmacy bill the final bill carries in, receipts | W2 → W5 | Interim bills reference-only; pharmacy bill carried in and not added to the case total; DUP-07 finds an interim bill counted twice (AC4.2.3) |
| S6 | Package estimate of ₹1,50,000 to ₹1,80,000, package billed ₹1,95,000 | W2 → W5 | PKG-01 Worth asking with both amounts; at ₹1,70,000, no finding (Q7 A) |
| S7 | No discharge summary | W2 → W5 | Checks needing it record "could not run — missing document" (AC3.11.2) |
| S8 | Reader fails on one page of five | W1 | Page Failed, `READ_FAILED` returned, other pages read; checks needing that bill's totals could not run (AC3.8.3) |
| S9 | Family fixes a line amount after the report | W4 → W5 | Correction recorded; CAL-01 finding on that line goes away; line marked corrected (AC3.5.2, AC3.5.3) |
| S10 | Admitted 23:30, discharged 00:30 next day, 3 room days billed | W5 | LOS-01 Likely error: 3 billed, 2 days of stay, calendar days including both ends (AC4.3.4) |
| S11 | The same page uploaded twice, and separately photographed twice with small reading differences | W1 → W2 → W5 | One `duplicate-page` issue each; no DUP-01 result (BR1.6) |
| S12 | Same synthetic case run twice with one snapshot | W5 twice | Identical outcomes and result keys (NFR6) |
| S13 | Gross ₹50,000, bill-level discount ₹2,000, net ₹48,000; one Hindi line of ₹1,200 whose amount is unreadable | W2 → W5 | Unassessed amount ₹1,200 (gross minus the read lines), not 0; CAL-03 could not run for that bill, so the ₹1,200 is not also a calculation difference (BR3.8) |
| S14 | "At discharge" answered, but only two interim bills uploaded | W2 → W5 | The latest interim bill is primary and checked; the earlier one is unchecked; the stage mismatch is flagged (BR3.4, BR3.5) |
| S15 | Drug billed per tablet at ₹4.50, ceiling ₹4.00 per tablet plus GST; another line billed per strip of 10 | W5 | First line compared per tablet; strip line compared with the ceiling times 10; a strip of unknown size could not run (BR11.3) |

## 15. Error handling and recovery

| Situation | Operation | Returned | What the caller does |
|---|---|---|---|
| Reader gives up on a page | `readPage` | `READ_FAILED`; page Failed | case-processing continues with other pages and still releases the original (FR2.3) |
| Page below legibility minimum | `readPage` | Success, state unreadable | case-processing reports page quality; document-intake asks for a re-upload |
| Store unavailable after its retries | any | `STORE_UNAVAILABLE` | case-processing marks the step failed and offers a retry |
| Unexpected fault while building | `buildBillModel` | `INTERNAL`; previous model kept | Step failed; retry offered (FR7.3) |
| One check faults | `runChecks` | Success; that check "could not run — internal error" | Report lists it as not run |
| Session deletion started | any write | `SESSION_INVALID` | Caller stops; the session has ended |
| Line or case not in this session | `applyLineCorrection`, views | `NOT_FOUND` | Shown as not found |
| Bad correction value | `applyLineCorrection` | `VALIDATION_FAILED`; nothing changed | Screen asks for a valid value |
| Unknown labelled-bill version | `runChecksOnLabelled` | `SCHEMA_VERSION_UNKNOWN` | Runner stops that bill |

Recoverable errors are the store and reader ones, retried at the edges named in Contract Design. Everything else is a fast failure returned to the caller, never swallowed (Construction guardrails).

## 16. Changes to shared shapes and needs from other units

All changes are additive under the contracts unit's change rules (contracts BR4.4); none removes or renames a field.

| Shape or registry | Change | Consumers |
|---|---|---|
| `ExtractionResult` | Adds the reading's fields in `entities.md`; `state` gains `unreadable` | case-processing |
| `CheckOutcome` | Adds `stateAtRun`, `reasonNotRun`, `missingInput`, `results` (CheckResult) | case-processing, findings-report |
| `ConsistencyIssue` | Adds the fields in `entities.md` | case-processing, family-ui |
| `CaseView`, `LineView`, `LinesView` | Add admission and discharge times, standard description, match status, other amounts, corrected flag | family-ui |
| Session-keyed entity registry | BillDocument, PaymentReceipt and ImplantEvidence added as children of Case | session-privacy (deletion list) |
| ID kinds | `BillDocumentId` (prefix `bdc_`) | none outside this unit |
| C10 `readPage` input (change note CN-7) | Adds required `fileId` and `pageNumber`. Adding a required input is a breaking change (contracts BR4.4), so CN-7 is entered under Change Notes in `contract-summary.md` in the same commit as the code. Its one consumer, case-processing, already receives both from document-intake's `pagesToProcess` | case-processing (U5); the bill-analysis stand-in is replaced by this unit |

Acceptance criteria refined by this design (Q6 A and Q7 A, confirmed by the user): AC4.2.1 says an exact repeat is a "Likely error"; under Q6 A it is a Likely error for once-a-day items or lines sharing the hospital code and time, and "Worth asking" otherwise. AC4.7.1 says a differing package price is a "Likely error"; under Q7 A that holds for a fixed package price, while a bill above a non-binding estimate is "Worth asking". Tests for both criteria follow this design.

Needs from other units:
- **rules-access (U9):** publish in every snapshot the AnalysisSettings, the catalogue fields in CatalogueEntryAsRead, the abbreviation list and keyword rules, and the reference lists NPPA ceilings, device caps, GST rates on ceilings, IRDAI Lists II to IV, item profile restrictions and typical consumable quantities. Until U9 is built, a fixture snapshot holds synthetic values.
- **case-processing (U5):** pass the bill stage to `buildBillModel`, rebuild from the bill-model step when the bill stage changes, and pass `runChecks` outcomes to findings-report unchanged.
- **findings-report (U6):** build findings only from live outcomes, use `resultKey` to keep marks and ratings across re-runs, and word every result from its facts.

## 17. Entity relationships (derived from `entities.md`)

```mermaid
erDiagram
    SESSION ||--o{ EXTRACTION_RESULT : has
    SESSION ||--o| CASE : has
    SESSION ||--o{ CHECK_RUN : has
    UPLOADED_FILE ||--o{ EXTRACTION_RESULT : "read into"
    CASE ||--|{ BILL_DOCUMENT : holds
    BILL_DOCUMENT ||--o{ BILL_LINE : lists
    BILL_DOCUMENT ||--|| BILL_TOTALS : prints
    CASE ||--o{ PAYMENT_RECEIPT : holds
    CASE ||--o| CLINICAL_SUMMARY : holds
    CASE ||--o| PACKAGE_TERMS : holds
    CASE ||--o{ IMPLANT_EVIDENCE : holds
    CASE ||--o{ CONSISTENCY_ISSUE : raises
    BILL_LINE ||--o{ LINE_CORRECTION : "corrected by"
    CATALOGUE_ENTRY |o--o{ BILL_LINE : "standard for"
    CHECK_RUN ||--|{ CHECK_OUTCOME : records
    CHECK_OUTCOME ||--o{ CHECK_RESULT : contains
    CHECK_RESULT }o--o{ BILL_LINE : cites
```

<!-- Text fallback: a session has many extraction results (each read from one uploaded file), at most one case and many check runs. A case holds one or more bill documents, each listing many bill lines and printing one set of bill totals; it also holds payment receipts, at most one clinical summary, at most one set of package terms, implant evidence and consistency issues. A bill line may have line corrections and maps to at most one catalogue entry. A check run records one or more check outcomes; each outcome contains check results that cite bill lines. -->

## 18. Rules summary (derived from `rules.md`)

| Group | Rules | Covers |
|---|---|---|
| Reading | BR1.1 to BR1.7 | Adapter only; failed, unreadable and duplicate pages; Indian-script lines; cross-page tables; identifiers kept apart |
| Values | BR2.1 to BR2.7 | Lakh and crore amounts; day-first dates; low-confidence lines 0.85 and 0.70 |
| Case and bill documents | BR3.1 to BR3.12 | Several bill documents; bill stage; case total; carried-in bills; unassessed amount; case details; package terms |
| Lines and categories | BR4.1 to BR4.10 | Deterministic matching; ties; 21 categories; drug, consumable, implant and fee details |
| Consistency and corrections | BR5.1 to BR5.8 | Misread versus billing error; identity and date comparison; corrections and confirmations |
| Check runner | BR6.1 to BR6.14 | Live, shadow, off; could-not-run reasons; tolerance; evidence; reproducibility; labelled bills |
| Check families | BR7 to BR15 | CAL, DUP, LOS, RM, RX, CON, IMP, PKG, DOC, CLN |
| Storage and views | BR16.1 to BR16.4 | Registry, deletion, line view, consented extract |

## Assumptions & Open Questions

- The reader trial (OQ8) has not chosen a reader. The low-confidence lines, the legibility minimum and the mapping of each reader's field names to the ReadValue `field` names are settled with the trial; the recorded-output adapter uses this design's field names.
- NPPA ceiling prices and device caps are assumed to exclude GST; to validate when the launch reference data is loaded (US8.4).
- Whether readers report signatures on a discharge summary is unknown; DOC-07 reports signatures as "could not check" until they do.
- A page re-uploaded as a new file keeps its line corrections only when its bill number was read, because the line identity uses the bill number, else the file (BR3.2).
- DUP-03 and DUP-04 have no production settings until rules-access sets them; test snapshots use a 3-day window and 1 consultant visit a day so AC4.2.4 to AC4.2.6 can be tested.
- The price tolerance starts at 0 (BR6.8). The ₹1.00 tolerance agreed in Q4 covers the calculation checks only; extending any tolerance to prices would be a new decision.
- This is the largest unit; its build is split across Bolts 2 to 10 in `inception/delivery-planning/bolt-plan.md`. Each Bolt builds the sections of this design its stories need, and this document stays the single design for all of them.
- Delivery-planning and contract-design are marked as changed since their approval (the contracts unit added change notes CN-1 to CN-6 to `contract-summary.md`). This design uses the current `contract-summary.md`, including those notes.

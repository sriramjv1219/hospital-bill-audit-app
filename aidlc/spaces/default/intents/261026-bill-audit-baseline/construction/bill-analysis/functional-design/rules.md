# Business Rules — bill-analysis (U4)

These rules govern reading, the bill model and the checks in `entities.md`. They add to the contracts unit's rules (BR1 to BR10 in `construction/contracts/functional-design/rules.md`), which bill-analysis keeps in full: every operation returns a `Result`, money is whole paise, nothing from a bill reaches a log, a published snapshot never changes, and the adapter returns values as printed. Where a rule below names a number, that number is read from the pinned rule snapshot (ADR-006), with the starting value agreed in the questions file.

## Sources

- Unit definition and the R-01 answer: `inception/units-generation/unit-of-work.md`, U4. Stories: `inception/units-generation/unit-of-work-story-map.md` and `inception/user-stories/stories.md`.
- Behaviour of BillReading, BillModel and CheckEngine: `inception/domain-design/components.md`; ADR-005, ADR-006, ADR-011.
- C3, C6, C10, the time limits and the error codes: `inception/contract-design/contract-summary.md`.
- Requirements FR3.1, FR3.2, FR5, FR6, FR7, FR8.1 to FR8.11, FR9.8, FR14.4, NFR5, NFR6, NFR13: `inception/requirements-analysis/requirements.md`. Check definitions: PRD §13.6 and §13.8.
- Answers Q1 to Q8 and the decisions applied directly in `functional-design-questions.md` in this folder.

## Rules (source of truth)

```yaml
rules:
  # ---------- BR1 Reading a page ----------
  - id: BR1.1
    statement: "A page is read only through the adapter passed in, and only a reader that has passed the data-processor check may be wired in production; every result records the reader name and version."
    category: constraint
    appliesTo: "readPage, ExtractionResult"
    trigger: "case-processing asks for a page to be read"
    logic: "IF the adapter returns a PageReading THEN keep it as printed with readerName and readerVersion; nothing calls a reader any other way."
    violation: "A test wiring a non-adapter path fails; a result without reader name and version is refused."
    source: "ADR-005; NFR19; contracts BR9.4"
  - id: BR1.2
    statement: "A page the adapter gives up on is recorded as failed with no values, readPage returns READ_FAILED, and the job carries on with other pages."
    category: policy
    appliesTo: "readPage"
    trigger: "the adapter returns READ_TIMEOUT, READ_REJECTED, SERVICE_UNAVAILABLE or INTERNAL after its retries"
    logic: "IF reading fails THEN store ExtractionResult with state failed and the failure code, no lines, and return Failure READ_FAILED; the original is released by case-processing as for any page (FR2.3)."
    violation: "A failed page that produces lines, or a job that stops on one failed page, fails the failure-path test."
    source: "AC3.8.3; FR7.3; contracts BR9.2"
  - id: BR1.3
    statement: "A page below the legibility minimum is unreadable, gives no lines and is reported as such so the family is asked to upload it again."
    category: validation
    appliesTo: "readPage, ExtractionResult.legibility"
    trigger: "a reading is returned"
    logic: "IF legibility is below pageLegibilityMin (starting 0.40) THEN state is unreadable, no header, line, total or summary values are kept, and the legibility is returned for document-intake's re-upload prompt."
    violation: "A blurred synthetic page producing lines fails the test."
    source: "AC3.10.3; FR4.7"
  - id: BR1.4
    statement: "A line with any character from Devanagari or another Indian script, or one the reader lists as unread, goes to the \"could not be read\" list and into no check."
    category: validation
    appliesTo: "ExtractionResult.unreadLines, BillLine"
    trigger: "a reading is returned, and again when the bill model is built"
    logic: "IF a row's description contains a character in the Unicode blocks for Devanagari, Bengali, Gurmukhi, Gujarati, Oriya, Tamil, Telugu, Kannada or Malayalam, or the reader reports it unread, THEN it becomes an UnreadLine (reason non-latin-script or reader-reported) keeping only its amount text, and never a BillLine."
    violation: "A synthetic Devanagari line appearing as a BillLine or in any CheckResult fails the test."
    source: "FR5.6; AC3.6.1; AC3.6.2"
  - id: BR1.5
    statement: "A table that runs across pages is joined in page order, a repeated table header is not a line, and a line split by a page break is captured once."
    category: calculation
    appliesTo: "bill model build, BillLine.order"
    trigger: "building lines from consecutive pages of one bill document"
    logic: "IF the first row of page n+1 repeats the column headings of page n THEN skip it; IF the last row of page n has a description but no amount AND the first row of page n+1 has amounts but no description THEN merge them into one line keyed by the first row; lines are ordered by page then by position."
    violation: "A synthetic cross-page table read with a missing, doubled or reordered line fails AC3.8.2."
    source: "AC3.8.2; FR5.5"
  - id: BR1.6
    statement: "Two pages that are copies of one page are one page; the later copy adds nothing. Pages are copies when their readings are identical, or when they come from the same bill and page number and most of their line rows match."
    category: constraint
    appliesTo: "ExtractionResult.pageFingerprint, bill model build"
    trigger: "building the bill model"
    logic: "IF two results have the same pageFingerprint, OR they share document type, bill number (or file) and printed page number AND at least nearDuplicatePageShare (starting 0.90) of the shorter page's line rows match the other page on normalised description and net amount, THEN keep the one read first (earliest readAt, ties by file order then page number), raise a ConsistencyIssue duplicate-page naming both files, and never build the copy's lines; so a page photographed twice never gives DUP-01."
    violation: "A synthetic bill with one page uploaded twice, or photographed twice with small reading differences, giving any duplicate-charge result fails the test."
    source: "Decision applied directly in functional-design-questions.md; FR4.6"
  - id: BR1.7
    statement: "Patient name, age, gender, UHID or IP number, phone, address and policy number are kept only in the page's ExtractionResult, used only to compare documents and derive the age band, and are never copied into the case, a line, an outcome, a log or an error."
    category: constraint
    appliesTo: "ExtractionResult.headerFields, Case, BillLine, CheckResult"
    trigger: "any build or check"
    logic: "IF a header field is a patient identifier THEN it is read only by DOC-03 and by the age-band and gender derivation; Case keeps only patientAgeBand and patientGender."
    violation: "A data-inventory test that finds any of these fields outside ExtractionResult fails."
    source: "FR3.1; FR2.2; components.md BillModel; contracts BR1.4"

  # ---------- BR2 Turning printed text into values ----------
  - id: BR2.1
    statement: "Amounts are parsed from Indian or international digit grouping, with or without a rupee sign, \"Rs\", \"INR\" or a trailing \"/-\", into whole paise."
    category: calculation
    appliesTo: "every ValueRead holding paise"
    trigger: "building the bill model, or a family correction"
    logic: "IF the text is digits with commas in either the Indian pattern (1,25,000.00) or the international pattern (125,000.00), at most two decimals, and an optional currency mark THEN value is the amount in paise; a trailing \"Cr\" or \"CR\", enclosing parentheses or a leading minus makes it negative where the field is signed; any other text has no value."
    violation: "A parse test over the synthetic amount corpus (lakh and crore grouping included) gives a wrong or missing value."
    source: "FR5.5; NFR13; AC3.10.2; contracts BR2.1, BR9.3"
  - id: BR2.2
    statement: "An amount whose grouping or decimal mark is ambiguous gets no value and is sent to the family to confirm."
    category: validation
    appliesTo: "ValueRead"
    trigger: "parsing an amount"
    logic: "IF the text could mean two different amounts (for example \"1.250\" or \"12,50\" or mixed separators) THEN value is absent and confidence is set below the low line."
    violation: "An ambiguous synthetic amount producing a value fails the test."
    source: "FR5.7; FR7.2"
  - id: BR2.3
    statement: "Dates are read day first, as Indian bills print them; two-digit years mean 20xx; times are IST and stored as UTC instants."
    category: calculation
    appliesTo: "ValueRead holding a date or time"
    trigger: "parsing a date or time"
    logic: "IF the text is dd/mm/yyyy, dd-mm-yy, dd.mm.yyyy or dd Mon yyyy THEN read it day first; IF the day-first reading is not a real date THEN no value and below the low line; never read month first."
    violation: "The date parse test fails on any of the listed forms or accepts 31/02."
    source: "NFR13; contracts BR2.6"
  - id: BR2.4
    statement: "Quantities are non-negative decimals with at most three decimal places, and the printed unit is kept as text."
    category: validation
    appliesTo: "BillLine.quantity, BillLine.unit"
    trigger: "parsing a quantity"
    logic: "IF the text parses as a non-negative number with at most three decimals THEN that is the value; otherwise no value."
    violation: "A negative or unparsed quantity reaching a check fails the test."
    source: "FR5.2"
  - id: BR2.5
    statement: "A value is low-confidence when its confidence is below the line for its kind - 0.85 for amounts, quantities, rates, dates and times, 0.70 for descriptions and names - both read from the snapshot."
    category: policy
    appliesTo: "ValueRead, CaseField"
    trigger: "building the bill model"
    logic: "IF the value is a number, date or time AND confidence < lowConfidenceNumbers THEN low; IF the value is text AND confidence < lowConfidenceText THEN low; a value with no parsed value is always low."
    violation: "A test with confidences just above and below each line gives the wrong marking."
    source: "Q3 A; FR5.7"
  - id: BR2.6
    statement: "A confirmed value has confidence 1 and is never low, whatever the reader said."
    category: policy
    appliesTo: "ValueRead, CaseField"
    trigger: "a confirmation or correction"
    logic: "IF the family confirms or corrects a value THEN confirmed is true and confidence is 1."
    violation: "A confirmed value still marked low fails the test."
    source: "FR7.4"
  - id: BR2.7
    statement: "A line is to confirm while any of its amounts, quantity, rate or date is low and unconfirmed, or its description is low and unconfirmed."
    category: calculation
    appliesTo: "BillLine.toConfirm, LinesView.toConfirm"
    trigger: "building the bill model, or a confirmation or correction"
    logic: "toConfirm = any value of the line is low AND not confirmed; confidence = the lowest confidence among the line's values."
    violation: "A line with one low unconfirmed amount missing from toConfirm fails the test."
    source: "FR5.7; AC3.4.1"

  # ---------- BR3 Bill documents and the case ----------
  - id: BR3.1
    statement: "Each session has one case, built from that session's extraction results, the pinned snapshot and the bill stage; building again replaces the model but keeps every confirmation and correction."
    category: constraint
    appliesTo: "buildBillModel, Case"
    trigger: "case-processing asks for the bill model to be built or rebuilt"
    logic: "IF the session has a case THEN rebuild it in place with the same caseId and re-apply every LineCorrection and case confirmation by key; record the snapshot's versions on the case."
    violation: "A rebuild that loses a correction, changes the caseId or omits the versions fails the test."
    source: "FR3.1; FR5.8; contracts BR8.1"
  - id: BR3.2
    statement: "A line keeps the same identity across rebuilds, given by its bill number, page and position, so confirmations and corrections follow it; a correction whose line no longer exists is dropped."
    category: constraint
    appliesTo: "BillLine.lineKey, LineCorrection.lineKey"
    trigger: "a rebuild"
    logic: "lineKey = the bill document's bill number (else the file ID when no bill number is read) + page number + rounded box position of the line's first row; IF a correction's lineKey is found THEN re-apply it; ELSE drop it. A page re-uploaded as a new file keeps its corrections when its bill number was read; otherwise they are dropped."
    violation: "Re-reading an unchanged synthetic bill gives a different lineKey or loses a correction."
    source: "FR5.8; FR10.5"
  - id: BR3.3
    statement: "Each bill file becomes part of one bill document with a role; receipts, the discharge summary, package documents and implant documents become their own supporting records, not bills."
    category: calculation
    appliesTo: "BillDocument, PaymentReceipt, ClinicalSummary, PackageTerms, ImplantEvidence"
    trigger: "building the bill model"
    logic: "final-bill gives primary-hospital, interim-bill gives interim-hospital, pharmacy-bill gives pharmacy, any other bill gives other-bill; files with the same bill number, or pages document-intake ordered as one document, join one bill document; payment-receipt, discharge-summary, package-letter, estimate, implant-invoice and implant-sticker give their own records; not-a-hospital-document and investigation-report give no bill content."
    violation: "A synthetic set with each document type classified wrongly into the model fails the test."
    source: "Q1 A; FR4.1; FR4.5"
  - id: BR3.4
    statement: "Exactly one bill is primary, chosen in this order - a final bill whatever the stage answer, else the latest interim bill, else none; which other bills are checked follows the bill stage."
    category: policy
    appliesTo: "BillDocument.role, BillDocument.checked, BillDocument.inCaseTotal"
    trigger: "building the bill model"
    logic: "1) IF a final bill exists THEN it is primary; IF billStage is at-discharge or already-paid THEN interim bills are reference-only (unchecked, out of the case total) for DUP-07; IF billStage is still-in-hospital THEN interim bills are unchecked and out of the total. 2) ELSE IF interim bills exist THEN the latest (by bill date, else period end) is primary and checked, and the other interim bills are unchecked and out of the total (nothing carries over, FR4.10). 3) ELSE no primary bill: caseTotal is absent and every check needing the primary bill records could-not-run missing-document (final or interim bill). Pharmacy and other bills are checked in every stage. BR3.5 only flags mismatches; it never changes this choice."
    violation: "An interim bill counted in the case total beside a final bill, no primary bill when only interim bills exist, or two primary bills, fails the test."
    source: "FR4.10; Q1 A; review of this stage"
  - id: BR3.5
    statement: "When the stage answer does not fit the bills, the case says so; the primary bill is still chosen by BR3.4."
    category: validation
    appliesTo: "Case.billStageMismatch"
    trigger: "building the bill model"
    logic: "IF billStage is still-in-hospital AND a final bill exists, OR billStage is at-discharge or already-paid AND no final bill exists, THEN billStageMismatch is true and a bill-stage-mismatch issue is raised."
    violation: "The mismatch flag not set on such a synthetic set fails the test."
    source: "US2.11; CaseView.billStageMismatch"
  - id: BR3.6
    statement: "The case total is the primary hospital bill's total plus each separate bill the primary bill does not already carry in."
    category: calculation
    appliesTo: "Case.caseTotal"
    trigger: "building the bill model"
    logic: "caseTotal = bill total of the primary bill + sum of bill totals of other checked bills where inCaseTotal is true; a bill's total is its printed net total, else its gross total minus discounts plus round-off; IF the primary bill has no readable total THEN caseTotal is absent."
    violation: "A synthetic case where the case total counts a carried-in pharmacy bill twice fails the test."
    source: "Q1 A; FR8.14; FR8.15"
  - id: BR3.7
    statement: "A separate bill is carried in when a line on the primary bill refers to another bill and equals its total within the rounding tolerance."
    category: calculation
    appliesTo: "BillDocument.carriedInByLineId, BillLine.lineKind"
    trigger: "building the bill model"
    logic: "IF a primary-bill line's description names a bill (for example \"pharmacy as per bill\", or the other bill's number) AND its net amount is within calculationTolerancePaise of that bill's total THEN that line becomes carry-in, the other bill's carriedInByLineId is set and its inCaseTotal is false."
    violation: "The carried-in synthetic pharmacy bill still added to the case total fails the test."
    source: "Q1 A; decision applied directly"
  - id: BR3.8
    statement: "A checked bill's unassessed amount is the money its unread lines stand for, measured before bill-level adjustments, so a bill-level discount never hides an unread line and no calculation difference is counted as unassessed."
    category: calculation
    appliesTo: "BillDocument.unassessedAmount, Case.unassessedAmount"
    trigger: "building the bill model"
    logic: "IF the bill has no unread lines THEN unassessed = 0 (any gap between lines and total belongs to CAL-02 or CAL-03). ELSE unassessed = the sum of the amounts readable on its unread lines, plus, when any unread line's amount is not readable, max(0, line basis - net amounts of read lines - those readable amounts), where line basis = grossTotal when printed, else netTotal + bill-level discounts - roundOff - bill-level taxes. CAL-02 for a section and CAL-03 for the bill record could-not-run missing-data while the section or bill holds an unread line (BR7.2, BR7.3). Case.unassessedAmount sums the checked bills."
    violation: "A synthetic bill with a bill-level discount larger than its one unread line, whose line amount is missing from 'could not be assessed', fails AC3.6.2; a calculation difference also counted as unassessed fails FR8.14."
    source: "AC3.6.2; AC4.11.5; FR8.14; FR8.15; review of this stage"
  - id: BR3.9
    statement: "Case details are pre-filled from the documents with their confidence; a detail no document holds is left empty for the family to fill in, and the patient's name is never a case detail."
    category: calculation
    appliesTo: "Case, CaseField"
    trigger: "building the bill model"
    logic: "For hospital name and city, admission and discharge date and time, treatment type, payment mode and insurer or TPA, take the value from the primary bill's header, else another bill, else the discharge summary; treatment type and payment mode are set only from explicit printed words (for example \"emergency\", \"cashless\", a TPA name with an approved amount); IF no document holds it THEN value is absent."
    violation: "A synthetic bill whose header holds a field that is not pre-filled, or an empty field that is pre-filled, fails AC3.1.2 or AC3.1.3."
    source: "FR3.1; FR3.2; AC3.1.1 to AC3.1.3"
  - id: BR3.10
    statement: "The patient's age is kept only as a 10-year band and gender only as female, male or other."
    category: calculation
    appliesTo: "Case.patientAgeBand, Case.patientGender"
    trigger: "building the bill model"
    logic: "ageBand = floor(age / 10) x 10 to that plus 9 (for example 30-39); under 1 year counts as 0-9; IF age or gender is low-confidence THEN leave it absent."
    violation: "A stored exact age fails the data-inventory test."
    source: "FR2.6"
  - id: BR3.11
    statement: "A family's confirmation of case details sets each submitted field as confirmed; the details count as confirmed once the family has submitted them and no gate field is low and unconfirmed. The gate fields are those the family can submit; admission and discharge times are comparison values outside the gate."
    category: validation
    appliesTo: "applyCaseConfirmation, Case.detailsConfirmed"
    trigger: "the family submits the case details"
    logic: "Gate fields = hospitalName, hospitalCity, admissionDate, dischargeDate, treatmentType, paymentMode, insurerOrTpa (the CaseConfirmationBody fields). For each submitted field set value, source family (or read if unchanged), confidence 1, confirmed true; detailsConfirmed = the family has submitted at least once AND no gate field is low and unconfirmed. An empty gate field does not block it; checks that need that field record could-not-run missing-data. A changed bill stage or payment mode takes effect when case-processing rebuilds and re-checks."
    violation: "A low-confidence time keeping detailsConfirmed false, a submission that leaves it false with no low gate field left, or a stage change unused in the next build, fails the test."
    source: "FR3.2; AC3.1.4; FR10.5; review of this stage"
  - id: BR3.12
    statement: "Package terms are taken only from the hospital's own words on a package letter, an estimate or the bill, and record which kind of price was stated."
    category: constraint
    appliesTo: "PackageTerms"
    trigger: "building the bill model"
    logic: "Prefer a package letter, then an estimate, then the bill's own package wording; priceKind is fixed when a single price is stated as the package price, estimate-range when two figures or \"between\" are stated, estimate-approximate when the wording says approximate or about, not-stated otherwise; inclusions and exclusions are only the listed items."
    violation: "A package term taken from anywhere else, or a range marked fixed, fails the test."
    source: "ADR-011; FR6.6; Q7 A"

  # ---------- BR4 Lines, standard descriptions and categories ----------
  - id: BR4.1
    statement: "A row is a charge line when it has a description and an amount; a row that is a heading, a subtotal or a total is not a line."
    category: validation
    appliesTo: "BillLine"
    trigger: "building lines from line rows"
    logic: "IF a row has no amount THEN it is a section heading (kept as billSection for the rows under it); IF its description is a subtotal or total wording (\"sub total\", \"total\", \"net payable\", \"amount due\") THEN it goes to BillTotals; IF its net amount is negative or its wording is a reversal THEN lineKind is reversal; IF it is \"round off\" THEN lineKind is round-off with category Discounts/Adjustments."
    violation: "A synthetic subtotal row read as a charge, or a reversal read as a charge, fails the test."
    source: "FR5.2; FR5.3; Q4 A"
  - id: BR4.2
    statement: "Every line keeps its original description word for word, next to its standard description when one is found."
    category: constraint
    appliesTo: "BillLine.originalDescription, BillLine.standardDescription"
    trigger: "building lines"
    logic: "originalDescription is the printed text unchanged; standardDescription is the matched catalogue entry's name."
    violation: "A changed original description fails AC3.5.1."
    source: "FR6.1; AC3.5.1"
  - id: BR4.3
    statement: "Each line is matched to the catalogue deterministically, in this order - the hospital's item code, then the catalogue's names and known spellings, then keyword rules per category; no AI is used after reading."
    category: calculation
    appliesTo: "BillLine.catalogueEntryId, BillLine.matchStatus"
    trigger: "building lines"
    logic: "1) IF hospitalCode matches an entry's hospitalCodes for this hospital THEN that entry (matchStatus code); 2) ELSE IF the normalised description equals an entry's normalised name or alias THEN that entry (name); 3) ELSE IF the section heading or keyword rules in the snapshot give exactly one category THEN that category with no entry (keyword); 4) ELSE category Other with no entry (unmatched)."
    violation: "The same synthetic line mapping differently on two runs, or skipping a step, fails the test."
    source: "Q2 A; FR6.1; NFR6"
  - id: BR4.4
    statement: "Text is normalised the same way for every match - lower case, single spaces, punctuation removed except a decimal point in a strength, and abbreviations expanded from the snapshot's list."
    category: calculation
    appliesTo: "matching in BR4.3, DOC-03 comparisons, RX-03 and DUP comparisons"
    trigger: "any text comparison"
    logic: "normalise(text) = expand abbreviations (for example inj to injection, tab to tablet) then lower-case, collapse spaces and drop punctuation other than decimal points between digits."
    violation: "Two spellings that the abbreviation list says are equal not matching fails the test."
    source: "FR5.5; FR6.1"
  - id: BR4.5
    statement: "When two catalogue entries match a line equally, no entry is chosen; the line gets a category only if both entries share it, otherwise Other."
    category: constraint
    appliesTo: "BR4.3"
    trigger: "a tie in matching"
    logic: "IF more than one entry matches at the same step THEN no catalogue entry; category = the shared category if all candidates share one, else Other; matchStatus unmatched."
    violation: "A tie resolved by order of entries fails the determinism test."
    source: "Q2 A; NFR6"
  - id: BR4.6
    statement: "Every line has exactly one of the 21 standard categories; an unmatched line is in Other and raises an unmatched-line issue so the family can correct it."
    category: validation
    appliesTo: "BillLine.category"
    trigger: "building lines"
    logic: "category is taken from the entry, the keyword rules, or Other; IF matchStatus is unmatched THEN raise ConsistencyIssue unmatched-line for that line."
    violation: "A line with no category or two categories fails AC3.12.1."
    source: "FR6.7; AC3.12.1; Q2 A"
  - id: BR4.7
    statement: "A drug line carries the generic name, strength, dosage form and, when known, brand and pack size of its catalogue entry."
    category: calculation
    appliesTo: "BillLine.drugIdentity"
    trigger: "a line matched to a drug entry"
    logic: "drugIdentity is copied from the entry; IF the line prints a pack size (\"strip of 10\", \"10's\") THEN it overrides the entry's pack size."
    violation: "A synthetic drug line missing its identity against the answer key fails AC3.12.2."
    source: "FR6.2; AC3.12.2"
  - id: BR4.8
    statement: "A consumable is mapped only to IRDAI List II, III or IV and tagged as commonly part of room, procedure or treatment charges respectively; a List I mapping is never made."
    category: constraint
    appliesTo: "BillLine.irdaiList, BillLine.inclusionTag"
    trigger: "a line matched to a consumable entry"
    logic: "IF the entry's irdaiList is II THEN inclusionTag room; III THEN procedure; IV THEN treatment; an entry with List I is ignored for mapping."
    violation: "Any line carrying List I, or a List II to IV line without its tag, fails AC3.12.3 or AC3.12.4."
    source: "FR6.3; FR6.8; AC3.12.3; AC3.12.4"
  - id: BR4.9
    statement: "An implant line carries make, model and batch only when they are printed on it or on its implant invoice or sticker."
    category: calculation
    appliesTo: "BillLine.implantDetails"
    trigger: "a line matched to an implant entry"
    logic: "read make, model and batch from the line's cells or description words \"make\", \"model\", \"batch\", \"lot\"; ELSE from the matching ImplantEvidence; never invent them; deviceKind from the entry."
    violation: "Implant details not printed but filled in fails the test."
    source: "FR6.4; AC3.12.2"
  - id: BR4.10
    statement: "A professional-fee line carries its fee type and the doctor's name as printed."
    category: calculation
    appliesTo: "BillLine.feeType, BillLine.doctor"
    trigger: "a line in Professional Fees, Anaesthesia or OT & Procedure fees"
    logic: "feeType from the entry or keyword rules (surgeon, assistant surgeon, anaesthetist, consultant visit, specialist referral, else other-fee); doctor = the name after \"Dr\" or in the doctor cell."
    violation: "A synthetic fee line missing type or doctor against the answer key fails AC3.12.2."
    source: "FR6.5; AC3.12.2"

  # ---------- BR5 Consistency, confirmation and corrections ----------
  - id: BR5.1
    statement: "Before the checks, the bill's arithmetic is tested on the values as read; a mismatch that involves any low, unconfirmed value is a possible misread sent to the family, not a billing error."
    category: validation
    appliesTo: "ConsistencyIssue possible-misread, CAL checks"
    trigger: "building the bill model, and every check run"
    logic: "Run the CAL-01 to CAL-07 comparisons; IF a comparison fails beyond the tolerance AND any value it uses is low and unconfirmed THEN raise possible-misread naming those lines and fields and give that CAL result no finding (awaiting-confirmation); IF every value it uses is at or above its low line or confirmed THEN the CAL check raises its finding and no confirmation is asked."
    violation: "A low-confidence misread digit reported as a calculation finding fails AC3.4.2; a high-confidence mismatch sent for confirmation fails AC3.4.4."
    source: "FR7.2; AC3.4.2; AC3.4.4"
  - id: BR5.2
    statement: "Once the family confirms or corrects the values a possible misread names, the issue is resolved and the arithmetic is judged again on the confirmed values."
    category: policy
    appliesTo: "ConsistencyIssue.resolved"
    trigger: "a confirmation or correction"
    logic: "IF every named value is now confirmed THEN resolved is true; the next check run judges the comparison on the confirmed values."
    violation: "A confirmed misread that still blocks its check, or a confirmed wrong total that gives no finding, fails the test."
    source: "FR7.2; FR5.8"
  - id: BR5.3
    statement: "Patient name, age, gender and UHID are compared across bill pages, pharmacy bills and the discharge summary after normalising them; a difference names both documents, and a value read below its low line is not compared."
    category: validation
    appliesTo: "DOC-03, ConsistencyIssue identity-mismatch"
    trigger: "building the bill model"
    logic: "Normalise names by removing case, spaces, punctuation, honorifics (Mr, Mrs, Ms, Shri, Smt, Kum, Master, Baby) and single-letter initials; normalise UHIDs by removing spaces, hyphens and leading zeros; IF two documents' normalised values differ AND both are at or above the low line THEN raise identity-mismatch naming both files and the field; ELSE no issue for that pair."
    violation: "A synthetic UHID mismatch with no note naming both documents fails AC3.7.1; a matching set with a note fails AC3.7.3."
    source: "FR7.1; AC3.7.1; AC3.7.3; decision applied directly"
  - id: BR5.4
    statement: "Admission and discharge dates, and times when both documents print them, are compared between the bills and the discharge summary; a difference is a date mismatch."
    category: validation
    appliesTo: "DOC-04, ConsistencyIssue date-mismatch"
    trigger: "building the bill model"
    logic: "IF the bill's and the summary's admission (or discharge) dates differ AND both are at or above the low line THEN raise date-mismatch naming both files; times are compared only when both are printed, with no tolerance."
    violation: "A synthetic admission-date mismatch with no note fails AC3.7.2."
    source: "FR7.1; AC3.7.2"
  - id: BR5.5
    statement: "Every change the family makes to a line is recorded with the field, the old and new value and the time, and the line shows it was corrected by the family."
    category: policy
    appliesTo: "applyLineCorrection, LineCorrection, BillLine.correctedByUser"
    trigger: "the family fixes a line"
    logic: "Parse newValue as the field's type (BR2.1 to BR2.4, or a category from the 21); IF it does not parse THEN VALIDATION_FAILED and nothing changes; ELSE store LineCorrection kind correction, set the value confirmed, correctedByUser true."
    violation: "A correction with no record, or a report that cannot show the line was corrected, fails AC3.5.3."
    source: "FR5.8; AC3.5.3"
  - id: BR5.6
    statement: "Submitting a value unchanged confirms it as read; it is recorded as a confirmation and does not mark the line as corrected."
    category: policy
    appliesTo: "applyLineCorrection, LineCorrection.kind"
    trigger: "the family submits a value equal to the value as read"
    logic: "IF the parsed newValue equals the current value THEN store LineCorrection kind confirmation, set confirmed true, leave correctedByUser unchanged."
    violation: "A confirmation shown as a correction fails the test."
    source: "Decision applied directly in functional-design-questions.md"
  - id: BR5.7
    statement: "Correcting a description re-matches the line to the catalogue unless the family has also set its category; correcting the category sets matchStatus family and keeps the family's category."
    category: calculation
    appliesTo: "applyLineCorrection"
    trigger: "a description or category correction"
    logic: "IF field is description THEN run BR4.3 on the new text unless a category correction exists for the line; IF field is category THEN category = newValue, matchStatus family, catalogueEntryId kept only if its category equals newValue."
    violation: "A family category overwritten by a later description fix fails the test."
    source: "FR5.8; FR6.7"
  - id: BR5.8
    statement: "Only the fields the line-correction contract lists can be corrected, and a correction for a line outside the caller's session is NOT_FOUND."
    category: authorization
    appliesTo: "applyLineCorrection"
    trigger: "any correction"
    logic: "IF the field is not one of description, serviceDate, quantity, unitRate, grossAmount, discount, tax, netAmount, category THEN VALIDATION_FAILED; IF the lineId is not in the session's case THEN NOT_FOUND."
    violation: "A cross-session correction test that changes another session's line fails."
    source: "C1 LineCorrection; contracts BR3.3"

  # ---------- BR6 The check runner ----------
  - id: BR6.1
    statement: "Every check the code holds runs when the snapshot sets it live or shadow; a check set off, or missing from the snapshot, does not run and records nothing."
    category: policy
    appliesTo: "runChecks, runChecksOnLabelled"
    trigger: "a check run"
    logic: "FOR each check in CheckDefinitionInCode, ordered by checkId, IF its snapshot state is live or shadow THEN run it and record its outcome with stateAtRun; IF off or absent THEN skip it; a snapshot entry with no code is ignored."
    violation: "An off check producing an outcome, or a shadow check not running, fails AC8.3.1 or AC8.3.2."
    source: "FR14.4; FR8.1; AC8.3.1; AC8.3.2; ADR-006"
  - id: BR6.2
    statement: "A shadow outcome is recorded like any other but marked shadow, and findings-report never shows it to the family."
    category: constraint
    appliesTo: "CheckOutcome.stateAtRun"
    trigger: "a shadow check runs"
    logic: "stateAtRun = shadow; findings-report's buildFindings skips every shadow outcome (C11)."
    violation: "A shadow outcome reaching any family output fails AC8.3.1."
    source: "AC8.3.1; AC4.1.8; FR8.4"
  - id: BR6.3
    statement: "Live is never set here; a check reaches live only through promotion in rules-access, and a newly added check is saved as shadow there."
    category: authorization
    appliesTo: "check states"
    trigger: "always"
    logic: "bill-analysis only reads states; it has no operation that writes a check state."
    violation: "Any bill-analysis code path that sets a state fails the review."
    source: "AC8.3.3; AC8.3.4; ADR-006"
  - id: BR6.4
    statement: "A check whose required document, value, page or reference data is missing records \"could not run\" with the reason and what is missing, and never a guess."
    category: policy
    appliesTo: "CheckOutcome.reasonNotRun, CheckOutcome.missingInput"
    trigger: "a check runs"
    logic: "IF a required document is absent THEN missing-document; a required value absent THEN missing-data; the needed page failed or unreadable THEN page-unreadable; a needed threshold or reference list absent THEN no-reference-data; units that cannot be matched THEN units-not-comparable; the bill stage rules it out THEN not-applicable-at-stage."
    violation: "A synthetic bill without a discharge summary whose checks needing it are not listed as missing-document fails AC3.11.2."
    source: "FR7.3; AC3.11.2; AC4.7.3; AC4.6.3"
  - id: BR6.5
    statement: "A check that needs a low, unconfirmed value records \"could not run - waiting for your confirmation\" for the results that depend on it, and its other results stand."
    category: policy
    appliesTo: "CheckOutcome reasonNotRun awaiting-confirmation"
    trigger: "a check runs while lines or case details are still to confirm"
    logic: "FOR each candidate result, IF any value it uses is low and unconfirmed THEN drop that result; IF every candidate was dropped THEN outcome could-not-run with awaiting-confirmation; ELSE finding with the remaining results."
    violation: "A finding built on an unconfirmed low value fails AC3.4.3."
    source: "FR7.4; AC3.4.3; decision applied directly"
  - id: BR6.6
    statement: "A run is a first-look run while any line is to confirm or any gate case field is low and unconfirmed, and a full run once none is; both run the same checks the same way."
    category: calculation
    appliesTo: "CheckRun.purpose"
    trigger: "a check run"
    logic: "purpose = first-look IF any line toConfirm OR any gate field of BR3.11 is low and unconfirmed; ELSE full. Empty fields and the admission and discharge times never hold a run in first-look."
    violation: "A run labelled full while lines are still to confirm, or held in first-look by a time value, fails the test."
    source: "D-CD15; D-US14; FR7.5"
  - id: BR6.7
    statement: "Lines on the \"could not be read\" list, lines of unchecked bills and lines of duplicate pages never enter a check."
    category: constraint
    appliesTo: "every check"
    trigger: "a check runs"
    logic: "Checks read only BillLines of checked bill documents; UnreadLines are not BillLines (BR1.4); DUP-07 reads interim bills only as reference (BR8.3)."
    violation: "An unread line in any CheckResult fails AC3.6.2."
    source: "FR5.6; AC3.6.2; Q1 A"
  - id: BR6.8
    statement: "A calculation difference counts only when it is more than calculationTolerancePaise (starting 100 paise); a price or rate counts as above its limit when it is more than priceTolerancePaise (starting 0) above it."
    category: calculation
    appliesTo: "CAL-01 to CAL-07, PKG-01, DUP-07 and BR3.7 (calculation tolerance); RX-01 to RX-03, CON-04, IMP-02, RM-02 (price tolerance)"
    trigger: "any comparison of two amounts"
    logic: "Calculation: IF absolute(billed - expected) > calculationTolerancePaise THEN a difference; 3 x 33.33 billed as 100.00 differs by 1 paisa and gives none; tolerance + 1 paisa gives a finding. Price: IF charged - limit > priceTolerancePaise THEN above the limit; exactly at the limit gives none."
    violation: "The tolerance boundary test of AC4.1.9 fails on either side, or a drug 1 paisa above MRP is not reported."
    source: "Q4 A; AC4.1.9; AC4.5.1; AC4.6.1; review of this stage"
  - id: BR6.9
    statement: "Every finding result carries the lines it is about with page and position, the amounts, the reference and its version, the check's class and confidence, and the route; bill-analysis writes no wording for the family."
    category: constraint
    appliesTo: "CheckResult"
    trigger: "a check finds something"
    logic: "Each result holds lineRefs, billed, expected, difference, affectedAmount, reference, suggestedClass, confidence, whoToAsk and named facts; text for the family is built by findings-report from these."
    violation: "A finding result missing lines, page or version fails NFR5's test."
    source: "FR8.12; NFR5"
  - id: BR6.10
    statement: "The amount a result affects is the money that would change if the hospital agreed, and never counts the same line twice within one result."
    category: calculation
    appliesTo: "CheckResult.affectedAmount"
    trigger: "a check finds something"
    logic: "CAL results - the absolute difference; duplicates - the net amount of every repeat after the first; overprices - (charged unit price - limit) x quantity; LOS-01 - extra days x the room rate; PKG-01 - billed minus the fixed or upper estimate price; guidance - 0; within one result each line is counted once."
    violation: "A result whose affected amount double-counts a line fails the test."
    source: "FR8.12; FR8.14"
  - id: BR6.11
    statement: "A run is reproducible - checks run in checkId order over lines in their order, use no clock, random value or outside call, and the same input digest and snapshot version give identical outcomes."
    category: constraint
    appliesTo: "runChecks, runChecksOnLabelled, CheckRun.inputDigest"
    trigger: "every run"
    logic: "inputDigest = SHA-256 over the canonical form of the values the checks read; resultKey is built from the checkId and the lineKeys or document keys involved; outcomes are sorted by checkId and results by resultKey."
    violation: "Two runs of the same synthetic case with the same snapshot giving different outcomes fail NFR6's test."
    source: "NFR6; D-US23; ADR-006"
  - id: BR6.12
    statement: "A price or package finding may give as its reason only printed MRP, an NPPA ceiling price or device cap, the IRDAI lists, the hospital's own package terms or a receipt; CGHS, PM-JAY and internal benchmarks are never a reason."
    category: constraint
    appliesTo: "CheckResult.reference"
    trigger: "a check finds something"
    logic: "reference.list is one of printed-mrp, nppa-ceiling, nppa-device-cap, irdai-lists, package-terms, receipt; checks have no access to any other list."
    violation: "Any result citing another list fails AC4.5.4 or AC4.6.5."
    source: "FR8.11; AC4.5.4; AC4.6.5"
  - id: BR6.13
    statement: "A check that fails inside records \"could not run - internal error\" and every other check still runs; only a run that cannot start returns a failure."
    category: policy
    appliesTo: "runChecks"
    trigger: "an unexpected fault in one check"
    logic: "IF a check faults THEN its outcome is could-not-run internal-error, logged with the checkId only; the run returns Success with all outcomes; IF the bill model or snapshot cannot be loaded THEN Failure (NOT_FOUND, STORE_UNAVAILABLE or INTERNAL)."
    violation: "One faulting check stopping the run fails the failure-path test."
    source: "FR7.3; contracts BR1.5"
  - id: BR6.14
    statement: "runChecksOnLabelled runs the same checks on a labelled bill with no session and no store, returns every outcome including shadow, and refuses a labelled bill of unknown version."
    category: policy
    appliesTo: "runChecksOnLabelled, LabelledBill"
    trigger: "the accuracy runner checks a labelled bill"
    logic: "IF schemaVersion is unknown THEN SCHEMA_VERSION_UNKNOWN; ELSE treat every value as confirmed, run as runChecks does, store nothing and return the outcomes."
    violation: "A labelled run that stores data or omits shadow outcomes fails the runner test."
    source: "C10; US9.4; contracts BR4.1"

  # ---------- BR7 Calculation checks ----------
  - id: BR7.1
    statement: "CAL-01 - a line's quantity times its rate must equal its gross amount, and its gross minus discount plus tax must equal its net amount."
    category: calculation
    appliesTo: "CAL-01"
    trigger: "a check run, for each charge line of each checked bill with the values printed"
    logic: "IF quantity and unit rate and an amount are present THEN expected = round(quantity x unitRate) (contracts BR2.5) compared with grossAmount, else with netAmount when no discount or tax is printed; IF gross, discount, tax and net are all present THEN expected net = gross - discount + tax; a difference (BR6.8) is a Likely error naming the line and page with the expected amount."
    violation: "A planted wrong line amount not found, or a correct one flagged, fails AC4.1.1 or AC4.1.7."
    source: "AC4.1.1; AC4.1.7; FR8.9"
  - id: BR7.2
    statement: "CAL-02 - the lines under each printed section subtotal must add up to it."
    category: calculation
    appliesTo: "CAL-02"
    trigger: "a check run, for each section subtotal of each checked bill"
    logic: "IF the section holds an unread line THEN could-not-run missing-data for that section (BR3.8); ELSE expected = sum of net amounts of the lines under that section (round-off lines excluded), compared with the printed subtotal; a difference is a Likely error naming the section and the difference."
    violation: "AC4.1.2's planted subtotal error not found fails the test."
    source: "AC4.1.2; BR3.8"
  - id: BR7.3
    statement: "CAL-03 - the section subtotals, or the lines when there are no subtotals, plus any round-off must add up to the bill total."
    category: calculation
    appliesTo: "CAL-03"
    trigger: "a check run, for each checked bill with a printed total"
    logic: "IF the bill holds an unread line THEN could-not-run missing-data (BR3.8); ELSE expected = sum of section subtotals (else of line net amounts) + roundOff, compared with grossTotal (or netTotal when the bill prints only that, after discounts); a difference is a Likely error with the difference."
    violation: "AC4.1.3's planted grand-total error not found fails the test."
    source: "AC4.1.3; Q4 A; BR3.8"
  - id: BR7.4
    statement: "CAL-04 - a stated discount must be applied as stated - a stated percentage on its stated base, and the total discount must equal the line discounts."
    category: calculation
    appliesTo: "CAL-04"
    trigger: "a check run, for each checked bill with a discount"
    logic: "IF discountRateStated is present THEN expected discount = round(rate x base), where base is the gross total unless the bill names another; compare with the printed discount; IF line discounts are printed THEN their sum is compared with the total discount; a difference is a Likely error showing the discount stated and the discount applied."
    violation: "AC4.1.4's wrongly applied discount not found fails the test."
    source: "AC4.1.4"
  - id: BR7.5
    statement: "CAL-06 - every advance, deposit or payment on a receipt must be credited on the bill."
    category: calculation
    appliesTo: "CAL-06"
    trigger: "a check run, when receipts and a primary bill exist"
    logic: "credited = advances + amountPaid on the primary bill; receipts dated on or before the bill date are matched to credited amounts by equal amount first, in date order; IF the receipts left unmatched add up to more than the tolerance THEN a Likely error naming each unmatched receipt; refunds are not credits."
    violation: "AC4.1.5's uncredited receipt not named fails the test."
    source: "AC4.1.5"
  - id: BR7.6
    statement: "CAL-07 - the balance due must equal the bill total minus discounts not already in it, minus advances and payments, minus any insurer-approved amount printed on the bill."
    category: calculation
    appliesTo: "CAL-07"
    trigger: "a check run, for the primary bill with a printed balance"
    logic: "expected = bill total (BR3.6) - discounts not already deducted in that total - advances - amountPaid - insurerApproved; compared with patientPayable; a difference is a Likely error showing the expected balance."
    violation: "AC4.1.6's planted balance error not found fails the test."
    source: "AC4.1.6"

  # ---------- BR8 Duplicate checks ----------
  - id: BR8.1
    statement: "DUP-01 - the same item with the same date, quantity, rate and amount on two lines of one bill is a repeat; it is a Likely error when the item is at most once a day or both lines share the hospital's line code and time, and Worth asking otherwise."
    category: calculation
    appliesTo: "DUP-01"
    trigger: "a check run, for each checked bill"
    logic: "Group charge lines by (catalogue entry, else normalised description) + serviceDate + quantity + unitRate + netAmount; a group of two or more is a repeat; IF the entry's maxPerDay is 1 OR every line in the group has the same hospitalCode and serviceTime THEN suggestedClass likely-error, confidence high; ELSE worth-asking, medium; a reversal line of equal and opposite amount cancels one repeat."
    violation: "AC4.2.1's repeated room charge not a Likely error, or two doses of one injection called a Likely error, fails the test."
    source: "Q6 A; AC4.2.1; FR8.5"
  - id: BR8.2
    statement: "DUP-06 - the same item on the hospital bill and on a separate pharmacy bill that is not carried in is a cross-bill duplicate."
    category: calculation
    appliesTo: "DUP-06"
    trigger: "a check run, when a primary bill and a pharmacy bill are both checked"
    logic: "IF a line on the primary bill and a line on a pharmacy bill with inCaseTotal true have the same catalogue entry (else normalised description and strength), date, quantity and net amount THEN a Likely error naming both lines; a carried-in pharmacy bill is not compared item by item."
    violation: "AC4.2.2's cross-bill duplicate not found fails the test."
    source: "AC4.2.2; Q1 A"
  - id: BR8.3
    statement: "DUP-07 - at discharge, an interim bill whose amount the final bill counts twice is an interim carry-forward duplicate."
    category: calculation
    appliesTo: "DUP-07"
    trigger: "a check run, when billStage is at-discharge or already-paid and interim bills exist"
    logic: "IF the final bill has a carry-forward line within the tolerance of an interim bill's total AND also lists that interim bill's dated lines individually (each line matched by date, normalised description and amount) THEN a Likely error naming the interim bill and the carry-forward line; IF two carry-forward lines both match one interim bill's total THEN the same."
    violation: "AC4.2.3's interim amount counted twice not found fails the test."
    source: "AC4.2.3; FR4.10"
  - id: BR8.4
    statement: "DUP-03 (shadow) - the same investigation on two different days within the window is Worth asking unless the discharge summary mentions that investigation."
    category: calculation
    appliesTo: "DUP-03"
    trigger: "a check run"
    logic: "IF repeatInvestigationWindowDays is absent THEN could-not-run no-reference-data; IF there is no discharge summary THEN could-not-run missing-document; ELSE IF two lines have the same investigation entry on different days within the window AND notedInvestigations does not name it THEN worth-asking; IF it names it THEN no result. Test snapshots set the window to 3 days."
    violation: "A repeat with a matching note that gives a result fails AC4.2.4; one without a note that gives none fails AC4.2.6."
    source: "AC4.2.4; AC4.2.6; FR8.5"
  - id: BR8.5
    statement: "DUP-04 (shadow) - consultant visits by the same doctor on the same day beyond the snapshot's daily number are Worth asking."
    category: calculation
    appliesTo: "DUP-04"
    trigger: "a check run"
    logic: "Group consultant-visit lines by doctor and service date; IF the visit count is above maxConsultantVisitsPerDay THEN worth-asking listing the visits; IF the setting is absent THEN could-not-run no-reference-data."
    violation: "AC4.2.5's repeated visit not found in shadow fails the test."
    source: "AC4.2.5; FR8.5"
  - id: BR8.6
    statement: "DUP-05 (shadow) - a bill that charges a package and also itemises the services that package covers is Worth asking."
    category: calculation
    appliesTo: "DUP-05"
    trigger: "a check run, when a package line and itemised lines exist on one bill"
    logic: "IF the bill has a Package line AND itemised charge lines dated within the package period in categories other than those the package terms exclude THEN worth-asking naming the package line and the itemised sections; IF there are no package terms THEN the package period is the stay."
    violation: "AC4.7.2's package-plus-itemised bill not found in shadow fails the test."
    source: "AC4.7.2; FR8.8"

  # ---------- BR9 Stay checks ----------
  - id: BR9.1
    statement: "The days of stay are counted as calendar days including both the admission day and the discharge day, and every finding that uses them states that convention."
    category: calculation
    appliesTo: "days of stay, LOS-01, PKG-03, CON-03"
    trigger: "a check that needs the days of stay"
    logic: "daysOfStay = (dischargeDate - admissionDate) + 1 under dayConvention calendar-days-inclusive; admitted 23:30 and discharged 00:30 the next day gives 2; facts.convention names the convention."
    violation: "AC4.3.4's 23:30 to 00:30 case not counted as 2 days, or a finding without the convention, fails the test."
    source: "Q5 A; AC4.3.4"
  - id: BR9.2
    statement: "LOS-01 - more room and ICU bed days billed than the days of stay is a Likely error showing both."
    category: calculation
    appliesTo: "LOS-01"
    trigger: "a check run, with admission and discharge dates known"
    logic: "daysBilled = sum of quantities of bed-day lines in Room & Boarding and ICU/HDU whose unit is a day (a line with no unit counts as its quantity of days only when its rate equals the room rate on other days); IF daysBilled > daysOfStay THEN a Likely error with daysBilled, daysOfStay and the convention; IF the discharge date is unknown (still in hospital) THEN daysOfStay runs to the bill date."
    violation: "AC4.3.1's extra room days not found, or matching days flagged, fails AC4.3.1 or AC4.3.3."
    source: "AC4.3.1; AC4.3.3; Q5 A"
  - id: BR9.3
    statement: "LOS-03 - a charge dated before admission or after discharge is a Likely error naming the line and its date."
    category: calculation
    appliesTo: "LOS-03"
    trigger: "a check run, with an admission date known"
    logic: "IF a charge line's serviceDate < admissionDate OR (dischargeDate is known AND serviceDate > dischargeDate) THEN a Likely error; still in hospital, only the before-admission side runs; lines with no date are not judged here (DOC-01 reports them)."
    violation: "AC4.3.2's out-of-window charge not found fails the test."
    source: "AC4.3.2; FR8.9"

  # ---------- BR10 Room rate ----------
  - id: BR10.1
    statement: "RM-02 - within one room category, a different daily rate on different days is a Likely error listing each rate and its dates; a change of room category is not."
    category: calculation
    appliesTo: "RM-02"
    trigger: "a check run, for room and ICU bed-day lines of the checked bills"
    logic: "Group bed-day lines by normalised roomCategory; IF one group has more than one unit rate differing by more than priceTolerancePaise THEN a Likely error listing each rate with its dates; IF a line's room category cannot be found THEN those lines give could-not-run missing-data."
    violation: "AC4.4.1's rate change within a category not found, or AC4.4.2's category change flagged, fails the test."
    source: "AC4.4.1; AC4.4.2"

  # ---------- BR11 Drug prices ----------
  - id: BR11.1
    statement: "The MRP printed on a line is the MRP of the billed unit."
    category: policy
    appliesTo: "BillLine.mrp, RX-01, CON-04"
    trigger: "reading an MRP on a line"
    logic: "mrp is compared with the line's unit rate without conversion."
    violation: "A conversion applied to a printed MRP fails the test."
    source: "Decision applied directly in functional-design-questions.md"
  - id: BR11.2
    statement: "RX-01 - a drug charged above its printed MRP is a Likely error naming the line, the MRP and the amount above it; at the MRP there is no finding."
    category: calculation
    appliesTo: "RX-01"
    trigger: "a check run, for drug lines with a printed MRP"
    logic: "IF unitRate > mrp + priceTolerancePaise THEN a Likely error, affected = (unitRate - mrp) x quantity, reference printed-mrp; IF no MRP is printed THEN that line is left to DOC-06."
    violation: "AC4.5.1's above-MRP drug not found, or AC4.5.5's at-MRP drug flagged, fails the test."
    source: "AC4.5.1; AC4.5.5"
  - id: BR11.3
    statement: "RX-02 - a scheduled formulation charged above its NPPA ceiling price plus GST is a Likely error citing the ceiling price and its reference-data version; at the ceiling there is no finding."
    category: calculation
    appliesTo: "RX-02"
    trigger: "a check run, for drug lines whose identity has a ceiling key"
    logic: "limit per ceiling unit = ceiling price x (1 + GST rate for that key), rounded once (contracts BR2.5). IF the billed unit is the ceiling unit (for example tablet, ml or vial) THEN limit = that; IF the billed unit is a pack (unit text strip, pack, bottle, or the catalogue entry's billed unit is a pack) AND packSize is known THEN limit = that x packSize; ELSE could-not-run units-not-comparable. IF unitRate - limit > priceTolerancePaise THEN a Likely error with reference nppa-ceiling, its version and value. IF the ceiling list or GST rate is absent THEN no-reference-data."
    violation: "AC4.5.2's above-ceiling formulation not found, a per-pack limit compared with a per-tablet rate, or a guessed pack size, fails the test."
    source: "AC4.5.2; AC4.5.5; FR8.11; review of this stage"
  - id: BR11.4
    statement: "RX-03 - the same drug at different unit rates in one bill is a Likely error listing the rates."
    category: calculation
    appliesTo: "RX-03"
    trigger: "a check run, for each checked bill"
    logic: "Group drug lines by catalogue entry (else normalised description, strength and form); IF a group has unit rates differing by more than priceTolerancePaise THEN a Likely error listing each rate with its lines; affected = sum over lines of (rate - lowest rate) x quantity."
    violation: "AC4.5.3's inconsistent rates not found fails the test."
    source: "AC4.5.3"

  # ---------- BR12 Consumables and implants ----------
  - id: BR12.1
    statement: "CON-04 - a consumable charged above its printed MRP is a Likely error naming the line and the difference; at the MRP there is no finding."
    category: calculation
    appliesTo: "CON-04"
    trigger: "a check run, for consumable lines with a printed MRP"
    logic: "IF unitRate > mrp + priceTolerancePaise THEN a Likely error, affected = (unitRate - mrp) x quantity, reference printed-mrp."
    violation: "AC4.6.1's above-MRP consumable not found, or AC4.6.4's at-MRP one flagged, fails the test."
    source: "AC4.6.1; AC4.6.4"
  - id: BR12.2
    statement: "IMP-02 - a coronary stent or knee implant above its NPPA cap plus GST, or another implant above the MRP on its invoice, sticker or line, is a Likely error citing the cap or MRP; at the limit there is no finding."
    category: calculation
    appliesTo: "IMP-02"
    trigger: "a check run, for implant lines"
    logic: "IF deviceKind is coronary-stent or knee-implant THEN limit = device cap for capKey x (1 + GST rate); ELSE limit = MRP from the matching ImplantEvidence or the line; IF unitRate > limit + priceTolerancePaise THEN a Likely error with the reference; IF no invoice or sticker exists and no MRP is printed THEN could-not-run missing-document with settlingDocument implant-invoice."
    violation: "AC4.6.2's capped implant not found, or AC4.6.3's missing invoice not reported as could not run, fails the test."
    source: "AC4.6.2; AC4.6.3; AC4.6.4"

  # ---------- BR13 Package checks ----------
  - id: BR13.1
    statement: "PKG-01 - against a stated fixed package price, a billed package price that differs is a Likely error showing both amounts."
    category: calculation
    appliesTo: "PKG-01"
    trigger: "a check run, when a Package line and package terms with priceKind fixed exist"
    logic: "billed = sum of net amounts of Package lines; IF absolute(billed - packagePrice) > tolerance THEN likely-error, high, with billed and expected."
    violation: "AC4.7.1's differing package price not found fails the test."
    source: "Q7 A; AC4.7.1"
  - id: BR13.2
    statement: "PKG-01 - against a non-binding estimate, a billed package price above the estimate's upper figure is Worth asking, and within it there is no finding."
    category: calculation
    appliesTo: "PKG-01"
    trigger: "a check run, when package terms have priceKind estimate-range or estimate-approximate"
    logic: "upper = priceHigh, else packagePrice; IF billed > upper + tolerance THEN worth-asking, medium, with both amounts; ELSE no result."
    violation: "A bill inside an estimate range flagged, or above it not raised, fails the test."
    source: "Q7 A"
  - id: BR13.3
    statement: "Every combination of package line and package document has a defined outcome for the package checks."
    category: policy
    appliesTo: "PKG-01, PKG-02, PKG-03"
    trigger: "a check run"
    logic: "Package line and usable terms: BR13.1, BR13.2, BR13.4, BR13.5. Package line and no letter, estimate or package price on the bill: could-not-run missing-document, missingInput package-letter-or-estimate (AC4.7.3). Package letter or estimate but no Package line: could-not-run missing-data, missingInput package-charge-on-bill. Neither: no-finding with note no-package, so a bill with no package raises nothing about packages."
    violation: "AC4.7.3 not naming the missing document, or any combination without an outcome, fails the test."
    source: "AC4.7.3; ADR-011; review of this stage"
  - id: BR13.4
    statement: "PKG-02 (shadow) - an itemised line for something the hospital's own package terms list as included is Worth asking."
    category: calculation
    appliesTo: "PKG-02"
    trigger: "a check run, when package terms have inclusions"
    logic: "IF a charge line's normalised description or catalogue entry matches an inclusion item THEN worth-asking naming the line and the inclusion; IF inclusions are empty THEN could-not-run missing-document naming the package letter."
    violation: "AC4.7.2's included item billed separately not found in shadow fails the test."
    source: "AC4.7.2; ADR-011; FR8.8"
  - id: BR13.5
    statement: "PKG-03 (shadow) - room days billed beyond the package days are Worth asking, asking for the reason."
    category: calculation
    appliesTo: "PKG-03"
    trigger: "a check run, when package terms state package days"
    logic: "IF daysOfStay > packageDays AND bed-day lines are billed outside the package for the extra days THEN worth-asking with packageDays, daysOfStay and the convention."
    violation: "AC4.7.2's stay beyond package days not found in shadow fails the test."
    source: "AC4.7.2; FR8.8"

  # ---------- BR14 Document checks (guidance) ----------
  - id: BR14.1
    statement: "Document checks give guidance, not findings - each names what is missing and the document that would settle it, with no amount affected."
    category: policy
    appliesTo: "DOC-01 to DOC-08"
    trigger: "a check run"
    logic: "Every DOC result has kind guidance, affectedAmount 0 and settlingDocument; DOC-02 has whoToAsk you-can-sort-this-out, the others ask-the-hospital."
    violation: "A DOC result with an amount or no settling document fails AC4.8.1."
    source: "FR8.3; FR9.8; AC4.8.1; AC4.8.3"
  - id: BR14.2
    statement: "DOC-01 - a summary-only bill, or itemised lines with no dates, no quantities or professional fees with no doctor's name, give guidance naming what is missing."
    category: validation
    appliesTo: "DOC-01"
    trigger: "a check run"
    logic: "IF a checked bill isSummaryBill THEN guidance to request the itemised bill (settlingDocument itemised-bill); IF charge lines lack serviceDate, or lack quantity, or fee lines lack doctor THEN one guidance result per kind of omission listing the lines."
    violation: "AC4.8.2's bill with no dates, quantities or doctor names not reported fails the test."
    source: "FR8.10; FR4.8; AC4.8.2"
  - id: BR14.3
    statement: "DOC-02 - a missing page by page numbering, or page totals that do not carry into the grand total, give guidance for the family to add the page."
    category: validation
    appliesTo: "DOC-02"
    trigger: "a check run"
    logic: "IF pageOfPage shows a total N and a page number in 1..N has no result THEN guidance naming the page; IF the last page carry-forward differs from the grand total beyond the tolerance THEN guidance."
    violation: "A synthetic bill missing page 3 of 7 not reported fails the test."
    source: "FR4.6"
  - id: BR14.4
    statement: "DOC-03 and DOC-04 report the identity and date mismatches found when the model was built, each naming both documents."
    category: validation
    appliesTo: "DOC-03, DOC-04"
    trigger: "a check run"
    logic: "One guidance result per unresolved identity-mismatch (DOC-03) or date-mismatch (DOC-04) issue; IF there is no discharge summary and only one bill THEN could-not-run missing-document."
    violation: "AC3.7.1 or AC3.7.2 not reported, or AC3.7.3 reported, fails the test."
    source: "AC3.7.1 to AC3.7.3; FR7.1"
  - id: BR14.5
    statement: "DOC-05 - an implant billed with no implant invoice or sticker gives guidance asking for the invoice."
    category: validation
    appliesTo: "DOC-05"
    trigger: "a check run"
    logic: "IF an Implants & Devices line exists AND no ImplantEvidence exists THEN guidance with settlingDocument implant-invoice."
    violation: "AC4.6.3's or AC4.8.1's implant without invoice not reported fails the test."
    source: "AC4.6.3; AC4.8.1"
  - id: BR14.6
    statement: "DOC-06 - drug lines missing their batch, MRP or quantity give guidance listing the lines."
    category: validation
    appliesTo: "DOC-06"
    trigger: "a check run"
    logic: "IF a Pharmacy (drugs) line has no batch, no mrp or no quantity THEN guidance listing those lines by what is missing."
    violation: "AC4.8.1's drug line without batch or MRP not reported fails the test."
    source: "AC4.8.1; FR8.10"
  - id: BR14.7
    statement: "DOC-07 - a discharge summary missing its diagnosis, procedure, dates or signatures gives guidance; signatures the reader cannot report are \"could not check\", not missing."
    category: validation
    appliesTo: "DOC-07"
    trigger: "a check run, when a discharge summary exists"
    logic: "IF diagnosis, procedures or admission and discharge dates are empty, or signaturesPresent is no, THEN guidance naming each; IF signaturesPresent is not-reported THEN the result's facts mark signatures as not checked."
    violation: "AC4.8.1's summary without diagnosis not reported fails the test."
    source: "AC4.8.1; FR8.3"
  - id: BR14.8
    statement: "DOC-08 - receipts that do not reconcile with the amount paid on the bill give guidance."
    category: validation
    appliesTo: "DOC-08"
    trigger: "a check run, when receipts or an amount paid exist"
    logic: "IF the sum of advance, deposit and payment receipts differs from advances + amountPaid on the primary bill beyond the tolerance THEN guidance (worth-asking) naming the receipts; IF an amount paid is printed and no receipt is uploaded THEN guidance asking for payment receipts."
    violation: "AC4.8.1's missing payment evidence not reported fails the test."
    source: "AC4.8.1"

  # ---------- BR15 Shadow checks for FR8.6 and FR8.7 ----------
  - id: BR15.1
    statement: "CLN-01 (shadow) - an item whose catalogue entry is restricted to another gender or age band than the patient's is Worth asking at low confidence."
    category: calculation
    appliesTo: "CLN-01"
    trigger: "a check run"
    logic: "IF a line's entry has a profileRestriction AND the case's patientGender or patientAgeBand is outside it THEN worth-asking, low; IF no entry has a restriction loaded THEN could-not-run no-reference-data; IF the case has neither gender nor age band THEN missing-data."
    violation: "The capability not running in shadow on synthetic bills fails FR8.6's test."
    source: "Q8 A; FR8.6"
  - id: BR15.2
    statement: "CON-03 (shadow) - a consumable whose quantity per day of stay is above its typical range is Worth asking at low confidence."
    category: calculation
    appliesTo: "CON-03"
    trigger: "a check run"
    logic: "IF the snapshot holds a typical daily range for the line's entry AND quantity / daysOfStay is above it THEN worth-asking, low; IF no ranges are loaded THEN could-not-run no-reference-data."
    violation: "The capability not running in shadow on synthetic bills fails FR8.7's test."
    source: "Q8 A; FR8.7; assumption AS4"

  # ---------- BR16 Storage, views and deletion ----------
  - id: BR16.1
    statement: "Every entity this unit stores is keyed by session in the session data store and listed under bill-analysis in the session-keyed entity registry, including the new children of Case."
    category: constraint
    appliesTo: "ExtractionResult, Case and its children, CheckRun and CheckOutcome"
    trigger: "storing any record"
    logic: "listSessionKeyedEntities returns ExtractionResult, Case and CheckRun; the registry lists BillDocument, PaymentReceipt and ImplantEvidence as children of Case beside the existing ones."
    violation: "The contracts unit's registry test (contracts BR5.3) fails."
    source: "contracts BR5.1 to BR5.3; R-05"
  - id: BR16.2
    statement: "Deleting a session's data removes every reading, the case with all its children and every check run, is idempotent, and refuses later writes for that session."
    category: policy
    appliesTo: "deleteSessionData"
    trigger: "session-privacy ends the session"
    logic: "Mark the session closed, wait for writes under way to finish, delete ExtractionResult, Case and children, CheckRun and CheckOutcome; answer deleted also when nothing was held; later writes get SESSION_INVALID."
    violation: "Any record of the session left after deletion fails the deletion test."
    source: "contracts BR5.4, BR5.5, BR5.9; ADR-002"
  - id: BR16.3
    statement: "The line view shows each line's original and standard description, page, category, amounts with confidence and whether it was corrected, plus the could-not-be-read list and the lines to confirm."
    category: constraint
    appliesTo: "viewLines, LinesView, LineView"
    trigger: "family-ui asks for the lines"
    logic: "LineView adds standardDescription, matchStatus, correctedByUser and the other amounts to the minimal shape; unreadLines lists page and reason; toConfirm lists line IDs; an empty unread list is returned empty, so no list is shown."
    violation: "A line view without the standard description fails AC3.5.1; an empty list shown fails AC3.6.3."
    source: "AC3.5.1; AC3.6.1; AC3.6.3; AC3.4.1"
  - id: BR16.4
    statement: "The consented extract gives the case without identifiers, the lines and the clinical summary, and nothing else."
    category: constraint
    appliesTo: "consentedExtract"
    trigger: "feedback-insights builds a consented record at session close"
    logic: "Return Case fields, patientAgeBand, patientGender, lines with categories, quantities, rates, amounts and dates, and ClinicalSummary diagnosis and procedures; never ExtractionResult header fields."
    violation: "A patient identifier in the extract fails FR2.6's test."
    source: "FR2.5; FR2.6; C10"
```

## Rules Summary

| Group | Rules | What they govern |
|---|---|---|
| BR1 Reading a page | BR1.1 to BR1.7 | Adapter only, failed and unreadable pages, Indian-script lines, cross-page tables, duplicate pages, identifiers kept apart |
| BR2 Printed text to values | BR2.1 to BR2.7 | Lakh and crore amounts, ambiguous values, day-first dates, quantities, the low-confidence lines (0.85 and 0.70) |
| BR3 Bill documents and the case | BR3.1 to BR3.12 | One case per session, several bill documents (Q1 A), bill stage, case total, carried-in bills, unassessed amount, case details, age band, package terms (Q7 A) |
| BR4 Lines and categories | BR4.1 to BR4.10 | What a line is, deterministic catalogue matching (Q2 A), ties, 21 categories, drug, consumable, implant and fee details |
| BR5 Consistency and corrections | BR5.1 to BR5.8 | Misread versus billing error, identity and date comparison, corrections and confirmations |
| BR6 The check runner | BR6.1 to BR6.14 | Live, shadow and off; could-not-run reasons; first look; ₹1.00 calculation tolerance (Q4 A) and a price tolerance starting at 0; evidence; reproducibility; allowed references |
| BR7 Calculation checks | BR7.1 to BR7.6 | CAL-01, CAL-02, CAL-03, CAL-04, CAL-06, CAL-07 |
| BR8 Duplicate checks | BR8.1 to BR8.6 | DUP-01 (Q6 A), DUP-06, DUP-07; shadow DUP-03, DUP-04, DUP-05 |
| BR9 Stay checks | BR9.1 to BR9.3 | Calendar days including both ends (Q5 A); LOS-01, LOS-03 |
| BR10 Room rate | BR10.1 | RM-02 |
| BR11 Drug prices | BR11.1 to BR11.4 | Printed MRP per billed unit; RX-01, RX-02 (ceiling plus GST), RX-03 |
| BR12 Consumables and implants | BR12.1, BR12.2 | CON-04, IMP-02 |
| BR13 Package checks | BR13.1 to BR13.5 | PKG-01 fixed versus estimate (Q7 A); shadow PKG-02, PKG-03 |
| BR14 Document checks | BR14.1 to BR14.8 | DOC-01 to DOC-08 as guidance |
| BR15 Shadow capabilities | BR15.1, BR15.2 | CLN-01 and CON-03 for FR8.6 and FR8.7 (Q8 A) |
| BR16 Storage, views and deletion | BR16.1 to BR16.4 | Registry entries, deletion, line view, consented extract (no patient identifiers) |

## Assumptions & Open Questions

- The keyword rules, abbreviation list and catalogue fields these rules read are published by rules-access (U9) in the snapshot. Until then the checks run against a fixture snapshot holding synthetic catalogue entries.
- NPPA ceiling prices and device caps are assumed to exclude GST (BR11.3, BR12.2); to validate when the launch reference data is loaded (US8.4).
- `repeatInvestigationWindowDays` and `maxConsultantVisitsPerDay` have no starting value; DUP-03 and DUP-04 record "could not run — no reference data" until rules-access sets them.
- Bills that print a discount base other than the gross total (BR7.4) need the base named on the bill; where it is not named, CAL-04 uses the gross total, which may raise a Likely error on such bills. The accuracy run on real bills will show whether this needs a stricter input rule before CAL-04 is promoted.

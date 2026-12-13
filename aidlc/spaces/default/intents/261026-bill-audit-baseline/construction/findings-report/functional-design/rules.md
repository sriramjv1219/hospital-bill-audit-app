# Business Rules — findings-report (U6)

These rules govern the findings, the report content, the letters and the wording guard described in `entities.md`. They add to the contracts unit's rules (rules 1 to 10 in `construction/contracts/functional-design/rules.md`, cited here as "contracts rule x.y"), which findings-report keeps in full:
- every operation returns a `Result`;
- money is whole paise;
- nothing from a bill reaches a log or an error;
- a published snapshot never changes;
- a session-data owner refuses writes once deletion has started.

Where a rule names a number held in rule data, that number comes from the pinned rule snapshot. Where it names fixed wording, that wording comes from the text catalogue in the repository (Q4 A).

## Sources

- Unit definition and the R-01 answer: `inception/units-generation/unit-of-work.md`, U6. Stories: `inception/units-generation/unit-of-work-story-map.md` and `inception/user-stories/stories.md`.
- Behaviour of FindingsReport and LettersGuidance: `inception/domain-design/components.md`; ADR-007 and ADR-010.
- C1 report routes, C11, C13 `grievanceTimelines`, the error codes and the time limits: `inception/contract-design/contract-summary.md`.
- Requirements FR8.12 to FR8.20, FR9, FR10.1, FR10.2, FR10.4 to FR10.6, FR11.1, FR11.2, FR13.1 to FR13.3, NFR5, NFR6 and NFR13: `inception/requirements-analysis/requirements.md`. PRD §13.1, read through the document library.
- The shapes received from bill-analysis (`CheckOutcome`, `CheckResult`, `LineRef`) and its handover notes: `construction/bill-analysis/functional-design/entities.md` and `functional-spec.md`, sections 9 and 16.
- Answers Q1 to Q10 and the decisions applied directly in `functional-design-questions.md` in this folder.

## Rules (source of truth)

```yaml
rules:
  # ---------- BR1 What a finding is built from ----------
  - id: BR1.1
    statement: "Findings are built only from live outcomes; a shadow outcome never becomes a finding, and its check is listed as not yet available."
    category: policy
    appliesTo: "buildFindings, ChecksPart"
    trigger: "buildFindings receives the outcomes of a check run"
    logic: "FOR each CheckOutcome, IF stateAtRun is shadow THEN skip its results and list the check under still-being-tested; ELSE IF outcome is finding THEN build from its results."
    violation: "A synthetic run with a shadow outcome that shows a finding fails the test."
    source: "AC4.14.1; AC4.14.3; bill-analysis rule 6.2 (shadow outcomes); CN-12"
  - id: BR1.2
    statement: "A finding missing any of its eight fields is not shown, the failure is logged with the check ID and the missing field name only, and the report says something was found that could not be shown."
    category: validation
    appliesTo: "Finding, buildReport, ChecksPart"
    trigger: "a finding is assembled"
    logic: "IF check ID, category, class, confidence, amount, evidence (line and page, or a document reference, and a regulatory reference), route or explanation is missing THEN keep it out of every list, record it as a WithheldFinding (check ID, line IDs, line shares, affected amount and unallocated difference, so money on no line is not lost), list its check under something-went-wrong with the text 'we found something here but could not show it', count its money under could-not-be-assessed (BR5.2), and log event finding-withheld with checkId and fieldName, never bill content."
    violation: "A test that removes each field in turn and finds the finding still shown, its check listed as performed, its money under explained, or bill text in the log, fails."
    source: "FR8.12; AC4.9.1; AC4.9.9; AC4.11.3"
  - id: BR1.3
    statement: "A check with no profile in the text catalogue, or a result missing a fact its templates read, gives no finding and is logged the same way."
    category: validation
    appliesTo: "CheckProfile, CheckResult.facts"
    trigger: "a result is worded"
    logic: "IF the CheckProfile for the checkId is absent OR any name in factsUsed is absent from the result's facts OR a result with charge lines has no lineShares THEN withhold the finding as in BR1.2; a merge test confirms every check in the launch snapshot has a profile."
    violation: "A finding worded with an empty slot, or a launch check without a profile, fails the test."
    source: "AC4.9.9; FR9.1; Q4 A"
  - id: BR1.4
    statement: "Build inputs are checked before anything is stored: the bill details, the outcomes and the snapshot must belong together."
    category: validation
    appliesTo: "buildFindings, buildReport"
    trigger: "either operation is called"
    logic: "buildFindings: IF any LineRef names a line not in the bill details OR the run's ruleLibraryVersion (given in the buildFindings input with the check run ID) differs from the snapshot's THEN return VALIDATION_FAILED before anything is stored. buildReport is given { sessionId, checkRunId, revision, snapshot } (CN-19): IF the named revision does not exist, is not in state building, carries another checkRunId, or the snapshot's ruleLibraryVersion differs from the one the revision was opened with THEN return VALIDATION_FAILED. buildReport completes exactly the revision buildFindings returned and never looks up 'the building revision for a check run'. In every case the current revision stays current."
    violation: "A mismatched input that produces a revision, or a buildReport that completes a revision it was not given, fails the test."
    source: "NFR6; R-01; Q10 A; CN-19 (R-10)"
  - id: BR1.5
    statement: "No log line, error reason or metric holds a line description, amount, hospital name or finding wording."
    category: constraint
    appliesTo: "every operation"
    trigger: "any log or error"
    logic: "Log only event names, IDs, check IDs, counts and error codes; a reason is a fixed text."
    violation: "The log-scan test over the synthetic suite finds bill content."
    source: "FR2.3; contracts rule 1.4"
  - id: BR1.6
    statement: "Once deletion of a session has started, every write for that session is refused with SESSION_INVALID."
    category: constraint
    appliesTo: "buildFindings, buildReport, setMark"
    trigger: "a write for an ending session"
    logic: "IF the session's closed marker exists THEN return SESSION_INVALID and write nothing."
    violation: "A write accepted after deletion started fails the test."
    source: "CN-6; contracts rule 5.9"
  - id: BR1.7
    statement: "The same outcomes, bill details, snapshot and text catalogue version always give the same findings and the same report content, apart from times."
    category: constraint
    appliesTo: "buildFindings, buildReport, ReportContent"
    trigger: "a build is repeated"
    logic: "Every ordering, merge and choice uses a fixed key; no random value, clock or service call shapes the content; generatedAt is the only time. Finding text is worded once at W1 and stored (BR11.4), so serving the same revision again gives the same finding text and the same letter sentences."
    violation: "Two builds of one synthetic case that differ in anything but generatedAt fail the test."
    source: "NFR6; AC4.9.4; D-US23"

  # ---------- BR2 Grouping and identity ----------
  - id: BR2.1
    statement: "Each check result is one finding, unless BR2.2 merges it with others."
    category: policy
    appliesTo: "buildFindings"
    trigger: "results are turned into findings"
    logic: "Start with one candidate finding per CheckResult; bill-analysis already returns one result per duplicate group, so 12 identical glove lines arrive as one result with 12 lines."
    violation: "A 12-line duplicate result shown as more than one finding fails the test."
    source: "FR8.13; AC4.10.1; Q2 A"
  - id: BR2.2
    statement: "Results of the same check about the same item in the same bill merge into one finding; the group key is built only from keys that stay the same when the bill is rebuilt."
    category: policy
    appliesTo: "Finding.groupKey"
    trigger: "two or more candidates share a group key"
    logic: "First sort the result's lineRefs into reading order (bill document order, then page, then lineNumber, each line once), so the order in which they arrive never changes the key; the first evidence line is the first line in that order. A result whose lines span two bills takes the bill of that first line. groupKey = checkId + billKey of the first evidence line's bill (its bill number, else its file key, as bill-analysis builds lineKey) + item key, where item key = reference.itemKey, else the first line's catalogueEntryKey, else its description lower-cased with spaces and punctuation removed; a result with no line, or with no item key, uses its resultKey (built by bill-analysis from the check and stable line or document keys) and never merges. Class and confidence are not part of the key."
    violation: "A drug overpriced on three days in one bill shown as three findings, two different drugs merged, a finding whose ID changes after its confidence changes, or a key that changes when the same lineRefs arrive in another order, fails the test."
    source: "FR8.13; Q2 A; bill-analysis rule 3.2 (lineKey)"
  - id: BR2.3
    statement: "A merged finding's evidence is every line of its results, each once; its line shares come from its results (BR3.1); its class is the strongest of its results' classes and its confidence the lowest among the results of that class."
    category: calculation
    appliesTo: "Finding.affectedAmount, Finding.evidence, Finding.findingClass, Finding.confidence"
    trigger: "a merge"
    logic: "evidence = union of lineRefs ordered by bill, page, lineNumber; a line's share = the largest share any merged result gives it; affectedAmount = sum of line shares + unallocatedDifference, which equals the sum of the results' amounts whenever no two results cite the same line; class order likely-error > worth-asking > explained; confidence order high > medium > low; documentRefs and references are unions."
    violation: "A merged amount that differs from its shares plus difference, or a merged class weaker than one of its results, fails the test."
    source: "AC4.10.3; Q2 A"
  - id: BR2.4
    statement: "A guidance result becomes an Explained finding of kind guidance."
    category: policy
    appliesTo: "Finding.kind"
    trigger: "a result of kind guidance"
    logic: "kind = guidance, class = explained, route = explained-no-billing-concern, amount 0; it is listed but never enters the Top 3, the Billing Desk Summary or a letter (BR9.1, BR10.2)."
    violation: "A guidance item in the Top 3 or a letter fails the test."
    source: "Decision applied directly; FR9.8"
  - id: BR2.5
    statement: "A finding's ID is derived from the session and its group key, so marks and ratings stay on the same finding after a re-run."
    category: constraint
    appliesTo: "Finding.findingId, FindingMark"
    trigger: "a finding is built"
    logic: "findingId = fnd_ + the first 16 bytes of HMAC-SHA-256, keyed by the sessionId, over groupKey, written as 22 URL-safe base64 characters: the same wire form as every random ID, so the shared ID pattern and every parser are unchanged. The same group key in a later revision gives the same ID. FindingId is the one ID kind with formation derived (change note in functional-spec.md section 15)."
    violation: "A re-run after an unrelated correction or a confidence change that changes a finding's ID or drops its mark fails the test; an ID that fails the shared FindingId pattern fails the test."
    source: "Decision applied directly; bill-analysis functional-spec section 16; contracts ID kinds"
  - id: BR2.6
    statement: "A finding's category is the category carrying most of its money, else the check's default category."
    category: calculation
    appliesTo: "Finding.category"
    trigger: "a finding is built"
    logic: "IF the finding has evidence lines THEN category = the category with the largest total share, ties to the first in Category order; ELSE category = CheckProfile.defaultCategory."
    violation: "A finding with no category, or one outside the 21 categories, fails the test."
    source: "FR8.12; FR6.7"

  # ---------- BR3 Amounts and no rupee counted twice ----------
  - id: BR3.1
    statement: "Each result's money is placed on its lines as bill-analysis computed it, per source result and before any merge; only a result about the bill's own totals has money on no line."
    category: calculation
    appliesTo: "EvidenceLine.share, Finding.unallocatedDifference"
    trigger: "a finding is built"
    logic: "share of a line = the result's lineShares entry for it (paise, filled by bill-analysis by check kind: the repeats after the first for a duplicate, (rate - limit) x quantity per line for a price result, the extra days' amount for a stay result), capped at the line's net amount when that is positive and 0 for a credit line. unallocatedDifference = affectedAmount - sum of the result's line shares, which is above 0 only for a result whose lineRefs are empty or name only totals rows (the calculation checks on bill totals); for any other result a gap above 0 withholds the finding (BR1.2)."
    violation: "A price result over three days whose shares are not each day's own overcharge, a share above its line's amount, or an unallocated difference on a non-totals result, fails the test."
    source: "FR8.14; AC4.10.3; bill-analysis rule 6.10 (affected amount by check kind)"
  - id: BR3.2
    statement: "Every amount shown for a finding equals the sum of its evidence shares plus its unallocated difference, to the paisa."
    category: constraint
    appliesTo: "FindingView.amountText"
    trigger: "a finding is shown"
    logic: "affectedAmount = sum(evidence.share) + unallocatedDifference, checked at build; a mismatch withholds the finding (BR1.2)."
    violation: "A property test over synthetic cases finds a mismatch."
    source: "AC4.10.3"
  - id: BR3.3
    statement: "In every total, a line's money is counted once: the largest share any finding gives it, with each rupee under the strongest class that covers it."
    category: calculation
    appliesTo: "reconciled totals, BillBreakdownPart"
    trigger: "totals are built"
    logic: "FOR each line, take the findings with a share above 0, strongest class first (likely-error > worth-asking > explained, a low-confidence finding counting as worth-asking as AC4.11.6 requires); covered = 0; FOR each such finding: its class gets max(0, share - covered); covered = max(covered, share). So the line counts its largest share once, and the stronger class gets only its own share: a line with a Worth asking share of ₹2,000 and a Likely error share of ₹300 counts ₹300 as Likely error and ₹1,700 as Worth asking. Unallocated differences add to their finding's class once each."
    violation: "Two findings on one line that count it twice, or a stronger class credited with more than its own share, fail the test."
    source: "FR8.14; AC4.10.2; Q2 A; Q3 A"
  - id: BR3.4
    statement: "The summary's money potentially affected is the reconciled Likely error plus Worth asking money."
    category: calculation
    appliesTo: "SummaryPart.reconciledTotalText"
    trigger: "the summary is built"
    logic: "reconciledTotal = BillBreakdown.likelyErrors + BillBreakdown.worthAsking."
    violation: "A summary total differing from the breakdown fails the test."
    source: "FR8.14"

  # ---------- BR4 Classes, confidence, order and folding ----------
  - id: BR4.1
    statement: "Findings are ordered Likely error, then Worth asking, then Explained; within a class the larger amount first; then the plain name; then the finding ID."
    category: policy
    appliesTo: "CategoryGroup.findings, FoldedGroup.findings"
    trigger: "a list is built"
    logic: "Sort by class rank, affectedAmount descending, plainName, findingId."
    violation: "A list out of this order fails the test."
    source: "AC4.9.7"
  - id: BR4.2
    statement: "Categories in the findings part follow the order of their strongest finding."
    category: policy
    appliesTo: "FindingsPart.groups"
    trigger: "the findings part is built"
    logic: "Order categories by the BR4.1 position of their first finding; a category with only folded findings has no group of its own."
    violation: "A category of Explained findings listed above one with a Likely error fails the test."
    source: "FR10.1; AC4.9.7"
  - id: BR4.3
    statement: "Class and confidence come from the check result, as one of the Phase 1 values, and are written as text."
    category: validation
    appliesTo: "Finding.findingClass, Finding.confidence, FindingView"
    trigger: "a finding is built and shown"
    logic: "findingClass = suggestedClass; confidence = confidence; classText and confidenceText come from the catalogue labels; any colour or icon is added by the screen on top of the text."
    violation: "A finding without its class and confidence in text fails the test."
    source: "FR8.18; AC4.9.5"
  - id: BR4.4
    statement: "Every low-confidence finding, whatever its amount, is shown only in the folded 'Other things you may ask about (n)' group, with its low confidence in text."
    category: policy
    appliesTo: "Finding.folded, FoldedGroup"
    trigger: "the findings part is built"
    logic: "folded = (confidence is low); folded findings go only to FoldedGroup, whose label carries the count; the screen opens and closes it with Enter or Space and announces its state."
    violation: "A low-confidence finding outside the folded group fails the test."
    source: "FR8.19; AC4.12.1 to AC4.12.3"
  - id: BR4.5
    statement: "The check ID appears only in a finding's evidence detail, in the appendix, and beside a check's plain name in the checks part; everywhere else a plain name is used, and a check ID is never the only label."
    category: constraint
    appliesTo: "FindingView, TopItem, DeskItem"
    trigger: "content is built"
    logic: "checkIdText is set only in FindingView evidence detail, AppendixRow.findingRefs and NotRunCheck (after its plain name); TopItem, DeskItem and ChecklistItem carry plainName only."
    violation: "A check ID in a list title, the Top 3 or the summary fails the test."
    source: "AC4.9.6; AC4.14.5"

  # ---------- BR5 Bill Breakdown ----------
  - id: BR5.1
    statement: "Likely errors and Worth asking are the reconciled money on lines (BR3.3) plus the totals differences (BR5.3) in each class; a low-confidence finding's money counts as Worth asking."
    category: calculation
    appliesTo: "BillBreakdownPart.likelyErrors, worthAsking"
    trigger: "the breakdown is built"
    logic: "likelyErrors = line money classed likely-error + totals money classed likely-error; worthAsking = the same for worth-asking; Explained and guidance findings add nothing here; withheld findings add nothing here (BR5.2)."
    violation: "A low-confidence Likely error counted under likely errors fails the test."
    source: "FR8.15; AC4.11.1; AC4.11.6; Q3 A"
  - id: BR5.2
    statement: "Could not be assessed is bill-analysis's unassessed amount, which holds every unread line and never a calculation difference, plus the money of any withheld finding, on lines or not, plus any part of the gap between the bill total and its lines that no finding explains (BR5.3)."
    category: calculation
    appliesTo: "BillBreakdownPart.notAssessed, WithheldFinding"
    trigger: "the breakdown is built"
    logic: "notAssessed = ReportBillDetails.unassessedAmount + withheld line money + withheld totals money + unexplained gap. Withheld line money is counted line by line like BR3.3 (each line once, and only the part not already counted for a shown finding); a withheld finding with no line shares but with lines spreads its amount over them in reading order, each up to its own net amount. Withheld totals money is the withheld findings' unallocated differences (a calculation difference with no line, for example), taken after the shown findings' totals money and together capped at what is left of max(gap, 0). The unexplained gap is defined in BR5.3. With no readable total (BR5.7) the withheld unallocated money is added uncapped."
    violation: "An unread line's money, a withheld finding's line money, or a withheld totals finding's money outside could-not-be-assessed fails the test; in particular a withheld calculation finding whose ₹1,000 shows under explained fails."
    source: "AC4.11.5; AC4.11.3; bill-analysis rule 3.8 (unassessed amount); Q3 A"
  - id: BR5.3
    statement: "The gap between the bill total and its lines belongs to the calculation findings on the totals, counted once; any positive gap no finding explains is the part of the total that could not be matched to read lines, and goes to could not be assessed (Q3 A)."
    category: calculation
    appliesTo: "BillBreakdownPart, Finding.unallocatedDifference"
    trigger: "the breakdown is built"
    logic: "readLines = sum of net amounts of the read lines on bills counted in the case total (credits included); gap = billTotal - readLines - unassessedAmount. totals money = the shown findings' unallocated differences, strongest class first, together capped at max(gap, 0); withheld totals money then takes what is left (BR5.2). unexplained gap = max(gap, 0) - totals money - withheld totals money, and it goes to could-not-be-assessed, never to explained: nothing in this unit can prove that a gap is only rounding, because the calculation check may be in shadow, off or short of data, and its finding may have been withheld or merged. A negative gap (a printed total below its lines) lowers explained (BR5.4)."
    violation: "A synthetic bill whose printed total is ₹1,000 above its lines, with a ₹1,000 calculation finding, that shows the ₹1,000 in two parts fails the test; the same bill with the calculation check in shadow that shows the ₹1,000 under explained fails the test."
    source: "FR8.14; FR8.15; Q3 A"
  - id: BR5.4
    statement: "Explained is worked out from the read lines on its own, every part is at least 0, and the four parts add up to the bill total exactly, to the paisa."
    category: constraint
    appliesTo: "BillBreakdownPart"
    trigger: "the breakdown is built"
    logic: "explained = readLines - line money of shown findings - withheld line money when gap >= 0 (the whole positive gap is in the flagged parts or could-not-be-assessed, BR5.2 and BR5.3), or readLines - line money - withheld line money + gap when gap < 0. Then assert: each part >= 0; line money <= the sum of the positive read line amounts; totals money <= max(gap, 0); likelyErrors + worthAsking + explained + notAssessed = billTotal. IF explained would fall below 0 (flagged money already offset by credits, or by a printed total below the lines) THEN take the shortfall from worth-asking first, then likely-error, set explained to 0, and add the note 'Some amounts we flagged are already offset by credits or by the bill's own total' to the breakdown message; each finding still shows its own amount. Any other failed assertion returns INTERNAL and the coordinator offers a retry."
    violation: "A property test over the synthetic corpus, including bills with credits, totals differences and withheld findings, finds a negative part, a breakdown that does not add up, or money counted twice."
    source: "FR8.15; AC4.11.2"
  - id: BR5.5
    statement: "With nothing to correct or ask, the breakdown message reassures and still lists which checks ran and which could not."
    category: policy
    appliesTo: "BillBreakdownPart.message"
    trigger: "likelyErrors and worthAsking are 0 and no finding was withheld"
    logic: "message = the no-findings guidance plus the checks part's not-run groups by name, so nothing found is never read as fully checked; IF any finding was withheld THEN the reassuring text is not used and the message says something was found that could not be shown."
    violation: "A no-findings report without the not-run list fails the test."
    source: "AC4.11.3"
  - id: BR5.6
    statement: "The four parts are also given as text rows, so they can be read without a chart."
    category: constraint
    appliesTo: "BillBreakdownPart.rows"
    trigger: "the breakdown is built"
    logic: "rows = four BreakdownRows with label and amountText in the order likely-errors, worth-asking, explained, not-assessed."
    violation: "A breakdown without its four rows fails the test."
    source: "AC4.11.4"
  - id: BR5.7
    statement: "When the bill total could not be read, the breakdown shows only the money flagged and the money that could not be assessed, and says why."
    category: policy
    appliesTo: "BillBreakdownPart"
    trigger: "ReportBillDetails.billTotal is absent"
    logic: "totalRead = false; likelyErrors, worthAsking and notAssessed are shown as in BR5.1 and BR5.2; billTotal and explained are left out; the message says the bill's total could not be read, so the parts cannot be added up to it; BR5.4's sum assertion is skipped and its other assertions still apply."
    violation: "A bill with no readable total that shows an invented total or explained amount fails the test."
    source: "FR8.15; bill-analysis case total (absent when no total is read)"

  # ---------- BR6 Routes and the Complex label ----------
  - id: BR6.1
    statement: "The route comes from the result: ask the hospital, you can sort this out, or explained. No other route, and never an Expert route, appears."
    category: policy
    appliesTo: "Finding.route"
    trigger: "a finding is built"
    logic: "whoToAsk ask-the-hospital -> ask-the-hospital; you-can-sort-this-out -> you-can-sort-this-out; explained -> explained-no-billing-concern; then BR6.2 may change ask-the-hospital to complex-professional-advice."
    violation: "Any other route label in any output fails the test."
    source: "FR8.20; AC4.13.1"
  - id: BR6.2
    statement: "A finding routed to the hospital becomes 'Complex — consider professional advice' when its category is on the sensitive list, its check is about medical necessity, or its amount reaches a threshold set in the rule data."
    category: policy
    appliesTo: "Finding.route, Finding.complexLabel"
    trigger: "a finding with route ask-the-hospital"
    logic: "IF (category is in labellingSettings.complexCategories AND NOT CheckProfile.priceBreach) OR (CheckProfile.medicalNecessity AND labellingSettings.medicalNecessityIsComplex) OR (complexValueThreshold is set AND affectedAmount >= complexValueThreshold) THEN route = complex-professional-advice, complexLabel = true. A price finding (MRP, ceiling or device cap) on an implant or a drug stays with the billing desk, because the sensitive list covers the choice of implant, not its price. No threshold is set at launch; setting one changes the next report with no release."
    violation: "A finding in ICU/HDU without the label, an implant price finding labelled Complex, or a threshold change that needs a release, fails the test."
    source: "FR8.16; AC4.13.2; AC4.13.3; ADR-010"
  - id: BR6.3
    statement: "A Complex finding says this check cannot judge it, suggests asking the treating doctor or patient relations for an explanation, and gives no clinical opinion."
    category: constraint
    appliesTo: "Finding wording, NextStepsPart.complexNote"
    trigger: "complexLabel is true"
    logic: "Its potential concern and follow-up use the complex guidance text; its follow-up names patient relations; the report adds the complex note once."
    violation: "Complex wording that offers a clinical view, or misses the explanation suggestion, fails the wording review and test."
    source: "AC4.13.5"
  - id: BR6.4
    statement: "Follow-up actions name only the billing desk, patient relations or the medical superintendent, or the family itself for things only they can do."
    category: constraint
    appliesTo: "FollowUpAction.whom"
    trigger: "an action is built"
    logic: "whom is one of billing-desk, patient-relations, medical-superintendent, family; the catalogue holds no action naming an insurer, TPA or HR."
    violation: "A follow-up naming an insurer, TPA or HR fails the test."
    source: "FR9.2; AC4.9.3"
  - id: BR6.5
    statement: "Where a finding cannot be settled from the documents given, it says so and names the document that would settle it."
    category: policy
    appliesTo: "Finding.settlingDocument, FollowUpAction"
    trigger: "a result has settlingDocument"
    logic: "Add an action naming that document; IF only the family can supply it THEN the route is you-can-sort-this-out and whom is family."
    violation: "A bill without an implant invoice and no note naming the invoice fails the test."
    source: "FR9.8; AC4.13.4"

  # ---------- BR7 First look ----------
  - id: BR7.1
    statement: "The first look counts the grouped findings of the first-look run that would be Likely error or Worth asking, low confidence included, leaving out Explained items and results waiting for confirmation."
    category: calculation
    appliesTo: "FirstLookSummary.count"
    trigger: "buildFindings for a first-look run"
    logic: "count = number of findings with runPurpose first-look, class likely-error or worth-asking; outcomes with reasonNotRun awaiting-confirmation give no finding and are not counted."
    violation: "An Explained item or a waiting result in the count fails the test."
    source: "AC3.3.4; Q7 A; bill-analysis rule 6.6 (first-look run)"
  - id: BR7.2
    statement: "First-look topics are plain category names, each once, most flags first."
    category: policy
    appliesTo: "FirstLookSummary.topics"
    trigger: "the first look is built"
    logic: "topics = categories of the counted findings, ordered by count descending, then Category order."
    violation: "A topic that is a finding name or a class fails the test."
    source: "AC3.3.4; Q7 A"
  - id: BR7.3
    statement: "The first look carries no class label and no rupee amount; the screen labels it 'First look — may change after you confirm a few details' and its flags 'worth a look'."
    category: constraint
    appliesTo: "firstLook, FirstLook"
    trigger: "firstLook is called"
    logic: "Return count and topics, plus the bill-level figures of BR7.4 which are the hospital's own totals and not finding amounts; the labels and the 'Confirm a few details' button text are catalogue entries the screen shows."
    violation: "A first look with a class or a finding amount fails the test."
    source: "D-US14; AC3.3.1; AC3.3.5"
  - id: BR7.4
    statement: "The first look also shows what the bill says: the total billed, the advances paid, the balance due and the three largest categories by amount read."
    category: calculation
    appliesTo: "FirstLookSummary.totals, FirstLookSummary.largestCategories"
    trigger: "firstLook is called"
    logic: "From the ReportBillDetails copy case-processing passes in: totalBilled = billTotal (absent if not read), advancesPaid = advances (absent if not read), balanceDue = balance (absent if not read); largestCategories = the three Categories with the largest sum of LineDigest.netAmount, ties by Category order. These are the bill's own figures, so they carry no class and no finding amount. Additive fields on C11 firstLook and C1 FirstLook."
    violation: "A first look missing a figure the bill states, or showing a figure the bill does not state, fails the test."
    source: "AC3.3.4; R-09"

  # ---------- BR8 Report revisions and parts ----------
  - id: BR8.1
    statement: "Every build makes the next revision; it becomes current only when complete, and the one before is then deleted."
    category: constraint
    appliesTo: "ReportRevision"
    trigger: "buildReport"
    logic: "W1 opens the next revision number as building, tagged with its checkRunId, clears any older building revision of the session (left by a stopped worker), and returns { findingIds, revision }. W2 is given that revision and checkRunId with the snapshot (BR1.4) and completes only that revision; a build may write and switch only while its revision is the latest one opened for the session, so a stopped worker's late write is refused. When all parts are written, switch it to current in one step, which for a first-look run also replaces the session's FirstLookSummary (BR7.1); then delete the older revisions with their findings, withheld findings and bill details. A failed build deletes its own revision and leaves the previous revision and the previous first look current. Marks are kept (BR2.5)."
    violation: "A reader seeing a half-built revision, two current revisions, or a first look newer than the current revision after a failed build, fails the test."
    source: "FR10.5; contracts rule 3; CN-19 (R-10)"
  - id: BR8.2
    statement: "A report uses one rule version throughout and shows it with the reference-data and content versions."
    category: constraint
    appliesTo: "ReportContent.versions"
    trigger: "buildReport"
    logic: "Every finding in the revision carries the snapshot's ruleLibraryVersion; the version stamp shows ruleLibraryVersion, referenceDataVersions and contentVersion."
    violation: "A revision mixing rule versions fails the test."
    source: "FR8.17; AC4.9.10; AC5.2.3"
  - id: BR8.3
    statement: "The report has seven parts in order, with the limitations on the first page and the scope statement on every report."
    category: constraint
    appliesTo: "ReportContent"
    trigger: "buildReport"
    logic: "Parts: summary, Bill Breakdown, findings by category, line appendix, checks performed and not possible, next steps with the escalation ladder, disclaimers; limitations come first in the content; the summary carries 'this checks hospital billing only, not insurance coverage'."
    violation: "A report missing a part, or without limitations on page one, fails the test."
    source: "FR10.1; FR10.6; AC5.2.1 to AC5.2.3"
  - id: BR8.4
    statement: "The disclaimer says the report is informational only, not legal, medical or financial advice, with no guaranteed outcome, and that the family is responsible for their own communications."
    category: constraint
    appliesTo: "ReportContent.disclaimers, GeneratedLetter.disclaimer"
    trigger: "a report or letter is built"
    logic: "Both use the same disclaimer guidance text."
    violation: "A report or letter without the full disclaimer fails the test."
    source: "FR13.1; AC5.2.5"
  - id: BR8.5
    statement: "During the first look, parts that need the full run are marked still checking and carry no finding data at all, both when the revision is built and every time it is served; only content that does not depend on findings is ready."
    category: policy
    appliesTo: "PartState, reportContent, generateLetter"
    trigger: "a revision with purpose first-look is built or served"
    logic: "IF purpose is first-look THEN summary, Bill Breakdown, findings, appendix, checks, Billing Desk Summary and checklist are still-checking with empty lists and no amounts, classes, finding names or finding IDs (the summary keeps only its scope statement); next steps carry only the ladder and the tips, with no letter offers, no NPPA pointer and no Complex note; limitations and disclaimers are ready. The serve path branches on the revision's purpose before it reads a finding: W4 never computes a Top 3, desk summary, checklist or mark view and never adds a dispute pack for a first-look revision, whatever the marks or includeDisputePack say, and W6 returns VALIDATION_FAILED for every letter type ('letters are ready once the full check has finished'). Because first-look content carries no finding ID, the family has nothing to mark from it. A full revision has every part ready. A test scans every first-look ReportContent, as built and as served by reportContent with marks present and includeDisputePack true, for a class label, a rupee amount, a finding name or a finding ID, and fails on any."
    violation: "A first-look ReportContent, as built or as served, holding a class label, a rupee amount, a finding name or a finding ID, or a letter returned for a first-look revision, fails the test."
    source: "AC5.2.6; D-US14; AC3.3.5"
  - id: BR8.6
    statement: "Before the first revision exists, reportContent returns NOT_FOUND; the family screens show 'still checking' while a job runs."
    category: policy
    appliesTo: "reportContent"
    trigger: "reportContent with no current revision"
    logic: "Return NOT_FOUND; family-ui answers C1 /report with 409 JOB_RUNNING when case-processing reports a running job."
    violation: "An empty report shown as final fails the test."
    source: "C1 /report; C11"
  - id: BR8.7
    statement: "The checks part lists live checks that ran by plain name, and checks that did not run grouped by plain reason, with an 'Add a document' action for missing documents."
    category: policy
    appliesTo: "ChecksPart"
    trigger: "buildReport"
    logic: "performed = live checks with outcome finding or no-finding; notRun groups: missing-document -> needs-a-document (with documentType); shadow -> still-being-tested; awaiting-confirmation -> waiting-for-confirmation; missing-data, page-unreadable -> needs-more-details; no-reference-data, units-not-comparable -> could-not-compare; not-applicable-at-stage -> not-at-this-stage; internal-error -> something-went-wrong. A check whose finding was withheld (BR1.2) is listed under something-went-wrong with 'We found something here but could not show it', never under performed. Each check shows its plain name first and its check ID after it (BR4.5). Off checks are not listed."
    violation: "A check missing from both lists, a withheld check listed as performed, or a check code as its only label, fails the test."
    source: "FR7.3; FR8.1; FR8.2; AC4.14.1 to AC4.14.5"
  - id: BR8.8
    statement: "The line appendix lists every line read and every unread line, with what each item is and the findings on it."
    category: policy
    appliesTo: "AppendixPart"
    trigger: "buildReport"
    logic: "One row per LineDigest in bill and reading order with its explanation from the glossary or the standard description, then one row per unread line marked could not be read."
    violation: "A line missing from the appendix fails the test."
    source: "FR10.1; AC5.2.1"
  - id: BR8.9
    statement: "When processing stops partway, the report shows what completed and which checks did not run."
    category: policy
    appliesTo: "buildReport, ChecksPart"
    trigger: "case-processing builds a report after a failed or timed-out step"
    logic: "Checks with no outcome are listed as something-went-wrong; the retry itself is offered by case-processing's progress."
    violation: "A partial run whose report hides the missing checks fails the test."
    source: "AC4.14.4"

  # ---------- BR9 Top 3 and the Billing Desk Summary ----------
  - id: BR9.1
    statement: "Only actionable findings can be in the Top 3: not low confidence, not Explained, not guidance and not marked Not pursuing."
    category: policy
    appliesTo: "SummaryPart.topThree"
    trigger: "the summary is built"
    logic: "candidates = findings with confidence high or medium, class likely-error or worth-asking, kind finding, mark not not-pursuing; fewer than three gives a shorter list with no filler."
    violation: "A low-confidence or Explained finding in the Top 3, or a filler item, fails the test."
    source: "FR9.3; AC5.1.3; AC5.1.4; AC4.12.4; Q1 A"
  - id: BR9.2
    statement: "The Top 3 is ranked by amount × likelihood ÷ effort, compared in whole numbers, with a fixed tie-break."
    category: calculation
    appliesTo: "SummaryPart.topThree"
    trigger: "the summary is built"
    logic: "likelihood in thousandths: likely-error high 900, medium 700; worth-asking high 500, medium 350. effort weight: low 1, medium 2, high 3, from the check's setting thresholds.effort, medium when absent. Finding a ranks above b when a.amount × a.likelihood × b.effort > b.amount × b.likelihood × a.effort; ties break by the larger amount, then class (likely-error before worth-asking), then plainName in alphabetical order, then findingId in character order."
    violation: "A ranking that differs between two runs, or breaks a tie another way, fails the test."
    source: "FR9.3; AC5.1.1; AC5.1.2; PRD §13.1.4; Q1 A"
  - id: BR9.3
    statement: "The Billing Desk Summary uses the eligible Will ask findings, or the Top 3 when there are none, and holds at most 8 items of at most 220 characters each."
    category: policy
    appliesTo: "DeskSummary"
    trigger: "the summary is built, and again when a mark changes"
    logic: "eligible = will-ask findings of kind finding and class likely-error or worth-asking that are not low confidence; IF eligible is not empty THEN items = eligible, ELSE items = the Top 3 as recomputed when served (BR11.4); order by BR9.2 ranking; keep the first 8; moreCount = the rest; each item is the finding's stored deskSentence (Finding.deskSentence, worded at W1 from the check profile with bill number and date, line, page and amount), never re-worded when served; IF the source is the Top 3 THEN add the text 'You can choose which points to raise' with a link back to the findings. A finding marked Not pursuing, or one with low confidence, is never included."
    violation: "A summary with more than 8 items, an item over 220 characters, or a low-confidence item fails the test."
    source: "FR10.2; AC5.3.1; AC5.3.4; AC5.3.7 to AC5.3.9; D-US22; Q8 A"
  - id: BR9.4
    statement: "'Please correct' items (Likely errors) come before 'please explain' questions (Worth asking), and no item carries a confidence label or a banned word."
    category: constraint
    appliesTo: "DeskSummary.pleaseCorrect, pleaseExplain"
    trigger: "the summary is built"
    logic: "pleaseCorrect = items of class likely-error; pleaseExplain = items of class worth-asking; each keeps ranking order inside its group; the wording check (BR12.5) runs over every item."
    violation: "A confidence word or banned word in the summary fails the test."
    source: "AC5.3.2; AC5.3.3; stakeholder S1"
  - id: BR9.5
    statement: "The longest summary allowed fits one A4 page."
    category: constraint
    appliesTo: "DeskSummary"
    trigger: "every merge"
    logic: "A layout test builds 8 items of 220 characters with the longest heading and more-line and confirms one A4 page at the report's print size."
    violation: "The layout test spills onto a second page."
    source: "AC5.3.1; Q8 A"

  # ---------- BR10 Letters ----------
  - id: BR10.1
    statement: "Letters are fixed templates filled from the findings; the same findings always give the same letter, and no AI service is called."
    category: constraint
    appliesTo: "generateLetter"
    trigger: "a letter is asked for"
    logic: "letter = template body with the date in IST, the hospital name (else a placeholder), bill numbers and dates, and one letter sentence per chosen finding citing its bill line, page and amount; the family's own name, the patient's name and UHID are placeholders. Each letter sentence is the finding's stored letterSentence (Finding.letterSentence), worded and checked once at W1; generating a letter only fills the template's slots and never re-words a finding, so the same revision always gives the same sentences."
    violation: "Two calls for one case giving different text (apart from the date) fail the test."
    source: "FR9.4; FR9.6; AC5.6.1; AC5.6.3; Q5 A"
  - id: BR10.2
    statement: "The query, revised bill and grievance letters use the Will ask findings, or every actionable finding when nothing is marked; the itemised bill and implant and package requests are offered whenever a finding needs them."
    category: policy
    appliesTo: "generateLetter, LetterOffer"
    trigger: "letters are offered or generated"
    logic: "letterable = findings of kind finding and class likely-error or worth-asking (never guidance, never Explained). chosen = will-ask findings that are letterable and not low confidence, ELSE findings meeting BR9.1 (letterable, not low confidence, not marked Not pursuing); chosen is in BR9.2 order. billing-query-list uses chosen; revised-bill-or-refund uses chosen Likely errors and is offered when there is one; grievance-escalation is offered whenever the report has any finding of kind finding, and when chosen is empty it lists the letterable findings not marked Not pursuing; itemised-bill-request and implant-package-request are offered when a letterable finding not marked Not pursuing has Finding.letterKinds naming them (set at W1 from CheckProfile.letterKinds or settlingDocument), and list those findings. A finding marked Will ask that is guidance, Explained or low confidence is therefore in the checklist (BR11.2) but in no letter. Letters exist only for a full revision (BR8.5)."
    violation: "A Not pursuing, guidance, Explained or low-confidence finding in a letter, a missing grievance letter on a report with findings, or a letter call that fails because a guidance finding is marked Will ask, fails the test."
    source: "FR9.4; FR9.5; AC5.7.2; Q6 A"
  - id: BR10.3
    statement: "Letters are offered in a fixed order, with the revised bill or refund letter first when the bill is already paid."
    category: policy
    appliesTo: "NextStepsPart.letters"
    trigger: "the next steps part is built"
    logic: "Order: itemised-bill-request, billing-query-list, implant-package-request, revised-bill-or-refund, grievance-escalation; IF billStage is already-paid THEN revised-bill-or-refund moves to first."
    violation: "An already-paid case without the refund letter first fails the test."
    source: "AC5.6.5"
  - id: BR10.4
    statement: "The NPPA complaint pointer appears only when there is a finding above MRP or a ceiling price."
    category: policy
    appliesTo: "NextStepsPart.nppaPointer"
    trigger: "the next steps part is built"
    logic: "IF any finding of kind finding has CheckProfile.priceBreach THEN include the NPPA pointer guidance; ELSE omit it."
    violation: "A pointer without a price finding, or none with one, fails the test."
    source: "FR9.5; AC5.7.1; AC5.7.3"
  - id: BR10.5
    statement: "A letter's disclaimer is returned apart from its editable body, so it stays in place whatever the family edits."
    category: constraint
    appliesTo: "GeneratedLetter"
    trigger: "generateLetter"
    logic: "Return body and disclaimer separately, and text = body + disclaimer; the screen keeps the disclaimer outside the edit box and adds it to every copy and download."
    violation: "A download or copy after editing without the disclaimer fails the test."
    source: "AC5.6.2; AC5.6.4"
  - id: BR10.6
    statement: "Generated letters are returned and never stored or logged."
    category: constraint
    appliesTo: "generateLetter, DisputePack"
    trigger: "a letter is generated"
    logic: "Compose in memory from the current revision and return it; nothing of it is written to the store or a log."
    violation: "A letter found in the store or a log fails the test."
    source: "ADR-007"
  - id: BR10.7
    statement: "A letter for a family whose patient has passed away uses the bereaved wording variant."
    category: policy
    appliesTo: "generateLetter, Audience"
    trigger: "audience.patientDeceased is true"
    logic: "Use the template's patient-deceased variant where one exists."
    violation: "A bereaved family's letter referring to the patient's future care fails the test."
    source: "US1.7; decision applied directly"

  # ---------- BR11 Marks, checklist and dispute pack ----------
  - id: BR11.1
    statement: "A mark is recorded only for a finding in the current revision, and replaces any earlier mark on it."
    category: validation
    appliesTo: "setMark, FindingMark"
    trigger: "setMark"
    logic: "IF the findingId is not in the current revision THEN NOT_FOUND; ELSE upsert the FindingMark with the time. Any finding can be marked, Explained and low-confidence ones included: every Will ask finding is in the checklist, while the Billing Desk Summary takes only the eligible ones (BR9.3). The summary and checklist read marks when content is served."
    violation: "A mark on an unknown finding accepted, or two marks on one finding, fail the test."
    source: "FR11.1"
  - id: BR11.2
    statement: "The checklist lists the Will ask findings; Not pursuing findings stay in the full findings but not in the checklist; with nothing marked it says no items were chosen."
    category: policy
    appliesTo: "Checklist"
    trigger: "reportContent"
    logic: "items = every finding marked will-ask, Explained, low-confidence and guidance ones included, in one total order: the BR9.2 score, where an Explained, low-confidence or guidance finding has likelihood 0 and so scores 0, then the BR9.2 tie-break (larger amount, then likely-error before worth-asking before explained, then plainName alphabetically, then findingId). So every scored finding comes first in ranking order and the rest follow by amount; IF none THEN emptyText from the catalogue."
    violation: "A Not pursuing finding in the checklist, or an empty checklist with no text, fails the test."
    source: "AC6.1.1 to AC6.1.3"
  - id: BR11.3
    statement: "When asked for, the dispute pack adds the findings, an evidence index, the letters and the escalation ladder; otherwise only the report is given."
    category: policy
    appliesTo: "DisputePack, reportContent"
    trigger: "reportContent with includeDisputePack"
    logic: "IF includeDisputePack THEN disputePack = evidence index of every finding's evidence, every offered letter generated as in BR10, and the ladder; ELSE omit disputePack."
    violation: "A pack missing any of the four parts, or a pack given when not asked for, fails the test."
    source: "FR11.2; AC6.2.1; AC6.2.2"
  - id: BR11.4
    statement: "Report content for the family screens and PDF is built from the current revision, the marks and the audience at the time of the call."
    category: policy
    appliesTo: "reportContent"
    trigger: "reportContent"
    logic: "Read the current revision: its stored findings, evidence, bill details and report head (breakdown, checks, ladder, letter offers and pointers). IF its purpose is first-look THEN serve the still-checking parts only, as in BR8.5, and stop. ELSE the candidates for the Top 3 are the revision's stored findings that meet BR9.1 with the marks held now; rank them (BR9.2) and keep three, so a finding just marked Not pursuing drops out and the next candidate moves up; build the desk summary from the eligible Will ask findings or that same Top 3 (BR9.3); apply marks to FindingView.mark and the checklist (BR11.2); apply the audience variant to the fixed guidance and tips. Every finding text served (plain name, explanation, observation, concern, follow-up actions, the Top 3 whatToDo, which is the first follow-up ask, the desk sentence and the letter sentence) is the text stored with the finding at W1; serving never re-words a finding from the live catalogue, so a finding served after a catalogue change reads as it was built. Nothing is written."
    violation: "A mark change not shown on the next reportContent, a Top 3 finding marked Not pursuing still in the Top 3 or the summary, or a served finding text that differs from the text stored at W1, fails the test."
    source: "FR11.1; AC6.1.1"

  # ---------- BR12 Wording and plain language ----------
  - id: BR12.1
    statement: "No generated text uses 'fraud', 'scam', 'cheating' or 'illegal' or any of their forms."
    category: constraint
    appliesTo: "checkWording, every template and generated text"
    trigger: "build time and every merge"
    logic: "Match case-insensitively at a word start: fraud*, scam*, cheat*, illegal*. Bill line descriptions and the hospital name are quoted from the bill, not generated, so they are left out of the check; a banned word in the middle of a longer word is not matched."
    violation: "The wording test over all templates and the synthetic corpus finds a match."
    source: "FR13.2; AC5.10.1"
  - id: BR12.2
    statement: "No generated text says 'do not pay', 'refuse to pay' or 'withhold payment', or otherwise encourages withholding payment in a way that blocks discharge or treatment."
    category: constraint
    appliesTo: "checkWording, every template and generated text"
    trigger: "build time and every merge; wording review before launch"
    logic: "Match case-insensitively, with any spacing and apostrophe, the three phrases and their common forms: do not pay, don't pay, not to pay, no need to pay; refuse, refuses, refused or refusing to pay; withhold, withholds, withheld or withholding (the) payment; stop payment. Also match the delay and conditional forms: delay, delays, delayed or delaying (the) payment or paying; postpone, postpones, postponed or postponing (the) payment or paying; hold, holds, held or holding (back or off) (the) payment or paying; hold off paying; pay only after; only pay after; wait to pay or wait before paying. No fixed text ties the timing of an ask to paying the bill (for example 'before you pay the final bill'); timings name the person or the ladder step instead. The wording review of every template and fixed text against FR13.3 stays as the backstop for anything a pattern cannot catch, and its checklist has a line asking whether any text, alone or read with the ladder, could make a family delay payment or discharge."
    violation: "The phrase test finds a match, a fixed text ties an ask's timing to paying the bill, or the review finds encouragement to withhold or delay payment."
    source: "FR13.3; AC5.10.3; AC5.10.5; C10"
  - id: BR12.3
    statement: "A non-objective finding uses 'appears', 'may', 'we could not find' or 'worth asking'; only a high-confidence Likely error may be stated plainly."
    category: constraint
    appliesTo: "Finding wording"
    trigger: "a finding is worded"
    logic: "IF class is worth-asking OR confidence is not high THEN its observation and concern must contain a hedge word from the catalogue. The build checks this with the finding's class and confidence as context; this check is internal to findings-report and not part of the C11 checkWording operation."
    violation: "A Worth asking finding without a hedge word fails the test."
    source: "FR13.2; AC5.10.2; PRD §13.1.5"
  - id: BR12.4
    statement: "Every finding and letter sentence about a finding cites its bill line and page, and each evidence line shows the text as read; no image or crop of the bill is made or kept."
    category: constraint
    appliesTo: "Finding.observation, letter sentences, EvidenceView"
    trigger: "a finding is worded, and its evidence is served"
    logic: "The observation and each letter sentence include the location text of the first evidence line, or the document name for a document check. The build checks this with the expected location text as context, internally, as in BR12.3. Each EvidenceView of a line carries its location text (bill, page and line), the line's descriptionAsRead as textAsRead, its share as amountText and the reference text; a document-level finding carries the document location and the reference. findings-report never makes, stores or returns an image, crop or page picture of the bill; showing the page image beside the evidence, on the device, is family-ui's part (N/A here)."
    violation: "A finding without its line and page, an evidence line without its text as read, or any image or crop of the bill produced or stored by findings-report, fails the test."
    source: "FR13.2; AC5.10.2; AC5.6.3; AC4.9.8"
  - id: BR12.5
    statement: "Every generated finding text, summary item and letter is checked before it is returned; one that fails is withheld and logged."
    category: validation
    appliesTo: "buildReport, generateLetter"
    trigger: "content is built"
    logic: "Run the banned-word and phrase check (BR12.1, BR12.2) and the hedge and citation checks (BR12.3, BR12.4) on each generated string; IF any fails THEN withhold that finding as in BR1.2 or, for a letter, return INTERNAL and log event letter-wording-failed with the templateId; a failure here is a defect for Code Generation's tests."
    violation: "Generated text with a wording problem reaching the family fails the test."
    source: "FR13.2; FR9.6"
  - id: BR12.6
    statement: "A letter the family has edited is checked on their own device; problems give a gentle note only, they can still download or copy it as written, and the edited text never leaves the device."
    category: policy
    appliesTo: "checkWording"
    trigger: "the family edits a letter and the screen asks for a check"
    logic: "checkWording is a pure function (text in; passes and problems of kind banned-term or withholding-phrase out) with its wording rules built in from the text catalogue. family-ui bundles it into the browser and runs it there on the edited text; no route carries edited text to the server, as ADR-007 requires. It never stores or logs the text and never blocks the download."
    violation: "An edited letter blocked from download, any request carrying edited letter text to the server, or its text found in a log, fails the test."
    source: "Q9 A; AC5.6.2; ADR-007"
  - id: BR12.7
    statement: "Every explanation template, and a fixed corpus of synthetic reports without bill line descriptions, scores at least 60 on Flesch reading ease, each one, not only on average."
    category: constraint
    appliesTo: "TextCatalogue, synthetic corpus"
    trigger: "every merge"
    logic: "Score = 206.835 - 1.015 × words per sentence - 84.6 × syllables per word, with the repository's fixed syllable counter; slots are filled with synthetic values."
    violation: "Any template or corpus text below 60 fails the merge check."
    source: "AC5.5.2"
  - id: BR12.8
    statement: "A glossary term is explained inline at its first use in each report part."
    category: policy
    appliesTo: "Paragraph, TextSegment"
    trigger: "content is built"
    logic: "FOR each part, the first segment matching a GlossaryTerm form carries its glossaryTermId and inlineExplanation; later uses in the same part do not."
    violation: "A glossary term with no explanation at its first use in a part fails the test."
    source: "FR10.4; AC5.5.1"
  - id: BR12.9
    statement: "Amounts are shown in rupees with lakh and crore grouping, paise shown only when not zero, and credits marked as such."
    category: calculation
    appliesTo: "every amountText"
    trigger: "an amount is formatted"
    logic: "₹ then digits grouped 3 then 2s (₹99,999; ₹1,00,000; ₹1,00,00,000); two decimals when paise are not 0; a negative amount as '−₹500 (credit)'."
    violation: "The formatting test at the boundaries ₹99,999, ₹1,00,000, ₹1,00,00,000 and a credit fails."
    source: "AC5.5.3; NFR13"
  - id: BR12.10
    statement: "Dates are shown as day, short month and year, and times carry the IST label."
    category: calculation
    appliesTo: "every date and time text"
    trigger: "a date or time is formatted"
    logic: "Dates as '12 Mar 2026'; times converted from UTC to IST as '14:30 IST'."
    violation: "A time without IST fails the test."
    source: "AC5.5.3; NFR13"
  - id: BR12.11
    statement: "No report, summary or letter holds an advertisement or a referral link from a hospital, insurer or lender."
    category: constraint
    appliesTo: "TextCatalogue, ReportContent"
    trigger: "every merge"
    logic: "The catalogue holds no links except the public NPPA and Consumer Commission addresses; a test scans the catalogue and corpus for any other link."
    violation: "Any other link found fails the test."
    source: "AC5.10.4"

  # ---------- BR13 Escalation ladder and tips ----------
  - id: BR13.1
    statement: "Every report shows the six escalation steps in a fixed order, with each step's deadline from the grievance timelines at the pinned rule version, and a plain fallback when a step has none."
    category: policy
    appliesTo: "EscalationLadder"
    trigger: "buildReport"
    logic: "Steps and order: billing-desk, patient-relations, medical-superintendent (or grievance officer), state-authority (where the State has one), nppa (drug and device prices), consumer-commission; GrievanceTimeline.step holds these keys. Call rules-access grievanceTimelines(ruleLibraryVersion) and map each step to its days. IF a step has no timeline in the data THEN show 'No deadline is published for this step; ask when you can expect a reply' and log event timeline-missing with the step key; the report still builds. IF the call itself fails after its retries (a store outage) THEN return STORE_UNAVAILABLE so the coordinator offers a retry. rules-access refuses to publish a launch snapshot without all six (need in functional-spec.md section 15)."
    violation: "A ladder out of order, a step with neither a deadline nor the fallback text, or a report that fails because a timeline is missing, fails the test."
    source: "FR9.7; AC5.8.1; AC5.8.2; C13"
  - id: BR13.2
    statement: "The ladder says issues can still be raised after the bill is paid, and nothing suggests delaying payment or discharge."
    category: constraint
    appliesTo: "EscalationLadder.afterPaymentStatement"
    trigger: "buildReport"
    logic: "Include the after-payment guidance on every report, paid or not; BR12.2 applies, including its delay and conditional-payment forms and its rule that no timing is tied to paying the bill; the wording review's payment-timing line covers the ladder and the tips."
    violation: "A report without the statement, or ladder or tip wording that suggests delaying payment or discharge, fails the test."
    source: "AC5.8.3"
  - id: BR13.3
    statement: "Every report has informational 'What to do next time' tips, phrased for the family when the patient has passed away."
    category: policy
    appliesTo: "NextStepsPart.nextTimeTips"
    trigger: "reportContent"
    logic: "Use the next-time guidance; IF audience.patientDeceased THEN use its patient-deceased variant, which never refers to the patient's future care."
    violation: "A bereaved family's tips referring to the patient's future care fail the test."
    source: "FR9.9; AC5.9.1 to AC5.9.3"

  # ---------- BR14 Session data ----------
  - id: BR14.1
    statement: "Deleting a session's data removes its findings, withheld findings, marks, first look, report revisions and bill details copies, and can be repeated safely."
    category: constraint
    appliesTo: "deleteSessionData"
    trigger: "session-privacy asks"
    logic: "Delete every Finding, WithheldFinding, FindingMark, FirstLookSummary, ReportRevision and ReportBillDetails for the session; a second call finds nothing and still returns deleted."
    violation: "Any entity keyed by the session left after deletion fails the registry test."
    source: "ADR-002; R-05; contracts rule 5"
  - id: BR14.2
    statement: "The consented extract gives the findings' check IDs, categories, classes, confidence, amounts, routes and marks, with line IDs only and no wording or line text."
    category: constraint
    appliesTo: "consentedExtract"
    trigger: "feedback-insights asks at close with storage consent"
    logic: "Return one entry per finding of the current revision with those fields; descriptions and wording stay out."
    violation: "Line text or wording in the extract fails the test."
    source: "FR2.5; FR2.6; C11"
  - id: BR14.3
    statement: "findings-report lists exactly the session-keyed entities it owns, so the deletion registry test can compare."
    category: constraint
    appliesTo: "listSessionKeyedEntities"
    trigger: "the registry test runs"
    logic: "Return Finding, WithheldFinding, FindingMark, FirstLookSummary, ReportRevision, ReportBillDetails."
    violation: "A mismatch with the registry fails the test."
    source: "R-05; contracts rule 5"
```

## Rules summary

| Group | Rules | What they govern |
|---|---|---|
| BR1 Inputs | BR1.1 to BR1.7 | Live outcomes only, eight required fields, catalogue profiles, input checks, no bill content in logs, refusal after deletion, repeatability |
| BR2 Grouping | BR2.1 to BR2.6 | One finding per result, merging same check and item in one bill, guidance items, derived IDs, category |
| BR3 Amounts | BR3.1 to BR3.4 | Evidence shares, matching amounts, each line counted once, the reconciled total |
| BR4 Order and folding | BR4.1 to BR4.5 | Class and amount order, category order, class and confidence as text, the folded group, plain names |
| BR5 Bill Breakdown | BR5.1 to BR5.7 | Four parts that add up exactly, unread and withheld money, arithmetic differences, the no-findings message, text rows, a bill with no readable total |
| BR6 Routes | BR6.1 to BR6.5 | Four routes, the Complex label, Complex wording, whom to ask, the settling document |
| BR7 First look | BR7.1 to BR7.4 | Count, category topics, no class and no finding amount, the bill's own totals and largest categories |
| BR8 Report | BR8.1 to BR8.9 | Revisions named by number and check run and switched whole with the first look, one rule version, seven parts, disclaimer, still-checking parts with no finding data, checks run and not run (withheld ones included), appendix, partial runs |
| BR9 Top 3 and summary | BR9.1 to BR9.5 | Actionable set, score and tie-break, Billing Desk Summary selection, order and one-page limit |
| BR10 Letters | BR10.1 to BR10.7 | Fixed templates, which findings, order, NPPA pointer, separate disclaimer, never stored, bereaved wording |
| BR11 Marks | BR11.1 to BR11.4 | Marks, checklist, dispute pack, applying marks when served |
| BR12 Wording | BR12.1 to BR12.11 | Banned words and phrase forms, hedging, citations, build-time check, edited letters checked on the device, reading ease, glossary, money and dates, no ads or referral links |
| BR13 Ladder and tips | BR13.1 to BR13.3 | Six steps in order, deadlines from rules-access with a fallback, the after-payment statement, tips |
| BR14 Session data | BR14.1 to BR14.3 | Deletion, the consented extract, the registry list |

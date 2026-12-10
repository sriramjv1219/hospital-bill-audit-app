# Functional Design Questions — findings-report (U6)

findings-report turns check results into findings the family can act on, builds the first look, the Audit Report, the Billing Desk Summary, the letters and the escalation ladder, and keeps the wording respectful (`inception/units-generation/unit-of-work.md`, U6). It owns 18 stories: US3.3, US4.9 to US4.14, US5.1 to US5.3, US5.5 to US5.10, US6.1 and US6.2 (`unit-of-work-story-map.md`). Its interface (C11) is fixed in `inception/contract-design/contract-summary.md`. The exact fields of the report content (`ReportContent`) are due in this stage, before the family screens are built.

Most of what this unit needs is settled upstream. Only the gaps below are asked.

## Already settled (not asked again)

- Findings are built only from the check results bill-analysis returns, passed on unchanged by case-processing. A shadow (still being tested) check's result is never shown; the check is listed as "not yet available" (BR6.2, AC4.14.3).
- Every finding has eight fields: check ID, category, class, confidence, amount potentially affected, evidence, "Who to ask" route and a plain explanation. A finding missing any of them is not shown, and the failure is logged without bill content (AC4.9.1, AC4.9.9).
- The findings list is ordered by class ("Likely error", then "Worth asking", then "Explained"), then by the larger amount first (AC4.9.7). The check ID appears only in the evidence and the appendix (AC4.9.6).
- Low-confidence findings of any amount are folded under "Other things you may ask about (n)" and never reach the Top 3 or the Billing Desk Summary; in the Bill Breakdown they count as "worth asking", never as "likely errors" (D-US20, Q26).
- Only four routes exist: "Ask the hospital", "Explained — no billing concern", "Complex — consider professional advice" and "You can sort this out". Follow-up actions name only the billing desk, patient relations or the medical superintendent, never an insurer, TPA or HR (AC4.9.3, AC4.13.1).
- "Complex" comes from the rule snapshot's labelling settings: the clinically sensitive categories, any medical-necessity finding and a value threshold set later in the rule data, with no release needed (ADR-010, AC4.13.2, AC4.13.3).
- The first look shows a count and topics only: no "Likely error" class and no rupee amount for any flag (D-US14, AC3.3.5).
- The Billing Desk Summary uses the findings marked "Will ask", or the Top 3 when nothing is marked (D-US22). "Please correct" items come before "please explain" questions; it has no confidence labels.
- Letters are returned, never stored (ADR-007). The escalation ladder's deadlines come from rules-access at the pinned rule version (C13 `grievanceTimelines`).
- Fixed wording rules: "fraud", "scam", "cheating", "illegal" and their forms are banned; "do not pay", "refuse to pay" and "withhold payment" are banned; non-objective findings use "appears", "may", "we could not find" or "worth asking" (US5.10). Every template scores at least 60 on Flesch reading ease (AC5.5.2). Amounts use ₹ with lakh and crore grouping; times show IST (AC5.5.3).
- Pay-under-protest and urgent-situation guidance are out of this build (moved to Phase 1.5).

Applied directly as design decisions (one sensible resolution each, listed in the artifacts):
- A finding's ID is derived from its check result key (`resultKey`), so a "Will ask" or "Not pursuing" mark and a rating stay on the same finding after a re-run (bill-analysis functional-spec, findings-report notes).
- Every re-run after a correction makes a new report revision; the report always uses one rule version throughout and shows it (AC4.9.10).
- The route comes from the check result's "who to ask" value, and "Complex" replaces "Ask the hospital" when the labelling settings say so. "Explained" results become "Explained" findings with the "Explained — no billing concern" route.
- Guidance results (amount 0) become "Explained" findings; they appear in the list and the appendix but never in the Top 3, the Billing Desk Summary or the letters.
- The letter kinds are: itemised bill request; billing query list; request for the implant invoice or sticker and the package inclusion list; request for a revised bill, a written explanation, or a refund or credit note; hospital grievance escalation letter. The NPPA complaint pointer is a short section in the report and the dispute pack, shown only when there is a price finding above MRP or a ceiling price (AC5.7.1, AC5.7.3).
- When the case is marked "Already paid", the revised bill, refund or credit note letter is listed first (AC5.6.5).
- Tips for next time and other guidance have a variant for when the patient has passed away, phrased for the family (AC5.9.3).
- The wording check matches banned words case-insensitively on word starts, so every form is caught ("fraudulent", "scammed", "illegally"), and never inside an unrelated word.
- A glossary term is explained inline at its first use in each report section (AC5.5.1).

## Q1. How the Top 3 things to do now are ranked

The Top 3 list at the top of the report must follow a fixed ranking of expected value, likelihood of success and effort, with a tie-break that always gives the same order (AC5.1.2). The product brief says each finding carries an effort to pursue (Low, Medium or High), but no check result carries one yet.

A. (Recommended) Score each actionable finding (not low confidence, not "Explained", not a guidance item) as amount potentially affected × likelihood ÷ effort. Likelihood comes from class and confidence: "Likely error" with high confidence 0.9, "Likely error" with medium 0.7, "Worth asking" with high 0.5, "Worth asking" with medium 0.35. Effort is set per check in the rule data (Low 1, Medium 2, High 3; Medium when not set), so it can be tuned without a release. Ties break by the larger amount, then class, then the plain finding name, then the finding ID. Reason: it follows the brief's formula, stays tunable, and the tie-break always gives one order.
B. No score: order by class, then confidence, then the larger amount, the same as the findings list, and take the first three. Reason: simplest and easy to explain, but a small sure error would always beat a large likely one, and effort is ignored.
C. Order by amount potentially affected only, then the finding ID. Reason: easy to understand, but a weak "worth asking" point can push out a sure error.
X. Other (please specify)

[Answer]: A

## Q2. Which check results become one grouped finding

bill-analysis already returns one result per group it finds (for example, 12 identical glove lines come back as one duplicate result with 12 lines). Some checks, though, return one result per line or per item (for example, a drug priced above its ceiling on three different days). The report must show similar items together and never count a rupee twice (AC4.10.1 to AC4.10.3).

A. (Recommended) Keep each check result as its own finding, except that results of the same check about the same item (same catalogue entry, else the same description as read) in the same bill are merged into one finding, whose amount is the sum of its evidence lines to the paisa. When two findings from different checks cover the same line, both are shown, but every total counts that line's affected money once, under the stronger class. Reason: the family sees one point per item to raise, the totals stay honest, and each finding keeps its own explanation.
B. One finding per check result, with no further merging. Reason: simplest and closest to the checks, but the same drug overpriced on three days would show as three separate points.
C. Merge every result of the same check into one finding for the whole case. Reason: shortest list, but unrelated items get mixed in one point, and the explanation becomes vague.
X. Other (please specify)

[Answer]: A

## Q3. How the Bill Breakdown splits the bill total

The Bill Breakdown splits the bill total into four parts that add up to the total exactly: likely errors to correct; charges worth asking about; explained, with no billing concern; could not be assessed (AC4.11.1, AC4.11.2). A finding often affects only part of a line (for example, a ₹1,200 drug line priced ₹200 above its ceiling).

A. (Recommended) Count only the money each finding affects: the ₹200 goes to its finding's class, and the remaining ₹1,000 of that line goes to "explained, with no billing concern". Lines that could not be read, and the part of the total bill-analysis could not match to read lines, go to "could not be assessed". Every other amount goes to "explained". A line affected by two findings counts once, under the stronger class. The section always says which checks ran and which could not (AC4.11.3). Reason: the parts add up to the total and match the money the family could actually get back.
B. Put each line's whole amount under its strongest finding's class. Reason: simple to follow line by line, but it overstates the money at stake (the whole ₹1,200 would show as a likely error).
C. Like A, but add a fifth part, "checked, nothing found", separate from "explained". Reason: more exact, but the stories and mockups fix four parts.
X. Other (please specify)

[Answer]: A

## Q4. Where the letter templates, guidance, glossary and wording rules live

The report and letters are built from fixed text: letter templates, guidance and tips, glossary terms and the wording rules. Every piece must pass the wording and reading-ease checks on every merge (AC5.5.2, AC5.10.1, AC5.10.5), and the report shows the version it used.

A. (Recommended) Keep all of this text in the code repository as one versioned text catalogue, with a content version stamped on every report and letter. The automatic checks run the banned-word, phrase and reading-ease tests on every merge, and changing the text needs a normal reviewed change and release. Only the session's findings, marks and report are stored per session. Reason: every text change is tested before it reaches a family, and it needs no new editing screen.
B. Keep it in the rule library, edited by the founder through the internal tools and approved like a rule change, so it changes without a release. Reason: faster to change, but the wording tests would have to run inside the approval step, and the internal tools would need a text editor.
C. Letter templates and guidance in the rule library; glossary and wording rules in the code. Reason: splits by how often each changes, but two homes for text are harder to keep consistent.
X. Other (please specify)

[Answer]: A

## Q5. How letters are written

The letters (itemised bill request, billing query list, implant and package request, revised bill or refund request, grievance escalation) must cite the bill evidence, keep a respectful factual tone, pass the wording checks and carry the disclaimer (AC5.6.1 to AC5.6.4).

A. (Recommended) Fill fixed templates from the findings: each finding adds a fixed sentence pattern with its bill number and date, line, page and amount, and the same findings always give the same letter. No AI call is made. Reason: every possible letter is testable on synthetic bills, wording can never drift, and no other outside service sees bill details.
B. Templates for the frame, with an AI service writing the paragraph for each finding, checked by the wording guard before it is returned. Reason: more natural letters, but the wording can vary, and an extra outside service sees bill details.
X. Other (please specify)

[Answer]: A

## Q6. Which findings go into the letters

The family can mark each finding "Will ask" or "Not pursuing" (US6.1). The Billing Desk Summary already uses the "Will ask" findings, or the Top 3 when nothing is marked (D-US22). The letters need a similar rule.

A. (Recommended) The same rule as the Billing Desk Summary for the query, revised bill and grievance letters: the "Will ask" findings, or every actionable finding (not low confidence, not "Explained", not "Not pursuing") when nothing is marked. The itemised bill request and the implant and package request depend on missing documents, so they are always offered when their finding exists. Reason: what the family says at the counter and what they write match, and nothing they set aside comes back.
B. Always every actionable finding, whatever is marked; the family deletes what they do not want while editing. Reason: nothing is missed, but it ignores the marks the family just made.
C. Only "Will ask" findings; when nothing is marked, the letters ask the family to mark findings first. Reason: very clear, but adds a step before any letter.
X. Other (please specify)

[Answer]: A

## Q7. What the first look counts and lists

The first look appears before the family confirms details. It shows the number and topics of things "worth a look", with no class and no rupee amount (AC3.3.4, AC3.3.5). These first flags can change after confirmation.

A. (Recommended) Count the grouped findings that would be "Likely error" or "Worth asking" on the lines as read, low-confidence ones included, and leave out "Explained" items and results waiting for the family's confirmation. Topics are the plain category names of those findings (for example "Pharmacy", "Room charges"), each listed once, most flags first. Reason: category names say where to look without suggesting a verdict, and the count matches what the full report will most likely show.
B. Same count, but topics are the plain finding names (for example "Room charged for an extra day"). Reason: more specific, but reads like a verdict before the details are confirmed.
C. Count only high and medium confidence findings. Reason: fewer flags that later vanish, but the count may rise after confirmation, which can feel alarming.
X. Other (please specify)

[Answer]: A

## Q8. How the Billing Desk Summary is kept to one A4 page

The Billing Desk Summary must be exactly one A4 page, keep items in ranking order, and say how many more are in the full report when they do not fit (AC5.3.1, AC5.3.4). The page itself is drawn on the family's device.

A. (Recommended) findings-report decides what fits: at most 8 items, each a short fixed pattern (bill number and date, line, page, amount and a one-sentence ask, within 220 characters), plus the "n more in the full report" line. The device draws exactly what it is given, and a test confirms the longest allowed summary fits one A4 page. Reason: the one-page rule is testable in one place, and the phone and the PDF always show the same items.
B. The device measures the page while drawing and drops items that do not fit. Reason: uses the page fully, but the count of items depends on the device and its fonts, so the phone and the PDF could differ.
X. Other (please specify)

[Answer]: A

## Q9. Whether a letter the family has edited is checked

The family can edit a letter before downloading or copying it (AC5.6.2). Our own text always passes the wording checks, but their edits are their own words.

A. (Recommended) Run the wording check on the edited text and show a gentle, non-blocking note if it finds a banned word or a phrase about withholding payment, suggesting calmer wording. The family can still download or copy it as written. The disclaimer stays in place whatever they edit (AC5.6.4). Reason: helps families keep a respectful tone that tends to work better, while respecting that the letter is theirs.
B. Do not check edits at all. Reason: simplest, and fully respects their words, but gives no help when anger shows in a letter.
C. Block download until the banned words are removed. Reason: strictest, but it overrides the family's own words.
X. Other (please specify)

[Answer]: A

## Q10. How the report gets the bill details it needs (follow-up)

Found while preparing the design: the evidence, the Billing Desk Summary, the Bill Breakdown and the line appendix need the bill's details as read (bill numbers and dates, each line's description, page and amount, the bill total and the unread amount). The check results carry only line IDs and amounts. The approved unit map lets findings-report use only the shared contracts and the rule library, not the bill-reading unit (bill-analysis).

A. (Recommended) case-processing, which already calls both units, passes a read-only copy of the bill details into the build steps, the same way it already passes the rule snapshot (R-01). findings-report keeps what it needs with each report revision, and deletes it with the session. Reason: the approved unit map is unchanged, no new call between units is added, and each report revision stays fixed even if the bill details change later.
B. Declare a "read the case" interface in the shared contracts, implemented by bill-analysis and handed to findings-report at start-up, as was done for the scheduled jobs. Reason: no second copy of line text, but findings-report would call into bill-analysis every time a report is shown.
X. Other (please specify)

[Answer]: A

## Consolidated Summary Confirmation

- Q1, Top 3 ranking: score = amount potentially affected × likelihood ÷ effort, for actionable findings only (not low confidence, not "Explained", not guidance). Likelihood: "Likely error" high 0.9, medium 0.7; "Worth asking" high 0.5, medium 0.35. Effort is set per check in the rule data (Low 1, Medium 2, High 3; Medium when not set). Ties break by the larger amount, then class, then plain finding name, then finding ID (A).
- Q2, grouping: one finding per check result, except results of the same check about the same item in the same bill merge into one finding whose amount is the sum of its evidence lines; a line covered by findings from two checks is counted once in every total, under the stronger class (A).
- Q3, Bill Breakdown: only the money a finding affects goes to its class; the rest of the line is "explained, with no billing concern"; unread lines and the part of the total not matched to read lines are "could not be assessed"; a line with two findings counts once, under the stronger class; the section lists which checks ran and which could not (A).
- Q4, fixed text: letter templates, guidance, tips, glossary and wording rules live in the code repository as one versioned text catalogue, with its content version stamped on every report and letter; wording and reading-ease tests run on every merge; only findings, marks and the report are stored per session (A).
- Q5, letters: fixed templates filled from the findings with bill number and date, line, page and amount; the same findings always give the same letter; no AI call (A).
- Q6, letter contents: the query, revised bill and grievance letters use the "Will ask" findings, or every actionable finding when nothing is marked; the itemised bill request and the implant and package request are always offered when their finding exists (A).
- Q7, first look: count the grouped findings that would be "Likely error" or "Worth asking" on the lines as read, low confidence included, leaving out "Explained" items and results waiting for confirmation; topics are plain category names, each once, most flags first (A).
- Q8, Billing Desk Summary: at most 8 items, each within 220 characters, plus "n more in the full report"; the device draws exactly what it is given; a test confirms the longest allowed summary fits one A4 page (A).
- Q9, edited letters: the edited text is checked and a gentle, non-blocking note is shown for a banned word or a withholding-payment phrase; the family can still download or copy it; the disclaimer always stays (A).
- Q10, bill details: case-processing passes a read-only copy of the bill details (bill documents, lines as read, bill total, unread amount, bill stage) into the build steps, as it does the rule snapshot; findings-report keeps it with each report revision and deletes it with the session; the approved unit map is unchanged (A).
- Applied directly: the family screens pass whether the patient has passed away when they ask for the report or a letter, so the right wording variant is used (findings-report does not read the declarations itself); finding IDs come from check result keys so marks and ratings survive re-runs; every re-run makes a new report revision with one rule version throughout; routes come from the check result and "Complex" replaces "Ask the hospital" when the labelling settings say so; guidance results become "Explained" findings kept out of the Top 3, the summary and letters; five letter kinds plus an NPPA pointer only with a price finding; "Already paid" lists the revised bill or refund letter first; guidance has a variant for when the patient has passed away; banned words are matched case-insensitively on word starts; glossary terms are explained at first use in each section.

Does this all look correct before I generate the artifact?

- Looks correct
- Request changes

[Answer]: Looks correct

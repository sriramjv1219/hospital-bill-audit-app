# Functional Design Questions — bill-analysis (U4)

bill-analysis reads bill pages behind the replaceable adapter, builds the confirmed bill model and runs the checks (`inception/units-generation/unit-of-work.md`, U4). It owns 18 stories: US3.1, US3.4 to US3.8, US3.10 to US3.12, US4.1 to US4.8 and US8.3 (`unit-of-work-story-map.md`). Its interface (C10) and the shared shapes it fills in are already fixed in `inception/contract-design/contract-summary.md` and in the contracts unit's design.

Most of what this unit needs is settled upstream. Only the gaps below are asked.

## Already settled (not asked again)

- bill-analysis calls no other unit. It receives the pinned rule snapshot from case-processing, and every check's state (live, shadow, off) and numbers come from that snapshot (R-01, ADR-006).
- Checks are deterministic code with no AI call inside a check. The same confirmed lines and the same snapshot give the same outcomes (NFR6, D-US23).
- The bill-reading service is reached only through the adapter (C3). The adapter returns values as printed; turning "1,25,000.00" into paise happens here (BR9.3). Tests use the recorded-output adapter only.
- Money is whole paise; a line's net amount may be negative for reversals and credits; discounts are stored positive and subtracted; any division rounds once, halves away from zero (BR2.1 to BR2.5).
- Package inclusions come only from the hospital's own words: a package letter, an estimate or the bill itself (ADR-011).
- Prices are compared only with printed MRP, NPPA ceiling prices and device caps. CGHS and PM-JAY rates are never a reason for a finding (FR8.11).
- Lines partly in Hindi or a regional script are listed as "could not be read" and kept out of every check (FR5.6).
- A low-confidence value that breaks the arithmetic goes to the family to confirm, not into a calculation finding; a high-confidence one gives a calculation finding (AC3.4.2, AC3.4.4).
- A new check is always saved as shadow and can be made live only through promotion (AC8.3.4, US10.1).
- Patient name and UHID are read only to compare documents and are never copied into the case or the lines (components.md, BillModel).

Applied directly as design decisions (one sensible resolution each, listed in the artifacts):
- Two pages whose readings are identical line for line are treated as one page, so a page photographed twice never produces a duplicate-charge finding.
- A printed MRP on a line is taken to be the MRP of the billed unit. A price check whose units cannot be matched (for example a ceiling price per tablet and a bill line per strip of unknown size) records "could not run" with the reason, never a guess.
- NPPA ceiling prices are compared after adding GST at the rate held in the reference data, because ceiling prices are published without GST (marked to be validated).
- Names and UHIDs are compared after removing case, spacing, punctuation, honorifics and initials. A value read with low confidence is "could not compare", never a mismatch.
- A family member confirms a value as read by submitting it unchanged; that is recorded as a confirmation, not a correction.
- The amount under "could not be assessed" for a bill is its printed total minus the lines that were read, so unreadable lines are covered even when their own amount could not be read.
- Shadow outcomes are kept in the session's check run only and deleted with it. Measurement of shadow checks comes from the offline accuracy runner, which runs the same checks on the labelled bills.
- The labelled bill that the accuracy runner passes to `runChecksOnLabelled` has the same shape as the confirmed bill model, without a session, and carries its own `schemaVersion`.
- The first look runs the checks on the lines as read. Outcomes that depend on a low-confidence value the family has not yet confirmed are recorded as "waiting for your confirmation" and are not shown as findings.
- "Still in hospital": only the current interim bill is checked; checks that need the discharge date record "could not run" until it is known.

## Q1. How several bills form one case

A family often uploads more than one bill: the final hospital bill, one or more interim bills, a separate pharmacy bill and payment receipts. The arithmetic checks need each bill's own totals, the duplicate checks compare bills with each other, and the Bill Breakdown needs one total for the case. The component catalogue has one set of totals per case, which cannot hold this.

A. (Recommended) One bill model per case holding several bill documents. Each bill document keeps its own lines and totals, and the arithmetic checks run per document. At discharge, earlier interim bills are reference documents for the carry-forward check (DUP-07) and are left out of the case total, because the final bill carries their amounts. The case total is the final (or latest) hospital bill plus any separate bill that the hospital bill does not already carry in; a line such as "Pharmacy as per bill no. 123" that equals a separate pharmacy bill's total marks that bill as carried in. Reason: every check gets the document it needs, and no rupee is counted twice in the case total.
B. Merge every line from every bill into one list with one set of totals. Reason: simpler, but section subtotals and grand totals can no longer be checked bill by bill, and interim amounts would be counted twice.
C. Check only the main hospital bill; use other bills only as evidence for the duplicate checks. Reason: simplest, but separate pharmacy bills would not be checked for prices or arithmetic.
X. Other (please specify)

[Answer]: A

## Q2. How each line gets its standard description and category

Every line must map to a standard catalogue entry and exactly one of the 21 categories, with drug, consumable, implant and fee details (FR6.1 to FR6.8). The checks depend on this mapping. The question is whether the mapping is deterministic or uses AI.

A. (Recommended) Deterministic matching against the catalogue in the pinned rule snapshot: first the hospital's item code, then the catalogue's known names and spellings, then keyword rules per category. A line that matches nothing is put in "Other", gets no catalogue entry and is shown as unmatched so the family can correct it; unmatched lines are a signal for growing the catalogue (FR14.5). No AI is used after reading. Reason: the same lines always map the same way (NFR6), it is fully testable on synthetic bills, and no second outside service sees bill content.
B. The bill-reading service also suggests a catalogue entry and category for each line, through the same adapter, and the suggestion is accepted only if it names a real catalogue entry; deterministic matching is the fallback. Reason: better coverage of brand names the catalogue does not know yet, but it changes the adapter contract and makes the mapping depend on the reader.
C. A separate AI classification call after reading. Reason: most flexible, but adds a second data processor and makes the bill model harder to reproduce.
X. Other (please specify)

[Answer]: A

## Q3. Which confidence counts as "low"

The reader gives every value a confidence between 0 and 1. A value below the "low" line is marked for the family to confirm, and checks that depend on it wait until it is confirmed (FR5.7, FR7.4). Too high a line asks families to confirm almost everything; too low a line lets misreads become findings.

A. (Recommended) One line per kind of value, held in the rule snapshot so it can be tuned without a release: start at 0.85 for amounts, quantities, rates and dates, and 0.70 for descriptions and names. Revisit both after the reader trial (OQ8) on synthetic and then real bills. Reason: a misread amount does more harm than a misread description, and the right numbers depend on the reader we choose.
B. A single line of 0.80 for every value, fixed in code. Reason: simpler, but it cannot be tuned without a release and treats a description like an amount.
C. Trust the reader's own "uncertain" flag instead of a number. Reason: no tuning needed, but readers differ, which works against the replaceable adapter.
X. Other (please specify)

[Answer]: A

## Q4. Rounding tolerance for the calculation checks

Story US4.1 asks Functional Design to set the rounding tolerance for the calculation checks (CAL-01 line amount, CAL-02 section subtotals, CAL-03 grand total, CAL-04 discounts, CAL-06 credits, CAL-07 balance due). Its example: 3 × ₹33.33 billed as ₹100.00 must give no finding, and a difference one paisa above the tolerance must give a "Likely error". Many hospitals also print a "Round off" line on the grand total.

A. (Recommended) ₹1.00 (100 paise) for every calculation comparison, held in the rule snapshot as a check threshold so it can change without a release. A printed "Round off" line is treated as an adjustment line within the bill, not as a charge. Reason: covers rounding each amount to the nearest rupee, which is what Indian bills do, while ₹1.01 and above is reported.
B. ₹0.50 (50 paise) for every comparison. Reason: stricter, but a bill that rounds line amounts up to the next rupee would give false "Likely error" findings.
C. ₹1.00 for a line, plus ₹1.00 for every line added into a subtotal or total, capped at ₹10. Reason: allows rounding to pile up across many lines, but lets small real errors on long bills pass.
X. Other (please specify)

[Answer]: A

## Q5. The day convention for room days (LOS-01)

LOS-01 compares the room days billed with the length of stay "under the hospital's day convention", and story US4.3 asks Functional Design to set that convention (example: admission at 23:30, discharge at 00:30 the next day). Hospitals count days differently and rarely print their rule, so the convention decides how many "Likely error" findings are false.

A. (Recommended) Use the most generous common convention as the limit: count calendar days, including both the admission day and the discharge day (the example gives 2 days). A "Likely error" is raised only when more room days are billed than that, and the finding states the convention used. The convention is held in the rule snapshot, so a stricter one can be introduced later without a release. Reason: any bill flagged under it is over-billed under every common convention, which protects the 90% precision target for "Likely error".
B. Count midnights spent in hospital, plus one extra day when discharge is after a checkout hour held in the rule snapshot (for example 12:00). Reason: closer to many hospitals' practice, but it would flag bills that legitimately count both the admission and discharge days.
C. Count 24-hour blocks from the admission time, with a grace period (for example 2 hours). Reason: precise when times are printed, but admission times are often missing or misread.
X. Other (please specify)

[Answer]: A

## Q6. When an exact repeat is a "Likely error" (DUP-01)

DUP-01 finds the same item, date, quantity and amount repeated. Some repeats are real double billing (room rent or a CT scan twice on one day); others are normal (the same injection given twice in a day, billed as two lines). The catalogue lists DUP-01 as "Likely error or Worth asking".

A. (Recommended) An exact repeat is a "Likely error" when the item is marked in the catalogue as at most once a day (room, daily nursing, registration, and investigations of the same test code), or when both lines also carry the same hospital line code and time. Every other exact repeat is "Worth asking". Reason: keeps "Likely error" for repeats that cannot be legitimate, which protects its precision target, while still raising the rest.
B. Every exact repeat is a "Likely error". Reason: simplest, but normal repeat doses would be called errors.
C. Every exact repeat is "Worth asking". Reason: safest, but true double billing of room rent would be understated.
X. Other (please specify)

[Answer]: A

## Q7. Package price against an estimate (PKG-01)

PKG-01 compares the billed package price with "the package letter or estimate" (AC4.7.1). A package letter usually states a fixed price; an estimate often gives a range or says "approximately", and is not a promise.

A. (Recommended) A "Likely error" only when the hospital's document states a fixed package price and the bill differs from it by more than the rounding tolerance. When the only document is a non-binding estimate, a bill above the estimate's upper figure is "Worth asking", and a bill within it gives no finding. The package terms record which kind of price was stated. Reason: a fixed price is the hospital's own commitment; an estimate is a fair question, not an error.
B. Compare with any stated price, fixed or estimate, and raise a "Likely error" on any difference. Reason: simplest, but exceeding a non-binding estimate is not a billing error and would fail the precision target.
C. Compare only with a fixed package price; ignore estimates (the check records "could not run — no fixed package price"). Reason: safest, but families who only have an estimate get nothing.
X. Other (please specify)

[Answer]: A

## Q8. Which checks beyond the 18 launch checks are built in this unit now

The 18 launch checks and the 8 document checks (DOC-01 to DOC-08) are built now. Stories also name five shadow checks: repeated professional visits (DUP-04, AC4.2.5), repeated investigations with no clinical note (DUP-03, AC4.2.6), package inclusions billed separately, stay beyond package days, and package plus itemised billing (PKG-02, PKG-03, DUP-05, AC4.7.2). Requirements FR8.6 (unusual charges for the diagnosis or patient) and FR8.7 (consumable quantities far above typical) say the capability is "built for launch" and runs in shadow, but there is no typical-quantity data yet (assumption AS4).

A. (Recommended) Build the 18 launch checks, the 8 document checks and the 5 named shadow checks now. For FR8.6 and FR8.7, build one shadow check each (CLN-01 items implausible for the patient's age or gender, and CON-03 consumable quantity per day of stay) that read their ranges from the rule snapshot; until ranges are loaded they record "could not run — no reference data". All other Wave 2 and Wave 3 checks come later, one release each. Reason: meets every story and both "built for launch" requirements without inventing reference data.
B. Build the 18 launch checks, the 8 document checks and the 5 named shadow checks; leave FR8.6 and FR8.7 for a later unit update. Reason: less work now, but FR8.6 and FR8.7 would not pass their launch test.
C. Build only the 18 launch checks and the 8 document checks now. Reason: smallest, but the shadow criteria in US4.2 and US4.7 would not be met.
X. Other (please specify)

[Answer]: A

## Consolidated Summary Confirmation

Answers to be used for the bill-analysis functional design:

- Q1, several bills in one case: one bill model per case holding several bill documents, each with its own lines and totals; arithmetic checked per document; earlier interim bills are reference documents for the carry-forward check and stay out of the case total; the case total is the final (or latest) hospital bill plus any separate bill it does not already carry in (A).
- Q2, line mapping: deterministic matching against the pinned catalogue (hospital item code, then known names and spellings, then keyword rules per category); unmatched lines go to "Other", get no catalogue entry and are shown as unmatched; no AI after reading (A).
- Q3, low confidence: one line per kind of value, held in the rule snapshot; starting at 0.85 for amounts, quantities, rates and dates and 0.70 for descriptions and names; revisited after the reader trial (A).
- Q4, rounding tolerance: ₹1.00 (100 paise) for every calculation comparison, held in the rule snapshot; a printed "Round off" line is an adjustment line, not a charge (A).
- Q5, day convention for LOS-01: calendar days counting both the admission and the discharge day as the limit; "Likely error" only above it; the finding states the convention; the convention is held in the rule snapshot (A).
- Q6, exact repeats (DUP-01): "Likely error" when the catalogue marks the item as at most once a day, or both lines share the hospital line code and time; every other exact repeat is "Worth asking" (A).
- Q7, package price (PKG-01): "Likely error" only against a stated fixed package price; above a non-binding estimate's upper figure is "Worth asking"; within the estimate, no finding; the package terms record the kind of price (A).
- Q8, checks built now: the 18 launch checks, the 8 document checks, the 5 named shadow checks (DUP-03, DUP-04, DUP-05, PKG-02, PKG-03), and shadow checks CLN-01 and CON-03 for FR8.6 and FR8.7, which record "could not run — no reference data" until ranges are loaded (A).
- Applied directly: identical pages read as one; printed MRP is per billed unit and unmatched units mean "could not run"; NPPA ceiling compared after adding GST; normalised name and UHID comparison with low confidence meaning "could not compare"; an unchanged submission is a confirmation; the unassessed amount is the printed total minus the read lines; shadow outcomes live only in the session's check run; the labelled bill has the confirmed bill model's shape; first-look outcomes that need an unconfirmed low-confidence value wait for confirmation; "still in hospital" checks only the current interim bill.

Does this all look correct before I generate the artifact?

- Looks correct
- Request changes

[Answer]: Looks correct

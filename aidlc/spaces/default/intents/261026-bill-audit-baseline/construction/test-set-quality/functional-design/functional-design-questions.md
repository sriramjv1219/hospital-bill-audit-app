# Functional Design Questions — test-set-quality (U10)

test-set-quality keeps the Labelled Test Set: test bills with their sources and consents, redaction on receipt, two blind labels per real bill with a reconciliation, withdrawal, the closed-beta hand-over, the import of accuracy-runner results, promotion of a check to live and the quality dashboard (`inception/units-generation/unit-of-work.md`, U10). It owns six stories: US9.1, US9.2, US9.3, US9.5, US10.1 and US10.3 (`unit-of-work-story-map.md`). Its interface (C14), its internal routes (C2), the result file it imports (C5) and the `BetaHandoverSink` it implements (C6) are fixed in `inception/contract-design/contract-summary.md`. It is built in Bolts 24 to 26 (`inception/delivery-planning/bolt-plan.md`).

Most of what this unit needs is settled upstream. Only the gaps below are asked.

## Already settled (not asked again)

- A test bill comes from one of three sources: the personal network with written consent, a synthetic bill with its answer key, or the closed beta with separate beta consent. Each bill records its source and consent. A bill from a public post without the patient's consent is refused (FR16.2, FR16.3, AC9.1.1).
- On every real bill, the patient's name, UHID or IP number, phone, address and policy number are blacked out before it is stored, and every real bill is checked for a visible identifier before it enters the set (FR16.4, AC9.1.2).
- Test-set data sits in its own store, apart from product data, encrypted at rest, kept for the life of the set, outside git and out of the AI coding assistant's reach (FR16.8, FR16.13, AC9.1.4).
- A real bill is refused while there is no recorded founder decision on data residency (AC9.1.6).
- Two people, the builder and the founder, label each real bill. Neither sees the other's labels until both have submitted, and nothing is pre-filled from the AI being tested. The bill then gets a reconciliation record giving the reason for each difference (FR16.5, FR16.7, AC9.2.1, AC9.2.2). Synthetic bills use their planted answer key instead of human labels (FR16.6).
- Withdrawal deletes the redacted original, its labels and its reconciliation, clears caches, records a backup expiry within 30 days, and a withdrawn bill is never restored from a backup. Each step is recorded, and the action goes to the access log with who and when (ADR-009, AC9.3.1, AC9.3.4).
- A past promotion record that used a withdrawn bill keeps its counts and shows that a bill has since been withdrawn (AC9.3.3).
- An accuracy run is done offline by accuracy-runner (U12). test-set-quality only imports its result file: strict JSON with IDs and scores only, refused on an unknown `schemaVersion` or any unlisted field (D-UG6, D-CD7, C5).
- A check is promoted only from the ops view, only when measured on at least 10 bills where its error is present and 30 where it is not, with precision at least 90% for "Likely error" or 75% for "Worth asking". Precision is correct findings divided by findings shown. Exactly 10, 30 and 90.0% is accepted. A refusal names the shortfall (FR16.12, AC10.1.1 to AC10.1.4).
- Promotion writes a promotion record and then calls rules-access's `setCheckLive` with it. rules-access never checks the record back with test-set-quality, and no other route can set a check live (ADR-006, C13, AC10.1.5).
- The dashboard shows reading accuracy, precision by check, missed-issue rate and user ratings. Ratings come from feedback-insights' `groupedRatings`, from consented records only, with groups under 5 records hidden. With no run yet, it says so instead of showing zeros (FR15.4, CN-28, AC10.3.1, AC10.3.2).
- Every route needs a signed-in staff session and its role (register, withdraw, import and promote: ops; labels, reconciliation and dashboard: ops or domain admin; support can never open test-set data). Each access to test-set data writes an access-log entry through rules-access (C2, FR15.2, AC10.2.2, AC10.2.3).
- The beta hand-over goes through the `BetaHandoverSink` interface, wired only while the beta setting is on. After launch the setting is off, and every upload path deletes the original. A failed hand-over still deletes the original and raises an alert (ADR-014, D-CD10, R-03, AC9.5.3).

Applied directly as design decisions (one sensible resolution each, listed in the artifacts):
- A labeller can change their own label until the other labeller has submitted. Once both have submitted, labels are frozen and only the reconciliation can settle a difference. The two labels must come from two different staff accounts.
- A label holds line labels (each line's description, quantity, rate and amount as they truly are on the bill) and issue labels (each check whose issue is present, with the lines it is on). This is the same shape accuracy-runner reads, so reconciled labels can feed a run without conversion.
- The differences between the two labels are worked out by the unit, line by line and issue by issue. The reconciliation settles every difference with a resolution (one label's value, or a new value) and a reason, and may name a public source. A reconciliation that leaves a difference unsettled is refused.
- A promotion record is written as "pending" first, then rules-access is asked to set the check live, then the record is marked "applied". If rules-access refuses, the record is marked "failed" with the reason, and the check stays as it was. A check that is already live cannot be promoted again.
- Precision is compared exactly as the result file gives it, never rounded up.
- The coverage report is built from the register: the count against the 300 to 500 target, and the mix by State, hospital type, procedure, bill format and capture quality.
- Withdrawal works the same for every source. A synthetic bill has no contributor, so its removal is recorded with "removed by staff" instead of a contributor request.

## Q1. Where real test-bill files live

Real bills cannot be added until the founder records the data-residency decision (AC9.1.6), so in this build the set holds synthetic bills only. Accuracy runs happen on the offline machine, which today reads synthetic sets made there by `accuracy:make-set` (U12). The upstream design has the test-set store holding the redacted originals and labels (`components.md`, TestSetQuality), and the internal tools have a labelling screen (U11).

A. (Recommended) The test-set store holds the redacted bill files in its own encrypted file area, together with the register, labels and reconciliations. The labelling screen shows the redacted pages. An "export for an accuracy run" (ops, recent second factor, logged) writes the runner's test-set folder format (manifest, pages, labelled bill, coverage) for the offline machine, and is added to C14 by a change note. All of it is built now and switched off for real bills until the residency decision is recorded. Reason: it follows the approved design, gives one place for consent, labels and withdrawal, and real-bill handling is ready the day the decision lands.
B. Same as A, but the real-bill parts (file upload, page viewing, the export) are left out of this build and designed when the residency decision is recorded. Only synthetic bills are registered now. Reason: less to build now, but labelling, redaction and withdrawal of real bills stay untested, and their design reopens later.
C. Real bill files never enter the app. They stay on the offline machine, where labelling is also done with an offline tool. The app holds only IDs, coverage labels, consent references, imported runs, promotions and withdrawals. Reason: the app holds no bill content at all, but it moves labelling out of the internal tools (U11 and C2 change) and needs a separate offline labelling tool.
X. Other (please specify)

[Answer]: A

## Q2. How redaction on receipt and the identifier check work

Identifiers must be blacked out before a real bill is stored, and every real bill is checked for a visible identifier before it enters the set (AC9.1.2). The same applies to closed-beta originals, which arrive from document-intake unredacted (AC9.5.2). Labels must never come from the AI being tested (FR16.7), and real bills may go only to services that have passed the data-processor check (FR16.13).

A. (Recommended) Redaction is done by a person, never by software. A consented bill is blacked out by the person adding it, on the offline machine, before upload. A beta original is held sealed in a quarantine area of the test-set store, where it cannot be listed, labelled or exported; ops opens it there, blacks it out and saves the redacted copy, and the unredacted original is deleted at that moment or after 7 days if nobody redacts it. Every redacted bill then waits as "awaiting check" until the other staff member confirms there is no visible identifier; only then does it enter the set. Reason: no bill is sent to a service for redaction, and a second pair of eyes catches what the first missed.
B. As A, but the person who redacted the bill may also confirm the check. Reason: faster with two people, but nobody else looks at the bill before it enters the set.
C. The app blacks out identifiers automatically, using the bill-reading service to find them, then a person confirms. Reason: less manual work, but an unredacted real bill goes to an outside service, and a reading miss leaves an identifier.
X. Other (please specify)

[Answer]: A

## Q3. What a contributor's consent record holds

Each real bill records its consent (AC9.1.1), and a contributor can withdraw at any time (FR16.9), so a withdrawal request has to be matched to their bills. ContributorConsent has a consent kind, a consent document reference, the date given and the date withdrawn (`components.md`).

A. (Recommended) The signed consent form stays with the founder, outside the app and out of the AI assistant's reach. The app records the consent kind, the date given, which staff member collected it and a short reference code written on the form. It never stores the contributor's name, phone or address. A withdrawal request is matched by that reference code. Reason: the app holds no contact details, and the paper trail stays with the person the contributor deals with.
B. A scan of the signed form is uploaded into the test-set store with the bill. Reason: everything in one place, but the form carries the contributor's name and signature, which then sits in the store.
C. The app records the contributor's name and phone number, so withdrawal requests can be matched and confirmed. Reason: easy matching, but it adds contact data the set does not need.
X. Other (please specify)

[Answer]: A

## Q4. Which bills an imported run may name

A result file lists each bill it measured by test-bill ID (C5). A withdrawn bill must not be in the next run (AC9.3.2), and the coverage report and promotion counts should describe the set the team keeps. Synthetic sets are made on the offline machine by `accuracy:make-set`, which writes each bill's ID and coverage labels.

A. (Recommended) Every bill an imported run names must be registered in the set, and none may have been withdrawn before the run's date; otherwise the import is refused and names the bills by ID. Synthetic sets are registered in bulk from the generator's manifest and coverage files (IDs, coverage labels and a fingerprint of each answer key only). Reason: the register stays the single list of what was measured, and a run that used a withdrawn bill can never back a promotion.
B. The import accepts any bill ID. A run that names a withdrawn bill is accepted but marked, and cannot back a promotion. Unregistered IDs are allowed. Reason: no registration step for synthetic sets, but the register and the runs can drift apart.
C. Registered bills only, as in A, but a withdrawn bill in a run is only marked, not refused. Reason: keeps the run's figures on record, but a run with a withdrawn bill sits in the history next to valid ones.
X. Other (please specify)

[Answer]: A

## Q5. Which accuracy run can back a promotion

Promotion names a check and an imported run (C14 `promote`). A run records its rule library version, reader version and prompt-or-model version (C5). Check logic changes only through a release, and every release needs an accuracy run on the changed version (D-US17, AC9.4.2).

A. (Recommended) The run must be on the rule library version now in force, and it must be the newest imported run on that version. Precision for checks is measured on labelled bill data, so the reader version does not matter for promotion. Reason: a promotion always rests on the latest measurement of the rules that will actually run.
B. Any imported run on the rule library version now in force. Reason: staff can pick, but an older, better-looking run could be chosen over a newer, worse one.
C. Any imported run in the last 30 days, whatever its rule library version. Reason: simplest, but a check could go live on figures measured under different thresholds.
X. Other (please specify)

[Answer]: A

## Q6. Where a check's class comes from, for its precision target

The precision target depends on the check's class: 90% for "Likely error", 75% for "Worth asking" (FR16.12). The result file has no class (C5). bill-analysis already tells the offline runner each check's class (`checkClasses`, CN-17), and some checks have no class of their own (an "Explained" guidance check, or one whose class is decided per result). test-set-quality is not meant to call bill-analysis (D-UG6).

A. (Recommended) The class is added to each check's declaration in the contracts unit, with a test that keeps it equal to bill-analysis's `checkClasses` (change note to contracts). A check with no class of its own is held to 90%, the stricter target. Reason: no new dependency between units, and a check whose findings can show as "Likely error" is never held to the lower bar.
B. test-set-quality calls bill-analysis's `checkClasses` when it judges promotion. Reason: one source of truth, but it adds a dependency the approved unit map does not have.
C. The staff member picks the class when promoting. Reason: no code change, but a check could be promoted against the wrong target by mistake.
X. Other (please specify)

[Answer]: A

## Q7. How the founder's data-residency decision is recorded

A real bill is refused while there is no recorded founder decision on data residency (AC9.1.6). Hosting and residency are still open (OQ1, OQ2).

A. (Recommended) A residency decision record in the test-set store, created by an ops staff member with a recent second factor, giving the decision date, a short summary and where the decision is written down. It is logged in the access log, and real bills are accepted only while such a record exists. It can be withdrawn the same way, which stops new real bills. Reason: the decision is recorded where the rule is enforced, with who and when, and no redeploy is needed.
B. A deployment setting, off by default, switched on by whoever controls the hosting. Reason: simple, but the app keeps no record of who decided what and when.
C. A code constant, changed by a release once the decision is made. Reason: the strongest control, but every change needs a release, and the decision itself is not recorded.
X. Other (please specify)

[Answer]: A

## Q8. What the dashboard shows over time

The dashboard shows reading accuracy, precision by check, missed-issue rate and user ratings for the latest run (AC10.3.1), "so that I see where quality is slipping" (US10.3). The result file gives a missed-issue rate per check only (C5).

A. (Recommended) The latest run's figures, each with its value from the previous run and the last 10 runs as a small trend, so slipping shows at a glance. The overall missed-issue rate is the per-check rates weighted by each check's count of bills with the error. Checks below target are flagged. Ratings are shown as `groupedRatings` gives them. Reason: a trend is what shows slipping, and 10 runs is enough to read without paging.
B. The latest run only, with the overall missed-issue rate as in A. Reason: simplest, but slipping is visible only by memory.
C. Every run ever imported, with a chart per figure. Reason: full history, but heavier to build and read for a small team.
X. Other (please specify)

[Answer]: A

## Consolidated Summary Confirmation

What I will design from these answers:
- **Bill files (Q1 A):** the test-set store holds redacted bill files in its own encrypted file area, beside the register, labels and reconciliations. The labelling screen shows the redacted pages. A new "export for an accuracy run" (ops, recent second factor, logged) writes the runner's test-set folder format: manifest, pages, labelled bill and coverage. It is added to C14 by a change note. Everything is built now; real-bill paths stay refused until a residency decision record exists (Q7).
- **Redaction and the identifier check (Q2 A):** a person redacts, never software. A consented bill is blacked out on the offline machine before upload. A beta original arrives through `BetaHandoverSink` into a sealed quarantine area that cannot be listed, labelled or exported. Ops blacks it out there; the unredacted original is deleted when the redacted copy is saved, or after 7 days if nobody redacts it. Every redacted bill waits as "awaiting check" until the other staff member confirms no visible identifier. Only then does it enter the set.
- **Consent record (Q3 A):** the signed form stays with the founder. The app keeps consent kind, date given, the staff member who collected it and a short reference code written on the form, and no name, phone or address. Withdrawal requests are matched by that code.
- **Bills in an imported run (Q4 A):** every bill a run names must be registered, and none withdrawn before the run's date; otherwise the import is refused, naming the bill IDs. Synthetic sets are registered in bulk from the generator's manifest and coverage files: IDs, coverage labels and a fingerprint of each answer key only.
- **Run behind a promotion (Q5 A):** the run must be on the rule library version now in force and be the newest imported run on that version. The reader version does not matter for promotion.
- **Check class (Q6 A):** each check declaration in the contracts unit gains its class (Likely error, Worth asking or no class), with a test keeping it equal to bill-analysis's `checkClasses` (change note). A check with no class of its own is held to 90%.
- **Residency decision (Q7 A):** a residency decision record in the test-set store, created by ops with a recent second factor. It holds the decision date, a short summary and where the decision is written down, and is logged. Real bills are accepted only while such a record is in force; withdrawing it stops new real bills.
- **Dashboard (Q8 A):** the latest run's figures, each with the previous run's value and a trend of the last 10 runs. The overall missed-issue rate is the per-check rates weighted by each check's bills with the error. Checks below target are flagged. Ratings are shown as `groupedRatings` gives them.
- **Applied directly:**
  - labels can change until the other labeller submits, then freeze, and they come from two different staff accounts;
  - labels use the runner's line-label and issue-label shape;
  - the unit works out the differences, and a reconciliation must settle every one with a resolution and a reason;
  - a promotion record goes pending, then applied or failed, and a live check cannot be promoted again;
  - precision is compared exactly as given;
  - the coverage report is built from the register;
  - withdrawal works the same for every source.

Does this all look correct before I generate the artifact?

[Answer]: Looks correct

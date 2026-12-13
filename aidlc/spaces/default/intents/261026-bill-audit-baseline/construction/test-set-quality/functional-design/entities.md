# Entities — test-set-quality (U10)

test-set-quality keeps the Labelled Test Set: the register of test bills with their sources, consents and coverage labels, the redacted bill files, two blind labels and a reconciliation per real bill, the answer-key fingerprints of synthetic bills, the imported accuracy runs, the promotion records, the withdrawal records, the founder's data-residency decision and the exports made for accuracy runs (`inception/units-generation/unit-of-work.md`, U10). This file is the logical model of that data. It is technology-agnostic: the test-set store is chosen with hosting (OQ2), apart from product data and encrypted at rest (FR16.8, AC9.1.4).

None of this data is session-keyed. A closed-beta bill keeps no session ID and no beta consent ID, because both are deleted with the session (C6, `BetaConsentId` is session-scoped). In this build real bills stay refused until a residency decision is in force (BR10.2), so the set holds synthetic bills only until then.

## Sources

- Unit definition, owned entities and boundaries: `inception/units-generation/unit-of-work.md`, U10. Stories: `inception/units-generation/unit-of-work-story-map.md` (US9.1, US9.2, US9.3, US9.5, US10.1, US10.3), with their acceptance criteria in `inception/user-stories/stories.md`.
- Behaviour and entities of TestSetQuality: `inception/domain-design/components.md`; ADR-006, ADR-009 and ADR-014 in `inception/domain-design/decisions.md`.
- Interface C14, the internal routes in C2, the result file C5, `BetaHandoverSink` (C6), C12 `groupedRatings` (CN-28), C13 `setCheckLive` and `authorize` (CN-13, CN-16), CN-17 `checkClasses`: `inception/contract-design/contract-summary.md`.
- Requirements FR2.11, FR15.1, FR15.2, FR15.4, FR16.1 to FR16.13, NFR4, NFR7, NFR16: `inception/requirements-analysis/requirements.md`.
- Shipped shapes the model relies on: `AccuracyRunResult` (`contracts/server/schemas/shapes.ts`), the C14 input schemas (`contracts/server/schemas/operations.ts`), the ID kinds (`contracts/server/ids/kinds.ts`), the access-log lists (`contracts/server/vocabulary/vocabulary.ts`), the runner's test-set folder format and coverage lists (`units/accuracy-runner/shared/manifest.ts`, `units/accuracy-runner/runner/model/billFiles.ts`, `units/accuracy-runner/runner/model/common.ts`), and the `LabelledBill` shape (`units/bill-analysis/model/checks.ts`).
- Review follow-ups RF1 and RF2 (both answered A, 2026-12-13), recorded in `functional-spec.md` section 13.
- Answers Q1 to Q8, and the decisions applied directly, in `functional-design-questions.md` in this folder, confirmed through the consolidated summary.

## Entity model (source of truth)

Logical types used below: `text`, `whole-number`, `boolean`, `fraction` (0 to 1), `paise` (whole paise, INR), `date` (calendar day), `instant` (UTC), `sha256` (64 hex characters), `list<T>`, and the contracts unit's typed IDs (`TestBillId` `tbl_`, `AccuracyRunId` `arn_`, `PromotionId` `prm_`, `StaffId` `stf_`, `CheckId`, `LineId`). Coverage labels follow the runner's lists in `units/accuracy-runner/runner/model/common.ts`: format and capture quality are fixed lists; State, hospital type and procedure follow the `CoverageLabel` pattern only (at most 64 characters), with no fixed list (BR1.4). `LineId` values here are set by the unit from the bill and line position and carry no session meaning (BR4.7).

```yaml
entities:
  # ======================================================================
  # Part 1: the register
  # ======================================================================
  - name: TestBill
    description: "One bill of the Labelled Test Set: where it came from, its consent, its coverage labels and where it is in its life."
    identifier: "testBillId (TestBillId, tbl_)"
    attributes:
      - { name: testBillId, type: TestBillId, required: true, unique: true }
      - { name: source, type: text, required: true, allowed: [consented, synthetic, beta], constraints: "consented = personal network with written consent; there is no public-post source (BR1.2)" }
      - { name: state, type: text, required: true, allowed: [awaiting-redaction, awaiting-check, in-set, withdrawn], constraints: "awaiting-redaction for beta bills only; synthetic bills start in-set (BR1.5, state machine in functional-spec.md section 4)" }
      - { name: contributorConsentId, type: text, required: false, references: ContributorConsent, constraints: "required for consented and beta bills; absent for synthetic (BR3.1)" }
      - { name: indianState, type: text, required: true, constraints: "coverage label, runner's CoverageLabel pattern, no fixed list (FR16.1, BR1.4)" }
      - { name: hospitalType, type: text, required: true, constraints: "coverage label, CoverageLabel pattern, no fixed list" }
      - { name: procedureType, type: text, required: true, constraints: "coverage label, CoverageLabel pattern, no fixed list" }
      - { name: billType, type: text, required: true, allowed: [itemised, summary, interim, final], constraints: "this unit's own list; register-only, not in the runner's coverage file or C5" }
      - { name: documentFormat, type: text, required: true, allowed: [pdf, photo], constraints: "the runner's BILL_FORMATS; the C5 per-bill format" }
      - { name: captureQuality, type: text, required: true, allowed: [digital, good, poor], constraints: "the runner's CAPTURE_QUALITIES; must fit the format (qualityFitsFormat); good-quality photo is one of them (AC9.4.5)" }
      - { name: hasDischargeSummary, type: boolean, required: true, default: false, constraints: "register-only" }
      - { name: registeredBy, type: StaffId, required: true }
      - { name: registeredAt, type: instant, required: true }
      - { name: redactedBy, type: StaffId, required: false, constraints: "real bills: who blacked out the identifiers (BR2.1)" }
      - { name: identifierCheckedBy, type: StaffId, required: false, constraints: "real bills: a different staff member from redactedBy (BR2.3)" }
      - { name: identifierCheckedAt, type: instant, required: false }
      - { name: withdrawnAt, type: instant, required: false }
    relationships:
      - { to: ContributorConsent, cardinality: "many-to-0..1", direction: "outward" }
      - { to: BillFile, cardinality: "1-to-0..many", direction: "inward" }
      - { to: Label, cardinality: "1-to-0..2", direction: "inward" }
      - { to: Reconciliation, cardinality: "1-to-0..1", direction: "inward" }
      - { to: AnswerKey, cardinality: "1-to-0..1", direction: "inward", constraints: "exactly one for a synthetic bill" }
    constraints:
      - "A bill can be withdrawn from awaiting-redaction, awaiting-check or in-set. A withdrawn bill keeps exactly testBillId, source, state, contributorConsentId, the seven coverage attributes, registeredAt and withdrawnAt; registeredBy, redactedBy, identifierCheckedBy and identifierCheckedAt are cleared, and every file of either kind, label, reconciliation and answer key is deleted (BR6.1)."
      - "A bill whose identifier check finds an identifier is deleted outright, not withdrawn (BR2.3)."
      - "Only an in-set bill can be labelled, reconciled or exported (BR2.4)."

  - name: BillFile
    description: "One page file of a test bill in the test-set store's own encrypted file area: the redacted copy, or a beta original waiting in quarantine."
    identifier: "testBillId + kind + pageNumber"
    attributes:
      - { name: testBillId, type: TestBillId, required: true }
      - { name: kind, type: text, required: true, allowed: [redacted, quarantined-original] }
      - { name: pageNumber, type: whole-number, required: true, min: 1, max: 1000 }
      - { name: fileFormat, type: text, required: true, allowed: [pdf, png, jpeg], constraints: "redacted pages are pdf or png only, the runner's page forms (BR2.1); a quarantined original may also be jpeg" }
      - { name: sha256, type: sha256, required: true }
      - { name: storedAt, type: instant, required: true }
      - { name: deleteBy, type: instant, required: false, constraints: "quarantined originals only: storedAt + 7 days (BR2.6)" }
    relationships:
      - { to: TestBill, cardinality: "many-to-1", direction: "outward" }
    constraints:
      - "A quarantined original is never listed, shown on the labelling screen or exported (BR2.5)."
      - "Synthetic bills have no BillFile: their pages stay on the offline machine (Q4 A)."
      - "File content never enters a log, an error, a cache shared across requests or a prebuilt page."

  - name: ContributorConsent
    description: "The consent behind a real bill. The signed form stays with the founder; the app keeps only what is needed to honour and withdraw it."
    identifier: "contributorConsentId"
    attributes:
      - { name: contributorConsentId, type: text, required: true, unique: true }
      - { name: consentKind, type: text, required: true, allowed: [personal-network-written, beta] }
      - { name: referenceCode, type: text, required: true, unique: true, constraints: "short code written on the signed form, 6 to 16 letters and digits; the beta kind gets a generated 10-character code, shown once to the contributor on the beta confirmation (BR3.2, BR3.3)" }
      - { name: givenOn, type: date, required: true }
      - { name: collectedBy, type: StaffId, required: true }
      - { name: withdrawnAt, type: instant, required: false }
    relationships:
      - { to: TestBill, cardinality: "1-to-0..many", direction: "inward", constraints: "a beta consent covers exactly one bill and is deleted with it (BR2.3, BR2.6); a written consent may be left with no bill after an identifier-found deletion, and backs the bill when it is added again" }
    constraints:
      - "No name, phone, address, signature or scan of the form is stored (BR3.1)."
      - "A withdrawn consent (withdrawnAt set) cannot back a new bill (BR6.6)."
      - "A beta consent keeps no session ID and no BetaConsentId (BR3.3)."

  - name: AnswerKey
    description: "The link between a synthetic bill and its planted answer key, which stays on the offline machine."
    identifier: "testBillId"
    attributes:
      - { name: testBillId, type: TestBillId, required: true, unique: true }
      - { name: fingerprint, type: sha256, required: true, constraints: "SHA-256 of the generator's answer-key file" }
      - { name: generatorVersion, type: text, required: true }
    relationships:
      - { to: TestBill, cardinality: "1-to-1", direction: "outward" }

  # ======================================================================
  # Part 2: labelling
  # ======================================================================
  - name: Label
    description: "One labeller's labels of one real bill, entered without seeing the other labeller's labels or any AI output."
    identifier: "labelId"
    attributes:
      - { name: labelId, type: text, required: true, unique: true }
      - { name: testBillId, type: TestBillId, required: true }
      - { name: labeller, type: StaffId, required: true }
      - { name: labelledBill, type: LabelledBill, required: true, constraints: "the true bill in bill-analysis's strict LabelledBill shape (case, billDocuments with lines, paymentReceipts, clinicalSummary, packageTerms, implantEvidence), as carried by contracts RunChecksOnLabelledInput; it is what the runner's checks read (BR4.6)" }
      - { name: pageLines, type: "list<PageLines>", required: true, min: 1, max: 1000, constraints: "one per redacted page; what the runner's answer key scores line reading against (BR4.6)" }
      - { name: issueLabels, type: "list<IssueLabel>", required: true, max: 64, constraints: "one per check (BR4.6)" }
      - { name: submittedAt, type: instant, required: true }
      - { name: frozen, type: boolean, required: true, default: false, constraints: "true once both labels exist (BR4.5)" }
    relationships:
      - { to: TestBill, cardinality: "many-to-1", direction: "outward" }
      - { to: StaffAccount, cardinality: "many-to-1", direction: "outward", constraints: "owned by rules-access; by ID only" }
    constraints:
      - "At most two labels per bill, from two different staff accounts (BR4.2)."

  - name: PageLines
    description: "Value object: the lines of one redacted page, in order, as written on the page."
    kind: value-object
    attributes:
      - { name: pageNumber, type: whole-number, required: true, min: 1, max: 1000 }
      - { name: lines, type: "list<PageLine>", required: true, max: 2000 }

  - name: PageLine
    description: "Value object: one line of a page as written, for scoring line reading. Its position is its page number and its place in the list (line number from 1)."
    kind: value-object
    attributes:
      - { name: lineId, type: LineId, required: true, constraints: "set by the unit from testBillId, page and line number, never typed (BR4.7)" }
      - { name: cells, type: "list<{field: text, text: text}>", required: true, max: 64, constraints: "the runner's Cell form: field name and the text as written" }
      - { name: features, type: "list<text>", required: true, max: 16, constraints: "the runner's FEATURES tags, for example Indian digit grouping or a handwritten note (AC9.4.6)" }

  - name: IssueLabel
    description: "Value object: one check whose issue is present on the bill, with the lines it is on (none for a whole-bill issue). Submitted by line position; stored with the unit-set line IDs."
    kind: value-object
    attributes:
      - { name: checkId, type: CheckId, required: true }
      - { name: lineIds, type: "list<LineId>", required: true, max: 20000 }

  - name: Reconciliation
    description: "How the two labels of a real bill were made into one, with a reason for each difference."
    identifier: "reconciliationId"
    attributes:
      - { name: reconciliationId, type: text, required: true, unique: true }
      - { name: testBillId, type: TestBillId, required: true, unique: true }
      - { name: settlements, type: "list<Settlement>", required: true, constraints: "one per difference worked out by the unit; an empty list when the labels agree (BR5.2)" }
      - { name: reconciledBy, type: StaffId, required: true }
      - { name: reconciledAt, type: instant, required: true }
    relationships:
      - { to: TestBill, cardinality: "0..1-to-1", direction: "outward" }

  - name: Settlement
    description: "Value object: the settling of one difference between the two labels."
    kind: value-object
    attributes:
      - { name: differenceKey, type: text, required: true, constraints: "the page line and cell field, the labelled-bill path, or the check ID, as worked out (BR5.1)" }
      - { name: resolution, type: text, required: true, allowed: [first-label, second-label, new-value] }
      - { name: value, type: text, required: false, constraints: "required for new-value" }
      - { name: reason, type: text, required: true, min: 1, max: 2000 }
      - { name: publicSourceRef, type: text, required: false, max: 500 }

  # ======================================================================
  # Part 3: accuracy runs, promotion and the dashboard
  # ======================================================================
  - name: AccuracyRun
    description: "One imported accuracy-runner result: IDs and scores only, never bill content."
    identifier: "accuracyRunId (AccuracyRunId, arn_)"
    attributes:
      - { name: accuracyRunId, type: AccuracyRunId, required: true, unique: true }
      - { name: runId, type: text, required: true, unique: true, constraints: "the result file's runId (BR7.3)" }
      - { name: fileSha256, type: sha256, required: true }
      - { name: ranAt, type: instant, required: true }
      - { name: readerName, type: text, required: true }
      - { name: readerVersion, type: text, required: true }
      - { name: promptOrModelVersion, type: text, required: true }
      - { name: ruleLibraryVersion, type: text, required: true }
      - { name: referenceDataVersions, type: "map<text,text>", required: true }
      - { name: serviceApproved, type: boolean, required: true }
      - { name: perBill, type: "list<{testBillId, lineAccuracy: fraction, format}>", required: true }
      - { name: lineAccuracyPdf, type: fraction, required: true }
      - { name: lineAccuracyPhoto, type: fraction, required: true }
      - { name: perCheck, type: "list<{checkId, billsWithError, billsWithout, precision: fraction, missedIssueRate: fraction}>", required: true }
      - { name: coverage, type: "counts by State, hospital type, procedure, format and capture quality", required: true }
      - { name: importedBy, type: StaffId, required: true }
      - { name: importedAt, type: instant, required: true }
    constraints:
      - "Kept as score history for the life of the set; holds nothing to delete on withdrawal (ADR-009)."

  - name: PromotionRecord
    description: "The record that a check passed its test-set gate and was set live, or failed to be."
    identifier: "promotionId (PromotionId, prm_)"
    attributes:
      - { name: promotionId, type: PromotionId, required: true, unique: true }
      - { name: checkId, type: CheckId, required: true }
      - { name: accuracyRunId, type: AccuracyRunId, required: true, references: AccuracyRun }
      - { name: ruleLibraryVersion, type: text, required: true, constraints: "the version in force when promoted, from promotionBasis (BR8.2, BR8.11); may be later than the run's own version when only promotions were published in between" }
      - { name: realBillsInRun, type: whole-number, required: true, min: 1, constraints: "the run's bills with source consented or beta (BR8.10)" }
      - { name: checkClass, type: text, required: true, allowed: [likely-error, worth-asking, no-class] }
      - { name: target, type: fraction, required: true, allowed: [0.90, 0.75] }
      - { name: billsWithError, type: whole-number, required: true, min: 10 }
      - { name: billsWithout, type: whole-number, required: true, min: 30 }
      - { name: measuredPrecision, type: fraction, required: true }
      - { name: state, type: text, required: true, allowed: [pending, applied, failed] }
      - { name: failureCode, type: text, required: false, constraints: "the rules-access error code when refused, or 'not-applied' when settled as failed (BR8.12)" }
      - { name: promotedBy, type: StaffId, required: true }
      - { name: requestedAt, type: instant, required: true }
      - { name: settledAt, type: instant, required: false }
    relationships:
      - { to: AccuracyRun, cardinality: "many-to-1", direction: "outward" }
      - { to: CheckDefinition, cardinality: "many-to-1", direction: "outward", constraints: "owned by rules-access; by ID only" }
    constraints:
      - "Written only when the gate passes; a refused attempt writes no record (BR8.6)."
      - "Insert-only apart from its one state change from pending (BR8.7)."

  # ======================================================================
  # Part 4: withdrawal, residency and exports
  # ======================================================================
  - name: WithdrawalRecord
    description: "Each step of removing one bill from the set."
    identifier: "withdrawalId"
    attributes:
      - { name: withdrawalId, type: text, required: true, unique: true }
      - { name: testBillId, type: TestBillId, required: true }
      - { name: requestedBy, type: text, required: true, allowed: [contributor, staff] }
      - { name: consentReferenceCode, type: text, required: false, constraints: "the code the contributor gave, for contributor requests (BR6.6)" }
      - { name: processedBy, type: StaffId, required: true }
      - { name: requestedAt, type: instant, required: true }
      - { name: contentDeletedAt, type: instant, required: false }
      - { name: cachesClearedAt, type: instant, required: false }
      - { name: backupsExpireBy, type: instant, required: true, constraints: "requestedAt + 30 days (BR6.3)" }
      - { name: completedAt, type: instant, required: false }
    relationships:
      - { to: TestBill, cardinality: "0..1-to-1", direction: "outward" }

  - name: ResidencyDecision
    description: "The founder's recorded decision on data residency, without which no real bill is accepted."
    identifier: "decisionId"
    attributes:
      - { name: decisionId, type: text, required: true, unique: true }
      - { name: decidedOn, type: date, required: true }
      - { name: summary, type: text, required: true, min: 1, max: 500 }
      - { name: whereRecorded, type: text, required: true, min: 1, max: 500 }
      - { name: recordedBy, type: StaffId, required: true }
      - { name: recordedAt, type: instant, required: true }
      - { name: withdrawnBy, type: StaffId, required: false }
      - { name: withdrawnAt, type: instant, required: false }
    constraints:
      - "At most one decision in force (not withdrawn) at a time (BR10.1)."

  - name: AccuracyExport
    description: "One export of real in-set bills in the real-bill export format (functional-spec.md section 7), for an accuracy run on the offline machine."
    identifier: "exportId"
    attributes:
      - { name: exportId, type: text, required: true, unique: true }
      - { name: testBillIds, type: "list<TestBillId>", required: true, min: 1 }
      - { name: sha256, type: sha256, required: true }
      - { name: exportedBy, type: StaffId, required: true }
      - { name: exportedAt, type: instant, required: true }
    constraints:
      - "Keeps IDs and the file fingerprint only, never the exported content."
```

## Summary

| Entity | What it is | Kept for |
|---|---|---|
| TestBill | One bill in the set: source, consent, coverage labels, state | Life of the set; a withdrawn bill keeps ID, source, state, consent link, coverage labels and two dates only (BR6.1) |
| BillFile | A redacted page, or a beta original in quarantine | Redacted: until withdrawal. Quarantined: until redacted, at most 7 days |
| ContributorConsent | Consent kind, date, collector and reference code; no contact details | Life of the set |
| AnswerKey | A synthetic bill's answer-key fingerprint | Until the bill is withdrawn |
| Label, PageLines, PageLine, IssueLabel | One labeller's blind labels of a real bill: the true bill, the page lines as written, the issues | Until withdrawal |
| Reconciliation, Settlement | How the two labels became one, with reasons | Until withdrawal |
| AccuracyRun | An imported result file: IDs and scores only | Life of the set |
| PromotionRecord | A passed gate and whether the check was set live | Life of the set |
| WithdrawalRecord | Each step of a withdrawal, with the 30-day backup expiry | Life of the set |
| ResidencyDecision | The founder's residency decision that lets real bills in | Life of the set |
| AccuracyExport | IDs and fingerprint of an export for the offline runner | Life of the set |

The dashboard and the coverage report are views over these entities and the ratings from feedback-insights; they store nothing of their own.

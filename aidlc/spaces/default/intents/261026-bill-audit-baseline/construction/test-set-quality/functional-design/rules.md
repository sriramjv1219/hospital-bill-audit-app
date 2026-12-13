# Business Rules — test-set-quality (U10)

These rules govern the data in `entities.md`. They add to the contracts unit's rules (`construction/contracts/functional-design/rules.md`), which test-set-quality keeps in full: every operation returns a `Result`, inputs are checked by strict schemas, money is whole paise, IDs are typed, and no bill content enters a log, an error or an alert.

## Sources

- Unit definition: `inception/units-generation/unit-of-work.md`, U10; ADR-006, ADR-009 and ADR-014 in `inception/domain-design/decisions.md`.
- Stories: `inception/user-stories/stories.md` (US9.1, US9.2, US9.3, US9.5, US10.1, US10.3) and `inception/units-generation/unit-of-work-story-map.md`.
- C2 internal routes, C5 result file, C6 `BetaHandoverSink`, C12 `groupedRatings` (CN-28), C13 `setCheckLive`, `authorize` and step-up (CN-13, CN-16), CN-17 `checkClasses`, C14: `inception/contract-design/contract-summary.md`.
- Requirements FR2.11, FR15.1, FR15.2, FR15.4, FR16.1 to FR16.13, NFR4, NFR7, NFR16: `inception/requirements-analysis/requirements.md`.
- The runner's test-set folder format: `units/accuracy-runner/shared/manifest.ts` and `units/accuracy-runner/runner/model/billFiles.ts`; its coverage lists in `units/accuracy-runner/runner/model/common.ts`.
- The labelled-bill shape: `LabelledBill` in `units/bill-analysis/model/checks.ts`, carried by `RunChecksOnLabelledInput` in `contracts/server/schemas/operations.ts`.
- How rules-access publishes: change kinds (`edit`, `state-switch`, `promotion`, `import`, `declaration-sync`) in `units/rules-access/model/library.ts`; `setCheckLive` in `units/rules-access/changes/promotion.ts`, which publishes a new library version on every promotion and refuses a reused promotion ID.
- Answers Q1 to Q8, and the decisions applied directly, in `functional-design-questions.md` in this folder.
- Review follow-ups after the first design check, both answered A by the founder on 2026-12-13 (recorded in the audit log and in `functional-spec.md` section 13): RF1, a run stays valid while only go-live changes were published after it; RF2, a promotion needs real bills in the run.

## Rules (source of truth)

```yaml
rules:
  # ---------- BR1 Register and sources ----------
  - id: BR1.1
    statement: "Every test bill records its source and, for a real bill, its consent."
    category: validation
    appliesTo: "TestBill.source, TestBill.contributorConsentId; registerTestBill"
    trigger: "a bill is registered"
    logic: "IF source is consented or beta AND no ContributorConsent of the matching kind is given THEN refuse with VALIDATION_FAILED. IF source is synthetic AND a consent is given THEN refuse."
    violation: "Nothing is stored."
    source: "AC9.1.1; FR16.2, FR16.11"
  - id: BR1.2
    statement: "There is no public-post source. A bill from a public post without the patient's consent cannot be registered."
    category: policy
    appliesTo: "TestBill.source"
    trigger: "a bill is registered"
    logic: "The only sources are consented (personal network, written consent), synthetic and beta. IF any other source is sent THEN refuse with VALIDATION_FAILED. A public-post bill can enter only as consented, with the patient's own written consent and reference code."
    violation: "Refused; a test sends source public-post and is refused."
    source: "AC9.1.1; FR16.3"
  - id: BR1.3
    statement: "A real bill (consented or beta) is refused while no residency decision is in force."
    category: policy
    appliesTo: "registerTestBill, acceptBetaOriginal, uploadRedactedFile"
    trigger: "a real bill or file arrives"
    logic: "IF no ResidencyDecision is in force THEN refuse with REAL_BILLS_NOT_ALLOWED (new code, 409) and store nothing."
    violation: "Refused; for a beta original the refusal makes document-intake delete the original (R-03)."
    source: "AC9.1.6; Q7 A"
  - id: BR1.4
    statement: "Coverage labels are required. Format and capture quality come from the runner's fixed lists and must fit each other; State, hospital type and procedure follow the runner's label pattern; bill type has this unit's own fixed list."
    category: validation
    appliesTo: "TestBill coverage attributes"
    trigger: "a bill is registered or its labels corrected"
    logic: "documentFormat must be on the runner's BILL_FORMATS (pdf, photo) and captureQuality on its CAPTURE_QUALITIES (digital, good, poor), with qualityFitsFormat true. indianState, hospitalType and procedureType must match the runner's CoverageLabel pattern (no fixed list exists for them). billType must be itemised, summary, interim or final. IF any check fails THEN refuse with VALIDATION_FAILED naming the field. billType and hasDischargeSummary are register-only: they appear in the coverage report but in neither the runner's coverage file nor C5's coverage."
    violation: "Nothing is stored."
    source: "FR16.1, FR16.10; runner coverage file and lists"
  - id: BR1.5
    statement: "Synthetic bills are registered in bulk from the generator's manifest and coverage files, with a fingerprint of each answer key, and start in the set."
    category: constraint
    appliesTo: "registerSyntheticSet; TestBill, AnswerKey"
    trigger: "ops registers a synthetic set"
    logic: "Read the manifest (schema version 1, synthetic notice) and, per bill, its coverage labels, answer-key fingerprint and generator version. IF any part fails its strict schema, OR a bill ID is already registered, THEN refuse the whole set naming the first failing item. ELSE register every bill as synthetic and in-set, each with its AnswerKey. No page, line or answer-key content is accepted."
    violation: "All or nothing; nothing is stored on refusal."
    source: "AC9.1.3; FR16.6; Q4 A"
  - id: BR1.6
    statement: "Each synthetic bill links to exactly one answer key."
    category: constraint
    appliesTo: "AnswerKey"
    trigger: "registration and every read of a synthetic bill"
    logic: "IF a synthetic bill has no AnswerKey THEN it is not in-set and cannot appear in a run import."
    violation: "Registration without a fingerprint is refused (BR1.5)."
    source: "AC9.1.3; FR16.6"

  # ---------- BR2 Redaction, quarantine and the identifier check ----------
  - id: BR2.1
    statement: "Redaction is done by a person. A consented bill is uploaded already blacked out, and the uploader is recorded as the redactor."
    category: policy
    appliesTo: "uploadRedactedFile; TestBill.redactedBy"
    trigger: "a consented bill's pages are uploaded"
    logic: "The unit never sends a real bill to the bill-reading service or any other service to find identifiers. The uploaded pages are stored as BillFile kind redacted, and must be PDF or PNG (the runner's page forms; IF not THEN VALIDATION_FAILED); the bill goes to awaiting-check with redactedBy = the uploader."
    violation: "There is no automatic-redaction path to call; a test asserts no reader is wired into this unit."
    source: "AC9.1.2; FR16.4, FR16.13; Q2 A"
  - id: BR2.2
    statement: "A closed-beta original arrives in a sealed quarantine and the bill waits as awaiting-redaction."
    category: policy
    appliesTo: "acceptBetaOriginal; BillFile kind quarantined-original"
    trigger: "document-intake calls the BetaHandoverSink"
    logic: "IF the beta setting is off THEN refuse with BETA_OFF. ELSE apply BR1.3, then store the file as quarantined-original with deleteBy = now + 7 days, create a beta ContributorConsent with a generated reference code and a TestBill in awaiting-redaction, and answer its testBillId."
    violation: "Any refusal answers an error; document-intake then deletes the original and raises an alert (R-03)."
    source: "AC9.5.2; FR2.11; ADR-014; Q2 A"
  - id: BR2.3
    statement: "Every redacted real bill is checked for a visible identifier by a different staff member before it enters the set."
    category: authorization
    appliesTo: "confirmIdentifierCheck; TestBill.identifierCheckedBy"
    trigger: "a staff member confirms or rejects the check"
    logic: "IF the bill is not awaiting-check THEN refuse. IF the checker is the bill's redactedBy THEN refuse with SAME_PERSON (new code, 409). IF the checker confirms no visible identifier THEN set identifierCheckedBy and identifierCheckedAt and move the bill to in-set. IF the checker finds an identifier THEN, in one step, delete the bill's redacted pages and the bill itself with the reason 'identifier found'. A beta bill's quarantined original was already deleted when the redacted copy was saved (BR2.6), so it cannot be redacted again; its beta consent covers only that bill and is deleted with it. A consented bill's consent is kept, so the bill can be added again under the same consent."
    violation: "A bill never enters the set on one person's say-so."
    source: "AC9.1.2, AC9.5.2; FR16.4; Q2 A"
  - id: BR2.4
    statement: "Only an in-set bill can be listed with its pages, labelled, reconciled, exported or named in a run."
    category: constraint
    appliesTo: "every read or action on a TestBill"
    trigger: "any operation names a bill"
    logic: "IF the bill is awaiting-redaction, awaiting-check or withdrawn THEN the labelling, reconciliation, export and page-viewing operations answer NOT_FOUND for it, and listings show it with its state only."
    violation: "Refused."
    source: "AC9.1.2, AC9.5.2"
  - id: BR2.5
    statement: "A quarantined original is never listed, shown on the labelling screen, labelled or exported. Only ops can open it, to redact it."
    category: authorization
    appliesTo: "BillFile kind quarantined-original"
    trigger: "any read of a quarantined file"
    logic: "IF the caller is not ops, OR the operation is not the redaction view, THEN answer NOT_FOUND. Each opening is logged (BR11.1)."
    violation: "Refused and logged as role-denied when the role is wrong."
    source: "AC9.5.2; ADR-014; Q2 A"
  - id: BR2.6
    statement: "An unredacted beta original is deleted when its redacted copy is saved, or 7 days after arrival if nobody redacts it."
    category: policy
    appliesTo: "BillFile kind quarantined-original; quarantineSweep job"
    trigger: "a redacted copy is saved; the sweep job runs"
    logic: "On saving the redacted copy: delete every quarantined-original page of the bill in the same step and move it to awaiting-check. The sweep job (hourly) deletes every quarantined-original page whose deleteBy has passed and deletes its TestBill and beta consent. A failed sweep raises an alert."
    violation: "An unredacted original never outlives 7 days plus one sweep interval; a test with an injected clock checks both paths."
    source: "AC9.5.2; Q2 A"
  - id: BR2.7
    statement: "The beta hand-over works only while the beta setting is on. After launch it is off, and the sink refuses."
    category: policy
    appliesTo: "BetaHandoverSink; the beta setting"
    trigger: "acceptBetaOriginal is called"
    logic: "IF the beta setting is off THEN refuse with BETA_OFF and store nothing. The launch profile refuses to start with the beta setting on."
    violation: "With the setting off, every upload path deletes the original (document-intake)."
    source: "AC9.5.3; FR2.11; ADR-014"

  # ---------- BR3 Consent ----------
  - id: BR3.1
    statement: "A consent record holds the consent kind, the date given, who collected it and a reference code, and never the contributor's name, phone, address, signature or a scan of the form."
    category: policy
    appliesTo: "ContributorConsent"
    trigger: "a consent is recorded"
    logic: "The schema has no field for contact details or files. IF any other field is sent THEN refuse with VALIDATION_FAILED."
    violation: "Refused; nothing is stored."
    source: "AC9.1.1; FR16.2; Q3 A"
  - id: BR3.2
    statement: "A reference code is 6 to 16 letters and digits and unique in the set."
    category: validation
    appliesTo: "ContributorConsent.referenceCode"
    trigger: "a consent is recorded"
    logic: "IF the code does not match, OR it is already used, THEN refuse with VALIDATION_FAILED. One consent may cover several bills of the same contributor."
    violation: "Refused."
    source: "Q3 A"
  - id: BR3.3
    statement: "A beta consent keeps no session ID and no beta consent ID. Its generated reference code is answered to document-intake and shown once to the contributor, so they can ask for withdrawal later."
    category: constraint
    appliesTo: "acceptBetaOriginal"
    trigger: "a beta original is accepted"
    logic: "The betaConsentId passed by document-intake is checked to be present and then discarded; the stored consent gets its own generated reference code of 10 letters and digits. The sink's answer carries the testBillId and the referenceCode; family-ui shows the code on the beta confirmation with the words to keep it for withdrawal (C6 additive change; family-ui U8). The code is never logged (BR11.4)."
    violation: "A test asserts no session-scoped ID is stored in the test-set store and that the sink answers the code."
    source: "C6 (BetaConsentId session-scoped); ADR-014; FR16.9; review R-05"

  # ---------- BR4 Labelling ----------
  - id: BR4.1
    statement: "Only an in-set real bill can be labelled. Synthetic bills use their answer key."
    category: validation
    appliesTo: "submitLabels"
    trigger: "labels are submitted"
    logic: "IF the bill is synthetic THEN refuse with VALIDATION_FAILED. IF the bill is not in-set THEN answer NOT_FOUND (BR2.4)."
    violation: "Refused."
    source: "FR16.5, FR16.6"
  - id: BR4.2
    statement: "Each real bill gets at most two labels, from two different staff accounts."
    category: constraint
    appliesTo: "Label.labeller"
    trigger: "labels are submitted"
    logic: "IF the bill already has a label from another account AND a label from a third account arrives THEN refuse with LABELS_COMPLETE (new code, 409). A second submission from the same account replaces that account's label (BR4.5)."
    violation: "Refused."
    source: "AC9.2.1; FR16.5"
  - id: BR4.3
    statement: "A labeller never sees the other labeller's labels until both have submitted."
    category: authorization
    appliesTo: "submitLabels, readLabels, the labelling screen"
    trigger: "any read of labels"
    logic: "submitLabels answers nothing about the other label. readLabels answers only the caller's own label while one label is missing; it answers both only once both exist. Whether the other person has submitted is shown as a yes or no only."
    violation: "A test with two accounts asserts the other label never appears in any answer before both are in."
    source: "AC9.2.1; FR16.7"
  - id: BR4.4
    statement: "Nothing in a label is pre-filled from the AI being tested."
    category: policy
    appliesTo: "submitLabels, the labelling screen's data"
    trigger: "the labelling screen opens or labels are submitted"
    logic: "The labelling data the unit answers holds the redacted pages and the bill's coverage labels only. The unit has no reader, check engine or report wired, and holds no reading output to offer. Every value in a label is typed by the labeller."
    violation: "A test asserts the labelling answer has no fields other than pages, coverage labels and the caller's own label."
    source: "AC9.2.2; FR16.7"
  - id: BR4.5
    statement: "A labeller can change their own label until the other labeller has submitted. Once both exist, both are frozen."
    category: constraint
    appliesTo: "Label.frozen"
    trigger: "labels are submitted"
    logic: "IF both labels exist THEN set frozen on both and refuse any further submission with LABELS_COMPLETE. Only the reconciliation can settle a difference."
    violation: "Refused."
    source: "AC9.2.1"
  - id: BR4.6
    statement: "A label holds the true bill in the labelled-bill shape the runner's checks read, the page lines as written for scoring line reading, and one issue label per check."
    category: validation
    appliesTo: "Label.labelledBill, Label.pageLines, Label.issueLabels"
    trigger: "labels are submitted"
    logic: "labelledBill must pass the strict LabelledBill schema (case, billDocuments with their lines, paymentReceipts, clinicalSummary, packageTerms, implantEvidence) with testBillId equal to the bill's. pageLines lists, per redacted page, its lines in order, each with its cells (field and text as written) and feature tags from the runner's FEATURES. Every billDocuments line carries a position (page number, line number) that exists in pageLines, and the unit sets its lineId (BR4.7). Issue labels name lines by position. IF any of this fails, OR an amount is not whole paise, OR two issue labels name the same check, OR a check ID is not declared, THEN refuse with VALIDATION_FAILED naming the path."
    violation: "Refused; nothing is stored."
    source: "AC9.2.1; runner labelled-bill and answer-key files; review R-03"
  - id: BR4.7
    statement: "Line IDs in a label are set by the unit from the bill and the line's position, so the same line gets the same ID in both labels and in the export."
    category: constraint
    appliesTo: "Label.labelledBill lines, Label.issueLabels"
    trigger: "labels are stored"
    logic: "lineId = the contracts LineId form of a fixed derivation from testBillId, page number and line number. Labellers never type an ID. These IDs are not linked to any family session; the LineId kind's session-scoped flag governs product data only, and nothing here is deleted with a session."
    violation: "A test asserts two labellers' lines at the same position share an ID and that no session ID is stored."
    source: "Review R-08; contracts ID kinds"

  # ---------- BR5 Reconciliation ----------
  - id: BR5.1
    statement: "The unit works out the differences between the two labels, line by line and issue by issue."
    category: calculation
    appliesTo: "Reconciliation; readDifferences"
    trigger: "both labels exist"
    logic: "Lines are matched by position (page and line number, hence by lineId, BR4.7). A difference is: a cell of a matched page line that differs; a page line in one label only; any field of the labelled bill that differs, keyed by its path (for example billDocuments[0].lines[3].ratePaise or case.admissionDate); or a check present in one label's issues only or with different lines. Text is compared after the runner's normalisation (case, spacing, punctuation)."
    violation: "Not applicable (a calculation)."
    source: "AC9.2.1; FR16.5"
  - id: BR5.2
    statement: "A reconciliation settles every difference with a resolution and a reason, and may name a public source."
    category: validation
    appliesTo: "reconcile"
    trigger: "a reconciliation is submitted"
    logic: "IF a difference worked out by BR5.1 has no settlement, OR a settlement names a difference that does not exist, OR a reason is empty, OR a new-value settlement has no value, THEN refuse with VALIDATION_FAILED listing the unsettled differences."
    violation: "Refused; nothing is stored."
    source: "AC9.2.1; FR16.5"
  - id: BR5.3
    statement: "A bill can be reconciled only once both labels exist, by either labeller, and only once."
    category: authorization
    appliesTo: "reconcile"
    trigger: "a reconciliation is submitted"
    logic: "IF fewer than two labels exist THEN refuse with LABELS_INCOMPLETE (new code, 409). IF the caller is not one of the two labellers THEN refuse with ROLE_DENIED. IF a reconciliation exists THEN refuse with ALREADY_RECONCILED (new code, 409)."
    violation: "Refused."
    source: "AC9.2.1"

  # ---------- BR6 Withdrawal ----------
  - id: BR6.1
    statement: "A bill can be withdrawn from any state but withdrawn. Withdrawal deletes all its files (redacted pages and any quarantined original), labels, reconciliation and answer-key link, and keeps a fixed short list of attributes."
    category: policy
    appliesTo: "withdraw; TestBill, BillFile, Label, Reconciliation, AnswerKey"
    trigger: "ops processes a withdrawal"
    logic: "IF the bill is awaiting-redaction, awaiting-check or in-set THEN, in one step: delete every BillFile of either kind, every Label, the Reconciliation and the AnswerKey of the bill; clear registeredBy, redactedBy, identifierCheckedBy and identifierCheckedAt; set the bill to withdrawn with withdrawnAt; record contentDeletedAt. The bill keeps exactly testBillId, source, state, contributorConsentId (so the rest of that consent's bills can still be found), its coverage labels (indianState, hospitalType, procedureType, billType, documentFormat, captureQuality, hasDischargeSummary), registeredAt and withdrawnAt. IF the bill is already withdrawn THEN answer the existing withdrawal. IF the step fails THEN nothing is deleted and the withdrawal stays open for retry."
    violation: "A test asserts no file, label or reconciliation of the bill remains in the store."
    source: "AC9.3.1; FR16.9; ADR-009"
  - id: BR6.2
    statement: "Withdrawal clears every cache that could hold the bill."
    category: policy
    appliesTo: "withdraw"
    trigger: "after content is deleted"
    logic: "Clear the store's page cache and any rendered-page cache for the bill, then record cachesClearedAt. Test-set pages are never put in a shared cache or a prebuilt page in the first place."
    violation: "IF clearing fails THEN the withdrawal stays incomplete, an alert is raised and the clear is retried."
    source: "AC9.3.1; ADR-009"
  - id: BR6.3
    statement: "Backups that may still hold the bill expire within 30 days, and a withdrawn bill is never restored."
    category: policy
    appliesTo: "WithdrawalRecord.backupsExpireBy; restore procedure"
    trigger: "a withdrawal is recorded; any restore"
    logic: "backupsExpireBy = requestedAt + 30 days. A restore reads the withdrawal records first and deletes every restored item of a withdrawn bill before the store is used."
    violation: "The restore check is part of the runbook and its test (Infrastructure Design)."
    source: "AC9.3.1; ADR-009"
  - id: BR6.4
    statement: "A withdrawal is recorded in the access log with who did it and when."
    category: policy
    appliesTo: "withdraw"
    trigger: "a withdrawal is processed"
    logic: "authorize writes the entry (action write, target type withdrawal, target the bill ID) before any deletion; IF the entry cannot be written THEN nothing is deleted."
    violation: "Refused with STORE_UNAVAILABLE."
    source: "AC9.3.4; FR15.2"
  - id: BR6.5
    statement: "A withdrawn bill is in no export and no later run."
    category: constraint
    appliesTo: "exportForRun, importAccuracyRun"
    trigger: "an export is made; a run is imported"
    logic: "Exports take in-set bills only (BR2.4). An import naming a bill withdrawn before the run's ranAt is refused (BR7.2)."
    violation: "Refused."
    source: "AC9.3.2; FR16.9"
  - id: BR6.6
    statement: "A contributor's request is matched by their reference code: the one on the signed form for a consented bill, or the code shown on the beta confirmation for a beta bill (BR3.3). It may cover one bill or all bills of that consent."
    category: validation
    appliesTo: "withdraw; WithdrawalRecord.consentReferenceCode"
    trigger: "ops enters a contributor's request"
    logic: "IF the reference code matches no consent THEN answer NOT_FOUND. 'All bills' withdraws every bill of the consent that is not yet withdrawn, whatever its state (BR6.1), and sets the consent's withdrawnAt; a withdrawn consent cannot back a new bill. A synthetic bill is removed with requestedBy staff and no code."
    violation: "Refused."
    source: "FR16.9; Q3 A"
  - id: BR6.7
    statement: "A promotion record whose run used a withdrawn bill keeps its counts and shows how many of its bills have since been withdrawn."
    category: calculation
    appliesTo: "readPromotion, the promotion view"
    trigger: "a promotion record is viewed"
    logic: "withdrawnSince = the number of the run's perBill IDs whose bill is now withdrawn. The record's own counts and precision are never changed."
    violation: "Not applicable (a view)."
    source: "AC9.3.3"

  # ---------- BR7 Importing accuracy runs ----------
  - id: BR7.1
    statement: "A result file is read version first and strictly: an unknown version or any unlisted field refuses the import."
    category: validation
    appliesTo: "importAccuracyRun"
    trigger: "ops imports a result file"
    logic: "Read schemaVersion first; IF unknown THEN SCHEMA_VERSION_UNKNOWN. Check the file against AccuracyRunResult version 1; IF any unlisted field THEN UNLISTED_FIELD; IF any other check fails THEN VALIDATION_FAILED naming the path. The file is never echoed."
    violation: "Refused with 422; nothing is stored."
    source: "D-CD7; C5; C14"
  - id: BR7.2
    statement: "Every bill a run names must be registered and not withdrawn before the run's date."
    category: validation
    appliesTo: "importAccuracyRun"
    trigger: "after BR7.1 passes"
    logic: "IF any perBill testBillId is not registered, OR its bill was withdrawn before ranAt, THEN refuse with RUN_BILLS_INVALID (new code, 422) listing up to 100 such IDs."
    violation: "Refused; nothing is stored."
    source: "AC9.3.2; Q4 A"
  - id: BR7.3
    statement: "A run is imported once."
    category: constraint
    appliesTo: "AccuracyRun.runId"
    trigger: "after BR7.2 passes"
    logic: "IF a run with the same runId exists THEN refuse with ALREADY_IMPORTED (new code, 409)."
    violation: "Refused."
    source: "Applied directly"
  - id: BR7.4
    statement: "A run that names a real bill must have been read on an approved service."
    category: policy
    appliesTo: "importAccuracyRun"
    trigger: "after BR7.2 passes"
    logic: "IF any perBill bill is consented or beta AND serviceApproved is false THEN refuse with SERVICE_NOT_APPROVED (new code, 422)."
    violation: "Refused."
    source: "FR16.13; AC9.4.7 (runner side)"
  - id: BR7.5
    statement: "An imported run keeps IDs and scores only, with the file's fingerprint and who imported it."
    category: constraint
    appliesTo: "AccuracyRun"
    trigger: "a run is stored"
    logic: "Store exactly the C5 fields plus fileSha256, importedBy and importedAt."
    violation: "Not applicable."
    source: "ADR-009; C5"

  # ---------- BR8 Promotion ----------
  - id: BR8.1
    statement: "Only ops can promote, from the promotion route, with a recent second factor."
    category: authorization
    appliesTo: "promote"
    trigger: "a promotion is requested"
    logic: "authorize with role ops; IF the staff session's second factor is not recent THEN STEP_UP_REQUIRED. No other operation or route can set a check live (rules-access refuses live elsewhere with PROMOTION_REQUIRED)."
    violation: "Refused; logged as role-denied when the role is wrong."
    source: "AC10.1.5; FR15.1; CN-16"
  - id: BR8.2
    statement: "The run must measure the library as it now stands: every library version published after the run's version holds only promotion changes. The run must also be the newest imported run that meets this."
    category: validation
    appliesTo: "promote"
    trigger: "a promotion is requested"
    logic: "Call rules-access promotionBasis(checkId, sinceVersion = the run's ruleLibraryVersion) (BR8.11). IF changedSinceRun is true (some version after the run's holds a change of kind edit, state-switch, import or declaration-sync) THEN shortfall 'library-changed-since-run'. IF another imported run with a later ranAt also has changedSinceRun false THEN shortfall 'newer-run-exists'. Because setCheckLive publishes a version holding only a promotion change, promoting one check never invalidates the run for the other checks it measured."
    violation: "Refused PROMOTION_GATE_FAILED; no record."
    source: "Q5 A as refined by RF1 A (review R-01); FR16.12"
  - id: BR8.3
    statement: "The check must have been measured on at least 10 bills with its error and 30 without."
    category: validation
    appliesTo: "promote"
    trigger: "a promotion is requested"
    logic: "Take the run's perCheck entry for the check. IF there is none THEN refuse with shortfall 'not-measured'. IF billsWithError < 10 THEN shortfall 'bills-with-error' with the count and 10. IF billsWithout < 30 THEN shortfall 'bills-without' with the count and 30. Exactly 10 and 30 pass."
    violation: "Refused PROMOTION_GATE_FAILED naming each shortfall; no record."
    source: "AC10.1.1, AC10.1.2, AC10.1.3; FR16.12"
  - id: BR8.4
    statement: "The check's precision must meet its class's target: 90% for Likely error, 75% for Worth asking, and 90% for a check with no class of its own."
    category: calculation
    appliesTo: "promote; PromotionRecord.target"
    trigger: "a promotion is requested"
    logic: "Read the check's class from its declaration in the contracts unit. target = 0.75 IF worth-asking ELSE 0.90. IF precision < target THEN shortfall 'precision' with the measured precision and the target."
    violation: "Refused PROMOTION_GATE_FAILED; no record."
    source: "AC10.1.1, AC10.1.4; FR16.12; Q6 A"
  - id: BR8.5
    statement: "Precision is compared exactly as the result file gives it, never rounded up."
    category: calculation
    appliesTo: "promote"
    trigger: "BR8.4 is applied"
    logic: "Compare the file's fraction directly with the target: 0.9 passes 0.90, 0.8999 does not."
    violation: "Not applicable."
    source: "AC10.1.2, AC10.1.4"
  - id: BR8.6
    statement: "A refused promotion names every shortfall and writes no record."
    category: validation
    appliesTo: "promote"
    trigger: "any gate check fails"
    logic: "Collect every shortfall of BR8.2, BR8.3, BR8.4, BR8.8 and BR8.10 and answer them all in one PROMOTION_GATE_FAILED."
    violation: "Not applicable."
    source: "AC10.1.3"
  - id: BR8.7
    statement: "A promotion record is written as pending, then rules-access is asked to set the check live, then the record is marked applied, or failed with the reason."
    category: constraint
    appliesTo: "PromotionRecord.state"
    trigger: "the gate passes"
    logic: "Write the record (pending), call setCheckLive with checkId, promotionRecordId, staffId and staffSessionId, waiting at most 30 seconds. IF it succeeds THEN applied. IF it refuses THEN failed with the error code; the check keeps its state. IF it times out or the store fails after the call THEN the record stays pending and is settled by BR8.12. The unit never calls setCheckLive twice with one promotion ID, because rules-access refuses a reused ID; a new attempt is a new promotion with a new ID once the old record is settled."
    violation: "Not applicable."
    source: "AC10.1.1; ADR-006; review R-02"
  - id: BR8.8
    statement: "A check that is already live cannot be promoted again."
    category: validation
    appliesTo: "promote"
    trigger: "a promotion is requested"
    logic: "IF promotionBasis answers checkState live THEN shortfall 'already-live'. IF a pending PromotionRecord exists for the check THEN settle it first (BR8.12); IF it is still pending THEN refuse with LIBRARY_BUSY and write no record."
    violation: "Refused; no record."
    source: "Applied directly"
  - id: BR8.9
    statement: "Promotion is per check. A check that is not promoted keeps its state, so launch can go ahead with the checks that passed while the rest stay in shadow."
    category: policy
    appliesTo: "promote"
    trigger: "launch preparation"
    logic: "No operation promotes or blocks a group of checks. The launch checklist lists each launch check with its promotion record or 'stays in shadow'."
    violation: "Not applicable."
    source: "AC10.1.6"
  - id: BR8.10
    statement: "A promotion needs real bills in the run. A run of made-up bills only can be imported and shown on the dashboard, but cannot back a go-live."
    category: policy
    appliesTo: "promote"
    trigger: "a promotion is requested"
    logic: "IF none of the run's perBill bills is registered with source consented or beta THEN shortfall 'no-real-bills'. While no residency decision is in force the set holds no real bills, so no check can go live until then. The C5 file gives per-check counts with no split by source, so the gate cannot require a minimum of real bills per check; that is a stated limit (functional-spec.md section 7)."
    violation: "Refused PROMOTION_GATE_FAILED; no record."
    source: "RF2 A (review R-06); stories dependency table (promotion needs a measurement on real bills)"
  - id: BR8.11
    statement: "The unit reads the library facts it needs for a promotion from one rules-access read, promotionBasis, added to C13 as a change note."
    category: constraint
    appliesTo: "promote, the settle step"
    trigger: "a promotion is requested or a pending record is settled"
    logic: "promotionBasis({ checkId, sinceVersion }) answers { versionInForce, changedSinceRun, checkState, promotionRecordId? }: the version in force read from the store (never a pinned snapshot, so pinSnapshot's usedFallback case cannot apply), whether any version after sinceVersion holds a change of a kind other than promotion, the check's current state, and the promotion ID it went live with, if any. IF the read fails THEN the promotion is refused with the read's error (STORE_UNAVAILABLE or NOT_FOUND) and no record is written. listChecks is not used: its rows are untyped and carry no version."
    violation: "Refused; no record."
    source: "Review R-02; C13; CN-16"
  - id: BR8.12
    statement: "A pending promotion record is settled by asking rules-access whether the check went live with that promotion ID, when the record is read and by an hourly job."
    category: constraint
    appliesTo: "PromotionRecord.state; readPromotion, promote, test-set-promotion-settle job"
    trigger: "a pending record older than 2 minutes is read, or the settle job runs"
    logic: "Call promotionBasis for the record's check. IF checkState is live AND promotionRecordId equals the record's ID THEN mark it applied. ELSE mark it failed with failureCode 'not-applied'; the check keeps its state, and ops may request a new promotion, which gets a new ID. The 2-minute wait is longer than the 30-second call limit, so a call still in flight is never settled early. IF promotionBasis fails THEN the record stays pending and the next read or run tries again."
    violation: "A test with a timed-out setCheckLive covers both outcomes."
    source: "Review R-02; ADR-006"

  # ---------- BR9 Dashboard and coverage report ----------
  - id: BR9.1
    statement: "The dashboard shows the latest run's reading accuracy, precision by check and missed-issue rate, and user ratings."
    category: calculation
    appliesTo: "dashboard"
    trigger: "the dashboard opens"
    logic: "latest = the imported run with the newest ranAt. Show lineAccuracyPdf, lineAccuracyPhoto, precision per check and the overall missed-issue rate (BR9.3), with the ratings from feedback-insights' groupedRatings as it answers them, groups under 5 records hidden."
    violation: "Not applicable."
    source: "AC10.3.1; FR15.4; CN-28"
  - id: BR9.2
    statement: "With no imported run, the dashboard says so instead of showing zeros."
    category: validation
    appliesTo: "dashboard"
    trigger: "the dashboard opens"
    logic: "IF no run exists THEN answer state no-run-yet with no figures; ratings are still shown."
    violation: "Not applicable."
    source: "AC10.3.2"
  - id: BR9.3
    statement: "The overall missed-issue rate is the per-check rates weighted by each check's bills with the error."
    category: calculation
    appliesTo: "dashboard"
    trigger: "figures are built"
    logic: "overall = sum(missedIssueRate x billsWithError) / sum(billsWithError) over the run's checks; IF the sum of billsWithError is 0 THEN show 'not measured'."
    violation: "Not applicable."
    source: "AC10.3.1; Q8 A"
  - id: BR9.4
    statement: "Each figure shows the previous run's value and the last 10 runs as a trend, and checks below their target are flagged."
    category: calculation
    appliesTo: "dashboard"
    trigger: "figures are built"
    logic: "Take up to 10 runs by ranAt, newest first. Flag a check whose precision is below its BR8.4 target, and a reading figure below 0.95 (PDF) or 0.90 (photo) (NFR4). The flag is the 'marked for shadow' of AC9.4.4: such a check cannot pass the gate (BR8.4), so it stays in shadow. No unit switches a check's state because of a flag; a live check that is flagged is switched by staff through rules-access if they choose."
    violation: "Not applicable."
    source: "US10.3; NFR4; Q8 A"
  - id: BR9.5
    statement: "When ratings cannot be read, the dashboard shows the run figures and says ratings are unavailable."
    category: validation
    appliesTo: "dashboard"
    trigger: "groupedRatings fails"
    logic: "IF groupedRatings answers an error THEN show ratings as unavailable and keep the other figures."
    violation: "Not applicable."
    source: "Applied directly; CN-34"
  - id: BR9.6
    statement: "The coverage report shows the count against the 300 to 500 target and the mix by State, hospital type, procedure, bill type, format and capture quality, from the register."
    category: calculation
    appliesTo: "coverageReport"
    trigger: "the report is run"
    logic: "Count in-set bills, and in-set bills per value of each coverage label; show the count against 300 (floor) and 500 (target ceiling). Withdrawn and not-yet-checked bills are not counted."
    violation: "Not applicable."
    source: "AC9.1.5; FR16.1, FR16.10"

  # ---------- BR10 The residency decision ----------
  - id: BR10.1
    statement: "A residency decision is recorded by ops with a recent second factor, with its date, a short summary and where it is written down; at most one is in force."
    category: authorization
    appliesTo: "recordResidencyDecision"
    trigger: "ops records a decision"
    logic: "authorize with role ops and step-up. IF a decision is in force THEN refuse with ALREADY_IN_FORCE (new code, 409). IF a field is missing or too long THEN VALIDATION_FAILED."
    violation: "Refused."
    source: "AC9.1.6; Q7 A"
  - id: BR10.2
    statement: "Real bills are accepted only while a residency decision is in force."
    category: policy
    appliesTo: "BR1.3"
    trigger: "any real-bill intake"
    logic: "in force = a ResidencyDecision with no withdrawnAt."
    violation: "See BR1.3."
    source: "AC9.1.6; Q7 A"
  - id: BR10.3
    statement: "Withdrawing the decision stops new real bills and leaves the bills already in the set."
    category: policy
    appliesTo: "withdrawResidencyDecision"
    trigger: "ops withdraws the decision (step-up)"
    logic: "Set withdrawnBy and withdrawnAt. New real-bill intake is refused from then on; existing bills are removed only by withdrawal."
    violation: "Not applicable."
    source: "Q7 A"

  # ---------- BR11 Access, logging and the export ----------
  - id: BR11.1
    statement: "Every staff access to test-set data goes through rules-access's authorize, which checks the role and writes the access-log entry first. System jobs follow BR11.6 instead."
    category: authorization
    appliesTo: "every C14 operation called by staff or by document-intake's sink call"
    trigger: "any operation"
    logic: "authorize(staffId, role, action, targetType, targetId). IF the entry cannot be written THEN the operation does nothing and answers STORE_UNAVAILABLE."
    violation: "Refused."
    source: "AC10.2.3; FR15.2; CN-13"
  - id: BR11.2
    statement: "Roles: ops registers, uploads, redacts, withdraws, imports, promotes, exports and records the residency decision; ops or domain admin label, reconcile, check identifiers and read the dashboard; support can open nothing in the test set."
    category: authorization
    appliesTo: "every C14 operation"
    trigger: "any operation"
    logic: "IF the caller lacks the operation's role THEN ROLE_DENIED, logged as role-denied."
    violation: "Refused."
    source: "AC10.2.2; C2"
  - id: BR11.3
    statement: "An export for an accuracy run takes reconciled in-set real bills only, needs ops with a recent second factor, and writes the real-bill export format of functional-spec.md section 7, which reuses the runner's per-bill files but is not a synthetic set."
    category: authorization
    appliesTo: "exportForRun; AccuracyExport"
    trigger: "ops makes an export"
    logic: "IF no residency decision is in force THEN REAL_BILLS_NOT_ALLOWED. Take the chosen in-set, reconciled real bills. The reconciled label is the first label with every settlement applied. Write, per bill under bills/<testBillId>/: pages/page-NN.pdf or .png (the redacted pages), answer-key.json built from the reconciled pageLines, labelled-bill.json built from the reconciled labelledBill and issue labels, and coverage.json; and at the top a manifest.json with schema version 1, the sorted IDs and the notice REAL_BILL_EXPORT in place of the synthetic notice. No generator-inputs.json is written. Log one entry per bill (action export, target type test-bill) before writing; record an AccuracyExport with IDs and the archive's fingerprint."
    violation: "Refused; nothing is written."
    source: "Q1 A; FR16.13; review R-03"
  - id: BR11.4
    statement: "No bill content, label value, reference code or file name enters a log, an error, an alert or a cache shared across requests."
    category: policy
    appliesTo: "the whole unit"
    trigger: "always"
    logic: "Logs and errors carry IDs, counts, codes and states only."
    violation: "A test scans log output of a full scenario, including a run of each system job, for the synthetic canary strings."
    source: "NFR7; team.md (no real bills in logs)"
  - id: BR11.5
    statement: "The test-set store and its file area are kept apart from product data, encrypted at rest, outside git and out of the AI assistant's reach."
    category: policy
    appliesTo: "the test-set store and file area"
    trigger: "always"
    logic: "The unit reads and writes test-set data only through its own store interface, which product units cannot reach, and holds no path into the repository. The concrete store, its encryption and its access controls are chosen in Infrastructure Design with hosting (OQ-T1). Tests use an in-memory store with synthetic pages only."
    violation: "A test asserts no other unit imports the test-set store; Infrastructure Design checks encryption and separation."
    source: "AC9.1.4; FR16.8; team.md (real bills never where the assistant can read)"
  - id: BR11.6
    statement: "System jobs run with no staff caller, so they do not go through authorize. Each run logs its job name, counts and outcome only."
    category: policy
    appliesTo: "test-set-quarantine-sweep, test-set-withdrawal-retry, test-set-promotion-settle"
    trigger: "a job runs through ScheduledJob"
    logic: "A job run writes one log line: job name, started and finished times, items examined, items changed, items failed, outcome. No staff ID, reference code, file name or content. A deletion by the sweep is also recorded in the store as a deletion event (bill ID, reason 'quarantine-expired', time). A failed run raises an alert. BR11.4 applies in full."
    violation: "Covered by the no-content log test (BR11.4)."
    source: "Review R-11; C6 ScheduledJob"
```

## Rules summary

| Group | Rules | What they settle |
|---|---|---|
| BR1 Register and sources | BR1.1 to BR1.6 | Three sources only, consent required for real bills, real bills refused without a residency decision, coverage labels, synthetic sets in bulk with answer-key fingerprints |
| BR2 Redaction and the identifier check | BR2.1 to BR2.7 | People redact; beta originals in a 7-day quarantine; a second person confirms no visible identifier, and a bill with one found is deleted; only in-set bills are used; beta setting off after launch |
| BR3 Consent | BR3.1 to BR3.3 | Kind, date, collector and reference code only; no session-scoped IDs; beta contributors are shown their code |
| BR4 Labelling | BR4.1 to BR4.7 | Two accounts, blind until both submit, no AI pre-fill, frozen after both; the labelled-bill shape plus page lines; line IDs from position |
| BR5 Reconciliation | BR5.1 to BR5.3 | Differences worked out by the unit; each settled with a reason; once, by a labeller |
| BR6 Withdrawal | BR6.1 to BR6.7 | From any state; content deleted and a fixed list kept; caches cleared, 30-day backup expiry, logged, matched by reference code, absent from exports and runs, past promotions show withdrawals |
| BR7 Import | BR7.1 to BR7.5 | Strict version-first read, registered and unwithdrawn bills only, once per run, approved service for real bills, IDs and scores only |
| BR8 Promotion | BR8.1 to BR8.12 | Ops with step-up; newest run with only go-live changes since; real bills in the run; 10 and 30 bills; 90% or 75% by class, no-class at 90%; exact comparison; one promotionBasis read; pending then applied or failed, settled on read and hourly; per check |
| BR9 Dashboard and coverage | BR9.1 to BR9.6 | Latest run, no-run message, weighted missed-issue rate, 10-run trend and flags, ratings unavailable case, coverage report |
| BR10 Residency decision | BR10.1 to BR10.3 | One decision in force, recorded by ops with step-up, withdrawable |
| BR11 Access, storage and export | BR11.1 to BR11.6 | authorize on every staff access, roles, the real-bill export, no content in logs, a separate encrypted store, jobs log counts only |

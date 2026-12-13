# Functional Specification — test-set-quality (U10)

This file is the source of truth for the unit's workflows and state machines. The data shapes are in `entities.md` and the decision logic in `rules.md`; the entity diagram and the rules summary below are derived from them. The unit runs in the app's internal area, called by the internal tools (U11) through C2 and by document-intake (U3) through `BetaHandoverSink` (C6). It calls rules-access (U9) for roles, the access log, the new `promotionBasis` read and `setCheckLive`, and feedback-insights (U7) for `groupedRatings`. It never calls bill-analysis and never runs accuracy (D-UG6).

## Sources

- Unit definition and boundaries: `inception/units-generation/unit-of-work.md`, U10. Stories and acceptance criteria: `inception/user-stories/stories.md` (US9.1, US9.2, US9.3, US9.5, US10.1, US10.3).
- Component behaviour: `inception/domain-design/components.md` (TestSetQuality, InternalAccess); ADR-006, ADR-009, ADR-014.
- Contracts: C2, C5, C6, C12, C13, C14 and change notes CN-13, CN-16, CN-17, CN-28, CN-34 in `inception/contract-design/contract-summary.md`. Build order: `inception/delivery-planning/bolt-plan.md`, Bolts 24 to 26.
- Requirements FR2.11, FR15.1, FR15.2, FR15.4, FR16.1 to FR16.13, NFR4, NFR7, NFR16.
- The runner's folder format and lists: `units/accuracy-runner/shared/manifest.ts`, `units/accuracy-runner/runner/model/billFiles.ts`, `units/accuracy-runner/runner/model/common.ts`; the runner README. The labelled-bill shape: `units/bill-analysis/model/checks.ts`.
- How rules-access publishes: `units/rules-access/model/library.ts` (change kinds) and `units/rules-access/changes/promotion.ts` (`setCheckLive`).
- Answers Q1 to Q8 and the decisions applied directly: `functional-design-questions.md` in this folder. Review follow-ups RF1 and RF2: section 13 below.

## 1. Scope and boundaries

| In this unit | Not in this unit |
|---|---|
| The register of test bills, consents, coverage labels and answer-key fingerprints | Making synthetic bills (accuracy-runner's `accuracy:make-set`) |
| Redacted page files and the beta quarantine, in the test-set store's own file area | Blacking out identifiers by software (never done, BR2.1) |
| Blind labelling, the worked-out differences and reconciliation | The labelling and promotion screens (internal-ui, U11) |
| Withdrawal with its recorded steps | Running accuracy (accuracy-runner, U12, offline) |
| Importing result files; promotion records; asking rules-access to set a check live | Storing check states (rules-access, U9) |
| The dashboard and coverage report as views | Storing ratings (feedback-insights, U7) |
| The residency decision record; the export for an accuracy run | The beta consent screen (family-ui, U8) and the beta setting's wiring in document-intake (U3) |

In this build the residency decision is not yet made, so every real-bill path is built and tested with synthetic stand-in pages in tests, and refuses real intake in every environment until a decision record exists (BR1.3). Because a promotion needs real bills in the run (BR8.10), no check goes live before the residency decision.

## 2. Register workflows

### W1 Register a consented real bill (`registerTestBill`, `uploadRedactedFile`)

1. Ops opens the add-bill route. The unit authorizes (ops, action write, target test-bill) (BR11.1, BR11.2).
2. The unit checks a residency decision is in force; if not, it refuses `REAL_BILLS_NOT_ALLOWED` (BR1.3).
3. Ops enters the consent: kind personal-network-written, date given, reference code from the signed form, and the collector (BR3.1, BR3.2). An existing consent that is not withdrawn can be reused for another bill of the same contributor.
4. Ops enters the coverage labels (BR1.4) and source consented (BR1.1, BR1.2). The unit creates the TestBill in state awaiting-check with no pages yet.
5. Ops uploads the pages already blacked out on the offline machine, as PDF or PNG. Each page is stored as BillFile kind redacted with its fingerprint; redactedBy is the uploader (BR2.1).
6. The bill waits for the identifier check (W4).

### W2 Register a synthetic set (`registerSyntheticSet`)

1. Ops uploads the generator's manifest and, per bill, its coverage file, answer-key fingerprint and generator version. No page, line or answer-key content is accepted.
2. The unit authorizes (ops, write, test-bill) and checks every part strictly. Any failure refuses the whole set (BR1.5).
3. Every bill is registered as synthetic and in-set, with its AnswerKey (BR1.6). The answer is the count registered.

### W3 Beta hand-over and redaction (`acceptBetaOriginal`, `redactQuarantined`)

1. During the closed beta, document-intake calls `acceptBetaOriginal` with the file, its document type and the beta consent ID (C6).
2. The unit refuses `BETA_OFF` if the beta setting is off (BR2.7), and `REAL_BILLS_NOT_ALLOWED` if no residency decision is in force (BR1.3). On either refusal document-intake deletes the original and raises an alert (R-03).
3. Otherwise it creates a beta ContributorConsent with a generated 10-character reference code (the beta consent ID is discarded, BR3.3), a TestBill in awaiting-redaction, and BillFile pages kind quarantined-original with deleteBy now + 7 days (BR2.2). It answers the testBillId and the reference code; family-ui shows the code once on the beta confirmation, with the words to keep it for withdrawal. Document-intake then treats the original as handed over and deletes its own copy.
4. Ops opens the quarantine view (ops only, logged, BR2.5), blacks out the identifiers and saves the redacted pages as PDF or PNG. In the same step the unit deletes every quarantined original page and moves the bill to awaiting-check (BR2.6).
5. The hourly quarantine sweep deletes any quarantined original past its deleteBy, with its bill and consent, and logs counts only (BR2.6, BR11.6).

### W4 Identifier check (`confirmIdentifierCheck`)

1. A staff member other than the redactor opens an awaiting-check bill's pages (ops or domain admin, logged) (BR2.3, BR11.2).
2. They answer "no visible identifier" or "identifier found".
3. No identifier: the unit records identifierCheckedBy and identifierCheckedAt and moves the bill to in-set.
4. Identifier found: in one step the unit deletes the redacted pages and the bill. A beta bill cannot go back to redaction, because its original was deleted when the redacted copy was saved; its beta consent covers only that bill and is deleted with it. A consented bill's written consent is kept, so ops can add the bill again with freshly redacted pages (BR2.3).

### Coverage report (`coverageReport`)

Counts in-set bills against the 300 to 500 target and by each coverage label, including the register-only bill type and discharge-summary flag (BR9.6, BR1.4). Logged as a list of test bills.

## 3. Labelling workflows

### W5 Label a real bill (`readLabellingData`, `submitLabels`, `readLabels`)

1. A labeller (ops or domain admin) opens an in-set real bill. The unit answers the redacted pages, the coverage labels, the labeller's own label if any, and whether the other person has submitted, as yes or no. It answers no reading output, findings or the other label (BR4.3, BR4.4).
2. The labeller enters by hand: the true bill in the labelled-bill shape (case dates and type, each bill document with its lines, payment receipts, and the clinical summary, package terms and implant evidence where present); the lines of each page as written, with their cells and feature tags; and the issues present, one per check, naming lines by position (BR4.6). The unit sets every line ID from the bill and position (BR4.7). The first and second labels must come from different accounts (BR4.2).
3. Until the other person submits, the labeller may submit again; the new label replaces their old one (BR4.5).
4. When the second label arrives, both are frozen. From then on `readLabels` answers both to either labeller, and the differences can be read (BR4.5, BR5.1).

### W6 Reconcile (`readDifferences`, `reconcile`)

1. Either labeller reads the differences the unit worked out: page-line cells that differ, page lines in one label only, labelled-bill fields that differ by path, and issue labels that differ (BR5.1).
2. They settle each difference with first label, second label or a new value, and a reason, naming a public source where used (BR5.2).
3. The unit refuses if any difference is unsettled, if fewer than two labels exist, if the caller is not a labeller, or if the bill is already reconciled (BR5.2, BR5.3). On success the bill has two labels and a reconciliation record, and can be exported. The reconciled label is the first label with every settlement applied (BR11.3).

## 4. State machine: a test bill

```mermaid
stateDiagram-v2
    [*] --> awaiting_redaction: beta original accepted
    [*] --> awaiting_check: consented bill registered and redacted pages uploaded
    [*] --> in_set: synthetic bill registered
    awaiting_redaction --> awaiting_check: redacted copy saved, original deleted
    awaiting_redaction --> [*]: 7 days pass, sweep deletes bill and consent
    awaiting_redaction --> withdrawn: withdrawal processed
    awaiting_check --> in_set: other staff member confirms no visible identifier
    awaiting_check --> [*]: identifier found, bill deleted
    awaiting_check --> withdrawn: withdrawal processed
    in_set --> withdrawn: withdrawal processed
    withdrawn --> [*]
```

Text fallback: a beta bill starts awaiting redaction, a consented bill awaiting the check, a synthetic bill in the set. Redaction moves a beta bill to awaiting the check; the 7-day sweep removes an unredacted one with its consent. The check moves a bill into the set, or deletes it when an identifier is found. Withdrawal is possible from awaiting redaction, awaiting the check or the set, and moves the bill to withdrawn, which keeps only the attributes listed in BR6.1.

Labelling inside in-set (real bills only): no labels, then one label (editable), then two labels (frozen), then reconciled.

## 5. Withdrawal workflow

### W7 Withdraw (`withdraw`)

1. A contributor asks the founder, giving their reference code: the code on the signed form for a consented bill, or the code shown on the beta confirmation for a beta bill. Ops enters the code and chooses one bill or all bills of that consent (BR6.6). A synthetic bill is removed by staff with no code.
2. The unit writes the access-log entry first (BR6.4), then creates the WithdrawalRecord with requestedAt and backupsExpireBy = requestedAt + 30 days (BR6.3).
3. In one step it deletes every file of the bill (redacted pages and any quarantined original), its labels, reconciliation and answer-key link, clears the staff links, sets the bill to withdrawn and records contentDeletedAt (BR6.1). This works the same for a bill awaiting redaction, awaiting the check or in the set. "All bills" also marks the consent withdrawn, so it cannot back a new bill.
4. It clears caches and records cachesClearedAt (BR6.2). A failure leaves the withdrawal incomplete, raises an alert and is retried by the hourly `test-set-withdrawal-retry` job until done; completedAt is then set.
5. From then on the bill is in no export (BR6.5), an import naming it with a later run date is refused (BR7.2), and promotion records whose run used it show "1 bill since withdrawn" while keeping their counts (BR6.7).
6. A backup restore reads the withdrawal records first and deletes the restored items of every withdrawn bill (BR6.3).

## 6. Accuracy runs and promotion

### W8 Import a run (`importAccuracyRun`)

1. Ops uploads the result file carried from the offline machine (C5). The unit authorizes (ops, write, accuracy-run).
2. It reads the version first and then the strict schema (BR7.1).
3. It checks every named bill is registered and not withdrawn before the run's date (BR7.2), that the run is new (BR7.3), and that a run naming a real bill used an approved service (BR7.4).
4. It stores the run with IDs and scores only, plus the file's fingerprint (BR7.5), and answers the accuracyRunId. A run of synthetic bills only is imported and shown like any other; it just cannot back a promotion (BR8.10).

### W9 Promote a check (`promote`)

1. Ops, with a recent second factor, chooses a check and a run on the promotion route (BR8.1).
2. If a pending record exists for the check, the unit settles it first (BR8.12); if it stays pending, the request is refused `LIBRARY_BUSY` (BR8.8).
3. The unit calls rules-access `promotionBasis` with the check and the run's library version, and reads the check's class from its contracts declaration (BR8.11, BR8.4). If the read fails, the request is refused with its error and no record is written.
4. It checks, collecting every shortfall: no version after the run's holds anything but promotion changes, and no newer imported run also meets that (BR8.2); the run names at least one real bill (BR8.10); the check is not already live (BR8.8); the run measured the check on at least 10 bills with the error and 30 without (BR8.3); precision meets 90% or 75% by class, no-class at 90%, compared exactly (BR8.4, BR8.5).
5. Any shortfall: it answers `PROMOTION_GATE_FAILED` naming each one, and writes no record (BR8.6).
6. Gate passed: it writes the PromotionRecord as pending with both counts, the precision, the target, the class, the version in force and the number of real bills in the run, then calls `setCheckLive` with the record ID and the staff session, waiting at most 30 seconds. Success marks it applied; a refusal marks it failed with the code, and the check keeps its state; a time-out leaves it pending for the settle step (BR8.7, BR8.12).
7. Each promotion publishes a new library version holding only a promotion change, so the same run still backs the next check it measured (BR8.2).

### State machine: a promotion record

```mermaid
stateDiagram-v2
    [*] --> pending: gate passed, record written
    pending --> applied: rules-access set the check live
    pending --> failed: rules-access refused
    pending --> applied: settle finds the check live with this ID
    pending --> failed: settle finds it not live with this ID
    applied --> [*]
    failed --> [*]
```

Text fallback: a record is written only after the gate passes, as pending. It becomes applied when rules-access sets the check live, or failed when rules-access refuses. A record left pending by a time-out or a crash is settled when it is read after 2 minutes, or by the hourly `test-set-promotion-settle` job: applied if the check is live with this promotion ID, otherwise failed with 'not-applied', after which ops may promote again with a new ID.

### W10 The dashboard (`dashboard`)

1. Ops or domain admin opens it; the unit authorizes (read, accuracy-run).
2. With no run, it answers no-run-yet with ratings only (BR9.2).
3. Otherwise it answers the newest run's reading accuracy for PDFs and photos, precision by check, and the overall missed-issue rate weighted by bills with the error (BR9.1, BR9.3); each with the previous run's value and up to 10 runs of trend; checks below target and reading figures below 95% or 90% flagged (BR9.4). A flagged check stays in shadow because it cannot pass the gate; nothing switches a check automatically.
4. It adds the ratings from `groupedRatings` as answered, or "ratings unavailable" if that call fails (BR9.5).

## 7. Residency decision and the export

### W11 Record or withdraw the residency decision

1. Ops with a recent second factor records the decision date, a short summary and where it is written down (BR10.1). The unit logs it and refuses a second while one is in force.
2. From then on real-bill intake is accepted (BR10.2). Withdrawing the decision stops new real-bill intake; bills already in the set stay (BR10.3).

### W12 Export for an accuracy run (`exportForRun`)

1. Ops with a recent second factor chooses reconciled, in-set real bills (BR11.3).
2. The unit logs one export entry per bill, then writes one archive in the real-bill export format below.
3. It records an AccuracyExport with the IDs and the archive's fingerprint, and answers the archive as a download with `Cache-Control: no-store`.
4. The archive is to be opened only on the offline machine.

**The real-bill export format.** It reuses the runner's per-bill files so the runner's existing schemas can read each bill, but it is not a synthetic set:

| Archive path | Built from | Matches the runner's |
|---|---|---|
| `manifest.json` | schema version 1, sorted bill IDs, notice `REAL_BILL_EXPORT` | manifest, except the notice (the runner requires `SYNTHETIC_NOTICE`) |
| `bills/<testBillId>/pages/page-NN.pdf` or `.png` | the redacted pages, numbered from 01 | `PAGE_FILE_PATTERN` |
| `bills/<testBillId>/answer-key.json` | the reconciled `pageLines`: per page its number, file and lines with cells and features | `AnswerKeyFile` |
| `bills/<testBillId>/labelled-bill.json` | the reconciled `labelledBill` and issue labels | `LabelledBillFile` |
| `bills/<testBillId>/coverage.json` | State, hospital type, procedure, format, capture quality | `CoverageFile` |
| (none) | real bills have no generator inputs | `generator-inputs.json` is not written |

**Stated limit (was OQ-T2).** The runner today reads synthetic sets only: it requires the synthetic notice and regenerates every bill from `generator-inputs.json` before trusting it, so it refuses this archive. Reading a real-bill export needs a real-bill mode in accuracy-runner, which skips regeneration and checks each file against the schemas above and the archive's fingerprint. That runner change is made with the residency decision and is recorded as a change note for accuracy-runner in Code Generation. Until then the export is built and tested with synthetic stand-in pages only.

**Stated limit (BR8.10).** The C5 result file gives per-check counts with no split by source, so the gate requires real bills in the run but cannot require a minimum of real bills per check. A per-source split would be a C5 change.

## 8. Business scenarios (synthetic data)

In tests, "real" bills are synthetic stand-in pages registered with source consented under a test residency decision.

| Scenario | Steps | Expected |
|---|---|---|
| S1 Synthetic set registered | Register a 40-bill synthetic manifest | 40 bills in-set, each with an answer-key fingerprint; coverage report counts 40 against 300 |
| S2 Real bill before the decision | Register a consented bill with no decision in force | `REAL_BILLS_NOT_ALLOWED`; nothing stored (AC9.1.6) |
| S3 Public-post source | Register with source public-post | `VALIDATION_FAILED` (AC9.1.1) |
| S4 Identifier check by the redactor | The uploader confirms their own bill | `SAME_PERSON`; bill stays awaiting-check |
| S5 Blind labels | Builder submits; founder reads labels | Founder sees only their own (empty) label and "other submitted: yes" (AC9.2.1) |
| S6 Reconciliation incomplete | Settle 3 of 4 differences | Refused, naming the unsettled one |
| S7 Withdrawal | Withdraw a reconciled bill | Pages, labels and reconciliation gone; only the BR6.1 attributes kept; backup expiry 30 days later; access-log entry (AC9.3.1, AC9.3.4) |
| S8 Run with a withdrawn bill | Import a run dated after the withdrawal naming that bill | `RUN_BILLS_INVALID` naming its ID (AC9.3.2) |
| S9 Promotion at the boundary | Likely-error check, run with real bills, 10 with, 30 without, precision 0.9 | Record applied, check live (AC10.1.2) |
| S10 Promotion short | 9 with the error | `PROMOTION_GATE_FAILED`, shortfall bills-with-error 9 of 10 (AC10.1.3) |
| S11 Precision short | Worth-asking check at 0.74 | Refused, shortfall precision 0.74 of 0.75 (AC10.1.4) |
| S12 Older run | Promote on run R1 when a newer run R2 with only promotions since is imported | Refused, newer-run-exists |
| S13 Past promotion after withdrawal | View S9's record after withdrawing one of its bills | Same counts, "1 bill since withdrawn" (AC9.3.3) |
| S14 Dashboard empty | Open with no run | "No test run yet", ratings shown (AC10.3.2) |
| S15 Beta off | Call the sink with the beta setting off | `BETA_OFF`; document-intake deletes the original (AC9.5.3) |
| S16 Quarantine expiry | Beta original not redacted for 7 days | Sweep deletes the pages, bill and consent; one job log line with counts |
| S17 Two checks from one run | Promote check A, then check B, from the same run | Both applied; A's promotion published a version with only a promotion change, so B is not refused |
| S18 Library changed after the run | An edit is approved after the run, then a promotion is asked | Refused, library-changed-since-run |
| S19 Synthetic-only run | Promote on a run that names synthetic bills only | Refused, no-real-bills (RF2) |
| S20 Time-out | `setCheckLive` does not answer in 30 seconds | Record pending; settle after 2 minutes marks it applied if the check is live with this ID, otherwise failed 'not-applied' and a new promotion is allowed |
| S21 Withdraw before the set | Withdraw a bill awaiting the check, and a beta bill awaiting redaction, with "all bills" | Redacted pages and the quarantined original deleted; both bills withdrawn; consent withdrawn |
| S22 Identifier found on a beta bill | The checker reports an identifier on a beta bill | Redacted pages, bill and beta consent deleted |
| S23 Line IDs | Two labellers label the same line at page 2, line 5 | Both labels hold the same line ID; no session ID stored |

## 9. Error handling and recovery

| Situation | Behaviour |
|---|---|
| Access-log entry cannot be written | The operation does nothing and answers `STORE_UNAVAILABLE` (BR11.1) |
| Store unavailable mid-withdrawal | The deletion step is one transaction; nothing is half-deleted; the withdrawal stays open and the retry job retries |
| Cache clear fails | Withdrawal incomplete, alert raised, retried hourly (BR6.2) |
| `promotionBasis` fails | Promotion refused with its error; no record (BR8.11) |
| `setCheckLive` refuses or times out | Record failed (refusal) or left pending (time-out), then settled on read after 2 minutes or by the hourly settle job (BR8.7, BR8.12) |
| A pending record exists when a promotion is asked | Settled first; if still pending, `LIBRARY_BUSY` (BR8.8) |
| `groupedRatings` fails | Ratings shown as unavailable (BR9.5) |
| A system job fails | Alert raised; next run retries; the log line carries counts only (BR11.6) |
| Result file malformed | Refused with the path only; the file is never echoed (BR7.1) |

New error codes for the registry (additive, 409 or 422 as listed in `rules.md`): `REAL_BILLS_NOT_ALLOWED`, `BETA_OFF`, `SAME_PERSON`, `LABELS_COMPLETE`, `LABELS_INCOMPLETE`, `ALREADY_RECONCILED`, `RUN_BILLS_INVALID`, `ALREADY_IMPORTED`, `SERVICE_NOT_APPROVED`, `ALREADY_IN_FORCE`. Shortfalls ride inside `PROMOTION_GATE_FAILED` as a list: library-changed-since-run, newer-run-exists, no-real-bills, already-live, not-measured, bills-with-error, bills-without, precision. `LIBRARY_BUSY` is the existing rules-access code.

## 10. Changes to shared shapes and needs from other units

These are recorded as change notes in Code Generation, in the same commit as every consumer (D-CD4):

- **C14 (additive operations):** `uploadRedactedFile`, `registerSyntheticSet`, `confirmIdentifierCheck`, `redactQuarantined`, `readLabellingData`, `readLabels`, `readDifferences`, `coverageReport`, `readPromotion`, `recordResidencyDecision`, `withdrawResidencyDecision`, `exportForRun`; `withdraw` gains an optional reference code and "all bills of this consent" (Q1 A).
- **C14 typed inputs:** `registerTestBill.consent`, `submitLabels.labels` (labelledBill, pageLines and issue labels by position), `reconcile.resolution` are typed with the shapes in `entities.md` instead of `unknown`; `registerTestBill.source` stays the three values. `dashboard` answers a typed shape instead of a record (breaking by shape, internal-ui only).
- **Contracts declarations (Q6 A):** each `CheckDeclaration` gains `checkClass` (`likely-error`, `worth-asking`, `no-class`), with a drift test against bill-analysis's `checkClasses`.
- **Access-log target types:** add `promotion`, `consent` and `residency-decision`.
- **C2 routes:** the new operations get internal routes under `/internal/api/test-bills/…`, `/residency-decision` and `/exports`, with the same Origin check, `no-store` and roles as listed in BR11.2.
- **rules-access (C13), new read `promotionBasis`:** `promotionBasis({ checkId, sinceVersion })` answers `{ versionInForce, changedSinceRun, checkState, promotionRecordId? }`, read from the store and not from a pinned snapshot (BR8.11). `listChecks` is not used. `setCheckLive` as built (CN-16); its contracts interface says `Result<void>` while the built code answers the new version label, and this unit relies on neither.
- **C6 `BetaHandoverSink` (additive answer):** the sink's answer adds `referenceCode` next to `testBillId`; family-ui (U8) shows it once on the beta confirmation (BR3.3).
- **accuracy-runner (U12):** a real-bill mode that reads the real-bill export format of section 7, made with the residency decision.
- **feedback-insights (C12):** `groupedRatings` as built (CN-28, CN-34).
- **document-intake (U3):** treats every sink error as "delete the original and alert" (R-03), and passes the reference code back to family-ui.
- **Jobs:** `test-set-quarantine-sweep`, `test-set-withdrawal-retry` and `test-set-promotion-settle`, hourly, through `ScheduledJob` (C6), logging counts only (BR11.6).

## 11. Entity relationships (derived from `entities.md`)

```mermaid
erDiagram
    ContributorConsent ||--o{ TestBill : "covers"
    TestBill ||--o{ BillFile : "has pages"
    TestBill ||--o{ Label : "labelled by (max 2)"
    TestBill ||--o| Reconciliation : "reconciled in"
    TestBill ||--o| AnswerKey : "synthetic: linked to"
    TestBill ||--o| WithdrawalRecord : "withdrawn by"
    AccuracyRun ||--o{ PromotionRecord : "backs"
    AccuracyRun }o--o{ TestBill : "names by ID"
    AccuracyExport }o--o{ TestBill : "exports by ID"
```

Text fallback: one consent covers zero or more bills (a beta consent exactly one); a bill has page files, up to two labels, at most one reconciliation, an answer key if synthetic and at most one withdrawal record. A run names bills by ID and backs any number of promotion records. An export names bills by ID. ResidencyDecision stands alone.

## 12. Rules summary (derived from `rules.md`)

| Group | Main rules |
|---|---|
| Register | Three sources; consent for real bills; real bills only with a residency decision; synthetic sets in bulk; runner's format and quality lists |
| Redaction | By a person; PDF or PNG pages; beta quarantine of 7 days; a second person confirms no visible identifier; a bill with one found is deleted |
| Consent | Kind, date, collector, reference code; no contact details; no session IDs; beta contributors shown their code |
| Labelling | Two accounts, blind, no AI pre-fill, frozen after both; labelled bill plus page lines; line IDs from position |
| Reconciliation | Differences worked out; each settled with a reason |
| Withdrawal | From any state; content deleted, a fixed list kept, caches cleared, backups expire in 30 days, logged |
| Import | Strict, registered bills only, once, approved service for real bills |
| Promotion | Newest run with only go-live changes since; real bills in the run; 10 and 30; 90% or 75%; one promotionBasis read; pending then applied or failed, settled on read and hourly |
| Dashboard | Latest run with trend, weighted missed-issue rate, flags that keep a check in shadow, ratings |
| Access | authorize on every staff access, roles, export with step-up, no content in logs, a separate encrypted store, jobs log counts only |

## 13. Review follow-up decisions

After the first design check, two points changed what the founder had chosen and were taken back to them on 2026-12-13. Both are recorded in the audit log.

| ID | Question | Answer |
|---|---|---|
| RF1 (review R-01, refines Q5) | Every go-live publishes a new library version, so "the run must be on the version in force" would refuse every promotion after the first from one run. Which run can back a promotion? | A: a run stays valid while every version published after it holds only go-live (promotion) changes, and it must be the newest such run (BR8.2) |
| RF2 (review R-06) | May a check be promoted on a run of made-up bills only? | A: no; promotion needs real bills in the run, and made-up-only runs are for tracking (BR8.10) |

Applied directly from the design check, with no real choice: a bill with an identifier found is deleted, since its beta original no longer exists (R-04); withdrawal covers every state but withdrawn, and beta contributors are shown their generated code so they can withdraw (R-05); the label carries the full labelled-bill shape and the page lines, and the export format is stated with its limits (R-03); a named `promotionBasis` read and a settle step (R-02); the coverage lists as the runner has them (R-07); line IDs set from position (R-08); a storage rule and the meaning of the shadow flag (R-09); the attributes kept on withdrawal (R-10); how system jobs log (R-11).

## Assumptions & Open Questions

- OQ-T1: The test-set store and its file area are chosen with hosting (OQ2), meeting BR11.5. Nothing in this design depends on a particular store.
- OQ-T3: State, hospital type and procedure have no fixed list in the runner, only a label pattern; if a fixed list is wanted later, it is added to the runner's shared lists and to contracts together. Format and capture quality use the runner's lists.
- Assumption: the beta may never run before hosting is decided (contract-summary open question on C6); the sink is built and tested either way.
- Assumption: page viewing for labelling and redaction is served per request with `no-store` and never cached (team.md Code Style).

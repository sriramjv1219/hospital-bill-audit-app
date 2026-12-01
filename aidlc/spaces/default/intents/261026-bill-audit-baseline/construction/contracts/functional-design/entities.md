# Entities — contracts (U1)

The contracts unit owns no stored data and no runtime state (`inception/units-generation/unit-of-work.md`, U1). Its "entities" are the shared value types and interface shapes that cross unit boundaries. Every other unit builds against them. This file is the logical model of those shapes; Code Generation writes them as types in the implementation language (`inception/contract-design/contract-summary.md`, Assumptions).

## Sources

- Shared schemas C3, C5 and C6, the C7 to C14 interface shapes, the cross-cutting rules and the error code mapping: `inception/contract-design/contract-summary.md` (D-CD1 to D-CD16).
- Entity names, owners and the session-keyed entities: `inception/domain-design/components.md`, Entity Ownership table.
- Unit boundaries and the review-point answers R-01 to R-05: `inception/units-generation/unit-of-work.md`. U1 has no stories of its own: `inception/units-generation/unit-of-work-story-map.md`.
- Requirements: FR2.3, FR2.10, FR2.11, FR7.3, FR8.17, NFR6, NFR13 and NFR19 in `inception/requirements-analysis/requirements.md`.
- Answers Q1 to Q6 in `functional-design-questions.md` in this folder, confirmed through the consolidated summary.

## Entity model (source of truth)

Logical types used below: `text`, `whole-number` (signed integer), `decimal`, `boolean`, `calendar-date` (ISO 8601 date), `instant` (ISO 8601 date-time in UTC), `bytes`, `list<T>`, `map<K,V>`, and the types defined in this file.

```yaml
entities:
  # ---------- Results and errors (C6, D-CD5; Q4) ----------
  - name: Result
    description: The return of every unit operation. Either a success carrying a value, or a failure carrying an ErrorInfo. Nothing throws across a unit boundary.
    kind: value-type
    variants:
      - name: Success
        attributes:
          - { name: ok, type: boolean, required: true, allowed: [true] }
          - { name: value, type: "T (operation-specific)", required: false, constraints: "absent only for operations that return nothing (void)" }
      - name: Failure
        attributes:
          - { name: ok, type: boolean, required: true, allowed: [false] }
          - { name: error, type: ErrorInfo, required: true }
    constraints:
      - exactly one variant applies
    relationships:
      - { to: ErrorInfo, cardinality: "0..1", direction: "Result -> ErrorInfo" }

  - name: ErrorInfo
    description: A named failure with a developer-facing reason. The reason goes to logs only and is never shown to a user.
    kind: value-type
    attributes:
      - { name: code, type: ErrorCode, required: true }
      - { name: reason, type: text, required: true, min: 1, max: 200, constraints: "no page content, line descriptions, patient identifiers, amounts or IDs other than the operation's own record IDs" }
      - { name: limit, type: whole-number, required: false, constraints: "present only for LIMIT_* codes: the limit that was hit" }
    relationships:
      - { to: ErrorCodeDefinition, cardinality: "1", direction: "ErrorInfo.code -> ErrorCodeDefinition.code" }

  - name: ErrorCode
    description: The closed set of error codes, defined as exactly the `code` values of the ErrorCodeDefinition registry below. A code outside it cannot be returned.
    kind: value-type
    attributes:
      - { name: value, type: text, required: true, allowed: "the code column of the registry" }

  - name: ErrorCodeDefinition
    description: One entry of the error code registry. The registry is the closed list of codes any unit may return, and how each reaches a browser. Rows follow the Contract Design error code mapping.
    kind: reference-list
    attributes:
      - { name: code, type: text, required: true, unique: true, constraints: "upper snake case" }
      - { name: raisedBy, type: "list<text>", required: true, constraints: "contract IDs C3 to C14, 'any', 'every owner', 'stand-ins only' or 'route layer'" }
      - { name: browserCode, type: text, required: false, constraints: "the code sent to the browser; absent when the code never reaches a browser" }
      - { name: httpStatus, type: "map<text, whole-number>", required: false, constraints: "keyed by the point in the flow; key 'default' when there is one status (LIMIT_PAGES has two)" }
      - { name: messageKey, type: text, required: false, constraints: "key into the text catalogue, pattern error.<code in lower kebab case>; required whenever browserCode is present" }
      - { name: handling, type: text, required: false, constraints: "for codes that never reach a browser: what the server does instead" }
    values:
      - { code: SESSION_INVALID, raisedBy: [C7, every owner], browserCode: SESSION_INVALID, httpStatus: { default: 401 } }
      - { code: GATE_NOT_PASSED, raisedBy: [C7], browserCode: GATE_NOT_PASSED, httpStatus: { default: 403 } }
      - { code: DECLARATION_INCOMPLETE, raisedBy: [C7], browserCode: VALIDATION_FAILED, httpStatus: { default: 422 } }
      - { code: VALIDATION_FAILED, raisedBy: [any], browserCode: VALIDATION_FAILED, httpStatus: { default: 422 } }
      - { code: LIMIT_FILES, raisedBy: [C8], browserCode: LIMIT_FILES, httpStatus: { default: 409 } }
      - { code: LIMIT_FILE_SIZE, raisedBy: [C8], browserCode: LIMIT_FILE_SIZE, httpStatus: { default: 409 } }
      - { code: LIMIT_PAGES, raisedBy: [C8], browserCode: LIMIT_PAGES, httpStatus: { announce: 409, complete: 422 } }
      - { code: UPLOAD_OFFSET_MISMATCH, raisedBy: [C8], browserCode: UPLOAD_OFFSET_MISMATCH, httpStatus: { default: 409 } }
      - { code: CHECKSUM_MISMATCH, raisedBy: [C8], browserCode: CHECKSUM_MISMATCH, httpStatus: { default: 422 } }
      - { code: PASSWORD_REQUIRED, raisedBy: [C8], browserCode: PASSWORD_REQUIRED, httpStatus: { default: 422 } }
      - { code: PASSWORD_WRONG, raisedBy: [C8], browserCode: PASSWORD_WRONG, httpStatus: { default: 422 } }
      - { code: JOB_RUNNING, raisedBy: [C9], browserCode: JOB_RUNNING, httpStatus: { default: 409 } }
      - { code: NOT_FOUND, raisedBy: [any], browserCode: NOT_FOUND, httpStatus: { default: 404 } }
      - { code: STORE_UNAVAILABLE, raisedBy: [any], browserCode: STORE_UNAVAILABLE, httpStatus: { default: 503 } }
      - { code: READ_FAILED, raisedBy: [C3, C10], handling: "the page shows as failed in progress; checks needing it show as could not run" }
      - { code: READ_TIMEOUT, raisedBy: [C3], handling: "as READ_FAILED" }
      - { code: READ_REJECTED, raisedBy: [C3], handling: "as READ_FAILED" }
      - { code: SERVICE_UNAVAILABLE, raisedBy: [C3], handling: "retried per the time-limit table, then as READ_FAILED" }
      - { code: CANCELLED, raisedBy: [C9], handling: "the session has ended; the next request gets SESSION_INVALID" }
      - { code: STORE_FAILED, raisedBy: [C12], handling: "the consented record is dropped and an alert raised" }
      - { code: NOT_SIGNED_IN, raisedBy: [C13], browserCode: NOT_SIGNED_IN, httpStatus: { default: 401 } }
      - { code: ROLE_DENIED, raisedBy: [C13], browserCode: ROLE_DENIED, httpStatus: { default: 403 } }
      - { code: MISSING_PROVENANCE, raisedBy: [C13], browserCode: MISSING_PROVENANCE, httpStatus: { default: 422 } }
      - { code: NOT_APPROVED, raisedBy: [C13], browserCode: NOT_APPROVED, httpStatus: { default: 409 } }
      - { code: PROMOTION_REQUIRED, raisedBy: [C13], browserCode: PROMOTION_GATE_FAILED, httpStatus: { default: 422 } }
      - { code: PROMOTION_GATE_FAILED, raisedBy: [C14], browserCode: PROMOTION_GATE_FAILED, httpStatus: { default: 422 } }
      - { code: SCHEMA_VERSION_UNKNOWN, raisedBy: [C13, C14], browserCode: SCHEMA_VERSION_UNKNOWN, httpStatus: { default: 422 } }
      - { code: UNLISTED_FIELD, raisedBy: [C14], browserCode: UNLISTED_FIELD, httpStatus: { default: 422 } }
      - { code: ORIGIN_REJECTED, raisedBy: [route layer], browserCode: ORIGIN_REJECTED, httpStatus: { default: 403 } }
      - { code: NOT_IMPLEMENTED, raisedBy: [stand-ins only], browserCode: INTERNAL, httpStatus: { default: 500 }, handling: "never returned by a real unit (BR10.6)" }
      - { code: INTERNAL, raisedBy: [any], browserCode: INTERNAL, httpStatus: { default: 500 } }

  # ---------- Identifiers (Q3) ----------
  - name: Identifier
    description: A typed ID. Each kind is its own type, so an ID of one kind can never be passed where another kind is expected. The text form starts with the kind's prefix, which the receiving boundary checks.
    kind: value-type
    attributes:
      - { name: kind, type: IdentifierKind, required: true }
      - { name: text, type: text, required: true, constraints: "prefix of the kind, then the random or named part; URL-safe characters only" }
    relationships:
      - { to: IdentifierKind, cardinality: "1", direction: "Identifier -> IdentifierKind" }

  - name: IdentifierKind
    description: The kinds of ID that cross unit boundaries, with how each is formed.
    kind: reference-list
    attributes:
      - { name: kind, type: text, required: true, unique: true }
      - { name: prefix, type: text, required: true, unique: true }
      - { name: formation, type: text, required: true, allowed: [random, named] }
      - { name: inUrlPath, type: boolean, required: true }
      - { name: sessionScoped, type: boolean, required: true }
    values:
      - { kind: SessionId, prefix: "ses_", formation: random, inUrlPath: false, sessionScoped: true }   # in the HttpOnly cookie only (US7.9)
      - { kind: FileId, prefix: "fil_", formation: random, inUrlPath: true, sessionScoped: true }
      - { kind: PageId, prefix: "pag_", formation: random, inUrlPath: false, sessionScoped: true }
      - { kind: CaseId, prefix: "cas_", formation: random, inUrlPath: false, sessionScoped: true }
      - { kind: LineId, prefix: "lin_", formation: random, inUrlPath: true, sessionScoped: true }
      - { kind: CorrectionId, prefix: "cor_", formation: random, inUrlPath: false, sessionScoped: true }
      - { kind: ExtractionId, prefix: "ext_", formation: random, inUrlPath: false, sessionScoped: true }
      - { kind: JobId, prefix: "job_", formation: random, inUrlPath: false, sessionScoped: true }
      - { kind: CheckRunId, prefix: "crn_", formation: random, inUrlPath: false, sessionScoped: true }
      - { kind: FindingId, prefix: "fnd_", formation: random, inUrlPath: true, sessionScoped: true }
      - { kind: ReportId, prefix: "rep_", formation: random, inUrlPath: false, sessionScoped: true }
      - { kind: StaffId, prefix: "stf_", formation: random, inUrlPath: false, sessionScoped: false }
      - { kind: TestBillId, prefix: "tbl_", formation: random, inUrlPath: true, sessionScoped: false }
      - { kind: ChangeId, prefix: "chg_", formation: random, inUrlPath: true, sessionScoped: false }
      - { kind: AccuracyRunId, prefix: "arn_", formation: random, inUrlPath: false, sessionScoped: false }
      - { kind: PromotionId, prefix: "prm_", formation: random, inUrlPath: false, sessionScoped: false }
      - { kind: BetaConsentId, prefix: "bcn_", formation: random, inUrlPath: false, sessionScoped: true }
      - { kind: CheckId, prefix: "chk_", formation: named, inUrlPath: true, sessionScoped: false }      # stable rule-library key, not a secret
    constraints:
      - random IDs carry at least 128 random bits from a cryptographically secure source
      - named IDs are stable keys from the rule library and are never treated as secrets

  # ---------- Money and time (Contract Design cross-cutting rules; Q2) ----------
  - name: Paise
    description: Money in paise, INR. A signed whole number so that reversal and credit lines keep the sign printed on the bill.
    kind: value-type
    attributes:
      - { name: amount, type: whole-number, required: true, min: -100000000000, max: 100000000000, constraints: "magnitude at most 100,000,000,000 paise (Rs 100 crore; 1 crore = 1,000,000,000 paise)" }
    constraints:
      - currency is always INR and is not carried separately
      - each field that holds Paise declares its sign policy (MoneyFieldPolicy)

  - name: MoneyFieldPolicy
    description: Which money fields crossing a boundary may be negative. A field marked non-negative refuses a negative value with VALIDATION_FAILED.
    kind: reference-list
    attributes:
      - { name: shape, type: text, required: true }
      - { name: field, type: text, required: true }
      - { name: sign, type: text, required: true, allowed: [signed, non-negative] }
    values:
      - { shape: BillLine, field: unitRate, sign: non-negative }
      - { shape: BillLine, field: grossAmount, sign: non-negative }
      - { shape: BillLine, field: discount, sign: non-negative }      # stored positive, subtracted
      - { shape: BillLine, field: tax, sign: non-negative }
      - { shape: BillLine, field: netAmount, sign: signed }           # reversal and credit lines
      - { shape: BillTotals, field: sectionSubtotals, sign: signed }
      - { shape: BillTotals, field: grossTotal, sign: signed }
      - { shape: BillTotals, field: discounts, sign: non-negative }
      - { shape: BillTotals, field: taxes, sign: non-negative }
      - { shape: BillTotals, field: advances, sign: non-negative }
      - { shape: BillTotals, field: insurerApproved, sign: non-negative }
      - { shape: BillTotals, field: patientPayable, sign: signed }    # a refund due is negative
      - { shape: BillTotals, field: amountPaid, sign: non-negative }
      - { shape: Finding, field: affectedAmount, sign: non-negative }
      - { shape: PackageTerms, field: packagePrice, sign: non-negative }
      - { shape: LabellingSettings, field: complexValueThreshold, sign: non-negative }
    constraints:
      - a money field not listed here is non-negative until a change note lists it as signed

  - name: Quantity
    description: A bill line's quantity. Not money; may be fractional (for example 0.5 of a unit).
    kind: value-type
    attributes:
      - { name: value, type: decimal, required: true, min: 0, constraints: "at most 3 decimal places" }

  - name: CalendarDate
    description: A date with no time, such as an admission or service date.
    kind: value-type
    attributes:
      - { name: value, type: calendar-date, required: true }

  - name: Instant
    description: A point in time, such as when a run happened. Crosses boundaries in UTC; converted to IST only for display (NFR13).
    kind: value-type
    attributes:
      - { name: value, type: instant, required: true, constraints: "UTC, second precision or finer" }

  # ---------- Versioned shapes (D-CD4) ----------
  - name: VersionedShape
    description: Any stored or file shape (the consented record, rule snapshots, the accuracy result file). Readers refuse a version they do not know.
    kind: value-type
    attributes:
      - { name: schemaVersion, type: whole-number, required: true, min: 1 }
      - { name: knownVersions, type: "list<whole-number>", required: true, constraints: "declared by each reader, not carried in the shape; v1 readers know [1]" }

  # ---------- Rule snapshot (C6, R-01, FR8.17, NFR6) ----------
  - name: RuleSnapshot
    description: The pinned rule-library content for one run. Immutable once published; the same version always has the same content.
    kind: value-type
    extends: VersionedShape
    attributes:
      - { name: ruleLibraryVersion, type: text, required: true }
      - { name: referenceDataVersions, type: "map<text,text>", required: true, constraints: "reference list name -> version" }
      - { name: checks, type: "list<CheckSetting>", required: true }
      - { name: referenceItems, type: "map<text,any>", required: true }
      - { name: catalogue, type: "map<text,any>", required: true }
      - { name: labellingSettings, type: LabellingSettings, required: true }
    relationships:
      - { to: CheckSetting, cardinality: "0..*", direction: "RuleSnapshot -> CheckSetting" }
      - { to: LabellingSettings, cardinality: "1", direction: "RuleSnapshot -> LabellingSettings" }

  - name: CheckSetting
    description: A check's state and thresholds as pinned in a snapshot.
    kind: value-type
    attributes:
      - { name: checkId, type: "Identifier(CheckId)", required: true, unique: "within a snapshot" }
      - { name: state, type: text, required: true, allowed: [live, shadow, off] }
      - { name: thresholds, type: "map<text,any>", required: true, default: "{}" }

  - name: LabellingSettings
    description: Which findings count as Complex (FR8.19 via C6).
    kind: value-type
    attributes:
      - { name: complexCategories, type: "list<text>", required: true }
      - { name: medicalNecessityIsComplex, type: boolean, required: true }
      - { name: complexValueThreshold, type: Paise, required: false }

  # ---------- Session data deletion (C6 SessionDataOwner, ADR-002, R-05; Q5) ----------
  - name: SessionDataOwner
    description: The interface every unit that holds session data implements, so session-privacy can delete a session's data through its owner.
    kind: interface
    operations:
      - { name: deleteSessionData, input: "Identifier(SessionId)", output: "Result<{ deleted: true }>", constraints: "idempotent; deletes the entity and every child record" }
      - { name: listSessionKeyedEntities, input: none, output: "list<text>", constraints: "names exactly the registry entries this owner owns" }
    implementedBy: [document-intake, bill-analysis, case-processing, findings-report, feedback-insights]

  - name: SessionKeyedEntity
    description: One entry of the session-keyed entity registry. The registry is the single source of truth for what holds session data and who deletes it.
    kind: reference-list
    attributes:
      - { name: entity, type: text, required: true, unique: true }
      - { name: ownerUnit, type: text, required: true }
      - { name: children, type: "list<text>", required: true, default: "[]", constraints: "records reached through this entity and deleted with it" }
    values:
      - { entity: UploadedFile, ownerUnit: document-intake, children: [Page] }
      - { entity: DocumentChecklist, ownerUnit: document-intake, children: [] }
      - { entity: ExtractionResult, ownerUnit: bill-analysis, children: [] }
      - { entity: Case, ownerUnit: bill-analysis, children: [BillLine, BillTotals, ClinicalSummary, PackageTerms, LineCorrection, ConsistencyIssue] }
      - { entity: CheckRun, ownerUnit: bill-analysis, children: [CheckOutcome] }
      - { entity: ProcessingJob, ownerUnit: case-processing, children: [] }
      - { entity: Finding, ownerUnit: findings-report, children: [FindingMark] }
      - { entity: ReportContent, ownerUnit: findings-report, children: [] }
      - { entity: FindingRating, ownerUnit: feedback-insights, children: [] }
      - { entity: PlanAnswer, ownerUnit: feedback-insights, children: [] }
      - { entity: InterestClickFlag, ownerUnit: feedback-insights, children: [] }
      - { entity: Session, ownerUnit: session-privacy, children: [ConsentRecord, PatientDeclaration] }   # deleted last, by session-privacy itself
    constraints:
      - StoredCaseRecord and InsuranceInterestTotal deliberately carry no session link and are not in the registry (components.md, Entity Ownership)

  # ---------- Scheduled jobs (C6 ScheduledJob, D-CD9, D-CD13; Q6) ----------
  - name: ScheduledJob
    description: A job the worker runs on a fixed interval. The provider unit supplies the job; case-processing's worker only registers and runs it.
    kind: interface
    attributes:
      - { name: name, type: text, required: true, unique: true }
      - { name: schedule, type: text, required: true, constraints: "kept from C6 as a human-readable label, for example 'every minute' or 'daily'; never used to decide when the job runs" }
      - { name: intervalSeconds, type: whole-number, required: true, min: 60, max: 86400, constraints: "added field; decides when the job runs (Q6)" }
    operations:
      - { name: run, input: none, output: "Result<{ processed: whole-number }>" }
    values:
      - { name: session-idle-sweep, provider: session-privacy, schedule: "every minute", intervalSeconds: 60 }   # ends idle sessions and resumes ENDING sessions (BR5.10)
      - { name: consented-record-deletion, provider: feedback-insights, schedule: daily, intervalSeconds: 86400 }

  - name: EndingProgress
    description: What session-privacy records on a session while it is ENDING, so an interrupted endSession resumes without repeating a step. Holds no bill content.
    kind: value-type
    attributes:
      - { name: reason, type: text, required: true, allowed: [finished, idle, discarded] }
      - { name: jobCancelled, type: boolean, required: true, default: false }
      - { name: consentedRecordStep, type: text, required: true, allowed: [pending, stored, dropped, not-needed], default: pending }
      - { name: ownersConfirmed, type: "list<text>", required: true, default: "[]", constraints: "owner unit names that answered deleted" }
      - { name: endingSince, type: Instant, required: true }

  - name: ClosedSessionMarker
    description: What each owner keeps once deletion of a session has started, so a write that arrives late is refused instead of recreating data. Holds only the session ID.
    kind: value-type
    attributes:
      - { name: sessionId, type: "Identifier(SessionId)", required: true }
      - { name: closedAt, type: Instant, required: true }
    constraints:
      - kept for 24 hours, then removed (longer than any request's time limit)

  # ---------- Beta hand-over (C6 BetaHandoverSink, D-CD10, ADR-014) ----------
  - name: BetaHandoverSink
    description: Where document-intake hands a closed-beta original before deleting its own copy. Implemented by test-set-quality; wired only during the closed beta.
    kind: interface
    operations:
      - { name: acceptBetaOriginal, input: "{ file: bytes, documentType: text, betaConsentId: Identifier(BetaConsentId) }", output: "Result<{ testBillId: Identifier(TestBillId) }>" }

  # ---------- Bill-reader adapter (C3, ADR-005, D-CD6) ----------
  - name: BillReaderAdapter
    description: The only path for bill content to leave the system. One implementation per approved reading service, plus the recorded-output adapter for tests and the skeleton.
    kind: interface
    extends: VersionedShape
    operations:
      - { name: readPage, input: "{ pageImage: bytes, pageNumber: whole-number, documentType: text }", output: "Result<PageReading>", constraints: "120 s per attempt; errors READ_TIMEOUT, READ_REJECTED, SERVICE_UNAVAILABLE, INTERNAL" }

  - name: PageReading
    description: A reader-neutral result for one page.
    kind: value-type
    attributes:
      - { name: readerName, type: text, required: true }
      - { name: readerVersion, type: text, required: true }
      - { name: pageNumber, type: whole-number, required: true, min: 1 }
      - { name: pageOfPage, type: "{ current: whole-number?, total: whole-number? }", required: false }
      - { name: legibility, type: decimal, required: true, min: 0, max: 1 }
      - { name: headerFields, type: "list<ReadValue>", required: true, default: "[]" }
      - { name: lineItems, type: "list<ReadLine>", required: true, default: "[]" }
      - { name: totals, type: "list<ReadValue>", required: true, default: "[]" }
      - { name: dischargeSummaryFields, type: "list<ReadValue>", required: true, default: "[]" }
      - { name: unreadLines, type: "list<{ position: Position, reason: text }>", required: true, default: "[]" }

  - name: ReadValue
    kind: value-type
    attributes:
      - { name: field, type: text, required: true }
      - { name: text, type: text, required: true, constraints: "as printed; lakh and crore grouping kept as printed" }
      - { name: confidence, type: decimal, required: true, min: 0, max: 1 }
      - { name: position, type: Position, required: true }

  - name: ReadLine
    kind: value-type
    attributes:
      - { name: cells, type: "list<ReadValue>", required: true }
      - { name: position, type: Position, required: true }

  - name: Position
    kind: value-type
    attributes:
      - { name: page, type: whole-number, required: true, min: 1 }
      - { name: box, type: "{ x: decimal, y: decimal, w: decimal, h: decimal }", required: true, constraints: "each a fraction of page size, 0 to 1" }

  # ---------- Accuracy runner result file (C5, D-CD7) ----------
  - name: AccuracyRunResult
    description: The one file that leaves the offline machine. IDs and scores only; any unlisted field is refused.
    kind: file-shape
    extends: VersionedShape
    attributes:
      - { name: runId, type: text, required: true }
      - { name: ranAt, type: Instant, required: true }
      - { name: readerName, type: text, required: true }
      - { name: readerVersion, type: text, required: true }
      - { name: promptOrModelVersion, type: text, required: true }
      - { name: ruleLibraryVersion, type: text, required: true }
      - { name: referenceDataVersions, type: "map<text,text>", required: true }
      - { name: serviceApproved, type: boolean, required: true }
      - { name: perBill, type: "list<{ testBillId: Identifier(TestBillId), lineAccuracy: decimal 0..1, format: pdf|photo }>", required: true }
      - { name: lineAccuracyPdf, type: decimal, required: true, min: 0, max: 1 }
      - { name: lineAccuracyPhoto, type: decimal, required: true, min: 0, max: 1 }
      - { name: perCheck, type: "list<{ checkId: Identifier(CheckId), billsWithError: whole-number >= 0, billsWithout: whole-number >= 0, precision: decimal 0..1, missedIssueRate: decimal 0..1 }>", required: true }
      - { name: coverage, type: "{ byState, byHospitalType, byProcedure, byFormat, byCaptureQuality: map<text, whole-number> }", required: true, constraints: "counts only" }
    constraints:
      - no field beyond those listed, at any depth

  # ---------- Walking-skeleton stand-ins (Q1) ----------
  - name: StandIn
    description: A thin implementation of another unit's contract, used in Bolt 1 so the skeleton runs end to end. Replaced by the real unit later without changing the contract.
    kind: reference-list
    attributes:
      - { name: standsInFor, type: text, required: true, unique: true }
      - { name: contract, type: text, required: true }
      - { name: holdsSessionData, type: boolean, required: true }
    values:
      - { standsInFor: session-privacy, contract: C7, holdsSessionData: true }
      - { standsInFor: document-intake, contract: C8, holdsSessionData: true }
      - { standsInFor: bill-analysis, contract: "C10 with the recorded-output C3 adapter", holdsSessionData: true }
      - { standsInFor: case-processing, contract: C9, holdsSessionData: true }
      - { standsInFor: findings-report, contract: C11, holdsSessionData: true }
      - { standsInFor: family-ui, contract: "C1 subset", holdsSessionData: false }
      - { standsInFor: feedback-insights, contract: "C12 SessionDataOwner only", holdsSessionData: false }   # empty owner, see rules BR5.8
```

## Summary

| Group | Shapes | Notes |
|---|---|---|
| Results and errors | Result, ErrorInfo, ErrorCode, ErrorCodeDefinition (31 codes) | One closed code registry with browser code, HTTP status by point in the flow, and text-catalogue key (Q4) |
| Session ending | EndingProgress, ClosedSessionMarker | Resumable, non-repeating endSession; late writes refused after deletion starts |
| Identifiers | Identifier, IdentifierKind (18 kinds) | Distinct type per kind; random 128-bit IDs except the named `CheckId` (Q3) |
| Money and time | Paise, MoneyFieldPolicy, Quantity, CalendarDate, Instant | Signed paise with a per-field sign policy (Q2); UTC instants, IST display |
| Versioned shapes | VersionedShape, RuleSnapshot, CheckSetting, LabellingSettings, AccuracyRunResult | Unknown `schemaVersion` refused; C5 refuses unlisted fields |
| Interfaces | SessionDataOwner, ScheduledJob, BetaHandoverSink, BillReaderAdapter (+ PageReading, ReadValue, ReadLine, Position) | The four interfaces C6 and C3 fix |
| Registries | SessionKeyedEntity (12 entries), StandIn (7 entries) | Deletion list derived from the registry (Q5); stand-ins for Bolt 1 (Q1) |

The C7 to C14 operation signatures are not repeated here: `contract-summary.md` is their source, and each provider unit's Functional Design details its own shapes. This unit types them as written there, using the shapes above. Where this design tightens or extends a Contract Design shape (typed IDs, `intervalSeconds`, the source of the browser `message`, the idle sweep's scope, `NOT_IMPLEMENTED`), the change is listed with its consumers in `functional-spec.md`, section 11.

## Assumptions & Open Questions

- The Rs 100 crore magnitude bound on `Paise` is my choice: far above any hospital bill, and well within exact whole-number arithmetic. [assumption]
- The ID prefixes are my choice; they only need to be distinct and URL-safe. [assumption]
- An empty `SessionDataOwner` stand-in for feedback-insights is added to the skeleton so the deletion list can be derived from the registry from day one (rules BR5.8). Bolt 1 listed six stand-ins; this is a seventh, trivial one.

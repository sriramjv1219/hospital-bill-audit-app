# Entities — bill-analysis (U4)

bill-analysis owns the session's bill reading, the confirmed bill model and the check results (`inception/units-generation/unit-of-work.md`, U4). This file is the logical model of that data. It is technology-agnostic: Code Generation writes the types and stores from it. Shapes that cross a unit boundary keep the rules of the contracts unit (whole paise, ISO dates, typed IDs, `Result` everywhere) and extend the minimal shapes in `contracts/server/schemas/shapes.ts` additively.

The design is in three parts, as the unit definition suggests: **reading** (one result per page), the **bill model** (the case, its bill documents, lines, totals and supporting documents), and the **checks** (one run per check pass, one outcome per check).

## Sources

- Unit definition, boundaries and the R-01 answer (the rule snapshot is passed in): `inception/units-generation/unit-of-work.md`, U4.
- Stories and their order: `inception/units-generation/unit-of-work-story-map.md` (US3.1, US3.4 to US3.8, US3.10 to US3.12, US4.1 to US4.8, US8.3) and their acceptance criteria in `inception/user-stories/stories.md`.
- Entities and behaviour of BillReading, BillModel and CheckEngine: `inception/domain-design/components.md`; decisions ADR-005, ADR-006 and ADR-011 in `inception/domain-design/decisions.md`.
- Interface C10, adapter C3, `RuleSnapshot` (C6), money and date rules, time limits: `inception/contract-design/contract-summary.md`.
- Requirements FR3, FR5, FR6, FR7, FR8.1 to FR8.11, FR14.4, NFR4 to NFR6, NFR13: `inception/requirements-analysis/requirements.md`. The check catalogue and the 21 categories: PRD §13.6 and DP-17, read through the document library.
- Shared shapes and rules already built: the contracts unit's `construction/contracts/functional-design/entities.md` and `rules.md` (BR1 to BR10).
- Answers Q1 to Q8 in `functional-design-questions.md` in this folder, confirmed through the consolidated summary.

## Entity model (source of truth)

Logical types used below: `text`, `whole-number`, `decimal`, `fraction` (0 to 1), `boolean`, `paise` (whole paise, INR; sign per the contracts unit's money field policy), `calendar-date`, `instant` (UTC), `list<T>`, `map<K,V>`, the typed IDs of the contracts unit (`SessionId`, `FileId`, `PageId`, `CaseId`, `LineId`, `CorrectionId`, `ExtractionId`, `CheckRunId`, `CheckId`), and the types defined in this file. One new ID kind is added: `BillDocumentId` (prefix `bdc_`, random, session-scoped, never in a URL path).

```yaml
entities:
  # ======================================================================
  # Part 1: reading (BillReading)
  # ======================================================================
  - name: ExtractionResult
    description: "The reading of one page, kept as printed. One per page that case-processing passed to readPage. Values are never converted here; parsing happens when the bill model is built. Holds patient identifiers only so documents can be compared (DOC-03); they are never copied anywhere else."
    kind: session-entity
    identifier: extractionId
    attributes:
      - { name: extractionId, type: ExtractionId, required: true, unique: true }
      - { name: sessionId, type: SessionId, required: true }
      - { name: fileId, type: FileId, required: true, constraints: "a readPage input, supplied by case-processing from document-intake's pagesToProcess (change note in functional-spec.md section 16)" }
      - { name: pageId, type: PageId, required: true, unique: true, constraints: "one result per page; a re-read replaces it" }
      - { name: pageNumber, type: whole-number, required: true, min: 1, max: 1000, constraints: "a readPage input, as fileId; passed on to the adapter" }
      - { name: documentType, type: text, required: true, constraints: "document-intake's classification at the time of reading, for example final-bill, interim-bill, summary-bill, pharmacy-bill, implant-invoice, implant-sticker, package-letter, estimate, discharge-summary, investigation-report, payment-receipt, not-a-hospital-document" }
      - { name: state, type: text, required: true, allowed: [read, failed, unreadable] }
      - { name: failureCode, type: text, required: false, allowed: [READ_TIMEOUT, READ_REJECTED, SERVICE_UNAVAILABLE, INTERNAL], constraints: "present only when state is failed" }
      - { name: readerName, type: text, required: false, constraints: "present when the reader answered" }
      - { name: readerVersion, type: text, required: false }
      - { name: legibility, type: fraction, required: false }
      - { name: pageOfPage, type: "map<text, whole-number>", required: false, constraints: "keys current and total, when printed (for example Page 3 of 7)" }
      - { name: pageFingerprint, type: text, required: false, constraints: "SHA-256 over the reading's ordered values, used to spot an exact copy of a page; near copies are found by BR1.6; never over the image" }
      - { name: headerFields, type: "list<ReadValue>", required: true, constraints: "empty when state is not read" }
      - { name: lineRows, type: "list<ReadLine>", required: true }
      - { name: totals, type: "list<ReadValue>", required: true }
      - { name: dischargeSummaryFields, type: "list<ReadValue>", required: true }
      - { name: unreadLines, type: "list<UnreadLine>", required: true }
      - { name: readAt, type: instant, required: true }
    relationships:
      - { to: Session, cardinality: "many to 1", direction: "ExtractionResult -> Session (owned by session-privacy)" }
      - { to: UploadedFile, cardinality: "many to 1", direction: "ExtractionResult -> UploadedFile (owned by document-intake)" }

  - name: ReadValue
    description: "One value as printed with its reader confidence and position (C3, unchanged)."
    kind: value-type
    attributes:
      - { name: field, type: text, required: true }
      - { name: text, type: text, required: true, max: 2000 }
      - { name: confidence, type: fraction, required: true }
      - { name: position, type: Position, required: true }

  - name: UnreadLine
    description: "A line that could not be read, for example in Devanagari or another Indian script. It is listed for the family and kept out of every check (FR5.6)."
    kind: value-type
    attributes:
      - { name: position, type: Position, required: true }
      - { name: reason, type: text, required: true, allowed: [non-latin-script, illegible, reader-reported], constraints: "the reader's own reason text is mapped to one of these" }
      - { name: amountText, type: text, required: false, constraints: "the amount cell as printed, when the reader could read it" }

  # ======================================================================
  # Part 2: the bill model (BillModel)
  # ======================================================================
  - name: Case
    description: "The one case of a session, for one hospitalisation (FR3.1). Holds no patient name, UHID, phone, address or policy number. Every detail read from the documents carries its confidence and whether the family confirmed it."
    kind: session-entity
    identifier: caseId
    attributes:
      - { name: caseId, type: CaseId, required: true, unique: true }
      - { name: sessionId, type: SessionId, required: true, unique: true, constraints: "one case per session" }
      - { name: hospitalName, type: CaseField, required: false }
      - { name: hospitalCity, type: CaseField, required: false }
      - { name: admissionDate, type: CaseField, required: false, constraints: "calendar-date; an admission time is kept in admissionTime when printed" }
      - { name: admissionTime, type: CaseField, required: false, constraints: "time of day in IST, when printed; a comparison value only, outside the confirmation gate (BR3.11), used by DOC-04 and stated in LOS-01 facts" }
      - { name: dischargeDate, type: CaseField, required: false }
      - { name: dischargeTime, type: CaseField, required: false, constraints: "as admissionTime: outside the confirmation gate" }
      - { name: treatmentType, type: CaseField, required: false, allowed: [planned, emergency] }
      - { name: paymentMode, type: CaseField, required: false, allowed: [cashless, reimbursement, self-pay] }
      - { name: insurerOrTpa, type: CaseField, required: false }
      - { name: billStage, type: text, required: false, allowed: [still-in-hospital, at-discharge, already-paid], constraints: "from document-intake's 'When are you checking?' answer, or the family's later change" }
      - { name: patientAgeBand, type: text, required: false, constraints: "10-year band such as 30-39, derived from the printed age; the age itself is not kept (FR2.6)" }
      - { name: patientGender, type: text, required: false, allowed: [female, male, other] }
      - { name: detailsConfirmed, type: boolean, required: true, default: false, constraints: "BR3.11: the family has submitted the case details and no gate field is low and unconfirmed" }
      - { name: billStageMismatch, type: boolean, required: true, default: false, constraints: "true when the stage answer does not fit the bills, for example still-in-hospital with a final bill present" }
      - { name: caseTotal, type: paise, required: false, constraints: "the amount the case covers (BR3.6); absent when no bill total could be read" }
      - { name: unassessedAmount, type: paise, required: true, default: 0, constraints: "non-negative; sum over checked bill documents of their unassessed amount (BR3.8)" }
      - { name: ruleLibraryVersion, type: text, required: true, constraints: "of the snapshot the model was built with (BR8.1 of the contracts unit)" }
      - { name: referenceDataVersions, type: "map<text, text>", required: true }
      - { name: builtAt, type: instant, required: true }
    relationships:
      - { to: BillDocument, cardinality: "1 to many", direction: "Case -> BillDocument" }
      - { to: ClinicalSummary, cardinality: "1 to 0..1", direction: "Case -> ClinicalSummary" }
      - { to: PackageTerms, cardinality: "1 to 0..1", direction: "Case -> PackageTerms" }
      - { to: PaymentReceipt, cardinality: "1 to many", direction: "Case -> PaymentReceipt" }
      - { to: ImplantEvidence, cardinality: "1 to many", direction: "Case -> ImplantEvidence" }
      - { to: ConsistencyIssue, cardinality: "1 to many", direction: "Case -> ConsistencyIssue" }

  - name: CaseField
    description: "One case detail with where it came from and whether it is settled."
    kind: value-type
    attributes:
      - { name: value, type: text, required: false, constraints: "absent when no document holds it; the screen then shows 'Please fill in' (AC3.1.3)" }
      - { name: confidence, type: fraction, required: true, constraints: "1 once the family has confirmed or typed it" }
      - { name: source, type: text, required: true, allowed: [read, family, derived] }
      - { name: sourceFileId, type: FileId, required: false }
      - { name: confirmed, type: boolean, required: true, default: false }

  - name: BillDocument
    description: "One bill within the case (Q1 A): a final or interim hospital bill, a separate pharmacy bill, or another bill. Each keeps its own lines and totals, and the arithmetic checks run per bill document."
    kind: session-entity
    identifier: billDocumentId
    attributes:
      - { name: billDocumentId, type: BillDocumentId, required: true, unique: true }
      - { name: caseId, type: CaseId, required: true }
      - { name: fileIds, type: "list<FileId>", required: true, min: 1, constraints: "a bill photographed as several files is one bill document when the files share the bill number, or are pages of one document as document-intake ordered them" }
      - { name: role, type: text, required: true, allowed: [primary-hospital, interim-hospital, pharmacy, other-bill] }
      - { name: isSummaryBill, type: boolean, required: true, default: false, constraints: "section totals with no itemised lines, or classified summary-bill (DOC-01)" }
      - { name: billNumber, type: text, required: false }
      - { name: billDate, type: calendar-date, required: false }
      - { name: periodFrom, type: calendar-date, required: false, constraints: "interim bills: first date covered" }
      - { name: periodTo, type: calendar-date, required: false }
      - { name: checked, type: boolean, required: true, constraints: "false for reference-only interim bills at discharge (BR3.4)" }
      - { name: inCaseTotal, type: boolean, required: true }
      - { name: carriedInByLineId, type: LineId, required: false, constraints: "the primary bill's line that already carries this bill's total (BR3.7)" }
      - { name: unassessedAmount, type: paise, required: true, default: 0, constraints: "non-negative (BR3.8)" }
    relationships:
      - { to: BillLine, cardinality: "1 to many", direction: "BillDocument -> BillLine" }
      - { to: BillTotals, cardinality: "1 to 1", direction: "BillDocument -> BillTotals" }

  - name: BillLine
    description: "One charge line as read, with its standard description and category (FR5.2, FR6). Keeps the original text. Every amount, quantity, rate and date carries its confidence."
    kind: session-entity
    identifier: lineId
    attributes:
      - { name: lineId, type: LineId, required: true, unique: true }
      - { name: caseId, type: CaseId, required: true }
      - { name: billDocumentId, type: BillDocumentId, required: true }
      - { name: lineKey, type: text, required: true, unique: true, constraints: "stable identity across rebuilds: the bill number (else the file ID), page number and the line's position, so confirmations and corrections can be re-applied (BR3.2)" }
      - { name: order, type: whole-number, required: true, constraints: "order within its bill document, following page order (AC3.8.2)" }
      - { name: sourceFileId, type: FileId, required: true }
      - { name: sourcePage, type: whole-number, required: true, min: 1 }
      - { name: sourcePosition, type: Position, required: true, constraints: "of the first row when a line spans a page break" }
      - { name: lineKind, type: text, required: true, allowed: [charge, reversal, round-off, carry-in], default: charge }
      - { name: originalDescription, type: text, required: true, max: 2000 }
      - { name: standardDescription, type: text, required: false, constraints: "the catalogue entry's name; absent when unmatched" }
      - { name: catalogueEntryId, type: text, required: false, constraints: "an entry in the pinned snapshot's catalogue" }
      - { name: matchStatus, type: text, required: true, allowed: [code, name, keyword, unmatched, family] }
      - { name: category, type: Category, required: true }
      - { name: inclusionTag, type: text, required: false, allowed: [room, procedure, treatment], constraints: "from IRDAI List II, III or IV respectively (FR6.8)" }
      - { name: irdaiList, type: text, required: false, allowed: [II, III, IV], constraints: "never I (FR6.3)" }
      - { name: hospitalCode, type: text, required: false }
      - { name: billSection, type: text, required: false, constraints: "the printed section heading the line sits under" }
      - { name: serviceDate, type: ValueRead, required: false, constraints: "calendar-date" }
      - { name: serviceTime, type: ValueRead, required: false }
      - { name: quantity, type: ValueRead, required: false, constraints: "decimal with at most 3 decimal places, non-negative" }
      - { name: unit, type: text, required: false }
      - { name: unitRate, type: ValueRead, required: false, constraints: "paise, non-negative" }
      - { name: grossAmount, type: ValueRead, required: false, constraints: "paise, non-negative" }
      - { name: discount, type: ValueRead, required: false, constraints: "paise, non-negative, subtracted" }
      - { name: tax, type: ValueRead, required: false, constraints: "paise, non-negative" }
      - { name: netAmount, type: ValueRead, required: true, constraints: "paise, signed: negative only for reversal lines" }
      - { name: mrp, type: ValueRead, required: false, constraints: "paise per billed unit, when printed" }
      - { name: roomCategory, type: text, required: false, constraints: "room and ICU lines: the ward or room category named on the line or the section, for RM-02" }
      - { name: drugIdentity, type: DrugIdentity, required: false }
      - { name: implantDetails, type: ImplantDetails, required: false }
      - { name: feeType, type: text, required: false, allowed: [surgeon, assistant-surgeon, anaesthetist, consultant-visit, specialist-referral, other-fee] }
      - { name: doctor, type: text, required: false, constraints: "the doctor's name as printed; a professional's name, not a patient identifier" }
      - { name: confidence, type: fraction, required: true, constraints: "the lowest confidence among the line's values" }
      - { name: toConfirm, type: boolean, required: true, constraints: "true while any value is below its low line and unconfirmed (BR2.7)" }
      - { name: confirmed, type: boolean, required: true, default: false }
      - { name: correctedByUser, type: boolean, required: true, default: false }
    relationships:
      - { to: UploadedFile, cardinality: "many to 1", direction: "BillLine -> UploadedFile (owned by document-intake)" }
      - { to: CatalogueEntry, cardinality: "many to 0..1", direction: "BillLine -> CatalogueEntry (owned by rules-access, read from the snapshot)" }
      - { to: LineCorrection, cardinality: "1 to many", direction: "BillLine -> LineCorrection" }

  - name: ValueRead
    description: "A parsed value with what was printed, its confidence and its confirmation."
    kind: value-type
    attributes:
      - { name: value, type: "paise | decimal | calendar-date | text", required: false, constraints: "absent when the printed text did not parse unambiguously (BR2.1 to BR2.4)" }
      - { name: printed, type: text, required: true, max: 2000 }
      - { name: confidence, type: fraction, required: true, constraints: "the reader's confidence, set below the low line when parsing was ambiguous" }
      - { name: confirmed, type: boolean, required: true, default: false }

  - name: DrugIdentity
    description: "What a drug line is (FR6.2), from its catalogue entry."
    kind: value-type
    attributes:
      - { name: genericName, type: text, required: true }
      - { name: strength, type: text, required: false }
      - { name: dosageForm, type: text, required: false }
      - { name: brand, type: text, required: false }
      - { name: packSize, type: decimal, required: false, constraints: "units per billed unit, from the catalogue or the printed pack" }
      - { name: ceilingKey, type: text, required: false, constraints: "key into the NPPA ceiling list when the formulation is scheduled" }

  - name: ImplantDetails
    description: "What an implant line is (FR6.4), only as printed."
    kind: value-type
    attributes:
      - { name: deviceKind, type: text, required: false, allowed: [coronary-stent, knee-implant, other-implant] }
      - { name: make, type: text, required: false }
      - { name: model, type: text, required: false }
      - { name: batch, type: text, required: false }
      - { name: capKey, type: text, required: false, constraints: "key into the NPPA device-cap list" }

  - name: BillTotals
    description: "The printed totals of one bill document (FR5.3). Replaces the case-level totals in components.md, because each bill document has its own (Q1 A)."
    kind: session-entity
    identifier: billDocumentId
    attributes:
      - { name: billDocumentId, type: BillDocumentId, required: true, unique: true }
      - { name: sectionSubtotals, type: "list<SectionSubtotal>", required: true }
      - { name: grossTotal, type: ValueRead, required: false, constraints: "paise, signed" }
      - { name: discounts, type: ValueRead, required: false }
      - { name: discountRateStated, type: ValueRead, required: false, constraints: "a percentage, when the bill states one" }
      - { name: taxes, type: ValueRead, required: false }
      - { name: roundOff, type: ValueRead, required: false, constraints: "signed adjustment (Q4 A)" }
      - { name: netTotal, type: ValueRead, required: false, constraints: "the bill amount after discounts and round-off, when printed" }
      - { name: advances, type: ValueRead, required: false }
      - { name: insurerApproved, type: ValueRead, required: false }
      - { name: amountPaid, type: ValueRead, required: false }
      - { name: patientPayable, type: ValueRead, required: false, constraints: "paise, signed: a refund due is negative" }
      - { name: pageCarryForwards, type: "list<ValueRead>", required: true, constraints: "page totals or 'carried forward' amounts, for DOC-02" }

  - name: SectionSubtotal
    kind: value-type
    attributes:
      - { name: section, type: text, required: true }
      - { name: amount, type: ValueRead, required: true }

  - name: PaymentReceipt
    description: "One payment receipt (advance, deposit, payment or refund), for CAL-06 and DOC-08. Keyed by its file and position."
    kind: session-entity
    identifier: "fileId + position"
    attributes:
      - { name: caseId, type: CaseId, required: true }
      - { name: fileId, type: FileId, required: true }
      - { name: position, type: Position, required: true }
      - { name: receiptNumber, type: text, required: false }
      - { name: date, type: ValueRead, required: false }
      - { name: amount, type: ValueRead, required: true, constraints: "paise, non-negative" }
      - { name: kind, type: text, required: true, allowed: [advance, deposit, payment, refund, unknown] }

  - name: ClinicalSummary
    description: "What the discharge summary says (FR5.4). Read only from a discharge summary; never inferred from the bill."
    kind: session-entity
    identifier: caseId
    attributes:
      - { name: caseId, type: CaseId, required: true, unique: true }
      - { name: sourceFileId, type: FileId, required: true }
      - { name: diagnosis, type: "list<ValueRead>", required: true }
      - { name: procedures, type: "list<ValueRead>", required: true }
      - { name: procedureDates, type: "list<ValueRead>", required: true }
      - { name: icuPeriods, type: "list<DatePeriod>", required: true }
      - { name: wardPeriods, type: "list<DatePeriod>", required: true }
      - { name: implantsUsed, type: "list<ValueRead>", required: true }
      - { name: conditionAtDischarge, type: ValueRead, required: false }
      - { name: dischargeMedicines, type: "list<ValueRead>", required: true }
      - { name: admissionDate, type: ValueRead, required: false, constraints: "as the discharge summary prints it, for DOC-04" }
      - { name: dischargeDate, type: ValueRead, required: false }
      - { name: doctorsNamed, type: "list<text>", required: true }
      - { name: notedInvestigations, type: "list<text>", required: true, constraints: "investigations the summary mentions, for DUP-03" }
      - { name: signaturesPresent, type: text, required: true, allowed: [yes, no, not-reported], constraints: "not-reported when the reader does not report signatures (DOC-07)" }

  - name: DatePeriod
    kind: value-type
    attributes:
      - { name: from, type: ValueRead, required: true }
      - { name: to, type: ValueRead, required: false }

  - name: PackageTerms
    description: "The package as the hospital itself states it, on a package letter, an estimate or the bill (ADR-011). The kind of price decides PKG-01 (Q7 A)."
    kind: session-entity
    identifier: caseId
    attributes:
      - { name: caseId, type: CaseId, required: true, unique: true }
      - { name: sourceDocument, type: text, required: true, allowed: [package-letter, estimate, bill] }
      - { name: sourceFileId, type: FileId, required: true }
      - { name: packageName, type: ValueRead, required: false }
      - { name: priceKind, type: text, required: true, allowed: [fixed, estimate-range, estimate-approximate, not-stated] }
      - { name: packagePrice, type: ValueRead, required: false, constraints: "paise, non-negative; the fixed price, or the single estimate figure" }
      - { name: priceHigh, type: ValueRead, required: false, constraints: "upper figure of an estimate range" }
      - { name: packageDays, type: ValueRead, required: false }
      - { name: inclusions, type: "list<ValueRead>", required: true, constraints: "the hospital's own words only; empty when none are stated" }
      - { name: exclusions, type: "list<ValueRead>", required: true }

  - name: ImplantEvidence
    description: "An implant invoice or sticker (FR4.1), for DOC-05 and IMP-02. Keyed by its file and position."
    kind: session-entity
    identifier: "fileId + position"
    attributes:
      - { name: caseId, type: CaseId, required: true }
      - { name: fileId, type: FileId, required: true }
      - { name: position, type: Position, required: true }
      - { name: kind, type: text, required: true, allowed: [invoice, sticker] }
      - { name: make, type: ValueRead, required: false }
      - { name: model, type: ValueRead, required: false }
      - { name: batch, type: ValueRead, required: false }
      - { name: mrp, type: ValueRead, required: false }

  - name: LineCorrection
    description: "A change the family made to a line, or a confirmation of a value as read (FR5.8)."
    kind: session-entity
    identifier: correctionId
    attributes:
      - { name: correctionId, type: CorrectionId, required: true, unique: true }
      - { name: lineId, type: LineId, required: true }
      - { name: lineKey, type: text, required: true, constraints: "so it can be re-applied after a rebuild" }
      - { name: field, type: text, required: true, allowed: [description, serviceDate, quantity, unitRate, grossAmount, discount, tax, netAmount, category] }
      - { name: oldValue, type: text, required: true }
      - { name: newValue, type: text, required: true }
      - { name: kind, type: text, required: true, allowed: [correction, confirmation], constraints: "confirmation when newValue equals the value as read (BR5.6)" }
      - { name: correctedAt, type: instant, required: true }

  - name: ConsistencyIssue
    description: "Something the family should check before or alongside the findings (FR7.1, FR7.2). Extends the contracts unit's minimal shape (kind only) additively."
    kind: session-entity
    identifier: issueId
    attributes:
      - { name: issueId, type: text, required: true, unique: true, constraints: "deterministic: kind plus the keys it is about" }
      - { name: caseId, type: CaseId, required: true }
      - { name: kind, type: text, required: true, allowed: [possible-misread, identity-mismatch, date-mismatch, bill-stage-mismatch, duplicate-page, unmatched-line] }
      - { name: checkId, type: CheckId, required: false, constraints: "DOC-03 for identity-mismatch, DOC-04 for date-mismatch" }
      - { name: fileIds, type: "list<FileId>", required: true, constraints: "the documents it names; both documents for a mismatch (AC3.7.1)" }
      - { name: lineIds, type: "list<LineId>", required: true }
      - { name: fields, type: "list<text>", required: true, constraints: "the field names to confirm or compare, never their values" }
      - { name: resolved, type: boolean, required: true, default: false }

  - name: Category
    description: "The 21 standard categories (PRD DP-17; FR6.7). Every line has exactly one."
    kind: reference-list
    values: ["Room & Boarding", "ICU/HDU", "Nursing", "Professional Fees", "OT & Procedure", "Anaesthesia", "Pharmacy (drugs)", "Medical Consumables", "Implants & Devices", "Laboratory", "Radiology & Imaging", "Other Diagnostics", "Blood & Blood Products", "Physiotherapy & Allied", "Diet & Nutrition", "Package", "Administrative & Registration", "Non-medical/Personal", "Taxes", "Discounts/Adjustments", "Other"]

  # ======================================================================
  # Part 3: the checks (CheckEngine)
  # ======================================================================
  - name: CheckRun
    description: "One pass of the checks over the bill model with one pinned snapshot. A re-run after a confirmation or a fix is a new run with the next run number."
    kind: session-entity
    identifier: checkRunId
    attributes:
      - { name: checkRunId, type: CheckRunId, required: true, unique: true }
      - { name: sessionId, type: SessionId, required: true }
      - { name: runNumber, type: whole-number, required: true, min: 1 }
      - { name: purpose, type: text, required: true, allowed: [first-look, full], constraints: "first-look while any value is still to confirm; full otherwise (BR6.6)" }
      - { name: ruleLibraryVersion, type: text, required: true }
      - { name: referenceDataVersions, type: "map<text, text>", required: true }
      - { name: inputDigest, type: text, required: true, constraints: "SHA-256 over the canonical confirmed bill model the checks read (BR6.11)" }
      - { name: startedAt, type: instant, required: true }
      - { name: completedAt, type: instant, required: false }
    relationships:
      - { to: CheckOutcome, cardinality: "1 to many", direction: "CheckRun -> CheckOutcome" }

  - name: CheckOutcome
    description: "One check's result in one run. Extends the contracts unit's minimal shape additively. Shadow outcomes are recorded and never reach the family (AC8.3.1)."
    kind: session-entity
    identifier: "checkRunId + checkId"
    attributes:
      - { name: checkRunId, type: CheckRunId, required: true }
      - { name: checkId, type: CheckId, required: true }
      - { name: stateAtRun, type: text, required: true, allowed: [live, shadow] }
      - { name: outcome, type: text, required: true, allowed: [finding, no-finding, could-not-run] }
      - { name: reasonNotRun, type: text, required: false, allowed: [missing-document, missing-data, page-unreadable, awaiting-confirmation, no-reference-data, units-not-comparable, not-applicable-at-stage, internal-error], constraints: "present only when outcome is could-not-run" }
      - { name: missingInput, type: text, required: false, constraints: "what is missing, as a key: for example discharge-summary, package-letter-or-estimate, implant-invoice-or-sticker, admission-date, nppa-ceiling-list" }
      - { name: results, type: "list<CheckResult>", required: true, constraints: "non-empty only when outcome is finding" }
      - { name: note, type: text, required: false, max: 64, constraints: "kept from the minimal shape; unused by real checks" }

  - name: CheckResult
    description: "One thing a check found, with everything findings-report needs to build a finding and its evidence (FR8.12, NFR5). Findings-report groups and words them; bill-analysis never words them for the family."
    kind: value-type
    attributes:
      - { name: resultKey, type: text, required: true, constraints: "deterministic from the check and the lines or documents it is about, so the same input gives the same key (NFR6)" }
      - { name: kind, type: text, required: true, allowed: [finding, guidance] }
      - { name: suggestedClass, type: text, required: true, allowed: [likely-error, worth-asking, explained] }
      - { name: confidence, type: text, required: true, allowed: [high, medium, low] }
      - { name: whoToAsk, type: text, required: true, allowed: [ask-the-hospital, you-can-sort-this-out, explained] }
      - { name: lineRefs, type: "list<LineRef>", required: true }
      - { name: documentRefs, type: "list<FileId>", required: true }
      - { name: billed, type: paise, required: false }
      - { name: expected, type: paise, required: false }
      - { name: difference, type: paise, required: false }
      - { name: affectedAmount, type: paise, required: true, constraints: "non-negative; 0 for guidance" }
      - { name: reference, type: ReferenceUsed, required: false }
      - { name: facts, type: "map<text, text>", required: true, constraints: "named values the explanation needs, for example daysBilled, daysOfStay, convention, rates; values are numbers, dates or keys, never bill text" }
      - { name: settlingDocument, type: text, required: false, constraints: "the document that would settle it, for example implant-invoice (FR9.8, AC4.8.3)" }

  - name: LineRef
    kind: value-type
    attributes:
      - { name: lineId, type: LineId, required: true }
      - { name: billDocumentId, type: BillDocumentId, required: true }
      - { name: page, type: whole-number, required: true }
      - { name: position, type: Position, required: true }

  - name: ReferenceUsed
    description: "The reference behind a price or package finding. Only lists allowed as a reason may appear (BR6.12)."
    kind: value-type
    attributes:
      - { name: list, type: text, required: true, allowed: [printed-mrp, nppa-ceiling, nppa-device-cap, irdai-lists, package-terms, receipt] }
      - { name: version, type: text, required: true, constraints: "the reference-data version from the snapshot, or 'as printed' for printed MRP and the hospital's own documents" }
      - { name: itemKey, type: text, required: false }
      - { name: value, type: paise, required: false }

  - name: CheckDefinitionInCode
    description: "The checks this unit builds now (Q8 A). Each is code; its state and numbers come from the snapshot (ADR-006). Class and confidence below are the check's own; a check marked \"per result\" decides per result as the rules say."
    kind: reference-list
    attributes:
      - { name: checkId, type: CheckId, required: true, unique: true }
      - { name: family, type: text, required: true }
      - { name: wave, type: text, required: true, allowed: [launch, guidance, shadow] }
      - { name: inputs, type: "list<text>", required: true }
      - { name: suggestedClass, type: text, required: true }
      - { name: confidence, type: text, required: true }
    values:
      - { checkId: CAL-01, family: CAL, wave: launch, inputs: [itemised-bill], suggestedClass: likely-error, confidence: high }
      - { checkId: CAL-02, family: CAL, wave: launch, inputs: [itemised-bill], suggestedClass: likely-error, confidence: high }
      - { checkId: CAL-03, family: CAL, wave: launch, inputs: [bill], suggestedClass: likely-error, confidence: high }
      - { checkId: CAL-04, family: CAL, wave: launch, inputs: [bill], suggestedClass: likely-error, confidence: high }
      - { checkId: CAL-06, family: CAL, wave: launch, inputs: [bill, payment-receipt], suggestedClass: likely-error, confidence: high }
      - { checkId: CAL-07, family: CAL, wave: launch, inputs: [bill], suggestedClass: likely-error, confidence: high }
      - { checkId: DUP-01, family: DUP, wave: launch, inputs: [itemised-bill], suggestedClass: "per result: likely-error or worth-asking", confidence: "high or medium" }
      - { checkId: DUP-06, family: DUP, wave: launch, inputs: [itemised-bill, pharmacy-bill], suggestedClass: likely-error, confidence: high }
      - { checkId: DUP-07, family: DUP, wave: launch, inputs: [final-bill, interim-bill], suggestedClass: likely-error, confidence: high }
      - { checkId: LOS-01, family: LOS, wave: launch, inputs: [itemised-bill, admission-date, discharge-date], suggestedClass: likely-error, confidence: high }
      - { checkId: LOS-03, family: LOS, wave: launch, inputs: [itemised-bill, admission-date], suggestedClass: likely-error, confidence: high }
      - { checkId: RM-02, family: RM, wave: launch, inputs: [itemised-bill], suggestedClass: likely-error, confidence: high }
      - { checkId: RX-01, family: RX, wave: launch, inputs: [pharmacy-lines-with-mrp], suggestedClass: likely-error, confidence: high }
      - { checkId: RX-02, family: RX, wave: launch, inputs: [pharmacy-lines, nppa-ceiling-list], suggestedClass: likely-error, confidence: high }
      - { checkId: RX-03, family: RX, wave: launch, inputs: [pharmacy-lines], suggestedClass: likely-error, confidence: high }
      - { checkId: CON-04, family: CON, wave: launch, inputs: [consumable-lines-with-mrp], suggestedClass: likely-error, confidence: high }
      - { checkId: IMP-02, family: IMP, wave: launch, inputs: [implant-lines, implant-invoice-or-sticker, nppa-device-cap-list], suggestedClass: likely-error, confidence: high }
      - { checkId: PKG-01, family: PKG, wave: launch, inputs: [package-line, package-letter-or-estimate], suggestedClass: "per result: likely-error or worth-asking", confidence: "high or medium" }
      - { checkId: DOC-01, family: DOC, wave: guidance, inputs: [bill], suggestedClass: explained, confidence: high }
      - { checkId: DOC-02, family: DOC, wave: guidance, inputs: [bill], suggestedClass: explained, confidence: high }
      - { checkId: DOC-03, family: DOC, wave: guidance, inputs: [bill, discharge-summary], suggestedClass: worth-asking, confidence: medium }
      - { checkId: DOC-04, family: DOC, wave: guidance, inputs: [bill, discharge-summary], suggestedClass: worth-asking, confidence: medium }
      - { checkId: DOC-05, family: DOC, wave: guidance, inputs: [implant-lines], suggestedClass: explained, confidence: high }
      - { checkId: DOC-06, family: DOC, wave: guidance, inputs: [pharmacy-lines], suggestedClass: explained, confidence: high }
      - { checkId: DOC-07, family: DOC, wave: guidance, inputs: [discharge-summary], suggestedClass: explained, confidence: high }
      - { checkId: DOC-08, family: DOC, wave: guidance, inputs: [bill, payment-receipt], suggestedClass: worth-asking, confidence: medium }
      - { checkId: DUP-03, family: DUP, wave: shadow, inputs: [itemised-bill, discharge-summary], suggestedClass: worth-asking, confidence: medium }
      - { checkId: DUP-04, family: DUP, wave: shadow, inputs: [itemised-bill], suggestedClass: worth-asking, confidence: medium }
      - { checkId: DUP-05, family: DUP, wave: shadow, inputs: [package-line, itemised-bill], suggestedClass: worth-asking, confidence: medium }
      - { checkId: PKG-02, family: PKG, wave: shadow, inputs: [package-terms-inclusions, itemised-bill], suggestedClass: worth-asking, confidence: medium }
      - { checkId: PKG-03, family: PKG, wave: shadow, inputs: [package-terms-days, admission-date, discharge-date], suggestedClass: worth-asking, confidence: medium }
      - { checkId: CLN-01, family: CLN, wave: shadow, inputs: [itemised-bill, patient-age-band-or-gender, item-profile-restrictions], suggestedClass: worth-asking, confidence: low }
      - { checkId: CON-03, family: CON, wave: shadow, inputs: [consumable-lines, days-of-stay, typical-consumable-quantities], suggestedClass: worth-asking, confidence: low }

  - name: AnalysisSettings
    description: "The numbers this unit reads from the snapshot's check thresholds and reference items (ADR-006). Named here so rules-access publishes them; starting values are the ones agreed in Q3 to Q5. A missing setting makes the checks that need it \"could not run — no reference data\", never a default guessed in code, except where a starting value is listed as the code default."
    kind: value-type
    attributes:
      - { name: lowConfidenceNumbers, type: fraction, required: true, default: 0.85, constraints: "amounts, quantities, rates, dates and times (Q3 A)" }
      - { name: lowConfidenceText, type: fraction, required: true, default: 0.70, constraints: "descriptions and names (Q3 A)" }
      - { name: pageLegibilityMin, type: fraction, required: true, default: 0.40, constraints: "below it a page is unreadable and gives no lines; tuned at the reader trial" }
      - { name: calculationTolerancePaise, type: whole-number, required: true, default: 100, constraints: "the CAL checks, PKG-01 and total matching for carried-in bills and DUP-07 (Q4 A); not price checks" }
      - { name: priceTolerancePaise, type: whole-number, required: true, default: 0, constraints: "per-unit price and rate comparisons: RX-01 to RX-03, CON-04, IMP-02, RM-02; 0 means any amount above the limit counts, as AC4.5.1 and AC4.6.1 say" }
      - { name: nearDuplicatePageShare, type: fraction, required: true, default: 0.90, constraints: "share of line rows that must match for two pages to be one page (BR1.6)" }
      - { name: dayConvention, type: text, required: true, default: calendar-days-inclusive, allowed: [calendar-days-inclusive], constraints: "Q5 A; other conventions are added by a release" }
      - { name: maxConsultantVisitsPerDay, type: whole-number, required: false, constraints: "DUP-04; no production value until rules-access sets one; test snapshots use 1" }
      - { name: repeatInvestigationWindowDays, type: whole-number, required: false, constraints: "DUP-03; no production value until rules-access sets one; test snapshots use 3" }
      - { name: gstOnCeilingPrices, type: "map<text, decimal>", required: false, constraints: "GST rate by ceiling-list key, for RX-02 and IMP-02 (marked to validate)" }

  - name: LabelledBill
    description: "The input of runChecksOnLabelled (accuracy-runner only). The confirmed bill model in a portable form, with no session and no patient identifiers, so check precision is measured apart from reading accuracy."
    kind: file-shape
    attributes:
      - { name: schemaVersion, type: whole-number, required: true, constraints: "readers refuse an unknown version (BR4.1 of the contracts unit)" }
      - { name: testBillId, type: text, required: true }
      - { name: case, type: "Case without sessionId, caseId and versions; every CaseField confirmed", required: true }
      - { name: billDocuments, type: "list<BillDocument with its BillLine and BillTotals, every value confirmed>", required: true }
      - { name: paymentReceipts, type: "list<PaymentReceipt>", required: true }
      - { name: clinicalSummary, type: ClinicalSummary, required: false }
      - { name: packageTerms, type: PackageTerms, required: false }
      - { name: implantEvidence, type: "list<ImplantEvidence>", required: true }

  - name: CatalogueEntryAsRead
    description: "What this unit needs from each entry of the snapshot's catalogue (owned by rules-access, U9). Listed so U9's Functional Design publishes these fields; additive to the snapshot's free-form catalogue map."
    kind: value-type
    attributes:
      - { name: entryId, type: text, required: true, unique: true }
      - { name: name, type: text, required: true }
      - { name: aliases, type: "list<text>", required: true, constraints: "known spellings and abbreviations" }
      - { name: hospitalCodes, type: "list<text>", required: true, constraints: "item codes seen on bills, each with the hospital it was seen at" }
      - { name: category, type: Category, required: true }
      - { name: kind, type: text, required: true, allowed: [drug, consumable, implant, fee, room, service, investigation, administrative, other] }
      - { name: irdaiList, type: text, required: false, allowed: [II, III, IV] }
      - { name: maxPerDay, type: whole-number, required: false, constraints: "1 marks an item billed at most once a day (Q6 A)" }
      - { name: drug, type: DrugIdentity, required: false }
      - { name: implant, type: ImplantDetails, required: false }
      - { name: profileRestriction, type: "map<text, text>", required: false, constraints: "for CLN-01: gender or age bands the item fits" }
```

## Summary

| Part | Entities | Notes |
|---|---|---|
| Reading | ExtractionResult (with ReadValue, UnreadLine) | One per page, as printed; identifiers kept only for document comparison |
| Bill model | Case (CaseField), BillDocument, BillLine (ValueRead, DrugIdentity, ImplantDetails), BillTotals, PaymentReceipt, ClinicalSummary, PackageTerms, ImplantEvidence, LineCorrection, ConsistencyIssue, Category | Several bill documents per case (Q1 A); every value carries confidence and confirmation |
| Checks | CheckRun, CheckOutcome, CheckResult (LineRef, ReferenceUsed), CheckDefinitionInCode (33 checks), AnalysisSettings | 18 launch, 8 guidance and 7 shadow checks (Q8 A); states, thresholds and both tolerances from the snapshot |
| Cross-unit shapes | LabelledBill (for U12), CatalogueEntryAsRead (from U9) | Versioned file shape; fields rules-access must publish |

Changes against `components.md` and the contracts unit, all additive:
- BillDocument, PaymentReceipt and ImplantEvidence are new children of Case; BillTotals moves from the case to each bill document (Q1 A). The session-keyed entity registry gains the three new children under Case, and the ID kinds gain `BillDocumentId`.
- Case gains admission and discharge times, the bill stage, the patient's age band and gender (needed by CLN-01 and by feedback-insights' consented record under FR2.6), the case total and the unassessed amount.
- ExtractionResult, CheckOutcome, ConsistencyIssue, CaseView and LineView extend the minimal shapes in the contracts unit with the fields above; the fields that already exist keep their meaning.

## Assumptions & Open Questions

- The catalogue fields in CatalogueEntryAsRead and the settings in AnalysisSettings must be published by rules-access (U9). Until U9 is built, the checks read them from a fixture snapshot (`inception/delivery-planning/bolt-plan.md`, Bolt 7 and Bolt 9).
- NPPA ceiling prices are taken to be published without GST, so GST is added before comparing (to validate against the NPPA notification format when the reference data is loaded, US8.4).
- `pageLegibilityMin` starts at 0.40, the low-confidence lines at 0.85 and 0.70 and the near-duplicate share at 0.90; all four are revisited after the reader trial (OQ8).
- `priceTolerancePaise` starts at 0, so a price even one paisa above its MRP, ceiling or cap is reported, as the stories say. The ₹1.00 tolerance agreed in Q4 applies to the calculation checks only.
- Whether a reader reports signatures on a discharge summary is unknown until the reader trial; until then DOC-07 reports signatures as "could not check".

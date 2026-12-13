# Entities — feedback-insights (U7)

feedback-insights keeps three things during a session: the family's rating of each finding, their answer to "What do you plan to do next?" and the flag that stops the Insurance Check being counted twice. It also keeps one total across all sessions, the Insurance Check count. With storage consent, it builds one de-identified record when the session closes and keeps it in a store apart from session data for 90 days (`inception/units-generation/unit-of-work.md`, U7; ADR-008). This file is the logical model of that data. It is technology-agnostic: the stores are chosen with hosting (OQ2).

Session-keyed data (FindingRating, PlanAnswer, InterestClickFlag, RecordWriteToken) is deleted with the session through `deleteSessionData`. The Insurance Check total, the stored records and the deletion run history are not session-keyed. Nothing in them leads back to a session.

## Sources

- Unit definition, owned entities and boundaries: `inception/units-generation/unit-of-work.md`, U7. Stories: `inception/units-generation/unit-of-work-story-map.md` (US6.4, US6.5, US6.6, US7.2, US7.7), with their acceptance criteria in `inception/user-stories/stories.md`.
- Behaviour and entities of Feedback and ConsentedInsights: `inception/domain-design/components.md`; ADR-008 in `inception/domain-design/decisions.md`.
- Interface C12, the family routes in C1 (`/findings/{findingId}/rating`, `/plan`, `/insurance-interest`, `PlanAnswer`), `ScheduledJob` and `SessionDataOwner` (C6), the time limits and the error codes: `inception/contract-design/contract-summary.md`.
- Requirements FR1.4, FR2.4 to FR2.6, FR2.9, FR12.1 to FR12.4 and NFR8: `inception/requirements-analysis/requirements.md`.
- What the close-time extracts hold: bill-analysis `consentedExtract` (`units/bill-analysis/views/views.ts`, `consentedExtractOf`; `CaseView` and `LineView` in `contracts/server/schemas/shapes.ts`) and findings-report `consentedExtract` (`ConsentedFinding` in `contracts/server/schemas/reportContent.ts`).
- The reference lists of the rule library: `construction/rules-access/functional-design/entities.md` (ReferenceItem).
- The session-keyed entity registry: `contracts/server/registry/sessionKeyed.ts`. The categories: `contracts/server/vocabulary/vocabulary.ts`.
- Answers Q1 to Q6 and Q4a, and the decisions applied directly, in `functional-design-questions.md` in this folder, confirmed through the consolidated summary. The repair choices after review iteration 1 (R-02: known-term lists), in `reviews/review-01.md` and the decision log.

## Entity model (source of truth)

Logical types used below: `text`, `whole-number`, `boolean`, `paise` (whole paise, INR, never a decimal), `decimal` (a quantity), `year-month`, `instant` (UTC), `list<T>`, and the contracts unit's typed IDs (`SessionId`, `FindingId`, `LineId`, `CheckId`). `Category` is the contracts unit's standard category list.

```yaml
entities:
  # ======================================================================
  # Part 1: session-keyed data (deleted with the session)
  # ======================================================================
  - name: FindingRating
    description: "The family's current rating of one finding in this session. Only the latest answer is kept; clearing a rating deletes the row."
    kind: session-keyed
    identifier: "sessionId + findingId"
    attributes:
      - { name: sessionId, type: SessionId, required: true }
      - { name: findingId, type: FindingId, required: true, constraints: "a finding of this session's current report (BR1.2)" }
      - { name: rating, type: text, required: true, allowed: [helpful, not-helpful, wrong] }
      - { name: fixedReason, type: text, required: false, constraints: "a code from RatingReason that belongs to the rating; never set for helpful (BR1.3)" }
    relationships:
      - { to: Session, cardinality: "many-to-1", direction: "outward", constraints: "owned by session-privacy; by ID only" }
      - { to: Finding, cardinality: "0..1 per finding", direction: "outward", constraints: "owned by findings-report; by ID only" }
    constraints:
      - "At most one row per session and finding (BR1.4)."
      - "No free text; no time is kept on the row."

  - name: PlanAnswer
    description: "The family's current answer to 'What do you plan to do next?' in this session. Only the latest answer is kept."
    kind: session-keyed
    identifier: "sessionId"
    attributes:
      - { name: sessionId, type: SessionId, required: true }
      - { name: answer, type: text, required: true, allowed: [talk-to-billing-desk, ask-family-or-adviser, pay-as-billed, not-decided, something-else], constraints: "a PlanChoice code (BR2.1)" }
    relationships:
      - { to: Session, cardinality: "1..1", direction: "outward" }
    constraints:
      - "At most one row per session."

  - name: InterestClickFlag
    description: "Marks that this session has already been counted in the Insurance Check total, so a second click does not count again."
    kind: session-keyed
    identifier: "sessionId"
    attributes:
      - { name: sessionId, type: SessionId, required: true }
    relationships:
      - { to: Session, cardinality: "1..1", direction: "outward" }
    constraints:
      - "Holds nothing but the session ID; no time is kept (AC6.6.3)."

  - name: RecordWriteToken
    description: "The record ID chosen for this session's consented record. Every store attempt for the session, including session-privacy's retries and a resumed endSession, writes under this one ID, so the record is stored at most once (BR5.9)."
    kind: session-keyed
    identifier: "sessionId"
    attributes:
      - { name: sessionId, type: SessionId, required: true }
      - { name: recordId, type: text, required: true, constraints: "the StoredCaseRecord.recordId; saved once with an atomic insert-if-absent inside the late-write guard, so the first attempt's ID wins (BR4.1, BR5.9)" }
    relationships:
      - { to: Session, cardinality: "1..1", direction: "outward" }
    constraints:
      - "Lives only in the session store, which already holds the whole bill and is deleted with the session seconds later (BR4.2). The record store never holds the session ID, so nothing in the record store leads back to the session (ADR-008)."
      - "Never logged."
      - "A new session-keyed entity: added to the registry in contracts (change note CN-FI2)."

  # ======================================================================
  # Part 2: the Insurance Check total (not session-keyed)
  # ======================================================================
  - name: InsuranceInterestTotal
    description: "One count of Insurance Check clicks across all sessions (FR12.4). There is exactly one row."
    kind: aggregate
    identifier: "the single row"
    attributes:
      - { name: count, type: whole-number, required: true, min: 0, default: 0, constraints: "increased by exactly 1 in one atomic step (BR3.3)" }
    constraints:
      - "No session ID, case ID, payment mode, time or any other field (AC6.6.2)."

  # ======================================================================
  # Part 3: the consented-record store (not session-keyed)
  # ======================================================================
  - name: StoredCaseRecord
    description: "One de-identified record of a consented session, kept for quality work and deleted 90 days after it was stored. It has no link back to the session (ADR-008)."
    kind: stored-record
    identifier: "recordId"
    attributes:
      - { name: recordId, type: text, required: true, constraints: "128 random bits; derived from nothing in the session; never logged (BR5.9, BR8.2)" }
      - { name: schemaVersion, type: whole-number, required: true, allowed: [1], constraints: "a reader refuses a version it does not know (contract ownership rules)" }
      - { name: storedHour, type: instant, required: true, constraints: "the storing time rounded down to the whole hour (BR6.1); minutes and seconds are always zero" }
      - { name: deleteBy, type: instant, required: true, constraints: "storedHour plus exactly 90 days (BR6.2); the record schema refuses any other value" }
      - { name: hospital, type: text, required: false, max: 200, constraints: "scrubbed (BR5.6); left out when absent or still identifier-like" }
      - { name: city, type: text, required: false, max: 100, constraints: "scrubbed (BR5.6)" }
      - { name: ageBand, type: text, required: false, constraints: "a 10-year band such as 30-39 (BR5.7); the age itself is never kept" }
      - { name: gender, type: text, required: false, allowed: [female, male, other] }
      - { name: admissionMonth, type: year-month, required: false, constraints: "from the admission date; left out when that date is missing or does not parse (BR5.4)" }
      - { name: lengthOfStay, type: whole-number, required: false, min: 0, constraints: "days from admission to discharge, 0 for a same-day stay; left out when either date is missing (BR5.4)" }
      - { name: procedures, type: "list<text>", required: true, max: 10, constraints: "standard names from the rule library's procedure-term list only (BR5.14); never text as read; empty when none matched" }
      - { name: diagnoses, type: "list<text>", required: true, max: 10, constraints: "standard names from the rule library's diagnosis-term list only (BR5.14); never text as read" }
      - { name: proceduresNotOnList, type: whole-number, required: true, min: 0, constraints: "how many procedures read from the clinical summary matched no listed term (BR5.14)" }
      - { name: diagnosesNotOnList, type: whole-number, required: true, min: 0, constraints: "how many diagnoses matched no listed term (BR5.14)" }
      - { name: planAnswer, type: text, required: false, constraints: "a PlanChoice code; left out when the family did not answer" }
      - { name: lines, type: "list<RecordLine>", required: true, constraints: "the checked bill lines in bill and line order" }
      - { name: findings, type: "list<RecordFinding>", required: true }
    relationships:
      - { to: RecordLine, cardinality: "1-to-many", direction: "inward", constraints: "held inside the record" }
      - { to: RecordFinding, cardinality: "1-to-many", direction: "inward", constraints: "held inside the record" }
    constraints:
      - "Holds only the fields listed here and in RecordLine and RecordFinding (AC7.2.3); no session ID, case ID, line ID, finding ID, calendar date, bill text, patient identifier or mark."
      - "Written whole or not at all (BR5.10)."
      - "Kept encrypted at rest in a store apart from session data (ADR-008)."
      - "Never served and never counted from its deleteBy time on (BR6.3)."

  - name: RecordLine
    description: "One bill line inside a stored record, without its bill text."
    kind: value-object
    identifier: "lineRef within the record"
    attributes:
      - { name: lineRef, type: text, required: true, constraints: "L1, L2, ... in line order; local to this record (BR5.2)" }
      - { name: description, type: text, required: true, constraints: "the standard catalogue description when the line was matched, otherwise 'Unmatched <category> line' (BR5.5); never the description as read" }
      - { name: category, type: Category, required: true }
      - { name: lineKind, type: text, required: false, allowed: [charge, reversal, round-off, carry-in] }
      - { name: dayOfStay, type: text, required: true, constraints: "'1', '2', ... for days of the stay, 'before-admission' or 'unknown' (BR5.3)" }
      - { name: quantity, type: decimal, required: false, constraints: "left out when it does not parse as a number (BR5.8)" }
      - { name: unitRate, type: paise, required: false, constraints: "BR5.8" }
      - { name: grossAmount, type: paise, required: false, constraints: "BR5.8" }
      - { name: discount, type: paise, required: false, constraints: "BR5.8" }
      - { name: tax, type: paise, required: false, constraints: "BR5.8" }
      - { name: netAmount, type: paise, required: false, constraints: "BR5.8; required in the session, but left out here when it does not parse" }

  - name: RecordFinding
    description: "One finding inside a stored record, with the family's final rating."
    kind: value-object
    identifier: "findingRef within the record"
    attributes:
      - { name: findingRef, type: text, required: true, constraints: "F1, F2, ... in the order findings-report gives them (BR5.2)" }
      - { name: checkIds, type: "list<CheckId>", required: true, min: 1, max: 20 }
      - { name: category, type: Category, required: true }
      - { name: findingClass, type: text, required: true, allowed: [likely-error, worth-asking, explained] }
      - { name: confidence, type: text, required: true, allowed: [high, medium, low] }
      - { name: affectedAmount, type: paise, required: true }
      - { name: route, type: text, required: true, allowed: [ask-the-hospital, explained-no-billing-concern, complex-professional-advice, you-can-sort-this-out] }
      - { name: lineRefs, type: "list<text>", required: true, constraints: "the record-local refs of the finding's lines; a line ID with no matching line is dropped" }
      - { name: rating, type: text, required: false, allowed: [helpful, not-helpful, wrong] }
      - { name: ratingReason, type: text, required: false, constraints: "a RatingReason code; only with a rating it belongs to" }
    constraints:
      - "No mark ('Will ask' or 'Not pursuing') is kept (Q6 A; BR5.11)."

  - name: DeletionRun
    description: "The result of one run of the consented-record deletion job, for the operations view. Holds counts only."
    kind: operational
    identifier: "ranAt"
    attributes:
      - { name: ranAt, type: instant, required: true }
      - { name: recordsDeleted, type: whole-number, required: true, min: 0 }
      - { name: status, type: text, required: true, allowed: [succeeded, failed] }
    constraints:
      - "Kept for 30 days, then removed by the same job (BR6.6)."
      - "No record ID or record content."

  # ======================================================================
  # Part 4: fixed lists (part of the design, not stored data)
  # ======================================================================
  - name: PlanChoice
    description: "The fixed choices for 'What do you plan to do next?' (Q1 A). Settles the C1 PlanAnswer open question."
    kind: fixed-list
    values:
      - { code: talk-to-billing-desk, label: "Talk to the hospital's billing desk" }
      - { code: ask-family-or-adviser, label: "Ask a family member or adviser for help" }
      - { code: pay-as-billed, label: "Pay the bill as it is" }
      - { code: not-decided, label: "Not decided yet" }
      - { code: something-else, label: "Something else" }

  - name: RatingReason
    description: "The optional fixed reasons for a rating (Q2 A). Helpful takes no reason."
    kind: fixed-list
    values:
      - { code: amount-wrong, rating: wrong, label: "The amount is wrong" }
      - { code: not-on-my-bill, rating: wrong, label: "This charge is not on my bill" }
      - { code: read-wrongly, rating: wrong, label: "The bill was read wrongly" }
      - { code: hospital-explained, rating: wrong, label: "The hospital already explained this" }
      - { code: wrong-other, rating: wrong, label: "Something else" }
      - { code: hard-to-understand, rating: not-helpful, label: "Hard to understand" }
      - { code: already-knew, rating: not-helpful, label: "I already knew this" }
      - { code: too-small, rating: not-helpful, label: "Too small to ask about" }
      - { code: not-helpful-other, rating: not-helpful, label: "Something else" }
```

## Summary

| Entity | Kind | Kept where | Deleted when |
|---|---|---|---|
| FindingRating | session-keyed | session store | the session ends |
| PlanAnswer | session-keyed | session store | the session ends |
| InterestClickFlag | session-keyed | session store | the session ends |
| RecordWriteToken | session-keyed | session store | the session ends (seconds after the store) |
| InsuranceInterestTotal | aggregate | its own single row | never; it holds only a number |
| StoredCaseRecord, with RecordLine and RecordFinding | stored record | consented-record store, encrypted at rest | 90 days after its storing hour |
| DeletionRun | operational | operations store | after 30 days |
| PlanChoice, RatingReason | fixed lists | code (contracts vocabulary) | — |

The family screens show the labels; the stores and the API keep the codes. Labels are English for launch; the codes do not change when wording is translated.

## Assumptions & Open Questions

- [assumption] The record store is separate from the session store and encrypted at rest; which product is chosen with hosting (OQ2). Nothing in this model depends on the choice.
- [assumption] The store keeps no write time of its own that can be read back next to a record (for example a row's last-modified time). If the chosen store keeps one, NFR Design hides or rounds it, because it would weaken the hour rounding (BR6.1).
- [assumption] The Insurance Check total keeps no write time either; the same NFR Design check applies to it (AC6.6.2).
- [assumption] The procedure-term and diagnosis-term lists are new reference data in the rule library, built from public sources (D22). Until they are filled, most procedures and diagnoses are counted as not on the list and not kept by name. Quality grouping by procedure is thin until then.
- Open, for counsel with ADR-008: hospital and city remain free text read from the bill header, after the scrub in BR5.6. A patient name is not expected there, but the scrub cannot prove its absence the way the term lists do for procedures and diagnoses. Keeping hospital and exact procedure for rare combinations also remains the accepted ADR-008 risk; the threshold of 5 in the quality view (BR7.3) limits what is shown, not what is stored.

# Entities — findings-report (U6)

findings-report turns the live check results of a session into findings, and builds the first look, the Audit Report content, the Billing Desk Summary, the letters, the escalation ladder and the tips. It also owns the wording guard (`inception/units-generation/unit-of-work.md`, U6). This file is the logical model of that data. It is technology-agnostic: Code Generation writes the types and stores from it. Rules of other units are cited as "contracts rule x.y" or "bill-analysis rule x.y"; a bare "BRx.y" is in this unit's `rules.md`.

Shapes that cross a unit boundary keep the rules of the contracts unit: whole paise, ISO dates, typed IDs, `Result` everywhere. They also extend the shapes in `contracts/server/schemas/shapes.ts` without breaking them, except where a change note is listed in `functional-spec.md`, section 15.

The model has three parts:
- **per-session data**: findings, marks, the bill details copy, the first look and the report revisions. All of it is deleted with the session.
- **report content**: the shape the family screens and the on-device PDF draw from. It is computed and kept per revision.
- **the text catalogue**: letter templates, guidance, glossary terms, check profiles and wording rules. It is versioned in the code repository (Q4 A) and holds no session data.

## Sources

- Unit definition, boundaries and the R-01 answer (the rule snapshot is passed in): `inception/units-generation/unit-of-work.md`, U6. The approved dependency map (findings-report depends on contracts and rules-access only): `inception/units-generation/unit-of-work-dependency.md`.
- Stories: `inception/units-generation/unit-of-work-story-map.md` (US3.3, US4.9 to US4.14, US5.1 to US5.3, US5.5 to US5.10, US6.1, US6.2). Their acceptance criteria are in `inception/user-stories/stories.md`.
- Entities and behaviour of FindingsReport and LettersGuidance: `inception/domain-design/components.md`. Decisions ADR-007 (letters and PDFs are never stored) and ADR-010 (the clinically sensitive list) are in `inception/domain-design/decisions.md`.
- Interface C11, the C1 routes `/first-look`, `/report`, `/findings/{findingId}/mark` and `/letters/{letterType}`, the C13 `grievanceTimelines`, the money and date rules and the time limits: `inception/contract-design/contract-summary.md`.
- Requirements FR8.12 to FR8.20, FR9, FR10.1, FR10.2, FR10.4 to FR10.6, FR11.1, FR11.2 and FR13.1 to FR13.3: `inception/requirements-analysis/requirements.md`. PRD §13.1 (classes, confidence, routes, impact, language standards), read through the document library.
- The shapes findings-report receives: `CheckOutcome`, `CheckResult`, `LineRef` and `ReferenceUsed` in `construction/bill-analysis/functional-design/entities.md`. The `RuleSnapshot`, `LabellingSettings` and `CheckSetting` shapes, and the ID kinds and the session-keyed entity registry, are in `construction/contracts/functional-design/entities.md`.
- Answers Q1 to Q10 in `functional-design-questions.md` in this folder, confirmed through the consolidated summary.

## Entity model (source of truth)

Logical types used below:
- `text`, `whole-number`, `boolean`, `list<T>` and `map<K,V>`;
- `paise`: whole paise, INR, never negative unless marked;
- `signed-paise`: a line's net amount, which may be negative for a credit;
- `calendar-date` and `instant` (UTC);
- the typed IDs of the contracts unit: `SessionId`, `FindingId`, `ReportId`, `CheckRunId`, `CheckId`, `LineId`, `BillDocumentId` and `FileId`;
- the types defined in this file.

`FindingId` changes from a random ID to one derived from the session and the finding's group key (BR2.5): `fnd_` plus 16 bytes of HMAC-SHA-256 keyed by the sessionId, written as 22 URL-safe base64 characters. That is the same wire form as every random ID, so the shared ID pattern, the URL path and every parser are unchanged; only its formation becomes derived, as an exception to contracts rule 3.2 (change note in functional-spec.md section 15).

```yaml
entities:
  # ======================================================================
  # Part 1: per-session data
  # ======================================================================
  - name: ReportBillDetails
    description: "A read-only copy of the bill details a report needs, taken from bill-analysis's new reportDetails view, called by case-processing and passed in with every build call (Q10 A, R-01). It is kept with the report revision it was built for, never edited, and deleted with the session. Patient name and UHID are never in it."
    kind: session-entity
    identifier: "reportId + revision"
    attributes:
      - { name: sessionId, type: SessionId, required: true }
      - { name: reportId, type: ReportId, required: true }
      - { name: revision, type: whole-number, required: true, min: 1 }
      - { name: hospitalName, type: text, required: false, max: 200, constraints: "as confirmed in the case details; letters leave a placeholder when absent" }
      - { name: billStage, type: text, required: false, allowed: [still-in-hospital, at-discharge, already-paid] }
      - { name: billTotal, type: paise, required: false, constraints: "the case total from bill-analysis (the final or latest bill plus separate bills not carried in); absent when no total could be read (BR5.7)" }
      - { name: advancesPaid, type: paise, required: false, constraints: "as printed; shown in the first look (BR7.4)" }
      - { name: balanceDue, type: paise, required: false, constraints: "the balance the bill asks for, as printed; shown in the first look (BR7.4)" }
      - { name: unassessedAmount, type: paise, required: true, constraints: "bill-analysis's could-not-be-assessed amount (bill-analysis rule 3.8): the money on unread lines; it never holds a calculation difference, which BR5.3 places" }
      - { name: billDocuments, type: "list<BillDocumentRef>", required: true }
      - { name: lines, type: "list<LineDigest>", required: true, max: 20000 }
      - { name: unreadLines, type: "list<UnreadLineDigest>", required: true }
    relationships:
      - { to: ReportRevision, cardinality: "1 to 1", direction: "ReportBillDetails -> ReportRevision" }

  - name: BillDocumentRef
    description: "One bill document of the case, as printed."
    kind: value-type
    attributes:
      - { name: billDocumentId, type: BillDocumentId, required: true }
      - { name: billKey, type: text, required: true, max: 64, constraints: "the bill number, else the file key, as bill-analysis builds it for lineKey; stays the same when the bill is rebuilt, and is part of the group key (BR2.2)" }
      - { name: kind, type: text, required: true, allowed: [final-bill, interim-bill, summary-bill, pharmacy-bill, other-bill] }
      - { name: billNumber, type: text, required: false, max: 64 }
      - { name: billDate, type: calendar-date, required: false }
      - { name: inCaseTotal, type: boolean, required: true, constraints: "false for an interim bill the final bill already carries" }

  - name: LineDigest
    description: "One line as read, with what the report and the evidence show (AC4.9.8)."
    kind: value-type
    attributes:
      - { name: lineId, type: LineId, required: true }
      - { name: lineKey, type: text, required: true, max: 128, constraints: "bill-analysis's stable line key (bill-analysis rule 3.2); the same after the bill is rebuilt, unlike lineId" }
      - { name: billDocumentId, type: BillDocumentId, required: true }
      - { name: page, type: whole-number, required: true, min: 1 }
      - { name: lineNumber, type: whole-number, required: true, min: 1, constraints: "reading order within its bill document" }
      - { name: descriptionAsRead, type: text, required: true, max: 2000 }
      - { name: standardDescription, type: text, required: false, max: 2000 }
      - { name: catalogueEntryKey, type: text, required: false, max: 64 }
      - { name: category, type: Category, required: true }
      - { name: lineKind, type: text, required: true, allowed: [charge, reversal, round-off, carry-in] }
      - { name: serviceDate, type: calendar-date, required: false }
      - { name: netAmount, type: signed-paise, required: true }

  - name: UnreadLineDigest
    description: "A line that could not be read; listed in the appendix and counted in could-not-be-assessed (AC4.11.5)."
    kind: value-type
    attributes:
      - { name: billDocumentId, type: BillDocumentId, required: false }
      - { name: page, type: whole-number, required: true, min: 1 }
      - { name: reason, type: text, required: true, allowed: [non-latin-script, illegible, reader-reported] }

  - name: Finding
    description: "One point for the family: one check result, or several results of the same check about the same item in the same bill, merged (Q2 A). Built only from live outcomes. Worded entirely from the text catalogue and the result's facts; bill-analysis never words a finding. Every text the finding is ever shown with (plain name, explanation, observation, concern, follow-up actions, desk sentence and letter sentence) is worded once at W1, with the catalogue version stamped on its revision, and stored here; the result's facts are read only at W1 and not stored. Serving and letters read this stored text and never re-word it (BR11.4, BR10.1)."
    kind: session-entity
    identifier: findingId
    attributes:
      - { name: findingId, type: FindingId, required: true, unique: true, constraints: "derived from sessionId and groupKey (BR2.5), so it is the same after a re-run" }
      - { name: sessionId, type: SessionId, required: true }
      - { name: reportId, type: ReportId, required: true }
      - { name: revision, type: whole-number, required: true, min: 1 }
      - { name: checkRunId, type: CheckRunId, required: true }
      - { name: runPurpose, type: text, required: true, allowed: [first-look, full] }
      - { name: groupKey, type: text, required: true, constraints: "checkId + billKey + item key (BR2.2); class and confidence are not in it, so a confidence change keeps the ID; a result with no line or no item key keeps its own resultKey" }
      - { name: resultKeys, type: "list<text>", required: true, min: 1, constraints: "the CheckResult resultKeys merged into this finding" }
      - { name: checkIds, type: "list<CheckId>", required: true, min: 1, constraints: "one check per finding under Q2 A; a list for a later cross-check merge" }
      - { name: kind, type: text, required: true, allowed: [finding, guidance] }
      - { name: plainName, type: text, required: true, max: 120, constraints: "from the check profile; the check ID is shown only in evidence and the appendix (AC4.9.6)" }
      - { name: category, type: Category, required: true }
      - { name: findingClass, type: text, required: true, allowed: [likely-error, worth-asking, explained] }
      - { name: confidence, type: text, required: true, allowed: [high, medium, low] }
      - { name: affectedAmount, type: paise, required: true, constraints: "the sum of the evidence shares plus any unallocated difference (BR3.2); when merged results touch the same line, that line's share is the largest of their shares, so no line is counted twice (BR2.3, BR3.1)" }
      - { name: unallocatedDifference, type: paise, required: true, default: 0, constraints: "the part of an arithmetic difference no charge line carries (BR3.1)" }
      - { name: evidence, type: "list<EvidenceLine>", required: true, constraints: "empty only for a document check with no lines" }
      - { name: documentRefs, type: "list<FileId>", required: true }
      - { name: references, type: "list<RegulatoryReference>", required: true, constraints: "at least one: the reference used, or the bill's own arithmetic or the hospital's own document" }
      - { name: route, type: text, required: true, allowed: [ask-the-hospital, explained-no-billing-concern, complex-professional-advice, you-can-sort-this-out] }
      - { name: complexLabel, type: boolean, required: true }
      - { name: folded, type: boolean, required: true, constraints: "true exactly when confidence is low (BR4.4)" }
      - { name: settlingDocument, type: text, required: false, constraints: "the document that would settle it (FR9.8)" }
      - { name: effort, type: text, required: true, allowed: [low, medium, high], default: medium, constraints: "from the check's setting in the rule snapshot (Q1 A)" }
      - { name: explanation, type: Paragraph, required: true }
      - { name: observation, type: Paragraph, required: true }
      - { name: potentialConcern, type: Paragraph, required: true }
      - { name: followUpActions, type: "list<FollowUpAction>", required: true, min: 1, constraints: "the first action's ask is the finding's whatToDo in the Top 3 (BR11.4)" }
      - { name: priceBreach, type: boolean, required: true, constraints: "true for a price finding, so next steps show the NPPA pointer (BR10.4)" }
      - { name: letterKinds, type: "list<LetterType>", required: true, constraints: "the document-request letters this finding needs, set at W1 from CheckProfile.letterKinds or settlingDocument (BR10.2); empty for guidance and Explained findings" }
      - { name: letterSentence, type: text, required: true, max: 1000, constraints: "the one sentence a letter uses for this finding, citing its line, page and amount (BR10.1, BR12.4); worded and checked at W1" }
      - { name: deskSentence, type: text, required: true, max: 220, constraints: "the Billing Desk Summary item for this finding: bill number and date, line, page, amount and one ask, no confidence label (BR9.3, BR9.4); worded and checked at W1" }
      - { name: ruleLibraryVersion, type: text, required: true }
      - { name: referenceDataVersion, type: text, required: false, constraints: "the version of the reference list used, when there is one" }
    relationships:
      - { to: FindingMark, cardinality: "1 to 0..1", direction: "FindingMark -> Finding (by findingId, kept across revisions)" }
      - { to: ReportRevision, cardinality: "many to 1", direction: "Finding -> ReportRevision" }

  - name: EvidenceLine
    description: "One bill line behind a finding, with the share of the finding's money it carries (BR3.1)."
    kind: value-type
    attributes:
      - { name: lineId, type: LineId, required: true }
      - { name: billDocumentId, type: BillDocumentId, required: true }
      - { name: page, type: whole-number, required: true, min: 1 }
      - { name: lineNumber, type: whole-number, required: true, min: 1 }
      - { name: descriptionAsRead, type: text, required: true, max: 2000 }
      - { name: netAmount, type: signed-paise, required: true }
      - { name: share, type: paise, required: true, constraints: "from the result's lineShares (bill-analysis need, BR3.1); never more than the line's net amount when that is positive; 0 for a credit line" }

  - name: WithheldFinding
    description: "A finding that could not be shown because a required field or fact was missing or its wording failed (BR1.2, BR1.3, BR12.5). It is never shown and holds no wording; it only lets the checks part and the Bill Breakdown account for it."
    kind: session-entity
    identifier: "reportId + revision + checkId + groupKey"
    attributes:
      - { name: sessionId, type: SessionId, required: true }
      - { name: reportId, type: ReportId, required: true }
      - { name: revision, type: whole-number, required: true, min: 1 }
      - { name: checkId, type: CheckId, required: true }
      - { name: groupKey, type: text, required: true }
      - { name: reason, type: text, required: true, allowed: [missing-field, missing-profile, missing-fact, missing-line-shares, wording-failed] }
      - { name: fieldName, type: text, required: false, max: 64, constraints: "the missing field or fact name; logged, never bill content" }
      - { name: lineIds, type: "list<LineId>", required: true, constraints: "the lines the withheld result named, in reading order; used to spread its amount when it carried no shares (BR5.2)" }
      - { name: lineShares, type: "map<LineId, paise>", required: true, constraints: "the money the withheld result placed on lines; counted under could-not-be-assessed (BR5.2)" }
      - { name: affectedAmount, type: paise, required: true, constraints: "the withheld result's whole amount: its shares plus its unallocated difference" }
      - { name: unallocatedDifference, type: paise, required: true, default: 0, constraints: "the money no line carries, such as a calculation difference on the totals; counted under could-not-be-assessed, never explained (BR5.2, BR5.3)" }
    relationships:
      - { to: ReportRevision, cardinality: "many to 1", direction: "WithheldFinding -> ReportRevision" }

  - name: RegulatoryReference
    description: "The reference behind a finding, shown in its evidence."
    kind: value-type
    attributes:
      - { name: source, type: text, required: true, allowed: [printed-mrp, nppa-ceiling, nppa-device-cap, irdai-lists, package-terms, receipt, bill-arithmetic, hospital-document] }
      - { name: version, type: text, required: true, constraints: "the reference-data version, or as-printed" }
      - { name: value, type: paise, required: false }

  - name: FollowUpAction
    description: "What to ask, whom, what to attach and by when (FR9.1, AC4.9.2)."
    kind: value-type
    attributes:
      - { name: ask, type: Paragraph, required: true }
      - { name: whom, type: text, required: true, allowed: [billing-desk, patient-relations, medical-superintendent, family], constraints: "never an insurer, TPA or HR (AC4.9.3); family only for You can sort this out" }
      - { name: attach, type: "list<text>", required: true }
      - { name: byWhen, type: text, required: false, constraints: "a plain timing such as 'when you next speak to the billing desk' or the first ladder deadline; never tied to paying the bill and never a suggestion to delay payment or discharge (BR12.2)" }

  - name: FindingMark
    description: "The family's choice on a finding: Will ask or Not pursuing (FR11.1). Kept by findingId, so it survives a re-run when the same finding comes back (BR2.5)."
    kind: session-entity
    identifier: "sessionId + findingId"
    attributes:
      - { name: sessionId, type: SessionId, required: true }
      - { name: findingId, type: FindingId, required: true }
      - { name: mark, type: text, required: true, allowed: [will-ask, not-pursuing] }
      - { name: markedAt, type: instant, required: true }
    relationships:
      - { to: Finding, cardinality: "0..1 to 1", direction: "FindingMark -> Finding" }

  - name: FirstLookSummary
    description: "The first look for the latest first-look run: a count and topics, with no class and no finding amount (D-US14, Q7 A), plus the bill's own figures (BR7.4)."
    kind: session-entity
    identifier: sessionId
    attributes:
      - { name: sessionId, type: SessionId, required: true, unique: true }
      - { name: checkRunId, type: CheckRunId, required: true }
      - { name: revision, type: whole-number, required: true, min: 1, constraints: "the first-look revision it was built with; written in the same step that makes that revision current (BR8.1), so a failed build never leaves a newer first look beside the old report" }
      - { name: count, type: whole-number, required: true, min: 0 }
      - { name: topics, type: "list<text>", required: true, constraints: "plain category names, each once, most flags first, then category order (BR7.2)" }
      - { name: totalBilled, type: paise, required: false, constraints: "the bill's own total; absent when not read (BR7.4)" }
      - { name: advancesPaid, type: paise, required: false, constraints: "as printed (BR7.4)" }
      - { name: balanceDue, type: paise, required: false, constraints: "as printed (BR7.4)" }
      - { name: largestCategories, type: "list<Category>", required: true, max: 3, constraints: "the three categories with the most money read, ties by category order (BR7.4)" }
      - { name: builtAt, type: instant, required: true }

  - name: ReportRevision
    description: "One build of the report. A re-run after a correction or a new document makes the next revision; only the current revision is served, and older ones are deleted once a newer one is complete (BR8.1)."
    kind: session-entity
    identifier: "reportId + revision"
    attributes:
      - { name: reportId, type: ReportId, required: true, constraints: "one per session, random" }
      - { name: sessionId, type: SessionId, required: true }
      - { name: revision, type: whole-number, required: true, min: 1 }
      - { name: purpose, type: text, required: true, allowed: [first-look, full] }
      - { name: state, type: text, required: true, allowed: [building, current, superseded], constraints: "at most one building revision per session: W1 clears an older one; W2 completes only the revision W1 returned, named by its number and checkRunId (BR1.4, BR8.1)" }
      - { name: ruleLibraryVersion, type: text, required: true }
      - { name: referenceDataVersions, type: "map<text, text>", required: true }
      - { name: contentVersion, type: text, required: true, constraints: "the text catalogue version" }
      - { name: checkRunId, type: CheckRunId, required: true, constraints: "the run this revision is built from; buildReport must name it with the revision number (BR1.4)" }
      - { name: outcomesDigest, type: text, required: true, constraints: "SHA-256 over the canonical outcomes and bill details, for the repeatability test (NFR6)" }
      - { name: reportHead, type: "stored report head", required: true, constraints: "the mark-neutral and audience-neutral parts fixed at W2: the Bill Breakdown figures, the checks part, the ladder, the letter offers, the NPPA pointer and the Complex note. ReportContent is assembled from this head, the stored findings, the bill details, the marks held now and the audience at each read (BR11.4); it is not stored" }
      - { name: builtAt, type: instant, required: true }
    relationships:
      - { to: Finding, cardinality: "1 to many", direction: "ReportRevision -> Finding" }
      - { to: ReportBillDetails, cardinality: "1 to 1", direction: "ReportRevision -> ReportBillDetails" }
      - { to: WithheldFinding, cardinality: "1 to many", direction: "ReportRevision -> WithheldFinding" }

  # ======================================================================
  # Part 2: report content (C1 /report and C11 reportContent)
  # ======================================================================
  - name: ReportContent
    description: "Everything the report screen and the on-device PDF draw, as final wording (amounts formatted, IST shown). Seven parts in order (AC5.2.1). The device draws it as given and adds no wording of its own. Replaces the skeleton stub shape (change note in functional-spec.md section 15)."
    kind: value-type
    attributes:
      - { name: schemaVersion, type: whole-number, required: true, constraints: "1, the first versioned shape; the skeleton stub carried no schemaVersion and is told apart by its kind stand-in-test-report (contracts D-CD4). Stored with the revision's content, so a stored report says which shape it is" }
      - { name: reportId, type: ReportId, required: true }
      - { name: revision, type: whole-number, required: true }
      - { name: purpose, type: text, required: true, allowed: [first-look, full] }
      - { name: versions, type: VersionStamp, required: true }
      - { name: limitations, type: "list<Paragraph>", required: true, constraints: "shown on the first page (AC5.2.2)" }
      - { name: summary, type: SummaryPart, required: true }
      - { name: billBreakdown, type: BillBreakdownPart, required: true }
      - { name: findingsByCategory, type: FindingsPart, required: true }
      - { name: lineAppendix, type: AppendixPart, required: true }
      - { name: checks, type: ChecksPart, required: true }
      - { name: nextSteps, type: NextStepsPart, required: true }
      - { name: disclaimers, type: "list<Paragraph>", required: true }
      - { name: billingDeskSummary, type: DeskSummary, required: true }
      - { name: checklist, type: Checklist, required: true }
      - { name: disputePack, type: DisputePack, required: false, constraints: "present only when asked for (FR11.2)" }

  - name: VersionStamp
    kind: value-type
    attributes:
      - { name: ruleLibraryVersion, type: text, required: true }
      - { name: referenceDataVersions, type: "map<text, text>", required: true }
      - { name: contentVersion, type: text, required: true }
      - { name: generatedAt, type: instant, required: true }
      - { name: generatedAtText, type: text, required: true, constraints: "for example 12 Mar 2026, 14:30 IST" }

  - name: PartState
    description: "Each part says whether it is ready; parts that need the full run show 'Still checking' during the first look (AC5.2.6). A still-checking part carries its state and empty lists only: no amounts, no class labels, no finding names and no finding IDs, so every field below that holds finding data is optional and absent while still-checking (BR8.5). The one exception is SummaryPart.scopeStatement, which holds no finding data and is present in every state (AC5.2.3)."
    kind: value-type
    values: [ready, still-checking]

  - name: SummaryPart
    kind: value-type
    attributes:
      - { name: state, type: PartState, required: true }
      - { name: headline, type: Paragraph, required: false, constraints: "absent while still-checking" }
      - { name: scopeStatement, type: Paragraph, required: true, constraints: "'this checks hospital billing only, not insurance coverage' (AC5.2.3); present while still-checking too, the one field that is (PartState)" }
      - { name: topThree, type: "list<TopItem>", required: true, max: 3, constraints: "recomputed each time content is served from the candidates, which are the revision's stored findings meeting BR9.1 with the marks held now (BR11.4); empty while still-checking" }
      - { name: reconciledTotalText, type: text, required: false, constraints: "the money potentially affected, each rupee once (FR8.14); absent while still-checking" }

  - name: TopItem
    kind: value-type
    attributes:
      - { name: rank, type: whole-number, required: true, min: 1, max: 3 }
      - { name: findingId, type: FindingId, required: true }
      - { name: plainName, type: text, required: true }
      - { name: amountText, type: text, required: true }
      - { name: whatToDo, type: Paragraph, required: true, constraints: "the finding's first stored follow-up ask (Finding.followUpActions), never re-worded when served" }

  - name: BillBreakdownPart
    kind: value-type
    attributes:
      - { name: state, type: PartState, required: true }
      - { name: totalRead, type: boolean, required: false, constraints: "false when the bill's total could not be read (BR5.7); absent while still-checking" }
      - { name: billTotal, type: paise, required: false, constraints: "absent when totalRead is false or while still-checking" }
      - { name: likelyErrors, type: paise, required: false, constraints: "absent while still-checking" }
      - { name: worthAsking, type: paise, required: false, constraints: "absent while still-checking" }
      - { name: explained, type: paise, required: false, constraints: "absent when totalRead is false or while still-checking" }
      - { name: notAssessed, type: paise, required: false, constraints: "unread money plus withheld money (BR5.2); absent while still-checking" }
      - { name: rows, type: "list<BreakdownRow>", required: true, constraints: "the parts as text rows, for screen readers and print (AC4.11.4): four rows, or three when totalRead is false; empty while still-checking" }
      - { name: message, type: Paragraph, required: false, constraints: "reassuring when there is nothing to correct or ask and nothing was withheld (BR5.5), always naming checks that could not run (AC4.11.3); says why when the total could not be read (BR5.7); absent while still-checking" }
    constraints:
      - "when ready and totalRead is true: likelyErrors + worthAsking + explained + notAssessed = billTotal, to the paisa (BR5.4)"
      - "when ready and totalRead is false: billTotal and explained are absent, and BR5.4's sum is not checked (BR5.7)"

  - name: BreakdownRow
    kind: value-type
    attributes:
      - { name: part, type: text, required: true, allowed: [likely-errors, worth-asking, explained, not-assessed] }
      - { name: label, type: text, required: true }
      - { name: amountText, type: text, required: true }

  - name: FindingsPart
    kind: value-type
    attributes:
      - { name: state, type: PartState, required: true }
      - { name: groups, type: "list<CategoryGroup>", required: true, constraints: "categories in the order of their strongest finding (BR4.2)" }
      - { name: folded, type: FoldedGroup, required: true }

  - name: CategoryGroup
    kind: value-type
    attributes:
      - { name: category, type: Category, required: true }
      - { name: findings, type: "list<FindingView>", required: true, constraints: "class order, then the larger amount, then the finding name (BR4.1); never a low-confidence finding" }

  - name: FoldedGroup
    description: "'Other things you may ask about (n)' (FR8.19)."
    kind: value-type
    attributes:
      - { name: label, type: text, required: true, constraints: "includes the count, for example 'Other things you may ask about (5)'" }
      - { name: findings, type: "list<FindingView>", required: true }

  - name: FindingView
    description: "A finding as shown: the eight fields as text (AC4.9.1, AC4.9.5) and the four expanded parts."
    kind: value-type
    attributes:
      - { name: findingId, type: FindingId, required: true }
      - { name: plainName, type: text, required: true }
      - { name: checkIdText, type: text, required: true, constraints: "shown only in the evidence detail" }
      - { name: categoryText, type: text, required: true }
      - { name: classText, type: text, required: true, allowed: ["Likely error", "Worth asking", "Explained"] }
      - { name: confidenceText, type: text, required: true, allowed: ["High", "Medium", "Low"] }
      - { name: amountText, type: text, required: true }
      - { name: evidence, type: "list<EvidenceView>", required: true }
      - { name: routeText, type: text, required: true, allowed: ["Ask the hospital", "Explained — no billing concern", "Complex — consider professional advice", "You can sort this out"] }
      - { name: explanation, type: Paragraph, required: true }
      - { name: observation, type: Paragraph, required: true }
      - { name: potentialConcern, type: Paragraph, required: true }
      - { name: followUpActions, type: "list<FollowUpActionView>", required: true }
      - { name: mark, type: text, required: false, allowed: [will-ask, not-pursuing] }

  - name: EvidenceView
    kind: value-type
    attributes:
      - { name: lineId, type: LineId, required: false }
      - { name: locationText, type: text, required: true, constraints: "bill number and date, page and line, for example 'Bill 4521, 12 Mar 2026, page 3, line 14'" }
      - { name: textAsRead, type: text, required: false }
      - { name: amountText, type: text, required: false }
      - { name: referenceText, type: text, required: true }

  - name: FollowUpActionView
    kind: value-type
    attributes:
      - { name: ask, type: Paragraph, required: true }
      - { name: whomText, type: text, required: true }
      - { name: attachText, type: text, required: false }
      - { name: byWhenText, type: text, required: false }

  - name: AppendixPart
    kind: value-type
    attributes:
      - { name: state, type: PartState, required: true }
      - { name: rows, type: "list<AppendixRow>", required: true, constraints: "every line read, in bill and reading order, then every unread line" }

  - name: AppendixRow
    kind: value-type
    attributes:
      - { name: locationText, type: text, required: true }
      - { name: textAsRead, type: text, required: false, constraints: "absent for an unread line" }
      - { name: categoryText, type: text, required: true }
      - { name: amountText, type: text, required: false }
      - { name: explanation, type: Paragraph, required: false, constraints: "what the item is, from the glossary or the standard description" }
      - { name: findingRefs, type: "list<text>", required: true, constraints: "plain names and check IDs of findings on this line" }
      - { name: unread, type: boolean, required: true }

  - name: ChecksPart
    kind: value-type
    attributes:
      - { name: state, type: PartState, required: true }
      - { name: performed, type: "list<text>", required: true, constraints: "plain check names of live checks that ran" }
      - { name: notRun, type: "list<NotRunGroup>", required: true }

  - name: NotRunGroup
    kind: value-type
    attributes:
      - { name: reason, type: text, required: true, allowed: [needs-a-document, still-being-tested, waiting-for-confirmation, needs-more-details, could-not-compare, not-at-this-stage, something-went-wrong] }
      - { name: label, type: text, required: true, constraints: "for example 'Needs a document you can add' (AC4.14.5)" }
      - { name: checks, type: "list<NotRunCheck>", required: true }

  - name: NotRunCheck
    kind: value-type
    attributes:
      - { name: plainName, type: text, required: true, constraints: "the label shown first" }
      - { name: checkIdText, type: text, required: false, constraints: "secondary, shown after the plain name and never alone (BR4.5)" }
      - { name: documentType, type: text, required: false, constraints: "for the 'Add a document' action, when the reason is needs-a-document" }

  - name: NextStepsPart
    kind: value-type
    attributes:
      - { name: state, type: PartState, required: true }
      - { name: letters, type: "list<LetterOffer>", required: true, constraints: "in the order to use them (BR10.3); empty during the first look (BR8.5)" }
      - { name: nppaPointer, type: Paragraph, required: false, constraints: "only with a price finding above MRP or a ceiling (AC5.7.1, AC5.7.3); never during the first look" }
      - { name: ladder, type: EscalationLadder, required: true }
      - { name: nextTimeTips, type: "list<Paragraph>", required: true }
      - { name: complexNote, type: Paragraph, required: false, constraints: "present when any finding is Complex (AC4.13.5); never during the first look" }

  - name: LetterOffer
    kind: value-type
    attributes:
      - { name: letterType, type: LetterType, required: true }
      - { name: title, type: text, required: true }
      - { name: order, type: whole-number, required: true, min: 1 }

  - name: EscalationLadder
    kind: value-type
    attributes:
      - { name: steps, type: "list<LadderStep>", required: true, constraints: "the six steps in this order: billing-desk, patient-relations, medical-superintendent (or grievance officer), state-authority where applicable, nppa for drug and device prices, consumer-commission (FR9.7, BR13.1)" }
      - { name: afterPaymentStatement, type: Paragraph, required: true, constraints: "issues can still be raised after the bill is paid (AC5.8.3)" }

  - name: LadderStep
    kind: value-type
    attributes:
      - { name: step, type: text, required: true, allowed: [billing-desk, patient-relations, medical-superintendent, state-authority, nppa, consumer-commission], constraints: "the same keys as GrievanceTimeline.step (change note in functional-spec.md section 15)" }
      - { name: whoText, type: text, required: true }
      - { name: deadlineText, type: text, required: true, constraints: "from the grievance timelines at the pinned version (AC5.8.2); when a step has no timeline, 'No deadline is published for this step; ask when you can expect a reply' (BR13.1)" }
      - { name: whenApplicable, type: text, required: false, constraints: "for example 'where your State has one'" }

  - name: DeskSummary
    description: "The one-page Billing Desk Summary (FR10.2, Q8 A)."
    kind: value-type
    attributes:
      - { name: state, type: PartState, required: true }
      - { name: source, type: text, required: true, allowed: [will-ask, top-three], constraints: "will-ask when any eligible Will ask finding exists (likely-error or worth-asking, not low confidence, not guidance), else top-three (BR9.3)" }
      - { name: heading, type: text, required: true }
      - { name: pleaseCorrect, type: "list<DeskItem>", required: true }
      - { name: pleaseExplain, type: "list<DeskItem>", required: true }
      - { name: moreCount, type: whole-number, required: true, min: 0 }
      - { name: moreText, type: text, required: false, constraints: "for example '3 more points are in the full report'" }
      - { name: chooseText, type: text, required: false, constraints: "'You can choose which points to raise', with a link back to the findings; present only when the source is top-three (AC5.3.8)" }
    constraints:
      - "pleaseCorrect + pleaseExplain hold at most 8 items (BR9.3)"

  - name: DeskItem
    kind: value-type
    attributes:
      - { name: findingId, type: FindingId, required: true }
      - { name: text, type: text, required: true, max: 220, constraints: "the finding's stored deskSentence: bill number and date, line, page, amount and one ask; no confidence label" }

  - name: Checklist
    description: "The Will ask checklist in the downloaded report (FR11.1). It holds every finding marked Will ask, Explained and low-confidence ones included (BR11.1)."
    kind: value-type
    attributes:
      - { name: items, type: "list<ChecklistItem>", required: true }
      - { name: emptyText, type: text, required: false, constraints: "present when nothing is marked Will ask (AC6.1.3)" }

  - name: ChecklistItem
    kind: value-type
    attributes:
      - { name: findingId, type: FindingId, required: true }
      - { name: plainName, type: text, required: true }
      - { name: amountText, type: text, required: true }

  - name: DisputePack
    description: "Findings, evidence index, letters and the escalation ladder (FR11.2)."
    kind: value-type
    attributes:
      - { name: evidenceIndex, type: "list<EvidenceView>", required: true }
      - { name: letters, type: "list<GeneratedLetter>", required: true }
      - { name: ladder, type: EscalationLadder, required: true }

  - name: GeneratedLetter
    description: "A letter as returned by generateLetter; never stored (ADR-007)."
    kind: value-type
    attributes:
      - { name: letterType, type: LetterType, required: true }
      - { name: title, type: text, required: true }
      - { name: body, type: text, required: true, constraints: "the editable part" }
      - { name: disclaimer, type: text, required: true, constraints: "kept outside the editable part, so it stays after editing (AC5.6.4)" }
      - { name: text, type: text, required: true, constraints: "body then disclaimer; the contract's existing field" }
      - { name: contentVersion, type: text, required: true }

  - name: LetterType
    kind: enumeration
    values: [itemised-bill-request, billing-query-list, implant-package-request, revised-bill-or-refund, grievance-escalation]

  - name: Paragraph
    description: "Final wording as a list of segments, so a glossary term can carry its inline explanation (AC5.5.1)."
    kind: value-type
    attributes:
      - { name: segments, type: "list<TextSegment>", required: true, min: 1 }

  - name: TextSegment
    kind: value-type
    attributes:
      - { name: text, type: text, required: true }
      - { name: glossaryTermId, type: text, required: false }
      - { name: inlineExplanation, type: text, required: false, constraints: "present at the term's first use in each part" }

  - name: Audience
    description: "Given by the family screens with every reportContent and generateLetter call; findings-report does not read the declarations itself."
    kind: value-type
    attributes:
      - { name: patientDeceased, type: boolean, required: true }

  - name: WordingProblem
    description: "One problem a wording check found. C11 checkWording (run on the family's device for edited letters, BR12.6) returns only banned-term and withholding-phrase; missing-hedge and missing-citation come only from the internal build-time checks, which know the finding's class, confidence and location (BR12.3, BR12.4)."
    kind: value-type
    attributes:
      - { name: kind, type: text, required: true, allowed: [banned-term, withholding-phrase, missing-hedge, missing-citation] }
      - { name: term, type: text, required: true, constraints: "the matched word or phrase only, as named in CN-19; never logged" }
      - { name: start, type: whole-number, required: true, min: 0 }
      - { name: end, type: whole-number, required: true, min: 0 }

  - name: Category
    description: "The 21 standard categories of bill-analysis (FR6.7), used unchanged."
    kind: reference-list
    values: ["Room & Boarding", "ICU/HDU", "Nursing", "Professional Fees", "OT & Procedure", "Anaesthesia", "Pharmacy (drugs)", "Medical Consumables", "Implants & Devices", "Laboratory", "Radiology & Imaging", "Other Diagnostics", "Blood & Blood Products", "Physiotherapy & Allied", "Diet & Nutrition", "Package", "Administrative & Registration", "Non-medical/Personal", "Taxes", "Discounts/Adjustments", "Other"]

  # ======================================================================
  # Part 3: the text catalogue (in the code repository, Q4 A)
  # ======================================================================
  - name: TextCatalogue
    description: "All fixed wording, versioned as one unit. Every report and letter records its contentVersion. It changes only through a reviewed change and release, and the wording, phrase and reading-ease tests run over it on every merge."
    kind: reference-catalogue
    attributes:
      - { name: contentVersion, type: text, required: true, constraints: "for example text-2026.12.1" }
      - { name: checkProfiles, type: "list<CheckProfile>", required: true }
      - { name: letterTemplates, type: "list<LetterTemplate>", required: true }
      - { name: guidance, type: "list<GuidanceText>", required: true }
      - { name: glossary, type: "list<GlossaryTerm>", required: true }
      - { name: wordingRules, type: "list<WordingRule>", required: true }
      - { name: labels, type: "map<text, text>", required: true, constraints: "class, confidence, route, part and reason labels" }

  - name: CheckProfile
    description: "How one check is presented. Every check in the snapshot has one; a missing profile withholds the finding (BR1.3)."
    kind: catalogue-entry
    attributes:
      - { name: checkId, type: CheckId, required: true, unique: true }
      - { name: plainName, type: text, required: true, max: 120 }
      - { name: defaultCategory, type: Category, required: true, constraints: "used when the finding has no evidence line" }
      - { name: medicalNecessity, type: boolean, required: true, default: false }
      - { name: priceBreach, type: boolean, required: true, default: false, constraints: "true for the MRP, ceiling and device-cap checks; turns on the NPPA pointer" }
      - { name: letterKinds, type: "list<LetterType>", required: true }
      - { name: explanationTemplate, type: text, required: true }
      - { name: observationTemplate, type: text, required: true }
      - { name: concernTemplate, type: text, required: true }
      - { name: actionTemplates, type: "list<text>", required: true, min: 1 }
      - { name: letterSentenceTemplate, type: text, required: true }
      - { name: deskSentenceTemplate, type: text, required: true }
      - { name: factsUsed, type: "list<text>", required: true, constraints: "the CheckResult fact names its templates read; a missing fact withholds the finding" }

  - name: LetterTemplate
    kind: catalogue-entry
    attributes:
      - { name: templateId, type: text, required: true, unique: true }
      - { name: letterType, type: LetterType, required: true }
      - { name: addressedTo, type: text, required: true, allowed: [billing-desk, patient-relations, medical-superintendent] }
      - { name: body, type: text, required: true, constraints: "slots for date, hospital, bill numbers and dates, finding sentences and the family's own details as placeholders" }
      - { name: variants, type: "map<text, text>", required: false, constraints: "patient-deceased wording" }
      - { name: version, type: text, required: true }
      - { name: wordingCheckedAt, type: text, required: true, constraints: "the contentVersion whose tests last passed over it" }

  - name: GuidanceText
    kind: catalogue-entry
    attributes:
      - { name: guidanceId, type: text, required: true, unique: true }
      - { name: topic, type: text, required: true, allowed: [limitations, scope, disclaimer, next-time, after-payment, complex, nppa-pointer, no-findings, not-run-reason, folded-group] }
      - { name: text, type: text, required: true }
      - { name: variants, type: "map<text, text>", required: false, constraints: "patient-deceased wording" }
      - { name: version, type: text, required: true }

  - name: GlossaryTerm
    kind: catalogue-entry
    attributes:
      - { name: termId, type: text, required: true, unique: true }
      - { name: term, type: text, required: true }
      - { name: forms, type: "list<text>", required: true, constraints: "spellings and plurals that count as a use" }
      - { name: plainExplanation, type: text, required: true, max: 200 }
      - { name: version, type: text, required: true }

  - name: WordingRule
    kind: catalogue-entry
    attributes:
      - { name: wordingRuleId, type: text, required: true, unique: true }
      - { name: kind, type: text, required: true, allowed: [banned-term, withholding-phrase, hedge-word] }
      - { name: pattern, type: text, required: true, constraints: "a word start (banned-term), a phrase (withholding-phrase) or a hedge word" }
      - { name: replacementAdvice, type: text, required: false }
      - { name: version, type: text, required: true }
```

## Summary

| Group | Entities | Notes |
|---|---|---|
| Per-session data | ReportBillDetails, Finding, WithheldFinding, FindingMark, FirstLookSummary, ReportRevision | All deleted through `SessionDataOwner`. ReportBillDetails is the copy of the bill details passed in (Q10 A). Withheld findings are never shown but are counted. Marks survive re-runs through derived finding IDs |
| Finding parts | EvidenceLine, RegulatoryReference, FollowUpAction | Evidence shares make every amount add up (BR3) |
| Report content | ReportContent and its parts: summary, Bill Breakdown, findings, appendix, checks, next steps, disclaimers, Billing Desk Summary, checklist, dispute pack | Final wording; the device draws it as given |
| Letters | GeneratedLetter, LetterType, LetterOffer | Returned, never stored; five kinds plus the NPPA pointer |
| Text catalogue | TextCatalogue, CheckProfile, LetterTemplate, GuidanceText, GlossaryTerm, WordingRule | In the repository, versioned, tested on every merge (Q4 A) |
| Shared lists | Category, Audience, WordingProblem | Category is bill-analysis's list unchanged |

## Assumptions & Open Questions

- The catalogue's first content (check profiles for the launch checks, five letter templates, guidance, about 60 glossary terms) is written in Code Generation and reviewed by the founder before launch, as AC5.10.3 needs a wording review.
- The check effort values (Low, Medium or High per check) are proposed in Code Generation and set by the founder through the rule library. Until set, every check counts as Medium (Q1 A).
- The family's own details in letters (their name, the patient's name, the UHID) are placeholders they fill in while editing; findings-report never has them.

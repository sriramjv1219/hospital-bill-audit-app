# Entities — session-privacy (U2)

session-privacy owns the family's anonymous session: who the browser is (an unguessable session ID and nothing else), what the family agreed to, what they declared about the patient, how long the session has been idle, and how far its deletion has got once it ends (`inception/units-generation/unit-of-work.md`, U2). It holds no bill content and no profile data: no name, phone number, email, login, device identifier, IP address or proof document (FR2.2; contracts BR1.4). This file is the logical model of that data. It is technology-agnostic: the session store and the alerting service are chosen with hosting (OQ2). This design needs only a store that the app process and the worker process share, that can change one session's records in one conditional step, and that offers the guarded-store operations the contracts unit defines (CN-35, CN-36).

Every record here is keyed by the session and deleted last in the session's own deletion, after every other owner has confirmed (contracts functional-spec section 3, step 7; ADR-002).

## Sources

- Unit definition, owned entities and boundaries: `inception/units-generation/unit-of-work.md`, U2. Stories: `inception/units-generation/unit-of-work-story-map.md` (US1.1, US1.3 to US1.7, US7.3, US7.4, US7.9; part of US7.2, US7.5, US9.5), with acceptance criteria in `inception/user-stories/stories.md`.
- The SessionConsent block, its entities Session, ConsentRecord and PatientDeclaration, and the "Session end" interaction: `inception/domain-design/components.md`; ADR-002, ADR-004, ADR-008 and ADR-014 in `inception/domain-design/decisions.md`.
- Interface C7, the C1 routes `/session`, `/session/finish`, `/session/keep-alive`, `/session/status`, `/consent`, `/declaration` and `/storage-consent`, C6 `SessionDataOwner` and `ScheduledJob`, C9 `isPreparing`, `progress` and `cancel`, C12 `storeConsentedRecord`, the cross-cutting rules, the time-limit table, the error mapping, D-CD2, D-CD8, D-CD9, D-CD13 and change notes CN-1, CN-2, CN-3, CN-4, CN-6, CN-32, CN-34, CN-35, CN-36 and CN-CP8: `inception/contract-design/contract-summary.md`.
- The `EndingProgress` value type and the deletion workflow this unit keeps: `construction/contracts/functional-design/entities.md` and `functional-spec.md` sections 3 and 7, and contracts rules BR5.1 to BR5.10.
- `SessionLiveness` and `BetaConsentLookup` (document-intake change note CN-DI4): `construction/document-intake/functional-design/functional-spec.md` and rules BR8.5, BR9.2.
- The 1-hour ENDING page handed to this unit: `construction/feedback-insights/nfr-requirements/reliability-requirements.md` NFR3.9 and `observability-requirements.md`.
- The stand-in being replaced and its wiring: `contracts/standins/sessionPrivacy.ts`, `contracts/standins/sessionLiveness.ts`, `contracts/standins/betaConsentLookup.ts`, `contracts/server/routes/boundary.ts`, `contracts/server/routes/cookie.ts`, `contracts/server/registry/sessionKeyed.ts`, `contracts/types/interfaces/units.ts`.
- Answers Q1 to Q9 in `functional-design-questions.md` in this folder, confirmed through the consolidated summary.

## Entity model (source of truth)

Logical types used below: `text`, `whole-number`, `boolean`, `instant` (UTC), `list<T>`, and the contracts unit's typed IDs (`SessionId`, `BetaConsentId`; CN-3: random, at least 128 bits, kind prefix). Lists of allowed values are fixed in code. The relationship values are C1's `Relationship` enum. Version IDs (`noticeVersion`, `consentWordingVersion`, `betaTextVersion`) are the text catalogue's identifiers for the exact wording shown; they hold no text.

```yaml
entities:
  - name: Session
    description: "One anonymous check in one browser. It says whether the session is live or ending, when the family last acted, whether the idle warning has been shown, whether the answers are locked, and, while it is ending, how far deletion has got. It holds no bill content and no profile data."
    identifier: "sessionId (SessionId)"
    attributes:
      - { name: sessionId, type: SessionId, required: true, unique: true, constraints: "random, at least 128 bits (CN-3); the only value in the hbc_session cookie; never in a URL, a log line, a metric or an alert (BR1.1, BR1.4)" }
      - { name: state, type: text, required: true, allowed: [ACTIVE, ENDING], default: ACTIVE, constraints: "ENDED is not stored: it means no record of the session exists (contracts functional-spec section 3). State machine in functional-spec.md section 9" }
      - { name: revision, type: whole-number, required: true, default: 0, min: 0, constraints: "raised by every write to the session or its children; every write is conditional on it and on state ACTIVE, except the ending writes, which are conditional on state ENDING and the ending claim (BR1.5, BR6.6)" }
      - { name: createdAt, type: instant, required: true }
      - { name: lastActivityAt, type: instant, required: true, constraints: "set at creation and by every activity (BR5.1); never by POST /session keeping the session, a progress poll, a status read or a request family-ui makes on its own" }
      - { name: idleWarningShownAt, type: instant, required: false, constraints: "set by the first idle-status read that answers warn in the current idle period (BR5.4); cleared by the next activity" }
      - { name: answersLockedAt, type: instant, required: false, constraints: "set once, by lockAnswers in the same step that admits the first file chunk, and only while every gate is passed (BR2.4); never cleared; no file byte is accepted while it is unset; from then on consent, declarations and beta consent cannot change" }
      - { name: endingProgress, type: EndingProgress, required: false, constraints: "present exactly when state is ENDING; written after each step of the ending (contracts BR5.10)" }
      - { name: discardRequestedAt, type: instant, required: false, constraints: "set when a discard reaches a session that is already ENDING while its consented-record step is pending; from then on no store attempt starts (BR6.1, BR6.3, BR7.1)" }
      - { name: consentedRecordAttempts, type: whole-number, required: true, default: 0, min: 0, max: 4, constraints: "store attempts for this session's consented record, raised in a claim-token write before each attempt is made, so a crash can lose an attempt but never allow a fifth (BR6.3)" }
      - { name: consentedRecordAttemptAt, type: instant, required: false, constraints: "when the latest store attempt was counted; a discard within 10 s of it treats the attempt as in flight (BR7.1)" }
      - { name: ownerDeletionAttempts, type: "list<OwnerAttempts>", required: true, default: [], constraints: "deletion attempts per owner, each raised before the attempt is made (BR6.4)" }
      - { name: ownersAlerted, type: "list<text>", required: true, default: [], constraints: "owner units for which alert.owner-delete-failed has already been raised for this ending, so a stuck owner is alerted once, not every sweep (BR6.4)" }
      - { name: endingClaimToken, type: whole-number, required: true, default: 0, min: 0, constraints: "raised each time a runner (a family request, a sweep run or an operator command) takes the ending; a write with an older token is refused and its runner stops (BR6.6)" }
      - { name: endingClaimUntil, type: instant, required: false, constraints: "now plus 2 minutes when the claim is taken, and again in the write that counts each attempt and in each step's progress write, so it always outlasts the attempt or wait in progress; a sweep takes over only an expired claim (BR6.6)" }
    relationships:
      - { to: ConsentRecord, cardinality: "1-to-0..1", direction: "outward" }
      - { to: PatientDeclaration, cardinality: "1-to-0..1", direction: "outward" }
    constraints:
      - "Only an ACTIVE session resolves; an ENDING one answers SESSION_INVALID (BR1.2)."
      - "The move from ACTIVE to ENDING is one conditional write. The reason recorded is kept, except that a discard turns it into discarded while consentedRecordStep is pending (BR6.1, BR7.1)."
      - "No write changes an ENDING session's consent, declarations, activity or storage answer; a discard is the only family write it accepts (BR1.5)."
      - "The session and its children are deleted only after every owner on the deletion list has confirmed (BR6.5)."

  - name: EndingProgress
    description: "Value object (the contracts unit's shape, kept unchanged): what has been done of the session's ending, so an interrupted ending resumes without repeating a step."
    identifier: "part of Session"
    attributes:
      - { name: reason, type: text, required: true, allowed: [finished, idle, discarded], constraints: "set by the ENDING write; changed only to discarded, by a discard while consentedRecordStep is pending (BR6.1)" }
      - { name: jobCancelled, type: boolean, required: true, default: false }
      - { name: consentedRecordStep, type: text, required: true, allowed: [pending, stored, dropped, not-needed], default: pending, constraints: "not-needed for discarded, for no storage consent, and when storeConsentedRecord answers nothing-to-store (BR6.3)" }
      - { name: ownersConfirmed, type: "list<text>", required: true, default: [], constraints: "owner units that answered deleted; an owner on this list is never asked again (BR6.4)" }
      - { name: endingSince, type: instant, required: true, constraints: "when the session became ENDING; the 1-hour page counts from it (BR6.7)" }

  - name: OwnerAttempts
    description: "Value object: how many deletion attempts have been made for one owner in this ending."
    identifier: "part of Session"
    attributes:
      - { name: owner, type: text, required: true, constraints: "an owner unit on the registry's deletion list" }
      - { name: attempts, type: whole-number, required: true, default: 0, min: 0, constraints: "the first 6 follow the contract's retry waits; later ones are one per sweep run (BR6.4)" }

  - name: ConsentRecord
    description: "What the family was shown and agreed to: the notice and consent wording versions, the processing-consent decision, the storage-consent answer after the report and, in the closed beta only, the beta consent. One per session, created by the first consent answer."
    identifier: "sessionId (SessionId); one per session"
    attributes:
      - { name: sessionId, type: SessionId, required: true, unique: true, references: "Session" }
      - { name: noticeShownAt, type: instant, required: true, constraints: "the explainer and the layered notice are on the same first screen (AC1.1.5), so this also records that the explainer was shown" }
      - { name: noticeVersion, type: text, required: true, constraints: "a version ID the text catalogue knows; the notice version shown (Q9 A, BR2.1)" }
      - { name: consentWordingVersion, type: text, required: true, constraints: "a version ID the text catalogue knows; the consent wording shown (Q9 A, BR2.1)" }
      - { name: processingConsent, type: text, required: true, allowed: [given, declined], constraints: "the latest answer; changeable until answers are locked (BR2.2, BR2.3)" }
      - { name: processingDecidedAt, type: instant, required: true }
      - { name: storageConsent, type: text, required: true, allowed: [unanswered, yes, no], default: unanswered, constraints: "accepted only once the full report is ready; the latest answer counts until the session ends; unanswered counts as no (BR8.1, BR8.2)" }
      - { name: storageDecidedAt, type: instant, required: false }
      - { name: beta, type: BetaConsent, required: false, constraints: "only while the beta switch is on (BR9.1, BR9.2)" }
    relationships:
      - { to: Session, cardinality: "0..1-to-1", direction: "inward" }
    constraints:
      - "processingConsent given is accepted only together with a notice shown and both version IDs (BR2.1)."
      - "A repeat consent replaces noticeVersion, consentWordingVersion, processingConsent and processingDecidedAt, and keeps noticeShownAt, beta and storageConsent (BR2.1)."
      - "After answersLockedAt is set, processingConsent and beta cannot change; storageConsent still can until the session ends (BR2.4, BR8.2)."

  - name: BetaConsent
    description: "Value object: the closed-beta tester's separate answer to keeping their originals for testing, and the text version shown. Never present when the beta switch is off."
    identifier: "part of ConsentRecord"
    attributes:
      - { name: answer, type: text, required: true, allowed: [agree, decline] }
      - { name: betaConsentId, type: BetaConsentId, required: false, constraints: "present exactly when answer is agree; a new random ID each time the tester agrees; what betaConsentFor answers and what test-set-quality keeps for a later withdrawal (Q8 A, BR9.3)" }
      - { name: betaTextVersion, type: text, required: true, constraints: "a version ID the text catalogue knows; the beta consent text shown" }
      - { name: decidedAt, type: instant, required: true }

  - name: PatientDeclaration
    description: "Whose bill this is and what the uploader declared: the relationship, the authorisation to share, and for anyone other than the family member themselves the age answer and exactly one guardian or adult declaration. No proof of any kind is held. One per session; each answer replaces the previous one until the answers are locked."
    identifier: "sessionId (SessionId); one per session"
    attributes:
      - { name: sessionId, type: SessionId, required: true, unique: true, references: "Session" }
      - { name: relationship, type: text, required: true, allowed: [self, spouse, parent, child, other-family, authorised-representative, professional], constraints: "the seven choices of AC1.5.1 (BR3.1)" }
      - { name: authorisedToShare, type: boolean, required: true, constraints: "must be true for the declaration to be complete, on every path (BR3.1)" }
      - { name: patientIsMinor, type: boolean, required: false, constraints: "absent for self; required for every other relationship (BR3.2, BR3.3)" }
      - { name: guardianDeclared, type: boolean, required: false, constraints: "only when patientIsMinor is true; must be true to complete (BR3.4)" }
      - { name: adultDeclaration, type: text, required: false, allowed: [patient-agrees, patient-cannot-decide, patient-has-passed-away], constraints: "only when patientIsMinor is false; exactly one value; each value is its own declaration with authority where the patient cannot decide or has passed away (Q1 A, BR3.5)" }
      - { name: complete, type: boolean, required: true, constraints: "derived and stored when the declaration is recorded: true when the path's required declaration is made (BR3.1 to BR3.5)" }
      - { name: declaredAt, type: instant, required: true }
    relationships:
      - { to: Session, cardinality: "0..1-to-1", direction: "inward" }
    constraints:
      - "A field that does not belong to the chosen path is refused, so a stored declaration is never ambiguous (BR3.2)."
      - "patientDeceased is not stored: it is derived as adultDeclaration = patient-has-passed-away on a complete declaration, given to family-ui only through resolveSession, and never handed to any other unit or store (BR3.7)."
```

### Not stored by this unit

- **Whether a report is being prepared, or when it last ended.** Both are asked of case-processing each time they are needed (`preparationStatus`, CN-SP10, which lands in the same change as this unit), never cached, because a stale answer could end a session mid-report or keep one open too long (BR5.3).
- **The idle view.** `idleSeconds`, `warn` and `paused` are computed when read (BR5.3, BR5.4).
- **Any wording.** Only the version IDs of the texts shown. The texts themselves, and the "My [relationship] has passed away" phrasing, live in the text catalogue (family-ui's label list).
- **Session end facts after deletion.** Nothing of the session outlives its deletion here: no end time, no reason, no count per session. The other owners' 24-hour `ClosedSessionMarker`s hold only the session ID (contracts BR5.9).
- **Anything about the person.** No IP address, user agent, device identifier, name, contact detail, ID document, proof of authority or death, or any bill content (FR2.2, AC1.6.3, AC1.7.2).

## Summary

| Entity | What it is | Keyed by | Deleted |
|---|---|---|---|
| Session | One anonymous check: live or ending, last activity, warning shown, answers locked, ending progress and its claim | session | last, after every owner confirmed |
| EndingProgress | The steps of the ending done so far (contracts shape) | session | with the session |
| OwnerAttempts | Deletion attempts made for one owner in this ending | session | with the session |
| ConsentRecord | Notice and consent versions, processing consent, storage consent | session | with the session |
| BetaConsent | The beta tester's agree or decline, its ID and text version (beta only) | session | with the session |
| PatientDeclaration | Relationship, authorisation, age answer and the one guardian or adult declaration | session | with the session |

The session-keyed registry already lists `Session` with children `ConsentRecord` and `PatientDeclaration` under session-privacy (`contracts/server/registry/sessionKeyed.ts`); `BetaConsent`, `EndingProgress` and `OwnerAttempts` are values inside them and need no entry. session-privacy is the one registry owner that is not on its own deletion list: it deletes its entries itself, last (contracts BR5.2).

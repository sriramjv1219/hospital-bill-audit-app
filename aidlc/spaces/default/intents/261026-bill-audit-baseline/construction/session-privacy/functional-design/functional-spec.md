# Functional Specification — session-privacy (U2)

This file is the source of truth for the unit's workflows and state machines. The data shapes are in `entities.md` and the decision logic in `rules.md`; the entity diagram and the rules summary below are derived from them. The unit runs on the server, inside the app process for family requests and inside the worker process for its idle sweep, both over one shared session store (BR1.6). The family routes call it through C7: every route resolves the session through it, and the session, consent, declaration, keep-alive, status and storage-consent routes are its own. It calls case-processing (C9) to learn whether a report is being prepared and to cancel a job, feedback-insights (C12) to store the consented record, and every session-data owner (C6 `SessionDataOwner`) to delete. It provides `SessionLiveness` and `BetaConsentLookup` to document-intake (CN-DI4) and registers its idle sweep with case-processing's worker (C6 `ScheduledJob`). It replaces the session-privacy stand-in (`contracts/standins/sessionPrivacy.ts`) and the liveness and beta-lookup stand-ins (`contracts/standins/sessionLiveness.ts`, `betaConsentLookup.ts`), keeping the deletion workflow of the contracts unit's functional-spec section 3 and its three session states. Its code generation also updates, in the same change, the walking-skeleton routes and screens that already call it (section 12.1).

## Sources

- Unit definition and boundaries: `inception/units-generation/unit-of-work.md`, U2; story assignment: `inception/units-generation/unit-of-work-story-map.md`. Stories and acceptance criteria: `inception/user-stories/stories.md` (US1.1, US1.3 to US1.7, US7.3, US7.4, US7.9; AC7.2.1, AC7.2.2, AC7.2.6, AC7.2.7, AC7.5.3, AC7.5.5, AC9.5.1 to AC9.5.3 for this unit's part).
- Component behaviour: `inception/domain-design/components.md` (SessionConsent and the "Session end: discard, timeout or normal end" interaction); ADR-002, ADR-004, ADR-008, ADR-014 in `inception/domain-design/decisions.md`.
- Requirements FR1.1 to FR1.12, FR2.1 to FR2.4, FR2.7, FR2.8, FR2.11, NFR2, NFR7, NFR8, NFR18, assumptions AS5 and AS6, open questions OQ2 and OQ6: `inception/requirements-analysis/requirements.md`.
- Contracts: C1 `/session`, `/session/finish`, `/session/keep-alive`, `/session/status`, `/consent`, `/declaration`, `/uploads`, `/storage-consent`; C6; C7; C9 `isPreparing`, `progress`, `cancel`; C12 `storeConsentedRecord`; the cross-cutting rules, the time-limit table and the error mapping; D-CD2, D-CD8, D-CD9, D-CD13; change notes CN-1, CN-2, CN-3, CN-4, CN-6, CN-32, CN-34, CN-35, CN-36, CN-CP8 in `inception/contract-design/contract-summary.md`.
- The contracts unit's deletion workflow, Session states and stand-ins: `construction/contracts/functional-design/functional-spec.md` sections 3, 4 and 7; its rules BR5.1 to BR5.10 and BR6.1 to BR6.4.
- What other units rely on: findings-report's `patientDeceased` need (`construction/findings-report/functional-design/functional-spec.md` section 15); document-intake's CN-DI4 and its rules BR8.5 and BR9.2 (`construction/document-intake/functional-design/`); feedback-insights NFR3.3, NFR3.4, NFR3.5 and NFR3.9 and its observability requirements (`construction/feedback-insights/nfr-requirements/`); case-processing's rules BR6.1 and BR6.3 and its `SessionProcessing.idleSince` field (`construction/case-processing/functional-design/rules.md`, `nfr-design/observability-design.md`).
- The code being replaced and the existing consumers: `contracts/standins/sessionPrivacy.ts`, `sessionLiveness.ts`, `betaConsentLookup.ts`, `container.ts`, `familyApi.ts`; `contracts/server/routes/boundary.ts`, `cookie.ts`; `contracts/server/registry/sessionKeyed.ts`; `contracts/server/retry/policies.ts`; `contracts/server/schemas/operations.ts`; `contracts/types/interfaces/units.ts`, `c6.ts`; `app/_skeleton/screens/StartScreen.tsx`, `app/_skeleton/forms.ts`; `text/catalogue.ts`.
- Answers Q1 to Q9: `functional-design-questions.md` in this folder.

## 1. Scope and boundaries

| In this unit | Not in this unit |
|---|---|
| The session ID and the `hbc_session` cookie's value and lifetime | The final screens, their wording, focus and announcements (family-ui, U8; the text catalogue) |
| Resolving the session and the gates for every family route | The route boundary itself: Origin check, no-store, mapping (contracts, U1), extended here with one gate level (CN-SP6) |
| Notice shown, processing consent, with the wording versions (Q9 A) | Approving the privacy wording before launch (founder or counsel, FR1.12, OQ6) |
| Relationship, age answer and the one guardian or adult declaration (Q1 A) | Report and letter wording for a patient who has died (findings-report, U6, given `patientDeceased`) |
| Locking the answers with the first accepted file chunk (Q2 A) | Receiving files and the upload limits (document-intake, U3) |
| Activity, the keep-alive, the idle clock, the 25-minute warning and the 30-minute end (Q3 A, Q4 A) | Whether a report is being prepared (case-processing, U5, asked) |
| One session per browser and "Start a new check" (Q5 A) | Building, storing and deleting the consented record (feedback-insights, U7) |
| `endSession`: cancel, consented record, every owner's deletion, own entries, resume, the 1-hour page and the operator commands | Deleting each owner's data (each owner, through `SessionDataOwner`) |
| Discard and finish, with a truthful answer within 10 s (Q7 A) | The job runner that runs the sweep (case-processing's worker) |
| The storage answer after the report (Q6 A) | Handing beta originals to the test set (document-intake, U3, and test-set-quality, U10) |
| The closed-beta consent behind the beta switch (Q8 A) | The session store and alerting products (chosen with hosting, OQ2) |
| `isLive` and `betaConsentFor` for document-intake (CN-DI4) | |
| Updating the existing skeleton routes, start screen and their tests to the new shapes (section 12.1) | |

## 2. Operations and their callers

| Operation | Called by | What it does | Workflow |
|---|---|---|---|
| `startSession({ cookieValue?, replaceExisting? })` | C1 `POST /session` | New session, or the live one kept (unless over-idle); with `replaceExisting`, ends the live one as discarded first | W1, W3 |
| `resolveSession({ cookieValue, purpose? })` | every C1 route, through the boundary; `purpose: discard` only from `DELETE /session` | `sessionId`, gates, `answersLocked`, `patientDeceased`; `SESSION_INVALID` otherwise | W2 |
| `recordConsent({ sessionId, noticeShown, processingConsent, noticeVersion, consentWordingVersion })` | C1 `POST /consent` | Notice shown and processing consent or decline | W4 |
| `recordDeclaration({ sessionId, relationship, authorisedToShare, patientIsMinor?, guardianDeclared?, adultDeclaration? })` | C1 `POST /declaration` | The declaration for the chosen path | W5 |
| `recordBetaConsent({ sessionId, agree, betaTextVersion })` | C1 `POST /beta-consent` (beta only) | Agree with a new beta consent ID, or decline | W7 |
| `lockAnswers(sessionId)` | C1 `PATCH /uploads/{fileId}` (the chunk route), before passing a chunk on, while the answers are not yet locked | Checks the gates and locks the answers in one step | W6 |
| `touchActivity(sessionId)` | the route boundary for every route that counts as activity; C1 `POST /session/keep-alive` | Activity: restarts the idle clock and clears the warning | W8 |
| `idleStatus(sessionId)` | C1 `GET /session/status` | `idleSeconds`, `warn`, `paused`; records the warning time | W9 |
| `recordStorageConsent({ sessionId, keep })` | C1 `POST /storage-consent` | The storage answer, once the full report is ready | W15 |
| `endSession({ sessionId, reason })` | `discardEverything`, C1 `POST /session/finish`, the sweep, `startSession` with `replaceExisting` | The one way a session ends | W11 |
| `discardEverything(sessionId)` | C1 `DELETE /session` | Discard on a live, over-idle or already ending session, with the 10 s answer | W12 |
| `idleSweep.run(signal?)` | case-processing's worker, every 60 s | Ends idle sessions, continues ENDING ones, raises the 1-hour page | W10, W14 |
| `isLive(sessionId)` (`SessionLiveness`) | document-intake's sweep | `live`, `ended` or `unavailable` | W16 |
| `betaConsentFor(sessionId)` (`BetaConsentLookup`) | document-intake's `releaseOriginal` | The beta consent ID or `null` | W17 |
| operator commands `stuck-endings`, `continue-endings` | the builder, from a shell on a worker host | List and continue sessions ENDING for 1 hour or more | W14 |

The browser never sends a session ID; the routes read the cookie and pass its value to `resolveSession` (ADR-004). No other unit reads the cookie. The calls this unit makes are: case-processing `preparationStatus` (CN-SP10), `progress` and `cancel`; feedback-insights `storeConsentedRecord`; `deleteSessionData` on every owner on the registry's deletion list.

## 3. Starting and resolving a session

### W1 Start a session (`startSession`)

1. Validate the input (BR1.5). `POST /session` needs no session and no gate; it is state-changing, so the Origin check applies (D-CD8). It is sent on page load and is not activity (BR5.1).
2. If the request carries the cookie of an ACTIVE session and `replaceExisting` is not set, check the idle end as in W10 step 3. If it is not due, answer that session with `isNew` false and write nothing (`lastActivityAt` does not move); the route answers 200 (BR1.1). family-ui uses this to return a family to their check after a reload, and to know that "Start a new check" must first ask (W3). If it is due, start its `endSession(idle)` without waiting and go on to step 4.
3. If `replaceExisting` is set and the cookie is of an ACTIVE session that is not past its idle end, run W3.
4. Otherwise create a Session: a new random `SessionId` (at least 128 bits, CN-3), state ACTIVE, `createdAt` and `lastActivityAt` now, revision 0, no children. Log `session.started` with no ID.
5. The route sets `hbc_session` with `HttpOnly; Secure; SameSite=Lax; Path=/`, no `Domain` and no lifetime (`contracts/server/routes/cookie.ts`), and answers 201. The ID is never put in a URL or a page (BR1.1).

### W2 Resolve a session on every request (`resolveSession`)

1. If the cookie value does not parse as a `SessionId`, or no Session has that ID, answer `SESSION_INVALID`.
2. If `purpose` is `discard` (only `DELETE /session` passes it), answer the session whether it is ACTIVE or ENDING, with no idle-end check, and let W12 decide (BR1.2, CN-SP15).
3. If the Session is ENDING, answer `SESSION_INVALID` (BR1.2). The route answers 401; family-ui shows the start screen, or in a tab that had a session "Your session ended and your documents were deleted. If you saved the report, it is still on your device." with "Start a new check" (AC7.4.8).
4. If it is ACTIVE and its `lastActivityAt` is 30 minutes or more ago, check the idle end as the sweep does (W10 step 3). If it is due, start `endSession(idle)` without waiting for it and answer `SESSION_INVALID` (BR5.5, CN-SP14); if case-processing cannot answer and the ceiling is not reached, serve the request (BR5.6).
5. Otherwise answer `sessionId`, the gates (`noticeShown`, `processingConsent`, `declarationsComplete`, `betaAnswered`), `answersLocked` and `patientDeceased` (BR1.2, BR3.7, BR4.1; CN-SP1, CN-SP2).
6. The boundary then checks the route's gate level (BR4.1; level `upload` also needs `answersLocked`, CN-SP6) and, for a route that counts as activity, calls `touchActivity` (W8).

A store failure answers `STORE_UNAVAILABLE` (503), never a live session by default. Resolving never counts as activity.

### W3 "Start a new check" while a check is open

1. family-ui shows "Start a new check" on the report, before-you-go and ended screens. If the session is live (family-ui knows from its own state, or from `POST /session` answering 200), it first asks "This will delete your current check. Continue?". On cancel, nothing is sent.
2. On yes, family-ui sends `POST /session` with `replaceExisting: true` (CN-SP11).
3. `startSession` runs `endSession(discarded)` for the live session (W11), waiting as in W12 step 4 (at most 10 s, BR7.4).
4. It then creates the new session (W1 step 4) and answers it with `previousDeleted` (true when every owner confirmed within the wait). The route sets the new cookie, replacing the old value.
5. If the cookie's session has already ended or is past its idle end, no question is needed: a new session starts (BR7.3, W1 step 2).

## 4. Notice, consent, declarations and the gate

### W4 Notice and processing consent (`recordConsent`)

1. The boundary resolves the session (gate level none). The call is activity.
2. If the answers are locked, answer `ANSWERS_LOCKED` (409, CN-SP5) (BR2.4).
3. If `noticeShown` is not true, or either version ID is missing or unknown to the text catalogue, answer `VALIDATION_FAILED` (BR2.1).
4. In one conditional write (BR1.5): if there is no ConsentRecord, create it with `noticeShownAt` now, `noticeVersion`, `consentWordingVersion`, `processingConsent` given or declined and `processingDecidedAt` now. If there is one, replace only `noticeVersion`, `consentWordingVersion`, `processingConsent` and `processingDecidedAt`; `noticeShownAt`, `beta` and `storageConsent` are kept (BR2.1). Answer 204.
5. A decline closes the gate (BR2.2): family-ui shows that the check cannot run without consent, with back and leave. Going back and consenting is step 4 again, and the journey continues (AC1.4.4).

### W5 Relationship and declarations (`recordDeclaration`)

1. The boundary resolves the session (gate level consent). The call is activity. If the answers are locked, answer `ANSWERS_LOCKED` (BR2.4).
2. Check the fields belong to the chosen path, else `VALIDATION_FAILED` (BR3.2). The paths (Q1 A):

| Relationship | Age question | Declaration needed | Complete when |
|---|---|---|---|
| `self` (Mine) | none | none | `authorisedToShare` |
| any other of the six | `patientIsMinor` required | under 18: `guardianDeclared` | `authorisedToShare` and `guardianDeclared` |
| | | 18 or over: exactly one `adultDeclaration` | `authorisedToShare` and one of `patient-agrees`, `patient-cannot-decide`, `patient-has-passed-away` |

3. In one conditional write, replace the PatientDeclaration with the answers, `complete` and `declaredAt` now (BR2.3).
4. If complete, answer 204; else answer `DECLARATION_INCOMPLETE` (C1 422 `VALIDATION_FAILED`), and the gate stays closed (BR3.1 to BR3.5). family-ui keeps the family on screen 2 and names the missing item in text next to it, moves focus there and announces it (AC1.5.2).

The relationship, age answer and declaration never leave this unit. Only `patientDeceased` is derived from them, for wording (BR3.7). No field accepts a proof, and the declaration texts the version IDs point to avoid "deceased", "death certificate", "legal heir" and "proof" (BR3.6).

### W6 The upload gate and the lock with the first chunk

1. Every gated route resolves the session and is refused with 403 `GATE_NOT_PASSED` unless `noticeShown`, `processingConsent`, `declarationsComplete` and `betaAnswered` are all true (gate level `all`, BR4.1). This covers `POST /uploads` (announce), every other `/uploads` route and `/processing`, so a direct request that skips the screens is refused.
2. Announcing a file (`POST /uploads`) sends only the file's size, type, name and checksum and no bytes, so it takes no lock: a file refused at announce (for example `LIMIT_FILE_SIZE` or `BILL_STAGE_REQUIRED`) leaves the answers unlocked.
3. The chunk route (`PATCH /uploads/{fileId}`), before it passes a chunk to document-intake: if `resolveSession` answered `answersLocked` true, go on. Otherwise call `lockAnswers` (CN-SP6), which in one conditional write checks that every gate is passed and sets `answersLockedAt` (log `session.answers-locked`). The route passes the chunk on only when the lock succeeded (BR2.4):

| `lockAnswers` answer | Route answer | Chunk passed on | Next |
|---|---|---|---|
| success (or already locked) | as `appendChunk` answers | yes | answers locked for good |
| `GATE_NOT_PASSED` (a change in another tab closed a gate) | 403 `GATE_NOT_PASSED` | no | family-ui returns to screen 2; the next chunk after the answers are complete again takes the lock |
| `SESSION_INVALID` (the session is ending) | 401 | no | family-ui shows the ended or start screen |
| `STORE_UNAVAILABLE` or `INTERNAL` | 503 or 500 | no | family-ui sends the chunk again, which tries the lock again |
| no answer (the process stopped) | none | no | family-ui's resume asks the offset and sends the chunk again |

4. The completion route (`POST /uploads/{fileId}/complete`) and the PDF password route (`POST /uploads/{fileId}/password`) use gate level `upload`: all gates and `answersLocked` true, else 403 `GATE_NOT_PASSED`. So no byte is accepted, no file completed and no PDF opened while the answers are unlocked, whatever happened between announce and the first chunk.
5. From the lock on, consent, declarations and beta consent answer `ANSWERS_LOCKED`, so the gates can no longer close. family-ui no longer offers to change them; "Discard everything" is the way to withdraw (W12). The storage answer is not locked (W15).

### W7 Closed-beta consent (`recordBetaConsent`)

Only while the runtime setting `betaEnabled` is on (it is fixed off today and off in production after launch, AC9.5.3).

1. After screen 2, family-ui shows the separate beta screen explaining that originals are kept for testing, with agree and decline. `betaAnswered` is false until the tester answers, so upload stays blocked (BR4.1, BR9.2).
2. `POST /beta-consent` (CN-SP7) resolves the session (gate level consent); the call is activity. If locked, `ANSWERS_LOCKED`. If `betaTextVersion` is unknown, `VALIDATION_FAILED`.
3. Agree: in one conditional write, set `BetaConsent` agree with a new random `BetaConsentId` and `decidedAt` now. Decline: set decline with no ID. Either makes `betaAnswered` true, and a later repeat consent keeps it (W4 step 4). Answer 204.
4. A decline means no hand-over for this session; the check runs as normal. A tester who agreed and later wants out uses the reference code document-intake shows them, with test-set-quality.

With the switch off, `recordBetaConsent` answers `VALIDATION_FAILED`, `betaAnswered` is always true and the screen never shows (BR9.1).

## 5. Activity and the idle clock

### W8 Activity and the keep-alive (`touchActivity`)

1. The route boundary calls `touchActivity` after the gates and input checks for every route that counts as activity: every state-changing family route except `POST /session`, which is sent on page load and never moves `lastActivityAt` for a kept session (W1 step 2) (BR5.1). `GET /progress`, `GET /session/status` and every other read declare activity false.
2. family-ui sends `POST /session/keep-alive` (CN-SP9) at once when the family presses "Keep going", and on a real tap, scroll or keypress at most once every 60 seconds. It sends nothing on its own timers.
3. In one conditional write: `lastActivityAt` now; `idleWarningShownAt` cleared. Answer 204. Log `session.keep-going` only for "Keep going" (CN-SP9 body `kind`).
4. An ENDING, unknown or over-idle session answers `SESSION_INVALID` (BR5.2).

### W9 Idle status and the 25-minute warning (`idleStatus`)

1. `GET /session/status` resolves the session (gate level none) and is not activity.
2. Ask case-processing `preparationStatus` (CN-SP10). If preparing, or if the call fails, answer `paused` true, `warn` false, `idleSeconds` 0 (BR5.3, BR5.6).
3. Otherwise compute the idle start as the later of `lastActivityAt` and `preparationEndedAt` (when present), and `idleSeconds` from it.

```text
idleStart   = max(lastActivityAt, preparationEndedAt or none)
idleSeconds = now - idleStart            (0 while preparing or unknown)
warn        = not paused and idleSeconds >= 1500
ceilingFrom = max(lastActivityAt, preparationEndedAt as last answered)
idleEndDue  = (not paused and idleSeconds >= 1800)
              or (now - ceilingFrom >= 7200)
```

4. If `warn` and `idleWarningShownAt` is not set, set it (one conditional write that does not touch `lastActivityAt`) and log `session.idle-warning`.
5. Answer `{ idleSeconds, warn, paused }`. family-ui keeps a local count from `idleSeconds`, reads the status again on load, when the tab becomes visible and when its count reaches 25:00 and 30:00, and shows the warning with "Keep going" focused, the minutes left (from 1,800 minus `idleSeconds`) and that the documents will be deleted, announced to screen readers (AC7.4.7). At 24:59 there is no warning (BR5.4).

### W10 The idle sweep (`idleSweep.run`)

The scheduled job `session-idle-sweep`, `intervalSeconds` 60, registered with case-processing's worker at start-up; runs never overlap (BR5.7; CN-1, CN-CP8).

1. **End what is due.** Select every ACTIVE session whose `lastActivityAt` is 30 minutes or more ago (sessions with more recent activity cannot be due).
2. For each, ask `preparationStatus` unless the ceiling is already reached on `lastActivityAt` alone.
3. Decide with the computation of W9: if `idleEndDue`, make the ENDING write of `endSession(idle)` (W11 step 1), which takes moments and stops the session being opened. If `preparationStatus` failed and the ceiling is not reached, skip the session and count it (BR5.6). If preparing, skip it.
4. **Continue endings.** Select the ENDING sessions whose claim has expired, including those just marked, oldest `endingSince` first. Run at most 10 at a time (W11 from step 2), starting no new attempt once 45 s of the run have passed; what is left waits for the next run (BR5.7). The run returns when the endings it is running have finished their current attempt, so it lasts about 55 s at most.
5. Count the sessions ENDING for 1 hour or more; if any, raise `alert.session-privacy.ending-stuck` with the count (BR6.7). If any session was skipped because `preparationStatus` failed, raise `alert.session-privacy.preparation-unknown` with the count (BR5.6).
6. Send the gauges (ACTIVE, ENDING, ENDING over 1 hour) and `session.sweep` with `processed` and the duration (BR11.1).
7. If the abort signal fires, start no new attempt and return what was processed (CN-CP8).
8. Answer `{ processed }`; a failure answers its code and the job runner raises `alert.scheduled-job-failed`. A run that did not start on time raises `alert.scheduled-job-missed` (contracts BR6.4). Because every run selects everything due and does step 1 before any slow work, a session is marked ENDING within 31 minutes of unpaused idle while the runs start on time, and each missed or skipped run adds up to one more minute, with that alert. A request in the meantime is refused at 30:00 (W2 step 4), so the family is never served past it (BR5.5).

## 6. Ending a session and deleting everything

### W11 `endSession`

1. **Mark ending.** In one conditional write (BR6.1): if ACTIVE, set state ENDING and `endingProgress` with the reason, `jobCancelled` false, `consentedRecordStep` pending, `ownersConfirmed` empty and `endingSince` now, and take the ending claim (raise `endingClaimToken`, set `endingClaimUntil` to now plus 2 minutes). Log `session.ending` with the reason. If already ENDING, keep its reason (a discard is handled by W12) and take the claim only if it has expired; otherwise leave it to its runner. If there is no record, `SESSION_INVALID`. From here the cookie no longer resolves and no answer or activity can be written.
2. **Cancel the job.** If `jobCancelled` is false, case-processing `cancel`. On success set `jobCancelled`. On failure raise `alert.job-cancel-failed`, release the claim, and stop: the next sweep continues (BR6.2). No owner is asked to delete until the job is cancelled (contracts BR5.7).
3. **Consented record.** If `consentedRecordStep` is pending (BR6.3):
   - reason `discarded`, `discardRequestedAt` set, or storage answer not yes: `not-needed`;
   - otherwise, for each attempt: one claim-token write that re-checks the reason and `discardRequestedAt`, raises `consentedRecordAttempts` (refused at 4), sets `consentedRecordAttemptAt` and renews the claim; only then `storeConsentedRecord(sessionId)`, limited to 10 s; after a failure wait 1, 2 and 4 s. `{ stored: true }` gives `stored`; `{ stored: false, reason: "nothing-to-store" }` gives `not-needed`; when the 4th counted attempt has failed, `dropped` and `alert.consented-record-dropped`. Deletion then goes ahead (R-02). If the re-check finds a discard, the step becomes `not-needed` and no attempt is made.
   This step always ends before step 4, because `storeConsentedRecord` does not check consent itself and refuses once feedback-insights' deletion has started.
4. **Owners delete.** Take the deletion list from the registry: every owner unit other than session-privacy. For each owner not in `ownersConfirmed`, in parallel: before each attempt, raise its count in `ownerDeletionAttempts` and renew the claim in one claim-token write; then `deleteSessionData` with 10 s per attempt. The first 6 attempts wait 1, 2, 4, 8 and 16 s between them; after that, one attempt per sweep run. Add each owner that answers deleted to `ownersConfirmed`. When an owner's 6th attempt has failed, raise `alert.owner-delete-failed` once for this ending and leave the session ENDING (BR6.4).
5. **Own entries.** When every owner is in `ownersConfirmed`, delete the Session, its ConsentRecord with any BetaConsent, and its PatientDeclaration in one step. Log `session.ended` with the reason. The session is ENDED: nothing of it remains here (BR6.5).
6. Every write of steps 2 to 5 carries the claim token and renews the claim; a write refused because the token changed means another runner took over, and this one stops at once. Because the claim is renewed before each attempt and lasts 2 minutes, it always outlasts the attempt (at most 10 s) and the wait (at most 16 s) in progress (BR6.6).

```mermaid
sequenceDiagram
    autonumber
    participant F as family-ui route
    participant SP as session-privacy
    participant CP as case-processing
    participant FI as feedback-insights
    participant O as Each owner unit
    F->>SP: discard, finish or replace
    SP->>SP: mark ENDING, take the claim
    SP->>CP: cancel
    CP-->>SP: cancelled
    alt finished or idle, storage answer yes, no discard
        SP->>SP: count the attempt, renew the claim
        SP->>FI: storeConsentedRecord, up to 4 counted attempts
        FI-->>SP: stored, nothing to store, or dropped with an alert
    end
    par every owner not yet confirmed
        SP->>SP: count the attempt, renew the claim
        SP->>O: deleteSessionData
        O-->>SP: deleted, or failed with an alert after 6 attempts
    end
    SP->>SP: all confirmed, delete own entries
    SP-->>F: within 10 s, deletionConfirmed true or false
```

Text fallback: a family request marks the session ending and takes the ending claim. session-privacy cancels the job, stores the consented record only for a finished or idle session with storage consent yes and no discard (counting each attempt before making it, and dropping the record with an alert after the 4th failure), asks every owner not yet confirmed to delete, counting each attempt and alerting after 6 failures, and deletes its own entries once all have confirmed. The family request is answered within 10 seconds with whether deletion is confirmed; the rest carries on and the sweep continues anything left.

### W12 "Discard everything" (`discardEverything`)

1. family-ui asks the family to confirm. On cancel, nothing is sent and nothing is deleted (AC7.3.2).
2. On confirm, `DELETE /session` (state-changing: Origin check) resolves the session with `purpose: discard` (W2 step 2), so a session already past its idle end, or already ENDING, is still answered (CN-SP15). An unknown or ENDED ID gets 401 and family-ui shows the start.
3. `discardEverything` then, in one conditional write (BR7.1):
   - ACTIVE (over-idle or not): `endSession(discarded)` (W11 step 1). The consented record is never stored.
   - ENDING with `consentedRecordStep` pending: the reason becomes `discarded` and `discardRequestedAt` is set, so no new store attempt starts (W11 step 3 re-checks it). If an attempt was counted within the last 10 s (`consentedRecordAttemptAt`), it may be in flight: ask feedback-insights `deleteSessionData` at once, which sets its closed marker so the attempt's token write is refused and nothing is stored unless its record write had already been accepted; add feedback-insights to `ownersConfirmed` when it confirms. Log `session.discard-override`.
   - ENDING with the step already `stored`, `dropped` or `not-needed`: nothing changes about the record; the ending simply continues.
4. The ending runs (or its current runner is waited for) for at most 10 s from the confirm (BR7.4). If every owner has confirmed by then, answer `deletionConfirmed` true; otherwise answer false, raise `alert.session-privacy.deletion-pending`, and let the ending go on (in this process if it can, otherwise from the next sweep).
5. The route clears the cookie and answers 202 with `{ deleted }` (CN-SP12) in every case of step 3. family-ui shows "Your documents were deleted." or "Your documents can no longer be opened and are being deleted." and returns the family to the start (Q7 A).
6. Other tabs get `SESSION_INVALID` on their next request and show the ended screen (BR1.3).

### W13 "I'm done" (`POST /session/finish`)

1. On the before-you-go screen, after the download prompt (FR2.7, family-ui), the family completes "I'm done".
2. The route resolves the session and runs W11 with reason `finished`, waiting at most 10 s as in W12 step 4; the consented record is stored first when the storage answer is yes (BR7.2).
3. The route clears the cookie and answers 202 with `{ deleted }`.

A family who closes the tab instead is ended by the sweep with reason `idle`, which stores the consented record the same way (AC7.2.6 counts only no answer as no).

### W14 Resuming an ENDING session, and the stuck-session commands

1. Each sweep run selects every ENDING session whose `endingClaimUntil` has passed (W10 step 4), whatever its reason.
2. It takes the claim (a conditional write that raises the token) and continues W11 from step 2, skipping every step already done: `jobCancelled` true is not cancelled again; a consented-record step that is `stored`, `dropped` or `not-needed` is not run again, and a pending one continues with the counted attempts left; owners in `ownersConfirmed` are not asked again (BR6.6; CN-4).
3. An owner that keeps failing is asked again once on every run after its first 6 attempts, so the session leaves ENDING as soon as the owner recovers. At 1 hour ENDING the builder is paged (BR6.7).
4. The builder fixes the failing owner, then from a shell on a worker host runs `stuck-endings`, which prints to that terminal only the sessions ENDING for 1 hour or more with their `endingSince`, reason, unconfirmed owners and attempt counts, and `continue-endings` with one session ID from that list or `--all`, which takes the expired claim and runs steps 2 and 3 at once, calling each unconfirmed owner's `deleteSessionData`. Neither has an HTTP route, both are safe to repeat, and both log only counts and outcomes, never an ID (BR6.8, BR1.4). This is the hand-run deletion within 1 day that feedback-insights NFR3.9 asks for.

## 7. Storage consent after the report

### W15 `recordStorageConsent`

1. family-ui shows the storage question only after the report, as optional, in plain words, with "Yes, keep it" and "No thanks" of equal size and weight and neither pre-selected (AC7.2.7, family-ui).
2. `POST /storage-consent` resolves the session (gate level all); the call is activity.
3. Ask case-processing `progress`. If `NOT_FOUND` or `reportReady` false, answer 403 `GATE_NOT_PASSED` (BR8.1, CN-SP8). If the call fails, answer its code.
4. In one conditional write, set `storageConsent` yes or no and `storageDecidedAt` now (BR8.2). Answer 204. Log `session.storage-answer` with no value.
5. The family can change the answer until the session ends; the latest counts. The answer is read only in step 3 of the ending, after the ENDING write, so nothing can change it while the session ends. No answer counts as no; Discard always counts as no, including a discard that reaches an ending already started (W12 step 3).

## 8. Lookups for document-intake

### W16 `isLive` (`SessionLiveness`)

1. If the ID does not parse, `unavailable`.
2. Read the Session. ACTIVE: `live`. ENDING, or no record with that ID: `ended`. Any failure, time-out or missing wiring: `unavailable` (BR10.1). The answer is always a success `Result`, so document-intake's sweep never treats a live session as ended by mistake.

### W17 `betaConsentFor` (`BetaConsentLookup`)

1. If `betaEnabled` is off, `null` (BR9.1).
2. Read the ConsentRecord. If it has a BetaConsent `agree`, answer its `betaConsentId`, whether the session is ACTIVE or ENDING; otherwise `null` (BR9.3).
3. A malformed ID answers `VALIDATION_FAILED`; a store failure answers `STORE_UNAVAILABLE`, and document-intake deletes the original without a hand-over and raises `alert.beta-handover-failed` (R-03).

## 9. State machines

### A session

```mermaid
stateDiagram-v2
    [*] --> ACTIVE: startSession
    state ACTIVE {
        [*] --> Answering
        Answering --> Ready: notice, consent, declaration and beta answer all complete
        Ready --> Answering: a new answer leaves them incomplete
        Ready --> Locked: first chunk admitted with lockAnswers
    }
    ACTIVE --> ENDING: endSession with reason finished, idle or discarded
    ENDING --> ENDING: a discard turns the reason into discarded while the record step is pending
    ENDING --> ENDING: cancel or an owner failed, or a process stopped, and the sweep resumes
    ENDING --> [*]: every owner confirmed and own entries deleted, so ENDED
```

Text fallback: a session starts ACTIVE. Inside ACTIVE it is Answering until the notice, processing consent, the declaration and (in the beta) the beta answer are all complete, which makes it Ready, so uploads pass the gate. Before the first chunk is admitted, a new answer can make it Answering again. The first chunk is admitted only together with the lock (Locked), and the answers cannot change after that. Any end (finished, idle or discarded) moves it to ENDING in one step, after which the cookie no longer resolves except for a discard. A discard that reaches an ENDING session whose consented record has not been dealt with turns its reason into discarded. It stays ENDING while the job cancel or an owner's deletion fails or a process stops, and the sweep resumes it. When every owner has confirmed and this unit's entries are deleted, nothing of it remains: that is ENDED, which is not stored.

| From | Event | To | Rules |
|---|---|---|---|
| (none) | `startSession` | ACTIVE, Answering | BR1.1 |
| Answering | the latest answers are complete | Ready | BR2.3, BR4.1 |
| Ready | a change before the lock leaves them incomplete | Answering | BR2.3 |
| Ready | the first chunk, admitted with `lockAnswers` | Locked | BR2.4 |
| Locked | a change of consent, declaration or beta answer | Locked (refused, `ANSWERS_LOCKED`) | BR2.4 |
| ACTIVE (any) | `endSession` (discard, finish, idle end, replace) | ENDING | BR6.1 |
| ENDING | a discard while `consentedRecordStep` is pending | ENDING, reason discarded | BR6.1, BR7.1 |
| ENDING | cancel fails, an owner fails, or a process stops | ENDING (alert; the sweep resumes) | BR6.2, BR6.4, BR6.6 |
| ENDING | 1 hour since `endingSince` | ENDING (page; operator commands) | BR6.7, BR6.8 |
| ENDING | every owner confirmed, own entries deleted | ENDED (no record) | BR6.5 |

The contracts unit's three states and transitions (ACTIVE, ENDING, ENDED; contracts functional-spec section 3) are kept unchanged; Answering, Ready and Locked are views of ACTIVE derived from the answers and `answersLockedAt`, not a stored state.

### The idle clock of an ACTIVE session

```mermaid
stateDiagram-v2
    [*] --> Counting: session started
    Counting --> Counting: activity, clock restarts
    Counting --> Paused: a job is queued, running or held
    Paused --> Counting: preparation ends, clock restarts from then
    Counting --> Warned: 25 minutes idle, warning time recorded
    Warned --> Counting: Keep going or other activity
    Warned --> Ended: 30 minutes idle
    Counting --> Ended: 30 minutes idle with no status read
    Paused --> Ended: 2 hours since the later of the last real action and the last preparation end
    Ended --> [*]
```

Text fallback: the clock counts from the last activity. While a report is being prepared (or case-processing cannot say), it is paused, and when preparation ends it restarts from that moment. At 25 minutes of idle the status read answers `warn` and the time is recorded; "Keep going" or any other activity restarts it. At 30 minutes of idle the session ends with reason `idle`, by the sweep or at the next request, whether or not the warning was seen. A session paused for 2 hours since the later of its last real action and its last end of preparation ends anyway. Ended here is the move to ENDING above.

## 10. Business scenarios (synthetic data)

| # | Scenario | Expected |
|---|---|---|
| S1 | Priya opens the start screen on her phone, reads screen 1, ticks consent, chooses "Mine", ticks "I am authorised to share these documents" and continues | Session created; consent and declaration recorded with the two version IDs; gates pass; upload opens after two screens; nothing asked about her (BR1.1, BR2.1, BR3.2) |
| S2 | A script sends `POST /uploads` with a fresh cookie and no consent | 403 `GATE_NOT_PASSED`; no file record created (BR4.1) |
| S3 | Meera chooses "My parent's", answers 18 or over and ticks nothing else | `DECLARATION_INCOMPLETE`; she stays on screen 2 with the missing declaration named (BR3.5) |
| S4 | Anil chooses "My parent's", 18 or over, "My parent has passed away and I have authority to act", and ticks authorisation | Complete; `patientDeceased` true in `resolveSession`; the report and letters avoid recovery wording; the storage record, if any, has no trace of it (BR3.5, BR3.7) |
| S5 | A parent chooses "My child's", under 18, and ticks the guardian declaration | Complete; upload opens; no proof asked (BR3.4, BR3.6) |
| S6 | Priya declines consent, then goes back and consents | First: gate closed, nothing uploaded. Then: journey continues (BR2.2) |
| S7 | Meera's first chunk is accepted, then she tries to change "My parent's" to "Mine" | `ANSWERS_LOCKED`; family-ui offers "Discard everything" instead (BR2.4) |
| S8 | Meera announces a file; in a second tab she declines consent; back in the first tab the first chunk is sent | `lockAnswers` answers `GATE_NOT_PASSED`; the chunk is refused; after she consents again, the next chunk takes the lock and is accepted (BR2.4) |
| S9 | The session store times out on `lockAnswers` for a first chunk | 503; no byte passed to document-intake; the resent chunk takes the lock and is accepted (BR2.4) |
| S10 | Priya last taps at 10:00; the report is prepared from 10:00 to 10:12; she reads without touching | Status paused until 10:12; warning at 10:37; refused from 10:42 and marked ENDING by 10:43 (BR5.3 to BR5.5) |
| S11 | Meera scrolls a long report for 40 minutes | A keep-alive at most once a minute; no warning; the session stays (BR5.2) |
| S12 | Priya's phone sleeps for 45 minutes with the warning never seen | The sweep marked the session ENDING by 31 minutes; on return the tab shows "Your session ended..." (BR5.5; AC7.4.6, AC7.4.8) |
| S13 | Priya reloads the start page after 35 minutes away, before the sweep ran | `POST /session` starts the idle end of the old session and answers 201 with a new session (BR1.1) |
| S14 | `preparationStatus` fails for 3 minutes while a session is 30 minutes idle | Not ended on those sweeps; `alert.session-privacy.preparation-unknown`; ended on the first sweep after it answers (BR5.6) |
| S15 | Anil confirms "Discard everything" while the checks step runs | Job cancelled before any owner deletes; no consented record; all owners confirm in 2 s; "Your documents were deleted."; returned to the start (BR6.2, BR7.1) |
| S16 | Same, but findings-report's store is down | After 10 s: "Your documents can no longer be opened and are being deleted."; `alert.session-privacy.deletion-pending`; `alert.owner-delete-failed` after 6 attempts; the sweep keeps asking; paged at 1 hour; the builder runs `continue-endings` once the store is back (BR6.4, BR6.7, BR6.8, BR7.4) |
| S17 | Meera answered "Yes, keep it", left the phone for 35 minutes, comes back and presses "Discard everything" before the sweep ran | The discard route resolves the over-idle session for discard; it ends as discarded; no record is stored; 202 and the cookie cleared (BR1.2, BR7.1) |
| S18 | Meera answered "Yes, keep it"; the sweep marks her session ENDING as idle; seconds later, before the store attempt, she presses "Discard everything" | The reason becomes discarded and `discardRequestedAt` is set; the store step finds it and records `not-needed`; no record (BR6.1, BR6.3, BR7.1) |
| S19 | As S18, but the discard arrives while the store attempt is in flight | feedback-insights is asked to delete at once; its closed marker refuses the attempt's token write; no record unless the record write had already been accepted (BR7.1) |
| S20 | Meera answers "Yes, keep it", then "No thanks", then closes the tab | Ended as idle; storage answer no; no record stored (BR8.2) |
| S21 | Priya answers "Yes, keep it" and taps "I'm done"; the record store fails 4 times | `alert.consented-record-dropped`; deletion goes ahead; nothing kept (BR6.3) |
| S22 | A script posts `storage-consent` before the report is ready | 403 `GATE_NOT_PASSED` (BR8.1) |
| S23 | Two tabs of one browser; tab B discards | Tab A's next request gets 401 and shows the ended screen (BR1.3) |
| S24 | On the report screen Priya taps "Start a new check" and confirms | Old session ended as discarded; new session and cookie; `previousDeleted` true (BR7.3) |
| S25 | The worker stops after counting the 2nd store attempt, before calling | The claim expires after 2 minutes; the next sweep continues with attempts 3 and 4 only; at most one record exists (BR6.3, BR6.6) |
| S26 | Beta switch on; a tester declines the beta screen | Upload opens; `betaConsentFor` answers null; originals deleted after reading (BR9.2) |
| S27 | Beta switch on; a tester agrees, then goes back and changes the processing consent wording version before uploading | The beta answer and its ID are kept (BR2.1); `betaConsentFor` answers it while the session exists, including while ENDING (BR9.3) |
| S28 | document-intake's sweep asks `isLive` while the session store is down | `unavailable`; nothing deleted on that run (BR10.1) |

## 11. Error handling and edge cases

| Failure or edge case | Where | Handling |
|---|---|---|
| Cookie missing, malformed, unknown, ENDING | every route except discard | `SESSION_INVALID` (401); no case shown (BR1.2) |
| Over-idle or ENDING session on `DELETE /session` | W12 | Resolved for discard; ended or overridden as discarded; 202 with `{ deleted }`, cookie cleared (BR7.1) |
| Over-idle session on `POST /session` | W1 | Its idle end starts; a new session is answered 201 (BR1.1) |
| Session store slow or down | any operation | `STORE_UNAVAILABLE` (503) after the store call's 5 s limit and its retries; never a live session by default; the sweep run fails and the next catches up |
| Two writes to one session at once | any family write | The second finds the revision changed and decides again, at most 3 times, then `STORE_UNAVAILABLE` (BR1.5) |
| A write races the ENDING write | consent, activity, storage answer | Conditional on ACTIVE, so it either lands before ENDING or answers `SESSION_INVALID` (BR1.5) |
| `lockAnswers` fails for the first chunk (`GATE_NOT_PASSED`, `SESSION_INVALID`, `STORE_UNAVAILABLE`, `INTERNAL`, or the process stops) | W6 | The chunk is not passed to document-intake; the route answers the code; the next chunk tries the lock again; complete and password routes refuse until locked (BR2.4) |
| A late upload chunk during deletion | document-intake | Refused there with `SESSION_INVALID` once its marker is set (CN-6); resolution also refuses new requests |
| `preparationStatus` fails | status, sweep, resolve, start | Paused for that check; alert from the sweep; the 2-hour ceiling from the last real action (BR5.6) |
| `progress` fails at the storage answer | W15 | Its code (`STORE_UNAVAILABLE` or `INTERNAL`); nothing recorded; the family can try again |
| `cancel` fails | ending step 2 | `alert.job-cancel-failed`; stays ENDING; the next sweep tries again; no owner deletes before it succeeds (BR6.2). document-intake's 24-hour clean-up still removes any original past its cap |
| `storeConsentedRecord` fails | ending step 3 | 4 counted attempts in all, then dropped with an alert; deletion goes ahead (BR6.3) |
| A discard arrives during an ending | ending step 3 | Before the store step or between attempts: `not-needed`. During an attempt: feedback-insights closed at once (BR7.1). After the step finished: no change to the record |
| An owner fails to delete | ending step 4 | 6 counted attempts with waits, then one per sweep run; one alert per owner; stays ENDING; page at 1 hour; operator commands (BR6.4, BR6.7, BR6.8) |
| The process stops mid-ending | any step | The 2-minute claim expires; the next sweep continues from the progress and the counted attempts without repeating a step (BR6.6) |
| Many sessions due at once | sweep | All due sessions are marked ENDING first; at most 10 endings run at once; leftovers wait for the next run (BR5.7) |
| The family presses Discard twice, or in two tabs | W12 | The second request finds the session ENDING with reason discarded; 202 with the current `{ deleted }` |
| "Start a new check" and the old ending is slow | W3 | The new session starts after at most 10 s; `previousDeleted` false; the old ending goes on |
| Unknown version ID in consent or beta consent | W4, W7 | `VALIDATION_FAILED`; nothing recorded (BR2.1, BR9.2) |
| A declaration field from another path | W5 | `VALIDATION_FAILED` (BR3.2) |
| A change after the lock | W4, W5, W7 | `ANSWERS_LOCKED` (BR2.4) |
| `recordBetaConsent` with the switch off | W7 | `VALIDATION_FAILED` (BR9.1) |
| The sweep's abort signal fires | W10 | Starts no new attempt; endings in progress keep their claims and finish their attempt or let the claim expire (CN-CP8) |
| A session with no consent and no file idles out | W10 | Ended as idle; every owner is asked and answers deleted at once (idempotent, contracts BR5.4) |
| An unexpected error | anywhere | `INTERNAL` with no detail in the reason; logged with its code |

Retries happen only where the time-limit table names them: the store call, `storeConsentedRecord` (session-privacy's retries, since feedback-insights makes none, CN-34) and each owner's `deleteSessionData`; the one addition is that an owner still failing after its 6 attempts is tried once per sweep run until it confirms, because the session must stay ENDING until it does (ADR-002). No family operation is retried by this unit; family-ui may repeat a request, and every operation is safe to repeat.

## 12. Change notes CN-SPn

All are entered with this unit's code generation under change notes in `inception/contract-design/contract-summary.md`, and each lands in the same commit as every consumer (D-CD4). This design does not edit `contract-summary.md` or any other unit's files. "Lands with" says who writes each consumer change: **U2** means this unit's code generation, in the same change that replaces the stand-in; **U8** means family-ui's own build later.

| Change note | Change | Kind | Affects, and lands with |
|---|---|---|---|
| CN-SP1 | **C7 `resolveSession` output** adds `patientDeceased: boolean` (true only for a complete declaration with `adultDeclaration` `patient-has-passed-away`) and `answersLocked: boolean`. This is the change findings-report recorded as owed by U2 (its functional-spec section 15): the family routes pass `patientDeceased` as the audience to `reportContent` and `generateLetter` (BR1.2, BR3.7) | Additive | `units.ts`, `operations.ts`, the stand-in's tests (U2); the report and letter routes in `familyApi.ts` that build the audience (U2); findings-report reads it only through those routes |
| CN-SP2 | **`SessionGates`** adds `betaAnswered: boolean` (always true with the beta switch off), and the route boundary's gate level `all` also requires it (`boundary.ts` `gatesPassed`) (BR4.1, BR9.2) | Additive field; behaviour unchanged while the switch is off | `units.ts`, `boundary.ts` and its tests (U2) |
| CN-SP3 | **C7 `recordDeclaration` and C1 `POST /declaration`**: `adultConsentOrAuthorityDeclared` and `patientDeceased` are replaced by `adultDeclaration` (`patient-agrees`, `patient-cannot-decide`, `patient-has-passed-away`), exactly one on the adult path; a field from another path is refused with `VALIDATION_FAILED`; `guardianDeclared` stays for the minor path (Q1 A; BR3.2 to BR3.5) | Breaking (change note): input shape | `operations.ts` `RecordDeclarationInput`, `familyApi.ts` `DeclarationBody` and the `/declaration` OpenAPI document, `app/_skeleton/forms.ts` (`DeclarationAnswers`, `needsAdultConsent`, `declarationProblems`, `declarationBody`), `app/_skeleton/screens/StartScreen.tsx` (three adult tick boxes), the declaration text keys in `text/catalogue.ts`, and their unit tests and the skeleton end-to-end tests under `tests/e2e/skeleton` (all U2) |
| CN-SP4 | **C7 `recordConsent` and C1 `POST /consent`**: add required `noticeVersion` and `consentWordingVersion` (text-catalogue version IDs; unknown values refused); remove `betaConsent` (now its own operation, CN-SP7); `processingConsent` true without `noticeShown` true is refused with `VALIDATION_FAILED` instead of being recorded as false; a repeat keeps the beta and storage answers (Q9 A; BR2.1) | Breaking (change note): required fields and a removed field | `operations.ts` `RecordConsentInput`, `familyApi.ts` `ConsentBody` and the `/consent` OpenAPI document, `StartScreen.tsx` (sends the two version IDs of the texts it shows), `text/catalogue.ts` (a version ID for the notice, the consent wording, the declaration texts and the beta text, and the lookup that checks them), and their unit and skeleton end-to-end tests (all U2) |
| CN-SP5 | **Error code `ANSWERS_LOCKED`** (in-process; C1 code of the same name, 409) in the error registry, the browser codes and the text catalogue; answered by `recordConsent`, `recordDeclaration` and `recordBetaConsent` once the answers are locked (BR2.4) | Additive | `contracts/server/errors/registry.ts`, `text/catalogue.ts`, the `/consent`, `/declaration` and `/beta-consent` OpenAPI documents (U2) |
| CN-SP6 | **New C7 operation `lockAnswers(sessionId)` and gate level `upload`.** The chunk route `PATCH /uploads/{fileId}` calls `lockAnswers` before `appendChunk` whenever `answersLocked` is false and passes the chunk on only on success; `lockAnswers` checks every gate and sets `answersLockedAt` in one step, answers `GATE_NOT_PASSED`, `SESSION_INVALID`, `STORE_UNAVAILABLE` or `INTERNAL` otherwise, and is safe to repeat. The boundary's `GateLevel` adds `upload` (all gates and `answersLocked`), used by `POST /uploads/{fileId}/complete` and `POST /uploads/{fileId}/password`, which refuse with `GATE_NOT_PASSED` until locked. `POST /uploads` (announce) is unchanged (Q2 A; BR2.4) | Adding an operation and a gate level: additive; a new refusal on three routes | `units.ts`, `boundary.ts`, `familyApi.ts` (chunk, complete and password routes and their OpenAPI documents) and their tests (U2) |
| CN-SP7 | **New C7 operation `recordBetaConsent({ sessionId, agree, betaTextVersion })` and C1 `POST /beta-consent`** (gate level consent; 204, 401, 403 `GATE_NOT_PASSED` before any consent, 409 `ANSWERS_LOCKED`, 422 `VALIDATION_FAILED`, also when the beta switch is off). `BetaConsent` is held inside `ConsentRecord`, so the session-keyed registry is unchanged (Q8 A; BR9.1, BR9.2) | Adding an operation and a route: additive | `units.ts`, `operations.ts`, `familyApi.ts` and a new `app/api/beta-consent` route file (U2); the beta consent screen (U8). Until U8 builds the screen, nothing sends it, which is harmless because the beta switch is off |
| CN-SP8 | **C7 `recordStorageConsent` and C1 `POST /storage-consent`**: refused with `GATE_NOT_PASSED` (403) until case-processing `progress` answers `reportReady`; documents 204, 401, 403, 503; the latest answer replaces the previous one until the session ends (Q6 A; BR8.1, BR8.2) | Behavioural (a new refusal) | the route, now `notBuilt` in `familyApi.ts`, is built (U2); the storage question on the report screen (U8). Until U8 builds it, no family can answer yes, so every session counts as no, which is the safe default |
| CN-SP9 | **C1 `POST /session/keep-alive` and `GET /session/status`**: the keep-alive is sent for "Keep going" and, at most once every 60 s, on a real tap, scroll or keypress; it takes an optional body `{ kind: "keep-going" or "interaction" }`, used only for the `session.keep-going` count, and answers 204 or 401. The status keeps `{ idleSeconds, warn, paused }` with these meanings: `paused` true while a report is being prepared or the preparation state is unknown; `idleSeconds` counted from the later of the last activity and the end of preparation, 0 while paused; `warn` true from 1,500 s. The status read records the first warning time and is never activity (Q3 A, Q4 A; BR5.1 to BR5.4) | Behavioural; an optional body field | both routes, now `notBuilt` in `familyApi.ts`, are built (U2); the warning dialog and the interaction keep-alive in the screens (U8). Until U8, the server ends idle sessions correctly, but no warning is shown and scrolling does not count; the skeleton shows no long report, so this affects no real journey before U8 |
| CN-SP10 | **New C9 read `preparationStatus(sessionId)`** answering `{ preparing: boolean, preparationEndedAt?: instant }`: `preparing` as `isPreparing` (a job queued, running or held, case-processing's rule BR6.3); `preparationEndedAt` the time the session last stopped having such a job, from `SessionProcessing.idleSince` (case-processing CN-CP10); absent when no job ever ran; writes nothing. session-privacy uses it instead of `isPreparing`, which stays for other callers (Q3 A; BR5.3) | Adding an operation: additive | case-processing (U5): the read, its store query and tests are added in U2's change, next to its only consumer |
| CN-SP11 | **C7 `startSession` and C1 `POST /session`**: optional input `replaceExisting: boolean` (C1 optional body); with a live session it ends that session as discarded, waits as CN-SP12, then starts a new one; a kept session past its idle end is replaced by a new one without asking; the output adds optional `previousDeleted: boolean` (Q5 A; BR1.1, BR7.3) | Additive | `operations.ts`, `familyApi.ts` `POST /session` (passes the body) and its tests (U2); the "Start a new check" confirmation (U8). Until U8, the skeleton never sends `replaceExisting`, so a live session is kept as today |
| CN-SP12 | **C7 `endSession` and `discardEverything` outputs** add `deletionConfirmed: boolean`, answered within 10 s of the request (true when every owner confirmed). **C1 `DELETE /session` and `POST /session/finish`** answer 202 with `{ deleted: boolean }`, clear the cookie, and the screens word the answer as Q7 A (BR7.4) | Additive | `units.ts`, `familyApi.ts` both routes and their tests (U2); the skeleton's discard and finish handling shows the two messages (U2, with the catalogue entries); the final screens (U8) |
| CN-SP13 | **Closed log and alert lists** (`contracts/server/log/events.ts`): log events `session.idle-warning`, `session.keep-going`, `session.answers-locked`, `session.storage-answer`, `session.discard-override`, `session.sweep` and the gauges `session-privacy.active`, `session-privacy.ending`, `session-privacy.ending-over-1h` (counts only); `ALERT_EVENTS` adds `alert.session-privacy.preparation-unknown`, `alert.session-privacy.deletion-pending` and `alert.session-privacy.ending-stuck` (the 1-hour page, feedback-insights NFR3.9), each with a count and no session ID (BR11.1) | Additive | `events.ts` (U2); operations |
| CN-SP14 | **C7 `resolveSession` may start an idle end**: a request for an ACTIVE session already past its idle end is refused with `SESSION_INVALID` and starts `endSession(idle)`, so a family never continues past 30:00 before the sweep runs (BR5.5) | Behavioural | every family route, which already handles 401 (no code change); the skeleton end-to-end tests gain a mocked-clock case (U2) |
| CN-SP15 | **C7 `resolveSession` input** adds optional `purpose: "discard"`, passed only by `DELETE /session`: the session is answered whether ACTIVE (with no idle-end check) or ENDING. **`discardEverything`** on an ENDING session whose consented record is pending sets the reason to `discarded` and `discardRequestedAt`, and closes feedback-insights at once if a store attempt may be in flight; on any other ENDING session it only continues the ending. `DELETE /session` then answers 202 with `{ deleted }` in every case. This is the one change to the contracts rule that an ending keeps its first reason (BR1.2, BR6.1, BR7.1) | Behavioural; an optional input field | `operations.ts`, `boundary.ts` (passes the purpose for that route), `familyApi.ts` `DELETE /session` and their tests (U2); feedback-insights' `deleteSessionData` is called unchanged |
| CN-SP16 | **C7 `idleSweep` and the 2-hour ceiling**: a session is ended as idle 2 hours after the later of its last real action and its last end of preparation, even while a report is still being prepared or the preparation state is unknown. This departs from the C7 line "skipping sessions whose report is being prepared" (D-US13) only for preparation that has lasted 2 hours since the family's last action, eight times NFR2's 15-minute target and long after case-processing's queue-age alert. A finished report always leaves the full 25 and 30 minutes (Q3 A; BR5.6) | Behavioural | case-processing (U5) runs the sweep and is unchanged; family-ui (U8) shows the ended screen as for any idle end |

Interfaces implemented with no change of shape: `SessionLiveness.isLive` and `BetaConsentLookup.betaConsentFor` (CN-DI4, W16, W17), and `ScheduledJob` with `intervalSeconds` 60 and `run(signal?)` (CN-1, CN-CP8, W10). Wiring: the container gives document-intake this unit's `isLive` and `betaConsentFor` instead of the stand-ins, and the worker's start-up registers `idleSweep` with case-processing (`registerScheduledJob`).

### 12.1 Existing consumers and who changes them

The walking skeleton already calls this unit through the stand-in, so the breaking shapes (CN-SP3, CN-SP4) and the new refusals (CN-SP6, CN-SP8) would break the only working journey if they landed alone. This unit's code generation therefore makes every change below in the same change that replaces the stand-in, and the skeleton end-to-end journey (`tests/e2e/skeleton`) passes on the new shapes before it merges.

| Existing consumer | Change made by U2's code generation |
|---|---|
| `contracts/standins/familyApi.ts` `POST /session` | Passes the optional `replaceExisting` body; answers 200 or 201 as W1; returns `previousDeleted` |
| `familyApi.ts` `DELETE /session` | Resolves with `purpose: discard`; answers 202 `{ deleted }` and clears the cookie for live, over-idle and ending sessions |
| `familyApi.ts` `POST /session/finish` | Answers 202 `{ deleted }` and clears the cookie |
| `familyApi.ts` `POST /consent` | New `ConsentBody` with the two version IDs and no `betaConsent`; 409 `ANSWERS_LOCKED` documented |
| `familyApi.ts` `POST /declaration` | New `DeclarationBody` with `adultDeclaration`; 409 `ANSWERS_LOCKED` documented |
| `familyApi.ts` `PATCH /uploads/{fileId}` | Calls `lockAnswers` before `appendChunk` while unlocked, as W6 |
| `familyApi.ts` `POST /uploads/{fileId}/complete`, `POST /uploads/{fileId}/password` | Gate level `upload` |
| `familyApi.ts` `/session/keep-alive`, `/session/status`, `/storage-consent` (now `notBuilt`) | Built, with their OpenAPI documents |
| `familyApi.ts` `/beta-consent` (new) and its `app/api` route file | Built behind the beta switch |
| report and letter routes in `familyApi.ts` | Pass `patientDeceased` from `resolveSession` as the audience |
| `contracts/server/routes/boundary.ts` | `betaAnswered` in gate level `all`; gate level `upload`; the discard purpose |
| `contracts/server/schemas/operations.ts`, `contracts/types/interfaces/units.ts` | The new and changed C7 shapes; C9 `preparationStatus` |
| `contracts/server/errors/registry.ts`, `contracts/server/log/events.ts` | `ANSWERS_LOCKED`; the new events, gauges and alerts |
| `app/_skeleton/screens/StartScreen.tsx`, `app/_skeleton/forms.ts` | Sends the version IDs; three adult tick boxes and `adultDeclaration`; shows `ANSWERS_LOCKED` and the two discard messages |
| `text/catalogue.ts` | Version IDs for the notice, consent wording, declaration and beta texts; entries for the new codes and messages |
| `contracts/standins/container.ts` | Wires the real unit, `isLive` and `betaConsentFor`; the stand-ins are deleted |
| Unit tests of the stand-in, the family API, the boundary and the forms; `tests/e2e/skeleton` | Rewritten for the new shapes; new cases for the lock, the discard override and the idle end |

What waits for family-ui (U8): the final screens, the 25-minute warning dialog, the keep-alive on real interaction, the "Start a new check" confirmation, the beta consent screen and the storage question. Every server-side guarantee is enforced when this unit is finished: the gates, the lock, the idle end at 30 minutes, Discard counting as no, the storage gate and deletion. Until U8: no warning is shown before the end; scrolling does not keep a session alive (only state-changing requests do); no storage answer can be given, so every session counts as no; and the beta is off.

Obligations other units rely on, met by this design: `patientDeceased` for findings-report (CN-SP1); `isLive` answering `ended` only on a positive read and `unavailable` on errors, and `betaConsentFor` for document-intake (BR10.1, BR9.3); `storeConsentedRecord` called only for finished or idle with storage consent yes and no discard, before any owner deletion, with session-privacy's counted retries and the drop-and-continue after the last failure, and `nothing-to-store` as `not-needed` (BR6.3); owners' `SESSION_INVALID` after deletion starts relied on, not duplicated (CN-6); the sweep resuming ENDING sessions without repeating a step (CN-4); the 1-hour ENDING page and the hand-run deletion for feedback-insights (BR6.7, BR6.8).

## 13. Entity relationships (derived from `entities.md`)

```mermaid
erDiagram
    Session ||--o| ConsentRecord : "has"
    Session ||--o| PatientDeclaration : "has"
    Session ||--o| EndingProgress : "while ending"
    Session ||--o{ OwnerAttempts : "while ending"
    ConsentRecord ||--o| BetaConsent : "beta only"
    Session {
        SessionId sessionId
        text state
        number revision
        instant createdAt
        instant lastActivityAt
        instant idleWarningShownAt
        instant answersLockedAt
        instant discardRequestedAt
        number consentedRecordAttempts
        instant consentedRecordAttemptAt
        number endingClaimToken
        instant endingClaimUntil
    }
    EndingProgress {
        text reason
        boolean jobCancelled
        text consentedRecordStep
        text ownersConfirmed
        instant endingSince
    }
    OwnerAttempts {
        text owner
        number attempts
    }
    ConsentRecord {
        SessionId sessionId
        instant noticeShownAt
        text noticeVersion
        text consentWordingVersion
        text processingConsent
        text storageConsent
    }
    BetaConsent {
        text answer
        BetaConsentId betaConsentId
        text betaTextVersion
        instant decidedAt
    }
    PatientDeclaration {
        SessionId sessionId
        text relationship
        boolean authorisedToShare
        boolean patientIsMinor
        boolean guardianDeclared
        text adultDeclaration
        boolean complete
    }
```

Text fallback: a session has at most one consent record and at most one patient declaration, and an ending progress and one attempt count per owner only while it is ending; a consent record has a beta consent only in the closed beta. All of them are deleted together, last, when the session ends.

## 14. Rules summary (derived from `rules.md`)

| Group | Rules | What they settle |
|---|---|---|
| Session and data | BR1.1 to BR1.6 | No account, the cookie, resolution (and the discard purpose), one session per browser, nothing outside the store, conditional writes, the shared store |
| Notice and consent | BR2.1 to BR2.4 | Consent with the notice and versions, what a repeat keeps, decline and going back, the latest answers, no byte before the lock |
| Declarations | BR3.1 to BR3.7 | Relationship and authorisation, the Mine, minor and adult paths, no proof, `patientDeceased` for wording only |
| Upload gate | BR4.1 | The server-side gate on every gated request |
| Activity and idle | BR5.1 to BR5.7 | What counts as activity, the keep-alive, the pause and restart, the warning, the end and its bound, unknown preparation and the 2-hour ceiling, the bounded sweep |
| Ending | BR6.1 to BR6.8 | One `endSession` and the discard override, the order, the counted consented-record attempts, counted owner deletion, own entries last, the claim and resuming, the 1-hour page, the operator commands |
| Discard, finish, new check | BR7.1 to BR7.4 | Discard always counting as no, I'm done, Start a new check, the truthful answer within 10 s |
| Storage consent | BR8.1, BR8.2 | Only after the full report; the latest answer; no answer or Discard means no |
| Beta | BR9.1 to BR9.3 | Switch off, switch on, `betaConsentFor` |
| Liveness | BR10.1 | `isLive` for document-intake |
| Observability | BR11.1 | Events, gauges and alerts with no session data |

## Assumptions & Open Questions

- Open (founder or counsel): the privacy wording, the consent wording, the three adult declarations, the guardian declaration and the beta consent text are not yet approved (FR1.12, AC1.3.4, OQ6). This design records which version each family saw (BR2.1), so a later wording change is traceable; approval of the start-screen and "before you go" texts is a launch-checklist item, not a build step.
- Open, [VALIDATE] with counsel (AS5): a parent's or guardian's declaration is accepted for a minor's bill with no proof (BR3.4). The same applies to the three adult declarations, including authority for a patient who has died.
- Open (founder, OQ2): the session store and the alerting service are chosen with hosting. This design needs a store shared by the app and the worker, with one-session conditional writes, a query by state, last activity and claim expiry, and per-call deadlines (BR1.6), plus an alerting service that pages the builder (BR6.7). NFR Design names the mechanism and tunes the claim length (2 minutes) and the sweep limits (10 at a time, 45 s).
- Open (founder): AC9.5.1 says upload is blocked "until I agree"; Q8 A blocks upload until the tester agrees or declines and lets a tester who declines run a normal check. This design follows Q8 A (BR9.2). If AC9.5.1 is meant literally, a decline would have to block upload during the beta, which Q8 B describes.
- Open (founder): in the closed beta the beta consent is a third screen before upload, while AC1.1.5 allows at most two. This design treats AC1.1.5 as the launch configuration's rule, since the beta screen never shows with the switch off.
- Open (wording, family-ui): "My [relationship] has passed away" reads awkwardly for "I am an authorised representative" and "I am a professional helping the family"; the text catalogue may need a variant such as "The patient has passed away" for those two, still avoiding the banned words (BR3.6).
- Open (founder): Discard counts as no for every store attempt that has not started. A discard that arrives while an attempt is already in flight, which can happen only when an ending other than Discard had already started (the idle end, or "I'm done" in another tab) after the family had answered "Yes, keep it", closes feedback-insights at once; a record whose write feedback-insights had already accepted in that attempt (a window of at most 10 s) stays, unlinked from the session (ADR-008), because it cannot be found again. A discard after the record step has finished cannot undo a stored record for the same reason.
- Open (founder, from the review of U2's scope): during the walking skeleton and until family-ui (U8) is built, no idle warning is shown, scrolling does not keep a session alive, and no storage answer can be given (section 12.1). Server-side guarantees hold from this unit's build.
- Assumption: "the first file is accepted" means the first file chunk that reaches document-intake, the earliest point at which any byte of a file is held; the lock is taken in the same step that admits it (W6). A file refused at announce, or a first chunk refused for any reason, locks nothing.
- Assumption: case-processing's `preparationStatus` (CN-SP10) is added in the same change as this unit, next to its only consumer, so this unit never runs without it and keeps no preparation state of its own.
- Assumption: the text catalogue gives each notice, consent, declaration and beta text a stable version ID, and keeps old IDs known while any session that saw them can still be live (CN-SP4).
- Assumption: family-ui reads the status on load, when the tab becomes visible and when its own count reaches 25:00 and 30:00, so the warning appears on time without frequent polling (W9). family-ui designs this.
- Assumption: a family-facing end continues in the app process after its 10-second answer where the host allows work after a response; where it does not, the next sweep (within 60 s plus the 2-minute claim) continues it. Either way the family has been told the truth (BR7.4).
- Assumption: the per-session rate limits of CN-37 do not apply to the keep-alive, which family-ui already limits to one a minute; NFR Requirements may add one.
- Assumption: the operator commands of BR6.8 run where the builder already has shell access to the worker, under the same store credentials, with no new network entry point; NFR Design and Infrastructure Design place them.
- Known limit: while case-processing cannot answer, a session can stay ACTIVE past 30 minutes of idle until 2 hours after the last real action (BR5.6), with an alert. This is the trade-off Q3 A chose over ending sessions mid-report.
- Known limit: an ENDING session whose job cannot be cancelled deletes nothing until the cancel succeeds (contracts BR5.7); document-intake's 24-hour clean-up and the 1-hour page are the backstops.
- Settled, not reopened: pay-under-protest and urgent-situation guidance are Phase 1.5; no wording this unit's versions point to encourages withholding payment (the scope's hard constraint C10, not contract C10).

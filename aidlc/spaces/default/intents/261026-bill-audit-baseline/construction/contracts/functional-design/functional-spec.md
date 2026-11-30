# Functional Specification — contracts (U1)

This is the behaviour of the contracts unit: how a call crosses a unit boundary, how an error reaches a browser, how a session's data is deleted through its owners, how scheduled jobs run, and how the walking-skeleton stand-ins behave in Bolt 1. It is the source of truth for these workflows and state machines. Data shapes are in `entities.md`; decision logic is in `rules.md`.

The contracts unit has no behaviour of its own at runtime: it is types and interfaces, embedded in every unit at build time (`inception/units-generation/unit-of-work.md`, U1). The workflows below are obligations its shapes impose on the units that implement and call them. The stand-ins in section 7 are the exception: they are real, thin behaviour, built in Bolt 1 together with this unit (`inception/delivery-planning/bolt-plan.md`, slices 1b and 1c).

## Sources

- Contracts C1, C3, C5, C6 and C7 to C14, the cross-cutting rules, the time-limit table and the error code mapping: `inception/contract-design/contract-summary.md`.
- Session-end sequence and Entity Ownership: `inception/domain-design/components.md`.
- Unit boundaries and the R-01 to R-05 answers: `inception/units-generation/unit-of-work.md`. U1 delivers no story of its own (`inception/units-generation/unit-of-work-story-map.md`); the skeleton touches thin versions of US2.1, US7.5 and US5.4, which belong to other units.
- Requirements: FR2.3, FR2.8, FR2.10, FR2.11, FR4.4, FR7.3, FR8.17, NFR6, NFR13 and NFR19 in `inception/requirements-analysis/requirements.md`.
- Answers Q1 to Q6 in `functional-design-questions.md` in this folder.

## 1. Workflow: a call across a unit boundary

Applies to every operation in C6 to C14 (BR1.1 to BR1.5, BR2, BR3).

1. The caller holds typed values only: typed IDs (BR3.1), Paise (BR2.1), CalendarDate and Instant (BR2.6). Session-scoped calls carry a `SessionId` already resolved by family-ui through session-privacy (Contract Design, Session scoping).
2. The provider checks its input at the boundary: ID prefix matches the expected kind (BR3.1); money is a whole number within the bound (BR2.3) and of the allowed sign (BR2.2); dates and instants are in their fixed forms (BR2.6). Any failure returns `VALIDATION_FAILED` and stops.
3. For a session-scoped ID, the provider checks the record belongs to the caller's session; otherwise `NOT_FOUND` (BR3.3).
4. The provider does the work. A store call gets 5 s and up to 3 retries (100, 200, 400 ms); on final failure it returns `STORE_UNAVAILABLE` (Contract Design, time-limit table).
5. A named failure returns `Failure { code, reason }` with a code from the registry (BR1.2) and a reason with no bill content (BR1.4). Any other fault returns `INTERNAL` (BR1.5).
6. Success returns `Success { value }`, or `Success` with no value for operations that return nothing.
7. The caller branches on `ok`. For a code it has no branch for, it behaves as for `INTERNAL` (BR1.3). It does not retry unless the edge is in the time-limit table (BR1.8).

Decision tree for the caller:

```
Result received
 |
 +-- ok = true  --> use value
 |
 +-- ok = false --> is code handled by this caller?
                     |
                     +-- yes --> handle (for example LIMIT_FILES -> tell the user the limit)
                     |
                     +-- no  --> treat as INTERNAL
```

## 2. Workflow: an error reaching a browser

Applies to every route in C1 and C2 (BR1.6, BR1.7; Q4).

1. A route receives a `Failure` from a unit, or raises `ORIGIN_REJECTED` itself (D-CD8).
2. The route looks the code up in the error code registry.
3. If the code has a browser code: respond with that HTTP status and a body `{ code: browserCode, message }`, where `message` is the text-catalogue entry for the code's message key. `limit` is added for `LIMIT_*` codes. The unit's `reason` is written to the server log only.
4. If the code has no browser code (for example `READ_FAILED`, `STORE_FAILED`, `CANCELLED`): follow the registry's handling entry instead of answering with an error (a failed page shows in progress; `CANCELLED` means the next request gets `SESSION_INVALID`).
5. If the code is not in the registry (an older build talking to a newer one cannot happen in one codebase, but the rule holds): respond as `INTERNAL`, HTTP 500.
6. Every response carries `Cache-Control: no-store` (FR2.10).

The registry rows in `entities.md`, with browser code and HTTP status by point in the flow, follow the Contract Design mapping table, plus `NOT_IMPLEMENTED` (CN-5). The message keys follow the pattern `error.<code in lower kebab case>` (for example `error.limit-file-size`), and their text lives in the text catalogue with the rest of the user-facing text (NFR13), where the wording guard checks it.

## 3. Workflow: deleting a session's data

Applies to session-privacy's `endSession` for every reason, `finished`, `idle` or `discarded` (D-CD13; ADR-002; BR5).

1. session-privacy marks the session `ENDING` and starts its EndingProgress record with the reason. From this point `resolveSession` answers `SESSION_INVALID` for this session's cookie, so no new request gets past family-ui.
2. It asks case-processing to cancel any running job and waits for the cancel to return (BR5.7). A processing step that was mid-way stops and writes nothing more. Progress: `jobCancelled`.
3. Only for `finished` or `idle` with storage consent yes: it asks feedback-insights to store the consented record (10 s, up to 3 retries). On failure the record is dropped, an alert is raised and deletion goes ahead (R-02). Progress: `consentedRecordStep` becomes `stored`, `dropped` or `not-needed`; a resumed endSession never repeats this step (BR5.10).
4. It builds the deletion list from the session-keyed entity registry: every distinct owner unit except session-privacy itself (BR5.2). Today: document-intake, bill-analysis, case-processing, findings-report and feedback-insights.
5. It calls `deleteSessionData` on each owner not yet in `ownersConfirmed`. Each call has 10 s and up to 5 retries, backoff 1 s doubling. Inside each owner (BR5.9):
   - the owner records a ClosedSessionMarker for the session;
   - from then on every write for the session is refused with `SESSION_INVALID`; a write and its marker check are one atomic step, so a write either committed before the marker or is refused;
   - the owner waits for writes that passed the check to finish (for example an upload chunk that resolved its session just before step 1);
   - it deletes its registry entities with all their children, and answers `deleted` only when nothing of the session remains in its stores, temporary folders or caches (BR5.5). Deleting twice is safe (BR5.4).
   Each confirmation is added to `ownersConfirmed`.
6. If an owner still has not confirmed after its retries, an alert is raised and the session stays `ENDING`. The next idle-sweep run picks up every `ENDING` session, whatever its reason, and continues it from its recorded progress (BR5.6, BR5.10). The same applies if the worker restarts mid-way.
7. When every owner has confirmed, session-privacy deletes its own entries (Session with its EndingProgress, ConsentRecord, PatientDeclaration). Nothing of the session remains except the owners' ClosedSessionMarkers, which hold only the session ID and are removed after 24 hours.

The calls in step 5 may run in parallel; the order between owners does not matter, because each owner holds only its own data, step 2 has stopped processing, and BR5.9 stops request-driven writes inside each owner.

```mermaid
sequenceDiagram
    autonumber
    participant SP as session-privacy
    participant CP as case-processing
    participant FI as feedback-insights
    participant R as Session-keyed registry
    participant O as Each owner unit
    SP->>SP: mark session ENDING
    SP->>CP: cancel running job
    CP-->>SP: cancelled
    alt reason is finished or idle and storage consent is yes
        SP->>FI: store consented record
        FI-->>SP: stored, or failed (dropped, alert)
    end
    SP->>R: owners other than session-privacy
    R-->>SP: deletion list
    loop each owner on the list
        SP->>O: deleteSessionData(sessionId)
        O-->>SP: deleted, or failure after retries (alert)
    end
    SP->>SP: delete own entries, mark ENDED
```

Text fallback: session-privacy marks the session ending, cancels any job, stores the consented record only for a finished or idle session with storage consent, takes the owners from the registry, asks each to delete the session's data with retries and an alert on failure, and once all have confirmed deletes its own entries, after which no record of the session remains.

### State machine: Session (as the contract sees it)

```
 [ACTIVE] --endSession(any reason)--> [ENDING] --all owners confirmed, own entries deleted--> [ENDED]
                                         |   ^
                                         |   |
                                         +---+ owner failed after retries, or worker restarted:
                                           alert; the next idle-sweep run resumes from progress
```

| From | Event | To | Notes |
|---|---|---|---|
| ACTIVE | endSession(finished, idle or discarded) | ENDING | Cookie no longer resolves (SESSION_INVALID) |
| ENDING | an owner fails after its retries, or the worker restarts | ENDING | Alert; the next idle-sweep run resumes from EndingProgress without repeating a step |
| ENDING | every owner confirmed and own entries deleted | ENDED | Terminal |

ENDED is not a stored state: it means no record of the session exists, and its ID resolves to `SESSION_INVALID`. `endedAt` and `endReason` on Session (components.md) live only while the session is ENDING and are deleted with it; nothing about the session outlives deletion except the 24-hour ClosedSessionMarkers.

The full Session lifecycle, including the idle warning and timer pause, belongs to session-privacy's Functional Design; it must keep these three states and transitions.

## 4. Workflow: running a scheduled job

Applies to every `ScheduledJob` (D-CD9, D-CD13; BR6; Q6).

1. At worker start-up, each provider hands its job to case-processing's `registerScheduledJob`: the idle sweep from session-privacy (60 s) and the consented-record deletion from feedback-insights (86,400 s). A duplicate name or an interval outside 60 to 86,400 seconds is refused with `VALIDATION_FAILED` (BR6.1).
2. When a job's interval has passed since its last start, the worker checks whether the previous run of the same job is still going. If it is, this run is skipped (BR6.2).
3. Otherwise the worker calls `run`. The job selects everything that is due at that moment, not only what arrived since the last run, so a skipped or missed run is caught up (BR6.3). For the idle sweep, "due" means both ACTIVE sessions idle 30 minutes or more (not preparing a report) and every ENDING session (BR5.10).
4. `run` returns `Success { processed }` or a `Failure`. A failure raises an alert. A run that did not start on time also raises an alert (BR6.4).

### State machine: one scheduled job

```
 [WAITING] --interval passed, no run going--> [RUNNING] --run returns--> [WAITING]
     |                                            |
     +--interval passed, run still going--------->+ (due run skipped; next interval catches up)
```

| From | Event | To | Notes |
|---|---|---|---|
| WAITING | interval passed | RUNNING | Calls `run` |
| RUNNING | interval passed again | RUNNING | Due run skipped (no overlap) |
| RUNNING | `run` returns Success | WAITING | `processed` recorded |
| RUNNING | `run` returns Failure | WAITING | Alert raised |

Concurrency: if the worker runs as more than one process, only one process may hold a job's RUNNING state at a time. How that is enforced depends on the scheduler chosen with hosting (OQ2) and is set in NFR Design; the rule itself (BR6.2) does not change.

## 5. Workflow: reading a versioned shape

Applies to the consented record, rule snapshots and the accuracy result file (BR4).

1. The reader reads `schemaVersion` first. If it is not one of the reader's known versions, it returns `SCHEMA_VERSION_UNKNOWN` and reads nothing else (BR4.1).
2. For the accuracy result file only: the reader checks every field at every depth against the schema. Any unlisted field returns `UNLISTED_FIELD` and nothing is imported (BR4.2).
3. The reader then checks types and ranges as in section 1, step 2.
4. A rule snapshot, once read, is used unchanged for the whole run; its `ruleLibraryVersion` and `referenceDataVersions` are recorded on every output that depends on it (BR8.1, BR8.2).

## 6. Workflow: releasing an original, with the beta hand-over

Applies to document-intake's `releaseOriginal`, called by case-processing after a file's pages have been read, whether reading succeeded or failed (FR2.3; R-03; BR7).

1. If the closed beta is switched on and the session has beta consent: call `acceptBetaOriginal` with the file, its document type and the beta consent ID. 30 s, up to 3 retries. On final failure raise an alert (BR7.1, BR7.2).
2. In every case, delete the original from the temporary file store, and any copy of it.
3. Record when the original was deleted and answer `Success { deleted: true }`.
4. At launch the sink is not wired, so step 1 never runs, and a test proves no upload path keeps an original (BR7.3).

## 7. Walking-skeleton stand-ins (Bolt 1)

Bolt 1 builds this unit with stand-ins for the units on the skeleton path, so a synthetic bill goes from upload to a stub report end to end (`bolt-plan.md` 1b and 1c; Q1). Each stand-in provides every operation of its unit's interface (BR10.1). The operations listed as implemented below behave as stated; every other operation returns `Failure { code: NOT_IMPLEMENTED }` with the reason "stand-in". Shape tests run against every operation; behaviour tests run against the implemented ones, and NOT_IMPLEMENTED operations are tested to return exactly that code. Each stand-in is replaced, one at a time, by its real unit, and that unit's full behaviour tests then run; the shape tests do not change. Stand-ins use synthetic bills and the recorded-output adapter only (BR10.3), and none may be wired at launch (BR10.6).

Every stand-in that holds session data follows BR5.9 (late writes refused once deletion starts), so the deletion guarantees hold from Bolt 1.

| Stand-in for | Implemented operations and their skeleton behaviour | NOT_IMPLEMENTED operations |
|---|---|---|
| session-privacy (C7) | `startSession`: a random `SessionId` set in the session cookie with the attributes C1 fixes (HttpOnly, Secure, same-site; from C1); `resolveSession`; `recordConsent` (notice and processing consent; `betaConsent` ignored); `recordDeclaration` (with DECLARATION_INCOMPLETE); `touchActivity` (records the time, nothing else); `endSession` for every reason, following section 3 with the registry-derived deletion list and EndingProgress; `discardEverything`; `idleSweep` `run` for both parts of BR5.10, called directly by tests (no scheduler in the skeleton) | `recordStorageConsent`, `idleStatus` |
| document-intake (C8) | `announceFile` (LIMIT_FILES over 20 files, LIMIT_FILE_SIZE over 25,000,000 bytes, D-CD16); `receivedOffset`; `appendChunk` in 4 MiB chunks (UPLOAD_OFFSET_MISMATCH); `completeFile` with the checksum check D-CD3 fixes (CHECKSUM_MISMATCH); each file is one page of type "itemised bill"; `pagesToProcess`; `pageImage`; `checklist` (all lists empty); `releaseOriginal`, which deletes the original for real once read, including when reading fails (BR10.2); `deleteSessionData`; `listSessionKeyedEntities` | `unlockPdf`, `setDocumentType`, `setBillStage`, `recordPageQuality` |
| bill-analysis (C10) | `readPage` through the recorded-output adapter: a fixed synthetic `PageReading` for the skeleton fixture, `READ_REJECTED` for the fixture marked to fail; `buildBillModel`: a stub case with the fixture's lines and no consistency issues; `runChecks`: every check in the stub snapshot as "could not run: stand-in"; `viewCase`; `viewLines`; `deleteSessionData`; `listSessionKeyedEntities` | `applyCaseConfirmation`, `applyLineCorrection`, `runChecksOnLabelled`, `consentedExtract` |
| case-processing (C9) | `startJob` from `read`: runs the five steps in order (read, bill model, checks, findings, report) in the same process, one job per session (JOB_RUNNING); calls `releaseOriginal` for each file after the read step, whatever its outcome; pins a stub rule snapshot (version `stand-in-0`); `progress`; `isPreparing`; `cancel`; `registerScheduledJob` (validates per BR6.1 and records; nothing is scheduled); `deleteSessionData`; `listSessionKeyedEntities` | `startJob` from `checks`, `retryJob` |
| findings-report (C11) | `buildFindings`: no findings; `buildReport`: a stub report that says plainly it is a test report and lists every check as not run, with the rule and reference versions (BR10.4, BR8.1); `firstLook`: count 0, no topics; `reportContent`; `checkWording`: passes; `deleteSessionData`; `listSessionKeyedEntities` | `setMark`, `generateLetter`, `consentedExtract` |
| family-ui (C1 subset) | Screens for start and consent, upload with progress, and the stub report with a "Download PDF" button that builds the PDF on the device (ADR-007); the routes `POST` and `DELETE /session`, `POST /session/finish`, `POST /consent`, `POST /declaration`, the five `/uploads` routes except `password` and `type`, `GET /checklist`, `POST /processing`, `GET /progress` and `GET /report`, each rendered per request with `Cache-Control: no-store`, the Origin check on state-changing routes, and gates checked on the server (BR10.5) | Every other C1 route answers `500 INTERNAL` (NOT_IMPLEMENTED mapped by the registry) |
| feedback-insights (C12, owner only) | An empty owner: `deleteSessionData` records the marker and answers `deleted`; `listSessionKeyedEntities` lists its three registry entities (BR5.8) | `rateFinding`, `recordPlan`, `addInsuranceInterest`, `storeConsentedRecord`, `groupedRatings`, `deletionJob` |

The skeleton never calls `storeConsentedRecord`: storage consent is not recorded in the skeleton, so every endSession records `consentedRecordStep` as `not-needed`.

### Tests that drive the failure paths in Bolt 1

| Path | How the test drives it |
|---|---|
| Original deleted when reading fails (FR2.3) | Upload the fixture marked to fail; check READ_REJECTED in progress and no original, chunk or temporary copy left |
| Late write during deletion (BR5.9) | Hold one upload chunk mid-write, start `discardEverything`, release the chunk; check it got SESSION_INVALID and nothing of the session remains |
| Owner fails to confirm (BR5.6, BR5.10) | Configure one stand-in owner to fail its first delete; after `endSession`, the session is ENDING; call the idle sweep's `run`; the session is ENDED and each owner was asked again only if it had not confirmed |
| Deletion list drift (BR5.3, BR5.8) | Remove an entity from one owner's declared list, or unwire an owner; the registry test or start-up fails |

### Skeleton end-to-end workflow

1. The user opens the start screen; the family-ui stand-in calls `startSession`, and the cookie is set.
2. The user accepts the notice and processing consent and makes the declarations; both are recorded, and the gates pass.
3. The user uploads a synthetic bill: announce, chunks, complete. The SHA-256 is checked.
4. The user starts processing. The case-processing stand-in reads the page through the recorded-output adapter, then calls `releaseOriginal`, and the original is deleted.
5. The bill model, checks, findings and report steps run; progress shows each step done.
6. The report screen shows the stub report. "Download PDF" builds it on the device; nothing is sent back to the server.
7. The user chooses "Discard everything" or finishes; `endSession` runs section 3 and every owner confirms.

Failure path for step 4: with the fixture marked to fail, `readPage` returns `READ_REJECTED`, the page is marked failed, `releaseOriginal` still deletes the original, and the stub report lists the checks as not run.

### State machine: an uploaded file in the skeleton

```
 [ANNOUNCED] --first chunk--> [RECEIVING] --last chunk--> [RECEIVING]
      |                            |
      |                            +--complete, checksum ok--> [COMPLETE] --read done or failed--> [ORIGINAL_DELETED]
      |                            |
      |                            +--complete, checksum wrong--> [RECEIVING] (CHECKSUM_MISMATCH; resend)
      |
      +--session ends at any state----------------------------------------------> [ORIGINAL_DELETED]
```

| From | Event | To | Notes |
|---|---|---|---|
| ANNOUNCED | first chunk at offset 0 | RECEIVING | A chunk at the wrong offset: `UPLOAD_OFFSET_MISMATCH` |
| RECEIVING | next chunk at the received offset | RECEIVING | The offset query gives the resume point |
| RECEIVING | complete, SHA-256 matches | COMPLETE | |
| RECEIVING | complete, SHA-256 differs | RECEIVING | `CHECKSUM_MISMATCH` |
| COMPLETE | read step done, success or failure | ORIGINAL_DELETED | `releaseOriginal` (BR10.2) |
| any | session ends | ORIGINAL_DELETED | `deleteSessionData` |

Two chunks for the same file arriving at once: the second finds the offset already moved and gets `UPLOAD_OFFSET_MISMATCH`; the browser asks for the offset and resends. No chunk is written twice.

## 8. Error recovery summary

| Situation | What happens | Rule |
|---|---|---|
| A unit returns a code its caller does not know | Treated as INTERNAL | BR1.3 |
| A store call keeps failing | STORE_UNAVAILABLE after 3 retries | Contract Design time limits |
| A page cannot be read | READ_FAILED after 3 retries; job continues; original deleted | BR9.2, BR10.2 |
| An owner does not confirm deletion, or the worker restarts mid-way | Alert; session stays ENDING; the next sweep resumes it from its progress without repeating a step | BR5.6, BR5.10 |
| A write arrives after deletion started | Refused with SESSION_INVALID; deletion waits for writes already under way | BR5.9 |
| A stand-in operation outside the skeleton is called | NOT_IMPLEMENTED, shown to a browser as INTERNAL | BR10.1, BR10.6 |
| The consented record fails to store | Dropped with an alert; deletion goes ahead | R-02 |
| The beta hand-over fails | Alert; original deleted anyway | BR7.2 |
| A scheduled run overlaps or is missed | Skipped; next run catches up; alert if missed | BR6.2 to BR6.4 |
| A stored or file shape has an unknown version | SCHEMA_VERSION_UNKNOWN; nothing read | BR4.1 |
| An owner in the registry is not wired | Start-up fails | BR5.8 |

## 9. Entity relationships (derived from `entities.md`)

```mermaid
erDiagram
    RESULT ||--o| ERROR_INFO : "failure carries"
    ERROR_INFO }o--|| ERROR_CODE_DEFINITION : "code is in"
    IDENTIFIER }o--|| IDENTIFIER_KIND : "is of"
    RULE_SNAPSHOT ||--o{ CHECK_SETTING : "pins"
    RULE_SNAPSHOT ||--|| LABELLING_SETTINGS : "pins"
    SESSION_DATA_OWNER ||--|{ SESSION_KEYED_ENTITY : "deletes"
    PAGE_READING ||--o{ READ_VALUE : "has"
    PAGE_READING ||--o{ READ_LINE : "has"
    READ_LINE ||--|{ READ_VALUE : "has cells"
    READ_VALUE ||--|| POSITION : "at"
    STAND_IN }o--|| SESSION_DATA_OWNER : "may implement"
```

Text fallback: a Result's failure carries one ErrorInfo whose code is in the error code registry; every Identifier is of one IdentifierKind; a RuleSnapshot pins many CheckSettings and one LabellingSettings; each SessionDataOwner deletes one or more registry entities; a PageReading has read values and read lines, each line has value cells, and each value has a position; stand-ins may implement SessionDataOwner.

## 10. Rules summary (derived from `rules.md`)

| Group | Count | Key behaviour |
|---|---|---|
| BR1 Results and errors | 8 | Result everywhere; closed code registry; unknown as INTERNAL; user text from the catalogue |
| BR2 Money and time | 6 | Whole signed paise with a per-field sign policy; Rs 100 crore bound; one rounding rule; UTC instants |
| BR3 Identifiers | 5 | Typed, prefixed, 128-bit random IDs; same-session lookups |
| BR4 Versioning | 4 | Unknown versions and unlisted fields refused; change notes |
| BR5 Session deletion | 10 | Registry-derived deletion list; idempotent, complete, confirmed; late writes refused; resumable endSession |
| BR6 Scheduled jobs | 4 | Fixed intervals; no overlap; catch-up; alerts |
| BR7 Beta hand-over | 3 | Beta and consent only; original always deleted |
| BR8 Rule snapshots | 2 | Pinned, recorded, immutable |
| BR9 Bill-reader adapter | 4 | No content in logs; bounded retries; approved services only |
| BR10 Stand-ins | 6 | Every operation present; NOT_IMPLEMENTED outside the skeleton; real deletion of originals from day one; never wired at launch |

## 11. Change notes for contract-summary.md

This design tightens or extends some Contract Design shapes. Under the ownership rules (D-CD4, BR4.4) each is listed with the consumers it affects. No consumer code exists yet, so no consumer has to change existing code; each consumer builds against the shape below. When U1's Code Generation lands, these notes are entered under "Change Notes" in `inception/contract-design/contract-summary.md` in the same commit.

| Note | Change | Kind | Consumers affected |
|---|---|---|---|
| CN-1 | C6 `ScheduledJob` gains a required `intervalSeconds` (60 to 86,400) that decides when the job runs; `schedule` stays as a label only; runs of one job never overlap (Q6, BR6.1, BR6.2) | Adding a required field: breaking | session-privacy (U2, idle sweep), feedback-insights (U7, deletion job), case-processing (U5, the worker that runs them) |
| CN-2 | C1 and C2 error `message` is the text-catalogue entry for the code, not the unit's reason; the unit's reason is never sent to a browser (Q4, BR1.6) | Changed meaning: breaking | family-ui (U8), internal-ui (U11); every unit, whose reasons become log-only |
| CN-3 | C6 `SessionId` and every other ID become distinct typed IDs with a kind prefix; random IDs carry at least 128 bits; the wire form is still a string (Q3, BR3.1, BR3.2) | Narrowed type: breaking | every unit (U2 to U12) |
| CN-4 | C7 `idleSweep` also resumes every ENDING session from its recorded progress, and `endSession` never repeats a finished step (BR5.10) | Extended behaviour | session-privacy (U2), case-processing (U5, runs the sweep), feedback-insights (U7, never asked to store twice) |
| CN-5 | The error registry gains `NOT_IMPLEMENTED`, returned only by stand-ins, shown to a browser as `INTERNAL` (BR10.1, BR10.6) | Adding a code: additive | every unit's consumers (already handle unknown codes as INTERNAL) |
| CN-6 | Every SessionDataOwner refuses writes with `SESSION_INVALID` once deletion of the session has started (BR5.9) | Adding a code to owner operations: additive | document-intake (U3), bill-analysis (U4), case-processing (U5), findings-report (U6), feedback-insights (U7), and their callers family-ui (U8) and case-processing (U5) |

## Assumptions & Open Questions

- The scheduler, the alerting service and the stores are chosen with hosting (OQ2). Until then the skeleton runs jobs in-process and writes alerts to the server log without bill content.
- How one-at-a-time job runs are enforced across several worker processes is set in NFR Design (section 4).
- The text-catalogue location and format are set by family-ui's and internal-ui's design; this unit fixes only the message-key pattern.

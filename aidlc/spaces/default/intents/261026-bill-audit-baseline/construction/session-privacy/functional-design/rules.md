# Business Rules — session-privacy (U2)

These rules govern the data in `entities.md`. They add to the contracts unit's rules (`construction/contracts/functional-design/rules.md`), which session-privacy keeps in full: every operation returns a `Result` and never throws across the boundary, inputs are checked by strict schemas, IDs are typed and random IDs carry at least 128 bits (contracts BR3.1, BR3.2, CN-3), no bill content enters a log, an error or an alert (contracts BR1.4), the browser sees the text-catalogue message and never the unit's reason (CN-2), the deletion list is derived from the session-keyed registry (contracts BR5.2), deletion is idempotent (contracts BR5.4), a running job is cancelled before owners delete (contracts BR5.7), owners refuse writes once deletion has started (contracts BR5.9, CN-6), an interrupted ending resumes without repeating a step (contracts BR5.10, CN-4), and scheduled jobs state a fixed interval and never overlap (contracts BR6.1 to BR6.4, CN-1, CN-CP8). Rule IDs prefixed with another unit's name (contracts, document-intake, case-processing) are that unit's rules, not rules of this unit. Error codes, fields and operations not named here are as in `inception/contract-design/contract-summary.md`; the change notes CN-SPn are in `functional-spec.md` section 12.

## Sources

- Unit definition: `inception/units-generation/unit-of-work.md`, U2; SessionConsent in `inception/domain-design/components.md`; ADR-002, ADR-004, ADR-008, ADR-014 in `inception/domain-design/decisions.md`.
- Stories and acceptance criteria: `inception/user-stories/stories.md` (US1.1, US1.3 to US1.7, US7.3, US7.4, US7.9; the session-privacy parts of US7.2, US7.5, US9.5) and `inception/units-generation/unit-of-work-story-map.md`.
- Requirements FR1.1 to FR1.12, FR2.1 to FR2.4, FR2.8, FR2.11, NFR2, NFR7, NFR8, NFR18: `inception/requirements-analysis/requirements.md`.
- C1 session, consent, declaration, upload and storage-consent routes; C6; C7; C9 `isPreparing`, `progress`, `cancel`; C12 `storeConsentedRecord`; the cross-cutting rules, time-limit table and error mapping; D-CD2, D-CD8, D-CD9, D-CD13; CN-1, CN-2, CN-3, CN-4, CN-6, CN-32, CN-34, CN-35, CN-36, CN-CP8: `inception/contract-design/contract-summary.md`.
- The contracts deletion workflow and stand-ins: `construction/contracts/functional-design/functional-spec.md` sections 3 and 7; contracts BR5.1 to BR5.10.
- What other units rely on: findings-report's `patientDeceased` need (`construction/findings-report/functional-design/functional-spec.md` section 15); document-intake CN-DI4 and its rules BR8.5 and BR9.2; feedback-insights NFR3.3, NFR3.4, NFR3.9 and its observability requirements; case-processing's rules BR6.1, BR6.3 and `SessionProcessing.idleSince`.
- The walking-skeleton consumers this unit's code generation updates: `contracts/standins/familyApi.ts`, `app/_skeleton/screens/StartScreen.tsx`, `app/_skeleton/forms.ts`, `text/catalogue.ts`.
- Answers Q1 to Q9 in `functional-design-questions.md` in this folder.

## Rules (source of truth)

```yaml
rules:
  # ---------- BR1 Session identity, resolution and what is kept ----------
  - id: BR1.1
    statement: "A session starts with no account and no personal detail: a new random session ID is set in a cookie the page's scripts cannot read, and a live session in the same browser is kept unless it is already past its idle end."
    category: constraint
    appliesTo: "startSession; C1 POST /session; Session.sessionId"
    trigger: "the family opens the start of the journey"
    logic: "IF the request carries the cookie of an ACTIVE session AND replaceExisting is not set AND the session is not past its idle end (the check of BR5.5) THEN answer that session with isNew false; keeping it does not move lastActivityAt, because family-ui sends POST /session on page load, not on a tap (BR5.1). IF the kept session is past its idle end THEN start its idle end (BR5.5) and create a new session. ELSE create a Session (state ACTIVE, createdAt and lastActivityAt now, revision 0) with a new random SessionId of at least 128 bits (CN-3) and answer isNew true; the route sets hbc_session with HttpOnly, Secure, SameSite=Lax, Path=/, no Domain and no lifetime, so it lasts for the browser session only. The ID is never put in a URL, a page, a log line, a metric or an alert. No step of the journey asks for or stores a name, phone number, email, password, ID document or device identifier."
    violation: "A session ID in a URL or a script-readable cookie, a second session created for a browser with a live one and no replaceExisting, a session past its idle end answered as kept, or any profile field in the session store fails the test."
    source: "FR1.1, FR2.1, FR2.2, NFR8; AC1.1.1, AC7.9.1; CN-3"
  - id: BR1.2
    statement: "Only an ACTIVE session resolves; an ended, ending, unknown or malformed ID is refused and no case is shown. The discard route alone may resolve an ENDING or over-idle session, so that a discard always takes effect."
    category: authorization
    appliesTo: "resolveSession; every C1 route that resolves the session"
    trigger: "every family request that carries a cookie"
    logic: "IF the cookie value does not parse as a SessionId, OR no Session has that ID THEN answer SESSION_INVALID. IF the purpose is discard (only C1 DELETE /session passes it) THEN answer the session whether it is ACTIVE (with no idle-end check) or ENDING, and let BR7.1 decide. Otherwise: IF the Session is ENDING THEN SESSION_INVALID (the route answers 401 and family-ui shows the start screen, or the 'Your session ended' screen in a tab that had a session); IF it is ACTIVE but already past its idle end (BR5.5) THEN start its idle end and answer SESSION_INVALID; ELSE answer the sessionId, the gates (noticeShown, processingConsent, declarationsComplete, betaAnswered; BR4.1), answersLocked, and patientDeceased (BR3.7). resolveSession never counts as activity. A store failure answers STORE_UNAVAILABLE, never a live session by default."
    violation: "A screen of a check opened from another browser, an ended or never-issued ID that resolves, a store failure answered as a live session, or a discard refused because the session was over-idle or already ending, fails the test."
    source: "FR2.1, US7.9; AC7.9.2, AC7.9.3, AC7.4.8; ADR-004; CN-SP1, CN-SP2, CN-SP15"
  - id: BR1.3
    statement: "A browser has one session at a time, shared by all its tabs."
    category: constraint
    appliesTo: "Session; every tab of one browser"
    trigger: "requests from several tabs; 'Start a new check' while a session is live"
    logic: "All tabs send the same cookie, so they are the same session: activity in any tab counts for all (BR5.1), and an end in any tab ends the session everywhere; the other tabs get SESSION_INVALID on their next request. A second session for the same browser is created only by 'Start a new check' with replaceExisting after the family confirmed, which ends the old one first (BR7.3), or when the kept session is past its idle end (BR1.1). There is no per-tab session."
    violation: "Two live sessions for one cookie, or a tab still served after another tab ended the session, fails the test."
    source: "FR2.1; Q5 A"
  - id: BR1.4
    statement: "Outside the session store, nothing of this unit holds bill content, a declaration or consent answer, a session ID or the cookie value: no log line, metric, alert or record of another unit."
    category: constraint
    appliesTo: "every log event, metric and alert of this unit; every call this unit makes to another unit"
    trigger: "every log line and every outgoing call"
    logic: "Inside the session store, Session, ConsentRecord and PatientDeclaration hold the session ID and the fixed answer values in entities.md, and nothing else about the person. Outside it: log lines and alerts carry an event name, a step, a reason (finished, idle, discarded), an error code and counts; never a session ID, cookie value, relationship, age answer, declaration or consent answer. Gauges are counts across sessions. Calls to other units carry only the session ID (and, for findings-report through family-ui, patientDeceased). The operator commands of BR6.8 print session IDs only to the operator's own terminal, never to a log."
    violation: "The marker test finds a synthetic bill marker, a session ID or a declaration value in no log, metric or alert, and no declaration value in any other unit's store."
    source: "FR2.2, FR2.3, NFR8; contracts BR1.4; feedback-insights observability requirements (a count, no ID)"
  - id: BR1.5
    statement: "Every input is checked by its strict schema, every answer is a Result, and every write to a session is one conditional step that succeeds only while the session is still in the state it was read in."
    category: validation
    appliesTo: "every C7 operation; Session.revision"
    trigger: "any call"
    logic: "IF an input has an unknown field or a value outside its schema THEN answer VALIDATION_FAILED. Every write by a family operation (consent, declaration, beta consent, storage consent, activity, lock) is conditional on state ACTIVE and on the revision read, and raises the revision; IF the condition fails THEN read again and decide again, at most 3 times, then STORE_UNAVAILABLE; IF the session is no longer ACTIVE THEN SESSION_INVALID. So no answer or activity can land on an ENDING session. The only family write accepted on an ENDING session is a discard (BR7.1). An unexpected failure answers INTERNAL with no detail in the reason."
    violation: "A thrown error crossing the boundary, an unknown field accepted, or a consent or activity write that changed an ENDING session, fails the test."
    source: "D-CD5; contracts NFR7.1; contracts BR5.9"
  - id: BR1.6
    statement: "All session state lives in the shared session store, which the app and the worker both use; nothing that decides a session's fate is kept only in one process's memory."
    category: constraint
    appliesTo: "Session, ConsentRecord, PatientDeclaration; the session store"
    trigger: "every operation and every sweep run"
    logic: "The app process (family requests) and the worker process (the idle sweep) read and write the same records. The store offers one-session conditional writes, a query for ACTIVE sessions by lastActivityAt and for ENDING sessions by claim expiry, deadlines on every call answering STORE_UNAVAILABLE, and the guarded-store operations of CN-35 where this unit needs them. An in-process lock or cache may speed things up but never decides alone. The store is encrypted at rest and reached over TLS (NFR7). Its product is chosen with hosting (OQ2)."
    violation: "A test with two processes on one store finds a session ended twice, a resumed ending repeating a step, or an answer accepted by one process and missing in the other."
    source: "D-CD13 (sweep on the worker); CN-35, CN-36; NFR7; OQ2"

  # ---------- BR2 Notice and processing consent ----------
  - id: BR2.1
    statement: "Processing consent counts only when the notice was shown, and the record keeps the version IDs of the notice and the consent wording shown; a repeat answer replaces only the consent itself."
    category: validation
    appliesTo: "recordConsent; C1 POST /consent; ConsentRecord"
    trigger: "the family answers the consent on screen 2"
    logic: "IF noticeShown is not true THEN refuse with VALIDATION_FAILED and record nothing. IF noticeVersion or consentWordingVersion is missing or is not a version ID the text catalogue knows THEN VALIDATION_FAILED. ELSE IF no ConsentRecord exists THEN create it with noticeShownAt now, the two version IDs, processingConsent given or declined and processingDecidedAt now. IF one exists THEN replace noticeVersion, consentWordingVersion, processingConsent and processingDecidedAt, and keep noticeShownAt, beta and storageConsent as they are. No personal data is added (Q9 A)."
    violation: "Consent recorded without the notice shown, a consent record without both version IDs, or a beta answer lost by a repeat consent, fails the test."
    source: "FR1.2, FR1.3, FR1.12; AC1.3.3, AC1.4.1; Q9 A; CN-SP4"
  - id: BR2.2
    statement: "Declining processing consent records the decline, accepts no file, and can be changed by going back and consenting."
    category: policy
    appliesTo: "recordConsent with processingConsent false; the upload gate"
    trigger: "the family chooses 'No' on screen 2, then perhaps goes back"
    logic: "processingConsent declined closes the gate (BR4.1), so every upload route refuses with GATE_NOT_PASSED. family-ui explains that the check cannot run without consent and offers back or leave. A later recordConsent with processingConsent true, before the answers are locked, replaces the decline and the journey continues normally. 'Leave' needs nothing from this unit: the session holds no file and ends by Discard or idle."
    violation: "A file accepted after a decline, or a consent after a decline refused, fails the test."
    source: "FR1.3, FR1.11; AC1.4.2, AC1.4.3, AC1.4.4; Q2 A"
  - id: BR2.3
    statement: "Until the answers are locked, the latest answers decide the gate, and the gate closes whenever they are incomplete."
    category: policy
    appliesTo: "recordConsent, recordDeclaration, recordBetaConsent before answersLockedAt"
    trigger: "any change of consent, declaration or beta answer before the first file byte is accepted"
    logic: "Each call replaces the previous answer of its kind. The gates resolveSession answers are computed from the latest answers only. IF the latest answers are incomplete THEN the upload gate is closed, even if it was open before."
    violation: "A gate left open after a change that made the answers incomplete fails the test."
    source: "FR1.3 to FR1.7; Q2 A"
  - id: BR2.4
    statement: "No byte of any file is accepted unless the answers are locked: the lock is taken, with the gates checked, in the same step that admits the first chunk; after that, consent, declarations and beta consent cannot change, and withdrawing means 'Discard everything'."
    category: constraint
    appliesTo: "lockAnswers; the C1 routes that accept file bytes (PATCH /uploads/{fileId}, POST /uploads/{fileId}/complete, POST /uploads/{fileId}/password); recordConsent, recordDeclaration, recordBetaConsent; Session.answersLockedAt"
    trigger: "a chunk arrives for a session whose answers are not yet locked; any later change of answers"
    logic: "The chunk route, before it passes the chunk to document-intake: IF resolveSession answered answersLocked true THEN go on. ELSE call lockAnswers, which in one conditional write checks that every gate is passed and sets answersLockedAt (a repeat changes nothing). IF lockAnswers answers GATE_NOT_PASSED THEN the route answers 403 GATE_NOT_PASSED and the chunk is not passed on. IF it answers STORE_UNAVAILABLE or INTERNAL, or the process stops before it answers THEN the route answers that code (or nothing) and the chunk is not passed on; family-ui sends the chunk again, which tries the lock again. The complete and password routes refuse with GATE_NOT_PASSED unless answersLocked is true (gate level upload, CN-SP6). Announcing a file (POST /uploads) sends no bytes and takes no lock, so a file refused at announce locks nothing. Once answersLockedAt is set, recordConsent, recordDeclaration and recordBetaConsent answer ANSWERS_LOCKED and change nothing, so the gates can no longer close. The only withdrawal is Discard everything, which deletes everything (BR7.1). recordStorageConsent is not locked (BR8.2)."
    violation: "Any file byte, completion or PDF unlock accepted while answersLockedAt is unset, a consent or declaration changed after a byte was accepted, or the report wording changing under a file already read, fails the test, including under a store failure of lockAnswers and a decline in another tab between announce and the first chunk."
    source: "FR1.8; Q2 A; CN-SP5, CN-SP6"

  # ---------- BR3 Patient declarations ----------
  - id: BR3.1
    statement: "Every declaration names one of the seven relationships and confirms the uploader is authorised to share."
    category: validation
    appliesTo: "recordDeclaration; C1 POST /declaration; PatientDeclaration.relationship, authorisedToShare"
    trigger: "the family presses Continue on screen 2"
    logic: "relationship must be one of self, spouse, parent, child, other-family, authorised-representative, professional (shown as Mine; My spouse's; My parent's; My child's; Another family member's; I am an authorised representative; I am a professional helping the family). IF authorisedToShare is not true THEN the declaration is stored with complete false and the answer is DECLARATION_INCOMPLETE (C1 422 VALIDATION_FAILED). family-ui keeps the family on the screen and names the missing item next to it."
    violation: "A complete declaration with no relationship or without the authorisation confirmed fails the test."
    source: "FR1.5; AC1.5.1, AC1.5.2"
  - id: BR3.2
    statement: "'Mine' needs no age question and no further declaration, and a field from another path is refused."
    category: validation
    appliesTo: "recordDeclaration with relationship self"
    trigger: "the family chooses Mine"
    logic: "IF relationship is self THEN patientIsMinor, guardianDeclared and adultDeclaration must be absent (ELSE VALIDATION_FAILED), and the declaration is complete when authorisedToShare is true. On every path, a field that belongs to another path is refused with VALIDATION_FAILED, so no stored declaration is ambiguous."
    violation: "An age question or declaration required for Mine, or a stored declaration with fields from two paths, fails the test."
    source: "AC1.5.3; Q1 A"
  - id: BR3.3
    statement: "Every relationship other than 'Mine' must answer whether the patient is under 18."
    category: validation
    appliesTo: "recordDeclaration with relationship other than self"
    trigger: "the family chooses anyone other than Mine"
    logic: "IF relationship is not self AND patientIsMinor is absent THEN complete false, DECLARATION_INCOMPLETE. IF patientIsMinor is true THEN the guardian path applies (BR3.4); IF false THEN the adult path applies (BR3.5). This includes authorised-representative and professional."
    violation: "A non-self declaration accepted as complete without the age answer fails the test."
    source: "FR1.6, FR1.7; AC1.5.4; Q1 A"
  - id: BR3.4
    statement: "A patient under 18 needs the parent-or-lawful-guardian declaration."
    category: validation
    appliesTo: "recordDeclaration with patientIsMinor true"
    trigger: "the family answers that the patient is under 18"
    logic: "IF guardianDeclared is not true THEN complete false, DECLARATION_INCOMPLETE, and the upload gate stays closed for every route, including a direct request. IF true THEN complete (with authorisedToShare). adultDeclaration must be absent. The declaration is taken as given: no proof is asked for (BR3.6)."
    violation: "Upload accepted for a minor's bill without the guardian declaration fails the test."
    source: "FR1.6; AC1.6.1, AC1.6.2, AC1.6.3; AS5 [VALIDATE]"
  - id: BR3.5
    statement: "An adult patient other than the uploader needs exactly one of three declarations: the patient agrees, the patient cannot decide and the uploader has authority, or the patient has passed away and the uploader has authority."
    category: validation
    appliesTo: "recordDeclaration with patientIsMinor false; PatientDeclaration.adultDeclaration"
    trigger: "the family answers that the patient is 18 or over"
    logic: "adultDeclaration must be exactly one of patient-agrees ('The patient agrees to me sharing these documents'), patient-cannot-decide ('The patient cannot decide and I have authority to act for them') or patient-has-passed-away ('My [relationship] has passed away and I have authority to act'). Each value is a tick box with its own wording; choosing it is the declaration. IF absent THEN complete false, DECLARATION_INCOMPLETE. guardianDeclared must be absent."
    violation: "An adult third-party declaration accepted with no declaration, with two, or with a passed-away answer that skips the authority declaration, fails the test."
    source: "FR1.7; AC1.7.1, AC1.7.3; Q1 A; CN-SP3"
  - id: BR3.6
    statement: "No proof of any kind is asked for or accepted, and the declarations for a patient who has died use the agreed wording."
    category: policy
    appliesTo: "every declaration path; recordDeclaration input; the text catalogue entries for declarations"
    trigger: "any declaration"
    logic: "No operation of this unit has a field for a proof document, a certificate, an heir status or an identity, and no route of this unit accepts a file. The passed-away choice reads 'My [relationship] has passed away'; the declaration texts contain none of 'deceased', 'death certificate', 'legal heir' or 'proof' (checked on the text catalogue entries this unit's versions point to)."
    violation: "A proof field in any input, or a declaration text containing a banned word, fails the test."
    source: "FR1.6, FR1.7; AC1.6.3, AC1.7.2"
  - id: BR3.7
    statement: "The passed-away answer only sets the wording: it reaches family-ui as patientDeceased through resolveSession and nowhere else, and never reaches the consented record."
    category: constraint
    appliesTo: "resolveSession.patientDeceased; PatientDeclaration; endSession's consented-record step"
    trigger: "every resolveSession; the session's end"
    logic: "patientDeceased is true exactly when the declaration is complete and adultDeclaration is patient-has-passed-away; else false. family-ui passes it as the audience to findings-report's reportContent and generateLetter, so no text refers to recovery or future care. session-privacy passes only the sessionId to storeConsentedRecord; no declaration field is in any extract or record outside this unit, and the declaration is deleted with the session."
    violation: "A stored consented record from a passed-away session that carries the answer in any form, or report text for such a session that refers to recovery, fails the test."
    source: "AC1.7.4, AC1.7.5; findings-report functional-spec section 15; CN-SP1"

  # ---------- BR4 The upload gate ----------
  - id: BR4.1
    statement: "No file is accepted until the notice has been shown, processing consent is given, the declaration is complete and, in the closed beta, the beta consent is answered; the server checks this on every gated request."
    category: authorization
    appliesTo: "resolveSession gates; the C1 route boundary at gate levels all and upload (every /uploads route, /processing and the routes after upload)"
    trigger: "every gated family request, including a direct request that skips the screens"
    logic: "The gates are noticeShown (a ConsentRecord exists), processingConsent (given), declarationsComplete (PatientDeclaration.complete) and betaAnswered (true when the beta switch is off; otherwise true once a BetaConsent exists). IF any is false THEN the route answers 403 GATE_NOT_PASSED and calls no other unit. Routes that accept file bytes also need the answers locked (BR2.4). A family that reaches the upload screen by its address without the start is sent back to the start by family-ui."
    violation: "A file, a chunk or a processing start accepted with any gate false fails the test."
    source: "FR1.2, FR1.3, FR1.5 to FR1.7, FR2.11; AC1.1.1, AC1.1.4, AC1.3.3, AC1.4.2, AC1.6.2, AC1.7.3, AC9.5.1; ADR-004; CN-SP2, CN-SP6"

  # ---------- BR5 Activity and the idle clock ----------
  - id: BR5.1
    statement: "Only real family actions count as activity: every state-changing family request made on a tap or keypress, and the keep-alive; page-load requests, progress polls, status reads and requests family-ui makes on its own never do."
    category: policy
    appliesTo: "touchActivity; Session.lastActivityAt; the C1 route boundary"
    trigger: "every family request"
    logic: "Activity sets lastActivityAt to now and clears idleWarningShownAt. It comes from (1) every state-changing family request: consent, declaration, beta consent, each upload request and chunk, a document-type change, the bill stage, a line fix, a confirmation, a mark, a rating, storage consent and a letter request; and (2) POST /session/keep-alive (BR5.2). POST /session (sent on page load), GET /progress, GET /session/status, every other read, and any request family-ui sends without a tap, scroll or keypress (a background retry, a timer) never count; such routes declare activity false. Activity in one tab counts for the session (BR1.3)."
    violation: "lastActivityAt moved by a progress poll, a status read or POST /session, or not moved by a chunk or a keep-alive, fails the test."
    source: "FR2.8; AC7.4.5; D-CD2; Q4 A"
  - id: BR5.2
    statement: "'Keep going' and the family's taps, scrolls and keypresses reach the server as a keep-alive, which resets the idle clock."
    category: policy
    appliesTo: "C1 POST /session/keep-alive; touchActivity"
    trigger: "the family presses 'Keep going' on the warning, or taps, scrolls or presses a key on any screen"
    logic: "family-ui sends the keep-alive at once for 'Keep going', and for a real tap, scroll or keypress at most once every 60 seconds. The server records it as activity (BR5.1): the idle clock restarts from now and the warning is cleared. A keep-alive for an ENDING, unknown or over-idle session answers SESSION_INVALID. The keep-alive changes nothing else."
    violation: "'Keep going' that does not reset the clock, or a family scrolling a long report warned at 25 minutes, fails the test."
    source: "FR2.8; AC7.4.2; Q4 A; CN-SP9"
  - id: BR5.3
    statement: "The idle clock does not run while a report is being prepared, and starts again from the moment preparation ends."
    category: calculation
    appliesTo: "idleStatus; the idle sweep; resolveSession's and startSession's idle check"
    trigger: "every idle computation"
    logic: "Ask case-processing preparationStatus (CN-SP10, which lands in the same change as this unit). IF preparing THEN the session is paused: idleSeconds 0, warn false, and it is not ended for idle except by the ceiling of BR5.6. ELSE the idle start is the later of lastActivityAt and preparationEndedAt (absent when no job ever ran), and idleSeconds is now minus the idle start. So a family who last tapped at 10:00 and whose report took 12 minutes has the full 25 minutes to the warning and 30 to the end from 10:12. Nothing about preparation is stored by this unit."
    violation: "Preparation time counted as idle, or a session ended or warned sooner than 25 or 30 minutes after its report became ready, fails the mocked-clock test."
    source: "FR2.8; AC7.4.5; D-US13; Q3 A; CN-SP10"
  - id: BR5.4
    statement: "The warning shows at 25:00 of idle and not before, and the time it was first shown is recorded."
    category: calculation
    appliesTo: "idleStatus; C1 GET /session/status; Session.idleWarningShownAt"
    trigger: "family-ui reads the status"
    logic: "warn is true IF not paused AND idleSeconds is 1,500 or more; at 1,499 it is false. The first status read that answers warn in an idle period sets idleWarningShownAt; the next activity clears it. The status read is never activity (BR5.1). family-ui shows the warning with 'Keep going', the minutes left (from 1,800 minus idleSeconds) and that the documents will be deleted."
    violation: "A warning at 24:59, none at 25:00, or a status read that moves lastActivityAt, fails the mocked-clock test."
    source: "FR2.8; AC7.4.1, AC7.4.4, AC7.4.7; Q4 A"
  - id: BR5.5
    statement: "A session idle for 30 minutes ends with reason idle, whether or not the warning was seen: it is never served after 30:00 of idle, and its deletion starts within 31 minutes while the sweep runs on time."
    category: policy
    appliesTo: "the idle sweep; resolveSession; startSession"
    trigger: "each sweep run (every 60 s); any request for a session already past its idle end"
    logic: "The session is past its idle end IF not paused AND idleSeconds is 1,800 or more, OR the ceiling of BR5.6 is reached. A request that arrives then is refused with SESSION_INVALID and starts endSession(idle) (BR1.2), and POST /session starts a new session instead of keeping it (BR1.1), so the family never continues past 30:00. Without a request, the sweep ends it: on time, within 31 minutes of idle; each missed or skipped run adds up to one more minute and raises alert.scheduled-job-missed (contracts BR6.4). A phone that slept or a closed tab still ends this way."
    violation: "A request served after 30:00 of unpaused idle, or a session still ACTIVE after 31 minutes of unpaused idle while every sweep run started on time, fails the mocked-clock test."
    source: "FR2.8; AC7.4.3, AC7.4.6; D-CD13; time-limit table"
  - id: BR5.6
    statement: "When case-processing cannot say whether a report is being prepared, the session is not ended for idle on that check and an alert is raised; and every session ends 2 hours after the later of its last real action and its last end of preparation, whatever the preparation state."
    category: policy
    appliesTo: "the idle sweep; resolveSession's and startSession's idle check; idleStatus"
    trigger: "preparationStatus fails; or the 2-hour ceiling is reached"
    logic: "IF preparationStatus fails THEN treat the session as paused for this check (not ended, no warning), and the sweep raises alert.session-privacy.preparation-unknown once per run with the count. The ceiling: IF now minus the later of lastActivityAt and preparationEndedAt (as last answered; lastActivityAt alone when preparationStatus fails) is 7,200 s or more THEN endSession(idle) even if a report is being prepared or the call fails. A report that has finished always leaves the family the full 25 and 30 minutes, because the ceiling counts from the end of preparation. The ceiling ends a session mid-preparation only when a job has been queued, held or running for 2 hours since the family's last action, eight times the 15 minutes NFR2 allows for a full report and long after case-processing's queue-age alert; this departs from the C7 idleSweep line 'skipping sessions whose report is being prepared' and is recorded as CN-SP16."
    violation: "A session ended for idle when preparationStatus failed and the ceiling was not reached, a finished report followed by less than 25 minutes to the warning, or a session ACTIVE more than one sweep interval past its ceiling, fails the test."
    source: "Q3 A; NFR2; NFR18; CN-SP16"
  - id: BR5.7
    statement: "The idle sweep is a scheduled job of 60 seconds that never overlaps itself, ends every due session first, then continues ending sessions within a bounded number and time per run."
    category: constraint
    appliesTo: "idleSweep (C6 ScheduledJob, registered with case-processing's worker)"
    trigger: "worker start-up; each run"
    logic: "name session-idle-sweep, intervalSeconds 60 (CN-1). Each run: (a) selects every ACTIVE session whose lastActivityAt is 30 minutes or more ago, checks BR5.3, BR5.5 and BR5.6 for each, and for each due one makes only the ENDING write (BR6.1), which is quick and stops the session being opened; (b) then continues ENDING sessions whose claim has expired (BR6.6), oldest endingSince first, at most 10 at a time, starting no new attempt once 45 s of the run have passed; work left over waits for the next run. A run therefore ends within about 55 s (45 s plus one attempt of at most 10 s), so runs do not overlap in normal operation. Because each run selects everything due, a missed or skipped run is caught up by the next. When its abort signal fires (CN-CP8) it starts no new attempt and returns. It answers processed, the number of sessions it ended or continued. The limits 10 and 45 s are starting values that NFR Design may tune, keeping a run shorter than its interval."
    violation: "A sweep that only handles sessions since its last run, overlaps itself, runs more than 10 endings at once, leaves a due session ACTIVE because other endings were slow, or keeps starting work after its signal fired, fails the test."
    source: "D-CD9, D-CD13; CN-1, CN-4, CN-CP8; contracts BR5.10, BR6.1 to BR6.4"

  # ---------- BR6 Ending a session and deleting everything ----------
  - id: BR6.1
    statement: "Every session ends through endSession with a reason, and the move to ENDING is one step after which the session can no longer be opened or changed; the reason is kept, except that a discard turns it into discarded while the consented record has not been dealt with."
    category: policy
    appliesTo: "endSession; Session.state; EndingProgress"
    trigger: "Discard everything (discarded), I'm done (finished), the idle end (idle), Start a new check with replaceExisting (discarded)"
    logic: "In one conditional write: IF the session is ACTIVE THEN set state ENDING and endingProgress (the reason, jobCancelled false, consentedRecordStep pending, ownersConfirmed empty, endingSince now). IF it is already ENDING AND the new reason is discarded AND consentedRecordStep is pending THEN set the reason to discarded and discardRequestedAt now (BR7.1). IF it is already ENDING otherwise THEN keep its reason and continue it (BR6.6). IF there is no record THEN SESSION_INVALID. From the ENDING write on, resolveSession refuses the cookie (except for a discard) and every other family write of this unit is refused (BR1.5)."
    violation: "A request served after the ENDING write, or a reason changed by anything other than a discard while the consented record was pending, fails the test."
    source: "D-CD13; FR1.8, FR2.8; contracts functional-spec section 3 step 1; CN-SP15"
  - id: BR6.2
    statement: "An ending runs in a fixed order: cancel the job, then the consented record, then every owner's deletion, then this unit's own entries."
    category: constraint
    appliesTo: "endSession and every resume of it"
    trigger: "an ending runs"
    logic: "Step 1: IF jobCancelled is false THEN case-processing cancel; IF it fails THEN raise alert.job-cancel-failed, stop this run and leave the session ENDING for the next sweep. Step 2: the consented record (BR6.3). Step 3: owner deletion (BR6.4). Step 4: own entries (BR6.5). After each step the progress is written (contracts BR5.10). A job running when Discard is confirmed therefore stops or has its output thrown away before any owner deletes, and no extracted data, finding or original remains afterwards. The one exception to the order is a discard that arrives while a store attempt is in flight: feedback-insights is then asked to delete at once (BR7.1)."
    violation: "An owner asked to delete before the job was cancelled (other than feedback-insights on a discard during a store attempt), or data written by a job after the session ended, fails the concurrency test."
    source: "D-CD13; ADR-002; contracts BR5.7; AC7.3.3"
  - id: BR6.3
    statement: "The consented record is stored only for a finished or idle session with storage consent yes and no discard requested, before any owner deletes, at most 4 attempts in all, each counted before it is made; after the last failure it is dropped with an alert and deletion goes ahead."
    category: policy
    appliesTo: "endSession step 2; C12 storeConsentedRecord; EndingProgress.consentedRecordStep; Session.consentedRecordAttempts, discardRequestedAt"
    trigger: "step 2 of an ending with consentedRecordStep pending"
    logic: "IF reason is discarded OR discardRequestedAt is set OR storageConsent is not yes THEN consentedRecordStep not-needed. ELSE, for each attempt: in one claim-token write that also re-checks reason and discardRequestedAt, raise consentedRecordAttempts (refused when it is already 4, or when a discard has arrived); only then call storeConsentedRecord with the sessionId only, limited to 10 s; after a failure wait 1, 2 then 4 s (feedback-insights makes no inner retries, CN-34). So a crash between counting and calling can lose an attempt but never add a fifth. {stored: true} gives stored; {stored: false, reason: nothing-to-store} gives not-needed; when the 4th counted attempt has failed, dropped and alert.consented-record-dropped. This step always ends before step 3, because storeConsentedRecord does not check consent itself and refuses once feedback-insights' deletion has started. A step already stored, dropped or not-needed is never run again."
    violation: "A record stored for a discarded or unconsented session, an attempt started after a discard was recorded, two records for one session, a fifth attempt after a crash, a store attempted after an owner deletion started, or deletion held up by a failing store, fails the test."
    source: "FR2.4, FR2.5; AC7.2.2, AC7.2.6, AC1.7.5; D-CD13; R-02; CN-32, CN-34; feedback-insights NFR3.3, NFR3.4"
  - id: BR6.4
    statement: "Every owner on the registry's deletion list is asked to delete the session, each attempt is counted before it is made and each confirmation recorded, and an owner that fails is alerted once and retried until it confirms."
    category: policy
    appliesTo: "endSession step 3; C6 SessionDataOwner.deleteSessionData; EndingProgress.ownersConfirmed; Session.ownerDeletionAttempts, ownersAlerted"
    trigger: "step 3 of an ending"
    logic: "The owners are the distinct owner units of the session-keyed registry other than session-privacy (today document-intake, bill-analysis, case-processing, findings-report, feedback-insights). For each owner not in ownersConfirmed, in parallel: before each attempt, raise that owner's count in ownerDeletionAttempts in a claim-token write; then deleteSessionData with 10 s per attempt; between the first 6 attempts wait 1, 2, 4, 8 and 16 s (the contract's 5 retries); after that, one attempt per sweep run. On deleted, add it to ownersConfirmed. When an owner's 6th attempt has failed, raise alert.owner-delete-failed with the owner and the code, once per owner per ending (ownersAlerted), and leave the session ENDING. Each owner records its closed marker and refuses late writes with SESSION_INVALID (CN-6), deletes originals, chunks, page parts and every derived record, and answers deleted only when nothing remains."
    violation: "An owner on the registry not asked, an owner asked again after it confirmed, an attempt made without being counted, or a session leaving ENDING with an owner unconfirmed, fails the test."
    source: "ADR-002; contracts BR5.2, BR5.4 to BR5.6, BR5.9; CN-6; AC7.3.1, AC7.5.3, AC7.5.5"
  - id: BR6.5
    statement: "This unit deletes its own entries last, only once every owner has confirmed; then nothing of the session remains here."
    category: constraint
    appliesTo: "endSession step 4; Session, ConsentRecord, PatientDeclaration"
    trigger: "every owner on the deletion list is in ownersConfirmed"
    logic: "Delete the Session with its EndingProgress, the ConsentRecord with any BetaConsent, and the PatientDeclaration, in one step. The session is then ENDED: its ID resolves to SESSION_INVALID and isLive answers ended. No end time, reason or answer is kept."
    violation: "Any record of the session left in this unit after it ended, or this unit's entries deleted while an owner is unconfirmed, fails the test."
    source: "ADR-002; contracts functional-spec section 3 step 7; FR2.4"
  - id: BR6.6
    statement: "An ending is carried by one runner at a time under a claim that outlasts any single attempt, and an interrupted ending is continued by the next sweep from its recorded progress without repeating a finished step."
    category: policy
    appliesTo: "endSession; the idle sweep; Session.endingClaimToken, endingClaimUntil"
    trigger: "a family request's ending answered before it finished; an owner failed; a process stopped mid-ending"
    logic: "A runner (the family request that started the ending, or a sweep run) takes the ending by raising endingClaimToken and setting endingClaimUntil to now plus 2 minutes. It renews the claim (same token, new endingClaimUntil) in the write that counts each attempt (BR6.3, BR6.4) and in each step's progress write, so the claim always runs at least 2 minutes past the start of the attempt in progress, longer than any single attempt (10 s) and any single wait (16 s). Every ending write carries its token and is refused if the token changed; a runner whose write is refused stops at once. The sweep takes over only an ENDING session whose claim has expired. It continues from EndingProgress: a cancelled job is not cancelled again, a consented-record step that is not pending is not run again and a pending one continues with the attempts left, and owners in ownersConfirmed are not asked again. The 2-minute claim is a starting value NFR Design may tune, keeping it above one attempt plus one wait."
    violation: "Two runners making attempts for one session, a second consented-record store after stored or dropped, or an owner asked again after confirming, fails the fault-injection test."
    source: "CN-4; contracts BR5.10; D-CD13"
  - id: BR6.7
    statement: "Someone is paged when any session has been ENDING for 1 hour."
    category: policy
    appliesTo: "the idle sweep; EndingProgress.endingSince"
    trigger: "each sweep run"
    logic: "Each run counts the sessions whose endingSince is 1 hour or more ago. IF the count is above 0 THEN raise alert.session-privacy.ending-stuck with the count only (no session ID), which pages the builder. The builder then fixes the failing owner and runs the operator commands of BR6.8 within 1 day (feedback-insights NFR3.9)."
    violation: "A session ENDING for 1 hour with no page, or a page before 1 hour, fails the mocked-clock test."
    source: "feedback-insights NFR3.9 and observability requirements (handed to this unit); ADR-002; NFR18"
  - id: BR6.8
    statement: "The builder handles stuck sessions through two operator commands that work on the session store and never write a session ID to a log."
    category: policy
    appliesTo: "the operator commands stuck-endings and continue-endings, run by the builder from a shell on a worker host"
    trigger: "the 1-hour page (BR6.7)"
    logic: "stuck-endings lists, on the operator's terminal only, every session ENDING for 1 hour or more with its endingSince, reason, the owners not yet confirmed and their attempt counts; it writes nothing and logs only the count. continue-endings, given one session ID from that list or --all, takes the expired claim and runs W14 for it at once, which calls each unconfirmed owner's deleteSessionData; it logs only counts and outcomes. There is no HTTP route for either and no other way to read session IDs out of the store. Both are safe to repeat."
    violation: "A session ID in any log line written by either command, or a command that can change anything other than an ENDING session's progress, fails the test."
    source: "feedback-insights NFR3.9 (hand-run deletion within 1 day); BR1.4; ADR-002"

  # ---------- BR7 Discard, finish and a new check ----------
  - id: BR7.1
    statement: "'Discard everything' deletes everything the session holds and never lets the consented record be stored, whether the session was live, already past its idle end, or already ending for another reason; the family is returned to the start."
    category: policy
    appliesTo: "discardEverything; C1 DELETE /session; Session.discardRequestedAt"
    trigger: "the family confirms 'Discard everything' (family-ui asks first; cancelling the dialog sends nothing)"
    logic: "Nothing is deleted before the confirmed request arrives. The route resolves the session with purpose discard (BR1.2), so an over-idle session is not ended as idle first. IF the session is ACTIVE (over-idle or not) THEN endSession(discarded) (BR6.1). IF it is already ENDING with consentedRecordStep pending THEN the reason becomes discarded and discardRequestedAt is set, so no new store attempt starts (BR6.3); IF a store attempt is in flight at that moment (an attempt counted within the last 10 s) THEN ask feedback-insights to deleteSessionData at once, which closes its writes so the attempt stores nothing unless its record write had already been accepted, and record its confirmation. IF it is ENDING with the step already stored, dropped or not-needed THEN nothing changes about the record. In every case the ending continues: the job is cancelled (BR6.2), every owner deletes (BR6.4), the route clears the cookie and answers 202 as BR7.4, and the family is returned to the start. Discard is the only way to withdraw consent after the answers are locked (BR2.4)."
    violation: "Data deleted when the dialog was cancelled, a discard answered 401 because the session was over-idle or ending, any file, extracted data, finding or record of the session left after a confirmed discard, or a consented record stored by an attempt that started after the discard, fails the test."
    source: "FR1.8; AC7.3.1, AC7.3.2, AC7.3.3, AC7.2.6; Q7 A; CN-SP15"
  - id: BR7.2
    statement: "'I'm done' ends the session with reason finished, storing the consented record first when storage consent is yes."
    category: policy
    appliesTo: "endSession(finished); C1 POST /session/finish"
    trigger: "the family completes the before-you-go step"
    logic: "endSession(finished) runs BR6.2 to BR6.5; the route clears the cookie and answers as BR7.4. Closing the tab without 'I'm done' leaves the session to end by idle (reason idle), which stores the consented record the same way (BR6.3)."
    violation: "A finished session with storage consent yes and no stored or dropped outcome, or a cookie left set after finish, fails the test."
    source: "D-CD13; FR2.4, FR2.7; AC7.2.6"
  - id: BR7.3
    statement: "'Start a new check' while a session is live ends the old one as discarded, only after the family confirmed, and then starts a new one."
    category: policy
    appliesTo: "startSession with replaceExisting; C1 POST /session"
    trigger: "the family presses 'Start a new check' and confirms 'This will delete your current check. Continue?'"
    logic: "IF the cookie is of an ACTIVE session AND replaceExisting is true THEN endSession(discarded) for it, wait as BR7.4, then create the new session (BR1.1) and answer it with previousDeleted (true when the old session's deletion was confirmed). IF replaceExisting is not set THEN the live session is kept (BR1.1) and family-ui asks the question. IF the old session has already ended or is past its idle end THEN no question is needed: a new session starts. The 'Start a new check' button on the ended screen starts a new session the same way."
    violation: "A live session ended without the confirmed replaceExisting, or a new session created before the old one was ENDING, fails the test."
    source: "FR2.1; AC7.4.8; Q5 A; CN-SP11"
  - id: BR7.4
    statement: "A family-facing end waits up to 10 seconds for every owner to confirm and then says truthfully whether the documents were deleted or are still being deleted."
    category: policy
    appliesTo: "discardEverything, endSession(finished), startSession with replaceExisting"
    trigger: "an ending started or reached by a family request"
    logic: "After the ENDING write (or the discard write on an ENDING session), run the ending, or wait for its current runner, for at most 10 s from the request. IF every owner has confirmed by then THEN answer deletionConfirmed true and family-ui shows 'Your documents were deleted.' ELSE answer deletionConfirmed false, raise alert.session-privacy.deletion-pending, and family-ui shows 'Your documents can no longer be opened and are being deleted.'; the ending goes on as long as the process can carry it and the next sweep continues it otherwise (BR6.6). Either way the family returns to the start."
    violation: "'Your documents were deleted.' shown while any owner is unconfirmed, or a family kept waiting more than 10 s plus the route's own time, fails the test."
    source: "FR1.8; AC7.3.1; Q7 A; CN-SP12"

  # ---------- BR8 Storage consent ----------
  - id: BR8.1
    statement: "The storage answer is accepted only once the full report is ready."
    category: validation
    appliesTo: "recordStorageConsent; C1 POST /storage-consent"
    trigger: "the family answers 'Yes, keep it' or 'No thanks'"
    logic: "Ask case-processing progress. IF it answers NOT_FOUND or reportReady false THEN GATE_NOT_PASSED (C1 403) and record nothing. IF it fails THEN answer its code (STORE_UNAVAILABLE or INTERNAL). ELSE record the answer (BR8.2). The question is optional: not answering changes nothing in the report or the download, and neither does declining."
    violation: "A storage answer accepted before the full report is ready, or the report or download changed by the answer, fails the test."
    source: "FR1.4; AC7.2.1; Q6 A; CN-SP8"
  - id: BR8.2
    statement: "The latest storage answer counts until the session ends; no answer counts as no, and Discard always counts as no."
    category: policy
    appliesTo: "ConsentRecord.storageConsent; endSession step 2"
    trigger: "each accepted storage answer; the session's end"
    logic: "Each accepted answer replaces the previous one (yes or no) with storageDecidedAt now; it is not locked by BR2.4 and is kept by a repeat consent (BR2.1). The answer is read in step 2 of the ending, after the ENDING write, so no later answer can change it. IF unanswered at the end THEN treated as no. IF the reason is discarded or discardRequestedAt is set THEN treated as no whatever the answer (BR7.1)."
    violation: "A record stored after the family's latest answer was no, after no answer, or after a discard, fails the test."
    source: "FR1.4, FR2.4; AC7.2.2, AC7.2.6; Q6 A"

  # ---------- BR9 Closed-beta consent ----------
  - id: BR9.1
    statement: "With the beta switch off, which it is in production after launch, there is no beta consent and no hand-over."
    category: constraint
    appliesTo: "recordBetaConsent; betaConsentFor; the gate betaAnswered; the runtime setting betaEnabled"
    trigger: "any call while betaEnabled is false"
    logic: "family-ui never shows the beta screen; betaAnswered is true; recordBetaConsent answers VALIDATION_FAILED and records nothing; betaConsentFor answers null for every session, so document-intake deletes every original once read."
    violation: "A beta consent recorded, or betaConsentFor answering an ID, with the switch off fails the test; the launch configuration check finds the switch off."
    source: "FR2.11; AC9.5.3; ADR-014; Q8 A"
  - id: BR9.2
    statement: "With the beta switch on, a separate beta consent follows screen 2 and blocks upload until the tester agrees or declines; agreeing records a new beta consent ID and the text version, declining means no hand-over while the check still runs."
    category: policy
    appliesTo: "recordBetaConsent; C1 POST /beta-consent; ConsentRecord.beta"
    trigger: "the tester answers the beta screen"
    logic: "IF no ConsentRecord exists THEN GATE_NOT_PASSED (the beta screen follows the consent). IF betaTextVersion is not a version ID the text catalogue knows THEN VALIDATION_FAILED. IF agree THEN set BetaConsent answer agree with a new random BetaConsentId (a fresh ID each time the tester agrees) and decidedAt now. IF decline THEN set answer decline with no ID. Either answer makes betaAnswered true (BR4.1); a later repeat processing consent keeps it (BR2.1). The answer can change until the answers are locked (BR2.3) and then answers ANSWERS_LOCKED (BR2.4); a tester who later wants their bills withdrawn uses the reference code with test-set-quality."
    violation: "Upload accepted in a beta session before the beta answer, a hand-over for a tester who declined, or an agree with no ID or version, fails the test."
    source: "FR2.11; AC9.5.1; ADR-014; Q8 A; CN-SP7"
  - id: BR9.3
    statement: "betaConsentFor answers the session's beta consent ID only while the switch is on, the tester agreed and the session's record still exists."
    category: policy
    appliesTo: "BetaConsentLookup.betaConsentFor (CN-DI4), called by document-intake"
    trigger: "document-intake releases an original (its rule BR8.5)"
    logic: "IF betaEnabled is false THEN null. ELSE read the session's ConsentRecord: IF it exists with BetaConsent agree THEN its betaConsentId, whether the session is ACTIVE or ENDING (document-intake may release during the ending, and this unit's entries are deleted only after document-intake confirms); ELSE null. A malformed ID answers VALIDATION_FAILED; a store failure answers STORE_UNAVAILABLE (document-intake then deletes the original without a hand-over and alerts, R-03)."
    violation: "An ID answered with the switch off or for a decline, or a store failure answered as null without a code, fails the test."
    source: "CN-DI4; document-intake BR8.5; ADR-014; R-03"

  # ---------- BR10 Session liveness for other units ----------
  - id: BR10.1
    statement: "isLive answers ended only on a positive read that the session is not live, and unavailable on any doubt."
    category: policy
    appliesTo: "SessionLiveness.isLive (CN-DI4), called by document-intake's sweep"
    trigger: "document-intake's sweep asks about a session it still holds data for"
    logic: "IF the ID does not parse THEN unavailable. Read the session store: IF the Session is ACTIVE THEN live; IF it is ENDING, or the read succeeded and no Session has that ID THEN ended. IF the read fails, times out or the store is not wired THEN unavailable. The answer is always a success Result; it never counts as activity and never changes the session."
    violation: "ended answered for an ACTIVE session or on a failed read, or live for an ENDING one, fails the test."
    source: "CN-DI4; document-intake BR9.2; AC7.5.3, AC7.5.5"

  # ---------- BR11 Observability ----------
  - id: BR11.1
    statement: "The unit reports its health with closed-list log events, counts and alerts that carry no session data."
    category: policy
    appliesTo: "every log event, metric and alert of this unit"
    trigger: "session start, ending, ended, warning shown, keep going, answers locked, each sweep run, each failure"
    logic: "Log events (counts, reason, step, code only): session.started, session.ending, session.ended, session.idle-warning, session.keep-going, session.answers-locked, session.storage-answer, session.discard-override, session.sweep (processed, durationMs). Gauges per sweep run: ACTIVE sessions, ENDING sessions, ENDING over 1 hour. Alerts: alert.owner-delete-failed, alert.job-cancel-failed, alert.consented-record-dropped (existing), alert.session-privacy.preparation-unknown, alert.session-privacy.deletion-pending, alert.session-privacy.ending-stuck (new, CN-SP13); alert.scheduled-job-failed and alert.scheduled-job-missed come from the job runner. The health metric is the sweep's run count and the error-rate metric is failed operations by code."
    violation: "A log line, metric or alert of this unit with a session ID or a declaration value, or a failure path with no event, fails the test."
    source: "NFR18; FR2.3; contracts BR1.4; CN-SP13"
```

## Rules summary

| ID | Rule | Category |
|---|---|---|
| BR1.1 | No account; a new random session ID in a script-proof cookie; a live session kept unless over-idle | constraint |
| BR1.2 | Only ACTIVE sessions resolve; the discard route may resolve over-idle or ending ones | authorization |
| BR1.3 | One session per browser, shared by all its tabs | constraint |
| BR1.4 | Nothing outside the session store holds bill content, answers or session IDs | constraint |
| BR1.5 | Strict inputs, Results, one conditional write per change, nothing but a discard on an ENDING session | validation |
| BR1.6 | One session store shared by app and worker; nothing decided in one process's memory | constraint |
| BR2.1 | Consent only with the notice shown; versions kept; a repeat keeps beta and storage answers | validation |
| BR2.2 | A decline accepts no file and can be reversed by going back | policy |
| BR2.3 | Before the lock, the latest answers decide the gate | policy |
| BR2.4 | No byte accepted unless the answers are locked; lock taken with the first chunk | constraint |
| BR3.1 | Seven relationships and the authorisation, on every path | validation |
| BR3.2 | Mine: nothing more; fields of another path refused | validation |
| BR3.3 | Everyone else answers "under 18?" | validation |
| BR3.4 | Under 18: the guardian declaration | validation |
| BR3.5 | Adult: exactly one of three declarations | validation |
| BR3.6 | No proof ever; the agreed passed-away wording | policy |
| BR3.7 | patientDeceased only sets wording; never in the consented record | constraint |
| BR4.1 | The upload gate is checked on the server on every gated request | authorization |
| BR5.1 | Activity: state-changing requests on a tap and keep-alive; never page loads, polls or status reads | policy |
| BR5.2 | Keep going and real interaction send a keep-alive that resets the clock | policy |
| BR5.3 | Paused while preparing; the clock restarts when preparation ends | calculation |
| BR5.4 | Warning at 25:00, not at 24:59; first shown time recorded | calculation |
| BR5.5 | Never served after 30:00 idle; deletion starts within 31 minutes while the sweep is on time | policy |
| BR5.6 | Unknown preparation: not ended, alert; 2-hour ceiling from the later of last action and preparation end | policy |
| BR5.7 | The 60-second sweep: ends due sessions first, at most 10 endings at once, 45 s budget | constraint |
| BR6.1 | One endSession; ACTIVE to ENDING in one step; reason kept unless a discard arrives first | policy |
| BR6.2 | Cancel, consented record, owners, own entries, in that order | constraint |
| BR6.3 | Consented record only for finished or idle with yes and no discard; 4 counted attempts | policy |
| BR6.4 | Every registry owner deletes; attempts counted; one alert; retried until confirmed | policy |
| BR6.5 | Own entries deleted last; nothing remains | constraint |
| BR6.6 | One runner under a 2-minute claim renewed with each attempt; the sweep resumes | policy |
| BR6.7 | Page at 1 hour ENDING | policy |
| BR6.8 | Operator commands to list and continue stuck endings, with no session ID in logs | policy |
| BR7.1 | Discard deletes everything and always counts storage as no, even on an over-idle or ending session | policy |
| BR7.2 | I'm done ends as finished | policy |
| BR7.3 | Start a new check ends the old session only after confirmation | policy |
| BR7.4 | Wait up to 10 s and say truthfully whether deletion is done | policy |
| BR8.1 | Storage answer only once the full report is ready | validation |
| BR8.2 | Latest storage answer counts; none or Discard means no | policy |
| BR9.1 | Beta switch off: no beta consent, no hand-over | constraint |
| BR9.2 | Beta switch on: separate consent blocks upload until answered | policy |
| BR9.3 | betaConsentFor answers the ID while the record exists | policy |
| BR10.1 | isLive: ended only on a positive read | policy |
| BR11.1 | Closed-list events, counts and alerts with no session data | policy |

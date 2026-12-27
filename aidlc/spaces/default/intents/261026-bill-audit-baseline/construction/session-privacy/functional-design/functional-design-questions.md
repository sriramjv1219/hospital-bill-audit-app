# Functional Design Questions — session-privacy (U2)

session-privacy owns the anonymous session, the privacy notice and consent, the patient declarations, the 25-minute warning and 30-minute idle end, "Discard everything", confirmed deletion through every session-data owner, the hand-over to consented insights at session close, and the separate closed-beta consent. It owns Session, ConsentRecord and PatientDeclaration and holds no bill content (`inception/units-generation/unit-of-work.md`, U2). It owns US1.1, US1.3, US1.4, US1.5, US1.6, US1.7, US7.3, US7.4 and US7.9, and takes part in US7.2, US7.5 and US9.5 (`unit-of-work-story-map.md`). Its interface (C7), its family routes (C1 `/session`, `/session/finish`, `/session/keep-alive`, `/session/status`, `/consent`, `/declaration`, `/storage-consent`) and the shared `SessionDataOwner` and `ScheduledJob` interfaces (C6) are fixed in `inception/contract-design/contract-summary.md`. It replaces the session-privacy stand-in built with the contracts unit (`contracts/standins/sessionPrivacy.ts`).

Most of what this unit needs is settled upstream. Only the gaps below are asked.

## Already settled (not asked again)

- **No account, English only, at most two screens before upload.** Screen 1 explains the check and shows the layered notice; screen 2 takes consent, relationship and any declaration (AC1.1.1, AC1.1.3, AC1.1.5, D-US15).
- **The gates are enforced on the server.** A direct request that skips the screens is refused: no file is accepted until the notice has been shown, processing consent is given, a relationship is chosen, authorisation to share is confirmed and the guardian or adult declaration is made (AC1.3.3, AC1.4.2, AC1.6.2, AC1.7.3, FR1.2 to FR1.7).
- **The relationship list and the wording for a patient who has died.** Seven fixed choices (AC1.5.1). The wording is "My [relationship] has passed away"; "deceased", "death certificate", "legal heir" and "proof" never appear, and no proof is ever asked for (AC1.6.3, AC1.7.2). The "has passed away" answer only sets the wording and never reaches the consented record (AC1.7.5).
- **The session cookie.** `hbc_session`: an unguessable ID of at least 128 bits, HttpOnly, Secure, SameSite=Lax, never in a URL, lasting for the browser session. An ended or unknown ID is refused and no case is shown (AC7.9.1 to AC7.9.3, CN-3).
- **Idle timings.** Warning with "Keep going" at 25:00 idle, end at 30:00; no warning at 24:59; preparing a report never counts as idle; the 3-second progress poll and the status read never count as activity (AC7.4.1 to AC7.4.5, D-US13, D-CD2).
- **One way to end a session.** `endSession` with reason `finished`, `idle` or `discarded`. In order: cancel the job, store the consented record (only for `finished` or `idle` with storage consent yes, never for `discarded`), ask every owner to delete and record each confirmation, then remove the session (D-CD13, ADR-002).
- **Deletion failures.** Each owner call has 10 s and up to 5 retries with doubling waits, then an alert; the session stays ending until every owner confirms, and the idle sweep resumes it without repeating a finished step. A consented record that fails to store after 3 tries is dropped with an alert and deletion goes ahead (R-02, CN-4, CN-34). Owners refuse every write with `SESSION_INVALID` once deletion has started (CN-6).
- **The idle sweep** runs every 60 s on the worker, resumes ending sessions, and never keeps a session past 31 minutes of idle (D-CD9, CN-1).
- **Storage consent** is optional, asked only after the report, declining changes nothing in the report, and no answer by session end counts as no (FR1.4, AC7.2.1, AC7.2.6).
- **Beta.** A separate beta consent screen; upload is blocked until the tester agrees; beta originals go to a separate store; the beta switch is off in production after launch (AC9.5.1 to AC9.5.3, ADR-014). document-intake, not session-privacy, hands beta originals over.
- **The session store and the alerting service are chosen with hosting (OQ2).** This design must work on any host, and the store must be shared by the app and the worker.
- **No bill content anywhere.** No log line, error or metric from this unit carries bill content or patient details (contracts BR1.4).

## Q1. Which declarations each relationship needs

AC1.5.3 says "Mine" needs nothing more; every other choice asks "Is the patient under 18?" (AC1.5.4). AC1.7.1 asks for the patient's consent, or authority because the patient is incapacitated or has passed away. Today's stand-in asks nothing extra when the patient has died, which contradicts AC1.7.1.

A. (Recommended) "Mine": no age question and no further declaration. Every other choice (including "authorised representative" and "professional helping the family"): the age question. Under 18: the parent-or-guardian declaration. 18 or over: one of three declarations, each a tick box with its own wording: "The patient agrees to me sharing these documents", "The patient cannot decide and I have authority to act for them", or "My [relationship] has passed away and I have authority to act". All choices also confirm "I am authorised to share these documents". Reason: every path that is not "Mine" ends in exactly one declaration, which matches AC1.7.1 and gives the report its wording without asking for proof.
B. As A, but a patient who has died needs no authority declaration, only the "has passed away" choice. Reason: gentler for a grieving family, but it drops the authority declaration that AC1.7.1 and FR1.7 ask for.
C. Ask the age question for "Mine" as well, so a 17-year-old checking their own bill gets the guardian path. Reason: more cautious, but it adds a question to the most common path and contradicts AC1.5.3.
X. Other (please specify)

[Answer]: A

## Q2. Declining, changing an answer, and withdrawing consent

FR1.11 says declining explains why, uploads nothing and offers back or leave; AC1.4.4 says going back and consenting continues normally. FR1.8 says consent can be withdrawn and everything discarded at any point.

A. (Recommended) Before the first file is accepted, consent and declarations can be changed freely; the gate closes whenever the latest answers are incomplete. Once a file has been accepted, the consent and declaration answers are locked, and the only way to withdraw is "Discard everything", which deletes everything at once. Reason: withdrawal always means deletion, so nothing is ever kept under a consent that was taken back, and the report wording cannot change under a file already read.
B. Answers can be changed at any time. A change after upload that leaves the gate incomplete blocks further uploads but keeps what was already uploaded. Reason: more flexible, but data would stay under a consent the family has taken back, against FR1.8.
C. Answers are locked as soon as the family continues past screen 2, even before any file is sent. Reason: simplest, but a family that ticked the wrong relationship has to discard and start again.
X. Other (please specify)

[Answer]: A

## Q3. When the idle clock starts again after a report is prepared

Preparing a report does not count as idle (AC7.4.5). If the family last tapped at 10:00 and the report took 12 minutes, the question is how long they then have to read it. The sweep also asks case-processing `isPreparing` before ending a session, and that call can fail.

A. (Recommended) The idle clock restarts from the moment preparation ends, so the family always gets the full 25 minutes before the warning and 30 before the end. If `isPreparing` fails, the session is not ended on that sweep and an alert is raised. As a safety limit, a session ends anyway once 2 hours have passed since the last real tap or typing (no job can take that long). Reason: a family is never cut off while reading a report they just received, and one failing call cannot keep a session alive for ever.
B. The idle clock always counts from the last real tap or typing, and preparation only pauses the end. A session idle for 30 minutes when its report finishes ends at the next sweep. Reason: simplest, but a family can lose a report the moment it is ready.
C. As A, but a failed `isPreparing` call is treated as "not preparing", so the session can end. Reason: privacy first, but a short outage in case-processing could end sessions mid-report.
X. Other (please specify)

[Answer]: A

## Q4. What counts as activity

Only real taps and typing count (AC7.4.5). Today every state-changing request counts, including each upload chunk; reading the report (a GET) does not.

A. (Recommended) Activity is (1) every state-changing family request (consent, declaration, each upload chunk, a line fix, a confirmation, a document-type change, storage consent, a letter request), and (2) an explicit keep-alive that family-ui sends on a real tap, scroll or keypress, at most once every 60 seconds, plus "Keep going". The progress poll, the status read and any request family-ui makes on its own never count. The time the 25-minute warning was shown is recorded. Reason: reading a long report on a phone is mostly scrolling, so it must count, and a once-a-minute keep-alive costs almost nothing.
B. Only state-changing requests and "Keep going" count; scrolling and reading do not. Reason: no keep-alive traffic, but a family reading a long report for 25 minutes is warned and then cut off.
C. Every request from the browser counts, including reads. Reason: simplest, but the background progress poll would keep a session alive for ever, against AC7.4.5.
X. Other (please specify)

[Answer]: A

## Q5. Several tabs, and "Start a new check" while a check is open

The cookie is shared by every tab of the browser, so all tabs are one session. `POST /session` with a live cookie returns the existing session.

A. (Recommended) All tabs are one session. Activity in any tab counts for all. "Discard everything" or the end in one tab ends the session everywhere; the other tabs show the ended screen on their next request. "Start a new check" while a session is live first asks "This will delete your current check. Continue?" and, on yes, ends the old session as discarded before a new one starts. Reason: there is only ever one case per browser, which matches FR2.1 and keeps deletion simple.
B. As A, but "Start a new check" silently keeps the current session and returns to it. Reason: nothing is lost by mistake, but the family cannot start a second bill without discarding first.
C. Each tab gets its own session. Reason: allows two checks side by side, but needs a per-tab identifier outside the cookie, which the cookie rules (never in a URL) make hard.
X. Other (please specify)

[Answer]: A

## Q6. When the storage-consent answer is accepted, and whether it can change

The question appears only after the report (FR1.4). Today `recordStorageConsent` is not built.

A. (Recommended) The answer is accepted only once the full report is ready (asked of case-processing); before that it is refused with `GATE_NOT_PASSED`. The family can change it until the session ends; the latest answer counts. No answer counts as no, and "Discard everything" always counts as no. Reason: the server enforces "after the report", and a family who changes their mind is respected up to the last moment.
B. As A, but the first answer is final. Reason: simpler, but a family who tapped the wrong button cannot correct it.
C. Accept the answer at any time; family-ui only shows the question after the report. Reason: no call to case-processing, but the "after the report" rule would rest on the screen alone.
X. Other (please specify)

[Answer]: A

## Q7. What the family sees after "Discard everything"

Deleting through every owner can take a few seconds, and an owner can fail and be retried for longer. AC7.3.1 says the data no longer exist and the family is returned to the start.

A. (Recommended) The moment the family confirms, the session is marked ending and can no longer be opened, the job is cancelled and the cookie is cleared. The server then waits up to 10 seconds for every owner to confirm. If all confirm, the family sees "Your documents were deleted." If not, they see "Your documents can no longer be opened and are being deleted." while retries continue, and an alert is raised. Either way they are returned to the start. Reason: the family hears the truth, and the wait is short in the normal case.
B. Answer straight away with "Your documents were deleted." and let deletion finish in the background. Reason: fastest, but it can claim a deletion that has not happened yet.
C. Wait until every owner confirms, however long the retries take. Reason: always exact, but a slow owner can leave the family on a spinner for over a minute.
X. Other (please specify)

[Answer]: A

## Q8. What the beta consent records

The beta switch is off today (`betaEnabled` is fixed false) and is off in production after launch. document-intake asks this unit `betaConsentFor` to decide whether to hand a beta original to test-set-quality, which lets a tester withdraw later by a reference code.

A. (Recommended) Build it now behind the switch. When the switch is on, the beta consent is a separate screen after screen 2; upload stays blocked until the tester agrees or declines. Agreeing records a new random beta consent ID and the text version shown; `betaConsentFor` answers that ID, which test-set-quality keeps for withdrawal. Declining means no hand-over for that session but the check still runs. When the switch is off, the screen never shows and `betaConsentFor` answers none. Reason: the contract already expects it, a beta can start as soon as hosting is decided, and nothing changes for families at launch.
B. As A, but declining the beta consent also blocks the check during the beta. Reason: every beta session yields test bills, but testers who only want a check are turned away.
C. Leave beta consent out of this unit's build; add it when a beta is planned. Reason: less to build now, but US9.5 and document-intake's hand-over stay unusable until then.
X. Other (please specify)

[Answer]: A

## Q9. Recording which version of the notice and consent wording was shown

The founder or counsel still has to approve the privacy wording (FR1.12, AC1.3.4, OQ6), so the wording may change after launch.

A. (Recommended) Each consent record holds the version ID of the notice and of the consent wording that was shown, taken from the text catalogue. No personal data is added. Reason: if the wording changes, it is clear which families agreed to which text, at no cost.
B. Record no version. Reason: simpler, but a later wording change leaves no trace of what each family agreed to.
X. Other (please specify)

[Answer]: A

## Consolidated Summary Confirmation

- Q1 A: "Mine" needs no age question and no further declaration. Every other relationship asks whether the patient is under 18. Under 18 needs the parent-or-guardian declaration. 18 or over needs exactly one of three declarations: the patient agrees; the patient cannot decide and the user has authority; or "My [relationship] has passed away" with authority to act. Every path also confirms "I am authorised to share these documents". No proof is ever asked for.
- Q2 A: consent and declarations can be changed freely until the first file is accepted, and the gate closes whenever the latest answers are incomplete. After the first accepted file they are locked; the only way to withdraw is "Discard everything", which deletes everything.
- Q3 A: the idle clock restarts when report preparation ends, so the family always gets the full 25 minutes to the warning and 30 to the end. A failed `isPreparing` call does not end the session on that sweep and raises an alert. As a safety limit, a session ends anyway 2 hours after the last real tap or typing.
- Q4 A: activity is every state-changing family request, plus an explicit keep-alive that family-ui sends on a real tap, scroll or keypress (at most once every 60 seconds), plus "Keep going". The progress poll, the status read and requests family-ui makes on its own never count. The time the 25-minute warning was shown is recorded.
- Q5 A: all tabs of a browser are one session. Activity in any tab counts for all; a discard or end in one tab ends the session everywhere. "Start a new check" while a session is live first asks "This will delete your current check. Continue?" and, on yes, ends the old session as discarded before a new one starts.
- Q6 A: the storage-consent answer is accepted only once the full report is ready (asked of case-processing) and refused with `GATE_NOT_PASSED` before that. The latest answer counts until the session ends. No answer counts as no, and "Discard everything" always counts as no.
- Q7 A: on confirm, the session is marked ending and can no longer be opened, the job is cancelled and the cookie is cleared. The server waits up to 10 seconds for every owner to confirm: all confirmed shows "Your documents were deleted."; otherwise "Your documents can no longer be opened and are being deleted." while retries continue and an alert is raised. Either way the family returns to the start.
- Q8 A: beta consent is built now behind the beta switch, which stays off. When on, a separate beta screen follows screen 2 and upload stays blocked until the tester agrees or declines. Agreeing records a new random beta consent ID and the text version shown, which `betaConsentFor` answers for test-set-quality's withdrawal. Declining means no hand-over but the check still runs. When off, the screen never shows and `betaConsentFor` answers none.
- Q9 A: each consent record holds the version IDs of the notice and of the consent wording shown, taken from the text catalogue, with no personal data added.

Does this all look correct before I generate the artifact?

- Looks correct
- Request changes

[Answer]: Looks correct

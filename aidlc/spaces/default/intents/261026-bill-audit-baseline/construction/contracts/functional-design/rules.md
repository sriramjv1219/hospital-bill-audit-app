# Business Rules — contracts (U1)

These rules govern every shape and interface in `entities.md`. They apply to every unit that uses the contracts unit, and each provider unit's Functional Design must keep them. Most come straight from Contract Design; the rest come from the answers to Q1 to Q6.

## Sources

- Cross-cutting rules, time limits and retries, error code mapping and ownership rules: `inception/contract-design/contract-summary.md` (D-CD4 to D-CD10, D-CD13, D-CD16).
- Session-keyed entities and their owners: `inception/domain-design/components.md`, Entity Ownership.
- Review-point answers R-01 to R-05 and the unit boundaries: `inception/units-generation/unit-of-work.md`. U1 has no stories of its own (`inception/units-generation/unit-of-work-story-map.md`), so no acceptance criteria trace here.
- Requirements in `inception/requirements-analysis/requirements.md`: FR2.3, FR2.10, FR2.11, FR4.4, FR7.3, FR8.17, NFR6, NFR13, NFR19.
- Answers Q1 to Q6 in `functional-design-questions.md` in this folder.

## Rules (source of truth)

```yaml
rules:
  # ---------- BR1 Results and errors ----------
  - id: BR1.1
    statement: Every operation in C6 to C14 returns a Result. Nothing throws or rejects across a unit boundary.
    category: constraint
    appliesTo: every unit interface
    trigger: any cross-unit call
    logic: IF an operation completes THEN it returns Success with its value; IF it fails for any reason THEN it returns Failure with an ErrorInfo.
    violation: The type check fails the build; a boundary test that forces a fault and expects a Failure fails.
    source: D-CD5
  - id: BR1.2
    statement: A Failure's code is one of the codes in the error code registry.
    category: validation
    appliesTo: ErrorInfo.code
    trigger: a Failure is returned
    logic: IF the code is not in the registry THEN the build fails (closed type); new codes are added to the registry first.
    violation: Build fails.
    source: Contract Design, Error code mapping
  - id: BR1.3
    statement: A consumer that receives a code it does not handle treats it as INTERNAL.
    category: policy
    appliesTo: every consumer of a Result
    trigger: a Failure with a code the consumer has no branch for
    logic: IF the consumer has no handling for the code THEN it behaves as for INTERNAL (HTTP 500 at C1 and C2).
    violation: Contract test sends an unknown code and expects INTERNAL handling.
    source: Contract Design, Contract Ownership Rules
  - id: BR1.4
    statement: A reason never contains bill content and is at most 200 characters.
    category: constraint
    appliesTo: ErrorInfo.reason, every log line and error report
    trigger: a Failure is built or logged
    logic: IF a reason would include page content, line descriptions, patient identifiers, amounts, the session ID or a password THEN it is written without them.
    violation: A test feeds synthetic bill content through each failure path and fails if any of it appears in a reason, log or error report.
    source: FR2.3; Contract Design, cross-cutting rules
  - id: BR1.5
    statement: An unexpected fault inside a unit is returned as INTERNAL, not passed through.
    category: policy
    appliesTo: every unit interface
    trigger: an unexpected fault inside a unit
    logic: IF a fault is not one of the operation's named failures THEN the unit returns INTERNAL with a generic reason and logs the fault without bill content.
    violation: Fault-injection test expects INTERNAL.
    source: D-CD5
  - id: BR1.6
    statement: The user-facing message comes from the text catalogue, chosen by the error code; the reason is never shown to a user.
    category: policy
    appliesTo: C1 and C2 error responses
    trigger: a Failure reaches the route layer
    logic: IF a code has a browserCode THEN the response carries that code, its httpStatus and the catalogue text for its messageKey; the unit's reason stays in the server log.
    violation: A route test fails if a response body contains a unit's reason.
    source: Q4 A; NFR13; change note CN-2 in functional-spec.md section 11
  - id: BR1.7
    statement: Codes with no browserCode never reach a browser; the server handles them as the registry states.
    category: policy
    appliesTo: READ_FAILED, READ_TIMEOUT, READ_REJECTED, SERVICE_UNAVAILABLE, CANCELLED, STORE_FAILED
    trigger: such a code reaches the route layer
    logic: IF the code has no browserCode THEN the route layer follows its handling entry (for example a failed page shows in progress; CANCELLED makes the next request SESSION_INVALID).
    violation: Route test.
    source: Contract Design, Error code mapping
  - id: BR1.8
    statement: Retries happen only at outside edges and at the store and deletion calls the time-limit table names; nothing else retries.
    category: policy
    appliesTo: every unit
    trigger: a failed call
    logic: IF the call is not one of the listed edges THEN its Failure is returned to the caller without retry.
    violation: Design review against the time-limit table.
    source: D-CD5; Contract Design, Time limits and retries

  # ---------- BR2 Money and time ----------
  - id: BR2.1
    statement: Money crosses every boundary as a whole number of paise in INR, never as a decimal or a formatted string.
    category: constraint
    appliesTo: every Paise field
    trigger: any boundary crossing
    logic: IF a money value crosses a boundary THEN it is a whole-number Paise; IF a string or fraction is offered THEN VALIDATION_FAILED.
    violation: VALIDATION_FAILED.
    source: Contract Design, cross-cutting rules
  - id: BR2.2
    statement: A money field is negative only where the money field policy marks it signed.
    category: validation
    appliesTo: MoneyFieldPolicy
    trigger: a money value crosses a boundary
    logic: IF the field is non-negative AND the value is below zero THEN VALIDATION_FAILED.
    violation: VALIDATION_FAILED.
    source: Q2 A
  - id: BR2.3
    statement: A money value's magnitude is at most 100,000,000,000 paise (Rs 100 crore).
    category: validation
    appliesTo: every Paise field
    trigger: a money value crosses a boundary
    logic: IF the absolute value exceeds the bound THEN VALIDATION_FAILED.
    violation: VALIDATION_FAILED.
    source: Q2 A (bound chosen in this stage)
  - id: BR2.4
    statement: Discounts are stored as positive amounts and subtracted; a reversal or credit line keeps its negative net amount as printed.
    category: calculation
    appliesTo: BillLine.discount, BillTotals.discounts, BillLine.netAmount
    trigger: building a bill line or totals
    logic: IF a bill prints a discount THEN its positive amount is stored and subtracted; IF a line is a reversal THEN netAmount is negative.
    violation: Bill-model tests on synthetic bills with reversal lines.
    source: Q2 A
  - id: BR2.5
    statement: Any division or percentage of paise rounds to the nearest whole paise, halves away from zero, once at the end of the calculation.
    category: calculation
    appliesTo: every unit that computes with Paise
    trigger: a calculation that can produce a fraction of a paisa
    logic: IF a result is fractional THEN round half away from zero to a whole paisa.
    violation: Reproducibility test (same inputs and snapshot give the same findings).
    source: NFR6
  - id: BR2.6
    statement: Dates cross as ISO 8601 calendar dates; instants cross as ISO 8601 date-times in UTC and are converted to IST only for display.
    category: constraint
    appliesTo: CalendarDate, Instant
    trigger: any boundary crossing
    logic: IF a date or time crosses a boundary THEN it uses these forms; IF another form is offered THEN VALIDATION_FAILED.
    violation: VALIDATION_FAILED.
    source: Contract Design, cross-cutting rules; NFR13

  # ---------- BR3 Identifiers ----------
  - id: BR3.1
    statement: Each ID kind is its own type, and its text starts with the kind's prefix.
    category: validation
    appliesTo: Identifier
    trigger: an ID crosses a boundary
    logic: IF the prefix does not match the expected kind THEN VALIDATION_FAILED.
    violation: Type check at build time; VALIDATION_FAILED at the REST boundary.
    source: Q3 A; change note CN-3 in functional-spec.md section 11
  - id: BR3.2
    statement: Session IDs and every random ID kind carry at least 128 random bits from a cryptographically secure source.
    category: constraint
    appliesTo: IdentifierKind with formation random
    trigger: an ID is created
    logic: IF an ID is random-formed THEN it is generated with at least 128 secure random bits; never sequential, never derived from content or time.
    violation: Unit test on the ID generator.
    source: Q3 A; C6 SessionId
  - id: BR3.3
    statement: Every session-scoped lookup checks the record belongs to the caller's session and answers NOT_FOUND otherwise, never saying the record exists elsewhere.
    category: authorization
    appliesTo: every operation taking a session-scoped ID
    trigger: a lookup by ID
    logic: IF the record's session is not the caller's session THEN NOT_FOUND, exactly as for an ID that does not exist.
    violation: Cross-session test with two synthetic sessions.
    source: Q3 A; ADR-004
  - id: BR3.4
    statement: The session ID never appears in a URL, a log line or an error report.
    category: constraint
    appliesTo: SessionId
    trigger: always
    logic: IF the session ID would be written anywhere but the HttpOnly cookie and the session store THEN it is left out.
    violation: Log and URL scan test.
    source: US7.9 via C1; FR2.3
  - id: BR3.5
    statement: Named IDs (CheckId) and enum values in paths (letterType) are stable keys, not secrets, and grant nothing by themselves.
    category: policy
    appliesTo: CheckId, letterType
    trigger: always
    logic: IF a named key is used THEN the caller's session or staff role still decides access.
    violation: Route tests.
    source: Q3 A (scope of the answer)

  # ---------- BR4 Versioned shapes and contract changes ----------
  - id: BR4.1
    statement: Every stored or file shape carries schemaVersion, and a reader refuses a version it does not know.
    category: validation
    appliesTo: VersionedShape (consented record, RuleSnapshot, AccuracyRunResult)
    trigger: reading a stored or file shape
    logic: IF schemaVersion is not in the reader's known versions THEN SCHEMA_VERSION_UNKNOWN and nothing is read.
    violation: SCHEMA_VERSION_UNKNOWN.
    source: D-CD4
  - id: BR4.2
    statement: The accuracy result file is refused if it holds any field the schema does not list, at any depth.
    category: validation
    appliesTo: AccuracyRunResult
    trigger: import through C2 /accuracy-runs
    logic: IF any unlisted field is present THEN UNLISTED_FIELD and nothing is imported.
    violation: UNLISTED_FIELD.
    source: D-CD7; ADR-009
  - id: BR4.3
    statement: A writer never reuses a schemaVersion number for a different shape.
    category: constraint
    appliesTo: VersionedShape
    trigger: a shape changes
    logic: IF a stored or file shape changes THEN it gets a new schemaVersion.
    violation: Design review and a change note.
    source: D-CD4
  - id: BR4.4
    statement: Adding an optional field or an operation is free; removing or renaming a field, changing its meaning or adding a required input needs a change note naming every consumer.
    category: policy
    appliesTo: every contract in this unit
    trigger: a contract change
    logic: IF a change is breaking THEN a change note is added to contract-summary.md and every consumer changes in the same commit.
    violation: The type check fails the merge.
    source: D-CD4; Contract Ownership Rules

  # ---------- BR5 Session data deletion ----------
  - id: BR5.1
    statement: The session-keyed entity registry is the single source of truth for which data is keyed by session and which unit deletes it.
    category: policy
    appliesTo: SessionKeyedEntity
    trigger: a unit adds or removes a session-keyed entity
    logic: IF an entity carries a session ID THEN it is in the registry with its owner and children.
    violation: BR5.3 test fails.
    source: Q5 A; R-05
  - id: BR5.2
    statement: session-privacy's deletion list is derived from the registry, not kept by hand.
    category: policy
    appliesTo: session-privacy endSession
    trigger: endSession
    logic: The owners asked to delete are exactly the distinct owner units in the registry other than session-privacy; session-privacy deletes its own entries last.
    violation: BR5.3 test fails.
    source: Q5 A; R-05
  - id: BR5.3
    statement: A test fails if any owner's listSessionKeyedEntities differs from its registry entries, or if any registry owner has no wired implementation.
    category: constraint
    appliesTo: SessionDataOwner, SessionKeyedEntity
    trigger: every test run
    logic: IF an owner's declared list is not equal to its registry entries OR a registry owner is not wired THEN the test fails.
    violation: The merge is blocked.
    source: Q5 A; R-05
  - id: BR5.4
    statement: Deleting a session's data is idempotent.
    category: constraint
    appliesTo: SessionDataOwner.deleteSessionData
    trigger: a delete request, including a retry
    logic: IF the owner holds nothing for the session THEN it answers Success { deleted: true }.
    violation: Contract test calls delete twice and expects Success both times.
    source: Contract Design, Time limits and retries (5 retries)
  - id: BR5.5
    statement: An owner deletes each session-keyed entity together with all its children, and answers deleted only once nothing of the session remains in its stores, temporary folders or caches.
    category: constraint
    appliesTo: SessionDataOwner.deleteSessionData
    trigger: a delete request
    logic: IF any record of the session remains THEN the owner returns a Failure, not Success.
    violation: Contract test inspects the owner's stores after delete.
    source: ADR-002; FR2.3; FR2.10
  - id: BR5.6
    statement: A session stays ENDING until every owner has confirmed; each owner call has 10 s and up to 5 retries, and a final failure raises an alert.
    category: policy
    appliesTo: session-privacy endSession
    trigger: an owner fails to confirm
    logic: IF an owner has not confirmed after its retries THEN an alert is raised and the session stays ENDING; the idle sweep resumes it (BR5.10) until every owner confirms.
    violation: Fault-injection test.
    source: Contract Design, Time limits and retries; ADR-002
  - id: BR5.7
    statement: Any running job for the session is cancelled before owners are asked to delete.
    category: policy
    appliesTo: endSession
    trigger: endSession
    logic: The job is cancelled first so no processing step writes new session data after deletion starts. Request-driven writes are stopped by BR5.9.
    violation: Concurrency test: end a session mid-job and check no data appears afterwards.
    source: D-CD13; components.md, Session end
  - id: BR5.8
    statement: Every owner named in the registry has a wired implementation in every build, including the walking skeleton; an owner unit not yet built is wired as an empty owner that holds nothing.
    category: constraint
    appliesTo: StandIn, SessionDataOwner
    trigger: application start-up
    logic: IF a registry owner has no wired implementation THEN start-up fails.
    violation: Start-up fails; BR5.3 test fails.
    source: Q5 A (follows from deriving the list from the registry)
  - id: BR5.9
    statement: Once deletion of a session has started in an owner, that owner refuses every write for the session, and its deletion takes effect only after every write that was already under way has finished.
    category: constraint
    appliesTo: SessionDataOwner, every session-scoped write operation (for example appendChunk, setMark, rateFinding)
    trigger: deleteSessionData, and every later write for the same session
    logic: deleteSessionData first records a ClosedSessionMarker; each write checks the marker and writes as one atomic step against the owner's store, so a write either commits before the marker or is refused; the owner then waits for writes that passed the check to commit, deletes, and only then answers deleted. A refused write returns SESSION_INVALID. The marker holds only the session ID and is removed after 24 hours.
    violation: Concurrency test with a synthetic bill: an upload chunk in flight while endSession runs; afterwards no original, chunk or temporary copy remains, and the late chunk got SESSION_INVALID.
    source: FR2.3; ADR-002 (completes BR5.5 and BR5.7)
  - id: BR5.10
    statement: An interrupted endSession resumes from its recorded progress and never repeats a finished step; the idle sweep resumes every ENDING session, whatever its reason.
    category: policy
    appliesTo: session-privacy endSession and the session-idle-sweep job
    trigger: each idle-sweep run; an owner failing after its retries; a worker restart mid-endSession
    logic: endSession records EndingProgress after each step. Each sweep run selects (a) ACTIVE sessions idle 30 minutes or more that are not preparing a report, and ends them with reason idle, and (b) every ENDING session, and continues it from its progress. IF consentedRecordStep is stored, dropped or not-needed THEN the consented record is not stored again; owners already in ownersConfirmed are not asked again.
    violation: Fault-injection test: an owner fails its first delete; after one sweep run the session is ENDED and exactly one consented record exists (or none, for discarded).
    source: D-CD13; ADR-002; R-02; change note CN-4 in functional-spec.md section 11

  # ---------- BR6 Scheduled jobs ----------
  - id: BR6.1
    statement: A scheduled job states a fixed interval between 60 and 86,400 seconds, and job names are unique.
    category: validation
    appliesTo: ScheduledJob
    trigger: registerScheduledJob
    logic: IF the interval is outside the range OR the name is already registered THEN VALIDATION_FAILED.
    violation: VALIDATION_FAILED.
    source: Q6 A; D-CD9; change note CN-1 in functional-spec.md section 11
  - id: BR6.2
    statement: A run never starts while the previous run of the same job is still going.
    category: constraint
    appliesTo: the worker that runs ScheduledJob
    trigger: a run is due
    logic: IF the previous run of this job has not finished THEN the due run is skipped and the next interval picks up the work.
    violation: Concurrency test with a slow job.
    source: Q6 A
  - id: BR6.3
    statement: A missed or skipped run is caught up by the next run; a job processes everything due, not only what arrived since the last run.
    category: policy
    appliesTo: ScheduledJob.run
    trigger: each run
    logic: The job selects all work that is due at run time (for example every session idle 30 minutes or more).
    violation: Test skips a run and checks the next one processes both.
    source: Q6 A; D-CD13
  - id: BR6.4
    statement: A failed run raises an alert; a missed idle-sweep run also raises an alert, and no session is kept past 31 minutes idle.
    category: policy
    appliesTo: ScheduledJob
    trigger: a run returns Failure or does not happen on time
    logic: IF a run fails or is missed THEN an alert is raised through the alerting service.
    violation: Fault-injection test.
    source: Contract Design, Time limits and retries (idle sweep)

  # ---------- BR7 Beta hand-over ----------
  - id: BR7.1
    statement: A beta original is handed over only when the closed beta is switched on and the session has beta consent.
    category: authorization
    appliesTo: BetaHandoverSink
    trigger: document-intake releases an original
    logic: IF the beta is on AND beta consent is recorded THEN hand the original to the sink before deleting; otherwise do not call the sink.
    violation: Test with beta off and beta on.
    source: FR2.11; ADR-014; D-CD10
  - id: BR7.2
    statement: The original is deleted whatever the hand-over's outcome.
    category: policy
    appliesTo: document-intake releaseOriginal
    trigger: hand-over Success or Failure
    logic: IF the hand-over fails after 30 s and 3 retries THEN an alert is raised and the original is deleted anyway.
    violation: Fault-injection test.
    source: R-03; FR2.3
  - id: BR7.3
    statement: After launch no sink is wired, and a test proves no upload path keeps an original.
    category: constraint
    appliesTo: BetaHandoverSink
    trigger: launch configuration
    logic: IF the build is the launch configuration THEN no BetaHandoverSink is wired.
    violation: Launch-configuration test.
    source: FR2.11

  # ---------- BR8 Rule snapshots ----------
  - id: BR8.1
    statement: Every operation that depends on rules takes a RuleSnapshot and records its ruleLibraryVersion and referenceDataVersions.
    category: policy
    appliesTo: C10 buildBillModel and runChecks, C11 buildFindings and buildReport
    trigger: a rule-dependent operation
    logic: The operation uses only the snapshot it was given and records both versions on its output.
    violation: Report test shows both versions.
    source: FR8.17; R-01
  - id: BR8.2
    statement: A published snapshot is immutable; the same ruleLibraryVersion always has the same content.
    category: constraint
    appliesTo: RuleSnapshot
    trigger: publishing a library version
    logic: IF a version has been published THEN its content never changes; a change publishes a new version.
    violation: Reproducibility test.
    source: NFR6

  # ---------- BR9 Bill-reader adapter ----------
  - id: BR9.1
    statement: The adapter never writes page content, values or images to logs, error reports or temporary files.
    category: constraint
    appliesTo: BillReaderAdapter
    trigger: always
    logic: IF the adapter logs THEN only page number, timing and the error code.
    violation: Log scan test on synthetic bills.
    source: C3 rules; FR2.3
  - id: BR9.2
    statement: Each attempt has 120 s; a failed page is retried at most 3 times with backoff 2 s, 4 s, 8 s and jitter, all within 6 minutes; then it is READ_FAILED and the job carries on.
    category: policy
    appliesTo: BillReaderAdapter, case-processing read step
    trigger: a page read fails
    logic: IF retries are exhausted THEN the page is marked READ_FAILED and the other pages continue.
    violation: Fault-injection test with the recorded-output adapter.
    source: D-CD6; D-CD15
  - id: BR9.3
    statement: The adapter returns values as printed; parsing amounts and dates into Paise and CalendarDate happens in bill-analysis.
    category: constraint
    appliesTo: ReadValue.text
    trigger: always
    logic: The adapter never converts lakh and crore grouping or dates.
    violation: Adapter contract test.
    source: C3 rules
  - id: BR9.4
    statement: Only reading services that have passed the data-processor check, under a no-training term, may be wired behind the adapter; tests and the skeleton use the recorded-output adapter only.
    category: policy
    appliesTo: BillReaderAdapter
    trigger: wiring an adapter
    logic: IF a service has not passed the check THEN it is not wired.
    violation: Configuration review.
    source: NFR19; ADR-005

  # ---------- BR10 Walking-skeleton stand-ins ----------
  - id: BR10.1
    statement: Each stand-in provides every operation of its unit's interface. An operation the skeleton implements behaves as functional-spec.md section 7 states; every other operation returns Failure NOT_IMPLEMENTED.
    category: constraint
    appliesTo: StandIn
    trigger: every test run
    logic: Two kinds of contract test exist. Shape tests (every operation returns a Result of the declared shape, uses only registry codes, never throws) run against stand-ins and real units alike. Behaviour tests run only for operations the implementation provides; a stand-in's NOT_IMPLEMENTED operations are checked to return exactly that code. When the real unit replaces the stand-in, all its behaviour tests run.
    violation: Contract tests fail.
    source: Q1 A; bolt-plan 1b
  - id: BR10.2
    statement: document-intake's stand-in deletes each original once it has been read, including when reading fails, and at session end; no copy stays in temporary folders, logs or error reports.
    category: constraint
    appliesTo: document-intake stand-in
    trigger: read step finished (success or failure); endSession
    logic: IF a file's page has been read or has failed THEN releaseOriginal deletes it; IF the session ends THEN every remaining original is deleted.
    violation: End-to-end and unit tests on a synthetic bill, one of them forced to fail reading.
    source: FR2.3; Q1 A; bolt-plan 1c
  - id: BR10.3
    statement: Stand-ins use synthetic bills and the recorded-output adapter only, and never log bill content.
    category: constraint
    appliesTo: StandIn
    trigger: always
    logic: No stand-in calls a real reading service or reads a real bill.
    violation: Configuration test; log scan.
    source: team.md Testing Posture; BR9.4
  - id: BR10.4
    statement: The stub report says plainly that it is test output and carries no findings.
    category: policy
    appliesTo: findings-report stand-in
    trigger: buildReport
    logic: The stub report's summary states it is a test report from the stand-in and lists every check as not run.
    violation: End-to-end test checks the label.
    source: Q1 A; the scope rule that no report wording encourages withholding payment applies to the stub too
  - id: BR10.5
    statement: The family-ui stand-in keeps the C1 route rules: per-request rendering with Cache-Control no-store, the Origin check on every state-changing route, gates enforced on the server, and no session or case ID in any URL.
    category: constraint
    appliesTo: family-ui stand-in
    trigger: every request
    logic: IF a state-changing request's Origin is not our site THEN ORIGIN_REJECTED; every response with bill data is no-store.
    violation: Route tests.
    source: FR2.10; D-CD8; ADR-004
  - id: BR10.6
    statement: NOT_IMPLEMENTED is returned only by stand-ins; no real unit may return it, and no stand-in may be wired in the launch configuration.
    category: constraint
    appliesTo: StandIn, every real unit
    trigger: every test run; launch configuration
    logic: IF a real unit's code path can return NOT_IMPLEMENTED OR the launch configuration wires a stand-in THEN the build fails.
    violation: Launch-configuration test.
    source: Q1 A; change note CN-5 in functional-spec.md section 11
```

## Rules Summary

| Group | Rules | What they protect |
|---|---|---|
| BR1 Results and errors | BR1.1 to BR1.8 | No throwing across boundaries; a closed code registry; unknown codes as INTERNAL; reasons never shown and never with bill content; user text from the catalogue (Q4) |
| BR2 Money and time | BR2.1 to BR2.6 | Whole paise, signed only where allowed (Q2), a magnitude bound, one rounding rule, UTC instants with IST display |
| BR3 Identifiers | BR3.1 to BR3.5 | Distinct ID types, 128-bit random IDs, same-session lookups, no session ID in URLs or logs (Q3) |
| BR4 Versioning | BR4.1 to BR4.4 | Unknown versions and unlisted fields refused; breaking changes need a note |
| BR5 Session deletion | BR5.1 to BR5.10 | One registry, a derived deletion list and a failing test when they drift (Q5); idempotent, complete, confirmed deletion; late writes refused; resumable endSession |
| BR6 Scheduled jobs | BR6.1 to BR6.4 | Fixed intervals, no overlapping runs, catch-up, alerts (Q6) |
| BR7 Beta hand-over | BR7.1 to BR7.3 | Hand-over only in beta with consent; original deleted anyway; nothing wired after launch |
| BR8 Rule snapshots | BR8.1 to BR8.2 | Pinned, recorded, immutable rule versions |
| BR9 Bill-reader adapter | BR9.1 to BR9.4 | No content in logs, bounded retries, values as printed, approved services only |
| BR10 Stand-ins | BR10.1 to BR10.6 | Every operation present; shape tests for all, behaviour tests for what is implemented; real deletion of originals from day one (Q1); stand-ins never reach launch |

## Assumptions & Open Questions

- BR2.5 (rounding half away from zero, once at the end) is chosen here so every unit computes the same way; bill-analysis and findings-report apply it. [assumption]
- BR6.4's alerting service is chosen with hosting (OQ2); until then, alerts in the skeleton are written to the server log without bill content.

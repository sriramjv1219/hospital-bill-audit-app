# Functional Design Questions — contracts (U1)

The contracts unit holds the shared types and interfaces that cross unit boundaries (C3, C5, C6 and the C7 to C14 interface shapes in `inception/contract-design/contract-summary.md`). It has no user stories of its own (`unit-of-work-story-map.md`). It is also the unit Bolt 1, the walking skeleton, is built with: the real interfaces plus thin stand-ins for the six other units on the skeleton path (`inception/delivery-planning/bolt-plan.md`, slices 1b and 1c).

Most of what this unit needs is already settled by Contract Design. Only the gaps below are asked.

## Already settled (not asked again)

- Every unit operation returns a typed `Result`: success with a value, or a named error code with a plain reason. Nothing throws across a unit boundary (D-CD5).
- Money crosses every boundary as integer paise in INR; dates as ISO 8601 calendar dates; times are shown in IST (Contract Design cross-cutting rules, NFR13).
- Every stored or file shape carries `schemaVersion`, and a reader refuses a version it does not know (D-CD4).
- A consumer treats any error code it does not know as `INTERNAL` (Contract Ownership Rules).
- No `reason`, log line or error report contains page content, line descriptions, patient identifiers or amounts (FR2.3).
- `SessionDataOwner`, `ScheduledJob` and `BetaHandoverSink` are interfaces in this unit (R-05, D-CD9, D-CD10).
- In-process contracts change in the same commit as every consumer, enforced by the type check (D-CD4).

Applied directly as design decisions (one sensible resolution each, listed in the artifacts):
- Deleting a session's data is idempotent: an owner asked to delete a session it holds nothing for answers "deleted", so the 5 retries in Contract Design are safe.
- Instants (for example `ranAt`, `createdAt`) cross boundaries as ISO 8601 date-times in UTC; conversion to IST happens only for display.
- `void` results carry no value; a success with nothing to return is still a `Result`.

## Q1. What the stand-ins in the walking skeleton do

Bolt 1 builds the contracts unit together with stand-ins for session-privacy, document-intake, bill-analysis, case-processing, findings-report and family-ui, so a synthetic bill can go from upload to a stub report end to end. Should this unit's functional design also specify how each stand-in behaves, or only the shared types?

A. (Recommended) Specify both: the shared types, plus a short behaviour spec per stand-in (what it returns, what it stores, and that document-intake's stand-in really deletes originals once read, including when reading fails). Reason: Bolt 1 is this unit's build, and the stand-ins are what the end-to-end test exercises, so they need a written spec to be tested against.
B. Shared types only; each stand-in is designed informally during Code Generation.
C. Shared types here; each stand-in is specified later in its own unit's Functional Design.
X. Other (please specify)

[Answer]: A

## Q2. Negative amounts in paise

Indian hospital bills often carry reversal or credit lines (for example a cancelled test shown as a minus amount) and discounts. The contracts say money is integer paise but not whether it can be negative.

A. (Recommended) Paise is a signed whole number. Each field says whether it may be negative: a line's net amount and totals may be negative (reversals, credits); unit rate, quantity and gross amount may not; discounts are stored as positive amounts that are subtracted. Reason: keeps reversal lines as printed while blocking nonsense values at the boundary.
B. Paise is never negative; a reversal line carries a separate "is credit" flag.
C. Paise is never negative; reversal lines are folded into the line they reverse when the bill model is built.
X. Other (please specify)

[Answer]: A

## Q3. Identifiers

The contracts fix only `SessionId` (opaque and unguessable). Other IDs such as file, line and finding IDs appear in REST paths (for example `/api/lines/{lineId}`), always behind the session cookie.

A. (Recommended) Every ID is its own distinct type, so a line ID can never be passed where a finding ID is expected. The session ID and every ID that appears in a URL path are random and unguessable (at least 128 bits). Every lookup also checks the ID belongs to the caller's session. Reason: the type check catches mix-ups for free, and unguessable IDs plus the session check give two layers against one family reaching another's data.
B. Distinct types; only the session ID is random; other IDs are sequential within a session, relying on the session check alone.
C. Plain strings for every ID; only the session ID is random.
X. Other (please specify)

[Answer]: A

## Q4. Error text and localisation

Contract Design says browser responses carry a `message` that is the plain reason, safe to show. NFR13 says user-facing text is kept separate from code so Hindi and regional languages can be added later.

A. (Recommended) An error carries its `code` and a short developer-facing `reason` for logs (never shown as is, never with bill content). The route layer turns the `code` into the user-facing `message` from the text catalogue. Reason: meets NFR13 and keeps wording reviewable by the wording guard in one place.
B. The `reason` written by the unit is shown to the user as the `message`.
C. The error carries a message key and parameters instead of a reason, and every unit picks its own key.
X. Other (please specify)

[Answer]: A

## Q5. How the "delete session data" list is kept complete

Review point R-05 asks for a test that fails if any data keyed by session belongs to a unit not on session-privacy's deletion list. The test needs a source of truth for which entities are keyed by session.

A. (Recommended) The contracts unit holds one registry naming every session-keyed entity and its owning unit (taken from the Entity Ownership table: 11 entities that carry a session ID, across document-intake, bill-analysis, case-processing, findings-report and feedback-insights, besides session-privacy's own three). The test checks that each owner's `listSessionKeyedEntities` matches the registry and that every owner is on the deletion list. Adding a session-keyed entity means adding it to the registry, or the test fails. Reason: one place to look, and it works before any store is chosen.
B. Each owner self-declares through `listSessionKeyedEntities` only; the test checks that every implementing owner is on the deletion list.
C. The test scans the store schemas at test time (only possible once stores are chosen with hosting).
X. Other (please specify)

[Answer]: A

## Q6. How a scheduled job states its schedule

`ScheduledJob` carries a `schedule` string, for example "daily". The idle sweep runs every 60 seconds and the 3-month deletion runs daily. The scheduler is chosen with hosting (OQ2).

A. (Recommended) The schedule is a fixed interval in seconds (60 for the idle sweep, 86,400 for the daily deletion). A run never starts while the previous run of the same job is still going, and a run that is missed is picked up by the next one. Reason: works with any scheduler and keeps the overlap rule explicit.
B. A cron expression, translated to whatever scheduler hosting brings.
C. A named cadence from a fixed list (every-minute, hourly, daily).
X. Other (please specify)

[Answer]: A

## Consolidated Summary Confirmation

Answers to be used for the contracts functional design:

- Q1, stand-ins: the design covers the shared types and a short behaviour spec for each walking-skeleton stand-in, including document-intake's stand-in deleting originals for real once read, also when reading fails (A).
- Q2, negative amounts: paise is a signed whole number; each field states whether it may be negative. A line's net amount and totals may be negative; unit rate, quantity and gross amount may not; discounts are positive amounts that are subtracted (A).
- Q3, identifiers: every ID is its own distinct type; the session ID and every ID that appears in a URL path are random and unguessable (at least 128 bits); every lookup also checks the ID belongs to the caller's session (A).
- Q4, error text: an error carries a code and a developer-facing reason for logs only; the route layer turns the code into the user-facing message from the text catalogue (A).
- Q5, deletion list: the contracts unit holds one registry of every session-keyed entity and its owner; the test checks each owner's declared list against it and that every owner is on the deletion list (A).
- Q6, schedules: a scheduled job states a fixed interval in seconds; a run never overlaps the previous run of the same job; a missed run is picked up by the next one (A).
- Applied directly: deleting a session's data is idempotent; instants cross boundaries as ISO 8601 date-times in UTC and are shown in IST; a success with nothing to return is still a `Result`.

Does this all look correct before I generate the artifact?

- Looks correct
- Request changes

[Answer]: Looks correct

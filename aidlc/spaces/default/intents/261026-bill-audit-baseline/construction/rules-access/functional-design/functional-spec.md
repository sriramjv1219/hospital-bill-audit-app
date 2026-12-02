# Functional Specification — rules-access (U9)

This is the behavioural specification of rules-access: the ordered steps each operation of its interface (C13) follows, and the state machines of a change, a check's state, a staff account and a staff session. It is the source of truth for workflows and state transitions. `entities.md` is the source of truth for data shape and `rules.md` for decisions (BR1 to BR13); the entity diagram and the rules summary near the end are derived views.

The unit has two parts: the **rule library** (sections 2 to 8) and **internal access** (sections 9 to 12).

## Sources

- Unit definition, boundaries and responsibilities: `inception/units-generation/unit-of-work.md`, U9. Its four stories and their order: `inception/units-generation/unit-of-work-story-map.md` and `inception/user-stories/stories.md` (US8.4, US10.2, US8.1, US8.2), plus the state side of US8.3, US8.5, US10.1 and US4.13.
- Behaviour of RuleLibrary and InternalAccess and the interaction "a check, from upload to report": `inception/domain-design/components.md`; ADR-006, ADR-010, ADR-012; D-US4, D-US18.
- Interface C13, the staff API C2, the sign-in contract C4, `RuleSnapshot` (C6), the time-limit table and the error codes: `inception/contract-design/contract-summary.md`.
- Requirements FR8.16, FR14.1 to FR14.6, FR15.1, FR15.2, NFR6, NFR7, NFR15: `inception/requirements-analysis/requirements.md`.
- What bill-analysis reads from a snapshot: `construction/bill-analysis/functional-design/functional-spec.md` section 16.
- Build order of this unit's slices: `inception/delivery-planning/bolt-plan.md`.
- Answers Q1 to Q8 in `functional-design-questions.md` in this folder.

## 1. Scope and boundaries

rules-access calls no other unit. It stores and serves data; it never runs a check, never words a finding, and never verifies a promotion (test-set-quality does that and passes the record ID). Its callers and what each uses (C13):

| Caller | Operations | When |
|---|---|---|
| case-processing (U5) | `pinSnapshot`, `snapshotAt` | Once at the start of a run, then to re-read the same version for a re-run |
| findings-report (U6) | `grievanceTimelines` | Building the escalation ladder, at the version the run pinned |
| test-set-quality (U10) | `setCheckLive`, `requireRole`, `logAccess`, `snapshotAt` | Promotion; every test-set route; reading rule versions for a run |
| internal-ui (U11) | `signIn`, `signOut`, `proposeChange`, `approveChange`, `withdrawChange`, list operations, account operations, `exportSnapshotFile` | The internal screens through the C2 routes |
| accuracy-runner (U12) | `loadSnapshotFile` | Reading the exported snapshot on the offline machine |
| builder (set-up) | the first-account command and the launch import | Before launch |

What it does not do: it does not own check logic (bill-analysis does), does not decide who is on the test set, does not hold any session data, and is not a session-data owner (BR13.1).

Two things are fixed by earlier stages and only applied here: the route list and roles of C2, and the label shape of a snapshot, which uses only letters, digits, dots and hyphens (`14.2026-04-01`).

## 2. Workflow W1: pinning and rebuilding a snapshot (`pinSnapshot`, `snapshotAt`, `grievanceTimelines`)

`pinSnapshot` (no session needed; case-processing calls it once per run):

1. Read the highest library version number. If there is none, return `NOT_FOUND` (BR5.5). Pinning never writes: stored shadow rows and retirements come from the declaration sync, which is an ordinary change by a staff member (BR4.2, BR4.3).
2. Take today as the IST calendar day of this instant. The label is `<number>.<yyyy-mm-dd>` (BR5.2).
3. Build the snapshot with `snapshotAt(label)` below, and return it.

`snapshotAt(label)`:

1. Parse the label: a number and a day. If it does not parse, return `VALIDATION_FAILED`.
2. Find version `number`. If it does not exist, or the day is before its publication day (IST), or after the publication day of version `number + 1` when that exists, return `NOT_FOUND` (BR5.3).
3. For each item (check, reference item, catalogue entry, the labelling settings): among its revisions published in versions up to `number`, take those whose `effectiveFrom` is on or before the day; the one with the latest `effectiveFrom` is in force, and the higher revision number wins a tie; if it is ended, leave the item out (BR1.6).
4. Read stored rows only. The live check declarations are not read, so a release that changes them never changes an old label (BR5.3). If no labelling settings revision is in force, return `NOT_FOUND` (BR5.4).
5. Group the in-force items into the shapes bill-analysis reads, by the stored-to-published mapping in `entities.md`: `referenceItems` (analysis settings, NPPA ceilings, device caps, GST rates, IRDAI Lists II to IV, item profile restrictions, typical consumable quantities, grievance timelines), `catalogue` (entries, abbreviations, keyword rules) and `labellingSettings`, with `schemaVersion` 1 on the snapshot and on both parts, and the 21 categories from the shared vocabulary (BR5.4).
6. Set `referenceDataVersions`, keyed by the snapshot list names (the three IRDAI lists share `irdai-lists`), to the library version number at which each list last changed, up to `number`. Serialise with sorted keys and arrays in key order (BR5.9).
7. Return the snapshot. The same label always gives the same content (BR5.3).

`grievanceTimelines(label)`: build `snapshotAt(label)` and return its grievance-timeline list. An unknown label is `NOT_FOUND` (BR5.10).

A change approved while a run is in progress changes nothing for that run, which keeps its label (BR5.7). The next run after an approval pins a label that includes the change, with no deployment (BR5.8).

## 3. Workflow W2: proposing a change (`proposeChange`)

Input: the staff ID, the edits, the reason and the source (C13, with the change note in section 14).

1. Check the caller: an active staff member with the role for every edit's target (BR10.3). Otherwise `ROLE_DENIED` (or `NOT_SIGNED_IN` with no session at the route).
2. Check the shape: 1 to 50,000 edits; one edit per target; reason 1 to 1,000 characters; source 1 to 500 (BR2.1, BR2.2, BR2.4, BR6.5). Otherwise `MISSING_PROVENANCE` or `VALIDATION_FAILED`.
3. Check each edit (BR2.3): the target exists, or an add is for a new key; `beforeRevision` is the item's highest revision number; the new value is valid, with all four supplied provenance fields (BR1.1 to BR1.3), the list's shape (BR1.8) or the catalogue entry's (BR1.7), a declared threshold or analysis setting within its range (BR4.4), and no move to live (BR4.1); then check on a copy that the library after the change still produces a snapshot the shared reading shapes parse (BR5.11).
4. If any edit fails, refuse the whole change and list up to 100 failing edits by position and reason. Save nothing.
5. Store the change as `proposed` with the proposer and the time. Return its ID. Reports are unaffected (BR2.1).

## 4. Workflow W3: approving a change (`approveChange`) and the change's life

Input: the staff ID and the change ID, with a reason when the approver is the proposer.

1. Check the role (ops or domain admin, BR3.1). Load the change; if it is not `proposed`, return `NOT_APPROVED` (change already closed, BR2.7).
2. Check who, what, why and source are all present (BR3.4). Otherwise `MISSING_PROVENANCE`.
3. If the approver is the proposer, require a reason of 1 to 300 characters and mark the change a self-approval (BR3.3).
4. Apply the changes in a fixed order, one approval at a time (BR3.6). For each edit, compare `beforeRevision` with the item's highest revision now; if any differs, mark the change `stale` (closed reason item-changed-since). Then re-run the checks of BR1, BR4 and BR5.11 on the edits as they now stand; if any fails (a check retired since, an owner deactivated since), mark the change `stale` (closed reason invalid-since). In both cases apply nothing and return `NOT_APPROVED` (BR3.2).
5. In one step: store every new revision with the next library version number; store the library version with the change's ID and the time; mark the change `approved` with the approver, the time and the version (BR3.5, BR2.5).
6. Return the label of the new version for today. The next pinned snapshot includes the change.

`withdrawChange` (BR2.6): the proposer or an ops user sets a `proposed` change to `withdrawn`.

### State machine: a change

| From | Event | To | Rule |
|---|---|---|---|
| (none) | proposed | proposed | BR2.1 |
| proposed | approved, items unchanged | approved | BR3.5 |
| proposed | approved, an item changed since or an edit no longer valid | stale | BR3.2 |
| proposed | withdrawn by the proposer or ops | withdrawn | BR2.6 |
| approved, stale, withdrawn | any write | (refused) | BR2.7 |

## 5. Workflow W4: switching a check to shadow or off (`switch now`)

This is the C2 route `PUT /rules/checks/{checkId}/state` with the "switch now" action (Q6 A, BR4.6).

1. Check the caller holds ops, the check is declared and not retired, and the new state is shadow or off. A request for live is refused and the caller is sent to the promotion flow (BR4.1, AC8.5.2).
2. Take the typed reason (1 to 300 characters). Without one, `VALIDATION_FAILED`.
3. Propose a change of kind state-switch with one edit: replace the check's row with the new state and no promotion record (BR4.5). Every check has a stored row (BR4.2). The provenance fields are filled by BR1.10: source 'state switch by <display name>', effectiveFrom today (IST), owner and review date inherited from the previous revision, why and the self-approval reason both the typed reason.
4. Approve it at once under W3 as a self-approval carrying the reason (BR3.3).
5. Return the new library version (the route answers 200 with it, because the change is approved in the same action; CN-14). The next report follows the new state (AC8.5.1).

If step 3 or 4 fails, nothing is switched. A proposal made without "switch now" waits for approval under W3 like any other change.

### State machine: a check's state

| From | To | Through | Rule |
|---|---|---|---|
| (new, declared, no row) | shadow | the declaration sync, an ordinary change by a staff member | BR4.2 |
| shadow | off | ordinary change or switch now | BR4.5 |
| off | shadow | ordinary change or switch now | BR4.5 |
| shadow | live | the promotion route only | BR4.7 |
| live | shadow, off | ordinary change or switch now | BR4.5 |
| any | retired | the check leaves the declarations | BR4.3 |
| (new, declared) | live | refused | BR4.1 |

## 6. Workflow W5: setting a check live (`setCheckLive`)

Called only by test-set-quality's promotion (ADR-006). It carries the staff ID of the ops user who promoted and the promotion record ID.

1. Check the caller holds ops, the check is declared, not retired and not already live, and a promotion record ID is present. Otherwise `PROMOTION_REQUIRED` (shown to a browser as `PROMOTION_GATE_FAILED`) or `ROLE_DENIED` (BR4.7, AC10.1.5).
2. Record a change of kind promotion with its provenance filled by BR1.10 (source 'promotion <ID>', why 'promoted after a recorded pass (<ID>)', owner and review date inherited, effectiveFrom today); one edit sets the state to live with the promotion record ID on the new revision. The ID must have the promotion ID shape (BR4.7).
3. Approve it as a self-approval by the same ops user, with the promotion as the reason (BR3.3), and publish one version (BR3.5).
4. Return success. rules-access does not call test-set-quality to check the record (ADR-006); the record exists because test-set-quality made it just before.

## 7. Workflow W6: importing a data file and the launch load

The C2 route for reference items and a new route for catalogue entries accept a file (Q2 A).

1. Check the caller holds domain admin (BR10.3).
2. Read the file under its schema: a known `schemaVersion`, no unlisted field, 1 to 50,000 items, no repeated target (BR6.4, BR6.5). Otherwise `SCHEMA_VERSION_UNKNOWN`, `UNLISTED_FIELD` or `VALIDATION_FAILED`.
3. Fill `source` and `owner` from the file's defaults where an item has none; never fill dates (BR6.3).
4. Check every item as in W2 step 3. If any fail, refuse the whole file with the list of bad items (up to 100) and propose nothing (BR6.2).
5. Turn the items into the edits of one change set of kind import and propose it under W2 with the reason and source the importer gives (BR6.1).
6. Drop the file's bytes (BR6.7). The change is approved under W3.

The launch load (BR6.6) is the first import or imports and ordinary changes: the reference lists and the catalogue come in by import; the labelling settings, with the ADR-010 category list and no threshold, are an ordinary change by a domain admin; the check rows come from the declaration sync (BR4.2), which the same approval of the first change runs. The builder is the importer and approves as a self-approval. A check becomes live only through promotion.

## 8. Workflow W7: the snapshot file for the offline runner

`exportSnapshotFile` (ops only):

1. Pin a snapshot as in W1.
2. Write a file with `schemaVersion`, the SHA-256 of the snapshot body and the snapshot (BR5.9).
3. Log an `export` entry first; if the entry cannot be written, refuse (BR11.2).

`loadSnapshotFile` (used by accuracy-runner): refuse an unknown `schemaVersion` with `SCHEMA_VERSION_UNKNOWN`, an unlisted field with `UNLISTED_FIELD`, a checksum that does not match with `VALIDATION_FAILED`; otherwise return the snapshot. The file holds no bill data and no staff data.

## 9. Workflow W8: signing in, signing out and checking a role

Sign-in follows C4 and C2 `/auth/*`. The provider is outside this unit.

1. `/auth/sign-in` sends the browser to the provider. `/auth/callback` verifies the provider's response and calls `signIn` with the verified identity.
2. `signIn` refuses with `NOT_SIGNED_IN` (and logs `sign-in-refused`) when the identity is not marked as meeting the strong sign-in definition, matches no account, or matches a deactivated account (BR9.1, AC10.2.4).
3. Otherwise write the `sign-in` entry first (refusing if it cannot be written), then create a staff session (a random token of at least 128 bits whose hash is stored, a separate non-secret session record ID, expiry set in NFR Requirements), and return the staff ID and roles. If creating the session fails, log `sign-in-refused` and return `INTERNAL`. The callback sets the `hbc_staff` cookie.
4. Every later internal request resolves its cookie to a session and an active account, or is refused with `NOT_SIGNED_IN` (AC10.2.1, BR9.8).
5. `requireRole(staffId, role)` returns success only for an active account holding the role, otherwise `ROLE_DENIED` (BR10.1). For test-set data the combined `authorize` operation does the role check and writes the access-log entry in one call, before it returns and before any data is read.
6. A denied attempt on test-set data is written by `authorize` as a `role-denied` entry with outcome denied (BR11.3).
7. `/auth/sign-out` ends the session and logs `sign-out` (BR9.2).

Role matrix (from C2, applied by BR10):

| Action | Roles |
|---|---|
| Switch a check to shadow or off; promotion route | ops |
| Propose reference items, catalogue entries, labelling settings; import files | domain admin |
| Approve any change | ops, domain admin |
| List checks, items, changes, overdue items | ops, domain admin |
| Export the snapshot file; read the access log; manage accounts | ops |
| Open support material | support, ops, domain admin |
| Open test-set data | the roles the routes of test-set-quality name; support never |

### State machine: a staff session

| From | Event | To |
|---|---|---|
| (none) | verified identity matches an active account | active |
| active | sign-out, expiry or account deactivated | ended |
| ended | any request | refused with NOT_SIGNED_IN |

## 10. Workflow W9: staff accounts

1. The first ops account is made once by the set-up command, run by the builder on a machine that can reach the store, in one atomic step that creates it only when no account exists (BR9.3). It is not reachable from the web. If the ops identity is lost, the same command's recovery mode replaces the identity subject of an ops account and writes a `subject-replaced` entry (BR9.9).
2. After that, only an ops user can add an account, change roles, deactivate or reactivate an account (BR9.4). Each needs a display name, an identity subject nobody else uses and at least one role of ops, domain admin or support (BR9.5).
3. Each action writes its log entry first (`account-added`, `roles-changed`, `account-deactivated`, `account-activated`); if the entry cannot be written the action is refused (BR11.2).
4. Deactivation ends the account's sessions and keeps the record (BR9.6). The action is refused when it would leave no active ops account (BR9.7).
5. Items owned by a deactivated account stay as they are and are listed with the overdue items (BR7.1).

### State machine: a staff account

| From | Event | To | Rule |
|---|---|---|---|
| (none) | added by ops, or the first-account command | active | BR9.3, BR9.4 |
| active | roles changed | active | BR9.4, BR9.5 |
| active | deactivated by ops | inactive | BR9.6, BR9.7 |
| inactive | reactivated by ops | active | BR9.4 |
| any | delete | (no such operation) | BR9.6 |

## 11. Workflow W10: logging an access (`logAccess`)

Called through the combined `authorize` operation by test-set-quality before it returns any test-set data (a contract test in test-set-quality asserts every route does so), and by this unit for its own logged actions. `logAccess` itself takes the outcome as well as the staff ID, action, target type and target ID (CN-13).

1. Check the entry: the action and target type are on their fixed lists, the target ID is an ID shape and at most 80 characters, no free text (BR11.5). Otherwise `VALIDATION_FAILED`.
2. Write the entry with the server's time in UTC and the outcome (BR11.1, BR11.7 for reads of the log).
3. If the write fails within the store time limit and retries (BR12.2), return `STORE_UNAVAILABLE`. The caller must not return the data, and the action is refused (BR11.2).
4. There is no operation to change or remove an entry (BR11.4).

## 12. Workflow W11: the overdue list

1. Check the caller holds ops or domain admin (BR7.2).
2. List every item in force whose review date is before today (IST), and every item owned by a deactivated account, with the list, key, owner and review date, oldest first (BR7.1).
3. Nothing about snapshots or reports changes.

## 13. Business scenarios (synthetic data)

1. **Launch load.** The library is empty. The builder imports the launch files (a reference-list file and a catalogue file) with the file-level source and owner; each item carries its dates and review date. The labelling settings are added as an ordinary change, and a snapshot cannot be pinned until they exist. The first change set is approved as a self-approval with a reason; version 1 is published, and the same approval stores a shadow row for every declared check. After the labelling settings are approved, `pinSnapshot` returns a label such as `2.<today>`; bill-analysis reads it; every check is shadow. (BR6.1 to BR6.6, BR5.4; AC8.4.1, AC8.4.2.)
2. **Item missing its source.** One item of 1,000 has no source and the file has no default. The whole file is refused naming that item; nothing is proposed. (BR6.2; AC8.4.1.)
3. **A dated price revision.** On 20 March the domain admin imports a ceiling-price file whose items start on 1 April, and approves it (version 4). A snapshot pinned on 25 March (`4.2026-03-25`) has the old prices; one pinned on 1 April (`4.2026-04-01`) has the new ones; asking for `4.2026-03-25` in May still gives the old ones. (BR1.6, BR5.2, BR5.3.)
4. **A report in progress.** A run pins `6.2026-05-02`; a change is approved (version 7) while the run is building findings; the run keeps reading `6.2026-05-02`; the next run pins `7.2026-05-02`. (BR5.7, BR5.8; AC8.1.6.)
5. **Two changes to one item.** Two changes both replace item X written against revision 3. The first is approved (revision 4, version 8); the second is approved next and becomes stale, so revision 4 is not overwritten. (BR3.2.)
6. **Self-approval.** The builder proposes and approves a change. Without a reason the approval is refused; with "launch tidy-up" it succeeds and the log shows a self-approval. (BR3.3; AC8.2.4.)
7. **Pausing a check.** The builder uses switch now on a live check, typing "producing wrong findings on pharmacy bills". One action proposes and approves; the next snapshot has the check off and no promotion record on the new revision. (BR4.5, BR4.6; AC8.5.1.)
8. **A new check.** A new check is added to the contracts declarations with a release. A pin does not write, so the check is absent until the builder's deployment step or the next approval runs the declaration sync, which stores a shadow row at its starting thresholds in a logged change by a named staff member; the next snapshot then holds it as shadow; trying to add it as live is refused. A later release that changes the declarations does not change that label when it is rebuilt. (BR4.1, BR4.2, BR5.3; AC8.3.4.)
9. **Promotion.** Test-set-quality calls `setCheckLive` for an ops user with a promotion record; the check goes live with that record and a version is published. Without the record, or as a support user, it is refused. (BR4.7; AC10.1.5.)
10. **A threshold out of range.** A tolerance is typed 100 times too large; it is refused naming the check and the key. (BR4.4.)
11. **Unapproved change.** A change is saved but not approved; snapshots pinned afterwards are unchanged. (BR2.1; AC8.2.1.)
12. **A support user.** A support user asks for test-set bills and is refused; the log shows a denied entry. The same user can open support material. (BR10.2, BR11.3; AC10.2.2.)
13. **No sign-in, or half a sign-in.** A request with no staff session is refused. An identity verified by password only is refused at sign-in. (BR9.1, BR9.8; AC10.2.1, AC10.2.4.)
14. **The log store is down.** A staff member asks to read a test bill; the entry cannot be written; the read is refused with `STORE_UNAVAILABLE` and no content is returned. (BR11.1, BR11.2; AC10.2.3.)
15. **Overdue item.** A device cap's review date was last month. It still appears in the snapshot and is listed as overdue. (BR7.1.)
16. **The last ops account.** An ops user tries to deactivate the only ops account; it is refused. (BR9.7.)
17. **Empty library.** Case-processing pins before the first version exists and gets `NOT_FOUND`. (BR5.5.)
18. **A damaged snapshot file.** The runner loads a file damaged in transit; the checksum fails and it is refused. (BR5.9.)
19. **A correction while a price is scheduled.** A price of 100 is in force, and a price of 120 is approved from 1 April. In March the 100 is found to be 90: the domain admin replaces it with a revision that starts on the same day as the old one, even if that day has passed. Until 1 April the snapshot says 90; from 1 April it says 120. (BR1.6, BR1.9.)
20. **A retired check.** A check is removed from the declarations in a release. The next declaration sync ends its stored row from that day; a label pinned the week before still rebuilds with it. (BR4.3, BR5.3.)
21. **The ops identity is lost.** The builder runs the set-up command in recovery mode for the ops account with the new subject; the old identity is refused and a `subject-replaced` entry is written. (BR9.9.)

## 14. Error handling and recovery

| Situation | Result | What happens next |
|---|---|---|
| No staff session | `NOT_SIGNED_IN` (401) | Sign in again |
| Role not allowed | `ROLE_DENIED` (403) | Logged when the target is test-set data |
| Provenance missing | `MISSING_PROVENANCE` (422) | Proposer adds the missing field |
| Bad value or shape | `VALIDATION_FAILED` (422) | The list of failing edits is returned |
| Change already closed, or stale | `NOT_APPROVED` (409) | Propose again |
| Live without a promotion | `PROMOTION_REQUIRED` (browser: `PROMOTION_GATE_FAILED`, 422) | Use the promotion flow |
| Unknown file version, or an unlisted field | `SCHEMA_VERSION_UNKNOWN`, `UNLISTED_FIELD` (422) | Fix the file |
| Label or library not found | `NOT_FOUND` (404) | For an empty library, load the launch data |
| Store slow or down | `STORE_UNAVAILABLE` (503) after 5 s and 3 retries | The action did not happen; try again |
| Unexpected fault | `INTERNAL` (500) | No detail is shown; an alert is raised |

An approval is applied in one step, so a failure never leaves part of a change applied (BR2.5). A crash between writing the new revisions and the library version cannot happen, since they are stored together.

## 15. Changes to shared shapes and needs from other units

These are entered as change notes in `contract-summary.md` with this unit's build (Bolt for rules-access), as D-CD4 requires.

- **C13 changes (proposed note CN-13):**
  - `proposeChange` takes a change set: `{ staffId, edits, why, source, kind? }` instead of one target. No consumer code exists yet, so only internal-ui (U11) and test-set-quality (U10) are written against it. Breaking by shape, no existing code affected.
  - `approveChange` takes an optional `selfApprovalReason`, required when the approver is the proposer.
  - `setCheckLive` takes the `staffId` of the ops user who promoted.
  - `logAccess` takes the outcome (allowed or denied) as well; a combined `authorize` operation (role check and access-log entry for test-set data in one call) is added and is what test-set-quality calls.
  - New operations: `withdrawChange`, `listChecks`, `listChanges`, `listItems`, `listOverdue`, `signOut`, `addAccount`, `setRoles`, `deactivateAccount`, `activateAccount`, `listAccounts`, `readAccessLog`, and the label rule of BR5.2 for `snapshotAt` and `grievanceTimelines`.
  - `signIn` takes a verified identity of the shape NFR Requirements settles (BR9.1).
- **C2 changes (proposed note CN-14):** the state route answers 200 with the new library version, because "switch now" approves in the same action (C2 shows 202); the reference-items route becomes change-set based (a single item or a file); new routes for catalogue entries, labelling settings, overdue items, accounts and "switch now"; `/rules/checks/{checkId}/state` carries the reason. All are additive to the route list; the roles are in section 9.
- **contracts (U1):** adds the shared vocabulary (the 21 categories, device kinds, fee types, catalogue kinds) and the published `CatalogueContent` and `ReferenceItems` shapes, moved from bill-analysis, which then imports them from contracts (the move keeps the meaning; `ReferenceItems` also gains one optional field, `grievanceTimelines`, a list of a step name and a number of days, because the strict shape has nowhere to hold the timelines that `grievanceTimelines` returns); the `AnalysisSettingDeclaration` list; the check declarations list (`CheckDeclaration`, `ThresholdDeclaration`), the ID kinds `StaffSessionId` (prefix `sts_`) and `AccessLogId` (prefix `alg_`), and the fixed lists of access-log actions and target types. Additive.
- **bill-analysis (U4):** reads its check declarations, vocabularies and content shapes from contracts instead of defining them; nothing else changes. Its fixture snapshot is replaced by rules-access's output in integration.
- **test-set-quality (U10):** calls `logAccess` before returning any test-set data and treats `STORE_UNAVAILABLE` as a refusal (BR11.1, BR11.2); passes the staff ID and the promotion record ID to `setCheckLive`.
- **internal-ui (U11):** the screens for change sets, "switch now" with a typed reason, import, the overdue list and accounts.
- **findings-report (U6):** confirms the grievance-timeline value shape it needs (open point below).
- **NFR Requirements:** the strong sign-in definition, provider, session length and idle limit, access-log retention, and the limits of BR6.5.

## 16. Entity relationships (derived from `entities.md`)

```mermaid
erDiagram
    CheckDeclaration ||--o| CheckDefinition : "declares"
    CheckDefinition }o--|| LibraryVersion : "published in"
    ReferenceItem }o--|| LibraryVersion : "published in"
    CatalogueEntry }o--|| LibraryVersion : "published in"
    LabellingSettings }o--|| LibraryVersion : "published in"
    LibraryVersion ||--|| RuleChange : "one change"
    RuleChange ||--|{ ItemEdit : "holds"
    RuleChange }o--|| StaffAccount : "proposed by"
    RuleChange }o--o| StaffAccount : "approved by"
    StaffAccount ||--o{ StaffSession : "signs in"
    StaffAccount ||--o{ AccessLogEntry : "acts"
    CheckDefinition }o--o| PromotionRecord : "live because of"
```

`PromotionRecord` belongs to test-set-quality and is referenced by ID only.

## 17. Rules summary (derived from `rules.md`, revised after two reviews)

| Rule group | What it fixes |
|---|---|
| BR1 | Five provenance fields; owner is staff; new revision per edit; no deletion; in-force day by latest start; value shapes; corrections and scheduled values; defaults for state-switch, promotion and sync changes |
| BR2 | Change sets of 1 to 50,000 edits; reason and source; per-edit checks; whole-set approval; withdrawal |
| BR3 | Approver roles; stale changes refused; self-approval with a reason; one version per approval |
| BR4 | Never live by ordinary change; stored shadow rows by the declaration sync; retirement; threshold ranges; switch now; promotion route; data only |
| BR5 | Contiguous versions; label `number.day`; same label same content from stored rows only; snapshot content and mapping; snapshot check on proposal; file checksum |
| BR6 | One import path; whole-file refusal; defaults for source and owner only; the launch load |
| BR7 | Overdue items keep working and are listed |
| BR8 | Labelling categories and the Complex threshold without a release |
| BR9 | Verified sign-in; hashed session tokens; atomic first account and recovery; ops-only account management; never delete; last ops account |
| BR10 | Role before data; support limits; who proposes what |
| BR11 | Combined authorize and log before data; fail closed; denied attempts; append-only; fixed vocabulary |
| BR12 | Result codes; store limits; no secrets in output |
| BR13 | No session data; catalogue growth by hand |

## Assumptions & Open Questions

- AC8.5.1 names the domain admin role for switching a check between shadow and off, while C2 gives the switch to ops. The design follows C2 (ops); the approver can ask for domain admin to be added.
- Whether a threshold change to a live check should demote it to shadow is open (rules.md BR4.8). The starting rule keeps it live with a warning.
- The strong sign-in definition and the field that tells rules-access an identity met it, the session length and idle limit, the access-log retention and the 50,000-edit limit are set in NFR Requirements and NFR Design.
- The grievance-timeline value shape (a step name and a number of days) is a starting shape for findings-report to confirm.
- The rule library store, the identity provider and the way the set-up command reaches the store are chosen with hosting (OQ2).
- Approval of a library change is by the builder or the founder, who may be the proposer; with two people the approval is a record, not a second pair of eyes (D-US18).

# Business Rules — rules-access (U9)

These rules govern the rule library and internal access in `entities.md`. They add to the contracts unit's rules (BR1 to BR10 in `construction/contracts/functional-design/rules.md`), which rules-access keeps in full: every operation returns a `Result`, money is whole paise, IDs are typed, and no bill content or secret enters a log or an error.

## Sources

- Unit definition and the R-01 answer (the pinned snapshot): `inception/units-generation/unit-of-work.md`, U9. Stories: `inception/units-generation/unit-of-work-story-map.md` and `inception/user-stories/stories.md` (US8.1, US8.2, US8.4, US10.2, with the state side of US8.3, US8.5, US10.1, US4.13).
- Behaviour of RuleLibrary and InternalAccess: `inception/domain-design/components.md`; ADR-006, ADR-010, ADR-012; D-US4 and D-US18.
- C2, C4, C6, C13, the time limits and the error codes: `inception/contract-design/contract-summary.md`.
- Requirements FR8.16, FR14.1 to FR14.6, FR15.1, FR15.2, NFR6, NFR7, NFR15: `inception/requirements-analysis/requirements.md`.
- What bill-analysis reads from a snapshot: `construction/bill-analysis/functional-design/functional-spec.md` section 16.
- Answers Q1 to Q8 and the decisions applied directly in `functional-design-questions.md` in this folder.

## Rules (source of truth)

```yaml
rules:
  # ---------- BR1 Items and provenance ----------
  - id: BR1.1
    statement: "Every rule and reference item carries a source, an effective-from day, a version, an owner and a review date, and cannot be saved without them. Its effective-to day is derived from the next revision."
    category: validation
    appliesTo: "CheckDefinition, ReferenceItem, CatalogueEntry, LabellingSettings"
    trigger: "an edit is proposed, or an import file is read"
    logic: "IF an edit's new value lacks source, effectiveFrom, owner or reviewDate, and no rule of BR1.10 or BR6.3 supplies it, THEN refuse the whole change with MISSING_PROVENANCE naming the edit and the missing field; the version is assigned by the library, so it is never missing; the effective-to day is the start of the item's next revision or ended revision and is never typed."
    violation: "An edit missing any of the four supplied fields is refused and nothing is saved; a test saves an item with each field missing in turn."
    source: "FR14.2; AC8.1.2; AC8.4.1; Q3 A"
  - id: BR1.2
    statement: "An item's owner is an active staff account, which means the builder or the founder."
    category: validation
    appliesTo: "owner on every item"
    trigger: "an edit is proposed"
    logic: "IF the owner is not the ID of an active staff account THEN refuse with VALIDATION_FAILED; the owner shown for any rule names a staff account's display name."
    violation: "An edit with an unknown or deactivated owner is refused; a test lists every item and finds only staff names."
    source: "FR14.6; AC8.1.3"
  - id: BR1.3
    statement: "Dates and text on an item are sensible: the review date is not before the effective-from date, and the source is 1 to 500 characters."
    category: validation
    appliesTo: "provenance fields"
    trigger: "an edit is proposed"
    logic: "IF reviewDate < effectiveFrom, or the source is empty or over 500 characters THEN refuse with VALIDATION_FAILED naming the field."
    violation: "Each bad combination is refused in its own test."
    source: "FR14.2"
  - id: BR1.4
    statement: "An approved edit never changes a stored revision. It adds a new revision (the previous revision number plus 1), and every earlier revision stays."
    category: constraint
    appliesTo: "all library items"
    trigger: "a change is approved"
    logic: "IF an edit replaces or ends an item THEN store revision n+1 with the item's complete new value and the library version that published it; revision n is untouched."
    violation: "A test that reads a revision before and after later approvals finds it identical."
    source: "NFR15; contracts BR8.2"
  - id: BR1.5
    statement: "An item is never deleted. It is ended, which adds a revision marked ended that starts on a stated day; a later replace revives it."
    category: constraint
    appliesTo: "ReferenceItem, CatalogueEntry, CheckDefinition"
    trigger: "an edit with operation end, or a replace of an ended item"
    logic: "IF an item is ended on a day THEN add the next revision with the same value, ended true and effectiveFrom equal to that day; no operation removes a revision; a replace on an ended item adds a revision that is not ended and starts on the day it names. A check is ended by the declaration sync (BR4.3); the labelling settings are only replaced."
    violation: "No delete operation exists; a test confirms that an ended item's history can still be read at an earlier version, and that a replace after an end revives it."
    source: "FR14.2; Applied directly (functional-design-questions.md)"
  - id: BR1.6
    statement: "On a given day an item has at most one value in force: the revision with the latest effectiveFrom not after that day, a tie going to the higher revision number; if that revision is ended, the item is not in force."
    category: calculation
    appliesTo: "snapshot building"
    trigger: "a snapshot is built for a day"
    logic: "IF the day is D THEN, among the item's revisions published in versions up to the pinned one, take those whose effectiveFrom is on or before D; pick the one with the latest effectiveFrom, and the higher revision number if two share it; IF it is ended THEN leave the item out. A revision does not have to be later in number to apply later in time, and a later correction of today's value never removes a value scheduled for a later day."
    violation: "A test with a scheduled price and then a correction of today's value shows the correction before the start day and the scheduled price from it; an ended item disappears from its end day; an item replaced after an end is back from its new day."
    source: "Q3 A; contracts BR8.2"
  - id: BR1.7
    statement: "A catalogue entry has a standard name, a kind, a category and its list of known names, all drawn from the shared vocabulary that bill-analysis also reads; an entry on IRDAI List I is kept in the library but bill-analysis never uses it for mapping."
    category: validation
    appliesTo: "CatalogueEntry"
    trigger: "a catalogue entry is proposed"
    logic: "IF the category is not one of the 21 categories of the shared vocabulary, or the kind, device kind or fee type is not in it, or a list exceeds its limit (100 names, 200 hospital codes), or the entry would not parse as a published catalogue entry THEN refuse with VALIDATION_FAILED."
    violation: "Each invalid entry is refused in a test."
    source: "FR14.5; FR6; components.md CatalogueEntry; R-03, R-04"
  - id: BR1.8
    statement: "A reference item's value has the shape its list needs, money in it is whole paise, and each list stays within the size the reader accepts."
    category: validation
    appliesTo: "ReferenceItem.value by list"
    trigger: "a reference item is proposed"
    logic: "IF the list is nppa-ceiling THEN value is a whole number of paise per unit, 0 or more, with a unit; nppa-device-cap THEN a cap in whole paise, 0 or more; gst-rate THEN a fraction from 0 to 1; irdai-list-ii, -iii, -iv THEN a name of 1 to 200 characters, and each of the three lists at most 1,000 items; grievance-timeline THEN a step name and a number of days from 1 to 365; item-profile-restriction THEN allowed genders and age bands as the shared shape reads them; typical-consumable-quantity THEN a most-per-day number from 0 to 100,000; abbreviation THEN a short form and its expansion; keyword-rule THEN a category of the shared vocabulary with at most 200 keywords and 100 section headings; analysis-setting THEN a value inside the range of its AnalysisSettingDeclaration. A value in any other shape, a decimal money value or a formatted string is refused with VALIDATION_FAILED."
    violation: "A test per list gives a wrong shape, a decimal price and an over-long list and finds each refused."
    source: "contracts BR2.1; bill-analysis snapshotContent.ts; AC8.4.1; R-03"
  - id: BR1.9
    statement: "A correction and a scheduled value are both a replace that names its own effective-from day. A replace is written against the highest revision number the editor saw."
    category: policy
    appliesTo: "ItemEdit replace"
    trigger: "an item with a pending future value is corrected"
    logic: "IF a value in force today is wrong THEN propose a replace whose effectiveFrom is the same day as the revision being corrected, even when that day is in the past (a back-dated correction; it is not moved to today); the higher revision number wins the tie, and the pending future revision keeps its own day and still applies from it; IF the editor wants a new scheduled value THEN the replace names that later day."
    violation: "A test corrects today's price with a scheduled price pending and finds both behave as stated, and that the correction keeps the old start day."
    source: "Q3 A; R-02, R-20"
  - id: BR1.10
    statement: "Changes the library makes for a person (a state switch, a promotion, a declaration sync) fill their provenance fields as follows: source names the act, effectiveFrom is today (IST), owner is the previous revision's owner when that account is active and otherwise the acting staff member, and reviewDate is the previous revision's review date when that is not before today, otherwise (or for a new row) the effective-from day plus 365 days."
    category: policy
    appliesTo: "kind state-switch, promotion, declaration-sync"
    trigger: "such a change is made"
    logic: "IF the actor is a staff member THEN source is 'state switch by <display name>', 'promotion <promotion ID>' or 'declaration sync by <display name>', and why is the typed reason, 'promoted after a recorded pass (<promotion ID>)' or 'declaration sync'. The self-approval reason of BR3.3 is the same text (1 to 300 characters), the change's why takes the same text, and BR1.1 then holds. An overdue inherited review date is replaced, so an overdue check can still be switched or promoted."
    violation: "A test switches and promotes a check whose review date is a year old and finds the new revision carries a future review date."
    source: "R-05, R-17; Q5 A; Q6 A"
  # ---------- BR2 Proposing a change ----------
  - id: BR2.1
    statement: "A change is a change set: 1 to 50,000 edits, a reason, a source, and the staff member who proposes it. It starts as proposed and changes nothing that a report reads."
    category: policy
    appliesTo: "proposeChange"
    trigger: "a staff member proposes a change"
    logic: "IF the caller holds a role allowed to propose each edit's target (BR10.3) and the set passes BR2.2 to BR2.4 THEN store the RuleChange as proposed, with the proposer and the time; no snapshot built afterwards differs because of it."
    violation: "A test pins a snapshot before and after a proposal and finds them identical; AC8.2.1."
    source: "Q1 A; NFR15; AC8.2.1"
  - id: BR2.2
    statement: "A change without a reason or a source is refused, and so is one with no proposer; the change log always holds who, what, why and source."
    category: validation
    appliesTo: "proposeChange, approveChange"
    trigger: "a change is proposed or approved"
    logic: "IF why is empty or over 1000 characters, or source is empty or over 500 characters, or the proposer is not an active staff account THEN refuse with MISSING_PROVENANCE; approval re-checks the same four and refuses the same way."
    violation: "Each missing part is refused, at proposal and at approval."
    source: "NFR15; AC8.2.2; AC8.2.3"
  - id: BR2.3
    statement: "Each edit is checked when the change is proposed: its target exists (or is being added), it is valid for its kind, it was written against the highest revision the editor saw, and the library as it would then stand still produces a snapshot the reader can parse."
    category: validation
    appliesTo: "ItemEdit"
    trigger: "a change is proposed"
    logic: "IF an edit's target type or key is unknown, or a replace or end names a beforeRevision that is not the item's highest revision number, or the new value breaks BR1 or BR4, or the resulting snapshot would fail the shared reading shapes (BR5.11) THEN refuse the whole change with VALIDATION_FAILED and list up to 100 failing edits by position and reason; the list carries no bill content."
    violation: "A change with one bad edit among many is refused whole and saves nothing."
    source: "Q1 A; FR14.2; R-03"
  - id: BR2.4
    statement: "A change set holds at most one edit per target."
    category: constraint
    appliesTo: "RuleChange.edits"
    trigger: "a change is proposed"
    logic: "IF two edits name the same target type and key THEN refuse with VALIDATION_FAILED."
    violation: "A duplicate target is refused."
    source: "Q1 A"
  - id: BR2.5
    statement: "A change set is approved or refused as a whole; part of it is never applied."
    category: constraint
    appliesTo: "approveChange"
    trigger: "a change is approved"
    logic: "IF any edit cannot be applied THEN nothing is applied and no library version is published; the change set is applied and the version published in one transaction."
    violation: "A test that forces a failure on the last edit finds the library unchanged."
    source: "Q1 A; NFR15"
  - id: BR2.6
    statement: "A proposed change stays proposed until it is approved or withdrawn. It never expires. Its proposer, or an ops user, can withdraw it."
    category: policy
    appliesTo: "RuleChange.status"
    trigger: "time passes; a withdraw request"
    logic: "IF the change is proposed and the caller proposed it or holds ops THEN set it to withdrawn with closedReason withdrawn; no other path closes a proposed change except BR3.2."
    violation: "A change left for a long time is still approvable; a withdrawn change cannot be approved."
    source: "Applied directly (functional-design-questions.md)"
  - id: BR2.7
    statement: "A change that is approved, withdrawn or stale is never edited again."
    category: constraint
    appliesTo: "RuleChange"
    trigger: "any write to a closed change"
    logic: "IF the change's status is approved, withdrawn or stale THEN every write to it is refused with NOT_APPROVED, change already closed."
    violation: "A write to a closed change is refused."
    source: "NFR15; C2 approve route"

  # ---------- BR3 Approving a change ----------
  - id: BR3.1
    statement: "Only an active staff member with the ops or domain admin role can approve a change."
    category: authorization
    appliesTo: "approveChange"
    trigger: "a change is approved"
    logic: "IF the caller is not active or holds neither ops nor domain-admin THEN refuse with ROLE_DENIED before anything is read."
    violation: "A support user's approval is refused."
    source: "FR15.2; C2 approve route"
  - id: BR3.2
    statement: "An approval never overwrites a value the approver did not see, and never applies an edit that is no longer valid: if an item has changed since the change was written, or an edit fails the checks of BR1 and BR4 as they stand now, the change becomes stale and nothing is applied."
    category: constraint
    appliesTo: "approveChange"
    trigger: "a change is approved"
    logic: "IF, for any replace or end edit, the item's highest revision is not beforeRevision (or an add targets an item that now exists) THEN set the change to stale with closedReason item-changed-since; IF any edit fails BR1, BR4, the owner check of BR1.2 or the snapshot check of BR5.11 as they now stand (for example a check retired since, or an owner deactivated since) THEN set it to stale with closedReason invalid-since; in both cases apply nothing and return NOT_APPROVED; the proposer must propose again."
    violation: "Two changes to one item, approved in turn, give one approved and one stale; a change for a check retired in between is stale."
    source: "Applied directly (functional-design-questions.md); NFR15; R-12"
  - id: BR3.3
    statement: "The person who made a change may approve it. That is recorded as a self-approval with a short reason typed at the time."
    category: policy
    appliesTo: "approveChange"
    trigger: "approvedBy equals proposedBy"
    logic: "IF the approver is the proposer THEN require a reason of 1 to 300 characters; set selfApproved true and store the reason on the change; IF the reason is missing THEN refuse with VALIDATION_FAILED. A different approver never needs a reason."
    violation: "A self-approval without a reason is refused; every self-approval shows in the change log."
    source: "AC8.2.4; D-US18; Q6 A"
  - id: BR3.4
    statement: "An approval is refused if the change lacks any of who, what, why or source."
    category: validation
    appliesTo: "approveChange"
    trigger: "a change is approved"
    logic: "IF the proposer, the edits, the reason or the source is missing or fails BR2.2 THEN refuse with MISSING_PROVENANCE and leave the change proposed."
    violation: "A change record altered to drop a field cannot be approved; AC8.2.3."
    source: "AC8.2.3; NFR15"
  - id: BR3.5
    statement: "Approving a change publishes exactly one new library version, the previous number plus 1, in the same step that stores the new revisions."
    category: constraint
    appliesTo: "approveChange, LibraryVersion"
    trigger: "an approval succeeds"
    logic: "IF the approval passes BR3.1 to BR3.4 and BR2.5 THEN store the new revisions with libraryVersion n+1, store LibraryVersion n+1 with the change's ID and the time, mark the change approved with the approver and time, and return the label of the new version for today (BR5.2). The first approved change is version 1."
    violation: "No approval leaves a revision without a version, or a version without its change."
    source: "Q1 A; FR14.1; AC8.1.1"
  - id: BR3.6
    statement: "Changes are applied in the order they are approved. A change proposed first but approved second is checked against the library as it then stands."
    category: policy
    appliesTo: "approveChange"
    trigger: "two changes touch the same library"
    logic: "IF approvals arrive together THEN they are applied one at a time in a fixed order and each is checked under BR3.2 against the result of the one before."
    violation: "Concurrent approvals never produce two versions with the same number."
    source: "BR3.2; NFR15"

  # ---------- BR4 Check settings ----------
  - id: BR4.1
    statement: "A check can never be created as live, and no ordinary change takes a check from not live to live. A change to a check that is already live keeps it live with the same promotion record."
    category: constraint
    appliesTo: "CheckDefinition edits"
    trigger: "an edit adds or changes a check"
    logic: "IF an add has any state other than shadow, or a replace gives state live to a check whose revision in force is not live, or a replace on a live check changes state to live with a promotion record other than the one it has, THEN refuse with PROMOTION_REQUIRED (shown to a browser as PROMOTION_GATE_FAILED); a replace on a live check that keeps state live and promotionRecordId unchanged is allowed (BR4.8)."
    violation: "A test tries to add a check as live, to switch a shadow check to live by an ordinary change, and to change a threshold of a live check: the first two are refused and the third passes."
    source: "AC8.3.4; AC10.1.5; ADR-006; R-06"
  - id: BR4.2
    statement: "Every declared check has a stored row. A declaration sync stores a shadow row, with its starting thresholds, for any declared check that has none. It is an ordinary change made by a staff member, so the check's presence and values are frozen in a library version. Pinning never writes."
    category: policy
    appliesTo: "declaration sync"
    trigger: "a staff member approves any change, runs the sync action in the tools, or the builder runs the deployment step"
    logic: "IF a declared check has no stored revision THEN the sync adds a change of kind declaration-sync with one add edit per such check (state shadow, thresholds at their declared starting values, provenance by BR1.10). It runs (a) inside every approval, adding the missing rows to the same version as the approved change, attributed to the approver, (b) as a 'sync declarations' action for ops in the tools, and (c) as the builder's deployment step after a release that changes the declarations, run as a named ops account; each is a normal change that passes BR1, BR2.2, BR3.1 and BR3.3 with a typed reason 'declaration sync'. It is idempotent inside one transaction, so two runs never add a row twice. It never runs on an empty library by itself: the first version comes from the launch load (BR6.6). pinSnapshot never writes; a declared check with no stored row is simply absent from the snapshot, which means it is not run, and the tools list it as 'declared, not saved: run the sync'. Snapshot building reads only stored rows and never the live declarations."
    violation: "A test declares a new check, pins (the check is absent), runs the sync (a logged change by a named staff member), pins again and finds it as shadow, then changes the declarations again and rebuilds the old label byte for byte; a pin on an empty library never creates a version."
    source: "Q5 A; AC8.3.4; R-01, R-16"
  - id: BR4.3
    statement: "A check no longer declared is retired by a stored revision: its rows stay, it is left out of snapshots from the day of that revision, and it cannot be switched."
    category: policy
    appliesTo: "CheckDefinition.ended"
    trigger: "the declaration sync finds a stored check that is not declared"
    logic: "IF a stored check's ID is not in the declarations THEN the declaration sync (BR4.2) adds an ended revision starting today (IST) in its change; labels pinned earlier still rebuild with the check; edits to a retired check are refused with VALIDATION_FAILED. Until the sync has run, the check stays in new snapshots as stored."
    violation: "An old label rebuilt after a retirement still holds the check; a label pinned after the sync does not."
    source: "Q5 A; R-01"
  - id: BR4.4
    statement: "A check's thresholds are only keys the check declares, and each value is of the declared type and inside the declared range."
    category: validation
    appliesTo: "CheckDefinition.thresholds"
    trigger: "a threshold is proposed"
    logic: "IF a key is not declared for the check, or a value is the wrong type, below the minimum or above the maximum THEN refuse with VALIDATION_FAILED naming the check and the key."
    violation: "A tolerance typed 100 times too large is refused."
    source: "Q5 A; FR14.1"
  - id: BR4.5
    statement: "A check can be switched between shadow and off, and a live check can be switched down to shadow or off, by an ordinary change. A switch to shadow or off removes any promotion record from the new revision."
    category: policy
    appliesTo: "CheckDefinition.state"
    trigger: "an edit changes a check's state to shadow or off"
    logic: "IF the new state is shadow or off THEN save it with promotionRecordId absent; the next snapshot after approval carries the new state."
    violation: "A test switches a live check off and finds the next snapshot has it off and no promotion record on the new revision."
    source: "FR14.4; AC8.5.1; US8.5"
  - id: BR4.6
    statement: "The 'switch now' action proposes and approves a state switch in one step by the same person, recorded as a self-approval with the typed reason."
    category: policy
    appliesTo: "state switch from the internal tools"
    trigger: "a staff member with ops uses switch now"
    logic: "IF the caller holds ops THEN propose the change (kind state-switch) and approve it at once under BR3.1 to BR3.5, requiring the reason of BR3.3; both steps are recorded; IF either step fails THEN the switch does not happen and the change stays proposed or closed as that step says."
    violation: "A switch without a reason is refused; every switch shows as a self-approval in the log."
    source: "Q6 A; AC8.5.1; NFR15"
  - id: BR4.7
    statement: "A check is set live only by the promotion route: a change of kind promotion, made with a well-formed promotion record ID, by an ops user, approved by that same act, and published at once."
    category: authorization
    appliesTo: "setCheckLive"
    trigger: "test-set-quality promotes a check"
    logic: "IF the caller holds ops, the check is declared, not ended and not already live, and a promotion record ID of the shape prm_ plus 22 characters is given THEN record a change of kind promotion (provenance by BR1.10), mark it a self-approval whose reason is the promotion, set state live with promotionRecordId, and publish a version; IF the ID is missing, malformed or the route is any other THEN refuse with PROMOTION_REQUIRED. rules-access does not call test-set-quality to verify the record (ADR-006); a lint rule on the unit dependency map allows only test-set-quality's module to import setCheckLive."
    violation: "setCheckLive without a well-formed ID is refused; a live revision always has an ID; a test calls it as a support user and finds it refused; the lint rule fails a call from elsewhere."
    source: "ADR-006; AC10.1.5; FR15.1; R-10"
  - id: BR4.8
    statement: "A threshold change to a check that is live is allowed by an ordinary change and keeps the check live with the same promotion record; the tools warn that its measured accuracy was for the earlier values."
    category: policy
    appliesTo: "CheckDefinition.thresholds on a live check"
    trigger: "a threshold of a live check is proposed"
    logic: "IF the check is live THEN the proposal is allowed under BR4.1, and the proposer sees a warning with the promotion record's ID. Whether such a change should demote the check is for the approver of this design to decide."
    violation: "A test changes a live check's threshold and finds it still live with its promotion record."
    source: "FR14.1; AC8.1.1; Applied directly (open point in Assumptions & Open Questions)"
  - id: BR4.9
    statement: "The library holds data only: no field of any item accepts an expression, a formula or code, and a change to how a check works can only be made by a release."
    category: constraint
    appliesTo: "every library item"
    trigger: "a value is proposed"
    logic: "IF a value is anything but the typed data its shape allows (BR1.8, BR4.4) THEN refuse it; no item can name a function, a script or a rule language."
    violation: "A test proposes a value containing an expression and finds it refused."
    source: "ADR-006; AC8.1.5; R-14"
  # ---------- BR5 Snapshots and versions ----------
  - id: BR5.1
    statement: "Library versions are numbered 1, 2, 3 in order with no gaps and are never removed, so any version can be rebuilt."
    category: constraint
    appliesTo: "LibraryVersion"
    trigger: "a version is published; a snapshot is asked for"
    logic: "IF a version is published THEN its number is the highest number plus 1; no operation removes or renumbers a version or a revision."
    violation: "A test publishes versions in sequence and reads each one back."
    source: "NFR15; contracts BR8.2"
  - id: BR5.2
    statement: "The label of a pinned snapshot is the version number, a dot and the day it was pinned (the IST calendar day), for example 14.2026-04-01."
    category: calculation
    appliesTo: "RuleSnapshot.ruleLibraryVersion"
    trigger: "a snapshot is pinned"
    logic: "IF a snapshot is pinned at an instant THEN label = latest version number + '.' + the IST calendar date of that instant, written yyyy-mm-dd. The label uses only letters, digits, dots and hyphens, as the contracts unit's version label allows."
    violation: "A label with an at sign or other character is never produced."
    source: "Q3 A; contracts versionLabel"
  - id: BR5.3
    statement: "The same label always rebuilds the same snapshot, whatever releases have happened since."
    category: constraint
    appliesTo: "pinSnapshot, snapshotAt"
    trigger: "a snapshot is built or rebuilt"
    logic: "IF snapshotAt is called with a label THEN build from stored approved revisions published in versions up to the label's number and the items in force on the label's day (BR1.6), and from nothing else: it reads no live check declarations, no code constants other than the schema version of the snapshot, and no clock. Items and checks are ordered by their keys and the serialisation of BR5.9 is fixed. A label whose number is unknown, or whose day is before that version's publication day, or after the next version's publication day, is refused with NOT_FOUND."
    violation: "A test pins a snapshot, publishes more versions, changes the declarations in a later release, rebuilds from the label and compares byte for byte."
    source: "contracts BR8.2; NFR6; Q3 A; R-01"
  - id: BR5.4
    statement: "A snapshot holds every check in force on its day, the reference lists and catalogue in the shapes bill-analysis reads, the labelling settings, and the version of each list, built from stored rows by the mapping in entities.md."
    category: calculation
    appliesTo: "pinSnapshot content"
    trigger: "a snapshot is built"
    logic: "IF a snapshot is built THEN it carries schemaVersion 1; checks lists each check in force (BR1.6); catalogue and referenceItems carry schemaVersion 1 and the shapes of the shared vocabulary, with the 21 categories as the shared list; referenceItems holds the lists as in-force values; labellingSettings holds the categories, the medical-need flag and the threshold; referenceDataVersions is keyed by nppa-ceiling, nppa-device-cap, gst-rate, irdai-lists (the three IRDAI lists together), grievance-timeline, item-profile-restriction, typical-consumable-quantity, abbreviation, keyword-rule, analysis-setting and catalogue, each holding the library version number at which that list last changed up to the pinned version. IF no labelling settings revision is in force THEN refuse with NOT_FOUND, reason 'labelling settings not set'."
    violation: "A snapshot built from the launch data parses with bill-analysis's own reader; a library with no labelling settings cannot be pinned."
    source: "AC8.4.2; contracts C6; bill-analysis functional-spec section 16; R-03; R-13"
  - id: BR5.5
    statement: "Pinning is refused until the first library version exists. It never returns an empty snapshot and never creates a version."
    category: constraint
    appliesTo: "pinSnapshot"
    trigger: "no library version has been approved"
    logic: "IF there is no approved version THEN return NOT_FOUND with the reason 'no approved library version yet'; case-processing treats the job as failed with a retry."
    violation: "A test pins on an empty library and finds NOT_FOUND and still no version."
    source: "Applied directly (functional-design-questions.md); R-16"
  - id: BR5.6
    statement: "A reference-data version recorded on a report is the one the snapshot used."
    category: policy
    appliesTo: "referenceDataVersions"
    trigger: "a report runs"
    logic: "IF a snapshot is pinned for a run THEN its ruleLibraryVersion and referenceDataVersions are the values the run, the check run, the findings and the report record; rules-access never changes a published label's content."
    violation: "A test reads the recorded versions from a run and rebuilds the same snapshot from them."
    source: "AC8.4.2; contracts BR8.1"
  - id: BR5.7
    statement: "A change approved while a run is being built does not change that run, which keeps the one version it pinned."
    category: constraint
    appliesTo: "pinSnapshot, case-processing"
    trigger: "an approval happens during a run"
    logic: "IF a run pinned label L THEN every later read of rules for that run uses snapshotAt(L), whatever versions were approved since; pinSnapshot is called once per run."
    violation: "A test approves a change mid-run and finds the run's rules unchanged; AC8.1.6."
    source: "AC8.1.6; R-01"
  - id: BR5.8
    statement: "The next report after an approval uses the new values with no deployment."
    category: policy
    appliesTo: "pinSnapshot"
    trigger: "a run starts after an approval"
    logic: "IF a run is pinned after a change is approved THEN the snapshot includes the change; nothing is built or deployed in between."
    violation: "A test approves a price change and pins again and finds the new price."
    source: "AC8.1.1; FR14.1"
  - id: BR5.9
    statement: "The snapshot file for the offline runner carries its schema version and a checksum that detects damage, and the loader refuses an unknown version or a damaged file."
    category: validation
    appliesTo: "exportSnapshotFile, loadSnapshotFile"
    trigger: "a file is exported or loaded"
    logic: "IF a file is exported THEN it holds the pinned snapshot, schemaVersion and the SHA-256 of the snapshot body, serialised as JSON with object keys in sorted order and arrays in the order of their keys; IF a file is loaded with an unknown schemaVersion THEN refuse with SCHEMA_VERSION_UNKNOWN; IF the checksum does not match THEN refuse with VALIDATION_FAILED; unlisted fields are refused with UNLISTED_FIELD. The checksum detects accidental damage only; a deliberate edit with a recomputed checksum is not detected, and the file travels only between the builder's own machines. Only ops can export, and each export is logged."
    violation: "A damaged file is refused; the file holds no bill data and no staff data."
    source: "C13; D-CD7; D-CD4; R-11"
  - id: BR5.10
    statement: "Grievance timelines are read from the snapshot of a given label."
    category: policy
    appliesTo: "grievanceTimelines"
    trigger: "findings-report builds the escalation ladder"
    logic: "IF grievanceTimelines is called with a label THEN return the grievance-timeline list of snapshotAt(label); an unknown label is NOT_FOUND."
    violation: "Ladder deadlines never come from a different version than the report's."
    source: "R-01; US5.8"

  - id: BR5.11
    statement: "A proposal is refused if the library as it would stand after it would produce a snapshot the shared reading shapes cannot parse."
    category: validation
    appliesTo: "proposeChange, import"
    trigger: "a change is proposed or approved"
    logic: "IF applying the change to a copy of the current library yields a catalogue or reference part that fails the shared shapes (for example a list over its size limit or an unknown category) THEN refuse with VALIDATION_FAILED; no approved entry can break every run."
    violation: "A test proposes an entry that passes its own rule but pushes the IRDAI list over 1,000 and finds it refused."
    source: "R-03"
  # ---------- BR6 Importing data and the launch load ----------
  - id: BR6.1
    statement: "A data file is imported as one change set and goes through the same checks and the same approval as a hand edit."
    category: policy
    appliesTo: "import of reference items and catalogue entries"
    trigger: "a domain admin imports a file"
    logic: "IF a file is read THEN turn its items into the edits of one change set of kind import, with the reason and source the importer gives, and propose it under BR2; it is applied only when approved under BR3."
    violation: "No import path writes to the library without approval."
    source: "Q2 A; AC8.4.1; NFR15"
  - id: BR6.2
    statement: "A file with any bad item is refused whole, with the list of bad items."
    category: validation
    appliesTo: "ImportFile"
    trigger: "a file is read"
    logic: "IF any item fails BR1 THEN refuse the whole file with VALIDATION_FAILED (or MISSING_PROVENANCE for a missing provenance field), listing up to 100 bad items by position, key and reason; nothing is proposed."
    violation: "A file with 1 bad item in 1,000 proposes nothing."
    source: "Q2 A; AC8.4.1"
  - id: BR6.3
    statement: "A file may state a source and an owner once for all its items; every other provenance field is on each item."
    category: validation
    appliesTo: "ImportFile.defaults"
    trigger: "a file is read"
    logic: "IF an item has no source of its own THEN use defaults.source; IF none THEN the item is missing a source; the same for owner. Effective dates and the review date are never defaulted."
    violation: "A file with defaults and an item missing its review date is refused."
    source: "Q2 A; FR14.2"
  - id: BR6.4
    statement: "A file has a schema version the importer knows and no field the schema does not list."
    category: validation
    appliesTo: "ImportFile"
    trigger: "a file is read"
    logic: "IF schemaVersion is unknown THEN refuse with SCHEMA_VERSION_UNKNOWN; IF a field is not listed THEN refuse with UNLISTED_FIELD; IF the file has no items, over 50,000 items, a repeated target, or a target type that does not match the file's THEN refuse with VALIDATION_FAILED."
    violation: "Each case is refused in its own test."
    source: "D-CD4; D-CD7"
  - id: BR6.5
    statement: "A change set has at most 50,000 edits and an import file at most that many items."
    category: constraint
    appliesTo: "RuleChange.edits, ImportFile.items"
    trigger: "a change or file is read"
    logic: "IF the count is over 50,000 THEN refuse with VALIDATION_FAILED; the starting limit is for NFR Design to confirm against the chosen store."
    violation: "A change with 50,001 edits is refused."
    source: "Applied directly (functional-design-questions.md)"
  - id: BR6.6
    statement: "The launch load is the first import and ordinary changes. It loads the launch reference lists and the catalogue by import, the labelling settings by an ordinary change, and the check rows by the declaration sync, all with their sources."
    category: policy
    appliesTo: "launch data"
    trigger: "the builder prepares launch"
    logic: "IF the launch data is loaded THEN the lists and the catalogue come in as one or more change sets of kind import approved by the builder under BR3.3; the labelling settings carry the ADR-010 category list and no threshold and are proposed by a domain admin as an ordinary change; the check rows already exist in shadow from the sync (BR4.2); a launch check becomes live only through promotion."
    violation: "A test loads the launch files into an empty library, adds the labelling settings, and pins a snapshot bill-analysis can read; no check is live."
    source: "US8.4; ADR-010; AC10.1.6; R-13"
  - id: BR6.7
    statement: "A file is not kept after import. Only the change set it became is kept."
    category: policy
    appliesTo: "ImportFile"
    trigger: "an import ends"
    logic: "IF a file's items have been turned into a change set, or refused, THEN the file's bytes are dropped."
    violation: "A test finds no stored copy of an imported file."
    source: "FR14.2; data minimisation"

  # ---------- BR7 Review dates ----------
  - id: BR7.1
    statement: "An item past its review date keeps working and is listed as overdue in the rule tools. Nothing else changes."
    category: policy
    appliesTo: "overdue list"
    trigger: "the overdue list is read"
    logic: "IF an item in force has reviewDate earlier than today (IST) THEN list it with its list, key, owner and review date, oldest first; also list any item whose owner is a deactivated account; snapshots and reports are unchanged."
    violation: "A test with an overdue price finds it in the list and in the snapshot."
    source: "Q4 A; FR14.2"
  - id: BR7.2
    statement: "Only ops and domain admin users can read the overdue list."
    category: authorization
    appliesTo: "overdue list"
    trigger: "the overdue list is requested"
    logic: "IF the caller holds neither role THEN refuse with ROLE_DENIED."
    violation: "A support user is refused."
    source: "FR15.2"

  # ---------- BR8 Labelling settings ----------
  - id: BR8.1
    statement: "The labelling settings list only the 21 categories, state whether a medical-need finding is Complex, and may carry a Complex value threshold in whole paise."
    category: validation
    appliesTo: "LabellingSettings"
    trigger: "labelling settings are proposed"
    logic: "IF a listed category is not one of the 21, or the threshold is below 0 or has a decimal THEN refuse with VALIDATION_FAILED."
    violation: "Each invalid setting is refused."
    source: "FR8.16; ADR-010"
  - id: BR8.2
    statement: "Setting or removing the Complex value threshold is a normal change and changes labelling from the next pinned snapshot, with no deployment."
    category: policy
    appliesTo: "LabellingSettings"
    trigger: "a threshold is approved"
    logic: "IF the threshold is set, changed or cleared by an approved change THEN the next snapshot's labellingSettings carries it; findings-report reads it from the snapshot it was given."
    violation: "A test sets a threshold, pins, and finds it in the snapshot."
    source: "FR8.16; AC4.13.x (findings-report)"

  # ---------- BR9 Staff accounts and sign-in ----------
  - id: BR9.1
    statement: "A staff session is issued only for a fully verified identity that matches an active staff account, and the sign-in is logged before the session exists."
    category: authorization
    appliesTo: "signIn"
    trigger: "the sign-in callback gives a verified identity"
    logic: "IF the identity is not marked as meeting the strong sign-in definition, or matches no account, or matches a deactivated account THEN refuse with NOT_SIGNED_IN and log a sign-in-refused entry; ELSE write the sign-in entry first (refusing if it cannot be written, BR11.2), then create the StaffSession; IF creating the session then fails THEN log a sign-in-refused entry and return INTERNAL. The strong sign-in definition (provider, standard, second factor) is set in NFR Requirements; a password alone never passes."
    violation: "A test with a partly verified identity, an unknown identity and a deactivated account finds each refused; with the log store down no session exists."
    source: "AC10.2.4; D-US4; C4; R-07"
  - id: BR9.2
    statement: "A staff session ends at sign-out, at its expiry, or when its account is deactivated. Only a hash of its token is stored."
    category: policy
    appliesTo: "StaffSession"
    trigger: "sign-out; expiry; deactivation"
    logic: "IF any happens THEN the session's endedAt is set and every later request with its cookie gets NOT_SIGNED_IN; the cookie holds a random token of at least 128 bits, the store holds its SHA-256 and a separate non-secret session record ID, and only the record ID may appear in the access log; sign-out is logged."
    violation: "A request with an ended session is refused; a log-scan test finds no token."
    source: "FR15.2; C2; R-08"
  - id: BR9.3
    statement: "The first ops account is made once, by a set-up command run by the builder, in one atomic step that creates it only when no account exists."
    category: authorization
    appliesTo: "set-up command"
    trigger: "the set-up command runs"
    logic: "IF no staff account exists THEN, in the same transaction as the check, create one with the ops role and the identity subject the builder supplies and write an account-added entry with no staff ID; IF any account exists THEN refuse. Two runs at once create one account. The command is not reachable from the web."
    violation: "The command run twice, or twice at once, creates one account."
    source: "Q7 A; R-09"
  - id: BR9.4
    statement: "Only an ops user can add an account, change roles or deactivate or reactivate an account, and each is logged."
    category: authorization
    appliesTo: "account management"
    trigger: "a staff member manages accounts"
    logic: "IF the caller holds ops THEN apply the action and write an account-added, roles-changed, account-deactivated or account-activated entry naming the account; IF the entry cannot be written THEN the action is refused (BR11.2)."
    violation: "A domain admin cannot add an account."
    source: "Q7 A; FR15.2"
  - id: BR9.5
    statement: "A new account needs a display name, an identity subject nobody else uses and at least one role."
    category: validation
    appliesTo: "StaffAccount"
    trigger: "an account is added or roles change"
    logic: "IF the subject is already used, or no role is given, or a role is not ops, domain-admin or support THEN refuse with VALIDATION_FAILED."
    violation: "Each case is refused."
    source: "FR15.2"
  - id: BR9.6
    statement: "An account is never deleted, only deactivated, so the log and the change records still name who acted."
    category: constraint
    appliesTo: "StaffAccount"
    trigger: "an account is removed from use"
    logic: "IF an account is deactivated THEN set active false and deactivatedAt, end its sessions, and keep the record; no operation deletes it."
    violation: "A deactivated account's earlier log entries still resolve to a name."
    source: "Q7 A"
  - id: BR9.7
    statement: "At least one active account always holds the ops role."
    category: constraint
    appliesTo: "account management"
    trigger: "roles change or an account is deactivated"
    logic: "IF the action would leave no active account with ops THEN refuse with VALIDATION_FAILED."
    violation: "The last ops account cannot be deactivated or lose the role."
    source: "Q7 A; availability of the tools"
  - id: BR9.8
    statement: "Families never sign in here. A family's session cookie never opens an internal route, and a staff cookie never opens a family route."
    category: authorization
    appliesTo: "route layer, signIn"
    trigger: "any request"
    logic: "IF a request to an internal route has no valid hbc_staff session THEN refuse with NOT_SIGNED_IN; the two cookies are separate and neither is accepted in place of the other."
    violation: "A test sends a valid family cookie to an internal route and finds it refused."
    source: "FR2.2; C2; AC10.2.1"

  - id: BR9.9
    statement: "If the only ops account's identity is lost or wrong, the builder can replace its identity subject with the set-up command's recovery mode, run on the builder's machine with access to the store."
    category: authorization
    appliesTo: "set-up command, recovery mode"
    trigger: "the ops identity is lost"
    logic: "IF the command is run with the recovery mode and the staff ID of an ops account THEN replace that account's signInMethodRef with the new subject, end its sessions, and write a subject-replaced entry with no staff ID; the mode refuses any account that is not an ops account and is not reachable from the web."
    violation: "A test replaces the subject and finds the old identity refused and the new one accepted; the entry is in the log."
    source: "R-09; Q7 A"
  # ---------- BR10 Role checks ----------
  - id: BR10.1
    statement: "Every internal route and operation checks the caller's role before it reads any data, through one operation that also writes the access-log entry when the target is test-set data."
    category: authorization
    appliesTo: "authorize (combined role check and log), every C2 route"
    trigger: "any request to an internal route"
    logic: "IF the caller has no valid session THEN NOT_SIGNED_IN; IF the account is inactive or lacks every role the route allows THEN ROLE_DENIED; for test-set data the same operation writes the entry (allowed or denied) before it returns; only then is data read. requireRole remains for non-test-set routes."
    violation: "A test asks each route as each role and finds refusals before any read; no test-set route can be reached without the combined operation."
    source: "FR15.2; AC10.2.1; AC10.2.2; R-07"
  - id: BR10.2
    statement: "A support user can open support material and nothing else; they cannot open the rule library or test-set bills."
    category: authorization
    appliesTo: "support role"
    trigger: "a support user asks for a route"
    logic: "IF the route is not support material THEN ROLE_DENIED; the refusal on test-set data is logged (BR11.3)."
    violation: "A support user opening test-set bills is refused; AC10.2.2."
    source: "AC10.2.2; FR15.3"
  - id: BR10.3
    statement: "Who may propose each kind of change is fixed: a check state switch by ops; reference items, catalogue entries, labelling settings and imports by domain admin; promotion only through the promotion route by ops. Approval is by ops or domain admin."
    category: authorization
    appliesTo: "proposeChange, approveChange, setCheckLive"
    trigger: "a change is proposed or approved"
    logic: "IF the caller lacks the role for the target of any edit THEN refuse the whole change with ROLE_DENIED; approval roles are as BR3.1; the snapshot export, the access-log list and account management are ops only; the check list and the change log may be read by ops and domain admin."
    violation: "Domain admin switching a check state, or ops editing a reference item, is refused."
    source: "C2 x-roles; FR15.2"

  # ---------- BR11 The access log ----------
  - id: BR11.1
    statement: "Every access to test-set data writes an access-log entry before any data is returned, through the combined authorize operation."
    category: policy
    appliesTo: "authorize, test-set-quality"
    trigger: "a staff member reads, lists, writes or exports test-set data"
    logic: "IF test-set-quality is about to return test-set data THEN it first calls authorize with the staff ID, the role, the action, the target type and the target ID; authorize writes the entry (with its outcome) and returns success only when the write succeeded; the entry's time is the server's clock in UTC; a contract test in test-set-quality asserts that every route calls authorize first."
    violation: "A test with a failing log store finds no test-set data returned; AC10.2.3."
    source: "AC10.2.3; FR15.2; NFR7; R-07"
  - id: BR11.2
    statement: "An action that must be logged is refused when its entry cannot be written."
    category: constraint
    appliesTo: "logAccess and every logged action"
    trigger: "the log store fails"
    logic: "IF the entry cannot be written within the store time limit and its retries THEN return STORE_UNAVAILABLE and the action does not happen; nothing is held in memory to write later."
    violation: "With the log store down, a read of test-set data, an account change and a sign-in are all refused."
    source: "Q8 A"
  - id: BR11.3
    statement: "A refused attempt on test-set data is logged too, by the same authorize operation, with outcome denied."
    category: policy
    appliesTo: "authorize"
    trigger: "a role check fails on test-set data"
    logic: "IF a signed-in user is denied a test-set route THEN authorize writes an entry with action role-denied and outcome denied before it returns ROLE_DENIED; IF the entry cannot be written the refusal still stands."
    violation: "A denied support user shows in the log."
    source: "AC10.2.3; FR15.2; R-07"
  - id: BR11.4
    statement: "The access log is append-only. No operation edits or deletes an entry."
    category: constraint
    appliesTo: "AccessLogEntry"
    trigger: "any write to the log"
    logic: "IF a write is anything but adding an entry THEN it does not exist; the store account the app uses cannot update or delete log rows."
    violation: "A test finds no update or delete path and the store check shows no such right."
    source: "NFR7; ADR-012"
  - id: BR11.5
    statement: "An entry holds only IDs, snapshot labels and words from fixed lists. It never holds bill content, a name, an amount, a token or free text."
    category: validation
    appliesTo: "AccessLogEntry"
    trigger: "an entry is written"
    logic: "IF the action or target type is not on its fixed list, or the target ID is not an ID shape of the contracts unit or (for an export) a snapshot label, or is present where the action allows none, or is over 80 characters THEN refuse with VALIDATION_FAILED and write nothing; sign-in and sign-out name the staff session record ID, never the token."
    violation: "An entry with free text or a token is refused."
    source: "FR2.3; contracts BR1.4; R-07, R-08"
  - id: BR11.6
    statement: "The log also records sign-ins, refused sign-ins, sign-outs, account changes, snapshot exports and every reading of the log. Rule changes are in the change log, not here."
    category: policy
    appliesTo: "AccessLogEntry.action"
    trigger: "any of these happen"
    logic: "IF a sign-in, a refused sign-in, a sign-out, an account change, a snapshot export or a read of the access log happens THEN write an entry (a refused sign-in with no matching account has no staff ID)."
    violation: "Each action produces an entry in a test."
    source: "FR15.2; ADR-012; Applied directly"
  - id: BR11.7
    statement: "Only ops can read the access log."
    category: authorization
    appliesTo: "access log list"
    trigger: "the log is read"
    logic: "IF the caller does not hold ops THEN ROLE_DENIED."
    violation: "A domain admin is refused."
    source: "C2 /access-log"

  # ---------- BR12 Errors, limits and privacy ----------
  - id: BR12.1
    statement: "Every operation returns a Result with one of the registry's codes; a reason names the field or key and never carries a secret, a staff identity subject or a session token."
    category: constraint
    appliesTo: "all operations"
    trigger: "an operation fails"
    logic: "IF an operation fails THEN return the matching code from contracts: NOT_SIGNED_IN, ROLE_DENIED, MISSING_PROVENANCE, NOT_APPROVED, PROMOTION_REQUIRED, SCHEMA_VERSION_UNKNOWN, UNLISTED_FIELD, VALIDATION_FAILED, NOT_FOUND, STORE_UNAVAILABLE or INTERNAL; an unexpected fault is INTERNAL."
    violation: "A test greps error reasons for subjects and tokens and finds none."
    source: "contracts BR1.1 to BR1.6; NFR7"
  - id: BR12.2
    statement: "A store call has 5 seconds and up to 3 retries after 100, 200 and 400 ms; then the caller gets STORE_UNAVAILABLE."
    category: constraint
    appliesTo: "every store call"
    trigger: "a store call is slow or fails"
    logic: "IF a call takes over 5 s or fails THEN retry up to 3 times with those waits; IF it still fails THEN return STORE_UNAVAILABLE."
    violation: "A test with a slow store gets STORE_UNAVAILABLE, never a hang."
    source: "contracts time-limit table"
  - id: BR12.3
    statement: "The staff session token, the identity subject and the provider's tokens never appear in a URL, a log line, an error or the access log."
    category: constraint
    appliesTo: "all output"
    trigger: "anything is written out"
    logic: "IF a value is a session token, a subject or a provider token THEN it is kept out of logs and errors; the token travels only in the hbc_staff cookie, the store holds only its hash, and the subject only in the stored account."
    violation: "A log-scan test finds none of them."
    source: "contracts BR3.4; NFR7; R-08"
  # ---------- BR13 What this unit does not hold ----------
  - id: BR13.1
    statement: "rules-access holds no session-keyed data, so it is not a SessionDataOwner and nothing in it is deleted when a family's session ends."
    category: constraint
    appliesTo: "SessionDataOwner, session deletion"
    trigger: "a session ends"
    logic: "IF a session ends THEN session-privacy does not call this unit; the contracts test that every session-keyed entity belongs to an owner finds no entity of this unit."
    violation: "An entity here keyed by a session ID is a design error."
    source: "ADR-002; R-05"
  - id: BR13.2
    statement: "Catalogue growth from unmatched lines is done by hand by the domain admin; no unit feeds unmatched lines to rules-access in this build."
    category: policy
    appliesTo: "CatalogueEntry"
    trigger: "the catalogue needs a new entry"
    logic: "IF the domain admin wants to add an entry THEN they propose it as a change under BR2; nothing creates one automatically."
    violation: "No automatic catalogue write exists."
    source: "FR14.5; Applied directly"
```

## Rules Summary (derived from the rules above, after the second round of fixes)

| Group | Rules | What they cover |
|---|---|---|
| BR1 Items and provenance | BR1.1 to BR1.10 | Five provenance fields, owners, revisions, no deletion, in-force day, list shapes |
| BR2 Proposing a change | BR2.1 to BR2.7 | Change sets, reason and source, per-edit checks, whole-set approval, withdrawal |
| BR3 Approving a change | BR3.1 to BR3.6 | Approver roles, stale changes, self-approval with a reason, one version per approval |
| BR4 Check settings | BR4.1 to BR4.9 | Never live by ordinary change, stored shadow rows, retired checks, threshold ranges, switch now, promotion, data only |
| BR5 Snapshots and versions | BR5.1 to BR5.11 | Version numbers, labels, same label same content, snapshot content, file export and load |
| BR6 Import and launch | BR6.1 to BR6.7 | One import path, whole-file refusal, defaults, limits, the launch load |
| BR7 Review dates | BR7.1 to BR7.2 | Overdue list, no effect on reports |
| BR8 Labelling settings | BR8.1 to BR8.2 | Categories, threshold without a release |
| BR9 Accounts and sign-in | BR9.1 to BR9.9 | Verified sign-in, sessions, first account, account management |
| BR10 Role checks | BR10.1 to BR10.3 | Role before data, support limits, who proposes what |
| BR11 Access log | BR11.1 to BR11.7 | Log before data, fail closed, denied attempts, append-only, fixed vocabulary |
| BR12 Errors and limits | BR12.1 to BR12.3 | Result codes, store limits, no secrets in output |
| BR13 Not held | BR13.1 to BR13.2 | No session data; catalogue growth by hand |

## Assumptions & Open Questions

- AC8.5.1 names the domain admin role for switching a check between shadow and off, while C2 and BR10.3 give it to ops; the design follows C2.
- Whether a threshold change to a live check should demote it to shadow is open (BR4.8). The starting rule keeps it live with a warning, because AC8.1.1 lets an approved data change reach the next report without a release; the approver can ask for the stricter rule.
- The shape of a grievance-timeline value (a step name and a number of days) is the starting shape; findings-report's Functional Design confirms what its ladder needs, and any change is an additive contract note.
- The field by which the callback tells rules-access that an identity met the strong sign-in definition (BR9.1), the session length and the second factor are set in NFR Requirements (D-US4).
- The 50,000-edit limit (BR6.5) and the file size are starting values for NFR Design.
- A reference item's `version` is the revision the library assigns; the source's own edition (for example the month of an NPPA list) goes in the source field.

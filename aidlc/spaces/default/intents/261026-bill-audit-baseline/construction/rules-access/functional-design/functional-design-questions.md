# Functional Design Questions — rules-access (U9)

rules-access holds the rule library (check states and thresholds, reference lists, the standard catalogue, labelling settings) and the internal sign-in, roles and access log (`inception/units-generation/unit-of-work.md`, U9). It owns 4 stories: US8.4, US10.2, US8.1 and US8.2, and it holds the state side of US8.3, US8.5, US10.1 and US4.13 (`unit-of-work-story-map.md`). Its interface (C13), the staff API it serves (C2), the sign-in contract (C4) and the shapes it publishes are already fixed in `inception/contract-design/contract-summary.md` and in what bill-analysis already reads from a snapshot (`units/bill-analysis/model/snapshotContent.ts`).

Most of what this unit needs is settled upstream. Only the gaps below are asked.

## Already settled (not asked again)

- RuleLibrary holds data only, never check logic. A change to how a check works goes through a normal release (ADR-006, AC8.1.5).
- Every rule and reference item carries a source, effective dates, a version, an owner and a review date, and cannot be saved without all five (FR14.2, AC8.1.2, AC8.4.1). The owner is the builder or the founder (FR14.6, AC8.1.3).
- Every change records who, what, why and the source, and takes effect only once approved. The person who made a change may approve it, and that is logged as a self-approval (NFR15, D-US18, AC8.2.1 to AC8.2.4).
- Each approved change publishes a new library version. A run reads one pinned version, so a report being built when a change is approved finishes on one version (AC8.1.6, R-01).
- A check can be set live only with a promotion record from test-set-quality, and only through the promotion route. Shadow and off can be set from the internal tools. A new check is first saved as shadow (ADR-006, AC8.3.4, AC10.1.5).
- The standard catalogue is versioned, and an entry added is a change like any other (AC8.1.4).
- The clinically sensitive list is held in the labelling settings: ICU/HDU; OT & Procedure; Anaesthesia; Implants & Devices (the choice, not the price); Blood & Blood Products; and any finding that questions medical need. The Complex value threshold is unset at launch (ADR-010, FR8.16).
- Staff accounts exist only for the builder and the founder. Roles are ops, domain admin and support, each with least privilege (FR15.2). Families never use this unit (FR2.2).
- Staff sign in through an external identity provider that returns a verified identity and nothing else. The standard, provider and second factor are set in NFR Requirements (D-US4, C4, AC10.2.4). This design only needs a sign-in to be valid or not.
- The routes and the roles each may use are fixed in C2: a request without a staff session is refused, and each access to test-set data writes an access-log entry (AC10.2.1 to AC10.2.3).
- Money crosses every boundary as whole paise; a rule value that is a price is stored in paise (contracts BR2).
- The snapshot content bill-analysis reads is fixed: analysis settings, the catalogue fields it reads, abbreviations and keyword rules, NPPA ceilings, device caps, GST rates on ceilings, IRDAI Lists II to IV, item profile restrictions and typical consumable quantities (bill-analysis functional-spec section 16).
- The launch reference data is built from public sources (PRD D22); regulatory-change tracking is out of this build (US11.5).

Applied directly as design decisions (one sensible resolution each, listed in the artifacts):
- Reference items and catalogue entries are never deleted. An item that stops applying gets an end date; the history stays so that an old version can always be rebuilt.
- A change is proposed against the value an item has now. If the item has changed since, approval is refused (`NOT_APPROVED`, change already closed) and the change must be proposed again, so an approval never overwrites a value the approver did not see.
- A change that is not approved by its approver stays proposed; it never expires on its own and can be withdrawn by the person who proposed it.
- Catalogue and labelling-settings changes use the same propose and approve path as reference items. C2 lists only the reference-item route; the catalogue and labelling routes are an additive note to the contract.
- Promotion to live is its own recorded change. When test-set-quality calls `setCheckLive` with a promotion record, the library records a change whose reason and source are the promotion record, approved by the person who promoted, and publishes a new version at once. It is logged like any other self-approval.
- Until the first library version is approved, pinning a snapshot is refused with a clear error. It never returns an empty snapshot, because an empty one would run every check as if nothing were published.
- Catalogue growth from unmatched lines is done by hand by the domain admin, using what the quality dashboard and the test set show. No unit feeds unmatched lines to rules-access in this build.
- A staff session is either valid or not; its length, re-sign-in and the second factor belong to NFR Requirements.
- The rule snapshot file for the offline runner carries its own `schemaVersion` and a checksum. The loader refuses an unknown version or a file that does not match its checksum (C13).

## Q1. What counts as one change

A rule change today names one target and one new value (C13 `proposeChange`). Some real changes touch many items at once: loading the launch lists (hundreds or thousands of ceiling prices and catalogue entries), or the yearly revision of a whole price list. Every change must be approved and published as a version (NFR15), so the size of a change decides how much work an approval is and how many library versions pile up.

A. (Recommended) A change is a change set: one proposal carries any number of item edits of any kind, is approved or refused as a whole, and publishes exactly one new library version. The record shows each item's before and after. Reason: a whole list can be loaded or revised in one reviewed step, and one approval equals one version, which keeps version numbers meaningful.
B. One item per change, and a bulk load is thousands of separate changes. Reason: the simplest record, but approving a launch load item by item is not workable for one builder.
C. A change set may be approved item by item, so part of a set can go live. Reason: the finest control, but a half-applied price list makes a version that nobody reviewed as a whole.
X. Other (please specify)

[Answer]: A

## Q2. How the launch data and later whole-list updates get in

US8.4 requires the NPPA ceiling prices, device caps, IRDAI Lists II to IV and grievance timelines to be loaded with their source and version, and every item without all five fields to be rejected. The same need comes back whenever a list is revised. The internal screen in C2 adds one reference item at a time, which suits a single correction but not a list of hundreds.

A. (Recommended) One import path for both: a data file (JSON with its own `schemaVersion`; each item carries the five fields, and a list-level source and owner can be set once for the whole file) is imported through the internal tools as one change set (Q1 A). It goes through the same checks and the same approval as a hand edit, and a file with any bad item is refused whole with the list of bad items. The launch load is the first such import, run by the builder. Reason: the launch data is checked by the same rules as everything after it, and nothing is loaded by a side route that skips approval.
B. Launch data loaded by a one-off script that writes straight to the store. Reason: quick, but it bypasses the provenance checks and the approval log for the largest change the library will ever have.
C. Hand entry on the screen only, one item at a time. Reason: nothing new to build, but not workable for lists of this size.
X. Other (please specify)

[Answer]: A

## Q3. Which date decides the value that is used

Reference items have effective dates (from, to). NPPA, for example, revises ceiling prices on a set date, and a new price can be known weeks before it applies. A rule snapshot is pinned for each run and must give the same checks the same numbers every time it is used with the same version label (NFR6). So one has to decide which date picks the value when an item has more than one dated value.

A. (Recommended) The day the run is pinned. The snapshot holds each item's value in force on that day, so a future-dated price takes effect by itself on its start date, with no extra approval at that moment. The pinned snapshot carries that day with its version label (for example version 14 as of 2026-04-01), so asking for the same label later rebuilds the same snapshot. Reason: a price loaded in March for 1 April starts on time without anyone being at the keyboard, and the label still fixes the content for reproducibility.
B. The day the change is approved. Nothing starts or stops by date; someone must propose a follow-up change on the start date, and that follow-up is its own version. Reason: the version label alone fixes the content and there is no dated logic, but an NPPA revision then depends on someone remembering to act on the day.
C. The service dates on the bill. Each line is priced with the value in force on its own service date. Reason: the most exact for older bills, but the snapshot would have to hold every dated value and bill-analysis would have to choose per line, which changes a unit that is already built.
X. Other (please specify)

[Answer]: A

## Q4. What happens when an item's review date passes

Every item has a review date (FR14.2). Nothing in the requirements says what an overdue date does: it could be only a reminder, or it could stop the item being used. An item that stops being used silently turns the checks that depend on it into "could not run" for every family.

A. (Recommended) An overdue item keeps working and is listed as overdue in the rule tools (a list the domain admin and ops can open, sorted oldest first). Reports and the snapshot are unchanged. Reason: a missed review date should be seen, but it should not quietly switch off checks that families rely on. The end date, not the review date, is what stops an item.
B. An overdue item is left out of the snapshot, and the checks that need it record "could not run". Reason: nothing out of date is ever used, but one forgotten date can remove several checks from every report.
C. An overdue item is used, and the report adds a line saying that the data is overdue for review. Reason: it is honest with the family, but it exposes internal housekeeping in a family-facing report and adds wording that the wording guard must cover.
X. Other (please specify)

[Answer]: A

## Q5. Where the list of checks and the allowed threshold values come from

Checks are code in bill-analysis, but each check's state and thresholds are data here (ADR-006). The library therefore needs a row for every check in the code, and it needs to know which thresholds a check has and what values are sensible (a typing slip of 100 times in a tolerance would otherwise change every report). The dependency map does not let rules-access read bill-analysis's code, and a new check always needs a release (AC8.1.5, AC8.3.4).

A. (Recommended) The list of checks is declared in the contracts unit: each check's ID, family, name, and each threshold it reads, with its type, unit and allowed range. Bill-analysis and rules-access both read that one list, and adding a check means adding it there in the same commit as the check's code (D-CD4). When a library version is published, any declared check without a row gets one in shadow state through a logged, system-made change; a library row for a check that is no longer declared is shown as retired and left out of the snapshot. A threshold change outside its declared range is refused. Reason: one source of truth with no new unit dependency, new checks arrive as shadow by construction (AC8.3.4), and nonsense values are caught before approval.
B. rules-access keeps its own free-form list of check IDs and thresholds, entered as data, and bill-analysis treats an unknown or missing check as off. Reason: no change to contracts, but the two lists can drift apart and nothing checks the values.
C. rules-access reads the check list from bill-analysis directly. Reason: always in step, but it adds a unit dependency that the approved dependency map does not have.
X. Other (please specify)

[Answer]: A

## Q6. How switching a check to shadow or off fits with approval

NFR15 says every rule change is approved before it takes effect. The staff API in C2 answers a state switch with "change proposed, awaits approval". But US8.5 says the point of the screen is to pause a check without a release, and AC8.5.1 says the next report follows the new state. With two staff who may approve their own changes, the two readings differ only in how many steps it takes to pause a check that is giving wrong findings.

A. (Recommended) A state switch is an ordinary change (proposed, approved, logged, new version), and the tool offers "switch now": the same person proposes and approves in one action, recorded as a self-approval with a reason they type. The approval step is still recorded and checked. Reason: it keeps NFR15 and AC8.5.1 both true, and pausing a check takes one action without a special route around approval.
B. Switching down (live to shadow or off) takes effect at once and is approved afterwards; switching up (off to shadow) needs approval first. Reason: the fastest way to stop a bad check, but it breaks the rule that nothing takes effect before approval.
C. Every switch is proposed and then approved as a second action, even by the same person. Reason: the strictest reading, but pausing a bad check takes two actions every time.
X. Other (please specify)

[Answer]: A

## Q7. How staff accounts are created, given roles and ended

Staff accounts exist only for the builder and the founder, with the roles ops, domain admin and support (FR15.2). The sign-in provider returns a verified identity, and rules-access maps it to a staff account (C4). Nothing yet says who creates an account, how a person gets a role, or what happens when someone leaves, and a wrong answer here is a way into redacted real bills.

A. (Recommended) The identity provider's identity is matched to an account that already exists in the library store; an identity with no account is refused. The first ops account is created once by the builder through a set-up command (not through the web). After that only a signed-in staff member with the ops role can add an account, give or remove a role, or deactivate an account, and each of these is an access-log entry. An account is never deleted, only deactivated, so the log still names who did what. Reason: nobody can sign themselves in, every change to access is recorded, and the history of who did what is kept.
B. Accounts are created on first sign-in for any identity the provider confirms, with no role until an ops person grants one. Reason: less set-up, but the store then fills with accounts nobody asked for, and a provider misconfiguration would create accounts for strangers.
C. Accounts and roles are fixed in configuration and change only with a release. Reason: nothing can be changed from the web, but adding or removing a person needs a deployment.
X. Other (please specify)

[Answer]: A

## Q8. What happens if the access log cannot be written

Every access to test-set data must write an access-log entry (AC10.2.3, FR15.2). The owning unit (test-set-quality) calls `logAccess` as it reads. If the log store is down, the access can either go ahead with no record or be refused.

A. (Recommended) Refuse: if the entry cannot be written within the store time limit, the access is refused with `STORE_UNAVAILABLE` and nothing from the test set is shown. The log is append-only, with no edit or delete in the tools. Reason: an unlogged look at redacted real bills is exactly what the log exists to prevent, and the cost of refusing is only that staff try again in a moment.
B. Allow the access, keep the entry in memory and write it when the store returns. Reason: staff are never blocked, but an entry is lost if the process stops before the store returns, and the access has already happened.
C. Allow the access and raise an alert. Reason: simple, but it accepts an access with no record.
X. Other (please specify)

[Answer]: A

## Summary of answers

Answers used for the rules-access design:

- Q1, what counts as one change: a change set. One proposal carries many item edits, is approved or refused as a whole and publishes exactly one library version (A).
- Q2, how data gets in: one import path. A data file is imported as one change set through the internal tools with the same checks and approval as a hand edit; the launch load is the first import (A).
- Q3, which date decides the value: the day the run is pinned. The version label carries that day, so the same label rebuilds the same snapshot, and a future-dated value starts by itself (A).
- Q4, overdue review dates: the item keeps working and is listed as overdue in the rule tools (A).
- Q5, the list of checks and threshold ranges: declared once in the contracts unit and read by bill-analysis and rules-access. A declared check with no row gets a shadow row on publish; a retired check is left out of the snapshot; out-of-range threshold changes are refused (A).
- Q6, switching a check to shadow or off: an ordinary change, with a "switch now" action in which the same person proposes and approves it, recorded as a self-approval with a typed reason (A).
- Q7, staff accounts: only accounts that already exist can sign in; the first ops account is made once by a set-up command; then only ops can add an account, change roles or deactivate it, all logged; accounts are deactivated, never deleted (A).
- Q8, access log failure: the access is refused with `STORE_UNAVAILABLE`, and the log is append-only (A).
- Applied directly: the settled points and the design decisions listed under "Applied directly as design decisions" above.

## Assumptions & Open Questions

- The identity standard, provider and second factor for staff are set in NFR Requirements (D-US4), not here.
- How long access-log entries are kept (they hold staff IDs, times, actions and test bill IDs, never bill content) is decided with NFR Requirements.
- The rule library store technology is chosen with hosting (OQ2).

## Consolidated Summary Confirmation

Does this all look correct before I generate the artifact?

- Looks correct
- Request changes

[Answer]: Looks correct

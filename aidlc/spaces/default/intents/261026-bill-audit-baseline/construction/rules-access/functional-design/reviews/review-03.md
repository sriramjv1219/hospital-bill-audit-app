## Review

**Verdict:** READY
**Reviewer:** aidlc-architecture-reviewer-agent
**Date:** 2026-12-02T06:35:45Z
**Iteration:** 3

### Findings

Paths below are relative to `aidlc/spaces/default/intents/261026-bill-audit-baseline/construction/rules-access/functional-design/`.

| ID | Severity | Location | Finding | Required action | Status |
|---|---|---|---|---|---|
| R-01 | Critical | functional-spec.md > W1; rules.md > BR4.2, BR4.3, BR5.3, BR5.5 | Snapshots read stored rows only, pinning never writes, and the declaration sync is now an ordinary staff-made change, so the same label rebuilds the same content and BR2.2, BR3.1, BR3.3 and BR1.2 apply to it. | None. | Resolved |
| R-02 | Major | rules.md > BR1.5, BR1.6, BR1.9 | One resolution order, one end mechanism, revival and corrections are consistent. | None. | Resolved |
| R-03 | Major | entities.md > Stored to published mapping; rules.md > BR1.7, BR1.8, BR5.4, BR5.11 | The mapping agrees with `CatalogueEntryAsRead`, `CatalogueContent`, `ReferenceItems` and the `versionLabel` pattern. | None. | Resolved |
| R-04 | Major | entities.md > SharedVocabulary, AnalysisSettingDeclaration; functional-spec.md > section 15 | Vocabularies and the analysis-setting declaration live in contracts. | None. | Resolved |
| R-05 | Major | rules.md > BR1.10 | An overdue inherited review date is replaced by the effective-from day plus 365 days, so BR1.3 no longer blocks switches or promotions. | None. | Resolved |
| R-06 | Major | rules.md > BR4.1, BR4.8 | A threshold change on a live check is allowed and keeps its promotion record. | None. | Resolved |
| R-07 | Major | rules.md > BR9.1, BR10.1, BR11.1, BR11.3, BR11.5 | Combined authorize operation, outcome and sign-in order are defined. | None. | Resolved |
| R-08 | Major | entities.md > StaffSession; rules.md > BR9.2, BR12.3 | Token hash plus a separate non-secret session record ID. | None. | Resolved |
| R-09 | Major | rules.md > BR9.3, BR9.9 | Atomic first account, recovery mode, absent staff ID for the set-up command. | None. | Resolved |
| R-10 | Minor | rules.md > BR4.7 | ID shape check and lint rule. | None. | Resolved |
| R-11 | Minor | rules.md > BR5.9 | Canonical serialisation; claim limited to damage detection. | None. | Resolved |
| R-12 | Minor | rules.md > BR3.2 | Approval re-validates and closes as stale with invalid-since. | None. | Resolved |
| R-13 | Minor | rules.md > BR6.6, BR5.4; functional-spec.md > W6, section 13 scenario 1 | The launch paragraph and scenario 1 now add the labelling settings as a separate ordinary change before the first pin and take the check rows from the sync. | None. | Resolved |
| R-14 | Minor | functional-spec.md > Assumptions, CN-14; rules.md > BR4.9 | Role difference recorded, response change noted, data-only rule stated. | None. | Resolved |
| R-15 | Minor | rules.md > BR4.8; functional-spec.md > Assumptions & Open Questions | Whether a threshold change demotes a live check is an open point for the human approver by design. | Approver decision at the gate, then record it as a rule before Code Generation. | Unresolved |
| R-16 | Major | rules.md > BR4.2, BR4.3, BR5.5, BR1.10; functional-spec.md > W1 | The sync is a staff-made change run inside approvals, by an ops action and by the builder's deploy step; pinning never writes; the first version comes from the launch load. | None. | Resolved |
| R-17 | Major | rules.md > BR1.10 | An inherited review date that is before today is replaced. | None. | Resolved |
| R-18 | Major | entities.md > mapping; functional-spec.md > W1 step 5, section 15 | `grievanceTimelines` is an optional field of the shared `ReferenceItems` and is in the mapping and the change note. | None. | Resolved |
| R-19 | Minor | entities.md > Stored to published mapping | Abbreviations and keyword rules map to the catalogue. | None. | Resolved |
| R-20 | Minor | rules.md > BR1.9; functional-spec.md > scenario 19 | A correction keeps the corrected revision's start day, in agreement with scenario 19. | None. | Resolved |
| R-21 | Major | rules.md > BR4.2 (a), BR3.5, BR6.6; entities.md > LibraryVersion.changeId (unique, one-to-one), RuleChange.kind, proposedBy; functional-spec.md > scenario 1 | BR4.2 (a) has the sync add missing rows "to the same version as the approved change" and calls each sync "a normal change" with its own typed reason, while `LibraryVersion` holds exactly one unique `changeId` and BR3.5 publishes one version per approval. A sync that rides in an approval is either extra edits in the approved change (then its kind, source and why are those of that change, and the edits were not checked at proposal) or a second change in the same version (which the one-to-one relationship forbids). BR6.6 also says the check rows "already exist" from the sync, while scenario 1 has the first approval create them. | Decide and state one shape: the sync edits are added to the approved change as extra edits (say how they are checked and how BR3.2 treats them), or the sync is a separate approval that publishes its own version. Align LibraryVersion, BR3.5, BR6.6 and scenario 1 with it. | New |

### Validation Tool Results

| Tool | Result | Interpretation |
|---|---|---|
| traceability.json parse and BR cross-check | PASS: valid JSON; 78 BR ids in rules.md; every cited BR exists; every rule is cited. | Structural traceability is sound. |
| Cross-references (W1, W6, scenarios 1, 8, 19, 20, section 15, entities mapping, BR1.9, BR1.10, BR4.2, BR4.3, BR5.4, BR5.5, BR6.6) | PASS with one exception. | Exception: R-21. |
| Existing-code compatibility (`snapshotContent.ts`, `shapes.ts`, `kinds.ts`) | PASS | The mapping matches `CatalogueEntryAsRead`, `CatalogueContent` (abbreviations and keyword rules) and `ReferenceItems`; the added optional `grievanceTimelines` is recorded as an additive contract change. |

### Summary

All prior Critical and Major findings are resolved: pinning never writes, the sync runs as staff-made changes, review dates, grievance timelines and corrections are consistent. One Major remains (R-21, how a sync rides in an approval against the one-change-per-version model), which is within the allowed two, so the verdict is READY; R-15 stays for the approver.

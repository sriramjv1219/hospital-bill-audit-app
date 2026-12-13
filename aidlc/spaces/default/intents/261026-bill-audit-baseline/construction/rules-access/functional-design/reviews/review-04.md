**Reviewer:** aidlc-architecture-reviewer-agent
**Verdict:** READY
**Date:** 2026-12-10T14:41:12Z
**Iteration:** 1

Scope: entities.md, rules.md, functional-spec.md and traceability.json of rules-access (U9), read against unit-of-work.md, the story map, requirements.md, components.md and contract-summary.md. The unit is built and the design was kept unchanged after the backward jump, so findings are judged as "would a builder have had to guess, and does the design still agree with the current contracts". I did not open sibling-unit files. The bill-analysis section 16 snapshot-shape claims (R-09 below) could not be spot-checked because the scope hook refused that file; they are recorded as a question.

Every finding is Major or Minor. No finding makes the design unbuildable or unsafe on its own: the core model (immutable revisions, change sets, one version per approval, label = number plus day, fail-closed access log) is coherent and traceable end to end.

### Findings

**R-01 | Major | rules.md BR4.2(a) and BR3.5 against entities.md LibraryVersion and RuleChange (and contract-summary.md C2 /rules/declaration-sync)**
Defect: BR4.2 says the declaration sync "runs inside every approval, adding the missing rows to the same version as the approved change", as "an ordinary change" of kind declaration-sync. LibraryVersion is 1-to-1 with one RuleChange (`changeId` unique; BR3.5 "exactly one new library version"). Two readings are possible and both break a stated rule. (a) The sync rows are added to the approved change's own edits: that edits a change the approver did not see (BR3.2 says an approval never applies a value the approver did not see) and mutates a record that BR2.7 calls closed. (b) The sync is a second RuleChange in the same version: that breaks the 1-to-1 and the unique `changeId`. Scenario 1 (launch load) relies on this same-version behaviour. The current contract-summary (CN-16, C2 `/rules/declaration-sync`) says the sync is "its own approval and library version, or none when nothing differs", so this design also disagrees with the current contract.
Suggested fix: state that the sync is always its own change and its own library version (run before or right after the approval, never inside it), or amend LibraryVersion to allow an ordered list of changes and say which record the approver's edits and the sync rows belong to. Align BR4.2, BR3.5, scenario 1 and W3 with CN-16.

**R-02 | Major | rules.md BR4.8 and the matching open point; team.md testing posture**
Defect: BR4.8 lets an ordinary change alter the thresholds of a live check and keep it live with the old promotion record, and leaves "whether such a change should demote the check" to "the approver of this design". The design is now approved unchanged, so the decision is still open inside a rule. It also sits against the affirmed team practice that the accuracy check runs "on every change to prompts, models or rules": a threshold is a rule, and the check keeps showing families "Likely error" findings on values whose measured accuracy is stale. The only mitigation is a warning to the proposer.
Suggested fix: record a decision. Either demote to shadow on any threshold change to a live check (then BR4.1 and BR4.8 both change), or keep it live and add an explicit overdue-accuracy marker (a "re-measure" item in the overdue list and the check list) with the founder's recorded acceptance. Remove the open-ended sentence from the rule logic.

**R-03 | Major | rules.md BR3.6 and BR12.1; functional-spec.md W3 and the error table in section 14 (against contract-summary.md CN-13, CN-14, CN-15, C2 error list)**
Defect: Concurrency is specified only as "applied one at a time in a fixed order" with no mechanism, wait limit or failure result, although BR3.5 depends on a gap-free version counter. The current contract adds `LIBRARY_BUSY` (409, the library lock not free in 30 s), `STEP_UP_REQUIRED` (401, a recent second factor for approve, switch now, sync and export), `RATE_LIMITED` and `ORIGIN_REJECTED`. BR12.1 lists a closed set of codes that omits all four, and W3, W4, W7 and the section 14 table have no step-up or lock-busy outcome. A builder following BR12.1 literally would have no code for a contended approval.
Suggested fix: add a library write lock (what it covers, the 30 s wait, `LIBRARY_BUSY` on timeout, nothing applied) to BR3.6 and W3; add the four codes and the step-up gate to BR12.1, the W3, W4, W7 steps and the error table, or state explicitly that the route layer owns them and BR12.1 is the list of codes this unit's operations return.

**R-04 | Major | rules.md BR4.1 (and BR4.7, entities.md CheckDefinition.promotionRecordId)**
Defect: the live-gate invariant (AC10.1.5, ADR-006) is the most safety-relevant rule in the unit, but BR4.1's wording leaves a gap. It refuses "a replace on a live check [that] changes state to live with a promotion record other than the one it has". A replace that keeps state live (so it does not "change state") and supplies a different, or fabricated, `promotionRecordId` is not clearly refused, and the revision "in force" test can differ from the highest revision when a future-dated revision is pending. BR4.1 also has no carve-out naming kind promotion, so the rule as written would refuse the promotion route's own edit, and BR3.2 re-runs BR4 at approval. Finally BR4.7 checks only the shape `prm_` plus 22 characters, with no uniqueness or replay rule, so a well-formed made-up ID passes; the only other control is a lint rule.
Suggested fix: state three things. Any ordinary replace on a live check must carry the previous `promotionRecordId` unchanged and cannot set or alter it. BR4.1 and BR4.7 compare against the highest revision as well as the revision in force. Kind promotion is the one path that may write live and a new promotion ID, and a promotion ID may be used once (or is recorded insert-only with the check, as CN-16's `check_promotions` table does).

**R-05 | Minor | entities.md CheckDefinition.relationships, functional-spec.md section 16 diagram**
Defect: CheckDefinition to CheckDeclaration is given as "1..1", and the diagram draws `CheckDeclaration ||--o| CheckDefinition`. A declaration has many stored revisions, and a retired check (BR4.3) has revisions but no declaration, so neither cardinality holds. `LibraryVersion ||--|| RuleChange` also contradicts RuleChange's 0..1 to LibraryVersion (a proposed change has no version).
Suggested fix: CheckDefinition to CheckDeclaration "0..1 by checkId (absent once retired)", CheckDeclaration to CheckDefinition "1 to many revisions", RuleChange to LibraryVersion "0..1".

**R-06 | Minor | rules.md BR4.3 and the check-state machine (functional-spec.md section 5)**
Defect: a retired check whose ID is declared again is not covered. BR4.2 adds rows only for a declared check "that has none", BR4.3 refuses edits to a retired check, and the state machine has no retired-to-shadow transition, so the check stays retired forever. The current contract (CN-16) already returns a `revived` count from `syncDeclarations`.
Suggested fix: add a rule and a state-machine row: the sync adds a shadow revision (not ended, thresholds at starting values) for a stored check that is declared again.

**R-07 | Minor | rules.md BR6.5 and BR2.1; functional-spec.md section 7 (against contract-summary.md C2 /rules/reference-items, /rules/changes, CN-16)**
Defect: the design allows 50,000 edits per change set on the web routes and a file import by a domain admin. The current C2 and CN-16 cap route change sets at 2,000 edits (`MAX_ROUTE_EDITS`) with a 4 MiB body, and the large launch load is a builder command. The design also gives no route-level cap or body limit.
Suggested fix: note in BR6.5 and W6 that the 50,000 limit applies to the builder's set-up import and the route limit is 2,000, matching C2.

**R-08 | Minor | functional-spec.md W1 and rules.md BR5.5 and BR12.2 (against contract-summary.md CN-13)**
Defect: C13 `pinSnapshot` now returns `{ snapshot, usedFallback }` for a "one-hour fallback of the store-down case". The design says a store failure gives `STORE_UNAVAILABLE` and the job fails with a retry; it describes no fallback, no staleness limit and nothing about what a run records when a fallback label is used. Note that a fallback label must still rebuild byte for byte (BR5.3).
Suggested fix: add the fallback to W1 and BR5.5 (what is cached, one hour, where the flag is recorded), or state that it is a case-processing concern outside this unit and align the contract note.

**R-09 | Minor | rules.md BR5.4 and BR1.8 (analysis settings); entities.md AnalysisSettingDeclaration**
Defect: the declaration sync stores starting rows for checks only. A new `AnalysisSettingDeclaration` (starting value) added by a release has no equivalent sync, and BR5.11 validates proposals only, not the effect of a release. If the shared `AnalysisSettings` shape needs every declared key, `pinSnapshot` would fail or produce a snapshot bill-analysis cannot parse until someone imports the new setting. I could not confirm the shape from bill-analysis section 16 (outside this review's file scope).
Suggested fix: either extend the declaration sync to analysis settings (with the same starting-value rows) or state that bill-analysis defaults a missing setting and the snapshot omits it.

**R-10 | Minor | rules.md BR1.6, BR1.9 and ItemEdit (entities.md)**
Defect: nothing refuses a replace or end whose `effectiveFrom` or `endOn` is earlier than the in-force revision's start day. Such a revision publishes a version but is silently shadowed and changes nothing, and the approver believes it did. `end` on `labelling-settings` is not forbidden by an ItemEdit rule, although LabellingSettings has no `ended` attribute (BR1.5 says only "replaced").
Suggested fix: add to BR2.3 a refusal of edits that would never be in force, and of `end` on labelling settings.

**R-11 | Minor | rules.md BR1.10 and BR7.1**
Defect: a switch, promotion or sync replaces an overdue inherited review date with today plus 365 days. The overdue signal for that check is cleared without anyone reviewing it, which weakens FR14.2's review-date purpose for the most important items (check settings).
Suggested fix: keep the overdue date visible (for example a separate "last reviewed by a person" field) or log the reset as an explicit line in the change record shown in the overdue list.

**R-12 | Minor | functional-spec.md W7 and rules.md BR5.9, BR11.6**
Defect: W7 lists "log an export entry first" as step 3, after the file is written, contradicting its own word "first", BR11.2 and CN-13 (logged first). BR5.9 serialises "arrays in the order of their keys", which is ambiguous for arrays where order has meaning (keyword lists, synonyms, hospital codes), and the checksum depends on it.
Suggested fix: reorder W7 (pin, log, write) and state that only arrays of keyed items are sorted and value lists keep their stored order, or are sorted by value.

**R-13 | Minor | entities.md (Assumptions, SnapshotFile, AccessLogEntry) against CN-15 and CN-16**
Defect: entities.md says the log keeps entries and "never deletes them", while retention is left open and the current contract has an `access-log-retention` job, an `anonymised` marker and an anonymise operation for deactivated accounts. `CheckSetting`, `LabellingSettingsShape`, `PromotionId`, `ChangeId`, `StaffSessionId`, `AccessLogId` and `PromotionRecord` are used as types but not defined in this file; BR12.1's list also names no code for a refused sign-in whose log entry cannot be written.
Suggested fix: add a note that retention and anonymisation are set in NFR Requirements and change the "never deletes" sentence to match; point each undefined type at its owner (contracts C6 or test-set-quality); say which code a sign-in returns when the log write fails (BR11.2 suggests `STORE_UNAVAILABLE`).

**R-14 | Minor | traceability.json and rules.md BR4.1, BR4.2, BR4.5, BR4.6, BR4.7, BR8.2, BR6.6**
Defect: the JSON parses, every one of the 78 rules appears in coverage or reverse exactly once, and every coverage target resolves. But `upstream_ids` lists only AC8.1, AC8.2, AC8.4 and AC10.2 criteria, while the rules cite AC8.3.4, AC8.5.1, AC8.5.2, AC10.1.5, AC10.1.6 and AC4.13 as sources and the spec says the unit covers "the state side" of US8.3, US8.5, US10.1 and US4.13. The reverse entries for those rules say "no acceptance criterion of its own in this unit's stories", which contradicts their own source fields. `AC4.13.x` in BR8.2 is a placeholder, not an ID. The AC8.5.1 role disagreement (the story names domain admin, C2 and BR10.3 name ops) is disclosed in the open points but not shown in the traceability.
Suggested fix: add those AC IDs to `upstream_ids` with coverage targets (and a note for AC8.5.1), and replace `AC4.13.x` with the real ID.

**R-15 | Minor | functional-spec.md section 15 and the Sources lists**
Defect: section 15 still says the changes are "entered as change notes ... with this unit's build (Bolt for rules-access)", while contract-summary.md now carries CN-13 to CN-16 (and CN-18, CN-21 that touch this unit). Several shape names (`StaffSessionId` prefix, `ACCESS_LOG_CHANNELS`, step-up, `switchCheckState`, `syncDeclarations`, `anonymiseAccount`) exist in the contracts but not in this design. The design is therefore a faithful record of intent, not of the built interface.
Suggested fix: add a short "as built" pointer to CN-13 to CN-16 in section 15 and list which operations and codes the design intentionally leaves to NFR Requirements and Design.

### Check results

| Check | Result | Note |
|---|---|---|
| required-sections | Pass | Sources and Assumptions & Open Questions present in all three markdown files; one fenced yaml source-of-truth block each in entities.md and rules.md; spec carries mermaid ER view with derived-view note |
| upstream-coverage | Pass with notes | AC8.1.x, AC8.2.x, AC8.4.x, AC10.2.x covered or explicitly Deferred or N/A (AC10.2.5, AC10.2.6); AC8.3.4, AC8.5.x, AC10.1.x, AC4.13 cited by rules but not tracked (R-14) |
| traceability | Pass with notes | JSON valid; 78 rule IDs in rules.md, 78 accounted for across coverage and reverse with no overlap, no unknown IDs; inconsistencies in R-14 |
| linter | Not applicable | Markdown and JSON only; no code under review |
| type-check | Not applicable | No code under review; undefined type names noted in R-13 |
| contract-summary agreement | Drifted in places | R-01, R-03, R-06, R-07, R-08, R-13, R-15 are the points where this design disagrees with, or is silent on, the current contract-summary.md (CN-13 to CN-16) |

### Summary

The design is coherent and implementable: immutable revisions, whole-set approval, one version per approval, determinism of a label from stored rows only, fail-closed logging and role-before-data are all stated with traceable rules, and the built unit shows they can be implemented. The four Major findings (same-version declaration sync versus one change per version, the unresolved live-check threshold rule, unspecified approval concurrency with missing contract codes, and a loophole in the live-gate wording) are clarifications of statements that contradict each other or the contract rather than reasons the design cannot be built, and the Minor findings are mostly drift from CN-13 to CN-16. Verdict is READY under this review's rule that NOT-READY is reserved for Critical issues; the Major items should be recorded as design notes or accepted risks at the gate.

READY

## Review

**Verdict:** READY
**Reviewer:** aidlc-architecture-reviewer-agent
**Date:** 2026-12-06T15:55:49Z
**Iteration:** 2

### Findings

| ID | Severity | Location | Finding | Required action | Status |
|---|---|---|---|---|---|
| R-01 | Major | aidlc/spaces/default/intents/261026-bill-audit-baseline/construction/accuracy-runner/nfr-requirements/security-requirements.md > NFR4.6 (and NFR4.1, NFR4.2) | NFR4.6 now gives a value for every empty denominator: precision 0 with no findings, `missedIssueRate` 0 with `billsWithError` 0 meaning "not measured", an empty format figure 0 and flagged in the run log, and a bill with no labelled lines left out of `perBill`. These values fit the C5 `fraction` fields, which allow no null. The gate rule (10 bills with the error, 30 without; a reading figure counts only when `perBill` holds bills of that format) is handed to U10 and listed under Open Questions with an owner. Each case has a unit test. | None. | Resolved |
| R-02 | Major | security-requirements.md > NFR7.6; tech-stack-decisions.md > TS-1, TS-2 | The host-side launcher now reads the commit and the clean flag where the repository is. It passes the commit as a build value, tags the image with it, and the run log records commit, image ID and clean flag. This resolves the container-has-no-`.git` contradiction. A dirty checkout is allowed only because every run is synthetic, and NFR9.1 makes the later real-bill change add the refusal. The launcher test covers the commit, the flag and the tag. | None. | Resolved |
| R-03 | Major | security-requirements.md > NFR7.2, NFR9.1, Where it runs | The self-asserted marker and the "home recorded in settings" input are gone. A bill runs only if it regenerates byte-for-byte from the deterministic generator built into the image. I checked `scripts/synthetic-bills/`: the PDF writer has no dates or IDs, and the photo noise uses a seeded mulberry32 generator, so regeneration is feasible. The runner has no real-bill path, so the stricter rule is a superset of the confirmed Q1a A ("refuses real bills until a home outside the assistant's reach is recorded"). It refuses them always in this build, and the later reviewed change is gated on the home and on the data-residency decision. This honours the confirmed answer and makes the FR16.13 claim stronger. The spec says plainly that tests prove the refusal logic and only a human decision proves location. One residual gap is recorded as R-09. | None for R-03. See R-09. | Resolved |
| R-04 | Major | security-requirements.md > NFR7.5; Not covered here; Assumptions & Open Questions | The U10 and contracts-unit dependency is now stated: hash the raw uploaded bytes before parsing, keep and show the fingerprint (an additive C2 field recorded as a contract change note), and record the founder's comparison at promotion. It appears in Not covered here and in Open Questions with owner U10. It is still unconfirmed by U10, but it is flagged, owned and dated "when U10 is designed". That is enough at the NFR stage. | None. | Resolved |
| R-05 | Minor | security-requirements.md > NFR4.1; tech-stack-decisions.md > TS-5 | Matching is now one to one. Extra read lines are counted and listed but do not change `lineAccuracy`, and the trial's function is changed so both use the same definition. Tests cover the duplicate-line and extra-line cases. | None. | Resolved |
| R-06 | Minor | security-requirements.md > NFR6.1; tech-stack-decisions.md > TS-7 | Key order is now fixed (sorted keys for every object). The real reader is run twice in the container test. The claim narrows to identical check figures, with reading figures within a tolerance, if the reader proves non-repeatable. | None. | Resolved |
| R-07 | Minor | security-requirements.md > NFR7.1; tech-stack-decisions.md > TS-2 | The reader is a separate process inside the container with a wiped `tmpfs` temporary area. Model checksums are checked at container start, and NFR Design sets the limits. This matches bill-analysis NFR7.5 and TS-8. | None. | Resolved |
| R-08 | Minor | security-requirements.md > NFR4.2, NFR8.2 | NFR4.2 now says the finding class is taken at promotion from the snapshot named by `ruleLibraryVersion`. NFR8.2 says only the result file leaves, picked by name, and that the fingerprint is the check. | None. | Resolved |
| R-09 | Minor | security-requirements.md > NFR7.2 versus the STRIDE "Tampering: rule snapshot and label files" row | NFR7.2 compares only the regenerated pages and the answer key to the folder. The LabelledBill issue labels and the coverage labels (State, hospital type, procedure, capture quality) are not in the byte comparison. They decide the check figures NFR4.2 produces and the NFR4.4 coverage counts, which feed the promotion decision. The STRIDE row says the synthetic proof "covers the label files". The two statements disagree, and a changed issue label would not be refused. | Extend the NFR7.2 regeneration comparison to every label file, including LabelledBill and the coverage labels. Add a test where one changed issue label is refused. Or narrow the STRIDE row to say which files the proof covers. | New |

### Validation Tool Results

| Tool | Result | Interpretation |
|---|---|---|
| traceability.json parse | PASS: parses, with keys stage, unit, upstream_ids and coverage | Valid JSON. |
| NFRx.y citations versus security-requirements.md | PASS with one note: every cited sub-ID exists, and every defined sub-ID is cited. The one non-resolving string is "NFR21.1", inside the NFR21 N/A reason and referring to the contracts unit's own requirement | Not a broken reference. |
| required-sections, upstream-coverage | Not run as engine sensors. Sources, Assumptions & Open Questions, and the NFR1 to NFR21 coverage rows are present by inspection | No gap found. |
| linter, type-check | N/A for documents | None. |

### Summary

All eight prior findings are resolved. The empty-denominator values, the launcher-side code version and the cross-unit fingerprint handoff are now specified and testable. The regeneration proof is checkable against the deterministic generator and honours the confirmed Q1a A. One minor gap is new (R-09): the synthetic-origin proof does not cover the issue and coverage labels, though the STRIDE row says it does. It does not block READY.

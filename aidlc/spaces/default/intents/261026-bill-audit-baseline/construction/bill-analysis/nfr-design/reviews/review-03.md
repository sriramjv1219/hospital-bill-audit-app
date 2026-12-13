**Reviewer:** aidlc-architecture-reviewer-agent
**Verdict:** READY
**Iteration:** 1
**Date:** 2026-12-10

### Findings

All findings are Minor. No Critical or Major issue was found.

**R-01 (Minor).** File: nfr-design/security-design.md, section 2 (isolated reader process) and section 4 (input checks).
Defect: The only bound on page input is 25,000,000 bytes plus a leading-bytes type check. A small, highly compressed image or a hostile PDF (a decompression bomb, or an enormous pixel size) can exhaust the memory of a reader process. The 120 s attempt limit and recycling catch a hang, but not an out-of-memory kill that takes the worker host's share with it. The per-process memory limit is only deferred to Infrastructure Design in logical-components.md.
Suggested fix: Add a maximum pixel size (width x height) and a maximum PDF page-object size to the section 4 checks, and state in section 2 that a per-process memory cap is a hard pass condition of the reader trial.

**R-02 (Minor).** File: nfr-design/security-design.md, section 3 (destroying keys).
Defect: A retired key is destroyed once the store reports no page reading carrying its key ID. A page read that started before the sealing switch and finishes after the check could still seal with the old key held in a process that has not reloaded. The store query "any reading with this key ID" also needs an index or a scan, which is not listed as a store requirement in logical-components.md ("For Infrastructure Design").
Suggested fix: Add a grace period (at least one full reload cycle plus the 6-minute page limit) between the switch and the first destruction check, and list the key-ID lookup as a store requirement.

**R-03 (Minor).** File: nfr-design/security-design.md, section 11 (probe), against NFR3.2.
Defect: NFR3.2 is measured on one-minute probes. For a paid reader the design probes only every 15 minutes, so the 99.7% monthly share is measured on far coarser data, and one failed probe covers 15 minutes. This is acceptable for cost, but the measure is not defined for that case.
Suggested fix: State how a 15-minute probe maps onto the monthly figure (for example, a failed probe counts as 15 failed minutes), or record it as a deliberate relaxation for paid readers only.

**R-04 (Minor).** File: nfr-design/traceability.json, entries NFR2.1 and NFR7.6; security-design.md section 9.
Defect: NFR2.1 is traced to section 9 as "leaves at least 5 minutes", but section 9 never shows the arithmetic (8 min read plus 10 s build plus 5 s checks leaves about 6.8 of the 15 minutes). NFR7.6 is traced to the logical-components trust-boundary table, while the actual TLS-minimum mechanism and test are in security-design.md section 14.
Suggested fix: Add one sentence of arithmetic to section 9, and point the NFR7.6 target at security-design.md section 14 as well.

**R-05 (Minor).** File: nfr-design/security-design.md, section 5 step 1 (closed-session marker).
Defect: The marker is described as "the contracts ClosedSessionMarker shape", but that shape is not in contract-summary.md (only BR5.9 and CN-6 describe the refusal behaviour). It lives in the contracts unit's NFR design, which was outside this review's allowed files, so its fields could not be confirmed. The design also makes a conditional-write store a hard requirement, which narrows the hosting choice that is still open (the design flags this itself).
Suggested fix: Cite the exact contracts file for the marker shape, and mirror the conditional-write requirement into the open hosting question (OQ2) so it is not lost.

### Contract consistency (contract-design drift)

No place was found where this design disagrees with the current contract-summary.md:

- C3 input and output, 120 s per attempt, up to 3 retries, 6 min per page, 6 pages in parallel, and the 4 and 8 minute read budgets match D-CD6, D-CD15 and the time-limit table.
- CN-6 (writes refused with SESSION_INVALID after deletion starts) and CN-7 (readPage gains fileId and pageNumber) are consistent with the marker design and the page-ID keys.
- The adapter error list includes SERVICE_UNAVAILABLE; the design treats every failed attempt alike, which is compatible.
- STORE_UNAVAILABLE handling (5 s, 3 retries) is referenced correctly in the failure table.

### Check results

- required-sections: PASS. Sources and Assumptions and Open Questions sections are present in security-design.md and logical-components.md.
- upstream-coverage: PASS. All 30 requirement IDs in security-requirements.md (NFR1.1 to NFR20.1) appear in traceability.json upstream_ids and coverage, each with a concrete mechanism in the design. No orphan IDs.
- traceability: PASS, with minor pointer issues (R-04).
- linter and type-check: not applicable to these Markdown and JSON design files; traceability.json is well-formed.
- Component coherence: PASS. The 11 components, diagram, trust boundaries and failure domains agree with security-design.md; no circular dependency; the blast radius is contained per failure.
- Team constraints: PASS. Only free tools (PaddleOCR, tesseract.js, pdf.js, fast-check, built-in crypto); synthetic bills only in tests; real bills barred until the residency decision; hosting kept open.

### Summary

The design gives each NFR a concrete, implementable mechanism (single reader gateway with tiers, isolated network-denied reader pool, sealed identifiers, marker-then-sweep deletion, allow-list metrics, sized capacity and alerts) and matches the functional spec and the current contract summary. Only five Minor refinements remain, none blocking.

READY

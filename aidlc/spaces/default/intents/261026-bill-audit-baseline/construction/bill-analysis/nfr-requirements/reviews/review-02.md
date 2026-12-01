## Review

**Verdict:** READY
**Reviewer:** aidlc-architecture-reviewer-agent
**Date:** 2026-11-30T07:01:45Z
**Iteration:** 2

### Findings

| ID | Severity | Location | Finding | Required action | Status |
|---|---|---|---|---|---|
| R-01 | Major | aidlc/spaces/default/intents/261026-bill-audit-baseline/construction/bill-analysis/nfr-requirements/security-requirements.md > NFR3.1, NFR3.2; traceability.json > coverage NFR3 | New NFR3.2 sets a measurable reader probe target (99.7% of one-minute probes per calendar month, stricter than the 99.5% product figure) and NFR3.1 adds a 60-second restart. Traceability NFR3 now targets NFR3.1 and NFR3.2. The earlier gap (claimed coverage with no figure) is closed. Residual wording gaps are carried as R-12 (Minor). | None for this finding. | Resolved |
| R-02 | Major | security-requirements.md > Data classification, NFR7.2, NFR8.3 | Checked against rules.md BR1.7 (seven fields kept in ExtractionResult; Case keeps only patientAgeBand and patientGender) and BR3.10. The classification table, NFR7.2 (five FR2.6 identifiers plus printed age encrypted; gender kept under store encryption) and NFR8.3 (band and gender only outside the page readings) now agree with each other and with BR1.7 and BR16.4. The test inventory is the same six values. | None. | Resolved |
| R-03 | Major | security-requirements.md > NFR7.1 | NFR7.1 now defines three tiers (code suites with the recorded-output adapter only, a reader test environment with synthetic bills only for NFR1.1, NFR3.1, NFR14.1, NFR18.2 and the trial, and production), and the approved list marks self-hosted versus paid. The verifications are runnable. One boundary is still implicit and is raised as R-10 (Minor). | None for this finding. | Resolved |
| R-04 | Major | security-requirements.md > NFR7.5; tech-stack-decisions.md > TS-1, TS-2 | NFR7.5 now covers every self-hosted reader including a JavaScript one and the PDF text-layer reader, with network denied at process or container level. TS-1 puts tesseract.js in a separate Node process and TS-2 puts pdf.js inside the isolated reader process. Model files are local and checksum-verified (TS-8). The hosting requirement for the egress block is raised as R-11 (Minor). | None for this finding. | Resolved |
| R-05 | Minor | security-requirements.md > NFR8.1 | NFR8.1 now names the three added labels (check ID, reason code, reader name and version) and states the additive change to the contracts allow-list in this unit's Code Generation. | None. | Resolved |
| R-06 | Minor | security-requirements.md > NFR1.1 | NFR1.1 is now a job-level 90th-percentile target with the per-page 99th-percentile figures as sizing (22 s and 45 s; 10 x 22 s is about 3.7 min, 10 x 45 s is 7.5 min, both inside 4 and 8 min). The job-level timing test is the pass or fail check. | None. | Resolved |
| R-07 | Minor | security-requirements.md > NFR4.1 | NFR4.1 states the order: synthetic bills, then the residency decision (NFR9.1), then the real-bill trial, then wiring. | None. | Resolved |
| R-08 | Minor | security-requirements.md > NFR7.8, NFR7.9; traceability.json > coverage NFR7 | NFR7.8 (no staff access path, with a rule that any future path logs through rules-access) and NFR7.9 (third-party security test scope) cover the two NFR7 clauses. BR16.4 keeps the consented extract free of ExtractionResult header fields, consistent with NFR7.8. Traceability lists NFR7.1 to NFR7.9. | None. | Resolved |
| R-09 | Minor | security-requirements.md > NFR18.2 | Slow alert is now at 80% of the NFR1.1 per-page figures (18 s and 36 s, over 15 minutes). The 2% error threshold has a stated basis (1 - 0.98^15 is about 26% of 15-page bills with an unreadable page; confirmed by arithmetic). | None. | Resolved |
| R-10 | Minor | security-requirements.md > NFR7.1 (reader test environment, production tier); contracts NFR19.1 | The contracts unit's NFR19.1 test fails if "any adapter other than the recorded-output one is wired in a test or skeleton build". The reader test environment is a test configuration that wires other adapters, and the text does not say that the contracts test applies only to the code-suite tier. NFR7.1 also does not say what makes a self-hosted reader "approved for real bills" in production (NFR4.1 accuracy and NFR9.1 residency are implied, not stated). | In Code Generation, scope the contracts configuration test to the code-suite tier (an additive clarification, as with NFR8.1), and state in NFR7.1 that a self-hosted reader is production-approved when it meets NFR4.1 and NFR9.1 are satisfied. | New |
| R-11 | Minor | security-requirements.md > Assumptions & Open Questions; NFR7.5 | The only hosting requirement recorded under OQ2 is CPU or GPU capacity. The requirement that the host can deny network egress to the reader process or container is not listed, although NFR7.5 depends on it and the working-assumption host is not expected to run the reader at all. The reader trial (TS-1) does not list "needs no network, loads models from local files" as a pass condition. | Add egress denial to the requirements on the hosting decision (OQ2) and to the trial's pass conditions. | New |
| R-12 | Minor | security-requirements.md > NFR3.2, NFR18.1 | NFR3.2 does not define what counts as a successful probe (answer time and content), and the production probe reads a page every minute (about 43,200 a month) through whichever reader is wired, which is a per-page cost for a paid reader. The worker's own availability is left as "shares the worker's availability" with no figure and no owner named. | State the probe success criterion and that probes use a synthetic page, note their volume against a paid reader's cost, and name the unit that owns the worker availability figure. | New |

### Validation Tool Results

| Tool | Result | Interpretation |
|---|---|---|
| traceability (manual check; no workflow commands run) | upstream_ids lists NFR1 to NFR21. Every NFRx.y target in coverage (1.1, 1.2, 2.1, 3.1, 3.2, 4.1, 4.2, 5.1, 6.1, 7.1 to 7.9, 8.1 to 8.3, 9.1, 13.1, 14.1, 16.1, 17.1, 18.1, 18.2, 19.1, 20.1) exists in security-requirements.md. N/A entries (NFR10, 11, 12, 15, 21) match the Not applicable section | Sound. NFR3.2, NFR7.8 and NFR7.9 now exist and are mapped |
| required-sections | Not run (no workflow commands allowed). Sources and Assumptions & Open Questions H2 headings are present in both documents | Visual check passes |
| upstream-coverage, linter, type-check | Not run (instructed to run no workflow commands) | No code in this stage; nothing to type-check |

### Summary

All nine iteration-1 findings are resolved: the repairs hold up against rules.md BR1.7, BR3.10 and BR16.4, requirements NFR3, and the contracts unit's NFR8.1 and NFR19.1. Three Minor residuals (the contracts test scope, the hosting egress requirement, and probe detail) remain and do not block.

# Security and Quality Requirements — bill-analysis (U4)

bill-analysis holds the most sensitive data in the product: the reading of every bill page, including the patient's identifiers, and the bill model built from it. It is tagged a library unit, so this stage writes security requirements and tech-stack decisions only. Contract Design D-CD11 adds that its stores and its bill-reading service are covered exactly as a service unit's would be, so the speed, accuracy, capacity and monitoring targets that apply to this unit are written here as well, under their own heading.

Each requirement carries its inception NFR ID with a sub-number. Each one can be checked by the test or review named beside it.

## Sources

- Inception requirements NFR1 to NFR21, FR2.3, FR2.6, FR5 and FR7: `inception/requirements-analysis/requirements.md`.
- The adapter (C3), interface C10, D-CD6, D-CD11 and D-CD15, and the time limits: `inception/contract-design/contract-summary.md`.
- What this unit stores and does: `construction/bill-analysis/functional-design/functional-spec.md` (workflows W1 to W8) and `rules.md` (BR1.7 identifiers, BR6.11 reproducibility, BR16 storage and deletion).
- Base stack and current tooling: `aidlc/spaces/default/codekb/hospital-bill-audit-app/technology-stack.md`.
- The contracts unit's security requirements and stack (allow-list logger, zod schemas, exact versions): `construction/contracts/nfr-requirements/`.
- Answers Q1 to Q3 and the decisions applied directly: `nfr-requirements-questions.md` in this folder.

## Data classification

| Data | Where it lives | Class | Protection |
|---|---|---|---|
| Page bytes (image or one-page PDF) | Passed into `readPage` only; never stored by this unit | Restricted | In memory only; reader isolated (NFR7.5); never logged (NFR8.1) |
| Patient identifiers in a page reading: the five FR2.6 removes (name, UHID or IP number, phone, address, policy number) and the printed age | ExtractionResult header fields | Restricted | Encrypted in the application on top of store encryption (NFR7.2); read only for DOC-03 and the age band (BR1.7) |
| Patient gender and 10-year age band | ExtractionResult (gender, as printed) and Case | Confidential | Kept by design (FR2.6 retains both); store encryption (NFR7.6) |
| Other bill content (descriptions, amounts, dates, discharge-summary text, package terms) | ExtractionResult, Case and its children, CheckRun | Confidential (health data) | Store encryption at rest and TLS (NFR7.6); session-scoped (NFR7.3); deleted with the session (NFR8.2) |
| Check outcomes and result facts | CheckRun, CheckOutcome | Confidential | As above |
| Counts, timings, error codes, check IDs, rule versions | Logs and metrics | Internal | Allow-list only (NFR8.1) |

## Requirements

| ID | Requirement | Verification | Source |
|---|---|---|---|
| NFR7.1 | The only path for bill content to leave this unit is the bill-reader adapter (C3). Which reader is wired is set in configuration from an approved-reader list; each entry is marked self-hosted, or paid with its NFR19.1 evidence. Three tiers apply. **Code test suites** (Jest and Playwright, before every merge) wire only the recorded-output adapter, as contracts NFR19.1 requires. The **reader test environment**, a separate configuration used only for the reader trial and the timing, failure, load and alert tests (NFR1.1, NFR3.1, NFR14.1, NFR18.2), may wire any listed reader with synthetic bills only. **Production** may wire only readers approved for real bills. Every configuration refuses to start with a reader not on the list. | Configuration tests per tier; a code search finds no other outbound call in this unit. | ADR-005; NFR19; contracts BR9.4; stories' common test conditions |
| NFR7.2 | Before a page reading is stored, its patient-identifier fields are encrypted inside the application with AES-256-GCM: name, UHID or IP number, phone, address and policy number (the five FR2.6 removes), plus the printed age. Encryption uses a per-environment key held in the platform's secret store and loaded at start-up, and the key ID is stored with each value. These fields are decrypted only for the DOC-03 comparison and the age-band derivation, and are never logged or returned by any operation. Gender is not an identifier under FR2.6 and is kept under store encryption. | Unit test: a stored reading holds none of these six values in clear text; a store dump on synthetic bills holding all of them finds none; a missing key stops start-up. | Q3 A; NFR7; FR2.6; BR1.7 |
| NFR7.3 | Every operation checks that the session's records belong to the caller's session and answers `NOT_FOUND` otherwise; once deletion of a session has started, every write returns `SESSION_INVALID`. | Cross-session test (two sessions, one tries the other's line ID); late-write test after deletion starts. | contracts BR3.3, BR5.9; BR5.8 |
| NFR7.4 | Every input is checked against its strict schema: operation inputs, corrections and the labelled bill. Page bytes must be at most 25,000,000 bytes and must be an image or a one-page PDF. Every reader answer is checked against the strict PageReading schema and treated as untrusted data: text that reads like an instruction is only ever bill text, and checks make no outside call, so nothing on a bill can change what a check does. | Schema tests with unknown fields, oversize pages and a malformed reader answer; a synthetic page carrying instruction-like text produces only lines. | NFR7; contracts NFR7.1, NFR7.2; decision applied directly |
| NFR7.5 | Every self-hosted reader, including a JavaScript one and the PDF text-layer reader, runs as a separate process with no outbound network access. Network access is denied at the process or container level, not left to the code. The adapter in the worker reaches it only over a local channel. It keeps page bytes in memory only, or in a private temporary folder wiped after each page. It writes no page content to its own logs, and its output reaches our logs only through the allow-list (NFR8.1). Its program and model files are fixed versions checked against recorded checksums at start-up. | Isolation test: the reader process cannot open an outbound connection; a temp-folder scan after each synthetic page finds nothing; start-up fails on a changed model file. | Q1 A; FR2.3; NFR7 |
| NFR7.6 | Every store this unit uses is encrypted at rest, and every connection to a store or to a paid reader uses TLS 1.2 or later. | Configuration review when hosting is decided; connection test refuses plain-text. | NFR7 |
| NFR7.7 | Reader credentials, when a paid reader is used, and the identifier key (NFR7.2) come only from the platform's secret store, never from code or committed files. | Secret scan in the automatic checks; start-up reads them only from the environment. | `team.md`; Construction guardrails |
| NFR7.8 | No staff, support or internal screen can reach this unit's data: there is no case lookup (FR15.3), and every read is by the family's own session. NFR7's "log every access to personal data" therefore has no staff access path to log here. Any future internal path to this data must log through rules-access before it ships. | Code search finds no internal route or operation that reads this unit's stores. | NFR7; FR15.2; FR15.3 |
| NFR7.9 | The third-party security test before launch (NFR7) covers this unit's reader process, its isolation (NFR7.5) and its stores. | Security test report lists them in scope. | NFR7 |
| NFR8.1 | Logs and metrics from this unit carry only allow-listed fields. These are the contracts logger's event name, error code, step, duration, counts and rule versions, plus three internal, non-sensitive labels this unit adds: check ID, reason code, and reader name and version. Adding the three labels to the contracts logger's fixed allow-list is an additive change made in this unit's Code Generation. Logs never carry page content, values, descriptions, identifiers, amounts or the session ID, and this covers the reader process's own output. | Log-scan test: synthetic bills with canary strings run through every failure path, and no canary appears in any log or metric. | FR2.3; contracts NFR8.1; BR1.7 |
| NFR8.2 | Deleting a session removes every page reading, the case with all its children and every check run, and leaves no temporary file. Deletion is idempotent. | Deletion test over every session-keyed entity in the registry; a temp-folder scan after deletion. | ADR-002; BR16.2 |
| NFR8.3 | The five FR2.6 identifiers and the printed age never appear outside the page readings: not in the case, the lines, check results, the consented extract, logs or errors. Outside the page readings, age appears only as a 10-year band, and gender only as female, male or other. | Data-inventory test on synthetic bills holding all six values. | FR2.2; FR2.6; BR1.7; BR3.10; BR16.4 |
| NFR9.1 | No real bill is read by any reader until the founder has decided data residency (OQ1). A paid reader must process in the decided location; a self-hosted reader processes wherever the worker is hosted. | Launch checklist item; reader configuration names its processing region. | NFR9; `team.md` |
| NFR19.1 | A paid reader may read a real bill only when all of these hold: it has passed the data-processor check; a signed data-processing agreement forbids training on our data; and it is contracted to keep nothing after answering (zero retention). A paid reader that keeps pages for any time is used with synthetic bills only. A self-hosted reader is not a third party and needs none of these. | Approved-reader list records the agreement, the no-training term and the zero-retention term for each paid reader; configuration refuses an entry without them. | Q2 A; NFR19; FR2.3 |
| NFR16.1 | Any change to the reader, its version, its model files, its settings or prompts, or to any check's logic, is measured with an accuracy run on the Labelled Test Set before release. Every page reading records the reader's name and version. | Release record links an accuracy run on the changed version; ExtractionResult always carries readerName and readerVersion. | NFR16; BR1.1 |
| NFR5.1 | Every finding result carries its bill lines with page and position, the check ID and the reference list with its version. | Result-shape test over every check family. | NFR5; BR6.9 |
| NFR6.1 | Check runs are reproducible: they use no clock, no random value and no outside call, and money arithmetic is exact. A decimal quantity times a rate is computed in whole numbers (thousandths of a unit times paise, with big-integer intermediates) and rounded once. The same input digest and snapshot version give identical outcomes. | Two runs of each synthetic scenario are byte-identical; property test of the arithmetic against exact rational results. | NFR6; BR6.11; contracts BR2.5 |
| NFR13.1 | Amounts are parsed from Indian lakh and crore grouping, and dates day first with IST at +05:30. This unit holds no user-facing text: results carry keys and facts only. | Parser tests over the synthetic amount and date corpus; a search finds no user-facing string in the unit. | NFR13; BR2.1; BR2.3 |
| NFR17.1 | bill-analysis writes no wording for families, so every family-facing word passes findings-report's wording guard. | Code review; result shape has no free text. | NFR17; BR6.9 |
| NFR20.1 | The unit's code keeps at least 80% line coverage with synthetic bills and the recorded-output adapter only. Each check family has a happy-path test and at least two edge or error cases, including both sides of every tolerance. | Coverage report in the automatic checks; fixture manifest check. | NFR20; `team.md` |

## Quality targets for this unit (D-CD11)

| ID | Target | Verification | Source |
|---|---|---|---|
| NFR1.1 | For a 60-page bill read 6 pages at a time, the read step finishes within its budget at the 90th percentile of jobs: 4 minutes for a typed or PDF bill and 8 minutes for a photographed bill. Each group of 6 finishes with its slowest page, so the sizing figure is per page at the 99th percentile on the worker host: at most 22 s for PDF pages and 45 s for photographed pages (10 groups × 22 s ≈ 3.7 minutes; 10 × 45 s = 7.5 minutes). | Job-level timing test on synthetic 60-page bills in the reader test environment (NFR7.1); per-page percentiles recorded alongside. | NFR1; D-CD15 |
| NFR1.2 | Building the bill model for 60 pages and 2,000 lines takes at most 10 s, and running every check takes at most 5 s, at the 90th percentile, well inside the 60 s step limits. | Timing test on the largest synthetic bill. | NFR1; NFR2; decision applied directly |
| NFR2.1 | Together these leave at least 5 minutes of the 15-minute full-report target for findings, the report and queueing. | Timing test of the whole job (with case-processing). | NFR2 |
| NFR3.1 | A reader that is down does not fail a job: its pages are marked failed, the checks that need them say they could not run, and a retry is offered. A self-hosted reader process restarts automatically within 60 seconds. | Failure test in the reader test environment that stops the reader mid-job. | NFR3; BR1.2; FR7.3 |
| NFR3.2 | The reader answers its probe page successfully in at least 99.7% of one-minute probes in each calendar month. This is stricter than the product's 99.5% monthly availability, so the reader is never the part that breaks it. The bill model and checks have no separate runtime and share the worker's availability. | Monthly probe report once deployed; restart test for NFR3.1. | NFR3; NFR18.1 |
| NFR4.1 | A reader is wired for real bills only after it reads at least 95% of lines correctly on digital PDFs and 90% on good photos. The order is: measure on synthetic bills; then, only after the founder's data-residency decision (NFR9.1), measure on at least 100 real PDF bills and 100 real photographed bills on the offline runner; then wire the reader. Until the decision, readers are measured on synthetic bills only and none is wired for real bills. Under Q1 A the free self-hosted reader is trialled first, and a paid reader is added only if it misses these targets. | Accuracy-run records from the reader trial, dated after the residency decision for the real-bill stage. | NFR4; D-US11; NFR9; Q1 A |
| NFR4.2 | No check is shown to families until it reaches its precision target (90% for "Likely error", 75% for "Worth asking") on at least 10 bills with the error and 30 without. | Promotion record in test-set-quality. | NFR4; FR16.12 |
| NFR14.1 | The reader and the worker can sustain about 830 pages an hour. That figure is 10 times pilot volume: 10,000 audits a month, about 15 pages each, with a busy hour at four times the average. They must do it while meeting NFR1.1. A paid reader's rate limit must allow this, plus 6 pages in parallel per job. | Basic load test at that rate in the test environment. | NFR14; assumption in questions file |
| NFR18.1 | This unit reports one health metric (the reader answering a probe page) and these error and work metrics: the page-read error rate by reader, time per page by reader, could-not-run counts by check and reason, the unmatched-line share, and bill-model and check-run durations. All are counts and timings only. | Metrics present in the test environment; log-scan test (NFR8.1). | NFR18 |
| NFR18.2 | Alerts fire before the targets are missed. A slow alert fires when the 99th-percentile time per page passes 80% of NFR1.1's figure (18 s for PDF pages, 36 s for photographed) over 15 minutes. An error alert fires when the page-read error rate passes 2% over 15 minutes with at least 50 pages read. The basis: at 2% per page, about a quarter of 15-page bills already have a page that could not be read. | Alert test in the reader test environment with an injected slow or failing reader. | NFR18; Operation guardrails |

## Threat summary (STRIDE)

| Threat | Where | Mitigation |
|---|---|---|
| Spoofing | A caller using another session's IDs | Session ownership checks and unguessable IDs (NFR7.3) |
| Tampering | A crafted page or reader answer trying to change checks | Strict schema on reader output; checks are code with no outside calls (NFR7.4) |
| Repudiation | Disputed corrections | Every correction and confirmation recorded with time (BR5.5, BR5.6) |
| Information disclosure | Identifiers or bill text in stores, logs, temp files or a reader's copy | App-level identifier encryption (NFR7.2); allow-list logs (NFR8.1); reader isolation (NFR7.5); zero-retention rule (NFR19.1) |
| Denial of service | Oversized or pathological pages | 25,000,000-byte page bound and reader time limits (NFR7.4, D-CD6) |
| Elevation of privilege | A reader process reaching other systems | Separate reader process with no network access (NFR7.5) |

## Not applicable to this unit

- NFR10 (incident response) is an operational process designed in the Operation phase.
- NFR11 (device and network) and NFR12 (accessibility) belong to family-ui; this unit has no screens.
- NFR15 (rule-change auditability) belongs to rules-access.
- NFR21 (telemetry off) is set once for the whole app in Bolt 1.

## Assumptions & Open Questions

- A self-hosted reader (Q1 A) needs a worker host that can run it with enough CPU (or a GPU) for NFR1.1 and NFR14.1. That becomes a requirement on the hosting decision (OQ2). The working-assumption host's serverless functions are not expected to run it. [assumption]
- The capacity figure (about 830 pages an hour) assumes 15 pages an audit and a four-times busy hour. Check it against pilot data. [assumption]
- Whether a free reader can meet 90% on photographed bills is unknown until the trial. If it cannot, NFR19.1 decides which paid reader may be added.
- The identifier key's rotation period is set in NFR Design with the secret store.

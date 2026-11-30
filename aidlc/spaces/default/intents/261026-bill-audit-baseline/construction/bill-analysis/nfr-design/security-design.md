# Security and Quality Design — bill-analysis (U4)

This document turns bill-analysis's security and quality requirements (`construction/bill-analysis/nfr-requirements/security-requirements.md`, NFR1.1 to NFR20.1) into concrete patterns. bill-analysis is tagged a library unit, so its speed, capacity and monitoring patterns (brought in by Contract Design D-CD11) are designed here too, in sections 9 to 12. The parts named in brackets, such as [ReaderGateway], are the logical components in `logical-components.md`.

This is design, not code. Snippets are pseudocode.

## Sources

- Requirements: `construction/bill-analysis/nfr-requirements/security-requirements.md` (NFR1.1 to NFR20.1) and `tech-stack-decisions.md` (TS-1 to TS-8).
- Behaviour being protected: `construction/bill-analysis/functional-design/functional-spec.md` (workflows W1 to W8), with its entities and rules.
- Adapter C3, interface C10, time limits, D-CD6, D-CD11 and D-CD15: `inception/contract-design/contract-summary.md`.
- Shared patterns reused from the contracts unit: the boundary schemas, the allow-list logger, the late-write guard and the keyed store (`construction/contracts/nfr-design/security-design.md`).
- Answers Q1 and Q2 and the decisions applied directly: `nfr-design-questions.md` in this folder.

## 1. One way out for bill content (NFR7.1, NFR19.1)

[ReaderGateway] is the only code in bill-analysis that hands page bytes to anything. It wraps the C3 adapter and holds the approved-reader list.

- The list is a configuration file in the repository. Each entry has a reader name, version, kind and allowed tiers. Kind is `self-hosted`, `paid` or `recorded`. Allowed tiers are any of `code-tests`, `reader-test`, `production-synthetic`, `production-real`. A `paid` entry also needs its agreement reference, its no-training term, its zero-retention term and its processing region. A `self-hosted` entry is allowed `production-real` only after an NFR4.1 accuracy record for that exact version (TS-8 checksums) dated after the data-residency decision (NFR9.1).
- At start-up the gateway reads the tier from the environment and the wired reader from configuration. It refuses to start unless that reader's entry allows that tier and every required field is present. Code test suites run under the `code-tests` tier, where only the `recorded` adapter is allowed. That is the same rule as contracts NFR19.1, which applies only to the code-test tier.
- A paid entry also states its processing region. At start-up the gateway compares that region with the environment's decided-region setting (set once the founder decides residency, NFR9.1), and refuses to start on a mismatch or a missing setting.
- An architecture test lists every application module of bill-analysis. Only the gateway may import an HTTP client, a socket library or the reader-process module. Two exceptions are allowed: the store client and the secret-store client, which reach only their own services. Test folders, with the fake reader process, are outside this test.

## 2. The isolated reader process (NFR7.5, Q1 A)

The self-hosted readers (PaddleOCR or tesseract.js, plus pdf.js for PDF text layers) run in [ReaderProcess], a separate image. The worker loads no OCR or PDF library.

- **Pool.** [ReaderPool], inside the worker, keeps six long-running reader processes (configurable) and hands each one page at a time over its standard input and output. A page is one length-prefixed request: page bytes, page number and document type. The answer is one PageReading as JSON. Nothing else crosses the channel.
- **Recycling.** A process is ended and replaced after 200 pages, after any crash, after any malformed answer, and after any page that hits the 120 s attempt limit. A replacement is started before the old one is ended, so the pool stays full. If a process dies mid-page, that attempt fails and the adapter's normal retries apply (D-CD6).
- **No network.** When the reader runs in a container, its network mode is "none". When it runs as a plain process, an operating-system firewall rule blocks all traffic for the reader's own system user. The pool refuses to use a process whose start-up self-check can open a socket. This is written into the hosting requirements (OQ2) and is a pass condition of the reader trial.
- **No disk residue.** The reader runs as an unprivileged user, with a read-only program folder and a private temporary folder in memory, which is wiped after every page. Its own standard error is dropped, except for an exit code and an allow-listed error code (NFR8.1).
- **Fixed models.** At start-up the reader checks every program and model file against the checksums recorded in the repository and exits if any differ (TS-8, NFR16.1).

```text
gateway.read(page):
  reader = pool.take()                 # waits if all six are busy
  answer = reader.send(page) within 120 s
  if crashed or late or malformed: pool.replace(reader); return failure  # adapter retries
  pool.return(reader); if reader.pages >= 200: pool.replace(reader)
  return PageReading.strictParse(answer)  # NFR7.4
```

## 3. Identifier encryption (NFR7.2, NFR8.3, TS-3)

[IdentifierVault] encrypts the six restricted values in a page reading before [BillAnalysisStore] writes it: name, UHID or IP number, phone, address, policy number and printed age.

- Each value is sealed with AES-256-GCM under a fresh random 96-bit nonce. The session ID and the field name are bound in as additional data, so a sealed value cannot be moved to another session or field. The stored form is the key ID, the nonce and the ciphertext.
- **Loading keys.** Keys come from the platform's secret store. At start-up each process loads the current key and every retired key still in use. A missing current key stops start-up. Each process reloads the key set from the secret store every 10 minutes.
- **Rotation.** A new key is published to the secret store 24 hours before it becomes the key used for sealing, so every process holds it before it is used. Sealing switches to the new key every 30 days.
- **Destroying keys.** A retired key is not destroyed on a fixed timer, because sessions have no absolute lifetime: D-CD13 bounds only idle time. At each 10-minute reload, the vault asks [BillAnalysisStore] whether any stored page reading still carries that key's ID. Once none does, the key is destroyed. Opening works with any key still held, so a long session is never left unreadable.
- Only the DOC-03 comparison and the age-band derivation (BR1.7, BR3.10) can call `open`. An architecture test fails if any other module calls it. Opened values live only for the length of the comparison and are never logged or returned.
- Gender is not one of the restricted values (FR2.6 keeps it). It is stored like other bill content, under the store's encryption.

## 4. Input and reader-output checks (NFR7.4)

- **Operation inputs.** Every C10 operation input is parsed with its strict zod schema before any work, reusing the contracts unit's schemas. This covers corrections and the labelled bill. Page bytes over 25,000,000 bytes, or not an image or one-page PDF by their leading bytes, are refused with `VALIDATION_FAILED` before reaching the gateway.
- **Reader answers.** Every answer is parsed with the strict PageReading schema. An answer with an unknown field, an out-of-range confidence or more rows than the schema allows is a failed attempt.
- **Instruction-like text.** Text inside an answer is only ever a value. It is never evaluated, never used to choose code paths, and never sent anywhere. The checks make no outside calls (BR6.11), so wording on a bill cannot change a result. A synthetic page carrying instruction-like text is part of the test suite.

## 5. Session scoping and deletion (NFR7.3, NFR8.2, Q2 A)

[BillAnalysisStore] uses the contracts unit's keyed store and holds three kinds of whole document per session:

| Document | Key | Written |
|---|---|---|
| Page reading | session ID + page ID | Once per read, replaced on a re-read |
| Bill model | session ID | Whole, on every build, rebuild, confirmation or correction (one write, all-or-nothing) |
| Check run | session ID + run number | Once per run |

- Every read and write takes the session ID first, and the store answers `NOT_FOUND` for any key outside it (contracts BR3.3).
- A rebuild builds the new bill model in memory and writes it in one go, so a failed rebuild leaves the previous model untouched (functional-spec W2).
- **Deletion across processes.** bill-analysis runs in the worker (two or more at peak), the app and the offline runner. The contracts unit's late-write guard is in-memory, for the skeleton and the code tests only, so it cannot protect several processes. With a real store the guard is built into the store itself:
  1. **Marker.** Deletion first writes a closed-session marker for the session in the store (the contracts `ClosedSessionMarker` shape).
  2. **Conditional writes.** Every bill-analysis write is conditional, in one atomic store operation, on that marker being absent. Once the marker exists, every write from any process fails, and the caller gets `SESSION_INVALID` (contracts BR5.9).
  3. **Sweep.** Only after the marker is in place does deletion list and delete every document with the session ID. No new document can appear after the marker, so the sweep is complete. It ends by checking that none remain, then answers `deleted`.
  4. **Store requirement.** The store must support a conditional write tied to the marker, by a transaction, a conditional put or a per-session lock. This is a requirement on the store chosen in Infrastructure Design. The in-memory guard stays for the skeleton and the code tests.
- The reader's temporary folder is wiped after each page (section 2), so deletion has no file residue to chase.

## 6. Safe logs and metrics (NFR8.1, NFR18.1)

- Logs go only through the contracts allow-list logger. In this unit's Code Generation, three labels are added to its fixed list: check ID, reason code, and reader name and version. All three are internal and non-sensitive. Every other field is dropped before writing.
- Metrics are written as allow-listed structured log events, so they work on any host; the tool that aggregates them is chosen with hosting. Outcome and kind of page are carried in the fixed event name, never in a free field, so no label beyond NFR8.1's is needed:
  - `reader.page.pdf.ok`, `reader.page.pdf.failed`, `reader.page.ocr.ok` and `reader.page.ocr.failed`, each with duration and the reader name and version;
  - `reader.probe.ok` and `reader.probe.failed`, with the reader name and version;
  - `bill_model.build`, with duration and counts (lines, unmatched lines);
  - `checks.run`, with duration and counts, one event per check ID with its reason code when it could not run.
- **Checking reader labels.** The logger's value check accepts a reader name or version only if it matches an entry on the approved-reader list, so the label can never carry free text. Check IDs must match the code's check list; reason codes must match the could-not-run reasons in `entities.md`.
- The log-scan test plants canary strings in synthetic bills and runs every failure path, including a reader crash and a malformed answer. It fails if any canary appears in any log or metric event.

## 7. Staff access and security testing (NFR7.8, NFR7.9)

- bill-analysis exposes no operation to internal screens. An architecture test fails if any internal route imports this unit. Any later need for staff access must come through rules-access's access log first.
- The pre-launch third-party security test lists in scope: the reader process image and its network denial, the pool channel, the identifier vault and its key handling, and the session store.

## 8. Data residency, paid readers and accuracy gating (NFR9.1, NFR19.1, NFR4.1, NFR16.1)

- Until the founder's residency decision is recorded, the `production-real` tier is refused for every reader (section 1). Real-bill accuracy runs on the offline runner wait for the same decision.
- A paid reader can be added to the list only with its agreement, no-training term, zero-retention term and processing region. Its credentials come from the secret store (NFR7.7). Without those it may hold only `reader-test` or `production-synthetic` tiers.
- Every PageReading records the reader name and version. The release checklist links an accuracy run for any change to the reader, its version, its model files or settings, or any check's logic.

## 9. Speed design (NFR1.1, NFR1.2, NFR2.1)

- **Read step.** Pages of a job go to the pool six at a time (D-CD15). With the model kept loaded (Q1 A), the per-page budget is spent on reading, not on start-up. Digital-PDF pages are read from their text layer (TS-2), which is typically under a second a page. OCR is used only for photographed or scanned pages.
- **Bill model and checks.** These are in-memory passes over the readings: parse, match, compute. The catalogue from the snapshot is turned into lookup maps once per run (by code, by normalised name, by keyword), so matching each line is a constant-time lookup. The checks group lines with maps keyed as BR8 and BR11 describe, never by comparing every pair of lines. The targets are 10 s to build and 5 s to run the checks for 60 pages and 2,000 lines, inside the 60 s step limits.
- **Measuring.** The timing test runs synthetic 60-page PDF and photo bills in the reader test environment, records job-level read time and per-page percentiles, and fails if NFR1.1 or NFR1.2 is missed.

## 10. Capacity design (NFR14.1)

- One worker with six reader processes reads about 6 × (3,600 / 22) ≈ 980 PDF pages an hour, or 6 × (3,600 / 45) ≈ 480 photographed pages an hour, at the 99th-percentile page times.
- The busy-hour figure is about 830 pages an hour. A mix of PDFs and photos therefore needs two workers at peak, with headroom.
- The number of workers follows case-processing's queue age (NFR18), chosen in Infrastructure Design. The load test runs 830 pages an hour of mixed synthetic bills in the reader test environment and checks NFR1.1 still holds.
- A paid reader, if added, is called at most 6 pages per job, and its contracted rate limit must cover the busy hour.

## 11. Availability and failure handling (NFR3.1, NFR3.2)

- **Reader down.** A dead process is replaced at once and its page attempt is retried by the adapter. If every attempt for a page fails, the page is marked failed, the job continues, and the checks needing it say they could not run (BR1.2). A pool that cannot start any process reports itself unhealthy, and the worker's supervisor restarts it within 60 seconds.
- **Probe.** Each minute counts as successful when any real page was read successfully in that minute. Otherwise a synthetic probe page is read through an idle pool process, so the probe never queues behind real pages. The probe page alternates between a digital-PDF page (text layer) and a photographed page (OCR), so both paths are watched. A probe succeeds when the answer matches the probe's recorded reading exactly. A paid reader is probed at most every 15 minutes, to limit cost. Probes use spare capacity only, so they are not counted in section 10. The monthly share of successful minutes must be at least 99.7%.
- **Ownership.** The worker's own availability is owned by case-processing and the hosting design. The reader figure here is what this unit contributes.

## 12. Alerts (NFR18.2)

| Alert | Fires when | Why |
|---|---|---|
| Reader slow | 99th-percentile page time above 18 s (`reader.page.pdf.*`) or 36 s (`reader.page.ocr.*`) over 15 minutes, with at least 50 pages of that kind | 80% of the NFR1.1 sizing figure, so it fires before the job budget is missed |
| Reader failing | Page-read error rate above 2% over 15 minutes, with at least 50 pages | At 2% per page, about a quarter of 15-page bills already have an unread page |
| Probe failing | Three probes in a row fail | The reader is down; restart and investigate |
| Unmatched lines rising | Unmatched-line share above 20% over a day | The catalogue needs new entries; checks are losing coverage |

All alerts are built from the metric events in section 6. Where they are sent is set with hosting.

## 13. Precision gate, reproducibility, localisation and wording (NFR4.2, NFR6.1, NFR13.1, NFR17.1)

- **NFR4.2.** No check is shown before promotion. bill-analysis only reads states from the snapshot (BR6.3), and findings-report drops every shadow outcome.
- **NFR6.1.** Checks use no clock, random value or outside call. Arithmetic is in exact integers with big-integer intermediates (TS-4). Results are sorted by check ID and result key. The reproducibility test runs every synthetic scenario twice and compares the outcomes byte for byte.
- **NFR13.1.** The amount and date parsers handle lakh and crore grouping and day-first dates, with IST at +05:30 (TS-5). Results carry keys and facts, never sentences.
- **NFR17.1.** There is no free-text field in any result shape.

## 14. Evidence and tests (NFR5.1, NFR20.1)

- Every finding result carries line IDs, page, position, check ID, reference list and version (BR6.9); a shape test checks every check family.
- **TLS (NFR7.6).** The store client and any paid-reader client set TLS 1.2 as the minimum version and refuse a plain or older connection. A connection test in the reader test environment proves it, and the configuration review is repeated when hosting is decided.
- **Tests named in the requirements.**

| Test | Where | Proves |
|---|---|---|
| Configuration per tier, including an unlisted reader, a paid entry without its terms and a region mismatch | Code test suites | NFR7.1, NFR9.1, NFR19.1 |
| Cross-session lookup and late write after the marker, run against the store adapter | Code test suites | NFR7.3, NFR8.2 |
| Vault: no clear identifier in a stored reading, a missing key stops start-up, key reload and retirement | Code test suites | NFR7.2, NFR8.3 |
| Data inventory on synthetic bills holding all six restricted values | Code test suites | NFR8.3 |
| Schema refusals: unknown field, oversize page, wrong type, malformed reader answer, instruction-like text | Code test suites | NFR7.4 |
| Log scan with canaries over every failure path | Code test suites | NFR8.1 |
| Parser corpus for lakh and crore amounts and day-first dates | Code test suites | NFR13.1 |
| Reproducibility: every scenario run twice, byte-identical | Code test suites | NFR6.1 |
| Reader isolation (no socket), temporary-folder scan after each page, model-checksum refusal | Reader test environment | NFR7.5, NFR16.1 |
| Job timing on 60-page synthetic bills, load at 830 pages an hour, reader restart, alert injection | Reader test environment | NFR1.1, NFR1.2, NFR14.1, NFR3.1, NFR18.2 |
| TLS minimum on the store and paid-reader connections | Reader test environment | NFR7.6 |
- The tests:
  - **unit and property tests** for parsers, arithmetic, matching and every check family, each with a happy path and at least two edge cases, including both sides of each tolerance;
  - **gateway and pool tests**, with a fake reader process that crashes, hangs or answers badly;
  - **the vault test**;
  - **the log-scan test**;
  - **the deletion test**.
- All tests use synthetic bills and the recorded-output adapter, and count toward the 80% coverage floor.

## Assumptions & Open Questions

- The two-worker figure in section 10 assumes the NFR1.1 page times hold on the chosen host. The reader trial and the load test confirm it. [assumption]
- How network denial is set depends on the host (container network mode, or an operating-system firewall rule). Infrastructure Design picks the one that fits.
- The probe page's recorded reading must be re-recorded whenever the reader version changes, as part of the same release.

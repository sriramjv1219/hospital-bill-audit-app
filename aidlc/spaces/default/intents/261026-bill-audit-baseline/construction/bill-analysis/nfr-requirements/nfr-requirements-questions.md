# NFR Requirements Questions — bill-analysis (U4)

bill-analysis reads bill pages through the replaceable adapter, builds the bill model and runs the checks (`construction/bill-analysis/functional-design/`). It is tagged a library unit, so this stage writes security requirements and tech-stack decisions. Contract Design D-CD11 adds that its stores and its bill-reading service are covered exactly as a service unit's would be, so its speed, accuracy, capacity and monitoring targets are written here too.

Most targets are already set upstream. Only the gaps below are asked.

## Already settled (not asked again)

- Speed: first look within 5 minutes (typed or PDF) and 10 minutes (photographed) at the 90th percentile; full report within 15 minutes (NFR1, NFR2). Reading budget 4 or 8 minutes per job, 6 pages in parallel, 120 s per attempt, 3 retries; 60 s each for building the bill model and running the checks (D-CD15, Contract Design time limits).
- Accuracy targets: lines read correctly at least 95% on digital PDFs and 90% on good photos; "Likely error" at least 90% and "Worth asking" at least 75% correct; measured on at least 100 PDF and 100 photographed bills (NFR4, D-US11).
- Reproducibility from the confirmed lines onward (NFR6, D-US23); every finding traces to page, line, rule and reference version (NFR5).
- Only reading services that have passed the data-processor check, under a signed data-processing agreement with a no-training term, may see a real bill (NFR19, contracts BR9.4). No real bill reaches any environment before the founder decides data residency and hosting (NFR9, `team.md`).
- Inputs checked at every boundary with zod schemas; allow-list logger with no bill content; exact versions for runtime dependencies (contracts unit, TS-1 to TS-6).
- Synthetic bills only in tests and fixtures; the recorded-output adapter in every code test (`team.md`).

Applied directly as design decisions (one sensible resolution each, listed in the artifacts):
- Money arithmetic stays in whole paise; products of a decimal quantity and a rate are computed in exact integers (thousandths of a unit times paise, using big integers for the intermediate) and rounded once (contracts BR2.5). No decimal library.
- Indian-script detection uses the platform's Unicode script classes; hashing uses the platform's SHA-256; dates are parsed by a strict day-first parser and IST is a fixed +05:30 offset (India has no daylight saving). No date, fuzzy-match or OCR library inside the bill model or checks.
- Reader output is treated as untrusted data: it is schema-checked, and text on a bill that looks like an instruction is only ever bill text. Checks have no outside calls, so such text cannot change what a check does.
- Internal speed targets inside the contract limits: building the bill model for 60 pages within 10 s and running every check within 5 s at the 90th percentile, on the test environment with synthetic bills.
- Capacity planning assumes 10,000 audits a month at 10 times pilot volume (NFR14), about 15 pages an audit and a busy hour four times the average, which is about 830 pages an hour for the reader (marked as an assumption to check against pilot data).
- Monitoring signals for this unit: page-read error rate and time per page by reader, could-not-run counts by check and reason, unmatched-line share (how well the catalogue covers real bills), and bill-model and check-run duration. All are counts and timings only.

Carried from Functional Design (to be fixed in this unit's Code Generation plan, not here): R-12 the basis of the printed gross total in CAL-03 and the unassessed amount; R-13 low-confidence times in DOC-04; R-14 a missing bill-stage answer; R-15 naming the tolerance in every rule.

## Q1. Which reading services go into the reader trial

The reader trial (OQ8) picks the service behind the adapter. What goes into it decides cost, privacy and accuracy. A self-hosted open-source reader (for example PaddleOCR with its table model) is free and sends no bill outside our own hosting, but it may struggle with photos, handwriting and merged cells. Paid document-reading services (cloud table OCR, or AI models that read images) usually read photos better; they are paid per page, and each one is another company that sees health data.

A. (Recommended) Start the trial with a free self-hosted open-source reader. Add a paid service only if the free reader misses the NFR4 reading targets on synthetic bills, and then only one that passes the data-processor check. Reason: free, and no outside company holds a copy of any bill; the adapter lets us switch later without changing any check.
B. Trial the free self-hosted reader and one paid AI image-reading service side by side from the start. Reason: a faster answer on which reads photos better, at the cost of per-page charges during the trial.
C. Trial paid services only (one cloud table-OCR service and one AI image-reading service). Reason: likely the most accurate, but every option is paid and involves an outside data processor.
X. Other (please specify)

[Answer]: A

## Q2. How long a paid reading service may keep a page

This applies only if a paid service is used (Q1). Our rule is that no copy of an original stays anywhere once it has been read (FR2.3). Many services keep submitted pages for a while (often up to 30 days) for abuse monitoring unless a zero-retention option is contracted.

A. (Recommended) Only a service that keeps nothing after answering (a contracted zero-retention option) may read a real bill; a service that keeps pages for any time is used only with synthetic bills. Reason: it is the only choice that keeps FR2.3's "no copy remains" true outside our own systems.
B. A service may keep pages for up to 24 hours if the contract says they are then deleted and never used for training. Reason: more services qualify, but a copy exists outside our control for a day.
C. A service may keep pages up to 30 days under its standard terms with a no-training clause. Reason: most services qualify, but this contradicts FR2.3 and the privacy promise to families.
X. Other (please specify)

[Answer]: A

## Q3. Extra encryption for patient identifiers

The page readings this unit stores hold the patient's name, UHID, phone, address and policy number, kept only to compare documents (BR1.7). The session store will be encrypted at rest (NFR7), but which store is used depends on hosting, which is not decided.

A. (Recommended) Encrypt the patient-identifier fields of each page reading inside the application as well, with a key held in the platform's secret store, on top of the store's own encryption; all other bill data relies on the store's encryption and TLS. Reason: the most sensitive fields stay protected whatever store hosting brings, for little cost, because they are read only for one comparison.
B. Rely on the store's encryption at rest and TLS for everything. Reason: simplest, but how strong that is depends on a store not yet chosen.
C. Encrypt all bill content (readings, lines, findings) inside the application. Reason: the strongest, but every check run has to decrypt everything, which adds cost and complexity.
X. Other (please specify)

[Answer]: A

## Consolidated Summary Confirmation

Answers to be used for the bill-analysis NFR requirements:

- Q1, reader trial: start with a free self-hosted open-source reader; add one paid reading service only if the free reader misses the NFR4 reading targets on synthetic bills, and only one that passes the data-processor check (A). Note: a self-hosted reader needs a worker host that can run it, which becomes a hosting requirement (OQ2).
- Q2, retention at a paid service: only a service contracted to keep nothing after answering may read a real bill; any service that keeps pages for any time is used with synthetic bills only (A).
- Q3, identifier encryption: the patient-identifier fields of each page reading are encrypted inside the application with a key from the platform's secret store, on top of the store's encryption at rest; other bill data relies on the store's encryption and TLS (A).
- Applied directly: exact integer paise arithmetic with big-integer intermediates; platform Unicode script classes, SHA-256 and a strict day-first date parser with IST at +05:30; reader output treated as untrusted data; internal targets of 10 s to build the bill model and 5 s to run the checks for 60 pages; capacity planned at about 830 pages an hour at 10 times pilot volume (assumption); monitoring by counts and timings only.
- Carried to this unit's Code Generation plan: Functional Design review points R-12 to R-15.

Does this all look correct before I generate the artifact?

- Looks correct
- Request changes

[Answer]: Looks correct

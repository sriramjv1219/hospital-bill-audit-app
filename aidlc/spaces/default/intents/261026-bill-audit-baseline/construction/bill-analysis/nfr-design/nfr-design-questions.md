# NFR Design Questions — bill-analysis (U4)

This stage turns bill-analysis's security and quality requirements (`construction/bill-analysis/nfr-requirements/security-requirements.md`, NFR1.1 to NFR20.1) into concrete patterns. As a library unit it produces `security-design.md` and `logical-components.md`; the speed, capacity and monitoring patterns that D-CD11 brings in are designed in those two files.

## Already settled (not asked again)

- Free self-hosted readers first (PaddleOCR or tesseract.js), with digital PDFs read from their text layer by pdf.js. Every self-hosted reader runs as a separate process with network access denied (NFR7.5, TS-1, TS-2).
- Patient identifiers and the printed age are encrypted with AES-256-GCM using a per-environment key from the secret store (NFR7.2, TS-3).
- There are three reader tiers: code test suites use the recorded-output adapter, the reader test environment uses synthetic bills only, and production uses approved readers only (NFR7.1).
- The allow-list logger comes from the contracts unit, with three added labels (NFR8.1). Every operation returns a `Result` (contracts BR1.1).
- The time limits and retries are set by the contract: 120 s per attempt, 3 retries, 6 pages in parallel, and 60 s for each build and check step (D-CD6, D-CD15).

Applied directly as design decisions (one sensible resolution each, listed in the artifacts):
- **Identifier key rotation.** The key changes every 30 days. The previous key is kept for 24 hours only, so a session that started before the change can still be read. Session data never lives longer than that, so older keys are destroyed.
- **Network denial.** When the reader runs in a container, its network mode is "none". Otherwise an operating-system firewall rule blocks all traffic for the reader's own user. The isolation test proves it either way, and this becomes a requirement on the hosting decision (OQ2) and a pass condition of the reader trial.
- **Reader probe.** A synthetic probe page is read every minute by a self-hosted reader, and it succeeds when the answer matches the probe's recorded reading. A paid reader is probed every 15 minutes, to limit per-page cost.
- **Metrics.** Metrics are written as allow-listed structured log events (counts and timings), so they work on any host. The tool that turns them into dashboards and alerts is chosen with hosting.
- **Reader pool size.** Six reader processes per worker, set in configuration. That matches the 6 pages read in parallel per job, and at the NFR1.1 page times it covers the busy hour (about 830 pages an hour) with two workers. Whether to add workers is decided by case-processing's queue age (NFR18).
- **Dependencies.** The PDF text-layer reader and the OCR reader run inside the same isolated reader process image, so the worker itself loads no OCR or PDF library.

## Q1. How the worker talks to the self-hosted reader

The reader must be a separate process with no network access (NFR7.5). Loading an OCR model takes several seconds, while the page budget is 22 s for a PDF page and 45 s for a photographed page (NFR1.1).

A. (Recommended) A small pool of long-running reader processes per worker, each fed one page at a time over its standard input and output. A process is replaced after a set number of pages (starting at 200), after any crash, and after any page that times out, so no state builds up between pages. Reason: the model stays loaded, so the page budgets are met, and recycling limits what one process can carry from page to page.
B. A fresh process for every page, ended when the page is done. Reason: the strongest separation between pages, but model loading on every page eats much of the time budget.
C. A separate reader service in its own container, reached over a private local network. Reason: it scales on its own, but it needs a network path, which makes "no network" harder to prove.
X. Other (please specify)

[Answer]: A

## Q2. How a session's bill data is laid out in the store

The store is chosen with hosting. The layout decides how a rebuild, a check run and deletion behave. A large bill holds up to 60 page readings and 2,000 lines.

A. (Recommended) A few whole documents per session: one per page reading, one for the whole bill model (case, bill documents, lines, totals and supporting records), and one per check run. Each document is written in one go and carries its session ID, so a rebuild replaces the bill model atomically and deletion removes everything with that session ID. Reason: it fits any key-value or document store, keeps a rebuild all-or-nothing, and makes deletion simple to prove.
B. One record per entity (each line, total and correction stored separately). Reason: finer updates, but a rebuild touches thousands of records and can be left half-done.
C. One document per session for everything. Reason: simplest, but every page read rewrites the whole document, and readings for the same session cannot be written in parallel.
X. Other (please specify)

[Answer]: A

## Consolidated Summary Confirmation

Answers to be used for the bill-analysis NFR design:

- Q1, reader process: a small pool of long-running, network-denied reader processes per worker, each fed one page at a time over standard input and output, and replaced after 200 pages, any crash or any page that times out (A).
- Q2, store layout: whole documents per session, one per page reading, one for the whole bill model and one per check run. Each is written in one go and tagged with the session, so a rebuild is all-or-nothing and deletion removes everything tagged with the session (A).
- Applied directly:
  - the identifier key rotates every 30 days, with the previous key kept for 24 hours;
  - network denial uses the container's network mode "none", or an operating-system firewall rule for the reader's user, and is a hosting requirement and a reader-trial pass condition;
  - the probe page is read every minute by a self-hosted reader and every 15 minutes by a paid one;
  - metrics are allow-listed log events;
  - the pool has six reader processes per worker;
  - the OCR and PDF readers share one isolated reader image.

Does this all look correct before I generate the artifact?

- Looks correct
- Request changes

[Answer]: Looks correct

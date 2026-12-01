# Tech-Stack Decisions — bill-analysis (U4)

These are the technology choices this unit adds to the existing stack. The base stack is not reopened here: TypeScript in `strict` mode, Next.js 16.4.3, React 19.3.0 and Node v24.19.0 (`aidlc/spaces/default/codekb/hospital-bill-audit-app/technology-stack.md`), plus what the contracts unit added: zod 4 schemas, the allow-listed pino logger, exact runtime versions and the platform ID generator (`construction/contracts/nfr-requirements/tech-stack-decisions.md`). The codekb notes that no OCR or PDF library is installed yet.

## Sources

- Requirements this stack must meet: `security-requirements.md` in this folder (NFR1.1 to NFR20.1).
- What the unit does: `construction/bill-analysis/functional-design/functional-spec.md` and `rules.md`.
- Adapter contract C3 and the time limits: `inception/contract-design/contract-summary.md`.
- Inception requirements NFR4, NFR6, NFR7, NFR19: `inception/requirements-analysis/requirements.md`.
- Answers Q1 to Q3 in `nfr-requirements-questions.md` in this folder.

## Decisions

| ID | Decision | Rationale | Alternatives rejected | Requirements met |
|---|---|---|---|---|
| TS-1 | The reader trial starts with free, self-hosted, open-source readers behind the adapter. The candidates are PaddleOCR with its table-structure model (Apache-2.0, a separate Python process) and tesseract.js (Apache-2.0, a separate Node process). Either way it is its own process, with network access denied at the process or container level (NFR7.5). The trial on synthetic bills picks one; a paid service is trialled only if both miss NFR4.1. | Free, and no outside company sees a bill (Q1 A). One candidate is stronger on tables and the other is simpler to run, so the trial weighs accuracy against running cost. | Paid services from the start (Q1 B, C): per-page cost and an outside data processor before we know we need one. | NFR4.1, NFR7.5, NFR19.1 |
| TS-2 | For digital PDFs, the self-hosted reader process reads the page's own text layer with pdf.js (`pdfjs-dist`, Apache-2.0), with positions. pdf.js runs inside the isolated reader process, not in the worker (NFR7.5). It falls back to OCR only when a page has no text layer. Page bytes for a digital PDF arrive as a one-page PDF; document-intake supplies them that way. | Text from the PDF itself is exact, which is the surest way to the 95% PDF target. The C3 input is plain bytes, so this needs no contract change. | OCR on a rendered image of a digital PDF: loses exact text and adds misreads. | NFR4.1, NFR1.1 |
| TS-3 | Identifier encryption uses the platform's built-in Web Crypto AES-256-GCM, with a random 96-bit nonce per value and a per-environment key from the secret store. No crypto library is added. | Standard authenticated encryption with no dependency (Q3 A). | A crypto library: unnecessary. Store-only encryption: depends on a store not yet chosen. | NFR7.2 |
| TS-4 | Money arithmetic uses JavaScript's built-in big integers for intermediate products, and whole-number paise everywhere else. No decimal library. | Exact and dependency-free; the bound of ₹100 crore (contracts BR2.3) keeps final values within safe integers. | A decimal library: one more dependency for what integers already do exactly. | NFR6.1 |
| TS-5 | Text handling uses the platform's Unicode script classes for Indian-script detection and its SHA-256 for page fingerprints and input digests. A strict day-first date parser is written in the unit, with IST at a fixed +05:30. No date or fuzzy-matching library. | Deterministic, small and fully testable; India has no daylight saving. | A date library: its lenient parsing could read 03/04 month first. Fuzzy matching: not deterministic enough for NFR6 under Q2 A of Functional Design. | NFR6.1, NFR13.1, BR1.4 |
| TS-6 | A paid reader, if one is added (TS-1), is reached through its official HTTPS API. It is configured only from the approved-reader list, and that list holds the data-processing agreement, no-training and zero-retention evidence. Its credentials come from the secret store. | Keeps NFR19.1 checkable in configuration (Q2 A). | Wiring by code change alone: nothing stops an unapproved reader. | NFR7.1, NFR7.7, NFR19.1 |
| TS-7 | Property tests for the parsers and the arithmetic use fast-check (MIT, development dependency) under Jest. | Finds edge cases such as grouping, signs and rounding boundaries that examples miss. | Example tests only: weaker on the parsing edge cases that drive misreads. | NFR6.1, NFR20.1 |
| TS-8 | The reader process's program and model files are pinned to exact versions, with checksums recorded in the repository and verified at start-up. | What was measured in the accuracy run is exactly what runs (NFR16.1). | Floating versions: a silent model change would bypass the accuracy run. | NFR7.5, NFR16.1 |

## Not decided here

- The worker host that runs the self-hosted reader, and the session store, are chosen with hosting (OQ2) and designed in Infrastructure Design.
- Which self-hosted candidate wins, and whether a paid reader is needed, is decided by the reader trial (OQ8).
- Exact library versions are the current stable releases at Code Generation, recorded exactly (contracts TS-6).

## Assumptions & Open Questions

- Running PaddleOCR adds a Python runtime to the worker image. If that is unwelcome when hosting is decided, tesseract.js keeps the stack in Node, at a possible accuracy cost the trial will show. [assumption]
- document-intake (U3) is assumed to pass digital-PDF pages as one-page PDFs and photographed pages as images. Its Functional Design must confirm this. [assumption]

# Logical Components — bill-analysis (U4)

This is the component-level view of where bill-analysis's security and quality patterns apply. It sets out boundaries, failure domains, the blast radius of each failure and what is shared. It bridges `security-design.md` in this folder to Infrastructure Design. bill-analysis is a library embedded in the worker, the app (reads only) and the offline accuracy runner (`inception/units-generation/unit-of-work.md`, U4). Its one separately running part is the reader process.

## Sources

- Patterns placed here: `security-design.md` in this folder.
- Requirements: `construction/bill-analysis/nfr-requirements/security-requirements.md` and `tech-stack-decisions.md`.
- Operations and workflows: `construction/bill-analysis/functional-design/functional-spec.md`.
- Interface C10, adapter C3, time limits and D-CD15: `inception/contract-design/contract-summary.md`.
- Answers Q1 and Q2: `nfr-design-questions.md` in this folder.

## Component inventory

| Component | Runs in | Responsibility | Holds | Patterns applied |
|---|---|---|---|---|
| BillAnalysisFacade | Worker, app, offline runner | The C10 operations; checks inputs, then calls the parts below; returns `Result` | Nothing | Strict input schemas (NFR7.4); session scoping (NFR7.3) |
| ReaderGateway | Worker; offline runner | The only outbound path for page bytes; approved-reader list and tier check | Reader configuration | Single exit (NFR7.1, NFR19.1); residency gate (NFR9.1) |
| ReaderPool | Worker; offline runner | Six long-running reader processes, one page each at a time, recycled after 200 pages or any fault | Process handles only | Warm pool (Q1 A); time limit and retries (D-CD6); recycling (NFR7.5) |
| ReaderProcess | Its own process or container, no network | PDF text layer (pdf.js) and OCR (PaddleOCR or tesseract.js) for one page | One page, in memory or a wiped memory-backed temp folder | Network denial, no disk residue, model checksums (NFR7.5, NFR16.1) |
| RecordedOutputAdapter | Code test suites only | Returns recorded readings of synthetic bills | Fixtures | Code-test tier only (NFR7.1) |
| BillModelBuilder | Worker | Parsing, documents, lines, catalogue matching, case details, consistency (W2 to W4) | Nothing between calls | Exact arithmetic (NFR6.1); lookup maps (NFR1.2) |
| CheckEngine | Worker; offline runner | The 33 checks (W5, W6) | Nothing between calls | Determinism (NFR6.1); state from snapshot only (NFR4.2) |
| IdentifierVault | Worker; app | Seals and opens the six restricted values | Keys in memory, from the secret store | AES-256-GCM with session and field bound in (NFR7.2) |
| BillAnalysisStore | Worker; app | Session documents: page readings, the bill model, check runs (Q2 A) | All session bill data | Whole-document writes conditional on the closed-session marker; marker-then-sweep deletion (NFR7.3, NFR8.2) |
| AnalysisTelemetry | Worker; app | Allow-listed metric and log events | Nothing | Allow-list (NFR8.1); events of section 6 of `security-design.md` (NFR18.1) |
| ReaderProbe | Worker | Reads the synthetic probe page every minute (self-hosted) or every 15 minutes (paid) | The probe page and its recorded reading | Availability measure (NFR3.2) |

```mermaid
flowchart LR
    CP[case-processing] --> F[BillAnalysisFacade]
    UI[family-ui] --> F
    RUN[accuracy-runner] --> F
    F --> G[ReaderGateway]
    G --> P[ReaderPool]
    P -->|stdin/stdout, one page| RP[ReaderProcess no network]
    F --> B[BillModelBuilder]
    F --> C[CheckEngine]
    B --> V[IdentifierVault]
    F --> S[BillAnalysisStore]
    V --> S
    F --> T[AnalysisTelemetry]
    PR[ReaderProbe] --> G
```

<!-- Text fallback: case-processing, family-ui and accuracy-runner call the BillAnalysisFacade. The facade uses the ReaderGateway, which uses the ReaderPool, which sends one page at a time over standard input and output to a ReaderProcess with no network. The facade also uses the BillModelBuilder, the CheckEngine, the BillAnalysisStore and AnalysisTelemetry. The BillModelBuilder uses the IdentifierVault, which writes sealed values through the store. The ReaderProbe reads its probe page through the gateway. -->

## Trust boundaries

| Boundary | Crosses it | Protection |
|---|---|---|
| Worker ↔ ReaderProcess | Page bytes in; one PageReading out | Local standard input and output only; strict schema on the way out; no network in the reader (NFR7.4, NFR7.5) |
| Worker ↔ paid reader (if ever added) | Page bytes over TLS | Approved list with agreement, no-training and zero-retention terms (NFR19.1) |
| bill-analysis ↔ session store | Sealed identifiers and bill content | Store encryption at rest and TLS; identifiers sealed (NFR7.2, NFR7.6) |
| bill-analysis ↔ secret store | Keys and reader credentials, at start-up | Platform secret store only (NFR7.7) |
| bill-analysis ↔ other units | C10 operations | Typed `Result`, session IDs checked upstream (contracts BR1.1, BR3.3) |

## Failure domains and blast radius

| Failure | Blast radius | Contained by |
|---|---|---|
| One reader process crashes or hangs | One page attempt | Replace the process; adapter retries; page marked failed after retries (BR1.2) |
| All reader processes fail | Reading for jobs on that worker | Supervisor restart within 60 s; pages failed with a retry offered; probe alert (NFR3.1) |
| A malformed or hostile reader answer | That attempt | Strict schema; process recycled (NFR7.4) |
| Bill-model build fails | One session's build step | Nothing stored; previous model kept; retry offered (W2) |
| One check faults | That check's outcome in one run | Could not run, internal error; other checks run (BR6.13) |
| Missing identifier key | The whole worker | Refuses to start, so nothing is stored unencrypted (NFR7.2) |
| Store unavailable | Jobs needing the store | `STORE_UNAVAILABLE` after the store retries; step failed and retried (Contract Design time limits) |

## Shared resources

- **Session store:** shared with the other session-data owners. bill-analysis uses only its own keys and deletes through the contracts registry.
- **Secret store:** shared. bill-analysis reads its identifier key and any reader credential.
- **Worker host:** shared with case-processing's job runner. The reader pool needs its own CPU share and memory limit, set in Infrastructure Design, so OCR load cannot starve the job runner.
- **Allow-list logger:** shared from the contracts unit, with three labels added.

## For Infrastructure Design

- The worker host must run the reader image with network denied, as an unprivileged user, with a memory-backed temp folder and a CPU and memory limit per reader process.
- Plan two workers at peak for the busy hour, scaled by queue age, unless the reader trial shows faster page times.
- The identifier key and its 30-day rotation live in the platform's secret store, with each new key published 24 hours before it is used, and keys readable by every process.
- The session store must support a write that is atomically conditional on a closed-session marker, by a transaction, a conditional put or a per-session lock. Without it, deletion cannot be proved across several processes (`security-design.md` section 5).
- The approved-reader list and the tier are set per environment.

## Assumptions & Open Questions

- A Python runtime is needed in the reader image if PaddleOCR wins the trial. The worker image itself stays Node only. [assumption]
- The CPU and memory figures per reader process come from the reader trial.

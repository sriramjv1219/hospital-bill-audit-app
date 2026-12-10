# Tech-Stack Decisions — findings-report (U6)

These are the technology choices this unit adds to the existing stack. The base stack is not reopened here: TypeScript in `strict` mode, Next.js 16.4.3, React 19.3.0 and Node v24.19.0 (`aidlc/spaces/default/codekb/hospital-bill-audit-app/technology-stack.md`), plus what the contracts unit added: zod 4 schemas, the allow-listed pino logger, exact runtime versions, the platform ID generator and the `server-only` marker (`construction/contracts/nfr-requirements/tech-stack-decisions.md`). bill-analysis already added fast-check as a development dependency (its TS-7). Every choice below is free.

## Sources

- Requirements this stack must meet: `security-requirements.md` in this folder (NFR1.1 to NFR20.1).
- What the unit does: `construction/findings-report/functional-design/functional-spec.md`, `rules.md` and `entities.md` (TextCatalogue, ReportContent).
- Interfaces C1 and C11 and the time limits: `inception/contract-design/contract-summary.md`.
- Inception requirements NFR6, NFR11, NFR13 and NFR17: `inception/requirements-analysis/requirements.md`.
- Answers Q1 to Q4 in `nfr-requirements-questions.md` in this folder.

## Decisions

| ID | Decision | Rationale | Alternatives rejected | Requirements met |
|---|---|---|---|---|
| TS-1 | Letters, finding wording and report text are filled by typed slot filling written in the unit: each template in the catalogue is a list of fixed text pieces and named slots, and each slot's value type is checked by the compiler. No template engine and no AI service. | Deterministic, with nothing that runs code from a template; the output is plain-text segments, not HTML (NFR7.6). Letters as fixed templates was settled in Functional Design (Q5 A). | A template engine such as Handlebars or Mustache: a dependency, HTML-escaping rules that do not fit plain text, and logic inside templates that the wording tests cannot see. | NFR6.1, NFR7.6, NFR17.1, NFR19.1 |
| TS-2 | The text catalogue is a set of typed TypeScript modules in the repository, declared as constants and checked by a zod schema in the tests, with `contentVersion` as a constant beside them. The wording rules (banned words and withholding phrases) are a separate module, so `checkWording` can import it alone. | Typed and reviewed like code, versioned with the release (Q4 A of Functional Design), and the browser gets only the small rules module. | JSON files: no compile-time check of slot names. A content service or database: a running dependency and a second release path for wording. | NFR13.1, NFR17.2, NFR17.3, NFR11.2 |
| TS-3 | The wording guard is written in the unit with no NLP library: text is normalised (Unicode NFKC and lower case), then matched against the catalogue lists with word-start patterns and listed common forms. The same function runs on the server and, through `checkWording`, in the browser. | Small, dependency-free and identical in both places, so a letter that passed on the server passes on the device. | An NLP or profanity library: larger than the 15 KB budget (NFR11.2), with word lists we do not control. | NFR7.5, NFR11.2, NFR11.3, NFR17.1 |
| TS-4 | Flesch reading ease is computed by a small English syllable counter written in the unit. It runs in the tests only, over every explanation template and the synthetic report corpus, not at runtime. | Free, deterministic across upgrades, and no ESM-only package to transform for Jest. The score gates the catalogue, not each report. | The `syllable` or `text-readability` packages: workable, but ESM-only or with dictionaries that can change scores between versions. | NFR17.1 |
| TS-5 | Finding IDs use the platform's built-in Web Crypto HMAC-SHA-256 keyed by the session ID, keeping 16 bytes as 22 URL-safe base64 characters; the outcomes digest uses its SHA-256. No crypto library. | Built in to Node 24, one-way, and gives the shared ID wire form unchanged. | A hash library: unnecessary. A random ID: marks and ratings would not stay on the same finding after a re-run (BR2.5). | NFR6.1, NFR7.7 |
| TS-6 | Amounts are formatted by a small formatter written in the unit (₹, lakh and crore grouping, paise only when not zero), and dates and times by a formatter with IST fixed at +05:30. Money and Top 3 scores use whole-number paise and the platform's big integers for products. | Output stays byte-identical across Node and ICU upgrades (NFR6.1); ICU updates have changed formatted spacing before. India has no daylight saving. Matches bill-analysis TS-4 and TS-5. | `Intl.NumberFormat("en-IN")` and `Intl.DateTimeFormat`: correct today, but their output can change with the platform's ICU data. A decimal or date library: one more dependency. | NFR6.1, NFR13.1 |
| TS-7 | Property tests use fast-check (MIT, development dependency, already in the repository) under Jest: the money sums (BR3.2, BR3.3, BR5.4), grouping stability (BR2.2) and the Top 3 order (BR9.2). | Finds the rounding, credit and tie cases that examples miss. | Example tests only: weaker on the sums that must hold to the paisa. | NFR6.1, NFR20.1 |
| TS-8 | Report content is compressed by the server or host's standard gzip or Brotli response compression. The 300 KB budget is measured in a Jest test with the platform's built-in zlib gzip on the largest synthetic 2,000-line bill. | No extra code in the unit; the test measures the same compression a phone receives at its worst. | Hand compression inside the payload: adds work on the phone and breaks plain JSON. | NFR11.1 |
| TS-9 | The `checkWording` module is kept browser-safe: it imports only the wording-rules module (TS-2) and its own code, which a test enforces. The letter page's script size is read from the page-size report that the automatic checks already produce for NFR11. | Keeps the device check small and free of server code without a new size tool. | A separate bundle-analysis tool: duplicates the existing page-size report. | NFR7.5, NFR11.2 |
| TS-10 | `ReportContent` (schemaVersion 1), `GeneratedLetter`, `FirstLook` and the extract shape are zod schemas in the contracts folder, under contracts TS-1; served responses are checked against them in the tests. | One declaration for family-ui and this unit, and the OpenAPI for C1 is generated from it (contracts TS-2). | Hand-written types per unit: drift between producer and consumer. | NFR7.2, NFR12.1 |

## Not decided here

- The store for report data, and so its encryption, region and connection settings, is chosen with hosting (OQ2) and designed in Infrastructure Design.
- How the automatic checks flag a wording change and how the founder's sign-off is recorded is designed in the CI Pipeline stage.
- Where alerts go is designed in Observability Setup.
- Exact library versions are the current stable releases at Code Generation, recorded exactly (contracts TS-6).

## Assumptions & Open Questions

- The host is assumed to compress responses with gzip or Brotli by default. If the chosen host does not, the app server's own compression is turned on. [assumption]
- The English syllable counter's heuristic is assumed accurate enough to gate at a score of 60. It is checked against a short list of hand-counted sentences in its own tests. [assumption]

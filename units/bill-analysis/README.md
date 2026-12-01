# bill-analysis (U4)

Reads bill pages, builds the bill model and runs the 33 checks. It calls no other unit; its
callers use the C10 facade in `index.ts` (`createBillAnalysis`). Every module is server-only.

**No real or redacted bill may ever be used here** — not in tests, fixtures, logs, screenshots or
git, and not in any folder the AI coding assistant can read. Every bill in this unit's tests is
generated from invented values.

## Structure

| Folder                 | What it holds                                                                                                                              | Design                               |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------ |
| `index.ts`             | The C10 facade: every operation checks its input with the strict contracts schema and returns a `Result`                                   | functional-spec.md sections 1 to 13  |
| `model/`               | Strict zod shapes: readings, the bill model, checks, `AnalysisSettings`, `LabelledBill`, what is read from a rule snapshot                 | entities.md                          |
| `parse/`               | Amounts (lakh and crore, into whole paise), day-first dates and IST times, quantities, scripts, text normalisation, page fingerprints      | BR2.1 to BR2.5                       |
| `reading/`             | The reader gateway, tiers and approved-reader list, page checks, the reader pool and channel, the recorded-output adapter, `readPage` (W1) | BR1.1 to BR1.7                       |
| `vault/`               | Sealing the six restricted values, the key ring, the secret-store interface                                                                | BR1.7, CN-IF1                        |
| `store/`               | The session store, the bill-model and check-run repositories, the per-session queue shared by writes and deletion                          | security-design.md section 5         |
| `builder/`             | `buildBillModel` (W2): duplicate pages, documents, lines, matching, supporting records, case details, totals, consistency                  | BR3, BR4, BR5                        |
| `corrections/`         | `applyCaseConfirmation` (W3), `applyLineCorrection` (W4)                                                                                   | BR2.6, BR3.11, BR5.5 to BR5.8        |
| `checks/`              | The runner (W5, W6), the 33 definitions, and the checks by family: `calc/`, `dup/`, `stay/`, `price/`, `package/`, `document/`, `shadow/`  | BR6 to BR15                          |
| `views/`               | `viewCase`, `viewLines`, `consentedExtract` (W7)                                                                                           | BR16.3, BR16.4                       |
| `telemetry/`           | Event names, the logger value checks, alert rules                                                                                          | security-design.md sections 6 and 12 |
| `probe/`               | The reader probe and its probe pages                                                                                                       | NFR3.2                               |
| `jobs/`                | The key-retirement job, its own process                                                                                                    | CN-IF1                               |
| `fixtures/snapshot.ts` | The fixture rule snapshot, synthetic values only, until rules-access (U9) is built                                                         | functional-spec.md section 16        |

The checks read their states (live, shadow, off) and every number from the snapshot; this unit
never sets a state. They use no clock, random value or outside call, and money is whole paise
with big-integer arithmetic, rounded once, so the same input gives identical outcomes.

## Reader tiers

The gateway refuses to start unless the wired reader's entry in `reading/approved-readers.json`
allows the tier:

| Tier                   | Profile                                          | Readers                                                                                               |
| ---------------------- | ------------------------------------------------ | ----------------------------------------------------------------------------------------------------- |
| `code-tests`           | `test`, `skeleton`                               | `recorded-output` only                                                                                |
| `reader-test`          | `reader-test`                                    | `pdfjs-text`, `tesseract-js`, `paddleocr` (trial)                                                     |
| `production-synthetic` | `launch` with `READER_TIER=production-synthetic` | `pdfjs-text`, `tesseract-js`                                                                          |
| `production-real`      | `launch` with `READER_TIER=production-real`      | none until the founder's data-residency decision and an accuracy record for that exact reader version |

A paid reader also needs its agreement terms in the list and a `DECIDED_REGION` that matches its
region. No paid reader is listed.

## The reader image

`reader/` is the reader program, run as its own process: `reader/Dockerfile` builds the everyday
image (distroless Node 24, Debian 13, no shell, unprivileged), and `reader/reader-image.lock.json`
pins every engine and model file with its SHA-256, which the reader checks at start-up
(`npm run reader:lock` checks the lock). `reader/trial/paddle/` is the trial-only PaddleOCR
image.

## Running the tests

Run `nvm use` first (Node v24.19.0), then:

```bash
npx jest tests/unit/bill-analysis --coverage   # this unit's unit and integration tests
npx jest tests/unit/bill-analysis/checks       # the runner and the 33 checks
npx jest -c jest.reader.config.ts tests/reader # the reader image tests (needs Docker)
npx playwright test tests/e2e/skeleton         # the skeleton journey, phone and desktop
```

The reader tests skip with a message when Docker is not running locally and fail in CI. The
`reader-checks` job in `.github/workflows/checks.yml` runs them when `reader/**`,
`units/bill-analysis/reading/**`, `units/bill-analysis/checks/**` or the lock file change.

## The synthetic fixtures

```bash
npx tsx scripts/synthetic-bills/generate.ts
```

writes the generated pages, their recordings and answer keys to
`tests/fixtures/synthetic/bill-analysis/` and the probe pages to `probe/pages/`. Running it again
gives byte-identical files; a test checks this. Every value in them is invented.

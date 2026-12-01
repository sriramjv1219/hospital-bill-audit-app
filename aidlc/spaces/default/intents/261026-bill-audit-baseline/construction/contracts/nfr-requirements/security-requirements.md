# Security Requirements — contracts (U1)

The contracts unit holds no data at runtime, but every boundary in the product is shaped by it: the typed `Result`, the error-code registry, typed IDs, money and date types, the session-keyed registry, the four shared interfaces, and the walking-skeleton stand-ins (`construction/contracts/functional-design/functional-spec.md` and `rules.md`). These requirements make those shapes safe by construction, so every unit that uses them inherits the protection. Speed, scaling, availability and monitoring targets belong to the service and UI units and are not set here.

Each requirement carries its inception NFR ID with a sub-number (`inception/requirements-analysis/requirements.md`).

## Sources

- Functional design of this unit: `construction/contracts/functional-design/functional-spec.md` (workflows 1 to 7, change notes CN-1 to CN-6) and `rules.md` (BR1 to BR10).
- Requirements NFR5 to NFR8, NFR12, NFR13, NFR16, NFR19 to NFR21 and FR2.3, FR2.10, FR4.9: `inception/requirements-analysis/requirements.md`.
- Cross-cutting rules, error mapping, C1 cookie and route rules, C3 adapter rules, C5 result file: `inception/contract-design/contract-summary.md` (D-CD1 to D-CD16).
- Current stack and what is missing (no validation library, no logger): `aidlc/spaces/default/codekb/hospital-bill-audit-app/technology-stack.md`.
- Team practices: `aidlc/spaces/default/memory/team.md` (synthetic bills only, dependency checks, secret scanning).
- Answers Q1 to Q3 in `nfr-requirements-questions.md` in this folder.

## Data classification at the contract boundaries

| Class | What | Handling required |
|---|---|---|
| Restricted | Page images, bill text and line values, PDF passwords, declarations about the patient | Never logged, never in an error or reason, never in a URL; passwords used once and never stored (FR4.9) |
| Confidential | Session IDs | Only in the HttpOnly cookie and the session and owner stores; never logged or in a URL (BR3.4) |
| Internal | Error codes, record IDs of non-session kinds, step names, durations, counts, rule versions | May be logged through the allow-list (NFR8.1) |

## Requirements

| ID | Requirement | Measure (pass/fail) | Source |
|---|---|---|---|
| NFR7.1 | Every input crossing a boundary (REST routes, rule-snapshot files, the accuracy result file, every unit operation's input) is checked at runtime against one declared schema per shape: types, ranges, ID prefixes, money sign policy and magnitude bound, date forms. The type used in code is derived from the same schema. | A contract test sends each malformed input class (wrong type, out-of-range, wrong ID prefix, negative non-negative amount, amount over the bound, bad date) to each boundary and gets `VALIDATION_FAILED`; no boundary has a hand-written type that is not derived from its schema | Q1 A; BR2.1 to BR2.6, BR3.1 |
| NFR7.2 | Schemas for file shapes and request bodies are strict: an unknown field is refused, not ignored. For the accuracy result file the refusal is `UNLISTED_FIELD` at any depth; for request bodies it is `VALIDATION_FAILED`. | Test: one extra field at top level and one nested, each refused with the right code | Q1 A; BR4.2; D-CD7; C1 `CaseConfirmation` |
| NFR7.3 | Random IDs carry at least 128 bits from the platform's cryptographically secure generator (16 bytes, URL-safe base64, after the kind prefix). | Unit test: 10,000 generated IDs are all distinct, all 22 characters after the prefix, and the generator calls only the secure source | BR3.2; decision applied directly (questions file, "Already settled") |
| NFR7.4 | Every session-scoped lookup checks the record belongs to the caller's session and answers `NOT_FOUND` exactly as for a missing ID (no difference in code, message or timing class). | Cross-session test with two synthetic sessions on every stand-in lookup | BR3.3; ADR-004 |
| NFR7.5 | Error responses to a browser carry only the registry's browser code, its HTTP status and the text-catalogue message; no reason, stack trace, internal path or library message. | Route test forces each failure class and checks the body has exactly `code`, `message` and, for `LIMIT_*`, `limit` | BR1.6, BR1.7; CN-2 |
| NFR7.6 | The contracts folder is split: a types-only part that client screens may import, and a server-only part (registries, validators, stand-ins, ID generator, logger) that fails the build if imported into client code. | Build fails when a client component imports the server-only part (checked by a test fixture) | Decision applied directly (questions file, "Already settled"); FR2.10 |
| NFR7.7 | The skeleton's session cookie uses the C1 attributes: HttpOnly, Secure, SameSite=Lax, name `hbc_session`, never placed in a URL. | Playwright test reads the cookie attributes; URL scan finds no session ID | C1; US7.9 via C1; BR10.5 |
| NFR7.8 | Every state-changing stand-in route refuses a request whose `Origin` is not our own site with `403 ORIGIN_REJECTED`, and every response that carries bill data has `Cache-Control: no-store`. | Route tests with a foreign Origin and a missing Origin; header check on every route | D-CD8; FR2.10; BR10.5 |
| NFR7.9 | Runtime dependencies are declared with exact versions; every change to them is a reviewed pull request; `npm audit` blocks high and critical findings; package signatures are verified. | `package.json` has no `^` or `~` on runtime dependencies (checked by a script in the automatic checks); the audit and signature checks run before merge | Q3 A; `team.md` Deployment |
| NFR8.1 | Logging goes through one wrapper that writes only fields on a fixed allow-list (event name, error code, record IDs of non-session kinds, step, duration, count, rule versions). Any other field is dropped before writing; free-text messages are fixed strings chosen by the code, never built from input. | A test pushes synthetic bill content, a synthetic password and a session ID through every failure path of every stand-in and scans all log output and error reports: none of it appears | Q2 A; BR1.4, BR3.4, BR9.1; FR2.3 |
| NFR8.2 | Session data deletion follows the registry: the deletion list is derived from it, owners refuse writes once deletion starts, and deletion is confirmed only when nothing remains, including temporary files. | The Bolt 1 failure-path tests in functional-spec.md section 7 pass (failed read, late write, owner retry, registry drift) | BR5.1 to BR5.10; ADR-002 |
| NFR8.3 | The document-intake stand-in deletes each original once it is read, including when reading fails, and at session end; no copy remains in temporary folders, logs or error reports. | End-to-end and unit tests on the skeleton fixture and the fixture marked to fail | FR2.3; BR10.2 |
| NFR8.4 | A PDF password, when the real document-intake accepts one, crosses the boundary once, is never stored or logged, and is classified restricted. The stand-in does not accept passwords (`unlockPdf` is NOT_IMPLEMENTED). | Log scan test (NFR8.1) includes a password field | FR4.9; functional-spec.md section 7 |
| NFR5.1 | Every rule-dependent output shape carries the `ruleLibraryVersion` and `referenceDataVersions` it used, and the stub report shows both. | End-to-end test reads both versions on the stub report | NFR5; FR8.17; BR8.1 |
| NFR6.1 | Money calculations round once, half away from zero, to a whole paisa; a published rule snapshot never changes. | Two runs of the skeleton fixture produce byte-identical stub reports apart from record IDs and times | NFR6; BR2.5, BR8.2 |
| NFR12.1 | The stand-in screens use native, labelled form controls and pass an automated accessibility check (WCAG 2.2 AA rules) in the skeleton's end-to-end test. Full NFR12 conformance is family-ui's. | The axe check in the Playwright test reports no violations | NFR12 |
| NFR13.1 | No user-facing text lives in the contracts unit; errors reach users only through message keys of the form `error.<code>`, resolved from the text catalogue. | A test checks every registry code with a browser code has a catalogue entry | NFR13; BR1.6 |
| NFR16.1 | The accuracy result file schema requires `serviceApproved`, the reader, prompt-or-model and rule versions, and refuses unknown versions and fields. | Import tests with a missing `serviceApproved`, an unknown `schemaVersion` and an extra field | NFR16; C5; BR4.1, BR4.2 |
| NFR19.1 | Only reading services that have passed the data-processor check may be wired behind the bill-reader adapter; tests and the skeleton wire only the recorded-output adapter. | A configuration test fails if any adapter other than the recorded-output one is wired in a test or skeleton build | NFR19; BR9.4, BR10.3 |
| NFR20.1 | The contracts unit's code is covered by shape tests for every interface operation and behaviour tests for every implemented stand-in operation, with synthetic fixtures only, and counts toward the 80% line-coverage floor. | Coverage report for the contracts folder and stand-ins is at least 80% of lines | NFR20; BR10.1; `team.md` Testing Posture |
| NFR21.1 | Bolt 1, which this unit carries, sets `NEXT_TELEMETRY_DISABLED=1` in the automatic checks and leaves `experimental.agentFeedback` off. | The check configuration and `next.config.ts` show both | NFR21; bolt-plan 1a |

## Threat summary at the contract boundaries (STRIDE)

| Threat | Where | Mitigation | Requirement |
|---|---|---|---|
| Spoofing a session | Session cookie, IDs in URLs | HttpOnly, Secure, SameSite cookie; Origin check; 128-bit random IDs; same-session lookups | NFR7.3, NFR7.4, NFR7.7, NFR7.8 |
| Tampering with inputs or files | REST bodies, snapshot and accuracy files, upload chunks | Strict schemas; checksum on completion (D-CD3); unknown versions refused | NFR7.1, NFR7.2, NFR16.1 |
| Repudiation | Not a contract-level concern for anonymous families; staff actions are logged by rules-access (FR15.2) | — | — |
| Information disclosure | Logs, error responses, client bundles, shared caches | Allow-list logger; browser errors from the catalogue only; server-only split; no-store | NFR7.5, NFR7.6, NFR8.1, NFR7.8 |
| Denial of service | Upload routes | File and size limits enforced at announce (LIMIT_FILES, LIMIT_FILE_SIZE); rate limits are set by the service units' NFR Requirements | NFR7.1 |
| Elevation of privilege | Cross-session reads; stand-ins reaching launch | Same-session lookups; NOT_IMPLEMENTED only in stand-ins and no stand-in wired at launch (BR10.6) | NFR7.4 |

## Not applicable to this unit

NFR1 to NFR4, NFR9 to NFR11, NFR14, NFR15, NFR17 and NFR18 set speed, availability, accuracy, residency, incident, device, scaling, rule-audit, wording and monitoring targets for the units that run, store or show things. The contracts unit has no runtime of its own; see `traceability.json` for each justification.

## Assumptions & Open Questions

- The open point from this unit's functional design check, that two runs could resume the same ENDING session at once and store the consented record twice, is a session-privacy and feedback-insights concern; it is carried as an open question to their designs, and the skeleton never stores a consented record (functional-spec.md section 7).
- Rate limits for the upload and session routes are set in the service units' NFR Requirements, not here.

# Security and Quality Requirements — findings-report (U6)

findings-report turns live check outcomes into findings, builds the first look, the report content and the Billing Desk Summary, generates letters on request and owns the wording guard. It stores findings, withheld findings, marks, the first look, report revisions and a read-only copy of the bill details. It holds none of the patient identifiers, but the bill details copy and the findings are health data. It is tagged a library unit, so this stage writes security requirements and tech-stack decisions. Contract Design D-CD11 adds that its stores are covered exactly as a service unit's would be, so the speed, capacity, reliability and monitoring targets that apply to this unit are written here as well, under their own heading.

Each requirement carries its inception NFR ID with a sub-number. Each one can be checked by the test or review named beside it.

## Sources

- Inception requirements NFR1 to NFR21, FR10, FR11, FR13: `inception/requirements-analysis/requirements.md`.
- Interfaces C1, C11 and C13, D-CD5, D-CD11, the time limits and the error mapping: `inception/contract-design/contract-summary.md`.
- ADR-002 (session-scoped data), ADR-007 (letters and PDFs never stored), ADR-010: `inception/domain-design/decisions.md`.
- What this unit stores and does: `construction/findings-report/functional-design/functional-spec.md` (workflows W1 to W8, sections 13 to 15), `rules.md` (BR1 to BR14) and `entities.md`.
- The second design review's open points R-08, R-11, R-15, R-19 and R-24 to R-27: `construction/findings-report/functional-design/reviews/review-02.md`.
- The contracts unit's security requirements and stack (allow-list logger, zod schemas, exact versions, the `server-only` marker): `construction/contracts/nfr-requirements/`.
- bill-analysis's choice of store encryption for bill content other than identifiers, and its identifier rule: `construction/bill-analysis/nfr-requirements/security-requirements.md` (NFR7.2, NFR7.6, NFR8.3).
- Team practices (no shared cache, synthetic data, coverage, automatic checks): `aidlc/spaces/default/memory/team.md`.
- Answers Q1 to Q4 and the decisions applied directly: `nfr-requirements-questions.md` in this folder.

## Data classification

| Data | Where it lives | Class | Protection |
|---|---|---|---|
| Bill details copy: line descriptions as read, standard descriptions, amounts, dates, bill numbers, hospital name | ReportBillDetails, with each revision | Confidential (health data) | Store encryption at rest and TLS (NFR7.3); session-scoped (NFR7.1); deleted with the session (NFR8.2) |
| Findings and withheld findings: check, category, class, confidence, route, line shares, wording | Finding, WithheldFinding | Confidential (health data) | As above |
| Report content: the seven parts, the Billing Desk Summary, the checklist, the dispute pack | ReportRevision content | Confidential (health data) | As above; served with "no-store" (NFR7.4) |
| First look: count, topics, total billed, advances, balance due, largest categories | FirstLookSummary | Confidential | As above |
| Marks (Will ask, Not pursuing) | FindingMark | Confidential | As above |
| Whether the patient has passed away (the audience) | Passed in with each read; never stored by this unit | Confidential (sensitive) | In memory only for the call (NFR8.5) |
| Generated letters | Returned only; never stored | Confidential | Never stored or logged (NFR8.3) |
| Letter text the family edits | The family's device only | Confidential | Never leaves the device (NFR7.5) |
| Patient identifiers (name, UHID or IP number, phone, address, policy number, printed age) | Not held: they stay in bill-analysis's page readings | Restricted | Kept out of this unit by design and by test (NFR8.4) |
| Text catalogue and wording rules | Repository, and bundled into the browser for `checkWording` | Public | Reviewed changes only (NFR17.2) |
| Counts, timings, error codes, check IDs, field names, template IDs, step keys, versions | Logs and metrics | Internal | Allow-list only (NFR8.1) |

## Requirements

| ID | Requirement | Verification | Source |
|---|---|---|---|
| NFR7.1 | Every operation checks that the records it reads or writes belong to the caller's session and answers `NOT_FOUND` otherwise. A finding ID from another session is never accepted by `setMark`. Once deletion of a session has started, every write returns `SESSION_INVALID`. | Cross-session test (two sessions; one marks the other's finding and reads its report); late-write test after deletion starts. | BR1.6; BR11.1; contracts rule 5.9 |
| NFR7.2 | Every input is checked against its strict schema before anything is stored: the run, the outcomes, the snapshot and the bill details must belong together (BR1.4); the bill details hold at most 20,000 lines and every text field keeps its maximum length from `entities.md`; a mark, a letter type and an audience take only their listed values. `checkWording` accepts text of at most 20,000 characters and answers `VALIDATION_FAILED` above that. | Schema tests with unknown fields, oversize lists and texts, mismatched run and snapshot versions, and unknown mark and letter values. | NFR7; BR1.4; contracts NFR7.1; decision applied directly (the `checkWording` bound) |
| NFR7.3 | Every store this unit uses is encrypted at rest, and every connection to it uses TLS 1.2 or later. Stored report data is not encrypted again inside the application, because this unit holds none of the patient identifiers (NFR8.4). Store credentials come only from the platform's secret store. | Configuration review when hosting is decided; a connection test refuses plain text; secret scan in the automatic checks. | NFR7; decision applied directly; `team.md` |
| NFR7.4 | Report content, the first look and letters are served with "Cache-Control: no-store" and are never prerendered, prefetched or put in any shared cache. | Response-header test on every C1 route this unit serves; a build check finds these routes dynamic. | `team.md`; ADR-007; decision applied directly |
| NFR7.5 | `checkWording` runs on the family's device as a pure function. Its module makes no network call and imports nothing from the server-only part of the code, and no route accepts edited letter text. | Playwright test with network capture: editing and checking a letter sends no request carrying the text; the build fails if the module imports a `server-only` module; a code search finds no network API in the module. | BR12.6; ADR-007 |
| NFR7.6 | All report and letter text is plain text. Bill text is untrusted, so family-ui renders every segment as text, never as HTML or markup, on screen and in the PDF. | A synthetic bill whose line description and hospital name hold markup and script text shows them as literal text in the report, the PDF and a letter. | NFR7; decision applied directly |
| NFR7.7 | A finding ID is derived one-way from the session and the group key (HMAC-SHA-256 keyed by the session ID, 128 bits kept, BR2.5). It reveals nothing about the bill. Access never relies on an ID being secret: NFR7.1 still applies. | Unit test: the same inputs give the same ID, different sessions give different IDs; the ID passes the shared ID pattern. | BR2.5; contracts rule 3.2 change note |
| NFR7.8 | No staff, support or internal screen can reach this unit's data: every read is by the family's own session, and there is no case lookup (FR15.3). Any future internal path to this data must log through rules-access before it ships. | Code search finds no internal route or operation that reads this unit's stores. | NFR7; FR15.2; FR15.3 |
| NFR7.9 | The third-party security test before launch (NFR7) covers this unit's stores and the C1 report, first-look, mark and letter routes. | Security test report lists them in scope. | NFR7 |
| NFR8.1 | Logs and metrics from this unit carry only allow-listed fields: the contracts logger's event name, error code, step, duration, counts and versions, plus check ID, reason code, field name, template ID and grievance step key. The events `finding-withheld`, `timeline-missing` and `letter-wording-failed` and the labels `fieldName` and `templateId` are added to the contracts logger's allow-list as an additive change in this unit's Code Generation. Logs never carry a line description, amount, hospital name, finding or letter wording, or the session ID. | Log-scan test: synthetic bills with canary strings in descriptions, hospital names and amounts run through every failure path in section 13 of the functional spec, and no canary appears in any log, metric or error. | BR1.5; contracts NFR8.1 |
| NFR8.2 | Deleting a session removes every finding, withheld finding, mark, first look, report revision and bill details copy. Deletion is safe to repeat. A revision left in `building` by a stopped worker is removed by the next build or by session deletion. | Deletion test over every entity in the session-keyed registry (BR14.3); repeat-deletion test; stopped-build test. | ADR-002; BR8.1; BR14.1; BR14.3 |
| NFR8.3 | Generated letters are returned and never stored or logged; no PDF is made or stored on the server. | Store dump after generating every letter type finds no letter text; log scan finds none. | ADR-007; BR10.6 |
| NFR8.4 | None of the patient identifiers (name, UHID or IP number, phone, address, policy number, printed age) reaches this unit's stores, report content, letters or the consented extract. The bill details copy comes from bill-analysis's `reportDetails` view, which leaves them out. | Data-inventory test on a synthetic bill holding all six values: none appears in any stored record or served content. | FR2.6; bill-analysis NFR8.3; functional spec section 15 |
| NFR8.5 | The audience (whether the patient has passed away) is passed in with each read and is never stored, logged or included in the consented extract by this unit. | Store dump and log scan after bereaved reads; extract shape test. | BR10.7; BR11.4 |
| NFR8.6 | The consented extract gives check IDs, categories, classes, confidence, amounts, routes and marks with line IDs only, and no wording or line text, and only when called at close with storage consent. | Extract shape test with canary descriptions. | NFR8; BR14.2 |
| NFR9.1 | No real bill data reaches this unit's stores until the founder has decided data residency (OQ1). Its stores sit in the decided location. | Launch checklist item; store configuration names its region. | NFR9; `team.md` |
| NFR19.1 | This unit sends no data to any third party. Letters and wording use no AI service (BR10.1). Adding any outside service to this unit would need NFR19's data-processing terms first. | Code search finds no outbound call other than the rules-access interface. | NFR19; BR10.1 |
| NFR4.1 | Only live checks become findings; a shadow check's outcomes never reach families, so a check below its precision target stays hidden. | Unit test: a shadow outcome gives no finding and lists the check as not yet available. | NFR4; BR1.1 |
| NFR5.1 | Every finding shown cites its bill line and page, its check ID and its reference list with its version. A finding missing any of its eight fields is withheld instead (BR1.2). | Result-shape test over every check family; withheld-finding test. | NFR5; BR1.2; BR12.4 |
| NFR6.1 | The same outcomes, bill details, snapshot and text catalogue version give byte-identical findings and report content apart from times. The unit uses no random value; the only outside read is the grievance timelines at the pinned rule version; money and Top 3 scores are compared in whole numbers. | Two builds of each synthetic scenario are identical after removing times; the outcomes digest matches. | NFR6; BR1.7; BR9.2 |
| NFR13.1 | Amounts use ₹ with lakh and crore grouping, paise shown only when not zero; dates use day, short month and year, and times carry IST. All family-facing text comes from the text catalogue, none from code. | Formatter tests over a synthetic amount and date corpus; a code search finds no family-facing string outside the catalogue. | NFR13; BR12.9; BR12.10 |
| NFR16.1 | A change to how findings are grouped, classed, routed or given money (BR2, BR3, BR4.3, BR6) counts as a rules change and is measured with an accuracy run on the Labelled Test Set before release. Wording-only changes follow NFR17.2 instead. | Release record links an accuracy run when these rules change. | NFR16; `team.md` (Testing Posture) |
| NFR17.1 | Every generated finding text, summary item and letter passes the wording guard before it is returned: banned words, withholding phrases, hedging and citations (BR12.1 to BR12.5). Every explanation template and a fixed synthetic report corpus each score at least 60 on Flesch reading ease (BR12.7). Disclaimers are always present and a letter's disclaimer stays outside its editable body. | Wording-guard tests over the whole catalogue and corpus in the automatic checks; disclaimer presence test for every report part and letter type. | NFR17; FR13.1; FR13.2; C10; BR8.4; BR10.5 |
| NFR17.2 | Every change to family-facing wording (finding explanations, letter templates, guidance, tips, the escalation ladder text, disclaimers, the glossary, and the banned-word and phrase lists) is signed off by the founder before it merges, and the sign-off is recorded in the pull request. This is on top of the automatic checks. The automatic checks flag a pull request that changes these parts of the catalogue, so the sign-off is not missed. Changes that touch only code or only tests need no wording sign-off. | The automatic checks mark wording changes; a merged wording change without a recorded founder sign-off is a release-blocking defect found in the release review. | Q3 A; AC5.10.3; C10 |
| NFR17.3 | Every catalogue change produces a new content version, and every report revision and letter records the content version it was made with. | Unit test: a report and a letter carry `contentVersion`; a catalogue test fails if the content changes while the version stays the same. | BR8.2; entities.md TextCatalogue |
| NFR11.1 | Report content for a 2,000-line bill is sent in one piece of at most 300 KB compressed. Appendix rows stay short by pointing to the glossary instead of repeating explanations. Bills over 2,000 lines may go over the budget and are measured in the timing test. | Size test on the largest synthetic 2,000-line bill (compressed size); the timing test records sizes up to 20,000 lines. | Q4 A; NFR11; AC5.3.6 |
| NFR11.2 | `checkWording` adds at most 15 KB compressed to the letter page, inside NFR11's 300 KB of scripts per page. | Page-size report in the automatic checks names the letter page's script size with and without the module. | NFR11; decision applied directly |
| NFR12.1 | Report content gives everything as text so family-ui can meet WCAG 2.2 AA: the Bill Breakdown has text rows as well as the chart figures, and class and confidence are words, never colour alone. | Shape test: every breakdown has text rows; every finding carries class and confidence text. | NFR12; BR4.3; BR5.6 |
| NFR20.1 | The unit's code keeps at least 80% line coverage with synthetic bills only. Each workflow (W1 to W8) has a happy-path test and at least two error or edge cases from section 13 of the functional spec. Property tests cover the money sums (BR3.2, BR3.3, BR5.4), grouping stability (BR2.2) and the Top 3 order (BR9.2). | Coverage report in the automatic checks; fixture manifest check. | NFR20; `team.md` |

## Quality targets for this unit (D-CD11)

All targets are measured on the test environment with synthetic bills.

| ID | Target | Verification | Source |
|---|---|---|---|
| NFR1.1 | Building findings and the report together for a 2,000-line bill takes at most 5 s at the 90th percentile, well inside the 60 s step limit, for the first-look run and for every full run. | Timing test on the largest synthetic bill. | NFR1; NFR2; contract time limits; decision applied directly |
| NFR1.2 | `firstLook` answers within 200 ms of server time at the 95th percentile. | Timing test under the NFR14.1 load. | NFR1; decision applied directly |
| NFR2.1 | `reportContent` and `generateLetter` each answer within 500 ms of server time at the 95th percentile for a 2,000-line bill. | Timing test under the NFR14.1 load. | NFR2; decision applied directly |
| NFR11.3 | `checkWording` finishes within 50 ms for a 5,000-character letter on the target phone (8 GB RAM Android). | Timing test in a mobile browser profile matching the target device. | NFR11; decision applied directly |
| NFR3.1 | A failed build never replaces a good revision: reads keep serving the last complete revision, and the coordinator offers a retry. A store call is given 5 s and up to 3 retries, then `STORE_UNAVAILABLE`, and nothing half-written is served. The unit has no runtime of its own and shares the availability of the app server and the worker. | Failure tests: a build that fails partway, and a store that stops answering, leave the earlier revision served. | NFR3; BR8.1; D-CD5; contract time limits |
| NFR14.1 | Capacity is planned at 10,000 audits a month (10 times pilot volume), about 3 report builds and 20 report reads per audit, with a busy hour at four times the average: about 170 builds and 1,100 reads an hour, while meeting NFR1.1, NFR1.2 and NFR2.1. | Basic load test at that rate in the test environment. | NFR14; assumption in questions file |
| NFR18.1 | This unit reports one health metric (report builds completing) and these error and work metrics: the build failure rate, the report-content serving error rate and serving time, build duration, withheld findings by check and reason, missing grievance timelines by step, letters generated by type, and letter wording failures by template. All are counts and timings only. | Metrics present in the test environment; log-scan test (NFR8.1). | NFR18 |
| NFR18.2 | Each content gap in production raises a next-business-day alert, not a wake-up page, from a single occurrence: a withheld finding, a grievance step with no published deadline, or a letter that failed its own wording check. The alert names the check, step or template ID only. | Alert test in the test environment that injects each of the three events once. | Q2 A; NFR18; BR1.2; BR12.5; BR13.1 |
| NFR18.3 | Speed and failure alerts fire before the targets are missed: when build duration at the 90th percentile passes 4 s (80% of NFR1.1) over 15 minutes; when serving time at the 95th percentile passes 400 ms (80% of NFR2.1) over 15 minutes; or when the build failure rate passes 2% over 15 minutes with at least 20 builds. | Alert test with an injected slow or failing store. | NFR18; Operation guardrails |

## Carried into this unit's Code Generation plan (Q1 A)

The second Functional Design review passed with eight points open. Each is fixed in this unit's Code Generation plan as a named item with a test, and each is recorded at the Functional Design sign-off as accepted for now, with that plan as the fix. None changes a contract or a decision.

| Point | What the fix settles | Test that proves it |
|---|---|---|
| R-08 | For a first-look revision, report content, the Top 3, the desk summary, the checklist and letter offers are not built from its stored findings, so no class or amount reaches a first-look `/report` or `/letters` response (D-US14, AC3.3.5). | First-look `/report` payload scan finds no class or amount; `generateLetter` refuses until a full run's revision exists. |
| R-11 (Major) | How a section-subtotal result (CAL-02) names its lines, and how the line cap meets bill-analysis rule 6.10's formula, so a valid subtotal, bill-total, package or discounted-price finding is never withheld. Settled with bill-analysis's additive `lineShares` work in this unit's Code Generation. | One synthetic scenario per result type gives a shown finding whose amount equals its shares plus its unallocated difference. |
| R-15 | The letter set in BR10.2 takes only findings of kind finding with class Likely error or Worth asking, so a guidance finding marked Will ask never enters a letter (BR2.4). | A bill with a guidance finding marked Will ask produces letters with no sentence for it. |
| R-19 | Every stored shape (Finding, FindingMark, FirstLookSummary, ReportRevision, ReportBillDetails, WithheldFinding) carries `schemaVersion`, as the contracts rule requires, or the store envelope supplies it. | Each stored record carries the version; a reader refuses an unknown one. |
| R-24 | `largestCategories` is optional in the shared `FirstLook` shape, so the first-look change stays additive for the strict schema and its existing consumers. | Schema test: an old first look without the new fields still parses. |
| R-25 | `WithheldFinding` also holds the result's affected amount, so money withheld with no line (no line shares, or a totals finding) is counted under Could not be assessed and not left to fall into Explained. | Breakdown test with such a withheld finding: the four parts still sum to the bill total and the money is under Could not be assessed. |
| R-26 | The six grievance step keys become an enumerated value in the shared snapshot schema (or a launch publish check in rules-access), added in this unit's Code Generation with its change note. | Snapshot schema test refuses an unknown key; publish test refuses a launch snapshot missing one. |
| R-27 | AC4.11.2 (three parts when no total was read, BR5.7) and AC4.11.5 (withheld money under Could not be assessed, BR5.2) are listed as refined criteria beside AC4.10.3, each with a one-line reason. | Review of the refined-criteria list in the Code Generation plan. |

## Threat summary (STRIDE)

| Threat | Where | Mitigation |
|---|---|---|
| Spoofing | A caller using another session's finding or report | Session ownership checks on every operation; access never relies on ID secrecy (NFR7.1, NFR7.7) |
| Tampering | Markup or instruction-like text in a bill line reaching the report, the PDF or a letter | Plain-text content, rendered only as text (NFR7.6); strict input schemas (NFR7.2) |
| Tampering | An accusatory or withholding phrase slipping into wording | Wording guard on every generated text, founder sign-off on wording changes (NFR17.1, NFR17.2) |
| Repudiation | Disputed marks or report versions | Each revision records its rule, reference-data and content versions; marks replace earlier marks on the current revision (NFR17.3, BR11.1) |
| Information disclosure | Bill text or findings in logs, caches, stored letters or the extract | Allow-list logs (NFR8.1); "no-store" (NFR7.4); letters never stored (NFR8.3); extract without wording (NFR8.6); edited letters stay on the device (NFR7.5) |
| Denial of service | Oversized build inputs or edited letters | 20,000-line and 20,000-character bounds (NFR7.2); 60 s step limit |
| Elevation of privilege | A staff path to family data | No internal route reaches this unit's stores (NFR7.8) |

## Not applicable to this unit

- NFR10 (incident response) is an operational process designed in the Operation phase.
- NFR15 (rule-change auditability) belongs to rules-access; this unit only reads snapshots and grievance timelines.
- NFR21 (telemetry off) is set once for the whole app in Bolt 1 (contracts NFR21.1).

## Assumptions & Open Questions

- The capacity figure (about 170 builds and 1,100 reads an hour) assumes about 3 builds and 20 reads per audit and a four-times busy hour. Check it against pilot data. [assumption]
- The 20,000-character bound on `checkWording` input is set here, above any letter the templates produce; family-ui shows the note "too long to check" above it. [assumption]
- How the automatic checks detect a family-facing wording change, and how the founder's sign-off is recorded (an approval comment or a label), is designed in the CI Pipeline stage once the code host is chosen.
- Where alerts are sent and who receives them is designed in Observability Setup.
- The store, and so its encryption and region, is chosen with hosting (OQ2) and designed in Infrastructure Design.

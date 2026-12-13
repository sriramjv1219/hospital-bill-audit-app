# Logical Components — findings-report (U6)

This is the component-level view of where findings-report's security and quality patterns apply. It sets out boundaries, failure domains, the blast radius of each failure and what is shared. It bridges `security-design.md` in this folder to Infrastructure Design. findings-report is a library embedded in the worker (builds), the app server (reads, marks and letters) and, for `checkWording` only, the family's browser (`inception/units-generation/unit-of-work.md`, U6; functional-spec section 1). It has no separately running part.

## Sources

- Patterns placed here: `security-design.md` in this folder.
- Requirements: `construction/findings-report/nfr-requirements/security-requirements.md` and `tech-stack-decisions.md`.
- Operations and workflows: `construction/findings-report/functional-design/functional-spec.md`, with `entities.md` and `rules.md`.
- Interfaces C1, C11 and C13 and the time limits: `inception/contract-design/contract-summary.md`.
- Answers Q1 to Q4: `nfr-design-questions.md` in this folder.

## Component inventory

| Component | Runs in | Responsibility | Holds | Patterns applied |
|---|---|---|---|---|
| FindingsReportFacade | Worker, app server | The C11 operations; checks inputs and the session, then calls the parts below; returns `Result` | Nothing | Strict input schemas (NFR7.2); session scoping (NFR7.1) |
| FindingBuilder | Worker | W1: live outcomes to findings, grouping, money on lines, class, route, wording, withheld findings | Nothing between calls | Live outcomes only (NFR4.1); linear passes and maps (NFR1.1); deterministic (NFR6.1) |
| ReportBuilder | Worker | W2: Bill Breakdown, checks list, escalation ladder, report parts | Nothing between calls | Exact sums (NFR6.1); timelines at the pinned version |
| RevisionPublisher | Worker | Build deadline shared by `buildFindings` and `buildReport`, atomic opening of revision numbers (returned by `buildFindings`, CN-19), completing exactly the revision named, writes conditional on being the latest started, conditional publish (with the first look for a first-look run), the sweep at open and the clean-up after publish | Nothing between calls | 50 s deadline; compare-and-set open and publish; revision number as build identity; overtaken builds cannot write (NFR3.1, Q1 A, R-10 A, R-11 A) |
| ContentAssembler | App server | W4: builds `ReportContent` at read time from the current revision, the marks and the audience; Top 3, desk summary, checklist, dispute pack | Nothing between calls | Built per call, no cache (NFR7.4); payload budget (NFR11.1) |
| FirstLookReader | App server | W3: serves the first-look document | Nothing | Small single read (NFR1.2) |
| LetterGenerator | App server | W6: fills the letter template, runs the guard, returns the letter | Nothing; letters never stored | Fixed templates, no AI (NFR19.1); never stored or logged (NFR8.3) |
| WordingGuard | Worker, app server | Banned words, withholding phrases, hedging and citations on all generated text | The catalogue's rules | Checked before return (NFR17.1) |
| CheckWording | Family's browser (letter page only) | W7: banned words and withholding phrases on edited letters | The wording-rules module | Pure, no network, own script chunk (NFR7.5, NFR11.2) |
| TextCatalogue | Worker, app server; wording rules also in the browser | All family-facing text, with `contentVersion`; the family-facing folder is founder-owned | Constants in the repository | Founder sign-off by CODEOWNERS (NFR17.2, Q4 A); content version (NFR17.3) |
| FindingIdDeriver | Worker | Derived finding IDs | Nothing | HMAC-SHA-256 keyed by the session (NFR7.7) |
| Formatters | Worker, app server | Amounts in ₹ with lakh and crore grouping; dates and times in IST | Nothing | In-unit, stable across upgrades (NFR13.1, NFR6.1) |
| ReportStore | Worker, app server | Session documents: revisions (header and chunks of at most 256 KB, R-12 A), the current pointer, the first look, the marks | All of this unit's session data | Conditional writes on the closed-session marker and the pointer; marker-then-sweep deletion (NFR7.1, NFR8.2) |
| ReportTelemetry | Worker, app server | Allow-listed metric and log events | Nothing | Allow-list (NFR8.1); events and alerts (NFR18.1 to NFR18.3) |

```mermaid
flowchart LR
    CP[case-processing] --> F[FindingsReportFacade]
    UI[family-ui server routes] --> F
    F --> FB[FindingBuilder]
    F --> RB[ReportBuilder]
    RB --> RA[rules-access grievanceTimelines]
    F --> P[RevisionPublisher]
    F --> CA[ContentAssembler]
    F --> FL[FirstLookReader]
    F --> LG[LetterGenerator]
    FB --> G[WordingGuard]
    LG --> G
    FB --> ID[FindingIdDeriver]
    G --> TC[TextCatalogue]
    P --> S[ReportStore]
    CA --> S
    FL --> S
    LG --> S
    F --> T[ReportTelemetry]
    BR[family browser letter page] --> CW[CheckWording]
    CW --> TC
```

<!-- Text fallback: case-processing and family-ui's server routes call the FindingsReportFacade. The facade uses the FindingBuilder, the ReportBuilder (which reads grievance timelines from rules-access), the RevisionPublisher, the ContentAssembler, the FirstLookReader and the LetterGenerator. The FindingBuilder and the LetterGenerator use the WordingGuard, which reads the TextCatalogue; the FindingBuilder also uses the FindingIdDeriver. The RevisionPublisher, the ContentAssembler, the FirstLookReader and the LetterGenerator read or write the ReportStore. The facade writes events through ReportTelemetry. In the family's browser, the letter page runs CheckWording, which reads only the wording rules of the TextCatalogue. -->

## Trust boundaries

| Boundary | Crosses it | Protection |
|---|---|---|
| case-processing ↔ findings-report | Outcomes, the snapshot, the bill details copy | Strict schemas; the inputs must belong together (NFR7.2, BR1.4) |
| family-ui server routes ↔ findings-report | Session ID, audience, marks, letter type | Session checked upstream and again here; listed values only (NFR7.1, NFR7.2) |
| App server ↔ family's browser | Report content, first look, letters (plain text) | `no-store`; text rendered only as text (NFR7.4, NFR7.6) |
| Family's browser (CheckWording) ↔ anything | Nothing: edited letters stay on the device | No network or storage API in the module (NFR7.5) |
| findings-report ↔ rules-access | Rule version in; grievance timelines out | In-process interface C13; six step keys checked (R-26 in the Code Generation plan) |
| findings-report ↔ session store | Report data, under store encryption | TLS 1.2 minimum; conditional writes; session-keyed (NFR7.3) |
| findings-report ↔ secret store | Store credentials, at start-up | Platform secret store only (NFR7.3) |

## Failure domains and blast radius

| Failure | Blast radius | Contained by |
|---|---|---|
| One finding fails a field, profile, fact or wording check | That finding | Withheld, its money under Could not be assessed, content-gap alert (BR1.2) |
| A ladder step has no timeline | That step's deadline text | Fallback text, content-gap alert (BR13.1) |
| A build passes its deadline or the store stops answering | One session's build | Fails by its 50 s deadline and deletes its own revision; the earlier revision stays served; retry offered (Q1 A). A store that is down during case-processing's `reportDetails` stops the step before the build starts |
| A late or overtaken build after a retry started | That build only | Its writes and publish are refused, it deletes its own revision, and it never changes the first look (section 10 of `security-design.md`) |
| A worker is killed mid-build | That build only | Nothing published; its left-over revision is removed by the sweep when the next build opens (every revision below the new number except the current one, R-11 A) or by session deletion; case-processing's step alert counts the failed step |
| Breakdown assertion fails | One session's build | Build fails with `INTERNAL`; earlier revision stays (functional-spec section 13) |
| Store unavailable for reads | Reads for sessions on that store | `STORE_UNAVAILABLE` after the store retries; "try again" in family-ui |
| A generated letter fails its wording check | That letter request | Not returned, `INTERNAL`, content-gap alert (W6) |
| The on-device check fails to load | Wording notes on edited letters | The letter can still be downloaded or copied as written (BR12.6) |

## Shared resources

- **Session store:** shared with the other session-data owners. findings-report uses only its own keys and deletes through the contracts registry.
- **Worker host:** shared with case-processing's job runner and bill-analysis. Builds need well under one core at the busy hour (`security-design.md` section 12).
- **App server:** shared with family-ui's routes. Reads need well under one core at the busy hour.
- **Allow-list logger:** shared from the contracts unit, with this unit's labels and events added.
- **Repository and code host:** the family-facing wording folder is protected by CODEOWNERS and the `main` branch rule.

## For Infrastructure Design

- The session store must support, in one atomic operation, a compare-and-set on the current-pointer document combined with the closed-session marker check, together with a write to one or two other documents of the same session (a transaction, a conditional multi-document write or a per-session lock). This extends the requirement bill-analysis places.
- The store must accept items of at least 256 KB (R-12 A); a 20,000-line revision is about 4 MB, so about 16 chunks with typical line text and up to about 180 at the longest descriptions. Stores with a 400 KB item limit stay possible.
- Responses carrying report data must reach the phone compressed (gzip or Brotli) and with `no-store` kept; no CDN or proxy may cache them.
- The store sits in the region the founder decides (NFR9.1), encrypted at rest, reached over TLS 1.2 or later.

## For Code Generation and the CI Pipeline

- The revision header gains internal fields (build deadline, purpose, chunk list) and the current pointer gains a latest-started revision number; both are internal to this unit and change no contract. Of the refinements in `security-design.md` section 10, points 1 to 3 are now stated in the Functional Design; points 4 and 5 join the Code Generation plan. `buildReport` takes the revision `buildFindings` returned (CN-19, R-10 A), and chunks are at most 256 KB (R-12 A).
- `.github/CODEOWNERS` names the founder as owner of the family-facing wording folder and of the CODEOWNERS file itself. The CI Pipeline stage sets the `main` rule listed in `security-design.md` section 14: pull requests only, code-owner approval, stale approvals dismissed, last push approved by someone else, no bypass for administrators. On a private repository this needs a paid GitHub plan.
- Needs on case-processing (U5): call `buildFindings` only when at least 50 s of the step remain, and alert on failed or timed-out build steps.
- The logger allow-list gains the events and labels in `security-design.md` section 9.

## Assumptions & Open Questions

- The founder has a GitHub account of their own with access to the repository (`security-design.md`, Assumptions). [assumption]
- If hosting puts the worker and the app server on one host, the shared-host figures above still hold; the load test confirms it.

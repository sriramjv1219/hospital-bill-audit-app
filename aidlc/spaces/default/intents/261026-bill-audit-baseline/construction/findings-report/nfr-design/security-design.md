# Security and Quality Design — findings-report (U6)

This document turns findings-report's security and quality requirements (`construction/findings-report/nfr-requirements/security-requirements.md`, NFR1.1 to NFR20.1) into concrete patterns. findings-report is tagged a library unit, so its speed, capacity, reliability and alert patterns (brought in by Contract Design D-CD11) are designed here too, in sections 10 to 13. The parts named in brackets, such as [RevisionPublisher], are the logical components in `logical-components.md`.

It also settles the five open points of the requirements review (`nfr-requirements/reviews/review-01.md`): R-01 in section 10 (Q1 A), R-02 in section 13 (Q2 A), R-03 in section 3 (Q3 A), R-04 in section 14 (Q4 A) and R-05 below. Where a point refines a requirement's wording (NFR1.1, NFR17.2, NFR18.3, and the Next.js version in the tech-stack file), the requirement files are corrected at the sign-off, because they cannot be edited before it.

The base stack is Next.js 16.4.6, as `package.json` pins it (R-05), with React 19.3.0, Node v24.19.0 and the contracts unit's zod schemas and allow-list logger.

Updated on 2026-12-11 with the founder's decisions of 2026-12-08 on the second design review's open points (`reviews/review-02.md`): R-10 A, `buildFindings` returns the revision it opened and `buildReport` acts on exactly that revision (contract change note CN-19); R-11 A, opening revision n sweeps every revision below n except the current one; R-12 A, chunks of at most 256 KB. The repaired Functional Design (BR1.4, BR8.1, W1 and W2) states the same rules.

This is design, not code. Snippets are pseudocode.

## Sources

- Requirements: `construction/findings-report/nfr-requirements/security-requirements.md` (NFR1.1 to NFR20.1) and `tech-stack-decisions.md` (TS-1 to TS-10); open review points in `nfr-requirements/reviews/review-01.md`.
- Behaviour being protected: `construction/findings-report/functional-design/functional-spec.md` (workflows W1 to W8, sections 13 to 15), with `rules.md` and `entities.md`.
- Interfaces C1, C11 and C13, the time limits and D-CD11: `inception/contract-design/contract-summary.md`.
- Shared patterns reused from the contracts unit (boundary schemas, allow-list logger, closed-session marker, keyed store) and from bill-analysis (whole session documents, conditional writes, metrics as log events): `construction/contracts/nfr-design/security-design.md` and `construction/bill-analysis/nfr-design/security-design.md`.
- Answers Q1 to Q4 and the decisions applied directly: `nfr-design-questions.md` in this folder.

## 1. Session documents, scoping and late writes (NFR7.1, NFR8.2)

[ReportStore] uses the contracts unit's keyed store and holds a few whole documents per session (applied directly, as bill-analysis Q2 A):

| Document | Key | Holds | Written |
|---|---|---|---|
| Revision | session ID + revision number | A header (state `building` or `complete`, check run ID, purpose, start time, build deadline, versions, the list of its chunks) and chunks holding the findings, withheld findings, bill details copy and checks list | Chunks first, then the header, once by `buildFindings` (which returns the revision number it opened, CN-19) and once more by `buildReport` for exactly that revision when complete; every write conditional on the revision still being the latest started (section 10) |
| Current pointer | session ID | The current revision number and the latest started revision number | By an atomic compare-and-set when a build opens a revision, and by the conditional publish (section 10) |
| First look | session ID | Count, topics and the bill's own figures | Only in the same atomic operation as the publish of a first-look revision (section 10) |
| Marks | session ID | Every finding's mark | Replaced whole on each `setMark` |

- **Size.** A revision for a 2,000-line bill is about 0.4 MB and for 20,000 lines about 4 MB with typical line text; at the schema's longest descriptions a 20,000-line revision could reach about 45 MB. [ReportStore] therefore splits the lines, findings and checks list into chunks of at most 256 KB each, measured as the store writes them (R-12 A), so the design fits a store with a small item limit, such as one capped at 400 KB. That gives about 2 chunks for a 2,000-line bill, about 16 for a typical 20,000-line bill and up to about 180 at the longest descriptions. The header is written after its chunks and names them; each chunk entry is a part name and an index, so even 180 entries keep the header far below 256 KB. A reader follows the pointer to the header and then reads its chunks in one store call, which the store adapter may serve in parallel. Chunks whose header never landed are swept like any left-over revision (section 10).

- Every read and write takes the session ID first, and the store answers `NOT_FOUND` for any key outside the caller's session (contracts BR3.3). `setMark` also checks the finding ID is in the current revision (BR11.1).
- **Late writes after deletion.** As in bill-analysis, every write is conditional, in one atomic store operation, on the session's closed-session marker being absent. Once deletion has written the marker, every write from any process fails with `SESSION_INVALID` (BR1.6).
- **Deletion.** After the marker, `deleteSessionData` lists and deletes every document carrying the session ID, then checks none remain. It is safe to repeat. `listSessionKeyedEntities` names the six entities in the registry (BR14.3); the registry test compares them with the documents above.

## 2. Input checks (NFR7.2)

- Every C11 input is parsed with its strict zod schema before any work (TS-10): unknown fields refused; the bill details hold at most 20,000 lines; every text keeps its maximum length from `entities.md`; marks, letter types and the audience take only their listed values.
- `buildFindings` also checks that the run, the outcomes, the snapshot and the bill details belong together (BR1.4): every line an outcome names is in the bill details, and the run's rule version is the snapshot's. Otherwise `VALIDATION_FAILED`, and nothing is written.
- `checkWording` refuses text over 20,000 characters with `VALIDATION_FAILED`; family-ui shows "too long to check" and still allows the download.

## 3. Encryption, secrets and names in line text (NFR7.3, NFR8.4, Q3 A)

- **At rest and in transit.** Every store this unit uses is encrypted at rest. The store client sets TLS 1.2 as the minimum and refuses plain or older connections. Store credentials come only from the platform's secret store; the secret scan in the automatic checks guards the repository.
- **No app-level encryption.** This unit holds none of the six patient identifiers: the bill details copy comes from bill-analysis's `reportDetails` view, which leaves them out (NFR8.4).
- **Names inside line text (Q3 A).** A printed line description, or the hospital name, can contain a person's name. Line text stays bill text under store encryption, the same as in bill-analysis. **Residual risk accepted:** such a name is held in the session's report data until the session is deleted, protected only by store encryption and session scoping. It may appear in the family's own report and letters, which is where the family needs it, and nowhere else.
- **Proof.** The data-inventory test uses a synthetic bill holding all six identifier values in their fields, plus a canary name inside a line description and inside the hospital name. It runs after each build's clean-up (section 10). It passes when: none of the six identifier values appears in any stored document or served content; and the canary name appears only in that session's current revision (header and chunks), its first look, its report content and its letters, and in no log, metric, error, consented extract or other session's data. Any revision document other than the current one still present after clean-up is itself a failure.

## 4. Caching and response headers (NFR7.4)

- Every C1 response carrying report data (`/report`, `/first-look`, `/letters/{letterType}`, the mark route) sets `Cache-Control: no-store` and is served by a dynamic route handler. The routes are never prerendered and never linked with prefetching.
- A build check fails if any of these routes is marked static or cached. A response-header test covers each route.
- No server-side cache holds report data: `reportContent` builds content on each call (section 11).

## 5. The on-device wording check (NFR7.5, NFR11.2, NFR11.3)

- `checkWording` is a pure module: it imports only the wording-rules module of the text catalogue (banned words and withholding phrases) and its own code (TS-3, TS-9). It uses no network API, no storage API and no server-only module; the `server-only` marker makes the build fail if a server module is imported into it.
- family-ui loads it only on the letter page, as its own script chunk (applied directly), so no other page carries its size. The page-size report in the automatic checks shows the letter page's scripts with and without the chunk; the budget is 15 KB compressed.
- Matching is one pass over the normalised text with precompiled word-start patterns, linear in the text length, which keeps a 5,000-character letter within 50 ms on the target phone.
- No C1 route accepts letter text. A Playwright test edits and checks a letter with network capture on and fails if any request carries the edited text.

## 6. Plain text only (NFR7.6)

- Every text in `ReportContent` and `GeneratedLetter` is a list of plain-text segments (TS-1). Bill text is untrusted: a line description or hospital name is never interpreted as markup.
- family-ui renders segments as React text nodes only and never sets inner HTML; the PDF renderer writes them as text runs. A lint rule in the automatic checks forbids setting raw HTML in family-ui.
- A synthetic bill whose line description and hospital name hold markup and script text shows them as literal characters on screen, in the PDF and in a letter.

## 7. Finding IDs (NFR7.7)

- [FindingIdDeriver] computes `fnd_` plus the first 16 bytes of HMAC-SHA-256 keyed by the session ID over the group key, as 22 URL-safe base64 characters, using the platform's Web Crypto (TS-5, BR2.5). The result passes the shared ID pattern.
- The ID is one-way and says nothing about the bill. Access never depends on it: every operation still checks the session (section 1).

## 8. Staff access, security testing, residency and outside services (NFR7.8, NFR7.9, NFR9.1, NFR19.1)

- findings-report exposes no operation to internal screens. An architecture test fails if any internal route imports this unit.
- The pre-launch third-party security test lists in scope: this unit's stores, the C1 report, first-look, mark and letter routes, and the on-device check's isolation from the network.
- No real bill data reaches this unit's stores until the founder's residency decision is recorded; the stores sit in the decided region (Infrastructure Design).
- An architecture test lists this unit's modules and allows outbound calls only to the store client and the rules-access interface. No AI service and no template service is called (TS-1).

## 9. Safe logs, metrics and data that is never kept (NFR8.1, NFR8.3, NFR8.5, NFR8.6, NFR18.1)

- Logs go only through the contracts allow-list logger. In this unit's Code Generation, the labels `fieldName`, `templateId` and `stepKey` and the events below are added to its fixed lists. The logger's value check accepts a check ID, template ID or step key only if it is on the code's own list, so no label can carry free text.
- Metrics are allow-listed log events (applied directly), so they work on any host:

| Event | Carries |
|---|---|
| `report-build-completed`, `report-build-failed` | Duration, error code, counts (lines, findings, withheld). `buildReport` emits `report-build-completed` after a successful publish; its duration runs from `buildFindings`'s start time, kept in the revision header, so it covers both calls (NFR1.1). `report-build-failed` is emitted by whichever of the two calls fails, with the same start time where the header was read |
| `report-publish-refused` | Revision number only (a late build, section 10) |
| `report-content-served`, `first-look-served` | Duration, purpose |
| `report-content-failed` | Error code |
| `letter-generated` | Letter type, duration |
| `finding-withheld` | Check ID, field name |
| `timeline-missing` | Step key |
| `letter-wording-failed` | Template ID |

- **Never kept.** Generated letters are returned and never stored or logged (BR10.6). The audience is a parameter of each read and is never written to a document, a log or the extract (BR11.4). The consented extract carries check IDs, categories, classes, confidence, amounts, routes, marks and line IDs only (BR14.2).
- The log-scan test plants canary strings in descriptions, hospital names and amounts and runs every failure path of functional-spec section 13, including a refused late publish. It fails if any canary appears in any log, metric or error.

## 10. Building and publishing a revision within the step limit (NFR1.1, NFR3.1, Q1 A)

The coordinator's "build findings and report" step allows 60 s with no step-level retry. [RevisionPublisher] keeps every build inside it and stops a late build from replacing a newer one.

- **Build deadline.** `buildFindings` sets a deadline 50 s after it starts and stores it, with its start time, in the building revision's header; `buildReport` reads both. The one deadline is shared by the two calls, so whatever time `buildFindings` uses is no longer available to `buildReport`. Every store call and the grievance-timelines call get the smaller of 5 s and the time left. A retry is made only if its backoff and one more attempt still fit before the deadline. When the deadline passes, the build stops, returns `STORE_UNAVAILABLE` or `INTERNAL`, and publishes nothing.
- **Fitting the 60 s step (R-05).** The step also covers case-processing's `reportDetails` call, made before `buildFindings`. findings-report cannot see when the step started, and no contract change is made to tell it. Instead, case-processing calls `buildFindings` only when at least 50 s of its step remain; otherwise it fails the step and offers the retry. This is a need on case-processing's Code Generation (functional-spec section 15 already lists its calling order) and changes no interface. When the store is down, `reportDetails` itself fails and the build is never called. In every other case where a build still outlives its step, the attempt rules below keep results correct.
- **Opening a revision (R-01).** A build takes its revision number from one atomic compare-and-set on the current pointer: expect `latestStarted = n`, set `latestStarted = n + 1`, unless the closed-session marker exists. When no pointer exists yet, the same operation creates it with `latestStarted = 1` and no current revision, on condition that no pointer exists. If the compare-and-set fails because another build moved the pointer, the build re-reads and tries again while its deadline allows. If the marker exists, it returns `SESSION_INVALID`. Two builds starting at once therefore always get different numbers, and the later number wins. `buildFindings` returns `{ findingIds, revision }` (CN-19), and case-processing passes that revision to `buildReport`. The revision number, not the check run ID, is a build's identity: a step retry reuses the check run ID but always opens a new number (R-10 A).
- **Completing exactly the revision named (R-10 A, BR1.4).** `buildReport` takes `{ sessionId, checkRunId, revision, snapshot }` and reads only that revision; it never searches for "the building revision of a check run". It answers `VALIDATION_FAILED`, and publishes nothing, when that revision does not exist (for example, removed because a newer build overtook it), is not `building`, belongs to a different check run, or was built at a different rule version from the snapshot passed in.
- **Writing a revision.** Every write of a revision's chunks or header is conditional, in the same atomic operation, on the pointer's `latestStarted` still being this revision's number and on the marker being absent. A build that has been overtaken cannot write, and cannot recreate a document that a newer build has removed.
- **Conditional publish.** Publishing is one atomic operation that sets the current pointer to this revision and, for a first-look revision, writes the first-look document (R-03). It is accepted only if all three hold: this revision is still the latest started; the marker is absent; and the current revision is older than this one. A refused publish logs `report-publish-refused`, deletes its own revision and returns `VALIDATION_FAILED` when overtaken or `SESSION_INVALID` when the marker exists (R-07). A first look can therefore only come from the latest published first-look run, and a refused or late run never touches it.
- **Every exit cleans up (R-02).** On any exit other than a successful publish (deadline, error or refusal), the build deletes its own revision's chunks and header, best effort.
- **Sweep at open (R-11 A).** When a build opens revision n, it deletes every revision numbered below n except the current one. Every such revision is overtaken and can no longer write, so this is safe, and it clears a `building` revision left by a stopped worker even when that number is above the current one (for example, current 3, left-over 4, new build 5). A failed sweep does not stop the build; the next open sweeps again.
- **Clean-up after publish.** After a successful publish, the build deletes only revisions numbered below the one just published. It never touches a higher number, so a newer build still `building` is safe. These two sweeps, and session deletion, remove anything left by a crashed worker or a failed clean-up. Reads only ever follow the pointer, so a left-over document is never served.
- **Large bills.** A 20,000-line bill builds within 30 s at the 90th percentile across both calls together (refines NFR1.1, which covers 2,000 lines in 5 s), inside the shared 50 s deadline. Build work is linear passes and map look-ups (section 11), so time grows with the line count. The timing test records the revision's stored size with its time.

```text
buildReport(session, checkRunId, n, snapshot):
  rev = store.readHeader(session, n)               # missing (overtaken and removed): VALIDATION_FAILED
  if rev.state != building or rev.checkRunId != checkRunId: fail VALIDATION_FAILED
  if snapshot.ruleVersion != rev.ruleVersion or now > rev.deadline: cleanUp(rev); fail
  # VALIDATION_FAILED for the version, INTERNAL for the deadline
  rev.content = assemble(rev, timelines(within deadline)); rev.state = complete
  ok = store.write(rev, if pointer.latestStarted == rev.n and no closed marker)
  ok = ok and store.publish(pointer.current = rev.n, firstLook if rev.purpose is first-look,
                            if pointer.latestStarted == rev.n and pointer.current < rev.n and no closed marker)
  if not ok: log report-publish-refused; cleanUp(rev); return VALIDATION_FAILED or SESSION_INVALID
  store.deleteRevisionsBelow(session, rev.n); return { reportId, revision: rev.n }
```

- **Store requirement.** The store must support, in one atomic operation, a compare-and-set on the pointer document combined with the closed-session marker check, together with a write to one or two other documents of the same session (a transaction, a conditional multi-document write or a per-session lock). It must also accept items of at least 256 KB (R-12 A). These are requirements on the store chosen in Infrastructure Design, extending the one bill-analysis places.
- **Tests.**
  - a timing test on 2,000-line and 20,000-line synthetic bills;
  - a store that stops answering mid-build: the build fails before 50 s and the earlier revision stays served;
  - two builds starting at once for one session: they get different numbers and only the later can publish;
  - a step timeout where a retry starts while the first build is mid-write, with the retry sharing the first build's check run ID: only the retry's revision is ever served, and the first build's writes after the retry opened are refused;
  - `buildReport` refusals with `VALIDATION_FAILED`: a missing revision, a revision that is not `building`, a different check run ID, and a snapshot at a different rule version;
  - a late first-look build: the first look is never replaced by it;
  - a clean-up running while a third build opens: the third build's revision is untouched;
  - a stopped worker's `building` revision numbered above the current one: the next open removes it, so the open sweep leaves only the current revision and the one just opened;
  - after a successful publish, only the published revision and any newer `building` revision remain.

- **Refinements to the functional spec (R-07).** None changes a contract. The repaired Functional Design now states the first three itself, so they are listed here only as the reason for its wording:
  1. The first look is written at the publish of a first-look revision, not in `buildFindings` (now W1 step 8 and BR8.1), so a refused run never changes it.
  2. The previous revision is deleted just after the switch, not in the same step (now W2 step 7 and BR8.1). A superseded revision can stay in the store until the next build or session deletion if that delete fails. It is never served, and it is deleted with the session.
  3. A refused publish returns `VALIDATION_FAILED` when the build was overtaken, or `SESSION_INVALID` when deletion has started (now functional-spec section 13 and BR1.6).
  4. Design-only, carried into this unit's Code Generation plan: the revision header gains internal fields (start time, build deadline, purpose, chunk list), and the pointer gains `latestStarted`.
  5. The sweep at open is the design form of W1 step 2's "clear any older `building` revision" (R-11 A): it removes every revision below the new number except the current one, which also covers a superseded revision whose post-publish delete failed.

## 11. Speed design (NFR1.1, NFR1.2, NFR2.1, NFR11.1)

- **Build.** One pass groups results into findings with a map keyed by the group key (BR2.2). One pass over line shares builds a map from each line to its largest share and strongest class (BR3.3). The breakdown sums are a single pass over the lines (BR5.4). Sorting findings (BR4.1) is the only step above linear. Wording fills typed slots from catalogue constants (TS-1), with no parsing at runtime.
- **Reads.** `reportContent` reads the pointer, the revision header and its chunks, and the marks, and builds the content in memory for the audience and the marks (applied directly; BR11.4). The Top 3, Billing Desk Summary and checklist are recomputed from at most a few hundred findings. `firstLook` reads one small document. `generateLetter` reads the revision and marks and fills one template.
- **Payload.** Appendix rows hold the line's position, description as read, amount, category key and finding references; explanations stay in the glossary, written once per report (Q4 A of NFR Requirements). The host compresses responses (TS-8). The size test measures gzip size on the 2,000-line synthetic bill against 300 KB and records sizes up to 20,000 lines.
- **Measuring.** The timing test runs the builds and reads under the NFR14.1 load on the test environment with synthetic bills and fails if NFR1.1, NFR1.2 or NFR2.1 is missed.

## 12. Capacity and availability (NFR14.1, NFR3.1)

- At the planned busy hour (about 170 builds and 1,100 reads an hour), builds need at most 170 × 5 s ≈ 14 CPU-minutes an hour and reads at most 1,100 × 0.5 s ≈ 9 CPU-minutes an hour: well under one core. findings-report needs no capacity of its own; it shares the worker (builds) and the app server (reads).
- The basic load test runs that rate of builds and reads together and checks the speed targets still hold.
- **Availability.** Reads follow only the current pointer, so a failed or late build never affects what families see (section 10). A store outage gives `STORE_UNAVAILABLE` after the store retries; the coordinator offers a retry for builds, and family-ui offers "try again" for reads. findings-report has no runtime of its own.

## 13. Alerts (NFR18.2, NFR18.3, Q2 A)

All alerts are built from the events in section 9. Where they go, and who receives them, is set in Observability Setup.

| Alert | Fires when | Urgency | Why |
|---|---|---|---|
| Content gap | Any single `finding-withheld`, `timeline-missing` or `letter-wording-failed` in production; names the check ID, step key or template ID | Next business day | A gap hides something from a family (NFR18.2) |
| Builds failing | 3 or more `report-build-failed` in any one hour | Same working day | Works at any volume, including pilot volume |
| Build slow | Build time at the 90th percentile above 4 s over 1 hour, with at least 20 builds, counting only bills of 2,000 lines or fewer (the line count is in the event) | Same working day | 80% of NFR1.1's 2,000-line target; larger bills are shown in the weekly timing summary against their 30 s target |
| Report or letter slow | `report-content-served` or `letter-generated` time at the 95th percentile above 400 ms over 1 hour, with at least 100 reads | Same working day | 80% of NFR2.1 |
| First look slow | `first-look-served` time at the 95th percentile above 160 ms over 1 hour, with at least 100 reads | Same working day | 80% of NFR1.2 |

- These replace the 15-minute windows and the 2% rate in NFR18.3 (R-02); NFR18.3 is corrected at the sign-off.
- A build stopped by a killed worker or a step timeout emits no completion event of its own. Such builds are covered by the coordinator: a need on case-processing (U5) is that its job-step monitoring counts every failed or timed-out "build findings and report" step and alerts on them, under NFR18.
- At pilot volume the sample floors are rarely reached, so a **weekly timing summary** lists each speed figure and build failure count for the week. It is produced from the same events.
- An alert test in the test environment injects each content-gap event once, three build failures in an hour, and slow builds and reads, and checks each alert fires.

## 14. Wording safety and sign-off (NFR17.1, NFR17.2, NFR17.3, Q4 A)

- **Guard.** [WordingGuard] runs the banned-word, withholding-phrase, hedge and citation checks on every generated finding text, summary item and letter before it is returned (BR12.5). The browser variant (section 5) shares the banned-word and phrase logic.
- **Catalogue tests.** The automatic checks run the guard over every template and the synthetic report corpus, score every explanation template and corpus report at Flesch reading ease of at least 60 (TS-4), and check every report part and letter type carries its disclaimer, with a letter's disclaimer kept outside its body.
- **Content version.** The catalogue's `contentVersion` is a constant beside it. A test stores a digest of the catalogue's content with the version and fails if the content changes while the version stays the same. Every revision and letter records the version.
- **Founder sign-off (Q4 A).** Family-facing wording (explanations, letter templates, guidance, tips, ladder text, disclaimers, glossary, banned-word and phrase lists) lives in its own folder of the text catalogue; the exact path is set in Code Generation. `.github/CODEOWNERS` names the founder's GitHub account as owner of that folder and of the `.github/CODEOWNERS` file itself, so the ownership rule cannot be changed without the founder's approval either. Changes that touch only code or tests stay outside the folder and need no founder approval. This replaces NFR17.2's "found in the release review" verification (R-04).
- **Branch rule required of the CI Pipeline stage.** GitHub refuses the merge until the founder approves only once all of these are set on `main` (a branch protection rule or a ruleset):
  - changes reach `main` only through a pull request;
  - an approving review from a code owner is required;
  - approvals are dismissed when new commits are pushed, and the most recent push must be approved by someone other than its author;
  - nobody may bypass the rule, administrators included (the builder is the repository's administrator).
- **Plan and cost.** On a public repository these settings are free. On a private repository on GitHub Free, branch protection, rulesets and required code-owner reviews are not available, so enforcing Q4 A then needs a paid plan (GitHub Pro for a personal account, or Team for an organisation). No free option enforces this on a private repository. The free fallbacks are making the repository public, or the label check (Q4 B), which records the sign-off rather than enforcing who gave it. The founder decides this at the sign-off.

## 15. Accuracy, evidence, reproducibility, localisation and accessibility (NFR4.1, NFR5.1, NFR6.1, NFR12.1, NFR13.1, NFR16.1)

- **NFR4.1.** [FindingBuilder] takes live outcomes only; shadow outcomes go to the checks list as "still being tested" (BR1.1).
- **NFR5.1.** Every shown finding carries line, page, check ID and reference list with version. A finding missing any of its eight fields is withheld (BR1.2) and raises the content-gap alert.
- **NFR6.1.** Builds use no random value; the only outside read is the grievance timelines at the pinned rule version; money and Top 3 scores are whole numbers (TS-6). The build deadline and the generation time are used for control and the version stamp only, never for content. The reproducibility test builds every scenario twice and compares the results byte for byte after removing times.
- **NFR12.1.** Every breakdown carries its text rows, and every finding its class and confidence as words.
- **NFR13.1.** The in-unit formatters (TS-6) write ₹ with lakh and crore grouping, paise only when not zero, and dates and times in IST. A code search in the automatic checks finds no family-facing string outside the catalogue.
- **NFR16.1.** A change to the grouping, classing, routing or money rules (BR2, BR3, BR4.3, BR6) is marked as a rules change in its pull request and needs a linked accuracy run before release.

## 16. Tests (NFR20.1)

| Test | Where | Proves |
|---|---|---|
| Cross-session read and mark; late write after the closed-session marker | Code test suites | NFR7.1, NFR8.2 |
| Schema refusals: unknown field, 20,001 lines, oversize text, mismatched run and snapshot, unknown mark and letter type, 20,001-character `checkWording` input | Code test suites | NFR7.2 |
| Data inventory with the six identifiers and the canary name in a line description and the hospital name | Code test suites | NFR8.4, NFR7.3 (Q3 A) |
| Response headers and dynamic routes | Code test suites | NFR7.4 |
| On-device check: no request carries edited text; no server import; letter-page size | Playwright; build | NFR7.5, NFR11.2 |
| Markup and script text in bill text shown literally | Playwright | NFR7.6 |
| Finding ID stability and format | Code test suites | NFR7.7 |
| Log scan with canaries over every failure path | Code test suites | NFR8.1 |
| No letter or audience in any stored document; extract shape | Code test suites | NFR8.3, NFR8.5, NFR8.6 |
| Deletion over every registry entity, repeated | Code test suites | NFR8.2 |
| Reproducibility, twice per scenario | Code test suites | NFR6.1 |
| Wording guard, reading ease, disclaimers, content version | Code test suites | NFR17.1, NFR17.3 |
| Property tests: money sums, grouping stability, Top 3 order | Code test suites | NFR20.1 (TS-7) |
| Build deadline with a dead store; two builds starting at once; step timeout with a retry sharing the check run ID while the first build writes; `buildReport` refusals for a missing, finished, other-run or other-version revision; late first-look build; clean-up while a third build opens; a stopped worker's revision above the current one removed at the next open; no left-over revision after publish | Code test suites, with a fake store | NFR3.1, NFR1.1 (Q1 A; R-10 A, R-11 A) |
| Chunking: no stored item over 256 KB, including the header, at 2,000 and 20,000 lines and at the longest descriptions | Code test suites | NFR3.1 store requirement (R-12 A) |
| Timing at 2,000 and 20,000 lines; reads under load; payload size; on-device check on the target phone profile | Test environment | NFR1.1, NFR1.2, NFR2.1, NFR11.1, NFR11.3, NFR14.1 |
| Alert injection | Test environment | NFR18.2, NFR18.3 |

- Each workflow W1 to W8 has a happy-path test and at least two error or edge cases from functional-spec section 13. All tests use synthetic bills only and count toward the 80% coverage floor.
- The eight carried Functional Design points (R-08, R-11, R-15, R-19, R-24 to R-27) each get the named test in `security-requirements.md`, in this unit's Code Generation plan.

## Assumptions & Open Questions

- case-processing (U5) is assumed to call `buildFindings` only when at least 50 s of its step remain, and to alert on failed or timed-out build steps (section 10 and section 13). Both are recorded as needs on case-processing for its own design. The attempt rules keep results correct even if it does not. [assumption]
- Q4 A needs the founder to approve from a GitHub account of their own with access to the repository, separate from the builder's, because GitHub does not let a pull request's author approve it. [assumption]
- The repository's visibility and GitHub plan were not checked here. Whether Q4 A can be enforced for free depends on them (section 14), and the founder decides at the sign-off.
- The weekly timing summary's format and delivery are designed in Observability Setup.
- The store, and so its conditional-write support, encryption and region, is chosen with hosting (OQ2) and designed in Infrastructure Design.

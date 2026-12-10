# NFR Design Questions — findings-report (U6)

This stage turns findings-report's security and quality requirements (`construction/findings-report/nfr-requirements/security-requirements.md`, NFR1.1 to NFR20.1) into concrete patterns. As a library unit it produces `security-design.md` and `logical-components.md`. The speed, capacity, reliability and alert patterns that D-CD11 brings in are designed in those two files.

The requirements review passed with five open points (`nfr-requirements/reviews/review-01.md`). The requirements files are frozen until the sign-off, so each point is settled here, in the design: R-01 and R-02 (Major) are Q1 and Q2 below, R-03 is Q3, R-04 is Q4, and R-05 is applied directly.

## Already settled (not asked again)

- Store encryption at rest and TLS, no app-level encryption, because this unit holds none of the patient identifiers (NFR7.3). Responses use "no-store" and are never prerendered or prefetched (NFR7.4).
- `checkWording` runs on the family's device; edited letters never leave it (NFR7.5, ADR-007). All report and letter text is plain text, rendered only as text (NFR7.6).
- Speed targets: 5 s to build for a 2,000-line bill at the 90th percentile; 200 ms for the first look, 500 ms for report content and letters at the 95th percentile; 50 ms for the on-device check (NFR1.1, NFR1.2, NFR2.1, NFR11.3). Report content at most 300 KB compressed for 2,000 lines (NFR11.1).
- A content gap (withheld finding, missing grievance timeline, letter wording failure) raises a next-business-day alert from a single occurrence (NFR18.2, Q2 A).
- Store calls: 5 s limit, up to 3 retries; the "build findings and report" step: 60 s, no retry at step level (contract time limits).
- The eight open Functional Design points go into the Code Generation plan (Q1 A of NFR Requirements).

Applied directly as design decisions (one sensible resolution each, listed in the artifacts):
- **Store layout.** As in bill-analysis (its NFR Design Q2 A): a few whole documents per session. One document per report revision holds its findings, withheld findings, bill details copy and checks list, written in one go. The marks, the first look and a small "current revision" pointer are separate small documents. Every document carries the session ID, so deletion removes everything tagged with it. A build therefore makes only a few store calls.
- **Report content at read time.** `reportContent` reads the current revision document and the marks in one call each, then builds the content in memory with the audience and the marks (BR11.4). Nothing is pre-built per audience or per mark.
- **Late writes after deletion.** The same pattern as bill-analysis: every write is conditional, in one atomic store operation, on the session's closed-session marker being absent (contracts `ClosedSessionMarker`).
- **The on-device check is loaded only on the letter page**, as a separate script chunk, so no other page carries its 15 KB.
- **Metrics** are allow-listed structured log events, as in bill-analysis; the tool that turns them into dashboards and alerts is chosen with hosting.
- **Version fix (R-05).** The design uses Next.js 16.4.6, as `package.json` pins it; the requirements' 16.4.3 is corrected at the sign-off.

## Q1. Keeping a build inside its 60-second step, and stopping a late build from publishing (R-01, Major)

The design allows bills up to 20,000 lines, but the speed target covers only 2,000. A store that stops answering can take about 21 s per call with retries. If the coordinator times the step out and offers a retry while the first build is still writing, the late build could publish over the retry.

A. (Recommended) Give every build its own deadline of 50 s, counted across all its store calls and its work, so retries stop early when time runs out and the build fails cleanly before the 60 s step does. Publishing a revision is one conditional write of the "current revision" pointer, accepted only if that build is still the latest attempt for its check run; a late build's write is refused and its partial revision is removed. Add a target of 30 s at the 90th percentile for a 20,000-line bill, with timing and timeout tests. Reason: no contract change, every allowed bill size has a tested limit, and a late build can never replace a newer one.
B. Limit the full report to bills of 5,000 lines or fewer; larger bills get the first look and a message that the full report is not available. Reason: simpler timing, but some genuine large bills (long ICU stays) would get no full report.
C. Move building out of the shared 60 s step into its own step with a longer limit (for example 180 s). Reason: more headroom, but it changes the contract and case-processing's job steps.
X. Other (please specify)

[Answer]: A

## Q2. Speed and failure alert thresholds (R-02, Major)

The requirements set build and serving alerts over 15-minute windows, with a floor of 20 builds. At pilot volume a 15-minute window holds about 4 builds, so the failure alert could never fire, and the first look had no speed alert. You did not confirm these values, so they are asked here.

A. (Recommended) Count-based failure alert: 3 or more failed builds in any hour raises an alert during working hours the same day. Speed alerts use 1-hour windows and fire only with enough samples: build time at the 90th percentile above 4 s (at least 20 builds), report content or letter time at the 95th percentile above 400 ms (at least 100 reads), and first-look time at the 95th percentile above 160 ms (at least 100 reads). At pilot volume, where those samples are rarely reached, a weekly timing summary covers speed. Reason: the failure alert works at any volume, each speed alert sits at 80% of its target, and no alert fires on too few samples.
B. Keep 15-minute windows and rates (2% failures, at least 20 builds), and add the first-look alert. Reason: quicker to react at 10x volume, but at pilot volume the alerts would almost never fire.
C. No speed or failure alerts from this unit; rely on case-processing's job alerts and a weekly timing summary. Reason: least noise, but a slow or failing build would only show up as late reports.
X. Other (please specify)

[Answer]: A

## Q3. Patient names written inside bill line text (R-03)

Line descriptions are copied as printed. A real line can carry a name (for example "Consultation — Dr name for patient name"). bill-analysis encrypts only the identifier fields, not line text, and this unit keeps line text under store encryption only.

A. (Recommended) Keep line text as bill text under store encryption, the same as bill-analysis, and record the residual risk. Add a canary name inside a line description and the hospital name to the data-inventory test, proving it never reaches a log, metric, error, the consented extract or anything outside the session's own report. Reason: consistent with bill-analysis, the text is deleted with the session, and the test proves the name cannot leak elsewhere.
B. Encrypt line descriptions and the hospital name inside the application with a per-environment key, as bill-analysis does for identifiers. Reason: stronger at rest, but every report read must decrypt up to 20,000 lines, adding key handling and time to this unit.
C. Ask bill-analysis to remove anything that looks like a name from line text before it is copied. Reason: less sensitive data stored, but name detection is unreliable and would also remove doctor and drug names families need.
X. Other (please specify)

[Answer]: A

## Q4. How the founder's wording sign-off is enforced (R-04)

The founder signs off every change to family-facing wording before merge (NFR17.2). The code host is GitHub, with pull requests already in use. Today nothing in the automatic checks could stop a merge without that sign-off.

A. (Recommended) Keep family-facing wording in its own folder of the text catalogue. A CODEOWNERS entry names the founder as owner of that folder, and the protected `main` branch requires an owner's approval for any pull request that touches it. Code-only and test-only changes do not touch the folder, so they need no founder approval. Reason: GitHub enforces it before merge with no custom tooling, and the approval is recorded in the pull request.
B. An automatic check fails any pull request that changes the wording folder unless it carries a "wording approved" label. Reason: works without branch-protection settings, but anyone with write access can add the label, so it records intent rather than enforcing who approved.
C. A pull-request checklist item only, reviewed at release. Reason: no setup, but nothing stops a merge without sign-off.
X. Other (please specify)

[Answer]: A

## Consolidated Summary Confirmation

Answers to be used for the findings-report NFR design:

- Q1, build deadline and late builds: every build has its own 50 s deadline counted across all its store calls and work, so it fails cleanly before the 60 s step. Publishing is one conditional write of the "current revision" pointer, accepted only for the latest attempt of its check run; a late build's write is refused and its partial revision removed. A 20,000-line bill builds within 30 s at the 90th percentile, with timing and timeout tests (A).
- Q2, alerts: 3 or more failed builds in any hour raises a same-working-day alert. Speed alerts over 1-hour windows: build time at the 90th percentile above 4 s (at least 20 builds); report content or letter time at the 95th percentile above 400 ms, and first-look time above 160 ms (at least 100 reads each). At pilot volume a weekly timing summary covers speed (A).
- Q3, names in line text: line text stays bill text under store encryption, as in bill-analysis, with the residual risk recorded. The data-inventory test adds a canary name inside a line description and the hospital name, proving it reaches no log, metric, error, the consented extract or anything outside the session's own report (A).
- Q4, wording sign-off: family-facing wording lives in its own catalogue folder; CODEOWNERS names the founder as its owner and protected `main` requires the owner's approval on any pull request touching it (A).
- Applied directly: whole documents per session (one per report revision, plus marks, first look and a current-revision pointer); report content built at read time from the revision and the marks; writes conditional on the closed-session marker; the on-device check loaded only on the letter page; metrics as allow-listed log events; Next.js 16.4.6 as pinned in `package.json`.

Does this all look correct before I generate the artifact?

- Looks correct
- Request changes

[Answer]: Looks correct

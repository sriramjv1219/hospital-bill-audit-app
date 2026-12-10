# Infrastructure Design Questions — findings-report (U6)

findings-report is a library unit. It has no image and no runtime of its own: it runs inside the worker (builds), the app server (reads, marks and letters) and, for `checkWording` only, the family's browser. So this stage writes only its delivery pipeline (`cicd-pipeline.md`) and traceability. Contract Design D-CD11 brings this unit's store, speed and alert needs into that file. Hosting is not decided (OQ2), so the file records what findings-report needs from the chosen host as requirements, not as named services.

## Already settled (not asked again)

- **Automatic checks.** These already run on every pull request through the existing workflow (`.github/workflows/checks.yml`): dependency audit and package signatures, exact versions, lint, format, type check, Jest with an 80% line floor, OpenAPI check, Playwright, the client-import guard, the Gitleaks secret scan, the CodeQL scan and the accepted-findings check. This unit adds to that workflow and replaces none of it.
- **Releases.** Nothing is deployed until hosting is decided. Releases are git tags on `main`, created only by the release workflow, and production needs the founder's approval (`team.md`; bill-analysis Infrastructure Design section 1.1).
- **Code tests vs the test environment.** Every test uses synthetic bills only. The attempt-rule tests run against a fake store in the code tests (NFR Design section 16).
- **Wording sign-off design.** Family-facing wording lives in its own catalogue folder, and the founder signs off changes to it (NFR Design Q4 A). Q1 below settles only how that is enforced, given the GitHub plan.
- **The three open NFR Design points (decided 2026-12-08).** R-10: `buildFindings` returns the revision number it opened and `buildReport` takes it (a C11 change note). R-11: opening revision n sweeps every revision below n except the current one. R-12: chunks of at most 256 KB, so the store must accept items of at least 256 KB.

Applied directly as design decisions (one sensible resolution each, listed in the artifact):
- **Store size (R-12).** The store requirement says items of at least 256 KB, replacing NFR Design's "at least 1 MB". A 2,000-line revision is then about 2 chunks and a 20,000-line one about 16.
- **Where the test-environment tests run.** As in bill-analysis (its Q2 A): timing at 2,000 and 20,000 lines, reads under load and alert injection run on pull requests that change findings-report and nightly on `main`. Their results are recorded and block only a release tag, because CI runners are not the final host. The payload-size test (gzip size of the 2,000-line report at most 300 KB) is deterministic, so it blocks the merge.
- **Blocking build checks.** The letter-page size budget for `checkWording` (15 KB compressed), the static-or-cached-route check on the report routes, the architecture tests (no internal route imports this unit; outbound calls only to the store and rules-access; `checkWording` imports no server module) and the catalogue checks (wording guard, reading ease, disclaimers, content-version digest) all block the merge.
- **Rollback.** findings-report ships inside the app and worker release, so it rolls back with them. Stored revisions carry `schemaVersion`, so the previous release still reads them (contracts BR4.1).
- **Logger list.** A pipeline check fails if a new metric event or label used by this unit is missing from the logger's fixed list.

## Q1. How the founder's wording sign-off is enforced on GitHub (NFR17.2, NFR Design section 14)

The design asks GitHub to refuse a merge into `main` until the founder approves any change to the wording folder. That needs CODEOWNERS and a branch rule. On a public repository both are free. On a private repository on GitHub Free, CODEOWNERS is ignored and branch rules are not available. Only a paid plan enforces them there: GitHub Pro for a personal account, or Team for an organisation. The repository's visibility was not checked here.

A. (Recommended) Enforce it at release, and also at merge where GitHub allows it for free. The release workflow already creates every release tag itself. It will refuse a tag when any change to the wording folder since the last release came from a pull request without an approving review from the founder's GitHub account. Pull-request reviews are on every plan. A pull-request check shows the missing approval early. On a public repository, the CODEOWNERS file and the branch rule from NFR Design section 14 are also set, so the merge itself is blocked. Reason: free on any plan or visibility, and unapproved wording can never reach a family. Staging only ever holds synthetic bills.
B. Only the branch rule, as NFR Design section 14 wrote it. Reason: blocks at merge. But on a private repository it needs a paid plan (about US$4 a month for GitHub Pro). There is no free option for that case.
C. Make the repository public so the branch rule is free, and rely on it alone. Reason: free and blocks at merge, but it publishes the code, the workflow records and the design documents.
X. Other (please specify)

[Answer]: A

## Q2. Proving the chosen store gives the guarantees the build relies on (NFR3.1, NFR7.1, NFR8.2)

The attempt rules (section 10 of NFR Design) only hold if the store can do one atomic operation that combines:
- a compare-and-set on the current pointer;
- the closed-session marker check;
- a write to one or two other documents.

Today the code tests prove this against the in-memory store only. The real store is chosen with hosting.

A. (Recommended) Keep a store conformance test suite in the repository and run the same tests against every store implementation. The tests cover:
- opening a revision by compare-and-set;
- writes made conditional on `latestStarted` and the marker;
- the conditional publish together with the first look;
- the marker refusal;
- two builds racing;
- items of 256 KB.

It runs against the in-memory store on every pull request, and against the chosen store as a hosting acceptance check before any real bill. A store that fails is not used. Reason: proves the guarantee on the real store, not just on the fake.
B. Check the chosen store's documentation for transactions and conditional writes at hosting time. Reason: no extra test code, but the guarantee is assumed, not proven.
C. Avoid the store requirement with an application-level lock per session (for example a lease document). Reason: works on simpler stores, but it is more code and a lease that expires mid-build reopens the race.
X. Other (please specify)

[Answer]: A

## Q3. Accuracy before release for changes to findings-report's rules (NFR16.1)

The accuracy targets for "Likely error" and "Worth asking" findings depend on this unit's grouping, classing, routing and money rules (BR2, BR3, BR4.3, BR6). NFR Design says such a change is marked in its pull request and needs a linked accuracy run before release, but nothing checks that yet. The release workflow already refuses a real-bill release whose check-logic digest has no matching approved accuracy run (bill-analysis Infrastructure Design section 1.1).

A. (Recommended) Add findings-report's grouping, classing, routing and money modules to the check-logic digest script (`scripts/check-logic-digest.mjs`). The release gate then refuses a real-bill release after any change to them until a matching accuracy run is approved. A pull-request check also labels such a change as a rules change. Reason: reuses the existing gate, and it works even when someone forgets to mark the change.
B. A pull-request label and checklist item only, checked by the founder at release. Reason: no change to the digest, but it relies on someone remembering.
C. No gate for this unit's rules. Accuracy runs cover only bill-analysis's checks. Reason: fewer accuracy runs, but a classing change could lower finding accuracy unseen.
X. Other (please specify)

[Answer]: A

## Consolidated Summary Confirmation

Answers to be used for the findings-report infrastructure design:

- Q1, wording sign-off: the release workflow refuses a tag when any change to the wording folder since the last release came from a pull request without an approving review from the founder's GitHub account, and a pull-request check shows the missing approval early. On a public repository, the CODEOWNERS file and the `main` branch rule from NFR Design section 14 are also set, so the merge itself is blocked. This is free on any plan (A).
- Q2, store guarantees: one store conformance test suite covers opening by compare-and-set, writes conditional on `latestStarted` and the marker, the conditional publish with the first look, the marker refusal, racing builds and 256 KB items. It runs against the in-memory store on every pull request, and against the chosen store as a hosting acceptance check before any real bill. A store that fails is not used (A).
- Q3, accuracy for rules changes: findings-report's grouping, classing, routing and money modules join the check-logic digest, so a real-bill release after a change to them needs a matching approved accuracy run. A pull-request check labels such a change as a rules change (A).
- Applied directly:
  - store items of at least 256 KB (R-12);
  - test-environment timing, load and alert tests on findings-report pull requests and nightly, recorded and blocking only a release, with the payload-size test blocking the merge;
  - blocking build checks for the letter-page size budget, static or cached report routes, the architecture rules and the catalogue;
  - rollback with the app and worker release;
  - a logger-list check for this unit's events and labels.
- Carried: R-10 (the revision number passed from `buildFindings` to `buildReport`, a C11 change note) and R-11 (the sweep at open) go into this unit's Code Generation plan.

Does this all look correct before I generate the artifact?

- Looks correct
- Request changes

[Answer]: Looks correct

# Code Generation Questions — contracts (U1), walking skeleton (Bolt 1)

This unit carries Bolt 1, the walking skeleton: repository checks (slice 1a), the shared contracts with seven stand-ins (slice 1b), and the end-to-end path from upload to a stub report (slice 1c) (`inception/delivery-planning/bolt-plan.md`, M1). Almost everything the code needs is already decided upstream; the three questions below are the only gaps found.

## Already settled (not asked again)

- Code host and check service: GitHub with GitHub Actions (Delivery Planning Q4).
- Libraries and patterns: zod 4 for every boundary schema, pino behind an allow-list logger, IDs from 16 secure random bytes, a types-only part and a server-only part, exact versions for runtime dependencies (`construction/contracts/nfr-requirements/tech-stack-decisions.md`, TS-1 to TS-9).
- One shared wrapper around every REST route does the Origin check, session, input check, unit call, error mapping and `Cache-Control: no-store` (NFR Design Q1).
- REST route handlers, not Server Actions (Contract Design Q2); test-after with Jest and Playwright, 80% line coverage (team practice).
- Stand-in screens use native, labelled form controls styled with Tailwind (`security-design.md` section 7); shadcn/ui components arrive with family-ui.

Applied directly (one sensible answer each):
- Code lives at the repository root next to `app/`: `contracts/types`, `contracts/server`, `contracts/standins`, matching `security-design.md` section 1 and the existing `@/*` path alias.
- Screens that show bill data are thin client screens that fetch it from the REST routes (always `no-store`), so no bill data is ever part of a prerendered page or a prefetched App Shell. `cacheComponents` and `partialPrefetching` stay as the project was created; `experimental.agentFeedback` is turned off (team practice).
- No commits or pushes are made by me during this stage; committing follows the team rule (end of phase).

## Q1. Which tools run the secret scan and the code security scan in Bolt 1

Team practice requires both checks from the first slice (secret scan on your machine before each commit and again in the automatic checks; a code security scan that blocks high and critical findings), but Practices Discovery left the tool choice to the CI Pipeline stage, which runs after all units. Bolt 1 needs them now.

A. (Recommended) Gitleaks (free, open source) run by a plain git pre-commit hook in the repository and again in GitHub Actions, plus Semgrep Community Edition in GitHub Actions for the code scan. Reason: both are free on a private repository and work on any check service; GitHub's own code scanning (CodeQL) needs a paid plan for private repositories.
B. Gitleaks as in A, plus GitHub CodeQL for the code scan. Works at no cost only if the repository is public, or with a paid GitHub code-security plan.
C. GitHub's built-in secret scanning and CodeQL only, no local pre-commit scan. Needs the paid plan for a private repository and does not scan on your machine before a commit.
X. Other (please specify)

[Answer]: B — "Gitleaks + CodeQL, from now on try recommending free options only. Let me know if a free option is not available and we have to go for a premium option."

## Q1a. Follow-up: CodeQL and a free option

Your answer to Q1 chose CodeQL and also asked for free options only. CodeQL code scanning is free only on a public GitHub repository; on a private repository it needs GitHub's paid code-security plan. Semgrep Community Edition is free on either. The repository's visibility decides which of these holds.

A. (Recommended) The repository will be private: use Semgrep Community Edition for the code scan (free), with Gitleaks as chosen. Reason: a repository holding a health-data product's code is normally kept private, and this keeps every check free.
B. The repository will be public: use CodeQL as chosen (free on a public repository), with Gitleaks.
C. The repository will be private and you accept the paid GitHub code-security plan for CodeQL.
X. Other (please specify)

[Answer]: B

## Q2. How the stub report's "Download PDF" builds the PDF on the device in the skeleton

The skeleton's report screen needs a "Download PDF" button that builds the file in the browser with nothing sent to the server (ADR-007; the PDF tool may load only after the tap and must stay within 200 KB). The full report and its PDF tool belong to family-ui (Bolt 38).

A. (Recommended) A small text-only PDF writer inside the stand-in screen (a few kilobytes, no new dependency), loaded only when the button is tapped. Reason: the stub report is plain English text, so this meets the 200 KB limit easily and leaves the real library choice to family-ui, which knows the full report's needs.
B. Add a PDF library now (pdf-lib, exact version), loaded only after the tap. Reason to choose it: family-ui could keep it; cost is one more runtime dependency chosen before the full report is designed.
C. Add jsPDF now (exact version), loaded only after the tap. Similar trade-off to B.
X. Other (please specify)

[Answer]: A

## Q3. How Bolt 1's three slices land

The Bolt plan says slices 1a (checks), 1b (contracts and stand-ins) and 1c (end to end) merge separately through pull requests, and you approve Bolt 1 once, after 1c. Team practice is to commit at the end of each phase, and the GitHub repository may not be set up yet (external dependency X1).

A. (Recommended) Build all three slices in this one pass, in the working tree, with the plan and the code summary grouped by slice and a file list per slice, so you can commit them as three branches and pull requests whenever the remote is ready. Reason: one review of the plan, one build, and no commits made on your behalf.
B. Build slice by slice: stop after 1a and after 1b so you can commit, push and merge each before the next one starts.
X. Other (please specify)

[Answer]: A

## Summary of answers

Answers used for the contracts unit's code plan. During code generation the workflow records only the Plan Approval below, so approving the plan also confirms this summary.

- Q1 and Q1a, security scan tools: Gitleaks for the secret scan, in a git pre-commit hook and in GitHub Actions; GitHub CodeQL for the code scan, free because the repository will be public, failing on high and critical findings and listing medium ones (B, then B). From now on, recommendations name free options only, and say so when only a paid option exists.
- Q2, the stub report's PDF: a small text-only PDF writer in the stand-in screen, loaded only when "Download PDF" is tapped, no new dependency (A).
- Q3, landing the three slices: all three built in one pass in the working tree, grouped by slice, with no commits made on your behalf (A).
- Applied directly: code at the repository root in `contracts/`; screens fetch bill data only from the no-store REST routes; `cacheComponents` and `partialPrefetching` kept, `experimental.agentFeedback` turned off.

## Plan Approval

Approve this exact plan (`code-generation-plan.md`, including its Testing Contract) and the unit test instructions (`unit-test-instructions.md`) for the contracts unit?

[Approval Fingerprint]: sha256:v3:cec3e00f61a0d497464267281fe6bb7d28ace17ebff7ab4cf90140640a150510
[Planned Source]: c3f9d09247efea80f0fce0a80fed9711e6b992f43d699a92ed0e7f092cf056ce

- Approve Plan
- Request Changes

[Answer]: Approve Plan

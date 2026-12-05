<!-- INVARIANT: examples are single-line HTML comments so a fresh template parses to total=0 (MEMORY_EMPTY). Do NOT un-comment or split across lines. t100 guards this. -->
> This file is kept up to date automatically while the stage runs. Add observations at the review step, not by editing here directly.

## Interpretations
<!-- example: 2026-05-29T10:14:32Z — chose REST over GraphQL; the consuming team only needs CRUD, revisit if subscriptions land -->
- 2026-12-05T11:10:52Z — rules-access Bolt 13 plan revised before building; the founder's two Bolt 12 review changes (NFR8.3 anonymise a deactivated account, launch profile refuses to start without STAFF_CLIENT_ADDRESS_HEADER) were folded into Steps 21, 24, 25 and 26 with change note CN-16, and the plan was re-approved because the approval binds to the plan text.

## Deviations
<!-- example: 2026-05-29T10:14:32Z — skipped the optional caching layer the stage prose suggested; the dataset is small enough that it adds risk -->

## Tradeoffs
<!-- example: 2026-05-29T10:14:32Z — picked TDD over BDD this run; the team is unit-first and the domain is well-understood -->

## Open questions
<!-- example: 2026-05-29T10:14:32Z — confirm the retention window with compliance before the next stage hardens the schema -->

## Interpretations

- 2026-11-12T07:22:30Z — contracts: during code generation only the Plan Approval can be recorded before approval, so the three questions were asked directly and the answer summary was folded into the Plan Approval; the ordinary question log and the separate summary confirmation were refused by the workflow until the plan was approved.
- 2026-11-12T07:22:30Z — contracts: the security scan tools were left to the CI Pipeline stage by Practices Discovery, but Bolt 1 needs them, so they were asked in this unit's code generation (Q1, Q1a).

## Deviations

- 2026-11-12T07:22:30Z — contracts: CodeQL instead of the recommended Semgrep CE for the code scan, because the user will make the GitHub repository public (Q1a B), where CodeQL is free; a SARIF check script blocks high and critical findings.

## Tradeoffs

- 2026-11-12T07:22:30Z — contracts: recommend free tools only, and say explicitly when only a paid option exists (user, Q1: "from now on try recommending free options only. Let me know if a free option is not available and we have to go for a premium option.").
- 2026-11-12T07:22:30Z — contracts: a small text-only PDF writer for the skeleton's stub report instead of a PDF library; the real library is chosen by family-ui (Q2 A).
- 2026-11-30T10:40:00Z — bill-analysis: nine Bolts built in three groups with a stop after each for review and commit (Q1 A), rather than one pass, because one pass would be too large to review; the plan is approved once and the developer is dispatched once per group.
- 2026-11-30T10:40:00Z — bill-analysis: signing, publishing and the release workflow deferred to the CI Pipeline stage (Q3 A); merge checks for the reader are added now, so Infrastructure Design R-04 and R-10 are settled there.

## Open questions

- 2026-11-30T10:40:00Z — bill-analysis: the review fixes applied in the plan (Q4 A) change approved design text in Functional Design, NFR Requirements, NFR Design and Infrastructure Design; list each at that stage's approval so the founder sees them.
- 2026-12-05T16:29:36Z — rules-access: the Bolt 13 review fixes R-01 (large-import and launch load check the account and log first) and R-02 (launch boundary fails closed on a missing address header) are built and pass every local check but are NOT reviewed: the one re-check was spent, and restarting code-generation now would mark the four design stages skipped for every unit. Founder chose to commit now and review later: when the workflow reaches the code-generation approval, restart there, have the architecture reviewer check the fixes, and carry the change log from units/rules-access/README.md ("Changes after the Bolt 13 review") into code-summary.md.

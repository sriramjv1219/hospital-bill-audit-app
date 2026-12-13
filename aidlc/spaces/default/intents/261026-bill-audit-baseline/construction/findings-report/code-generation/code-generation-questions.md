# Code Generation Questions — findings-report (U6)

The build plan is in `code-generation-plan.md` (28 steps) and the test commands are in `unit-test-instructions.md`, both in this folder.

The plan's open choices (Q1 to Q9 under its Assumptions & Open Questions) are built on the recommended option of each. Approving the plan approves those options:
- Q1: keep the design's event names;
- Q2: `patientDeceased: false` on the stand-in report route;
- Q3: findings-report's own TLS helper;
- Q4: add the two report-only steps to `checks.yml` now;
- Q5: `units/findings-report/wording/`;
- Q6: a placeholder founder ID that the release check refuses;
- Q7: two review stops, after Step 18 and after Step 28;
- Q8: release records are left to the CI Pipeline stage, and the script fails closed until then;
- Q9: the repository plan and visibility stay open.

## Plan Approval

Approve this exact Code Generation plan?

[Approval Fingerprint]: sha256:v3:b6e2f569eb095131d2932fb0429c89309bcf0723aa25b1797f54941bd2ffdd26
[Planned Source]: 0c43a46040281d0ac8c26a91c3113d4d22e99d034b93b6bb638f6e3b5af50be1

A. Approve Plan
B. Request Changes

[Answer]: Approve Plan

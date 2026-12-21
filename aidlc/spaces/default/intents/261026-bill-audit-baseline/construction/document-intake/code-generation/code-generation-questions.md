# Code Generation Questions — document-intake (U3)

The build plan is in `code-generation-plan.md`: 64 steps in four groups, one per Bolt.
- Group 1 is Bolt 27, Steps 1 to 25.
- Group 2 is Bolt 28, Steps 26 to 38.
- Group 3 is Bolt 29, Steps 39 to 50.
- Group 4 is Bolt 30, Steps 51 to 64.

The test commands are in `unit-test-instructions.md`. Both files are in this folder.

The plan also settles the carried Infrastructure Design review findings R-01 to R-09 (table under "Carried points and decisions"). It lists open choices as Q1 to Q11 under its Assumptions & Open Questions and is built on the recommended option of each. Approving the plan approves that handling and those options:
- Q1: one plan and one approval, built in four passes, one per Bolt, each ending in a founder review and a founder commit;
- Q2: in-memory stores in dev and E2E; the PostgreSQL and S3 adapters are tested in the database job and wired when hosting is decided;
- Q3: dev and E2E use the child-process renderer; the isolated forms are tested in `renderer-checks`;
- Q4: the exact `libheif-js` release that ships libheif 1.23.7, checked for signature and provenance; if it does not run under `--permission`, Step 15 stops for the founder;
- Q5: one migration file per group, never renumbered;
- Q6: test-set-quality's alert evaluator moves to `scripts/lib/check-alerts.ts` and is shared;
- Q7: test-set-quality's migration runner is generalised into `contracts/server/store/migrate.ts` and shared;
- Q8: the reader prompt change for `printedTitle` and `contentFound` is made in Group 2; the new logic digest needs an accuracy run before it goes live;
- Q9: the renderer protocol moves to `contracts/server/renderer/protocol.ts`, re-exported from its old path;
- Q10: a separate intake socket and service pair, joined to test-set-quality's by one shared slice;
- Q11: the contracts job driver runs the clean-up job every 5 minutes in dev and E2E until case-processing takes it over in Bolt 31.

## Plan Approval

Approve this exact Code Generation plan?

[Approval Fingerprint]: sha256:v3:db77f5ac016390ba1da2bc55cf551fd4f5160e1ccee5ccc6de5e75c5f1d04004
[Planned Source]: 012f8969d632ba210ae915ff11a5503e401aead6c69a991436c08b790256d25f

A. Approve Plan
B. Request Changes

[Answer]: Approve Plan

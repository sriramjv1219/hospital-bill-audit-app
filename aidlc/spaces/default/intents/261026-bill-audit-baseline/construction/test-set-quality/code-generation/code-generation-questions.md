# Code Generation Questions — test-set-quality (U10)

The build plan is in `code-generation-plan.md` (59 steps in three groups, one per Bolt: Group 1 is Bolt 24, Steps 1 to 26; Group 2 is Bolt 25, Steps 27 to 40; Group 3 is Bolt 26, Steps 41 to 59). The test commands are in `unit-test-instructions.md`. Both files are in this folder.

The plan lists open choices as Q1 to Q15 under its Assumptions & Open Questions, and it is built on the recommended option of each. Approving the plan approves those options:
- Q1: one plan and one approval, built in three passes (one per Bolt), each ending in a founder review and a founder commit;
- Q2: RustFS 1.0 (Apache-2.0, free) as the S3-compatible emulator in CI, pinned by digest and accepted only if the self-check passes (MinIO Community Edition is retired upstream);
- Q3: settle Infrastructure Design review-02 R-11 by having no publish step in this stage; `renderer-checks` keeps read-only rights, and a separate main-only `renderer-publish` job comes in the CI Pipeline stage;
- Q4: settle review-02 R-12 with a launcher made of two systemd units in `renderer/launcher/`, tested on the CI runner, with their SHA-256 in `renderer-tested.json` for the post-deploy check to compare;
- Q5: the unit gets its own migration runner for `migrations/test-set/`, as feedback-insights did;
- Q6: move the access-log lists to a new `contracts/server/vocabulary/accessLog.ts` outside the check-logic digest (a one-time digest change);
- Q7: the LabelledBill strict check is a validator type in contracts, bound in the container to a new pure `parseLabelledBill` export from bill-analysis;
- Q8: copy the runner's lists and file shapes into contracts, with drift tests against accuracy-runner;
- Q9: the routes reuse rules-access's internal boundary, extended with a file reply and a binary body, through one named ESLint exception;
- Q10: `promotionBasis` also answers `lastNonPromotionVersion`, so each newer run is checked against its own version from one read;
- Q11: the alert definitions use the JSON-compatible subset of YAML, read with `JSON.parse` (no new dependency);
- Q12: the container wires in-memory stores; the PostgreSQL and S3 adapters are tested in the database job and wired when hosting is decided;
- Q13: a small contracts helper calls `runDue` every 60 s without awaiting it;
- Q14: dev and end-to-end checks use the child-process renderer, with PNG pages only in end-to-end checks;
- Q15: widen the `setCheckLive` contract result to `Result<{ ruleLibraryVersion }>`, matching the built code.

## Plan Approval

Approve this exact Code Generation plan?

[Approval Fingerprint]: sha256:v3:ef46396dccc1cc6cadce7a183db863acb6175c0918299e5581db0a3760c10005
[Planned Source]: 27a9d4271ce0639d4ca9839afacca9c3e2411cbe0dbed604588d41b22129f5e3

A. Approve Plan
B. Request Changes

[Answer]: Approve Plan


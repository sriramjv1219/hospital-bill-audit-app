# Code Generation Questions — feedback-insights (U7)

The build plan is in `code-generation-plan.md` (24 steps, Bolts 22 and 23). The test commands are in `unit-test-instructions.md`. Both files are in this folder.

The plan lists open choices as Q1 to Q12 under its Assumptions & Open Questions, and it is built on the recommended option of each. Approving the plan approves those options:
- Q1: build the four feedback route handlers in the contracts stand-in, and add the `DELETE` rating route;
- Q2: the guarded session store is the only cross-process authority; `LateWriteGuard` gains `closeWithin` and keeps its synchronous API (R-05, CN-36);
- Q3: the unit gets its own migration runner, with a `record_migrations` table;
- Q4: the pure `RecordBuilder` explodes findings into group rows; `store_record` checks them, backed by a partial unique index (R-14);
- Q5: keep "no log line on a successful store"; add only `feedback.call` and `record-store.gauges` (CN-38);
- Q6: an in-process route load test now at 3,000 calls a minute; the hosted run goes to Build and Test (Infra R-02);
- Q7: the heavy nightly timing run gets its own 60-minute step; on the schedule only, the job limit is 120 minutes (Infra R-05);
- Q8: PlanChoice and RatingReason go in `contracts/server/vocabulary/feedback.ts`, outside the check-logic digest;
- Q9: the migration login reaches the owner role through `SET ROLE`, without inheriting it (Infra R-06);
- Q10: two review stops, after Step 13 and after Step 24, with one commit at the end;
- Q11: the session-privacy stand-in stays as it is; the consented close is tested through a test helper;
- Q12: the clinical term matcher stays outside the check-logic digest, and CN-FI7's text is corrected at sign-off.

## Plan Approval

Approve this exact Code Generation plan?

[Approval Fingerprint]: sha256:v3:9895b0cc96fc04026cde392ceb30315fe7b730683eaa9f4506bc6a2e598e703e
[Planned Source]: 0c43a46040281d0ac8c26a91c3113d4d22e99d034b93b6bb638f6e3b5af50be1

A. Approve Plan
B. Request Changes

[Answer]: Approve Plan


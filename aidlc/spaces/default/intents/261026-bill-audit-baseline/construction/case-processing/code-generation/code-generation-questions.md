# Code Generation Questions — case-processing (U5)

The build plan is in `code-generation-plan.md`: 56 steps in four groups.
- Group 1, foundations, is Steps 1 to 18.
- Group 2, operations, steps and routes, is Steps 19 to 32.
- Group 3, the worker process and reliability, is Steps 33 to 44.
- Group 4, observability, checks and closing, is Steps 45 to 56.

The test commands are in `unit-test-instructions.md`. Both files are in this folder.

On 2026-12-24 the founder asked to proceed with the recommended option for every question in this stage. The plan therefore lists its open choices as Q1 to Q9 under its Assumptions & Open Questions, each built on the recommended option. Approving the plan approves those options:
- Q1: one plan, built in four groups, each ending in a founder review, commit and pull request;
- Q2 (R-13): every job with the release marker gets at least one release try before the 15-minute cut-off; while both release tasks are busy, the lease check leaves the marked job alone;
- Q3 (R-15): while no reader is approved for `launch`, the post-deploy probe reports "probe blocked" without failing staging, and the production release gate refuses a tag;
- Q4 (R-16): call counts are flushed every 60 s, at the end of a request through `after()`, and on `SIGTERM`;
- Q5 (R-17): the nightly real-timing tests run in their own workflow and concurrency group; a failure opens one issue with `gh` and `GITHUB_TOKEN`; they get a 30-minute test timeout;
- Q6: the in-app worker uses the in-memory store in the `test`, `skeleton` and `reader-test` profiles;
- Q7: the stand-in is replaced in Group 2 and deleted in Group 4;
- Q8: follow-up calls are added to every built change route; `PUT /case` and `PATCH /lines/{lineId}` get theirs when family-ui builds them;
- Q9: the two-process late-write test for other units is written, and any unit without a shared-store marker is reported as a gap for Build and Test.

The plan also applies directly the Infrastructure Design review points that have a single fix: R-09 (the bootstrap and the migrations are split, and the test harness and recovery drill run the bootstrap), R-11 (the corrected reader-scheduling test), R-14 (the 50 s floor is scaled) and R-18 (a real plain-connection attempt, and select grants on `worker_heartbeat` and `scheduled_job_run`).

## Plan Approval

Approve this exact Code Generation plan?

[Approval Fingerprint]: sha256:v3:444860cdfece7608b9ee770e3820b996beb8f25a5b7db5d2854e59cacc65e37b
[Planned Source]: f44ac66ff3758257f5b480e5bb96c34d7054da0756cb3eb9feb82511e6b179fc

A. Approve Plan
B. Request Changes

[Answer]: Approve Plan

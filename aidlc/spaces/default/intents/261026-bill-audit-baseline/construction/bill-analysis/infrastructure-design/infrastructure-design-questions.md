# Infrastructure Design Questions — bill-analysis (U4)

bill-analysis is a library unit, so this stage writes only its delivery pipeline (`cicd-pipeline.md`) and traceability. Contract Design D-CD11 says its stores and its bill reader are covered here like a service unit's would be. So `cicd-pipeline.md` also records what bill-analysis needs from the hosting that will be chosen (OQ2). Concrete cloud services wait for that choice.

## Already settled (not asked again)

- **Automatic checks.** These already run on every pull request through the existing workflow (`.github/workflows/checks.yml`): dependency audit and package signatures, exact versions, lint, format, type check, Jest with an 80% line floor, OpenAPI check, Playwright, the client-import guard, the Gitleaks secret scan and the CodeQL scan. Third-party steps are pinned to full commit identifiers. This unit adds to that workflow and does not replace it.
- **Releases.** Nothing is deployed until hosting is decided. Releases are git tags on `main`. Production needs the founder's approval (`team.md`).
- **Reader isolation.** The reader runs in its own image: a separate process, network denied, a memory-backed temporary folder, model checksums checked at start-up, and a warm pool of six processes that are recycled (NFR design sections 2 and 10).
- **Code tests vs the reader test environment.** Code test suites use only recorded readings. The reader test environment uses synthetic bills only (NFR7.1).

Applied directly as design decisions (one sensible resolution each, listed in the artifact):
- **One key-retirement job holds delete rights.** It runs every 10 minutes through the shared scheduled-job interface on case-processing's worker, and it is the only role allowed to delete keys from the secret store. Every other process may only read keys. This settles NFR design review point R-09.
- **Key-usage index.** Each sealed page reading also records its key ID in a per-key usage index, in the same conditional write as the reading itself. Session deletion removes those entries. The retirement job destroys a retired key only when its index is empty. So the store must support this lookup alongside the marker-conditional write.
- **Release gate for accuracy.** A release tag is refused when the reader version, model checksums or check-logic digest differ from the last entry in a committed list of approved accuracy runs. The list holds run IDs and scores only, never bills. The accuracy runs themselves happen on the offline machine, because real bills never enter the pipeline.
- **Pipeline-checked review points.** The carried NFR design points that a pipeline check can prove are added as pipeline checks: the reader refuses a multi-page PDF, and every new metric event name is on the logger's list.

## Q1. How the reader image is built and where its model files come from

The reader image holds the open-source reader (PaddleOCR or tesseract.js, plus pdf.js) and its model files. The reader has no network, so the models must be inside the image. Their checksums must match what the accuracy run measured.

A. (Recommended) Build the image in the automatic checks whenever its definition changes. Fetch the pinned reader release and model files during the build and verify them against the checksums recorded in the repository. Then sign the image and publish it to the code host's container registry, tagged by its digest. Deployments use the image by digest only. Reason: every image is reproducible, checked and traceable to what was measured, and no laptop build reaches production.
B. The builder builds the image on their machine and pushes it. Reason: simpler at first, but nothing proves the pushed image matches the recorded checksums.
C. Keep the models out of the image and download them when the container starts. Reason: a smaller image, but it needs network access at start, which breaks the no-network rule.
X. Other (please specify)

[Answer]: A

## Q2. When the reader tests run

The isolation, timing, load, restart and alert tests need the real reader image running on synthetic bills (the reader test environment). They take far longer than the code tests, and a CI runner is slower than the final host.

A. (Recommended) Run them on every pull request that changes the reader image, the reader gateway or pool, or any check's code, and also nightly on `main`. The isolation test blocks the merge. The timing and load results are recorded and compared with the targets, and they block only a release tag, because CI runners are not the final host. Reason: a risky change is always tested, cheap changes are not slowed down, and speed is judged on the right hardware.
B. Run every reader test on every pull request, all blocking. Reason: the strictest, but slow, and timing on CI runners may fail for reasons unrelated to the change.
C. Run them by hand before each release. Reason: no CI cost, but an isolation break could sit on `main` until the next release.
X. Other (please specify)

[Answer]: A

## Consolidated Summary Confirmation

Answers to be used for the bill-analysis infrastructure design:

- Q1, reader image: built in the automatic checks when its definition changes, from the pinned reader release and model files checked against recorded checksums; signed, published to the code host's container registry by digest, and deployed by digest only (A).
- Q2, reader tests: run on pull requests that change the reader image, gateway, pool or check code, and nightly on main; the isolation test blocks the merge; timing and load results are recorded and block only a release tag (A).
- Applied directly: one key-retirement job, run on case-processing's worker scheduler, is the only role allowed to delete keys; a per-key usage index is written with each sealed reading and cleared on deletion, so the store must support that lookup; a release tag is refused unless an approved accuracy run matches the reader version, model checksums and check-logic digest; the multi-page PDF refusal and the logger's event list become pipeline checks.

Does this all look correct before I generate the artifact?

- Looks correct
- Request changes

[Answer]: Looks correct

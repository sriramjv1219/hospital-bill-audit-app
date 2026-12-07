# Infrastructure Design Questions — accuracy-runner (U12)

accuracy-runner is a packaging unit that is never deployed. It runs by hand on the builder's Mac, inside a Docker container with no network (NFR Design section 1). This stage writes its infrastructure specification (the Mac, Docker and its image), its monitoring design (what a run reports), its delivery pipeline (how the automatic checks build and test it) and traceability.

## Already settled (not asked again)

- **Where it runs.** On the builder's Mac only, in Docker, with networking off. The system files are read-only, and the only writable places are `/out`, `/reader-tmp` and `/dev/shm`. Docker's defaults apply otherwise, with no memory, CPU or process limits (NFR Design section 1, Q3 B, Q3a A).
- **Automatic checks.** The existing workflow (`.github/workflows/checks.yml`) runs on every pull request: lint, format, type check, Jest with an 80% line floor, secret scan, CodeQL and the rest. A path-filtered reader job builds the reader image, scans it with Trivy and runs the isolation tests. The runner's Jest tests run in the main job with the others. This unit adds to that workflow and does not replace it.
- **Reader image.** `reader/Dockerfile` builds the reader on pinned bases: a Node 24.19.0 build stage, and a final distroless Node 24 image that runs as its default user `nonroot`. Every program and model file is pinned in `reader/reader-image.lock.json` and checked when the reader starts.
- **No release involvement.** The runner is never part of a release. Releases stay git tags on `main` with the founder's approval (`team.md`).

Applied directly as design decisions (one sensible resolution each, listed in the artifacts):
- **No published image.** The runner's image is built on the Mac by the launcher, and in the automatic checks only to test it. It is never pushed to a registry, because nothing deploys it.
- **Reader temp folder.** Inside the runner's image, the reader's temp folder (`READER_TMP`) is set to `/reader-tmp/tmp`, in line with `TMPDIR` (NFR Design section 1).
- **Approved accuracy runs list.** The release gate's list `accuracy/approved-runs.json` (bill-analysis Infrastructure Design) only matters for a real-bill reader. This build is synthetic only, so the runner adds no entries to it. To let the later real-bill change build an entry, the run log also records the reader's model checksum set and the check-logic digest (`scripts/check-logic-digest.mjs`).
- **Monitoring.** The runner has no server, so nothing watches it. Its "monitoring" is what each run reports: the run log, the launcher's summary and its exit codes (0 complete, 2 complete with refused or failed bills, 1 failed).

## Q1. How the runner's image is built

The image needs the runner, the synthetic generator, the reader program and the reader's model files. The system files are read-only, so nothing may need to compile or cache code at run time.

A. (Recommended) A separate `accuracy-runner/Dockerfile` built on the reader image's two pinned bases. The build stage bundles the runner and the generator into JavaScript files, so no TypeScript compiler runs in the container. The final stage is the same distroless Node 24 image, and its default user is `nonroot`. The reader's program and model files come from the same lock file and checksums as the reader image. Reason: it measures exactly the reader that ships, needs no compile cache, and its scan surface stays as small as the reader's.
B. A Debian-based final image that runs the TypeScript source through `tsx` at run time. Reason: simpler to debug because it has a shell, but tsx needs a writable compile cache, and the image carries far more for the scan to find.
X. Other (please specify)

[Answer]: A

## Q2. When the automatic checks build and test the runner's container

The container test proves no network, the writable places, the model checksums and two matching real-reader runs (NFR Design section 12). It needs Docker and takes minutes.

A. (Recommended) Add a path-filtered job like the reader job. It runs on pull requests that change the runner, the generator, the reader, the bill-analysis checks or the result-file schema, and also nightly on `main`. It builds the runner image (not published) and scans it with Trivy, blocking high and critical findings. It then runs the container test with `jest.reader.config.ts`. A failure blocks the merge. Reason: a change that could break isolation or repeatability is always caught before it merges, and unrelated pull requests stay fast.
B. Run the container test by hand before each accuracy run only. Reason: no extra CI time, but an isolation break could sit on `main` unnoticed until the next run.
X. Other (please specify)

[Answer]: A

## Consolidated Summary Confirmation

Answers to be used for the accuracy-runner infrastructure design:

- Q1, image: a separate `accuracy-runner/Dockerfile` on the reader image's two pinned bases. The runner and the generator are bundled to JavaScript at build time. The final image is distroless Node 24 running as `nonroot`, and the reader's program and model files come from the same lock file and checksums as the reader image (A).
- Q2, automatic checks: a path-filtered job that runs on pull requests touching the runner, the generator, the reader, the bill-analysis checks or the result-file schema, and nightly on `main`. It builds the image (not published), runs the Trivy scan blocking high and critical findings, and runs the container test with `jest.reader.config.ts`. A failure blocks the merge (A).
- Applied directly:
  - the runner's image is never published;
  - the reader's temp folder is `/reader-tmp/tmp`;
  - the runner adds no entries to `accuracy/approved-runs.json` in this build, but its run log records the model checksum set and the check-logic digest;
  - monitoring is the run log, the launcher's summary and its exit codes (0, 2 or 1).

Does this all look correct before I generate the artifacts?

- Looks correct
- Request changes

[Answer]: Looks correct

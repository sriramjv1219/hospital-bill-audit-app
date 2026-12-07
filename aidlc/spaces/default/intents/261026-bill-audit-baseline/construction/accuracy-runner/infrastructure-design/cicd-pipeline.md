# Delivery Pipeline — accuracy-runner (U12)

accuracy-runner is checked by the existing automatic checks (`.github/workflows/checks.yml`) and is never deployed. This file sets out what the checks run for it, how its container is tested, and what "release" and "rollback" mean for a tool that only runs on the builder's Mac.

## Sources

- The container settings, the writable places and the test list: `construction/accuracy-runner/nfr-design/security-design.md` (sections 1 and 12).
- Requirements NFR6.1, NFR7.1, NFR7.6, NFR7.8 and NFR20.1: `construction/accuracy-runner/nfr-requirements/security-requirements.md`.
- The existing workflow, its path-filtered `reader-checks` and `database` jobs, and the configs `jest.config.ts` and `jest.reader.config.ts`. The reader image: `reader/Dockerfile` and `reader/reader-image.lock.json`. The check-logic digest: `scripts/lib/logic-digest.mjs`. The Trivy gate: `scripts/check-trivy.mjs` with `security/accepted-findings.json`.
- The release gate's approved-runs list: `construction/bill-analysis/infrastructure-design/cicd-pipeline.md`.
- The minor points left open by this unit's NFR Design review (R-11, R-12): `construction/accuracy-runner/nfr-design/reviews/review-02.md`.
- This document's first review (R-01 to R-09, all addressed here): `reviews/review-01.md` in this folder.
- Answers Q1 and Q2 and the decisions applied directly: `infrastructure-design-questions.md` in this folder.

## 1. Where the code and tests live

| What | Where | Picked up by |
|---|---|---|
| Launcher and runner source | `units/accuracy-runner/launcher/` and `units/accuracy-runner/runner/` | `jest.config.ts` already collects coverage from `units/`, so the 80% line floor counts the runner's source with no change |
| Generator extension (TS-6) and the shared scoring function (TS-5) | `scripts/synthetic-bills/` and `scripts/lib/reader-accuracy.ts` | Already in `collectCoverageFrom` (`scripts/`) |
| Image definition | `accuracy-runner/Dockerfile`, a top-level folder like `reader/`, holding only the Dockerfile | Not source, so not counted for coverage |
| Unit tests (recorded-output reader, no Docker) | `tests/unit/accuracy-runner/` | The default `jest` run, which matches `tests/unit/**` |
| Container test | `tests/accuracy-runner/container/` | `jest.reader.config.ts`. Its `testMatch` is widened to `["<rootDir>/tests/reader/**/*.test.ts", "<rootDir>/tests/accuracy-runner/container/**/*.test.ts"]`. It is not in the default `jest` run, because `jest.config.ts` matches only `tests/unit/**` |

Each job passes its own folder to Jest, so the reader job (`... tests/reader`) never runs the runner's container test, and the runner job never runs the reader's.

## 2. Stages and gates

| Stage | Where | What runs for the runner | Gate |
|---|---|---|---|
| 1. Before each commit | Builder's Mac | The existing git hook's secret scan | Blocks the commit |
| 2. Main checks job | Every pull request and push to `main` | `npm ci`, audit and signatures, lint, format, type check, and `npx jest --coverage` with the runner's unit tests and the 80% floor | Blocks the merge |
| 3. Secret scan and CodeQL | Every pull request | The existing Gitleaks and CodeQL jobs cover the runner's code | Block high and critical findings |
| 4. New `accuracy-runner` job | Every pull request and push to `main`, and nightly. The heavy steps run only when the paths below changed, or on the nightly schedule | Builds the image, scans it with Trivy and runs the container test (sections 3 to 5) | Blocks the merge (Q2 A) |
| 5. Release | — | None. The runner is not part of any release | — |

Paths that start the heavy steps of stage 4. The job uses the same changed-paths approach as the reader job:

| Group | Paths |
|---|---|
| The runner and its image | `units/accuracy-runner/`, `accuracy-runner/`, `tests/accuracy-runner/`, `jest.reader.config.ts` |
| What it measures and loads | `scripts/synthetic-bills/`, `scripts/lib/reader-accuracy.ts`, `scripts/reader-trial.ts`, `scripts/lib/reader-run.ts`, `reader/`, `units/bill-analysis/`, `units/rules-access/`, `contracts/` |
| How it is built and checked | `package.json`, `package-lock.json`, `.nvmrc`, `.github/workflows/checks.yml`, `scripts/lib/logic-digest.mjs`, `scripts/check-logic-digest.mjs`, `scripts/check-trivy.mjs`, `scripts/lib/trivy-results.mjs`, `scripts/reader-lock.mjs`, `scripts/lib/reader-lock.mjs`, `security/accepted-findings.json` |

The whole of `units/bill-analysis/`, `units/rules-access/` and `contracts/` is listed, not just the files known today. Any change to the checks, the LabelledBill schema, `loadSnapshotFile`, the logger or the result-file schema therefore runs the job before merge. The nightly run is only a second net, for example for a new base-image vulnerability.

## 3. The job's shape

```yaml
accuracy-runner:
  name: accuracy runner (image build, Trivy scan, container test)
  runs-on: ubuntu-latest
  timeout-minutes: 120
  # steps (each heavy step has: if: steps.paths.outputs.run == 'true'):
  # check out with full history -> work out changed paths (or run=true on schedule)
  # -> set up Node from .nvmrc -> npm ci -> node scripts/reader-lock.mjs
  # -> docker build (section 4) -> Trivy (pinned like the reader job) -> check-trivy.mjs
  # -> npx jest -c jest.reader.config.ts tests/accuracy-runner/container
  # -> upload run logs only (if: always())
```

When no listed path changed, the job runs only the check-out and path steps and reports success with "no accuracy-runner paths changed". So it can be a required check, like the `database` job. The Trivy step uses `aquasecurity/trivy-action` pinned to the same full commit identifier and version as the reader job (`ed142fd0…`, v0.36.0). Every third-party step is pinned to a full commit identifier.

## 4. Building and scanning the image (Q1 A)

`docker build -f accuracy-runner/Dockerfile --build-arg CODE_COMMIT=$GITHUB_SHA -t accuracy-runner:$GITHUB_SHA .`

The CI image gets the same `accuracy-runner:<commit>` tag as the launcher's. The Dockerfile has three stages:

| Stage | Base | What it does |
|---|---|---|
| `reader-build` | The reader image's pinned `node:24.19.0-bookworm-slim` digest | Exactly the reader's own install: `reader/package.json` and `reader/package-lock.json`, then `npm ci --omit=dev --ignore-scripts`, then `reader/src` and `reader/reader-image.lock.json` |
| `runner-build` | The same pinned base | Runs `npm ci --ignore-scripts` from the root lockfile. Bundles `units/accuracy-runner/runner/main.ts` and `scripts/synthetic-bills/` into `runner.mjs` and `generator.mjs` with esbuild. Runs `node scripts/check-logic-digest.mjs` and writes `build-info.json`, which holds the commit, the check-logic digest and the generator version |
| final | The reader image's pinned distroless Node 24 `nonroot` digest | `/app` holds `runner.mjs`, `generator.mjs` and `build-info.json`. `/reader` holds the reader's `src/`, `node_modules/`, `package.json` and `reader-image.lock.json`, copied as in `reader/Dockerfile`. Both folders are owned by root and read-only. It sets the folder values from security-design section 1. It runs as `nonroot`, with entry point `/nodejs/bin/node /app/runner.mjs` |

- **The reader is not bundled.** The runner starts its pool processes as `/nodejs/bin/node /reader/src/main.ts`, the same command as the reader image, so the reader checks its own lock file against its own installed files at start-up.
- **The bundler.** esbuild is added to the root `devDependencies` at an exact version, and the build stage uses it from the lockfile. It runs only at build time, so the runner still adds no run-time dependency.
- **The check-logic digest** is computed at build time from the source in the build stage, because the final image holds no bill-analysis source. The run log reads it from `build-info.json`. So the values passed at run time stay the run ID, the commit and the clean flag (NFR7.8).
- **The model checksum set** is read by the runner from `/reader/reader-image.lock.json` at start-up, once the reader's own check has passed.

Trivy then scans `accuracy-runner:$GITHUB_SHA`. The existing `scripts/check-trivy.mjs` blocks unaccepted high and critical findings against `security/accepted-findings.json`, with its reasoned 90-day expiry rule. The image is never pushed, and the job discards it when it ends.

## 5. The container test

Run with `npx jest -c jest.reader.config.ts tests/accuracy-runner/container`. The test takes the isolation arguments (network, read-only root, mounts and tmpfs) from the launcher's own module, so the test and a real run cannot drift apart.

**Run folder on a Linux runner.** On GitHub's Linux runners a bind-mounted folder keeps the host's owner, and the container's `nonroot` user (uid 65532) cannot write to a folder owned by the runner user. So the test makes each throwaway run folder under its temporary parent and sets it to mode `0777` before starting the container. This is test-only, and the launcher's isolation arguments are unchanged. On the builder's Mac, Docker Desktop's file sharing lets the container write to a folder the builder owns, so the launcher needs no such step. A Linux machine for real bills would be settled in the later real-bill change (NFR9.1).

**Probe steps.** The distroless image has no shell. Each probe container starts with `--entrypoint /nodejs/bin/node` and a short inline script, using the same isolation arguments.

| Check | How | Requirement |
|---|---|---|
| No network | A probe tries an outbound connection, which must fail | NFR7.1 |
| Writable places | A probe tries to write to `/`, `/app`, `/reader`, `/etc` and `/home`, which must all fail. It writes to `/out`, `/reader-tmp` and `/dev/shm`, which must succeed | NFR7.1 |
| In-memory places are gone after the run | Each probe container carries the label `accuracy-run=<runId>`. During the run, a probe writes a marker file to `/reader-tmp` and `/dev/shm`. After it exits, the test polls `docker ps -a --filter label=accuracy-run=<runId>` every second for up to 30 s, until it is empty (`--rm` removal). It then searches the run folder and the test's temporary parent for the marker and must not find it. A second container from the same image then checks that `/reader-tmp` and `/dev/shm` start empty. This settles review point R-12 | NFR7.1 |
| Reader works under the settings | The real runner starts its reader pool and reads one synthetic page with the read-only root, the `noexec` temporary area and the image's folder values | NFR7.1 |
| Model checksums | A test-only image with one model file changed stops at start-up, before reading | NFR7.1, NFR16.1 |
| Repeatability | The small synthetic set is run twice with the real reader. The two result files are compared, apart from `runId` and `ranAt` | NFR6.1 |
| Code version | The run log's commit and `build-info.json` equal `CODE_COMMIT`, and the image tag is `accuracy-runner:<CODE_COMMIT>` | NFR7.6 |

The job keeps the run logs as an artifact, and only the run logs: never page images or detailed reports. All bills in the test are synthetic.

## 6. Secrets

The runner needs no secret, either in the automatic checks or at run time. The job adds no secret to the workflow. The only values passed to the container are the run ID, the commit and the clean flag (NFR7.8).

## 7. "Release" and use

The runner has no deployment. To use it, the builder pulls `main` on the Mac and runs `npm run accuracy:run`. The launcher builds `accuracy-runner:<commit>` from that checkout with the same Dockerfile. In this build, a checkout with changes is allowed and recorded as not clean (NFR7.6).

The release gate's list `accuracy/approved-runs.json` is not touched in this build, because every run is synthetic. The run log records the model checksum set and the check-logic digest (section 4), so the later real-bill change can build an entry from a run.

## 8. Rollback

There is nothing deployed to roll back. A bad change to the runner is reverted with a pull request on `main`, and the next run uses the reverted code. A result file that came from a bad run is handled at promotion in test-set-quality (U10). The founder does not promote it, and a fresh run replaces it. Old run folders stay on the Mac until the builder deletes them. Pruning keeps them free of withdrawn bills.

## 9. Carried review points and additions for Code Generation

- **R-11 (NFR Design, minor, still open).** In the frozen `security-design.md`, the threat table's elevation-of-privilege row names only `/out` and `/reader-tmp`, while its section 1 names three writable places. This design and its container test use all three. The wording slip stays open for the stage approval, or for the next edit of `security-design.md`.
- **R-12 (NFR Design, minor).** Settled by the cleanup check in section 5.
- **Run-log fields added for Code Generation.** These go beyond the list in security-design section 5.3. They come from this stage's decisions applied directly and from `monitoring-design.md`:
  - the model checksum set;
  - the check-logic digest and the generator version from `build-info.json`;
  - pages read per minute;
  - reader process replacements.

## Assumptions & Open Questions

- GitHub's hosted Linux runners can run Docker for this job, as they already do for the reader job. [assumption]
- The real reader is assumed repeatable enough for the repeatability check. If it is not, the check narrows as NFR6.1 allows, with the tolerance taken from the first runs. [assumption]
- The exact esbuild version is chosen at Code Generation as the current stable release, pinned exactly. [assumption]

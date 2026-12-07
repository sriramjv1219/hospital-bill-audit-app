# Infrastructure Specification — accuracy-runner (U12)

accuracy-runner is never deployed. Its whole infrastructure is the builder's Mac, Docker Desktop and one container image built from the repository. This file sets out that setup in the shape the stage asks for. There are no cloud services, no environments and no shared resources with other units.

## Sources

- The container settings, writable places, folder values, proof, scoring and write order: `construction/accuracy-runner/nfr-design/security-design.md` (sections 1 to 12).
- Requirements NFR4.1 to NFR20.1: `construction/accuracy-runner/nfr-requirements/security-requirements.md`. Decisions TS-1 to TS-7: `tech-stack-decisions.md` in the same folder.
- The reader image's pinned bases and lock file: `reader/Dockerfile` and `reader/reader-image.lock.json`.
- The offline-runner decision D-UG6: `inception/units-generation/unit-of-work.md`. The result file C5 and the interfaces C10 and C13: `inception/contract-design/contract-summary.md`. The component catalogue: `inception/domain-design/components.md`.
- Answers Q1 and Q2 and the decisions applied directly: `infrastructure-design-questions.md` in this folder.

## Deployment

| Facet | Choice | Rationale |
|---|---|---|
| Compute model | One Docker container per run, started by the host-side launcher (`npm run accuracy:run`) on the builder's Mac. Nothing runs between runs | The runner is an offline tool run by hand (D-UG6, TS-1) |
| Networking | `--network none`. No ingress and no egress | No bill content can leave a run (NFR7.1) |
| Storage | Read-only bind mounts for `/test-set` (the folder `02.medical-bill-audit-tol/accuracy-test-set/`, above the repository) and `/snapshot.json`. A writable bind mount for `/out`, which is the run's own folder `runs/<runId>/`. In memory: `/reader-tmp` (tmpfs, `noexec`) and `/dev/shm`. Read-only system files (`--read-only`) | Only the run folder reaches the Mac's disk (security-design section 1) |
| Environments | One: the builder's Mac. There is no staging and no production, and the image is never deployed | The runner touches the deployed app only through the two files carried by hand (C13 snapshot in, C5 result out) |
| Infrastructure as code | `accuracy-runner/Dockerfile` in the repository, plus the launcher's `docker build` and `docker run` arguments. The arguments are kept in one module in `units/accuracy-runner/launcher/`, which the container test reuses | One place defines the isolation (Q1 A) |
| Image | Three stages, set out in `cicd-pipeline.md` section 4. The `reader-build` stage repeats the reader's own install exactly: `reader/package-lock.json` with `npm ci --omit=dev --ignore-scripts`. The `runner-build` stage runs `npm ci --ignore-scripts` from the root lockfile, bundles the runner and the generator with esbuild (an exact-pinned dev dependency), and writes `build-info.json` with the commit, the check-logic digest and the generator version. The final stage uses the reader image's pinned distroless Node 24 base and runs as its default user `nonroot`. `/app` holds the bundles and `build-info.json`, and `/reader` holds the unbundled reader with its lock file. Both are owned by root and read-only. Tagged `accuracy-runner:<commit>` and never published | It measures exactly the reader that ships. Nothing compiles at run time, and the image scan surface stays as small as the reader's (Q1 A, NFR7.6, NFR16.1) |
| Resource sizing | No container limits (NFR Design Q3 B). The run is bounded by what Docker Desktop gives its virtual machine. The reader pool has 4 processes by default, set in the launcher's settings | Human choice. The pool size is the first lever for the 8-hour target (NFR4.5) |
| Fixed folder values in the image | `TMPDIR=/reader-tmp/tmp`, `READER_TMP=/reader-tmp/tmp`, `HOME=/reader-tmp/home`, `XDG_CACHE_HOME=/reader-tmp/cache`, `npm_config_cache=/reader-tmp/cache/npm`, `NEXT_TELEMETRY_DISABLED=1` | Every program finds a writable temp, home and cache under a read-only root (security-design section 1) |
| Values passed at run time | Only `--run-id`, the commit and the clean flag. The check-logic digest and the generator version are fixed into the image at build time (`build-info.json`). The model checksum set is read from `/reader/reader-image.lock.json` | No secrets (NFR7.8) |
| Run folder ownership | On the Mac, Docker Desktop's file sharing lets the `nonroot` container write to the run folder the builder owns. On a Linux host, a bind mount keeps the host's owner, so the CI test makes its throwaway run folder writable (`cicd-pipeline.md` section 5). A Linux machine for real bills is settled in the later real-bill change | The launcher's isolation arguments are the same everywhere |

## Infrastructure Services

| Service | Role | Configuration | Notes |
|---|---|---|---|
| Docker Desktop on the Mac | Container runtime | The builder's installed version. Its virtual machine's memory and CPUs are the only limit on a run | Free. Assumed available, as it already is for the reader (TS-2) |
| Local file system | Storage | The test-set folder above the repository, and the output folder chosen at run time, normally `02.medical-bill-audit-tol/accuracy-runs/`, also outside the repository. The launcher refuses either folder if it is inside, equal to or above the repository | Neither folder is ever committed (security-design section 2.4) |
| Synthetic bill generator | Test-set source and synthetic proof | `scripts/synthetic-bills/`, extended under TS-6. It runs on the Mac to make the set, and inside the image to regenerate bills | No real bill ever enters this build (NFR9.1) |
| Database, cache, queue, search, CDN, DNS, load balancer | None | — | The runner reads files and writes files only (NFR7.7) |

## Assumptions & Open Questions

- Docker Desktop stays available on the builder's Mac. [assumption]
- The output folder is assumed to sit outside the repository, beside the test-set folder. The launcher enforces this. [assumption]
- Open, owner the founder, due before the first real bill: the home for real bills outside the AI assistant's reach. The real-bill change would then also choose where that machine's Docker runs (NFR9.1).

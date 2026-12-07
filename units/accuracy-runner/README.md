# accuracy-runner (U11)

Measures how well bill reading and the checks do on a labelled test set, and writes one result file
(contract C5, `AccuracyRunResult`) that test-set-quality (U10) takes in. It reads bills through
bill-analysis's accuracy operations and the rules through a rule snapshot file (C13). It uses other
units only through their `index.ts` facades.

**No real bill, ever.** Use made-up (synthetic) bills only, made by `npm run accuracy:make-set`. Never
create, copy or point this tool at a real or redacted bill, in the repository or anywhere the AI
coding assistant can read. Every bill must pass the synthetic proof (below) before anything reads it;
there is no code path around it. Accuracy on real bills is measured separately, on the offline
machine, after the data-residency decision.

## The two parts

| Part         | Where                                    | What it does                                                                                                                                                                                                                                                                                  |
| ------------ | ---------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| The launcher | `launcher/`, on the Mac                  | Checks the three paths (none may be the repository, inside it or above it, even through a link). Builds the image `accuracy-runner:<commit>`, cleans up older runs, starts the container with no network and a read-only root, then checks the result file's fingerprint and prints a summary |
| The runner   | `runner/`, inside the container (`/app`) | Checks the image's model files, the manifest and the snapshot. Runs the synthetic proof on each bill, reads its pages with the reader pool, runs the checks, scores the lines and findings, and writes the result file, the run log and the local-only detailed report                        |

`shared/` holds the file names, the manifest schema, the reason codes and the log labels that both
parts use. The launcher imports nothing from `runner/`.

The image (`accuracy-runner/Dockerfile`) has two build stages and a distroless `nonroot` final stage.
`/app` (the bundled runner and `build-info.json`) and `/reader` (the reader and its locked models)
are owned by root and read-only. The runner process runs as `nonroot`.

## The three writable places

Inside the container, the root file system is read-only. Only these three places can be written:

| Place         | What it is                                                                            |
| ------------- | ------------------------------------------------------------------------------------- |
| `/out`        | This run's folder only: `<out>/runs/<runId>/` on the Mac                              |
| `/reader-tmp` | A memory-backed folder for the reader's scratch files. It is cleared after every page |
| `/dev/shm`    | Docker's default shared memory. It is gone when the container ends (`--rm`)           |

The test set (`/test-set`) and the snapshot file (`/snapshot.json`) are mounted read-only. The
container has no network.

## The commands

Run `nvm use` first, so the Node version in `.nvmrc` is used. Docker Desktop must be running.

```sh
# 1. Make a synthetic test set in a new, empty folder outside the repository.
npm run accuracy:make-set -- --out ../accuracy-test-set --count 40 --seed 2026

# 2. Make the rule snapshot from rules-access's synthetic sample files, on a throwaway database.
npm run accuracy:snapshot -- --out ../accuracy-snapshot.json

# 3. Run. The output folder must be outside the repository.
npm run accuracy:run -- --test-set ../accuracy-test-set --snapshot ../accuracy-snapshot.json --out ../accuracy-runs
#    Optional: --readers <n> (1 to 16; 4 by default) sets the reader pool size.
```

`accuracy:make-set` refuses a folder that is in the repository, a folder that does not start empty,
and a count above 10,000. `accuracy:snapshot` starts a throwaway PostgreSQL in Docker, loads the
synthetic sample library, exports it through the builder-machine export (C13, CN-18; ops role, one
access-log entry on the command channel), writes the file and stops the database.

## Exit codes

| Code | Meaning                                                                                                                                     |
| ---- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| 0    | Every bill was measured. The result file was written and its fingerprint checked                                                            |
| 1    | The run failed: a bad path, a failed build, a bad manifest or snapshot, a changed model file, or an interrupted run. No result file is kept |
| 2    | The result file was written and checked, but some bills were refused (for example `bad-file` or `not-synthetic`) or not measured            |

The summary names the reason codes and the checks that stay in shadow. It never prints bill content.

## What to carry

Carry **only** the result file, picked by the path the launcher prints:

```
<out>/runs/<runId>/accuracy-result.json
```

Check it against the fingerprint the launcher prints (its SHA-256). Never move or copy the output
folder as a whole: `runs/<runId>/local-only/detail-report.json` holds missed lines and wrong findings,
and never leaves the builder machine. `run-log.json` holds counts, reason codes, versions and the
fingerprint only.

## The overnight 500-bill run

The target is 500 bills (about 7,500 pages) in 8 hours on the builder machine, about 3.8 s per page
across the pool (NFR4.5). This is still an assumption until the first full run is timed.

1. `npm run accuracy:make-set -- --out <new folder> --count 500 --seed <seed>`. One seed gives at
   least 10 bills with, and 30 without, each planted issue.
2. Make the snapshot, as above.
3. Start `accuracy:run` in the evening, with the Mac kept awake and plugged in.
4. In the morning, read the summary. The run log records the time per page. If the run took longer
   than 8 hours, raise `--readers` first.

An interrupted run keeps no result file. Start it again: the clean-up removes what it left behind.

## Tests

- Unit and in-process tests: `npx jest tests/unit/accuracy-runner`
- The snapshot export on a real database: `npm run test:db:up`, then `npm run test:db`
- The container test (Docker): `npx jest -c jest.reader.config.ts tests/accuracy-runner/container`.
  Set `ACCURACY_IMAGE` to reuse a built image.

Every test makes its test sets and outputs under the operating system's temporary folder, never in
the repository. The CI job `accuracy-runner` builds the image, scans it with Trivy and runs the
container test. It keeps the run logs only.

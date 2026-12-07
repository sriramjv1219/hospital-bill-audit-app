# Tech-Stack Decisions — accuracy-runner (U12)

These are the technology choices this unit adds to the existing stack. The base stack is not reopened here. It is TypeScript in `strict` mode on Node v24.19.0 (`aidlc/spaces/default/codekb/hospital-bill-audit-app/technology-stack.md`). On top of that come the contracts unit's zod 4 schemas, allow-listed logger and exact runtime versions, bill-analysis's self-hosted reader with pinned model files, and rules-access's snapshot file. The runner is built from that code: it adds no runtime dependency.

## Sources

- Requirements this stack must meet: `security-requirements.md` in this folder (NFR4.1 to NFR20.1).
- The result file C5, interfaces C10 and C13, and decision D-CD7: `inception/contract-design/contract-summary.md`.
- bill-analysis's reader decisions TS-1, TS-2 and TS-8: `construction/bill-analysis/nfr-requirements/tech-stack-decisions.md`.
- Existing scripts the runner builds on: `scripts/reader-trial.ts`, `scripts/lib/reader-accuracy.ts`, `scripts/lib/reader-run.ts` and the synthetic bill generator in `scripts/synthetic-bills/`.
- Answers Q1, Q1a and Q2 to Q5: `nfr-requirements-questions.md` in this folder.

## Decisions

| ID | Decision | Rationale | Alternatives rejected | Requirements met |
|---|---|---|---|---|
| TS-1 | The runner is a TypeScript program in the repository, in two parts, both started with `tsx` like the existing scripts. The host-side launcher (`npm run accuracy:run`) takes the test-set folder, the snapshot file and the output folder, reads the git commit and clean state, builds the image and starts the container (TS-2). The runner inside the container calls bill-analysis and rules-access through their unit interfaces (C10 `readPage` and `runChecksOnLabelled`, C13 `loadSnapshotFile`), never their internals. | Reuses the existing script setup and the units' own checked interfaces, so the runner measures exactly the code that ships. The code version can only be read where the repository is, on the host. | A separately packaged program: a second build to keep in step with the app. Reading the commit inside the container: it has no repository. | NFR4.3, NFR6.1, NFR7.6, NFR7.7 |
| TS-2 | Each run happens in a Docker container started with networking off (`--network none`). The test-set folder and the snapshot file are mounted read-only. The output folder is writable, and so is an in-memory temporary area (`tmpfs`) for the reader, wiped when the container ends. The image is built from the repository with `npm ci` from the committed lockfile, with the git commit passed in as a build value, and is tagged with it. It includes the self-hosted reader's program and pinned model files, so the reader runs as its own process inside the same container, and their checksums are checked when the container starts. | Free, already used for the reader, and makes "only the result file leaves" something the setup enforces (Q5 A). One container avoids starting a container from inside another one. | A plain program on the machine (Q5 B); unplugging the network by hand (Q5 C). | NFR7.1, NFR7.6, NFR16.1 |
| TS-3 | Result-file fingerprints use the platform's built-in SHA-256 (`node:crypto`). No signing key and no added library. | Free, and needs no change to the agreed file format (Q4 A). | A signed file (Q4 B): a contract change and a key to look after, held by the same two people. | NFR7.5 |
| TS-4 | Inputs and output are checked with zod strict schemas. The result file uses the shared `AccuracyRunResult` schema from the contracts unit, which is the same one the import uses. The labelled bill uses bill-analysis's LabelledBill schema, and the snapshot is loaded through rules-access. Only the manifest and the answer-key file get new schemas, kept in the runner. | One validation tool across the project. The writer and the importer cannot disagree about the file. | Hand-written checks: they could drift from the import's schema. | NFR7.3, NFR7.4 |
| TS-5 | Line accuracy starts from the reader trial's measure (`scripts/lib/reader-accuracy.ts`), changed to match read lines to labelled lines one to one and to count extra read lines, and moved into the runner. The reader trial then uses the same function. | The trial and the runner report the same thing for the same reading, and duplicate lines are no longer credited by one read line. | Keeping the trial's any-match rule: overstates accuracy on bills with repeated lines. A second definition: two numbers for the same bill. | NFR4.1 |
| TS-6 | The synthetic test set is produced by the existing deterministic synthetic bill generator. It is extended to plant check errors with a recorded answer key and a LabelledBill per bill, to record the generator version and each bill's generator inputs in its label file, and to write the manifest. It writes into the test-set folder above the repository, which is never committed. The same generator is built into the run's image, so the runner can regenerate each bill and prove it is synthetic. | Bolt 14 measures on synthetic bills. Regeneration gives a proof of synthetic origin that no edit to the folder can fake. | Hand-made test bills: slow, and the planted errors would not be recorded consistently. A "synthetic" marker in the manifest: anyone who can edit the folder can set it. | NFR4.2, NFR7.2, NFR20.1 |
| TS-7 | The runner's tests are Jest tests on synthetic bills, using the recorded-output reader for speed. The container test runs with the reader's own test configuration (`jest.reader.config.ts`), not on every merge. It checks no network, the writable places and the model checksums, and runs the synthetic set twice with the real reader to compare the files. | Keeps the merge checks fast and free of Docker, while still proving the isolation and the real reader's repeatability. | Running Docker in every merge check: slow, and not available on every check runner. | NFR6.1, NFR7.1, NFR20.1 |

## Not decided here

- The home for real bills outside the AI assistant's reach, needed before the later real-bill change (NFR9.1).
- How test-set-quality exports real bills into the runner's folder format, designed with that unit (U10).
- Exact versions are the current stable releases at Code Generation, recorded exactly (contracts TS-6). The runner adds none at run time.

## Assumptions & Open Questions

- Building the reader into the runner's image, rather than starting the reader's own container, keeps bill-analysis's isolation requirement: the reader is still its own process, the whole container has no network, and its temporary area is in memory and wiped (security-requirements NFR7.1). NFR Design sets the container's memory and CPU limits.
- Docker is assumed to stay available on the builder's Mac, as it is today for the reader. [assumption]

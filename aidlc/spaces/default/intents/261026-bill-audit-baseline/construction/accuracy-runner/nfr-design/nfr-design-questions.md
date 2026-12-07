# NFR Design Questions — accuracy-runner (U12)

This stage turns accuracy-runner's security and quality requirements (`construction/accuracy-runner/nfr-requirements/security-requirements.md`, NFR4.1 to NFR20.1) into concrete patterns. accuracy-runner is a packaging unit, so it produces `security-design.md` only. Its accuracy, run-time and repeatability patterns are designed in that file too.

## Already settled (not asked again)

- Each run happens in a Docker container with networking off. The test-set folder and the snapshot file are mounted read-only. The only writable places are the output folder and an in-memory temporary area for the reader (NFR7.1, TS-2, Q5 A).
- A bill runs only when it regenerates from the deterministic generator built into the image. This build has no real-bill path (NFR7.2, NFR9.1, Q1a A).
- Line matching is one to one. Finding matching is by line for line checks and by bill for whole-bill checks (NFR4.1, NFR4.2, Q2 A).
- The detailed report goes in the `local-only/` subfolder, and only the result file is carried off (NFR8.2, Q3 A).
- The result file gets a SHA-256 fingerprint of its exact bytes (NFR7.5, Q4 A).
- The host-side launcher reads the commit and the clean flag, and tags the image with the commit (NFR7.6, TS-1).

Applied directly as design decisions (one sensible resolution each, listed in the artifact):
- **Writing the result file.** The file is written under a temporary name in the output folder, checked against the shared schema, then renamed to its final name. The fingerprint is taken from the final bytes. An interrupted run therefore never leaves a result file that looks complete.
- **Output layout.** Each run gets its own folder, `runs/<runId>/`, holding `accuracy-result.json`, `run-log.json` and `local-only/detail-report.json`. At the end, the launcher prints the result file's full path and its fingerprint.
- **Reader pool.** The runner uses bill-analysis's reader-pool design (bill-analysis NFR Design Q1 A): long-running reader processes fed one page at a time, and replaced after 200 pages, any crash or any timed-out page. The default is 4 processes, set in the launcher's settings. Per-page time limits and retries follow the contract: 120 s per attempt and 3 retries (D-CD6).
- **Image.** The base image is pinned by digest. Dependencies are installed with `npm ci` from the committed lockfile. The reader program and model files are the pinned set from bill-analysis TS-8.
- **Key order.** The run log and the detailed report are written with sorted keys too, like the result file (NFR6.1).
- **Pruning.** Old detailed-report entries for withdrawn bills are removed at the start of a run, before any bill is read (NFR8.2).

## Q1. What the synthetic proof covers (carried over from the reviewer's open point R-09)

The architecture reviewer approved the requirements and left one minor point open (R-09). The synthetic proof compares only the regenerated pages and the answer key with the folder. The issue labels and coverage labels (State, hospital type, procedure, capture quality) are not compared, but they decide the check figures and the coverage counts. A hand-edited issue label would therefore change the scores without being refused. The requirements are frozen after review, so the fix belongs in this design.

A. (Recommended) The generator writes every file of a bill: the pages, the answer key, the labelled bill (LabelledBill) and the coverage labels. The proof regenerates all of them and compares them byte for byte with the folder. A bill whose folder holds any file the generator does not produce is also refused. Reason: every input that changes a score is covered by the proof, so no edit to the folder can move a figure.
B. Keep comparing only the pages and the answer key, and change the threat-model claim to say the label files are protected only by their schemas. Reason: less to build, but an edited label still changes the check figures without being caught.
X. Other (please specify)

[Answer]: A

## Q2. What happens when something fails during a run

A full run of 500 bills runs overnight (NFR4.5). One bill can fail, for example when the reader crashes on a page or times out after its retries. The whole run can also stop, for example when the computer sleeps, the container is killed or someone presses Ctrl-C.

A. (Recommended) A bill that fails is left out of the scores. It is reported by its ID and a reason code in the run log, and counted. A run that stops writes no result file, and the next run starts from the beginning. Reason: every result file comes from one complete run of one code version, and nothing has to be stitched together.
B. Save progress after each bill, and let an interrupted run carry on from where it stopped. Reason: no lost hours after an interruption, but one result file could then mix two runs, and the resume logic would need its own proof that both parts used the same versions.
X. Other (please specify)

[Answer]: A

## Q3. How tightly the run container is locked down

The run shares the builder's Mac with everyday work. Networking is already off (NFR7.1).

A. (Recommended) Also run as a non-root user, with a read-only root filesystem, all Linux capabilities dropped and privilege escalation blocked. Set fixed limits: 6 GB of memory, 4 CPUs, a cap on the number of processes, and 2 GB for the reader's temporary area. The memory and CPU limits can be changed in the launcher's settings. Reason: these are free Docker settings. They stop a runaway reader from slowing the whole Mac and leave the run very little it can change.
B. Keep Docker's defaults apart from switching networking off. Reason: nothing to tune, but a runaway reader can take all of the Mac's memory, and the run keeps more rights than it needs.
X. Other (please specify)

[Answer]: B

## Q3a. Follow-up: keeping the requirement that nothing else can be written

Your Q3 answer B keeps Docker's defaults. One of those defaults clashes with an approved requirement. NFR7.1 says the only writable places in a run are its output folder and the reader's in-memory temporary area, and its isolation test checks that a write anywhere else fails. By default, Docker lets a container write to its own system files. That would fail the NFR7.1 test.

A. (Recommended) Keep your B choice, with one addition that NFR7.1 needs: the container's system files are read-only. No memory, CPU or process limits, the default user, and no other rights removed. Reason: it is the smallest change that keeps the approved requirement and its test, and it is still close to Docker's defaults.
B. Use the full lock-down after all (Q3 A): non-root user, read-only system files, extra rights removed, and limits of 6 GB of memory, 4 CPUs, a process cap and a 2 GB temporary area.
C. Plain Docker defaults, and relax NFR7.1 so that the container's own system files may be written. This means reopening the approved requirements.
X. Other (please specify)

[Answer]: A

## Consolidated Summary Confirmation

Answers to be used for the accuracy-runner NFR design:

- Q1, synthetic proof: the generator writes every file of a bill (pages, answer key, labelled bill and coverage labels). The proof regenerates all of them and compares each one byte for byte, and a bill folder holding any extra file is refused (A). This closes the reviewer's open point R-09.
- Q2, failures: a bill that fails is left out of the scores and logged by its ID and a reason code. A run that stops writes no result file, and the next run starts from the beginning (A).
- Q3 and Q3a, container: Docker's defaults with networking off, plus read-only system files so that only the output folder and the reader's temporary area can be written, as NFR7.1 requires. There are no memory, CPU or process limits, the default user is kept, and no other rights are removed (Q3 B, Q3a A).
- Applied directly:
  - the result file is written under a temporary name, checked against the schema, then renamed, and its fingerprint is taken from the final bytes;
  - each run has its own folder, `runs/<runId>/`, and the launcher prints the result file's path and fingerprint;
  - the reader pool follows bill-analysis's design, with 4 processes by default, 120 s per page attempt and 3 retries;
  - the base image is pinned by digest, dependencies come from `npm ci`, and the reader files are bill-analysis's pinned set;
  - the run log and the detailed report use sorted keys;
  - withdrawn bills are pruned from old detailed reports at the start of a run.

Does this all look correct before I generate the artifact?

- Looks correct
- Request changes

[Answer]: Looks correct

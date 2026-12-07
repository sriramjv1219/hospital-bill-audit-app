# Security and Quality Design — accuracy-runner (U12)

This design turns accuracy-runner's requirements (`construction/accuracy-runner/nfr-requirements/security-requirements.md`, NFR4.1 to NFR20.1) into concrete patterns. accuracy-runner is a packaging unit: an offline command-line tool that is never deployed. This file is its only NFR design artifact, so it also covers the scoring, run-time and repeatability design.

The runner has two parts (TS-1). The **launcher** runs on the Mac, where the repository is. The **runner** runs inside a container with no network (TS-2). The launcher builds and starts the container. The runner reads the test set, scores it and writes the result file.

## Sources

- Requirements NFR4.1 to NFR20.1, the threat model and the open questions: `construction/accuracy-runner/nfr-requirements/security-requirements.md`.
- Decisions TS-1 to TS-7: `construction/accuracy-runner/nfr-requirements/tech-stack-decisions.md`.
- The result file C5 and decision D-CD7, the import route in C2, the interfaces C10 (`readPage`, `runChecksOnLabelled`) and C13 (`loadSnapshotFile`), and the time limits in D-CD6: `inception/contract-design/contract-summary.md`. The strict schema: `contracts/server/schemas/shapes.ts` (`AccuracyRunResult`).
- bill-analysis's reader-pool and reader-isolation design (sections 2 and 4) and its NFR Design answer Q1 A: `construction/bill-analysis/nfr-design/`.
- The reviewer's open point R-09 from the requirements review: `construction/accuracy-runner/nfr-requirements/reviews/review-02.md`.
- Answers Q1, Q2, Q3 and Q3a, and the decisions applied directly: `nfr-design-questions.md` in this folder.
- This design's first review (R-01 to R-10, all addressed in this version): `reviews/review-01.md` in this folder.

## 1. The launcher and the container (NFR7.1, NFR7.6; Q3 B, Q3a A)

`npm run accuracy:run -- --test-set <folder> --snapshot <file> --out <folder>` does the following on the Mac:

1. It resolves all three paths to their real locations, following links. It refuses to go on if the test-set folder or the output folder is the code repository, or lies inside or above it (section 2.4).
2. It reads `git rev-parse HEAD` and whether `git status --porcelain` is empty. It then builds the image from the checkout, passing the commit as the build value `CODE_COMMIT`, and tags the image `accuracy-runner:<commit>`. A checkout with changes is allowed in this build and recorded as not clean (NFR7.6).
3. It creates the run folder `runs/<runId>/` in the output folder and starts the container.

The container uses Docker's defaults (Q3 B), with these settings:

| Setting | Value | Why |
|---|---|---|
| Network | `--network none` | No network for the whole run (NFR7.1, Q5 A) |
| System files | `--read-only` | Only the places below can be written (NFR7.1, Q3a A) |
| Test-set folder | mounted read-only at `/test-set` | Inputs cannot be changed by the run |
| Snapshot file | mounted read-only at `/snapshot.json` | The same |
| Run folder | `runs/<runId>/` mounted writable at `/out` | The only place the run writes on the Mac |
| Reader temporary area | `--tmpfs /reader-tmp` (in memory; Docker's default `noexec`) | Page bytes the reader holds, the regenerated bills (section 2.2), and the temp, home and cache folders below. Wiped when the container ends (bill-analysis NFR7.5) |
| Shared memory | `/dev/shm`, Docker's default 64 MB in-memory area | Docker keeps it writable under `--read-only`. It is in memory and wiped when the container ends, so it counts as part of the private in-memory temporary area in NFR7.1 |
| User, rights, limits | Docker defaults: no memory, CPU or process limits | Q3 B |

So the container can write to exactly three places: `/out`, `/reader-tmp` and `/dev/shm`. Only `/out` is on the Mac's disk, and the container test checks exactly this list (section 12).

**Working folders under a read-only root.** The image sets these values when it is built, so every program in the container finds writable temp, home and cache folders:

| Value | Set to | Used by |
|---|---|---|
| `TMPDIR` | `/reader-tmp/tmp` | Node's temp folder, including tsx's compile cache, and the reader's scratch files |
| `HOME` | `/reader-tmp/home` | Any tool that writes under the home folder |
| `XDG_CACHE_HOME` | `/reader-tmp/cache` | Cache folders of the reader's libraries |
| `npm_config_cache` | `/reader-tmp/cache/npm` | npm, if it is called at all; nothing is installed at run time |

The runner creates these folders when it starts. The reader's program and its model files live at fixed read-only paths in the image, as in bill-analysis TS-8. The reader is pointed at its model folder explicitly, so it never downloads or caches a model. No program or library is ever placed in `/reader-tmp`, so its `noexec` setting is kept. The container test starts the real reader under exactly these settings. That proves the reader works with a read-only root and a `noexec` temporary area.

**Clearing the temporary area.** A bill's regenerated copy in `/reader-tmp/regen/<billId>/` is deleted as soon as its comparison ends, whether the bill passed or was refused. A reader process's scratch files are cleared after each page and when the process is replaced (section 7). So the temporary area holds at most one bill's copy and the current pages at any time.

```ts
// Illustrative: how the launcher starts a run (not final code).
const args = ["run", "--rm", "--network", "none", "--read-only",
  "--mount", `type=bind,src=${testSet},dst=/test-set,readonly`,
  "--mount", `type=bind,src=${snapshot},dst=/snapshot.json,readonly`,
  "--mount", `type=bind,src=${runDir},dst=/out`,
  "--tmpfs", "/reader-tmp",
  `accuracy-runner:${commit}`, "--run-id", runId, "--clean", String(clean)];
```

The image is built from a Node base image of the exact version in `.nvmrc` (v24.19.0), pinned by digest. The launcher refuses to build if the two differ. Dependencies are installed with `npm ci` from the committed lockfile. The image holds the runner, the synthetic generator (section 2) and the reader's program and model files, using the pinned set and checksums from bill-analysis TS-8. When the container starts, it checks those checksums and stops if any differs, before it reads a bill.

Because no memory or CPU limit is set (Q3 B), a runaway reader is held back only by the memory and CPUs that Docker Desktop gives its virtual machine. The launcher's notes say so. The container can still write only to the three places above.

## 2. The proof that a bill is synthetic (NFR7.2, NFR9.1; Q1 A, closes R-09)

### 2.1 What the generator writes

The synthetic generator (`scripts/synthetic-bills/`, extended under TS-6) writes every file of a bill. Nothing in a bill folder is written by hand:

| File | Content |
|---|---|
| `pages/page-NN.pdf` or `pages/page-NN.png` | The bill's pages |
| `answer-key.json` | The reading answer key: the expected lines and cells, page by page |
| `labelled-bill.json` | The LabelledBill with its planted issue labels (bill-analysis entities) |
| `coverage.json` | State, hospital type, procedure, format and capture quality. Capture quality is `digital` for a PDF bill and `good` or `poor` for a photographed bill, so the photo figure's rule in section 11 holds |
| `generator-inputs.json` | The generator version and every input that decides the bill: its seed, bill template, line content, planted issues, format and capture-quality settings |

`generator-inputs.json` fully decides every byte of every other file of the bill. The generator reads nothing else: no clock, no system font, no locale and no file outside its own code. So a 500-bill set is just 500 input files run through one generator version.

The generator also writes the manifest, which lists the current bills.

**Generator versions.** The generator's version string must change whenever its output changes. A test pins the SHA-256 of a fixed sample of bills for the current version. Any change to the output fails that test until the version string is raised and the pinned hashes are updated. An image holds only the generator version of its own commit. Bills made by an older version are refused with `unknown-generator` and are made again with the current version. That costs nothing, because they are synthetic.

### 2.2 How the proof works

Before a bill is read, the runner runs the generator built into its image with the bill's `generator-inputs.json`, writing into the in-memory area `/reader-tmp/regen/<billId>/`. It then compares the two folders:

- The list of files must be exactly the same. A bill folder that holds any file the generator does not write is refused (`extra-file`). A missing file is refused (`missing-file`). There is one exact exception for files the Mac itself adds: names equal to `.DS_Store` or starting with `._`, at any depth, are skipped and never read. The run log counts them.
- Every entry must be a regular file or folder. A link or any other kind of entry is refused (`not-regular-file`). Links are never followed.
- Every file must be byte-identical to the one regenerated, including `labelled-bill.json` and `coverage.json`. Any difference is refused (`not-synthetic`).
- A generator version the image does not have is refused (`unknown-generator`). A bill with no `generator-inputs.json` is refused (`missing-file`).

A refused bill is never read. It is counted, and listed by its ID and the reason code in the run log. The regenerated copy is deleted when the comparison ends (section 1). Every file of a bill that affects a score is in the comparison, so no edit to a bill's own files can change a figure without that bill being refused. This closes R-09.

Two inputs are outside the comparison: the manifest, which decides which bills run, and the rule snapshot. Removing hard bills from the manifest, or carrying in a different snapshot, would change the figures without any bill being refused. These are the remaining risks:
- **Manifest.** The run log records the manifest's SHA-256 and the number of bills it lists. The carried result file's coverage counts show the size and mix of the set, so a set that has shrunk is visible at promotion.
- **Snapshot.** It is checked by `loadSnapshotFile`'s schema and checksum (section 3). Its `ruleLibraryVersion` is in the result file, and test-set-quality uses it to look up the finding classes.

There is no setting, flag or manifest field that skips the proof.

### 2.3 Why this is possible

The generator is deterministic. Its PDF writer adds no dates or IDs, its PNG writer uses stored deflate, and its photo noise uses a seeded generator, so the same inputs always give the same bytes. A unit test runs the generator twice for each bill type and compares the outputs. If a later change made the generator non-deterministic, that test would fail before the change merged. The image's Node version equals `.nvmrc` (section 1), so the generator in the image runs on the same Node as the one that made the set.

Regeneration takes time in every run, so it counts against the 8-hour target. The run log records the regeneration time separately from the reading time (section 7).

### 2.4 Keeping the test set out of the repository

The launcher checks the real paths (section 1, step 1). The runner, inside the container, sees only `/test-set` and cannot look for the repository, so the launcher's check is the one that counts.

### 2.5 No real-bill path (NFR9.1)

The runner has no code that reads a bill without the proof. Adding one is a later, reviewed code change. It is made only after the founder's data-residency decision and a home for real bills outside the AI assistant's reach are recorded. That change also makes the launcher refuse a checkout with changes (NFR7.6).

## 3. Input checks (NFR7.3, NFR7.7, NFR16.2)

The checks run in this order, so that a bad run stops before any bill is read:

1. **Snapshot.** `/snapshot.json` is loaded through rules-access's `loadSnapshotFile` (C13), which checks its schema version and checksum. A bad snapshot stops the run with reason `bad-snapshot`. The runner never connects to the rule library store and holds no staff credentials (NFR7.7).
2. **Manifest.** It is checked against a strict schema in the runner: unknown fields and versions are refused. A bad manifest stops the run (`bad-manifest`). Only bills listed in the manifest are looked at. A bill folder that is not listed is never opened (NFR16.2).
3. **Each bill.** The synthetic proof runs first (section 2). Then the label files are checked against their strict schemas: the answer key against the runner's own schema, and `labelled-bill.json` against bill-analysis's LabelledBill schema. Pages must be an image or a one-page PDF of at most 25,000,000 bytes, following bill-analysis's limits. A bill that fails is left out with `bad-file` and its reason.

## 4. Scoring (NFR4.1 to NFR4.4, NFR4.6)

### 4.1 Reading accuracy (NFR4.1)

For each page, the read lines are matched to the labelled lines one to one. A line is a set of cells, and each cell is a field name and its text. Before comparing, cells with empty text are dropped from both sides. A read line matches a labelled line only when the two cell sets are exactly equal: the same field names with the same text, and no more and no fewer cells. So matching works by counting equal lines. For each distinct line, the number matched is the smaller of the number of labelled copies and the number of read copies.

A line's key is the canonical JSON of its `[field, text]` pairs, sorted by field name. Because the key includes the field names, swapped cells do not match, and two different lines can never share a key.

**Extra lines** are read lines that match no labelled line. They include misread lines, so a misread line counts once as a missed labelled line and once as an extra read line. A read line with a surplus non-empty cell does not match. That is stricter than the trial's current any-match rule, which allowed surplus cells. So when the reader trial moves to this function (TS-5), its figures may go down. The trial's notes record the change.

```ts
// Illustrative one-to-one matching for one page.
function matchPage(labelled: Line[], read: Line[]) {
  const pool = countBy(read, lineKey);  // canonical JSON of sorted [field, text] pairs
  let correct = 0;
  for (const line of labelled) {
    const k = lineKey(line);
    if ((pool.get(k) ?? 0) > 0) { correct++; pool.set(k, pool.get(k)! - 1); }
  }
  const extra = sum(pool.values());
  return { correct, total: labelled.length, extra };
}
```

The bill's `lineAccuracy` is its correct lines over its labelled lines. Extra lines do not change it. They are counted per bill in the run log and listed in the detailed report. `lineAccuracyPdf` adds up every digital-PDF bill's lines. `lineAccuracyPhoto` adds up only photographed bills whose `coverage.json` says `good`. `scripts/reader-trial.ts` is changed to use this same function (TS-5).

### 4.2 Finding accuracy (NFR4.2, NFR4.3)

Each proven bill's `labelled-bill.json` is passed to bill-analysis's `runChecksOnLabelled` (C10). Reading results never reach the labels. For each check:

- A **line check's** finding is correct if it names at least one line that is labelled with that check's issue on that bill.
- A **whole-bill check's** finding is correct if that issue is labelled on that bill.
- A labelled issue is **missed** when no correct finding covers it.
- `precision` is correct findings over findings. `missedIssueRate` is missed issues over labelled issues. `billsWithError` and `billsWithout` count the bills where the issue is and is not labelled.

`perCheck` lists every check in the loaded snapshot, in sorted order, including checks that found nothing and checks with no labelled issue. Their values follow section 4.3.

### 4.2a Which bills feed which figure

A bill is **admitted** when it passes the synthetic proof and the input checks (sections 2 and 3). Only admitted bills feed any figure. Reading and checking are separate: the checks run on the LabelledBill, not on the reading, so a reading failure does not take a bill out of the check figures.

| Bill outcome | `perBill` and the format figures | `perCheck` | `coverage` |
|---|---|---|---|
| Read and checked | Yes (the photo figure only if `good`) | Yes | Yes |
| No labelled lines (`no-labelled-lines`) | No | Yes | Yes |
| Reading failed (`reader-failed`) | No | Yes | Yes |
| Checks failed (`checks-failed`) | Yes | No | Yes |
| Refused or bad file (section 2 or 3 reason) | No | No | No |

So `coverage` counts exactly the admitted bills, and the run log lists every bill with its outcome.

### 4.3 Empty cases (NFR4.6)

| Case | Value written | Also |
|---|---|---|
| A check with no findings | `precision` 0 | — |
| A check with no labelled issue | `missedIssueRate` 0 | `billsWithError` 0 shows it was not measured |
| A bill with no labelled lines | Left out of `perBill` and of both format figures | The run log names it with reason `no-labelled-lines` |
| A format figure with no bills behind it | 0 | The run log and the launcher's summary say "not measured" |

### 4.4 Coverage (NFR4.4)

The coverage counts come from each admitted bill's `coverage.json` (section 4.2a), which the proof covers (section 2). They are counted by State, hospital type, procedure, format and capture quality. The counts hold labels and numbers only.

## 5. The result file, its fingerprint and the output folder (NFR7.4, NFR7.5, NFR8.2, NFR8.3, NFR6.1)

### 5.1 Layout

```
runs/<runId>/
  accuracy-result.json      the C5 result file: the only file carried off
  run-log.json              run facts, counts, reason codes, fingerprint
  local-only/
    detail-report.json      misread, extra and missed lines, wrong and missed findings
```

### 5.2 Writing the result file

1. The runner builds the C5 object, sorts bills and checks, and writes every object with its keys in sorted order.
2. It checks the object against the shared `AccuracyRunResult` schema. If the check fails, it writes no file and stops with `invalid-result` (NFR7.4).
3. It writes the bytes to `accuracy-result.json.partial`, flushes them to disk, and renames the file to `accuracy-result.json`.
4. It computes the SHA-256 fingerprint of the final file's bytes (`node:crypto`, TS-3).
5. Last of all, it writes `run-log.json` with the fingerprint and `"complete": true`, using the same temporary-name-then-rename write. The detailed report is written the same way, before the run log.

When the container ends, the launcher decides on the Mac whether the run produced a result:
- It accepts the run only when the container exited with code 0 **and** `run-log.json` says `"complete": true`. It then hashes `accuracy-result.json` itself and checks that the hash equals the fingerprint in the run log. If all of this holds, it prints the full path and the fingerprint.
- Otherwise, for example when the container was killed between steps 3 and 5, it deletes `accuracy-result.json` and any `.partial` file in that run folder, and reports the run as failed. So a result file is never left behind without a complete run log.

The person carrying the file picks it by the printed path. The output folder is never moved or copied as a whole (NFR8.2).

### 5.3 The run log

`run-log.json` holds the following:

- the run ID, the start and end times, the commit, the image ID and the clean flag;
- the manifest's SHA-256 and the number of bills it lists (section 2.2);
- the reader name and versions, and the rule library and reference data versions;
- bill counts: listed, scored, refused and failed, each with its reason code;
- the outcome of every bill (section 4.2a), the extra-line count for each bill, the empty-case notes from section 4.3, the timing (with regeneration and reading shown separately), the fingerprint, and the `complete` marker.

It is written with sorted keys and holds no bill content (NFR8.1).

### 5.4 The detailed report and pruning

The detailed report is written only under `local-only/`. Nothing in it reaches the result file or the run log.

At the start of each run, before the container starts, the launcher does two clean-up steps on the Mac. It does them there because the container can see only its own run folder.

1. **Left-over files.** It deletes every `.partial` file under `runs/*/` and `runs/*/local-only/` in the output folder. It also deletes the `accuracy-result.json` of any earlier run folder whose run log is missing or not `complete`.
2. **Pruning.** It reads the manifest and checks it with the same strict manifest schema the runner uses (one shared module). If the check fails, it skips pruning and logs `prune-skipped-bad-manifest`, and the run then stops in the container with `bad-manifest`. If the check passes, it opens every older `runs/*/local-only/detail-report.json`, removes the entries of bills that are no longer in the manifest, and rewrites each file with a temporary name and then a rename.

## 6. Failures during a run (Q2 A, NFR7.3)

| What fails | What happens |
|---|---|
| A bill fails its proof or an input check | Left out of the scores, counted and listed with its reason code (sections 2 and 3) |
| The reader crashes or times out on a page after its retries | That bill is left out of the reading figures with `reader-failed`, but still counts in the check figures (section 4.2a). Its reader process is replaced (section 7) and the run goes on |
| The checks fail on a bill | That bill is left out of the check figures with `checks-failed`. Its reading figures still count |
| The snapshot, the manifest or the model checksums are bad | The run stops before any bill is read. No result file is written |
| No bill is admitted, or none feeds any figure | The run stops with `nothing-scored`. No result file is written |
| The whole run stops (sleep, Ctrl-C, container killed) | No complete result file is kept: the launcher deletes any result file without a complete run log (section 5.2). The next run starts from the beginning |

The run never saves progress to resume later. Every result file comes from one complete run of one code version and one image.

When a run finishes, the launcher prints a summary with the refused, failed and left-out counts. If any bill was refused or failed, the launcher exits with code 2 rather than 0. The result file is still valid, but the person running it is told plainly that the set was not fully scored.

## 7. Reader pool and run time (NFR4.5, NFR7.1)

The runner uses bill-analysis's reader-pool design (its NFR Design Q1 A, section 2). Long-running reader processes run inside the container, and each is fed one page at a time over its standard input and output. A process is replaced after 200 pages, after any crash and after any page that times out. The pool has 4 processes by default, set in the launcher's settings. Each page has 120 s per attempt and up to 3 retries (D-CD6). Bills are taken in sorted order, and the pages of a bill are read in parallel across the pool. Readings are put back into page order before scoring, so the parallel reading does not change any figure.

The run-time target is 500 bills, about 7,500 pages, in 8 hours. That is about 3.8 s per page across the pool. Digital PDFs are read from their text layer and should be well under that, while photographed pages take longer. The first full synthetic run records the timing in the run log. If the run takes longer than 8 hours, the first step is to raise the pool size in the settings. This is still an assumption (NFR4.5).

## 8. Safe output (NFR8.1, NFR8.3)

Screen output and the run log go through the contracts unit's allow-list logger. It can only print counts, figures, bill IDs, check IDs, reason codes, versions, the image ID and the fingerprint. Messages from the reader and from failed checks are reduced to a reason code before logging, so page text cannot get through. Schema errors are reduced the same way. A `bad-file`, `bad-manifest` or `bad-snapshot` reason is logged as its code plus the path of the failing field (for example `lines[3].amount`). The schema library's message and the failing value are never logged. A top-level handler catches uncaught exceptions and unhandled promise rejections in the runner and in the launcher. It logs only a reason code (`internal-error`) and the run ID, never a message or a stack trace, then exits with a non-zero code. The result file holds only the C5 fields. Its strict schema refuses anything else (section 5.2).

## 9. Versions and repeatability (NFR16.1, NFR19.1, NFR6.1)

- `readerName`, `readerVersion` and `promptOrModelVersion` come from the reader's start-up self-check and the checked model checksums. `ruleLibraryVersion` and `referenceDataVersions` come from the loaded snapshot. None of them can be typed in.
- `serviceApproved` is looked up in bill-analysis's approved-reader list.
- The same inputs and versions give byte-identical result files apart from `runId` and `ranAt`. This is because bills and checks are taken in sorted order, readings are put back into page order, and every file is written with sorted keys. With the recorded-output reader this is tested on every merge. The container test runs the synthetic set twice with the real reader and compares the two files. If the real reader is not repeatable, NFR6.1 narrows as its requirement says, and the tolerance is set from that test.

## 10. Secrets (NFR7.8)

The runner and the self-hosted reader need no secret. The only values the launcher passes into the container are the run ID, the commit and the clean flag. The fixed folder values in section 1 are set in the image and hold no secret. If a paid reader is ever wired, its credentials follow bill-analysis NFR7.7.

## 11. Hand-offs to test-set-quality (U10)

These stay open with U10 as their owner, as recorded in the requirements:

- The import hashes the raw uploaded bytes before parsing. The accuracy run and the promotion record keep that fingerprint, and the import response and the promotion screen show it. This is an additive C2 field, recorded as a contract change note. The founder compares it with the fingerprint the launcher printed (NFR7.5).
- A figure counts as measured only when counts show bills behind it (NFR4.6). For the photo figure, this design adds one precise point. `perBill` lists photo bills of every quality, but `lineAccuracyPhoto` covers good-quality photos only. Capture quality is `digital` for PDFs and `good` or `poor` for photos (section 2.1), so a `good` count is always a photo count. U10 should therefore treat the photo figure as measured only when `coverage.byCaptureQuality` has a count above 0 for `good`. If U10 gets this wrong, the photo figure is 0 and cannot pass its 90% target, so the error is on the safe side.

## 12. Tests (NFR20.1)

Jest tests on synthetic bills cover the following. The recorded-output reader is used, and Docker is not needed:

| Area | Cases |
|---|---|
| Synthetic proof (section 2) | A generated bill is accepted. One changed byte in a page, in `answer-key.json`, in `labelled-bill.json` (one issue label) or in `coverage.json` is refused. An extra file, a missing file, a link, an unknown generator version and a missing `generator-inputs.json` are each refused. `.DS_Store` and `._` files are skipped. The generator gives identical bytes twice. The pinned sample hashes match the current generator version |
| Paths (section 2.4) | A test-set or output folder inside, equal to or above the repository is refused, including through a link |
| Input checks (section 3) | An unknown field or version in the manifest, an oversize page, a damaged snapshot, and an unlisted bill folder that is ignored |
| Scoring (section 4) | Duplicate lines read once score one of two. An extra line leaves the score unchanged and is counted. Swapped cells and a surplus cell do not match, and empty cells are ignored. A poor photo stays out of the photo figure. There are tests for the wrong line on the right bill, whole-bill matching, a missed issue, each empty case, each row of the bill-outcome table, and `perCheck` listing every snapshot check |
| Result file (section 5) | Every written file passes the shared schema. A failed check writes no file. A `.partial` file is never left under the final name. The fingerprint equals a fresh hash. A run killed after the rename but before the run log leaves no result file once the launcher has checked it. Pruning removes a withdrawn bill's entries, and a bad manifest skips pruning |
| Failures (section 6) | A reader failure, a check failure, a run with nothing scored and a stopped run, each with the expected counts, exit code and no result file where none is due |
| Safe output (section 8) | Canary strings in synthetic bills never appear in the screen output, the run log or the result file, on every path including failures, schema errors and an uncaught exception |
| Launcher (section 1) | On a temporary git repository: the commit, the clean flag, the image tag, and the refusal when the image's Node version differs from `.nvmrc` |
| End to end | A small synthetic set runs through, and the import schema accepts its file |

The container test runs with `jest.reader.config.ts` and not on every merge. It checks that:

- an outbound connection fails;
- a write to the system files fails, and a write anywhere outside `/out`, `/reader-tmp` and `/dev/shm` fails;
- the real reader starts and reads a page with the read-only root, the `noexec` temporary area and the folder values from section 1;
- `/reader-tmp` and `/dev/shm` are gone after the run;
- a changed model file stops start-up;
- two real-reader runs give the same file.

## Threat model (STRIDE), as designed

| Threat | Asset | Design |
|---|---|---|
| Spoofing | A result file that did not come from a run | Fingerprint printed by the launcher and compared at promotion (5.2, 11). The import's strict schema |
| Spoofing | A real bill presented as synthetic | Every file of the bill must regenerate byte for byte, and extra files are refused (2.2) |
| Tampering | Scores, labels and coverage counts | The synthetic proof covers the pages, the answer key, the LabelledBill and the coverage labels (2.1, 2.2). Read-only mounts (1). Repeatable runs (9). Empty figures cannot pass (4.3). Remaining risk: the manifest decides which bills run. Its SHA-256 is logged, and the coverage counts in the result file show the set's size (2.2) |
| Tampering | The rule snapshot | `loadSnapshotFile`'s schema and checksum, and a read-only mount (3, 1) |
| Repudiation | Which code produced a result | The run log with commit, image ID, clean flag, versions and fingerprint (5.3) |
| Information disclosure | Bill content leaving the run | No network, read-only system files, and one writable folder on disk; the other two writable places are in memory (1). Allow-list logger, with schema errors and uncaught exceptions reduced to codes (8). The detailed report is only in `local-only/` and pruned (5.4) |
| Denial of service | A bad file or a stuck reader | Strict schemas and size limits (3). Per-page time limit and process replacement (7). A failed bill is left out (6). No memory limit is set (Q3 B), so a runaway reader is bounded only by Docker Desktop's virtual machine |
| Elevation of privilege | The runner reaching stores or the Mac | No store connection and no credentials (3, 10). No network. Only `/out` and `/reader-tmp` can be written. The default user and rights are kept (Q3 B) |

## Assumptions & Open Questions

- The 8-hour target for a 500-bill run is still an assumption until the first full synthetic run is timed. The first remedy is a larger reader pool (section 7). [assumption]
- Whether the real reader gives byte-identical readings is unknown until the container test runs (section 9). [assumption]
- No memory, CPU or process limit is set (Q3 B). Docker Desktop's virtual-machine allocation is assumed to keep a runaway reader from taking the whole Mac. [assumption]
- The real reader is assumed to need no writable place beyond the folder values in section 1 and no program in its temporary area. The container test confirms this before the first full run. [assumption]
- Remaining risk from leaving failed bills out (Q2 A). Bills that fail reading are likely the hardest ones, so leaving them out can make reading accuracy look better. Which bills time out can also vary with machine load, which affects repeatability (NFR6.1). The result file has no field for the count left out. The run log records it, and the launcher prints it and exits with code 2. A run with nothing scored writes no file (section 6). Adding the count to C5 would be an additive contract change, left to U10's design if the founder wants it on the promotion screen.
- Remaining risk from the manifest, which decides which bills run (section 2.2).
- Open, owner test-set-quality (U10), due when U10 is designed: the fingerprint handling and the "measured" rule in section 11, including the photo-figure point.
- Open, owner the founder, due before the first real bill: the home for real bills outside the AI assistant's reach, with the data-residency decision (section 2.5).

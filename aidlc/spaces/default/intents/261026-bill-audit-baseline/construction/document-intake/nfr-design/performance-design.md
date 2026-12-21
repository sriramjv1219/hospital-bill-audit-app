# Performance Design — document-intake (U3)

This file says how document-intake meets its speed targets (`nfr-requirements/performance-requirements.md`, NFR1.1 to NFR11.2). The unit does its heavy work while the family is still uploading. The design keeps each call short, keeps no file whole in the web process's memory, and gives the renderer the only long step.

## Sources

- Requirements: `construction/document-intake/nfr-requirements/performance-requirements.md`, `scalability-requirements.md` (arrival model, NFR14.1 to NFR14.8) and `reliability-requirements.md` (NFR3.6, NFR3.11).
- Workflows W1 to W16 and the renderer section 2a: `construction/document-intake/functional-design/functional-spec.md`.
- The contract's time-limit and retry table, D-CD15 and D-CD16: `inception/contract-design/contract-summary.md`.
- The built renderer pool (`units/test-set-quality/render/pool.ts`: 2 in flight per process, 10 waiting, 10 s wait, whole input and answer buffered) and the renderer image (`renderer/Dockerfile`).
- The first review of this stage, findings R-01, R-03, R-06 and R-08: `reviews/review-01.md` in this folder.
- Answers Q1, Q2, Q2a and Q4: `nfr-design-questions.md` in this folder. The open points R-03, R-14, R-15 and R-19: `nfr-requirements/reviews/review-02.md`.

## 1. Short calls (NFR1.1, R-15)

Every upload call except completion is one short store transaction plus, for a chunk, one object write.

- **Indexes.** The intake tables are indexed on `session_id`, and on `(session_id, file_id)`, `(session_id, document_id)` and `(session_id, page_id)`. Every route query names the session, so it reads only that session's few dozen rows (security-design section 9).
- **Connection pools.** Each role has its own small pool (scalability-design section 4): up to 5 connections per web process and 3 in the worker. Each has a 5 s connect limit and a 2 s statement limit for route queries.
- **Chunk receipt.** A 4 MiB chunk is written as its own object, then one transaction raises `receivedBytes` (reliability-design section 6). The object write is the only step that depends on size. It is about 100 to 300 ms in the same region, which leaves room inside the 500 ms target.
- **Waiting calls (R-15).** The 500 ms target applies when no cut is under way for the file. A call that must wait for a cut (`removeFile` during `splitting`, or a retried `completeFile`) waits at most 5 s and answers within 5.5 s (reliability NFR3.11). It reads the file's state from the store every 250 ms. The timing test reports the two cases separately. This wording change to NFR1.1 is listed for the founder at the approval step.

## 2. Completing a file (NFR1.2, NFR14.2, Q2 C, Q2a A)

### Steps and their budget

| Step | What happens | Typical file (5 MB, up to 10 pages) | File at the limits (25 MB, 60 pages) |
|---|---|---|---|
The steps follow reliability-design section 3, where nothing in the store changes until a renderer permit is held (R-01).

| Step | What happens | Typical file (5 MB, up to 10 pages) | File at the limits (25 MB, 60 pages) |
|---|---|---|---|
| 1. Check | Under the session lock: read the state and check `receivedBytes`; nothing is written | about 30 ms | about 30 ms |
| 2. Join and hash | Stream the chunk objects in order into the `o` object, computing the SHA-256 as the bytes pass; compare it with the announcement | about 0.3 s | about 1.5 s |
| 3. Permit wait | Wait for one of the 4 service-wide renderer permits (scalability-design section 2) | 0 s outside a burst; up to about 4 s in a burst of 10 | at most 10 s, then `STORE_UNAVAILABLE` with the file unchanged |
| 4. Start | Under the lock: set `splitting`, raise the split-attempt number, set `splitStartedAt` | about 30 ms | about 30 ms |
| 5. Cut | A fresh renderer starts (about 0.3 s), reads the original on its standard input, cuts, cleans, checks and answers (security-design section 6) | at most 2 s, start included [assumption] | at most 30 s, one retry on the same permit |
| 6. Write the parts | Stream each part, as its bytes arrive, to `a<attempt>/p<n>` | about 0.3 s | about 3 s |
| 7. Commit | Under the lock: one transaction creates the Page records and sets `complete` if the attempt number still matches; the permit is given back | about 50 ms | about 100 ms |
| 8. Delete the original | Delete `o` and the chunk objects (not in a beta session, BR8.5) | about 100 ms, not on the answer path | about 100 ms |

The answer is sent after step 7. Step 8 runs right after it, and a failure there is caught at release (reliability NFR3.4).

### The targets, as chosen in Q2 C and Q2a A

- **A typical file outside a burst** answers within 5 s: 0.03 + 0.3 + 0 + 0.03 + 2 + 0.3 + 0.05 is about 2.7 s.
- **A typical file inside a burst** of up to 10 completions within 10 s answers within 7 s. Four service-wide permits take 10 cuts in 3 rounds, however the 10 are spread over the server processes: 3 × 2 s, plus about 1 s for the other steps, is about 7 s for the last one. This is the target the founder loosened in Q2 C. It applies only inside such a burst (Q2a A). How a burst is measured is in scalability-design section 2.
- **Any file within the limits** answers within 45 s: at most 10 s of permit wait, 30 s for the cut and about 5 s for the other steps.
- **The failure path** answers within 75 s: 10 s of permit wait, a 30 s cut and a 30 s retry on the same permit, then the deletion. The retry keeps its permit, so it never waits a second time (R-03, reliability-design section 3).
- **A permit wait over 10 s** answers `STORE_UNAVAILABLE` at once, and the file is still `receiving`.
- **Step-up rule.** If the timing test measures a typical cut over 2 s, the service moves to 6 permits before any target is changed again (Q2a A).

**The timing test (NFR1.2).** It times, on synthetic files:
- a 3-page PDF of 1 MB, a 10-page PDF of 5 MB and a 12-megapixel photo, for the typical targets;
- the uneven burst: 10 completions within 10 s, all sent to one server process (R-03);
- the files at the limits (R-06): a 60-page PDF of 25 MB with many objects and embedded fonts, and a 50-megapixel HEIC photo.

The files at the limits must each finish their cut within 25 s, which leaves a margin inside the 30 s working limit. If a legitimate file at the limits needs more than 25 s, Code Generation stops and the point goes back to the founder with the measured times, before the 30 s limit or the file limits change. A file that takes over 30 s twice would otherwise be refused `FILE_DAMAGED`.

The wording changes to NFR1.2 (7 s inside a burst) and to NFR14.2 (a burst of 10 clears in about 7 s, not 5 s) are listed for the founder at the approval step.

## 3. Memory (NFR1.3, NFR7.16, R-14, Q4 B)

**The web process never holds a file whole.**
- The join of step 2 streams chunk objects into the `o` object through the hash.
- The renderer's input is the `o` object's body, piped to the renderer's standard input.
- The renderer's answer is read frame by frame: the header, then the page-1 text, then each part piped straight into its object write, counting bytes as they pass. It never holds more than one 64 KiB buffer of a part.
- **This needs a new renderer client (R-06).** test-set-quality's pool as built passes the whole input in and returns the whole answer as `Uint8Array`, has no same-slot retry, and counts slots per process. Its behaviour stays as it is. document-intake adds its own client, LC-6 (logical-components), which:
  - streams the input and the answer;
  - takes a service-wide permit (scalability-design section 2);
  - runs the cut's one retry in a fresh renderer on the same permit;
  - applies a working limit per mode (30 s a file for the intake modes);
  - starts a fresh renderer per cut and keeps no warm one.

  It reuses the three transports (container, launcher socket, child process) of `renderer/`. The transports gain a streaming entry point beside the present one, an additive change under CN-DI5.

**The renderer holds its whole answer (R-14).** It builds every part, checks the bounds of security NFR7.16, then writes the header and the parts. Its peak memory is planned as follows. It must stay inside the 1 GiB limit kept in Q4 B.

| Input | Planned peak inside the renderer |
|---|---|
| PDF of 25 MB and 60 pages | **Clean phase:** about 25 MB of input; about 25 MB copied into qpdf's in-memory files, plus the decrypted copy; about 100 MB for qpdf's object model; the `--json-output=2` dump with stream data left out, about 20 MB of text for an object-heavy file; its parsed JavaScript form, about 100 MB; the update JSON written back, about 5 MB; about 60 MB for Node itself: **about 360 MB**. The parsed dump and its text are released before the split. **Split and check phase:** the input and qpdf's files as before; at most 100 MB of parts; the dump of one part at a time for the qpdf check, about 5 MB; about 50 MB for the pdf.js check of one part; Node: **about 410 MB** |
| Photo of 50 megapixels (the Q4 B limit) | about 200 MB decoded; about 200 MB for the canvas it is drawn on (orientation applied); up to 25 MB of output; about 60 MB for Node: **about 500 MB** |
| HEIC photo of 50 megapixels | about 200 MB in libheif's WebAssembly memory; about 200 MB copied out; about 200 MB of canvas; about 60 MB for Node: **about 700 MB** |

- The planned peaks are checked by the memory test of NFR1.3 and NFR7.16, which runs each case at its limit. The PDF case uses the object-heavy 60-page file of the timing test, so the JSON dump is measured at its largest.
- A renderer that passes its limit is stopped by the operating system. The pool treats that as a failure and retries once, then the file is `FILE_DAMAGED` (BR3.7).
- The JavaScript heap stays capped at 512 MB (`--max-old-space-size=512`, as built). WebAssembly memory and image buffers are outside that heap and inside the operating-system limit.

## 4. Reading calls (NFR1.4, NFR2.1)

- `pagesToProcess` is one indexed query over at most 60 Page rows of the session, ordered by document position and page position (reliability NFR6.1).
- `pageImage` streams the part's object body to the caller. It starts within 1 s and never buffers the part.
- `recordReadResults`, `recordBillModelResults` and `billModelInputs` are one transaction each, on the session's own rows.
- This unit adds no wait to the reading step (NFR2.1). Cutting finishes before `listFiles` shows a file `complete`, and family-ui starts the job only after that.

## 5. Release, deletion and the clean-up job (NFR1.5, NFR1.6, R-19)

**Deletion time depends on the number of keys, not on bytes.** A session at its limits holds at most about 2.5 GB, in at most about 200 objects at once:
- 20 originals;
- their chunks, at most 6 each while a file is uploading;
- 60 parts.

The keys a deletion names are more than the objects present, because it names every attempt a file may have had. With at most 5 split attempts a file (security-design section 12), that is at most about 6,200 keys for a session: 20 files × (`chunkCount` + 1 + 5 × the file's page limit), at most 60 pages a session.

**How objects are deleted.**
- `releaseOriginal` deletes one file's keys with batched delete calls of up to 1,000 keys. That is within 2 s, plus the beta hand-over when there is one.
- `deleteSessionData` first deletes the session's whole bounded key space (security-design section 12) in at most 7 batched calls, then every record of the session in one transaction. That is within 10 s.
- The deletion test of NFR1.5 uses a session at its limits by object count: 20 files, 60 pages, with every file holding its largest number of objects. This is the single worst case (R-19). The wording change to NFR1.5 is listed for the founder.

**The clean-up job** handles the 200 oldest sessions a run (scalability-design section 6).
- It reads them with one indexed query.
- It asks `SessionLiveness` once per session.
- It runs the 24-hour cap and the stuck-cut reset as set-based updates, not one query per file.
- At the typical session of 5 files and 15 pages, a run of 200 sessions with 50 ended finishes within 2 minutes.

## 6. Chunks and resume (NFR11.1, NFR11.2)

- Chunk size is configuration, 4,194,304 bytes by default. It is returned in the `announceFile` answer (D-CD16), and the shared chunk helper `contracts/server/routes/chunkBody.ts` reads the body (CN-TQ1). The size in force and the resulting chunk count are stored on the file at announcement, so a later change of the setting does not change that file's keys (R-08).
- A chunk's object key is its index (`c/<offset / chunkSize>`), so a resent chunk at the same offset overwrites the same key and is never stored twice.
- `receivedOffset` reads `receivedBytes` from the store. A chunk object written past `receivedBytes` (lost answer) is overwritten when the chunk is sent again.

## Assumptions & Open Questions

- The typical cut of at most 2 s, the renderer start of about 0.3 s, and the other step times in section 2, are planning figures. They are measured in the timing test of NFR1.2 on the synthetic files listed there. [assumption]
- The memory peaks in section 3 are estimates. The memory test checks them at the limits. If the HEIC case passes 1 GiB, the first step is to decode in libheif's tiles instead of all at once. Q4 is not reopened unless that fails. [assumption]
- The object-store latencies assume the store and the server are in the same region, which Infrastructure Design confirms when hosting is chosen. [assumption]

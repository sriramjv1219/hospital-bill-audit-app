# Performance Requirements — document-intake (U3)

document-intake sits at the start of every family's check. Its work happens before the upload is complete: receiving chunks, checking files and cutting them into one-page parts. So it does not spend the 5-minute first-insight budget (NFR1), which starts when the upload is complete. What it does spend is the family's waiting time while files go up, and the reading step's time when case-processing asks for pages. The targets below keep both small.

All times are measured at the server, at the 95th percentile, and exclude the time to send bytes over the family's network. They hold at the load of `scalability-requirements.md` NFR14.1: 10 sessions uploading at once.

## Sources

- Inception requirements NFR1, NFR2, NFR11 and FR4.4: `inception/requirements-analysis/requirements.md`.
- Time limits and retries, D-CD15 (pages read up to 6 at a time within 4 or 8 minutes) and D-CD16 (4 MiB chunks): `inception/contract-design/contract-summary.md`.
- Workflows W1 to W16 and the renderer section 2a: `construction/document-intake/functional-design/functional-spec.md`. Rules BR2, BR3 and BR9: `rules.md` in that folder.
- Answers Q3 and Q4, and the targets applied directly: `nfr-requirements-questions.md` in this folder.

## Requirements

| ID | Requirement | Verification | Source |
|---|---|---|---|
| NFR1.1 | **Upload calls.** `setBillStage`, `announceFile`, `receivedOffset`, `listFiles`, `checklist`, `setDocumentType`, `removeFile`, `keepFile`, `skipReupload` and the two beta-code calls each answer within 500 ms. Receiving one 4 MiB chunk answers within 500 ms once its last byte has arrived: the bytes are appended to the object store and `receivedBytes` is raised. | Timing test in the test environment, with synthetic files, at the load of scalability NFR14.1. | NFR1; NFR11; applied directly |
| NFR1.2 | **Completing a file.** These targets cover the success path, at the load of scalability NFR14.1. `unlockPdf` has the same targets. <br>• **A typical file** (up to 5 MB and 10 pages): `completeFile` answers within 5 s. The time covers checking the SHA-256 of the stored bytes, a queue wait, the renderer's cut, writing the parts and the completion transaction. <br>• **Any file within the limits** (25,000,000 bytes, 60 pages): within 45 s. That is at most 10 s of queue wait, the renderer's 30 s working limit and the store writes. <br>• **Failure paths:** a file the renderer cannot cut is retried once and refused `FILE_DAMAGED` within 75 s (10 s queue wait, two 30 s limits, then deletion). A queue wait over 10 s answers `STORE_UNAVAILABLE` at once. | Timing test: <br>• synthetic PDFs of 1, 10 and 60 pages, at 1 MB, 5 MB and 25 MB; <br>• synthetic JPEG, PNG, WebP and HEIC photos at 1 MB and 12 MB; <br>• a synthetic file that always breaks the renderer's limit, for the failure path. | NFR1; FR4.4; BR3.7; applied directly; review-01 R-11 |
| NFR1.3 | The SHA-256 at completion is computed while the stored bytes stream through, so a 25,000,000-byte file is never held whole in the web process's memory to hash it. The renderer receives the file as a stream on its standard input. Its parts are streamed to the object store one at a time as they arrive (security NFR7.16). | Memory test: completing a 25 MB file, and receiving a 60-part answer, each raise the web process's memory by less than 64 MB. | NFR1; NFR14; review-01 R-02 |
| NFR1.4 | **Reading calls.** `pagesToProcess` answers within 500 ms for a session of 60 pages. `pageImage` starts to answer within 1 s for a part of up to 25,000,000 bytes, streamed from the object store. `recordReadResults` and `recordBillModelResults` answer within 500 ms. `billModelInputs` answers within 500 ms. | Timing test inside a synthetic job of 60 pages read 6 at a time (D-CD15). | NFR1; NFR2; D-CD15 |
| NFR1.5 | **Release and deletion.** `releaseOriginal` answers within 2 s when no beta hand-over runs, and within 2 s after the hand-over ends when one does (at most 30 s and 3 retries, in the contract's table). Session deletion (`deleteSessionData`) answers within 10 s for a session at the limits (20 files, 60 pages, about 1 GB of bytes), which is the owner time limit in the contract's table. | Timing test of release with and without a synthetic sink; deletion test of a full synthetic session. | NFR1; FR2.3; contract time-limit table |
| NFR1.6 | **Clean-up job.** One run of `document-intake-sweep` finishes within 2 minutes for 200 sessions with records or bytes, 50 of them ended, each of typical size: 5 files, 15 pages and about 40 MB (scalability NFR14.4). A run with many sessions at the limits may take longer. That is allowed, because the job runner never lets two runs overlap and the 24-hour cap is checked on every run. | Timing test of the sweep over that synthetic set; a second test with 20 ended sessions at the limits checks that the next run waits and nothing passes 24 hours. | NFR1; BR9.1; applied directly; review-01 R-11 |
| NFR2.1 | document-intake adds no wait to the reading step beyond NFR1.4. The NFR1 and NFR2 clocks start when case-processing starts the job (C9 `startJob`), which family-ui asks for once every file it sent shows `complete` in `listFiles`. So cutting happens before the clock starts. Pages of a file completed later are read by a job started with `onlyFileId`. A family that adds a document after the report sees the refreshed report within the same NFR1 and NFR2 budgets, counted from that job's start (FR4.11). | Covered by the NFR1 and NFR2 timing tests of case-processing, with this unit built in. The definition of the clock's start is carried to case-processing's design. | NFR2; FR4.11; review-01 R-11 |
| NFR11.1 | A dropped connection never resends a byte the server already holds. After a break, `receivedOffset` gives the exact next offset, and a re-announced file resumes from there (BR3.2, BR3.3). A file that was complete before the break is not sent again; `listFiles` shows it. | Dropped-connection test on a synthetic 20 MB file broken at 12 MB, then a page reload (scenario S8). | NFR11; D-CD3 |
| NFR11.2 | Chunks are 4 MiB (4,194,304 bytes), the last one shorter (D-CD16). The chunk size is given in the `announceFile` answer, so family-ui never hard-codes it, and it can change when hosting is decided. | Route test: the answer carries `chunkSize`; a test with a different configured size passes. | NFR11; D-CD16 |

## Resource limits (starting values)

These are the starting values. NFR Design tunes them, but may not loosen a target above.

| Resource | Starting value | Why |
|---|---|---|
| Renderer time limit per call | 30 s; a breach is retried once, then the file is `FILE_DAMAGED` (BR3.7) | Fits NFR1.2's 45 s success path and 75 s failure path |
| Renderer memory | Set in NFR Design as an operating-system limit (security NFR7.7). The renderer's container form already has a 1 GiB memory limit with swap off | A 60-page, 25 MB PDF, with parts up to the bounds of security NFR7.16, must cut within it |
| Renderer calls at once | At most 2 per server process, as the renderer pool built for test-set-quality allows; at least 4 across the service (scalability NFR14.2) | Bounds each process's memory |
| Renderer queue wait | At most 10 s, as the built renderer pool allows; then `STORE_UNAVAILABLE` | Keeps NFR1.2 and the stuck-cut margin of reliability NFR3.6 |
| Chunks in flight per file | 1 (BR3.2) | Exact offsets; no reordering |
| Files uploading at once per session | No server limit. family-ui sends at most 3 at once [assumption] | Keeps the phone's memory and network steady |

## Assumptions & Open Questions

- The figure of 3 files at once is family-ui's choice and is confirmed in its design. [assumption]
- WebAssembly qpdf and libheif may be slower than the native programs (Q4 A). The timing tests of NFR1.2 measure them on the 60-page, 25 MB synthetic PDF and on 12 MB HEIC photos. If either goes over its target, NFR Design first tries the same steps: more renderer memory, cutting a PDF in page ranges, or decoding HEIC at its stored tile size. Only if those fail does a change of target, or the native programs of Q4 B, come back to the founder. A target is never loosened silently. [assumption]
- The time to hash a 25 MB file in the browser before announcing it is family-ui's concern (functional-spec Assumptions).

# NFR Design Questions — document-intake (U3)

NFR Design turns the unit's requirements (`construction/document-intake/nfr-requirements/`, NFR1.1 to NFR21.1) into patterns and logical components. The requirements, the functional design and the tech-stack decisions (TS-1 to TS-11) already settle most of it. This file asks only what is still a real choice. It also lists the open points carried from the NFR Requirements check (`nfr-requirements/reviews/review-02.md`), and asks first how to handle them, as the project rule requires.

## Already settled (not asked again)

- Records live in a PostgreSQL-compatible store, in their own schema with their own roles, with no backups. Bytes live in a private S3-compatible area, one prefix per session, with no versions, no links and a 2-day lifecycle rule (TS-1, TS-2, Q3 A).
- Chunks are 4 MiB and use the shared chunk helper (TS-3, D-CD16). Files are at most 25,000,000 bytes, with 20 files and 60 pages per session.
- The renderer cuts, unlocks and cleans files with WebAssembly builds of qpdf and libheif inside its own Node program, starts no other program, and answers on standard output (Q4 A, TS-4). The form it runs in (container, child process or launcher socket) is chosen with hosting in Infrastructure Design (NFR7.7).
- No virus scanner (Q5 A). No user-facing words from this unit (NFR13.1).
- The availability target is 99.5% a month for this unit's good-call ratio, with an external probe every 5 minutes (NFR3.1).
- Free tools are preferred. Where only a paid option exists, that is said. The AWS knowledge files in this stage's context are used only for their general pillars (security, reliability, cost), because hosting is not decided. No design here depends on AWS.

## Packages found for the NFR Design gate (TS-4, review-01 R-10)

Checked in the npm registry on 2026-12-20. Both packages carry registry signatures and build provenance.

| Need | Package | Version | What is inside | Licence |
|---|---|---|---|---|
| PDF cut, decrypt, clean | `@neslinesli93/qpdf-wasm` | 0.3.1 (published 2026-11-03) | qpdf 12.2.0, with `--split-pages`, `--decrypt`, `--json-output` and `--update-from-json`. It ships `qpdf.wasm` as its own file. One maintainer. | Wrapper ISC; qpdf Apache-2.0 |
| HEIC and HEIF decode | `libheif-js` (its `wasm` entry) | 1.23.7 (published 2026-12-07) | libheif 1.23.7 with the libde265 1.0.15 HEVC decoder. It ships `libheif.wasm` as its own file, which keeps the LGPL module replaceable. Used by the common `heic-decode` package. | LGPL-3.0 (libheif and libde265) |

The route for removing annotations and checking objects (security NFR7.9) uses qpdf's JSON mode: dump the file as JSON, drop the page's actions and the listed annotation types, apply the change with `--update-from-json`, split the pages, then check each part's JSON for forbidden keys. Inside the JSON, objects held in compressed object streams are already decoded. A short test of this route on a synthetic PDF is still to be run before the design is written. If it fails, the design comes back to you before anything else is chosen.

## Open points from the NFR Requirements check

The requirement files passed their check and are now frozen, so these eight points are settled in this design or carried on. Q1 asks how to handle them. If you choose Q1 A, the six with a single sensible fix are applied as below, and the other two are Q2 and Q4.

- **R-03, parts of a stuck cut.**
  - Each part's object key carries the split-attempt number: `<session>/<file>/a<attempt>/<page>`.
  - A losing commit deletes only its own attempt's keys, and so does the sweep after its reset. A new attempt's parts are never touched.
  - The renderer's one retry keeps its renderer slot, so it never waits in the queue a second time, and it keeps the same attempt number. The longest normal cut then stays at about 80 s (10 s queue wait, 30 s, a 30 s retry, about 10 s of writes). The 2-minute stuck threshold keeps its 40 s margin, and NFR1.2's 75 s failure path holds as written.
  - A new test runs: the sweep resets the file, the family's `completeFile` starts a new attempt, then the old process and the sweep both clean up. The new attempt's parts must survive.
- **R-14, the renderer's answer.** The renderer builds every part, checks the size bounds of NFR7.16, then writes the header with every length and then the parts. The renderer itself does not stream; the web process does, part by part. So the renderer's peak memory includes the whole answer (at most 25 MB in and 100 MB of parts, plus the WebAssembly memory). That peak is inside the memory limit of Q4 and is covered by the memory test. The phrase "each part is written out as soon as it is made" in NFR7.8 becomes "each part is written in page order after all are checked". This change is listed for you at the approval step.
- **R-15, waiting calls.** NFR1.1's 500 ms applies when no cut is under way. A call that must wait for a cut (`removeFile`, or a retried `completeFile`) answers within 5.5 s, as NFR3.11 allows.
- **R-16, which renderer form a host allows.**
  - The container form needs a host where the server may start containers. The launcher-socket form already built for test-set-quality (`renderer/launcher/`) needs a Linux host where it can be installed as a system service, with its own network block and memory limit.
  - A host with neither, such as a serverless host like Vercel, can run the renderer only with your written risk acceptance (NFR7.7).
  - Infrastructure Design records which of the three outcomes the chosen host gives.
  - The wording becomes "no file access except its own read-only program folder".
- **R-17, alerts at low volume.**
  - The error-rate alerts are counted over the whole unit, not per operation, with the same 0.5% and 2% thresholds.
  - A low-volume rule pages on 5 failed calls within 15 minutes when the unit has fewer than 50 calls in that time. Below these volumes the probe is the main signal.
  - Designed `STORE_UNAVAILABLE` answers (a full renderer queue, a bounded wait) still count as failed calls, so the 99.5% target is not loosened. Instead the capacity of Q2 is sized so that they stay rare under the arrival model. They also get their own metric, labelled `busy`.
- **R-18, writes after deletion starts.**
  - Session deletion marks the session's checklist row `deletionStartedAt` under the session lock before it deletes anything.
  - Every write checks that mark: a chunk, a part, a record or a rate count. A chunk checks it before its object is written and again in the transaction that raises `receivedBytes`. If it finds the mark the second time, it deletes its own object and answers `SESSION_INVALID` (contracts BR5.9, CN-6).
  - Deletion waits at most 5 s for writes in flight. If any remain, it answers `STORE_UNAVAILABLE` and session-privacy retries.
  - Rate-count rows also expire on their own one minute after their window ends, so a late count never outlives the next sweep.
  - A new test sends a chunk in flight while `deleteSessionData` runs.
- **R-19, one worst case.** A session at its limits holds about 2.5 GB in at most about 200 objects: 20 originals, their chunks and 60 parts. Deletion time depends on the number of objects, not on bytes, so the deletion test of NFR1.5 uses a session at its limits by object count. The threat table's wording becomes "25 MB per file".
- **R-04 (Q2) and the memory limit (Q4)** are real choices and are asked below.

The items carried from the Functional Design approval (R-03, R-06, R-09, R-16, R-18 and R-19 of that check, and Q2 A of NFR Requirements) change the functional design's shape. They stay for the Functional Design approval and Code Generation, as recorded in `security-requirements.md`, and are not reopened here.

## Q1. How to handle the eight open points from the NFR Requirements check

A. (Recommended) Settle all eight in this design: apply the six single fixes as listed above, and decide R-04 and the memory limit in Q2 and Q4. Every change to a frozen requirement's wording (R-14, R-16, R-19) is listed for you at the approval step. Reason: the two Majors would cost rework in Code Generation if left open, and the six fixes have one sensible answer each.
B. Settle only the two Majors (R-03 and R-04) here, and carry the six Minors to Code Generation as explicit items. Reason: a shorter design now, but six known gaps reach the code stage unsettled.
C. Carry all eight to the approval step, and design around the requirements as written. Reason: no change now, but the race of R-03 and the capacity gap of R-04 would be built in.
X. Other (please specify)

[Answer]: A

## Q2. Renderer capacity for a burst of completions (R-04)

NFR1.2 asks for a typical file (up to 5 MB and 10 pages) to complete within 5 s at the 95th percentile. The arrival model has about 5 completions a minute in the busy hour, with bursts of up to 10 at once. Today's design has 4 renderer slots, at most 2 per server process. Ten completions on 4 slots need 3 rounds of a cut of about 2 s, which is about 6 s plus hashing and writes, so the target is missed. NFR14.1's load test also had 10 sessions each finishing 3 files at once (30 together), which is more than the model's burst.

A. (Recommended) 6 slots: 3 server processes with 2 each. The burst requirement stays at 10, as the arrival model says. A burst then needs 2 rounds: 2 rounds × a typical cut of at most 1.5 s, plus about 1 s for hashing, joining and the commit, is about 4 s. The load test follows the arrival model, and 30 at once moves to the stress test, where `STORE_UNAVAILABLE` and a successful retry are allowed. If the measured typical cut is over 1.5 s, the slots go up to 10 (5 processes) before any target is touched. Reason: it meets the 5 s target at the sized load with the least added memory and hosting, and a planned next step if measurement disagrees.
B. 10 slots: 5 server processes with 2 each, so a burst of 10 clears in one round (about 3 s). Reason: the most headroom, but about two thirds more renderer memory and processes to host from day one, for a burst that is rare.
C. Keep 4 slots, and loosen NFR1.2 to 7 s for a typical file during a burst. Reason: no added hosting, but it loosens an approved target, which needs your explicit acceptance.
X. Other (please specify)

[Answer]: C

## Q2a. What the loosened target covers (follow-up to Q2 C)

With 4 slots, a burst of 10 typical completions needs 3 rounds: 3 × a cut of about 2 s, plus about 1 s for hashing, joining and the commit, is about 7 s. Two things are still open. First, which completions the 7 s covers. Second, the NFR14.1 load test as written puts 30 completions together (10 sessions each finishing 3 files). On 4 slots the last of those would start after about 14 s, past the 10 s queue limit, so some would answer `STORE_UNAVAILABLE`, and those count as failed calls against the 99.5% target.

A. (Recommended) The 5 s target stays for a typical file outside a burst. A typical file completed within a burst of up to 10 completions in 10 s must finish within 7 s. The NFR14.1 load test follows the arrival model: about 5 completions a minute, with bursts of up to 10. Thirty at once moves to the stress test of NFR14.3, where `STORE_UNAVAILABLE` and a successful retry are allowed. If the measured typical cut is over 2 s, the slots go up to 6 (3 processes) rather than loosening the target again. Reason: it is the target you chose, applied only where the arithmetic needs it, and the load test then measures the sized load rather than a burst three times larger.
B. The 7 s target applies to every typical file, at all times, and the load test keeps 30 at once, which is allowed to answer `STORE_UNAVAILABLE` and retry. Reason: one simple figure, but the 99.5% good-call target then absorbs designed busy answers in every load test.
X. Other (please specify)

[Answer]: A

## Q3. Where the qpdf WebAssembly build comes from

`@neslinesli93/qpdf-wasm` 0.3.1 is current (qpdf 12.2.0), signed and built with provenance, but it has one maintainer. Every family's original passes through it.

A. (Recommended) Use the package, pinned to its exact version and integrity hash in the renderer's lockfile, with its provenance checked in the automatic checks. Every update is reviewed like code, including a diff of its build script. Add a second, independent check of each finished part with the existing `pdfjs-dist`: it must show no JavaScript action, no link or launch annotation, no attachment and no form. A part that fails either check makes the file `FILE_DAMAGED`. If the package stops being maintained, we build qpdf 12.2.0 ourselves from its release with the same build script. Reason: no compiler toolchain to keep for one builder, and two different parsers must both pass a part, so a bug in one does not let active content through.
B. Build qpdf to WebAssembly ourselves from the pinned qpdf 12.2.0 release, in a separate pinned build image, and ship our own `qpdf.wasm`. Reason: full control of what runs, but a compiler toolchain (Emscripten and CMake) to pin, update and secure, for one builder.
C. Use the package now and switch to our own build before launch. Reason: fast to start, but the switch is a second change to test under time pressure before launch.
X. Other (please specify)

[Answer]: A

## Q4. Photo size limit and renderer memory

The renderer refuses, before decoding, any image whose pixel count is over a limit, so that a pixel bomb cannot exhaust its memory (NFR7.10). The limit must be at least 50 megapixels. Most phones save photos at about 12 megapixels. Some phones sold in India have a full-resolution mode of 50, 108 or 200 megapixels. Decoding and re-encoding a photo needs about 8 bytes per pixel at peak: the decoded picture and the canvas it is drawn on. Photos are never scaled down (NFR4.1). The built renderer has a 1 GiB memory limit with swap off.

A. (Recommended) Limit 110 megapixels, which covers the 108-megapixel mode (about 0.9 GB peak), and raise the renderer's memory limit to 1.5 GiB. Only a 200-megapixel full-resolution photo is refused, as `FILE_DAMAGED`. A host-wide cap on all renderers together (set in Infrastructure Design) protects the server when several large photos arrive at once. Reason: it accepts every photo mode most families' phones offer, at a moderate memory cost per renderer.
B. Limit 50 megapixels, and keep the 1 GiB limit already built. A photo taken in a 108 or 200-megapixel mode is refused as `FILE_DAMAGED`, and the family takes it again in the normal mode. Reason: no memory change, but some families get a refusal they will not understand.
C. Limit 200 megapixels, with a 2.5 GiB limit per renderer. Reason: no photo mode is refused, but each renderer may need two and a half times today's memory, which the host must hold for 6 slots.
X. Other (please specify)

[Answer]: B

## Assumptions & Open Questions

- The typical cut of at most 1.5 s in Q2 A is a planning figure. It is measured on the synthetic typical files (a 3-page PDF of 1 MB and a 12-megapixel photo) in the timing test of NFR1.2. [assumption]
- Decoding HEVC (HEIC photos) may need a patent licence in some countries. libheif and libde265 are free software, but the licence question for a commercial service is a legal point. It is listed for you and counsel at the approval step, and does not change the design. [assumption]
- The host, the number of server processes and the renderer form are chosen with hosting (OQ2) in Infrastructure Design.
- Interaction mode for this stage: Guide me. Q2 was answered C (against the recommendation), so the follow-up Q2a was asked to settle what the loosened target covers. Q4 was answered B (against the recommendation).
- Because Q2 kept 4 slots, the planning figure for a typical cut is "at most 2 s", not the 1.5 s of Q2 A. [assumption]

## Summary of answers

Answers used for the document-intake NFR design:

- **Q1, the eight open points (A):** all eight are settled in this design.
  - R-03: parts are keyed by split attempt, each side deletes only its own attempt's parts, and the renderer's retry keeps its slot and attempt number.
  - R-14: the renderer builds and checks every part, then writes the header and the parts.
  - R-15: 500 ms applies when no cut is under way, and a waiting call answers within 5.5 s.
  - R-16: the renderer form allowed depends on what the host can do (container, launcher socket, or your written risk acceptance).
  - R-17: alerts are unit-wide, with a low-volume rule; designed busy answers still count, and get their own `busy` metric.
  - R-18: writes are refused once deletion starts, rate counts expire on their own, and there is a test with a chunk in flight.
  - R-19: one worst case, about 2.5 GB in about 200 objects, and the deletion test sized by object count.
  - Wording changes to frozen requirements are listed for you at the approval step.
- **Q2, renderer capacity (C):** 4 slots stay, at most 2 per server process, and the typical-file target is loosened to 7 s during a burst.
- **Q2a, what the 7 s covers (A):**
  - 5 s still applies to a typical file outside a burst.
  - 7 s applies to a typical file completed within a burst of up to 10 completions in 10 s.
  - The NFR14.1 load test follows the arrival model, and 30 at once moves to the stress test.
  - If the measured typical cut is over 2 s, the slots go up to 6 rather than loosening the target again.
- **Q3, the qpdf build (A):**
  - `@neslinesli93/qpdf-wasm` 0.3.1 (qpdf 12.2.0), pinned with its integrity hash, with provenance checked and every update reviewed.
  - Each part also passes a second, independent check with `pdfjs-dist`.
  - If the package stops being maintained, we build qpdf ourselves.
- **Q4, photos (B):** the pixel limit is 50 megapixels, and the renderer's 1 GiB memory limit stays. A photo taken in a 108 or 200-megapixel mode is refused as `FILE_DAMAGED`.
- **Applied directly:** the packages and the JSON route listed above. The route's demonstration on a synthetic PDF is still to be run before the design is written.

## Consolidated Summary Confirmation

Does this all look correct before I generate the artifact?

- Looks correct
- Request changes

[Answer]: Looks correct

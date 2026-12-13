# NFR Design Questions — test-set-quality (U10)

NFR Design turns the unit's requirements (`construction/test-set-quality/nfr-requirements/`, NFR1.1 to NFR21.1) into patterns and logical components. The requirements, the functional design and the tech-stack decisions (TS-1 to TS-11) already settle almost everything. Only the two gaps below are asked.

## Already settled (not asked again)

- The store is a PostgreSQL-compatible database of its own, plus a private S3-compatible file area with the prefixes `bills/`, `quarantine/`, `uploads/` and `exports/`. There are no links. Versioning is off, or limited to 30 days on `bills/` (TS-1, TS-2, NFR7.2, NFR3.3).
- Pages are uploaded in 4 MiB chunks. A page holds at most 25,000,000 bytes, and a bill at most 60 pages. Each page passes a content check (NFR7.7, TS-3).
- Exports are uncompressed tar archives of at most 2 GiB, built in the worker. They are downloaded in 4 MiB parts, with step-up and a 1-hour archive life (NFR7.11, TS-5).
- The promotion race is handled by:
  - one pending record per check;
  - a second read of the basis;
  - `basis-changed`;
  - the `setCheckLive` version check (NFR3.4, NFR7.10).
- Jobs, retries, time limits, alerts and the dashboard are as in NFR3.5 to NFR3.8 and NFR18.1 to NFR18.4. Alerts go to the builder, and the founder gets a weekly summary.
- Free tools are preferred, and where only a paid option exists, that is said. The AWS knowledge files in this stage's context are used only for their general pillars (security, reliability, cost), because hosting is not decided. No design here depends on AWS.

## Open points from the NFR Requirements check (settled here, as chosen)

The founder chose to settle all seven open points in this design. The five that have one sensible answer are applied directly below. The remaining two choices are Q1 (which also settles R-01) and Q2 (part of R-07).

Applied directly as design decisions. Each is listed in the artifacts with its point ID.

- **R-03, a withdrawal during an export build.** An archive moves from `building` to `ready` only through a conditional update, and only while its state is still `building`.
  - Before that update, the worker checks that every bill it named is still in the set.
  - A build that loses the race, or finds a bill gone, deletes its own partial or finished file, sets the state to `withdrawn` and writes a DeletionEvent `archive-withdrawn`.
  - A withdrawal that finds an archive in `building` marks it `withdrawn` and queues the archive's planned file key in FileDeletionPending. That key is fixed when the archive record is created, so it exists before the file does.
  - The hourly sweep deletes any `exports/` file whose archive is not `ready`, or that has no record.
  - A test withdraws a bill during a build.
- **R-07, gaps in the role matrix.** The matrix is completed as follows:
  - **Export role:** inserts AccuracyExport with the fingerprint at the `ready` step, in the same transaction as the move to `ready`.
  - **Job role:** gains update on UploadSession (`abandoned`). It also deletes UploadSession and ExportArchive rows 7 and 30 days after they close.
  - **Health probe:** reads one fixed object, `health/probe`, under a fifth prefix that only the app role can read.
  - **DeletionEvent rows:** never deleted.
  - Who deletes archive files is Q2.
- **R-08, slow links.** An archive still lives 1 hour from when it is built, as approved. A download that cannot finish in that time fails with `NOT_FOUND` and is rebuilt.
  - internal-ui shows the expected download time for the office link, and ops splits large exports.
  - An abandoned `ready` archive stops counting as "in progress" at its `expiresAt`, so it blocks the next export by that account for at most 1 hour.
  - CN-TQ2 tells internal-ui that a second-factor prompt in the middle of a large download is the normal case, since 512 parts take longer than the 10-minute step-up window.
- **R-11, one transaction.** rules-access's built `setCheckLive` already runs in one transaction under the library lock (`units/rules-access/changes/promotion.ts`). The `expectedVersionInForce` comparison of CN-TQ6 is placed inside that same lock, before the change is approved. The built code also refuses a promotion record ID that was already used, which confirms the reliability assumption on duplicate calls.
- **R-12, rate limit on the health route.** rules-access's own `/health` is built with no rate limit. So the test-set health route computes its answer at most once every 30 seconds per process and serves the cached `ok` or `degraded` in between. However many requests arrive, the store sees at most one query and one object read per process every 30 seconds. The host's own request limiting is added in front when the chosen host offers it.
- **R-13, export polls and the access-log count.** The export state route (`GET /internal/api/exports/{exportId}`) is checked with `checkAccess`. It writes no entry, needs the building account, and answers only the state, size, part count and fingerprint, with no bill content. Every other read writes an entry, as BR11.1 requires. That covers list, detail, labels, differences, the dashboard and the coverage report. The estimate is redone with these reads included and stays under 50,000 entries a year (`scalability-design.md`).

Applied directly as design decisions (one sensible resolution each, listed in the artifacts):

- **Upload chunks.** Each chunk is stored as its own object under `uploads/<uploadId>/<n>`. Completing a page streams the chunks in order into one object under `bills/`. The fingerprint and the content check are computed during that stream, and the chunks are then deleted. The store's own multipart upload is not used, because its minimum part size (5 MiB) is larger than our 4 MiB chunks.
- **Export build.** A one-minute job in the worker claims one archive in `building` and starts its build as a separate background task, one at a time. That keeps a 15-minute build from holding up the family jobs, which never wait more than one 60-second tick. The build streams pages and labels into the tar file and writes it to `exports/` as a single streamed upload, so memory stays flat.
- **Export parts.** Each part is a byte range of up to 4 MiB of the stored archive, read from `exports/` with a ranged read and sent with `no-store`.
- **Encryption.** The database and the file area use the provider's encryption at rest, with TLS 1.2 or later on every connection (NFR7.1). This unit adds no encryption of its own, because the provider's encryption covers each object, and an archive lives at most 1 hour.
- **Connection pools.** Each role has its own small pool:
  - app role: up to 5 connections per web process;
  - job role: up to 2 in the worker;
  - export role: 1 in the worker.

  Each connection has a 5-second connect limit, because staff traffic is at most 5 people at once.
- **Retries.** Store and file-area calls follow the contract table: 5 s per call, and up to 3 retries at 100, 200 and 400 ms with jitter. These calls do not retry: `setCheckLive`, `groupedRatings`, and file deletion, which the hourly retry handles instead.
- **Security headers.** Every test-set response carries:
  - `Cache-Control: no-store`
  - `X-Content-Type-Options: nosniff`
  - `Strict-Transport-Security`
  - `frame-ancestors 'none'`

  File responses also carry `Content-Security-Policy: sandbox` and a generated `inline` file name, as in NFR7.7.
- **Time source.** The server clock decides every expiry and every deadline (7 days, 24 hours, 1 hour, 10 minutes). The browser's clock is never used.

## Q1. How staff see PDF pages and beta originals

Every file this unit serves goes out with `Content-Security-Policy: sandbox`, so that a hostile file cannot run code (NFR7.7). Browsers' built-in PDF viewers often refuse to work under that header. Then a PDF page, or a PDF beta original in the quarantine view, would not display at all. The requirements also say beta originals are "never parsed by this unit". That was written about the content check, but it shapes this choice too (open point R-01). `pdfjs-dist` and `@napi-rs/canvas` are already in the project.

A. (Recommended) Render every PDF on the server, page by page, as PNG, in a separate child process. That process holds no store credentials and no network access, and has limits of 512 MB memory and 20 seconds per page. The browser only ever gets PNG or JPEG, so the sandbox header stays and no browser PDF viewer is involved. This covers redacted PDF pages and PDF beta originals in the quarantine view. A beta original is parsed only by that sandboxed renderer, never by the app itself, and this is listed for the founder at the approval step. Reason: one path works the same in every browser, and a hostile PDF is opened away from the app's credentials and data.
B. Serve PDFs as they are, under the sandbox header. Add rendering only if the end-to-end test shows a browser refusing them. Reason: nothing extra to build now, but the outcome depends on the browser, and a refusal found later turns into urgent work.
C. Drop the sandbox header for PDF responses only, and keep all the other headers. Reason: the browser viewer works, but a PDF with active content would open with fewer protections, which is the risk the header exists to stop.
X. Other (please specify)

[Answer]: A

## Q2. Who deletes export archive files

A withdrawal must delete the archives that name the bill "in the same request" (NFR8.3). An archive is also deleted after its last part (NFR8.5). Both happen in the web app. Today the web app's file credential can read `exports/` but not delete there, and only the worker's export credential can write there (open point R-07).

A. (Recommended) Give the web file credential the right to delete under `exports/`, but not to write or list there. Reason: it keeps both approved promises as written (deleted in the same request, and after the last part). The web app can already delete under `bills/` and `quarantine/`, which hold the same pages, so this adds no new reach.
B. Keep the web credential read-only on `exports/`. The web app marks the archive closed and queues its file, and the worker deletes it within a minute through a one-minute job. Reason: narrower web rights, but "in the same request" becomes "within about a minute". The archive is refused from the moment it is marked, so nothing can be downloaded in between.
X. Other (please specify)

[Answer]: A

## Assumptions & Open Questions

- The host's request limiting, the alerting service and the exact store products are named in Infrastructure Design (OQ2).
- The `health/` prefix and the child-process renderer (Q1 A) are additions to the requirements' prefix list and matrix. They are listed for the founder at the approval step.
- Q1 was skipped once and then asked again, and answered A.

## Summary of answers

Answers used for the test-set-quality NFR design:

- Open points from the NFR Requirements check: all seven are settled in this design (founder's choice). R-03, R-08, R-11, R-12 and R-13, and the rest of R-07, are applied as listed above.
- Q1, PDF display: every PDF page, including PDF beta originals, is rendered to PNG on the server in a separate child process. That process has no store credentials and no network, and is limited to 512 MB and 20 seconds a page. Browsers only get PNG or JPEG, and the sandbox header stays (A).
- Q2, deleting archive files: the web file credential may delete under `exports/`, without write or list, so archives are deleted in the same request on withdrawal and after the last part (A).
- Applied directly: the points listed under "Applied directly as design decisions" above.

## Consolidated Summary Confirmation

Does this all look correct before I generate the artifact?

- Looks correct
- Request changes

[Answer]: Looks correct

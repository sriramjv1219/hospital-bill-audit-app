# Security Design — test-set-quality (U10)

This document turns the unit's security and privacy requirements (NFR7.1 to NFR19.1) into concrete patterns:

- the store's separation and its complete role matrix;
- the authorization and access-log path, including which calls are entry-free;
- how files are checked on the way in;
- how files are shown, through a sandboxed renderer;
- the export's protections, including the build race;
- deletion;
- promotion integrity;
- the health route.

It also settles every open point from the NFR Requirements check: R-01, R-03, R-07, R-08, R-11, R-12 and R-13.

## Sources

- Requirements: `construction/test-set-quality/nfr-requirements/security-requirements.md`. Also NFR3.3, NFR3.4, NFR3.6 and NFR3.10 in `reliability-requirements.md`, and NFR14.6 in `scalability-requirements.md`.
- Open points R-01 to R-13 from the NFR Requirements check: `construction/test-set-quality/nfr-requirements/reviews/review-03.md`.
- Workflows W1 to W12, the error table and the export format: `construction/test-set-quality/functional-design/functional-spec.md`.
- Interfaces C2, C6 and C13, change notes CN-13 to CN-16, D-CD8 and D-CD16: `inception/contract-design/contract-summary.md`.
- Built code checked for R-11 and R-12: `units/rules-access/changes/promotion.ts` (`setCheckLive` under `withLibraryLock`, refuses a used record ID); `units/rules-access/routes/handlers.ts` (the public health route has `rateLimit: "none"`).
- Tools already chosen: TS-1 to TS-11 in `tech-stack-decisions.md` in the requirements folder.
- Answers: Q1 A and Q2 A, the open-point choice, and the decisions applied directly, all in `nfr-design-questions.md` in this folder.

## 1. Store separation and the complete role matrix (NFR7.2, NFR7.8, R-07, Q2 A)

The unit has its own logical PostgreSQL-compatible database and its own private S3-compatible file area. File keys follow fixed patterns, so every right can be scoped by prefix:

| Prefix | Keys | Held for |
|---|---|---|
| `bills/` | `bills/<testBillId>/page-NN.<pdf\|png>`; derived pictures `bills/<testBillId>/render/page-NN.png` | Life of the bill |
| `quarantine/` | `quarantine/<testBillId>/original.<pdf\|png\|jpg>`; derived pictures `quarantine/<testBillId>/render/page-NNN.png`; the beta sink's temporary object `quarantine/tmp/<uuid>` | At most 7 days and 1 hour; a temporary object at most 2 hours |
| `uploads/` | `uploads/<uploadId>/<chunkNumber>` | Until the page completes, or 24 hours |
| `exports/` | `exports/<exportId>/<generation>.tar`, one key per build attempt, derived from the ExportArchive row (section 6) | At most 1 hour, swept within 2 |
| `health/` | `health/probe` (one fixed object, a few bytes, no data), created once by the environment provisioning step; no runtime role writes it | Permanent |

The matrix below is the full list of rights. It replaces the requirements' matrix, which had gaps (R-07). Every right not listed is refused.

| Holder (process) | Database rights | File-area rights | Used for |
|---|---|---|---|
| App role and web file credential (web app) | Read and write the test-set tables, with no schema rights. Insert-only on PromotionRecord (plus its one status update), AccuracyExport, DeletionEvent and FileDeletionPending. Insert and update on UploadSession. Insert on ExportArchive and ExportArchiveBill, and update of the archive's state to `withdrawn`, `downloaded` or `deleted`, and of `partsServed`. Insert and update on BetaHandoverKey. | `bills/`: read, write, delete. `quarantine/`: read, write, delete. `uploads/`: read, write, delete. `exports/`: read and delete, with no write or list (Q2 A). `health/`: read. | Every staff route, the beta sink, withdrawal, the identifier check and the health route |
| Job role and worker file credential (worker) | Read TestBill, BillFile, ContributorConsent, WithdrawalRecord, PromotionRecord, UploadSession, ExportArchive and FileDeletionPending. Delete expired quarantine bills and consents. Delete FileDeletionPending rows once their file is gone. Delete UploadSession rows 7 days after they close, and ExportArchive rows (with their ExportArchiveBill rows) 30 days after they close. Delete BetaHandoverKey rows older than 10 minutes. Insert DeletionEvent and FileDeletionPending. Update `completedAt` and `cachesClearedAt` on WithdrawalRecord. Update UploadSession state to `abandoned`. Update ExportArchive state to `expired` or `deleted`. Settle PromotionRecord status. No read of labels, reconciliations or page bytes. | List and delete under `bills/`, `quarantine/`, `uploads/` and `exports/`. No read and no write. | The three hourly jobs |
| Export role and export file credential (worker) | Read in-set bills, their reconciled labels, BillFile references and ExportArchiveBill. Update ExportArchive claim fields (`generation`, `claimedAt`, `lastProgressAt`), and its state from `building` to `ready` or `withdrawn`, only by the generation-checked updates of section 6. Insert AccuracyExport in the same transaction as `ready`. Insert DeletionEvent (`archive-withdrawn`). No delete. | `bills/`: read. `exports/`: write and delete, used only on the key of its own claimed generation. | Building an export archive |
| Render role and render file credential (worker) | Read BillFile (kind, format, key, page count). Update BillFile `pagesRendered` and `renderClaimedAt`. Nothing else. | `bills/` and `quarantine/`: read. `bills/*/render/` and `quarantine/*/render/`: write and delete. No list. Delete is needed so the job can remove a picture it wrote after the bill was deleted (section 5); it reaches only derived pictures, never a page or an original. | Rendering PDF pages to PNG (section 5) |
| Migration role (deployment-pipeline step only) | Schema changes | None | Migrations before a release starts |

- **DeletionEvent rows are never deleted.** No role holds a delete on them.
- **Each credential is its own secret** in the platform's secret store. Each process loads only the rows above that name it.
- **The renderer child process (section 5) holds no credential at all.** It is fed bytes by its parent.
- **Three credentials share the worker process.** The job, export and render credentials are separate secrets, but they live in one worker process. So the separation between them is by credential and by code, not by process: each credential's store client is built only inside its own module (the sweep jobs, the export builder, the render job), and an ESLint import rule refuses any other import of those clients. A code flaw in the worker could still reach all three. Splitting them into processes is left to Infrastructure Design, if the host makes it cheap.
- **Store-permission tests** run in the automatic checks against the throwaway PostgreSQL and S3-compatible containers (TS-11). There is one test per row: each listed right succeeds, and a sample of unlisted ones is refused. The sample includes the web credential writing under `exports/`, the job credential reading a page, the render credential deleting a page or an original (outside `*/render/`), and any role deleting a DeletionEvent.

## 2. Authorization and the access log (NFR7.3, NFR7.4, R-13)

- **Every staff route** calls rules-access `authorize` with the role, action and target of BR11.2. The access-log entry is written before any content is read for the answer. If it cannot be written, the route answers `STORE_UNAVAILABLE` and does nothing (BR11.1).
- **Step-up** (second factor within 10 minutes) is passed to `authorize` as `stepUp: { staffSessionId }` (CN-TQ5). It applies to:
  - building an export;
  - export part 1;
  - recording or withdrawing the residency decision.

  A promotion uses rules-access's own step-up check in `setCheckLive`. Until CN-TQ5 is built, these routes refuse with `STEP_UP_REQUIRED`.
- **Entry-free checks** use `checkAccess({ staffId, staffSessionId, role, stepUp })`. It makes the same checks and writes no entry. It is used in exactly two places:
  - export parts 2 onwards, which need step-up and the building account;
  - the export state route, which needs the building account only and answers state, size, part count and fingerprint, never bill content (R-13).

  An ESLint import rule allows `checkAccess` only in the export module.
- **Every other read writes an entry**, as BR11.1 requires: lists, details, labelling data, labels, differences, the dashboard, the coverage report and a promotion record. Opening a page writes one entry per page. The volume, with these reads included, is in `scalability-design.md` section 3.
- **No access at all:** the support role can open nothing. The beta sink is an in-process call from document-intake and has no route. The health route takes no identity (section 9).

## 3. Input validation, Origin and limits (NFR7.5)

- **Strict schemas:** every route body and query is a zod strict schema (TS-7). Unknown fields are refused with `UNLISTED_FIELD`, and an unknown schema version with `SCHEMA_VERSION_UNKNOWN`. The C5 result file is read in this order: its version, then its strict schema, then the bill checks (BR7.1). A failure names the failing path only.
- **Origin check:** every state-changing route checks `Origin` against our own site (D-CD8), through rules-access's internal boundary (TS-8).
- **Body size:** the limit is read from the route's declaration before the body is read. It is 64 KiB by default, and 4 MiB for an upload chunk, a label submission and a result file. A `Content-Length` over the limit is refused at once. A body that streams past the limit is cut off and refused.
- **Rate limit:** 120 calls a minute per staff session, from rules-access's boundary (CN-15). The upload and export clients in internal-ui pace themselves to at most 100 calls a minute, which leaves room for the screen's own reads.

## 4. Files coming in: content checks (NFR7.7, R-01)

There are two checks, by file kind. Both work on content, never on the file name or the declared type.

| | (a) Redacted pages uploaded by ops (W1, W3 step 4) | (b) Beta originals from the sink (W3 step 3) |
|---|---|---|
| Accepted | PNG (signature `89 50 4E 47 0D 0A 1A 0A`); or PDF (`%PDF-`) with exactly one page, no encryption, no embedded files and no JavaScript or launch action | PDF (`%PDF-`) of any page count; PNG (its signature); JPEG (`FF D8 FF`) |
| How | Signature first. For a PDF, `pdfjs-dist` then opens it inside the renderer child process (section 5) and reports page count, encryption, embedded files and actions | Signature only. The app process never parses it |
| Limits | 25,000,000 bytes; one page each; at most 60 pages per bill | Document-intake's family limits (FR4.2, FR4.4), checked again here: 25,000,000 bytes, at most 60 pages for a PDF |
| Refused | `VALIDATION_FAILED`; the chunks are deleted at once (NFR8.6) | `VALIDATION_FAILED`; document-intake deletes the original and alerts (C6, R-03) |

This corrects the wording of TS-4 in the frozen requirements. TS-4 describes one check, but there are two, and a beta original is never held to the one-page rule.

**How an upload is completed.** The chunks under `uploads/<uploadId>/` are streamed in order into one object under `bills/`. The SHA-256 fingerprint and the signature check are computed during that stream. For a PDF, the one-page check then runs in the renderer, and the same renderer call returns the page's picture, which is written to `bills/<id>/render/page-NN.png`. The object becomes a BillFile only after the check passes. A failed check deletes the new object, its picture and the chunks. A failed BillFile insert (for example because the bill was withdrawn meanwhile) deletes the object and its picture in the same request. A crash between the stream and the insert leaves an object with no row, which the orphan sweep removes (section 7). The store's own multipart upload is not used, because its minimum part size (5 MiB) is larger than our 4 MiB chunks.

## 5. Showing files: the sandboxed renderer (NFR7.7, Q1 A, R-01)

Every PDF is shown to staff as PNG pictures rendered on the server. Browsers receive only PNG or JPEG. So `Content-Security-Policy: sandbox` stays on every file response, and no browser PDF viewer is ever involved.

- **Where it runs.** The renderer is a separate Node child process, started for one file at a time and killed when that file is done. Its parent starts it with:
  - an empty environment: no store credentials, no secrets and no addresses;
  - Node's permission model (`--permission`): read only its own code and dependencies, no file writes and no child processes. Native add-ons are allowed with `--allow-addons`, which is one switch for all add-ons. A dependency test checks that `@napi-rs/canvas` is the only native module in the renderer's dependency tree;
  - `--max-old-space-size=512`, which limits the JavaScript heap only. Canvas buffers and other native memory sit outside it, so the real limit is an operating-system limit on the process (a cgroup memory limit or an address-space limit through `prlimit`) of 1 GiB;
  - a wall-clock limit of 20 seconds a page, after which it is killed.

  It receives the PDF bytes on standard input and returns PNG bytes, or a page count with flags, on standard output. It cannot reach the stores, because it holds nothing to reach them with.
- **What the sandbox does not do.** Node's permission model is a guard rail, not a hard sandbox. It does not restrict the network, and a flaw in native code (the canvas add-on) can bypass it. The child runs as the same operating-system user as its parent. So the residual risk is this: an attacker who exploits a flaw in `pdfjs-dist` or the canvas add-on through a crafted PDF sees the one document being rendered, which for a beta original is the family's unredacted bill, and can send it out unless outbound network is blocked for the child. It cannot reach other bills or the stores. Two host controls are therefore **conditions of Infrastructure Design**, not assumptions: outbound network blocked for the renderer process, and the operating-system memory limit above. If the chosen host cannot give both, the founder decides at that stage whether to accept this risk in writing, or to choose another host.
- **pdf.js hardening.** `pdfjs-dist` is pinned to an exact version and updated within 7 days of a security release. It is called with `isEvalSupported: false`, `enableXfa: false`, `disableFontFace: true` and `useSystemFonts: false`, and without the scripting sandbox, so no PDF JavaScript runs. Annotations and forms are not rendered.
- **How many run at once.** The worker runs at most 2 children at a time. Each web process runs at most 2 children at a time for upload checks and on-demand pages, and further requests wait in a queue of at most 10. A request that waits more than 10 seconds answers `STORE_UNAVAILABLE`, and internal-ui offers to try again.
- **What it renders.** It renders redacted PDF pages, and each page of a PDF beta original. PNG and JPEG are served as stored. Pages are rendered at 150 dots per inch, which is enough to read printed bill text. The image is capped at 4,000 pixels on its longer side.
- **When it renders.**
  - **Redacted PDF pages** are rendered at upload completion, in the same renderer call as the one-page check (section 4). Their picture exists before the page can be opened.
  - **PDF beta originals** are rendered by the one-minute render job. It claims one original that is not fully rendered (`pagesRendered` below the page count, and no claim younger than 10 minutes), sets `renderClaimedAt`, and starts a background task in the worker, then returns. The task renders the pages in order, writes `quarantine/<id>/render/page-NNN.png` for each, and raises `pagesRendered` and refreshes `renderClaimedAt` after each one. A page takes at most 20 seconds, so a claim not refreshed for 10 minutes belongs to a dead task, and only then can another run claim the original. Two tasks rendering the same page would write the same bytes, so an overlap does no harm. After each write it re-reads the BillFile row. If the row is gone (the original was deleted meanwhile), it deletes the picture it just wrote and stops. The orphan sweep (section 7) removes anything left by a crash.
  - **On demand.** Opening an original's page whose picture does not exist yet renders it in the web app and stores the result at the same key, so the next opening is fast. The picture is the same bytes the job would write, so a later write by the job changes nothing. `performance-design.md` section 2 has the timing.
- **What it means for the requirements.** NFR7.7(b) says beta originals are "never parsed by this unit". With Q1 A, an original is opened only by this renderer child, to make pictures, and never by the app or worker process itself. The renderer is isolated by the controls above, with the residual risk stated above. This change and that risk are listed for the founder at the approval step.
- **Deleting the pictures.** Every rendered picture sits under the same bill's prefix as its source, so every deletion covers it. That includes withdrawal, an identifier found, redaction (originals) and the sweep (section 7). The pictures under `bills/` are in the recovery point like their source. Those under `quarantine/` never are.
- **Serving headers, on every file response:**
  - `Content-Type` fixed by the stored format: `image/png` or `image/jpeg`;
  - `X-Content-Type-Options: nosniff`;
  - `Content-Security-Policy: sandbox`;
  - `Cache-Control: no-store`;
  - `Content-Disposition: inline; filename="page-NN.png"`, a generated name. The uploaded file name is never sent.

  Originals are served only through the quarantine view, to ops. Each page writes an access-log entry.

## 6. Exports (NFR7.11, NFR8.5, R-03, R-08)

**Starting a build.** The route `POST /internal/api/exports` takes ops with step-up, and only reconciled, in-set real bills, with a residency decision in force. It:

1. refuses `EXPORT_TOO_LARGE`, naming the size, if the selection's stored size plus a margin for tar headers and labels is over 2 GiB;
2. refuses a second export by the same account while one is `building`, or `ready` and not past its `expiresAt` (NFR14.5, R-08);
3. writes one access-log entry per bill;
4. inserts, in one transaction, the ExportArchive row in state `building` with `generation = 0`, and one ExportArchiveBill row per selected bill, so the selection is stored from the start; and answers the export ID.

**Claiming a build.** The one-minute export-claim job takes one archive and raises its generation, in one statement:

```text
UPDATE ExportArchive SET generation = generation + 1, claimedAt = now(), lastProgressAt = now()
 WHERE exportId = (SELECT exportId FROM ExportArchive
                    WHERE state = 'building'
                      AND (claimedAt IS NULL OR lastProgressAt < now() - interval '30 minutes')
                    ORDER BY createdAt LIMIT 1 FOR UPDATE SKIP LOCKED)
RETURNING exportId, generation
```

A build in progress refreshes `lastProgressAt` at least once a minute, so the next tick skips it. Only a build with no progress for 30 minutes is taken over, and the takeover gets a new generation.

**Building** happens in the worker, as a background task under the export role (`performance-design.md` section 3). The build reads its bills from ExportArchiveBill and streams the archive to the key of its own generation, `exports/<exportId>/<generation>.tar`, computing SHA-256 as it goes. So a builder that was taken over, but is still alive, never writes over the new builder's bytes. It then finishes in one transaction:

```text
BEGIN
  SELECT state, generation FROM ExportArchive WHERE exportId = $1 FOR UPDATE
    -- not 'building', or generation <> mine: lost; roll back
  check every bill in ExportArchiveBill for $1 is still in-set and not withdrawn
    -- any bill out: roll back and withdraw (below)
  UPDATE ExportArchive SET state = 'ready', readyGeneration = $myGeneration,
         size, partCount, builtAt, expiresAt = builtAt + 1h
   WHERE exportId = $1 AND state = 'building' AND generation = $myGeneration
  INSERT AccuracyExport (exportId, bill IDs, sha256)
COMMIT
```

**The build race (R-03).** A withdrawal takes the same row lock. In its own transaction it first locks every ExportArchive named by the bill in ExportArchiveBill (`SELECT … FOR UPDATE`, in exportId order), then changes the bill, then marks those archives `withdrawn` and queues their keys (section 7). Both sides lock the archive row before reading or changing the bills, so they run one after the other:

- **The build locks first.** The withdrawal waits. The bill is still in the set, so the archive becomes `ready`. The withdrawal then gets the lock, finds the archive `ready`, marks it `withdrawn` and deletes its file. A `ready` archive is never downloadable after a withdrawal commits.
- **The withdrawal locks first.** The build waits. Under READ COMMITTED a `FOR UPDATE` read returns the committed row, so the build sees `withdrawn` and loses.
- **An archive created while the withdrawal runs.** The withdrawal cannot see it, but the build's final check reads the bills after taking the lock, sees the bill withdrawn, and does not reach `ready`.

A build that loses deletes only its own generation's key. When it lost because a bill was withdrawn, it also sets the state to `withdrawn` (if still `building` with its generation) and inserts a DeletionEvent `archive-withdrawn`. Concurrency tests run against the real PostgreSQL container and inject the withdrawal at each point: before the claim, during the stream, between the lock and the check, and between the check and the update. Each ends with no downloadable `ready` archive, no AccuracyExport row for it, and no file after the next sweep. A second test runs two claim ticks during one build and finds one generation.

**The export sweep.** The hourly sweep lists `exports/` and deletes an object `exports/<exportId>/<g>.tar` when:

- it has no ExportArchive row;
- its row is `withdrawn`, `expired`, `deleted` or `downloaded`;
- its row is `ready` and `g` is not `readyGeneration`;
- its row is `building` and `g` is below the current `generation`.

An object of the current generation of a `building` row is never deleted. That is the object between the end of its stream and its `ready` commit.

**Downloading:**

- **Part 1** needs a fresh second factor and writes one access-log entry (action download, target type export).
- **Parts 2 onwards** use `checkAccess`: ops, the building account, and step-up within 10 minutes.
- **Each part** is a ranged read of up to 4 MiB from `exports/<exportId>/<readyGeneration>.tar`, sent with `no-store`. Parts may be fetched in any order, and any part may be fetched again.
- **When the download is complete.** `partsServed` records each part number served at least once (a bit set over 1 to `partCount`). When the last missing part number is served, the state becomes `downloaded` and the web app deletes the file at once (Q2 A). Until then, every part, including one already served, can be fetched again within `expiresAt`. A response for the final missing part that is lost on the way cannot be fetched again: the archive must be rebuilt. This follows from deleting at once, and internal-ui checks the archive's SHA-256 before it reports the download as done.
- **When a part is refused** (`NOT_FOUND`): after `expiresAt`, once the state is `downloaded`, or once the state is `withdrawn`.
- **When step-up lapses**, internal-ui asks for the second factor again and continues from the next part. A 2 GiB archive has 512 parts and takes longer than 10 minutes, so this prompt is normal for a large export (CN-TQ2 note, R-08).
- **A slow link (R-08).** A download that cannot finish within the archive's 1-hour life fails and must be rebuilt. internal-ui shows the expected download time on the office link before the build, so ops can split a large selection. An abandoned `ready` archive stops counting as "in progress" at its `expiresAt`.

## 7. Withdrawal and deletion (NFR8.2 to NFR8.6, NFR3.6)

All deletions follow one pattern:

1. Close or delete the records in one transaction.
2. In that same transaction, add every file key to FileDeletionPending.
3. Delete the files in the same request or job run.
4. Leave any failure to the hourly retry.

| Trigger | Records (one transaction) | Files queued and deleted |
|---|---|---|
| Withdrawal (W7) | First, every ExportArchive named by the bill in ExportArchiveBill is locked (section 6). Then bill content, labels, reconciliation and links are removed and the bill is set to withdrawn. Those archives are set to `withdrawn` (any state but closed). Every open UploadSession of the bill is set to `withdrawn`. | Pages and their pictures, the original and its pictures, each locked archive's keys for generations 1 to its current `generation` (the keys are known from the row, so no list right is needed, and deleting a key that does not exist succeeds), those uploads' chunks. Deleted by the web app in the request (Q2 A). |
| Identifier found (W4) | Bill and its pages removed; DeletionEvent `identifier-found` | Pages and their pictures |
| Redaction saved (W3 step 4) | Original BillFile rows removed | The original and its pictures |
| Quarantine expired (sweep) | Bill and consent removed; DeletionEvent `quarantine-expired` | The original and its pictures |
| Archive expired or downloaded | State `expired` or `deleted`; DeletionEvent `archive-expired` | The archive |
| Upload abandoned (24 hours) | State `abandoned`; DeletionEvent `upload-abandoned` | The chunks |

**The orphan sweep (files with no record).** A file can outlive its record in four ways: a render finishing after its bill was deleted, an on-demand picture stored during a withdrawal, a crash between an upload's stream and its BillFile insert, and a crash of the beta sink after its temporary object was written. Row-driven deletion cannot find these, so the hourly sweep also lists `bills/`, `quarantine/` and `uploads/` (as it does `exports/`, section 6). It deletes every object older than 1 hour whose record is missing or closed:

| Key | Deleted when |
|---|---|
| `bills/<id>/page-NN.*` | No BillFile row for that page, or the bill is withdrawn or deleted |
| `bills/<id>/render/page-NN.png` | No BillFile row for that page |
| `quarantine/<id>/original.*` and `quarantine/<id>/render/*` | No BillFile row for the original |
| `quarantine/tmp/<uuid>` | Always (a sink call finishes within 30 s) |
| `uploads/<uploadId>/<n>` | No UploadSession row, or the session is not open |

The 1-hour grace period is far longer than a render (20 s a page), an upload completion (5 s) or a sink call (30 s), so the sweep never removes a file still being written. So a deleted bill's files are gone within about 2 hours, whatever crashed. Tests cover a withdrawal during a render, a withdrawal during an upload completion, and a crash of the sink after its temporary write, each followed by a sweep.

A withdrawal's `completedAt` is set only when its FileDeletionPending rows are all gone and caches are cleared. The targets are 99% within 2 hours and all within 24, with a page at 24 hours (`observability-design.md`).

## 8. Promotion integrity (NFR7.10, NFR16.1, R-11)

- **One pending record per check** is held by a partial unique index (`UNIQUE (checkId) WHERE status = 'pending'`). A second insert fails and is answered `LIBRARY_BUSY`.
- **The record is insert-only** apart from its status. The app role's update right covers only `status`, `failedReason` and `settledAt`, through a column-level grant, and a trigger refuses an update from any status other than `pending`.
- **The second basis read and `basis-changed`** are in `reliability-design.md` section 2.
- **One transaction in rules-access (R-11).** rules-access's built `setCheckLive` already does all its work in one transaction under the library lock (`withLibraryLock`). Inside that lock it checks that the promotion record ID was never used, approves the promotion change and publishes the version. CN-TQ6 places the `expectedVersionInForce` comparison inside the same lock, before the change is proposed. The read and the write of the version therefore cannot be separated by another approval. So the claim of no window holds for the built code, and a code test in rules-access proves it: an approval waiting on the lock, then the promotion refused `LIBRARY_CHANGED`. The built code also refuses a record ID already used, which settles the reliability assumption on duplicate calls.
- **Only `promote` calls `setCheckLive`.** An ESLint import rule allows the rules-access promotion facade only from this unit's promotion module (TS-9 of rules-access).

## 9. The health route (NFR7.14, R-12)

`GET /internal/api/test-set/health` takes no session and answers only `{ "status": "ok" }` or `{ "status": "degraded" }`. It is not passed through `authorize` and writes no access-log entry.

- **What it checks.** One read-only query (`SELECT 1` on the test-set database under the app role) and one read of `health/probe`, each with a 1-second limit.
- **Caching (R-12).** rules-access's own health route is built with no rate limit, so this route does not rely on one. It computes its answer at most once every 30 seconds per process. In between, it serves the last answer from memory. However many requests arrive, the store therefore sees at most one query and one object read per process every 30 seconds.
- **The host's limiting.** Where the chosen host offers request limiting, it is set in front of the route, in Infrastructure Design.
- **The probe's view.** The monitoring probe calls once a minute, so it always sees a result at most 30 seconds old (`observability-design.md`).

## 10. Secrets, transport, headers and caching (NFR7.1, NFR7.8, NFR7.9, NFR21.1)

- **Encryption at rest** is the provider's, on the database and the file area. TLS 1.2 or later is required on every connection, and the clients are set to refuse plain text: `sslmode=verify-full` for `pg`, and HTTPS endpoints only for the S3 client. This unit adds no encryption of its own. The provider encrypts each object, and the most sensitive aggregate, an archive, lives at most 1 hour.
- **Credentials** are read from environment variables filled from the platform's secret store, one per matrix row. Start-up refuses to run if a credential that the process does not need is present. Migrations run in a deployment-pipeline step with the migration role. The builder's machine and the automatic checks hold credentials only for stores with synthetic data.
- **Headers on every test-set response:**
  - `Cache-Control: no-store`
  - `X-Content-Type-Options: nosniff`
  - `Strict-Transport-Security: max-age=31536000`
  - `Content-Security-Policy: frame-ancestors 'none'`

  File responses use `Content-Security-Policy: sandbox` instead, as in section 5. Every route is dynamic: none is static, prerendered or prefetched. Withdrawal clears per-request caches only, since there are no shared ones, and records `cachesClearedAt`.
- **Usage reporting is off:** `NEXT_TELEMETRY_DISABLED=1`, and the store clients send no usage data.

## 11. No content in logs (NFR7.6, NFR18.4)

Log lines and metrics go only through the contracts allow-list logger. The unit registers its event names and allowed fields:

- IDs of test bills, runs, exports and uploads;
- codes, states and counts.

It registers no staff ID, session ID, reference code, file name or content. Errors carry the code and, for a schema failure, the failing path only. A log-scan test runs every scenario with synthetic canary strings, and finds none of them.

## 12. Threat coverage

| Threat | Where | Controls in this design |
|---|---|---|
| Spoofing | Internal routes; the sink | Staff sign-in, second factor and step-up through `authorize` (section 2); Origin check (section 3); the sink has no route |
| Tampering | Labels, promotions, result files, archives | Strict schemas (section 3); insert-only records, a column grant and a trigger, and one pending promotion (section 8); version check inside the lock (section 8); archive fingerprint recorded at `ready` (section 6) |
| Repudiation | Page views, reads, exports, promotions, withdrawals | An access-log entry before content on every read and at export build and download start (section 2); DeletionEvent rows never deleted (section 1) |
| Information disclosure | Pages, originals, archives, reference codes | Private area with no links or listing (section 1); sandboxed renderer and file headers (section 5); 1-hour archives that a withdrawal stops even mid-build (section 6); no content in logs (section 11) |
| Denial of service | Uploads, exports, the renderer, the health route | Body and rate limits (section 3); the 2 GiB cap and one export per account (section 6); renderer operating-system memory limit, time limit and at most 2 children per process with a bounded queue (section 5); the 30-second cached health answer (section 9) |
| Elevation of privilege | Roles, promotion, the renderer | The complete matrix and separate credentials (section 1); `checkAccess` limited to the export module and `setCheckLive` to `promote` (sections 2 and 8); a renderer that holds no credential, with network blocked and memory limited by the host as conditions of Infrastructure Design, and its stated residual risk (section 5) |

## 13. Mapping notes for requirements without a section of their own

- **NFR8.1:** only the fields of `entities.md` and the additions in section 14 are stored. The data-inventory test lists them.
- **NFR8.7:** fixtures are synthetic only. A repository content scan runs in the automatic checks.
- **NFR7.12 and NFR9.1:** real intake is refused until a residency decision is in force, in every environment. A test-only decision can be made only by the test set-up code against a synthetic store. Production start-up refuses such a decision.
- **NFR7.13:** the third-party security test's scope adds the renderer and the health route's caching to the list in NFR7.13.
- **NFR10.1:** the access log, the withdrawal records and the DeletionEvent rows give the incident trail.
- **NFR16.1:** no code path switches a check except `promote` (section 8).
- **NFR19.1:** each provider's data-processing and no-training terms are checked in Infrastructure Design.

## 14. Entity additions carried to Code Generation

These are recorded here together with those of the requirements, and added at the Functional Design approval:

- **DeletionEvent**, **UploadSession**, **ExportArchive** and **FileDeletionPending**, as in the requirements.
- **ExportArchive** gains `generation` (integer, starting at 0), `claimedAt`, `lastProgressAt` and `readyGeneration` (section 6). Its file key is derived as `exports/<exportId>/<generation>.tar`. `partsServed` is a bit set over the part numbers.
- **ExportArchiveBill** (new): `exportId` and `testBillId`, one row per selected bill, written when the archive row is created. It is the stored selection the build reads and a withdrawal searches (R-03).
- **BetaHandoverKey** (new): `sha256` (unique), `testBillId` and `acceptedAt`, used by the beta sink's 10-minute retry rule (`reliability-design.md` section 6).
- **BillFile** gains `pagesRendered` (integer, default 0) and `renderClaimedAt` (nullable), used by the render job (section 5).

## Additions beyond the confirmed answers

These are brought to the approval step for the founder to accept or change:

- the fifth prefix `health/` and the render role, beyond the requirements' four prefixes and matrix (sections 1 and 5);
- a beta original is opened by the renderer child to make pictures. This relaxes "never parsed by this unit" (NFR7.7(b)) to "never parsed by the app or worker process itself" (section 5, Q1 A);
- the renderer's residual risk: an exploited renderer can see the one unredacted original it renders, and could send it out unless the host blocks its network. Blocking the network and an operating-system memory limit are conditions on Infrastructure Design; if the host cannot give them, the founder accepts the risk in writing or chooses another host (section 5);
- an original's page opened before the render job reaches it takes about 3 s, not 1 s (`performance-design.md` section 2);
- `checkAccess` on the export state route (section 2, R-13);
- the export generation, the stored selection, the archive lock shared with withdrawal, and the sweeps of files with no record (sections 6 and 7, R-03);
- an export whose final part's response is lost must be rebuilt, because the archive is deleted as soon as every part has been served (section 6, Q2 A).

## Assumptions & Open Questions

- Node's permission model in v24 restricts file-system access, child processes and native add-ons, but not outbound network, and it is not a hard sandbox against native-code flaws (section 5). Network blocking and the memory limit come from the host. [assumption]
- Object-store policies can scope rights by key pattern (`bills/*/render/*`), as S3-compatible stores do. Infrastructure Design confirms this for the chosen product. If it cannot, the pictures go under their own prefix `render/`, with the same rights. [assumption]
- The rules-access code test for R-11 is written with CN-TQ6, in the same commit (D-CD4).

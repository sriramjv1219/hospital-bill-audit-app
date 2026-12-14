# Logical Components — test-set-quality (U10)

This document lists the parts the NFR design adds or names, and where each one runs. It also covers which credential each part holds, what each part shares, and how far a failure in one part reaches. The authoritative list of rights is the role matrix in `security-design.md` section 1; the credential column below only names which row each part uses. The unit runs in three kinds of process:

- **Web app:** the internal route handlers and the beta sink.
- **Worker:** the jobs, the export builds and the render tasks. It holds three credentials (job, export and render) in one process, each used only inside its own module (security-design section 1).
- **Renderer child:** started for one file at a time, by the worker for the render tasks and by the web app for upload checks and on-demand pages. At most 2 at a time per process.

There is no offline import tool: result files come in through a route.

## Sources

- The NFR design files in this folder: `security-design.md`, `performance-design.md`, `scalability-design.md`, `reliability-design.md`, `observability-design.md`.
- The workflows and the role matrix: `construction/test-set-quality/functional-design/functional-spec.md`.
- The contract surfaces this unit provides and consumes: `inception/contract-design/contract-summary.md`.
- The decisions applied directly: `nfr-design-questions.md` in this folder.

## 1. Components

| Component | Runs in | Credential (matrix row) | Purpose | Design |
|---|---|---|---|---|
| TestSetFacade | Web app | App role and web file credential | Route handlers for every staff action: `authorize` first, strict schema, Origin check, `no-store` | security-design sections 2, 3, 10 |
| Register | Web app | App role | Registers bills and consents; refuses real intake without a residency decision | security-design section 13 |
| UploadAssembler | Web app | App role and web file credential | Takes 4 MiB chunks, joins them by streaming, runs the content check, stores a redacted PDF page's picture, writes BillFile; deletes the object if the insert fails | security-design section 4; reliability-design section 5 |
| ContentChecker | Web app (calls the renderer child for a PDF) | None of its own | Checks (a) redacted pages and (b) beta originals by their bytes | security-design section 4 |
| Renderer (child process) | Renderer child | None: empty environment and no file access; PDF bytes in on standard input, PNG bytes out | Turns PDF pages into PNG pictures within 20 s a page and a 1 GiB operating-system memory limit, or reports a page count | security-design section 5 |
| RendererPool | Web app and worker | None | Starts at most 2 renderer children per process; a queue of at most 10 with a 10 s wait | security-design section 5 |
| RenderJob and RenderTask | Worker (the task runs in the background) | Render role and render file credential | Each minute claims one PDF original not fully rendered; the task renders its remaining pages in order, raises `pagesRendered`, and deletes a picture it wrote if the original is gone | security-design section 5; performance-design section 2; reliability-design section 7 |
| PageServer | Web app | App role and web file credential | Serves pictures by ranged reads; renders an original's page on demand when no picture exists, and stores it | performance-design section 2 |
| LabelService and Differences | Web app | App role | Saves labels and reconciliations; works out the differences in a fixed order | reliability-design section 9 |
| Withdrawal | Web app | App role and web file credential | Locks the bill's archives, deletes records in one transaction, and deletes the files | security-design sections 6, 7; reliability-design section 4 |
| ImportReader | Web app | App role | Reads a result file of up to 4 MiB against the strict schema and the run's checks | performance-design section 5 |
| PromotionService | Web app | App role; calls rules-access `promotionBasis` and `setCheckLive` | Gates a promotion and runs the two-read sequence | security-design section 8; reliability-design sections 2, 3 |
| Dashboard | Web app | App role; calls feedback-insights `groupedRatings` | Shows the runs, flags and ratings in parallel | performance-design section 4; observability-design section 7 |
| ExportStarter | Web app | App role | Checks the selection and writes the ExportArchive and ExportArchiveBill rows | security-design section 6 |
| ExportClaimJob | Worker | Export role | Each minute claims one unclaimed or stalled `building` archive by raising its generation | security-design section 6; reliability-design section 7 |
| ExportBuilder | Worker (background task) | Export role and export file credential | Streams the archive to the key of its generation; moves the state to `ready` under the archive lock with a generation check | security-design section 6; performance-design section 3 |
| ExportParts | Web app | App role and web file credential | Serves parts of up to 4 MiB by ranged reads; records each part served; deletes the archive once every part has been served | security-design section 6; reliability-design section 5 |
| Sweep, RetryJob, SettleJob | Worker | Job role and worker file credential (list and delete on `bills/`, `quarantine/`, `uploads/` and `exports/`) | The three hourly jobs, including the export sweep and the orphan sweep | security-design sections 6, 7; reliability-design section 7 |
| HealthRoute | Web app | App role (one read) and web file credential (read of `health/probe`) | Answers `ok` or `degraded`, cached 30 s per process | security-design section 9; observability-design section 4 |
| BetaSink | Web app (the contract surface `BetaHandoverSink`) | App role and web file credential | Accepts a beta original once by its SHA-256 within 10 minutes, through BetaHandoverKey | reliability-design section 6; performance-design section 7 |
| StoreClosedSwitch | Every test-set process | None | `TEST_SET_STORE_CLOSED=1` closes the routes, the sink and the jobs during a restore | reliability-design section 8 |

`health/probe` is created once by the environment provisioning step. No runtime role writes it.

## 2. Failure domains and how far a failure reaches

| Failure | Reaches | Does not reach |
|---|---|---|
| Renderer child crashes or times out | That page's picture; an upload check, which is refused | The web app or worker process, other pages, any family path |
| Renderer child exploited by a crafted PDF | The one document it is rendering; it could send it out unless the host blocks its network (security-design section 5) | Other bills, the stores, any credential |
| Worker down | Jobs, originals not yet rendered, exports building | Staff reads, labelling of redacted pages, families |
| Test-set database down | All test-set tools; the beta sink | Families: document-intake deletes the original and alerts (NFR3.2) |
| File area down | Pages, uploads, exports, file deletes (queued) | Records; families |
| rules-access down | All staff actions (closed); promotions are left pending and settled later | Families, apart from rules-access's own effect |
| feedback-insights down | The ratings panel | Everything else |

The test-set database, file area and credentials are used by no other unit. So no failure in this unit can slow or block a family's check.

## 3. Shared resources

| Resource | Shared with | Limit |
|---|---|---|
| Database connection pools | Within the unit only: app 5 per web process, job 2, export 1, render 1 | Pool size; 5 s per call |
| Renderer children | Within each process | 2 at a time; web queue of 10 with a 10 s wait |
| Worker process | Other units' jobs through the contracts runner | Jobs return at once; long work is a background task; the driver does not await `runDue` (performance-design section 8) |
| rules-access access log | All staff tools | Volume within rules-access's planning figure (scalability-design section 3) |
| The internal call limit | All internal routes | 120 calls a minute per staff session (rules-access); internal-ui clients pace to 100 |

## 4. Additions carried to Code Generation

The entity additions are listed once, in `security-design.md` section 14: ExportArchive's generation and claim fields, ExportArchiveBill, BetaHandoverKey, and BillFile's `pagesRendered` and `renderClaimedAt`. The new process roles are the render role and read access to `health/probe`, and the new setting is `TEST_SET_STORE_CLOSED`.

## Assumptions & Open Questions

- The chosen host can start a child process with Node's `--permission` flag, an empty environment and an operating-system memory limit, and can block its outbound network. These are conditions of Infrastructure Design (security-design section 5). If the host cannot give them, the founder decides there whether to accept the stated risk in writing. [assumption]
- The render role pool of 1 connection is added here; the pool sizes of the other roles are those of the confirmed decisions. [assumption]

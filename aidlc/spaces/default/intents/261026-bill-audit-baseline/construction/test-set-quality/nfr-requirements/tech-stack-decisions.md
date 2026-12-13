# Tech-Stack Decisions — test-set-quality (U10)

These are the technology choices this unit adds to the existing stack. The base stack is not reopened: TypeScript in `strict` mode, Next.js, React and Node v24.19.0 (`aidlc/spaces/default/codekb/hospital-bill-audit-app/technology-stack.md`). The tools the earlier units already chose stay too: zod, Jest, Playwright, fast-check, the allow-list logger, the job runner, `pg`, `pdfjs-dist` and `@napi-rs/canvas`. Free and open-source tools are preferred, and where only a paid option exists, this file says so.

## Sources

- Requirements this stack must meet: `security-requirements.md`, `performance-requirements.md`, `scalability-requirements.md`, `reliability-requirements.md` and `observability-requirements.md` in this folder.
- What the unit does: `construction/test-set-quality/functional-design/functional-spec.md` and `rules.md`.
- Inception requirements NFR20 and NFR21: `inception/requirements-analysis/requirements.md`.
- The C2 routes and D-CD16: `inception/contract-design/contract-summary.md`.
- The stacks of the earlier units: `construction/rules-access/nfr-requirements/tech-stack-decisions.md` and `construction/feedback-insights/nfr-requirements/tech-stack-decisions.md`.
- The REST decision: `aidlc/spaces/default/memory/project.md`.
- Answers Q2 to Q4 in `nfr-requirements-questions.md` in this folder.

## Decisions

| ID | Decision | Rationale | Alternatives rejected | Requirements met |
|---|---|---|---|---|
| TS-1 | **The records** are held in a relational, PostgreSQL-compatible store, as their own logical database with their own credentials and the roles of security NFR7.2. The records are bills, consents, labels, reconciliations, withdrawals, deletion events, runs, promotions, exports and the residency decision, plus the upload, archive and file-deletion entities listed in `security-requirements.md`. Labels and reconciliations are JSON (`jsonb`) columns. A partial unique index holds one pending promotion per check. It is reached with the `pg` client (MIT), already in the project, using parameterised queries only. The product and host are chosen with hosting (OQ2). | The same store kind as rules-access and feedback-insights, so the builder runs one kind with one backup and monitoring set-up. It has transactions for one-step deletion and partial unique indexes for the race rule (Q2 A). | A document store (weaker counting and a second store kind); page bytes in the database (too large for free tiers, Q2 B) | NFR3.3, NFR3.4, NFR3.6, NFR7.2, NFR7.10, NFR14.3 |
| TS-2 | **The files** (pages, quarantined originals, upload chunks and export archives) are held in a private area of an S3-compatible object store. Its credentials are separate from the database's. Public access, listing and pre-signed links are off, and versioning is off or limited to 30 days. The store is reached with `@aws-sdk/client-s3` (Apache-2.0), a new dependency on the server only, which speaks to any S3-compatible product. The product is chosen with hosting. Several S3-compatible stores offer a free tier of about 10 GB; above that a paid plan may be needed (scalability NFR14.2). | One client works with many products, so hosting stays open. Server-only access meets the no-links rule (security NFR7.2). | A host-specific blob service (ties the code to one host); files in the database (Q2 B) | NFR7.1, NFR7.2, NFR8.3, NFR14.2 |
| TS-3 | Page uploads use 4 MiB chunks in the family upload's chunk format (D-CD16). The chunk handling is a shared helper in `contracts/server/routes`, so document-intake and this unit use the same code (CN-TQ1). | One implementation of a fiddly protocol, and it fits the working-assumption host's 4.5 MB body limit. | One request per page (would force pages under 4 MiB, Q3 B) | NFR1.2, NFR3.9, NFR7.5 |
| TS-4 | The content check of security NFR7.7 is done in code. PNG: the 8-byte signature. PDF: the `%PDF-` header, then `pdfjs-dist`, already in the project, checks one page, no encryption, no embedded files and no JavaScript action. No file-type library is added. If the PDF viewer does not work under `Content-Security-Policy: sandbox`, PDF pages are served as PNGs rendered with `pdfjs-dist` and `@napi-rs/canvas`, both already in the project. | No new dependency; checks by content, not name. | A file-type sniffing library (does not check page count or actions) | NFR7.7 |
| TS-5 | Export archives are uncompressed POSIX tar files, written as a stream with `tar-stream` (MIT, small, server only), and opened on the offline machine with the system `tar`. Pages are already compressed, so a compressed archive would save little. The archive is built in the worker under the export role and credential (security NFR7.2 matrix), written to `exports/`, then served by the web app in 4 MiB parts. | A plain format any machine can open; streaming keeps memory flat for a 2 GiB archive; the worker has no request time limit. | Zip (needs a larger library for streaming with a central directory); writing tar headers by hand (easy to get wrong) | NFR1.5, NFR7.11, NFR14.5 |
| TS-6 | Fingerprints are SHA-256 from Node's `crypto`, computed while a page, a result file or an archive streams through, so files are never held whole in memory to hash them. IDs are 128-bit random values from `crypto.randomUUID`. A reference code is a 10-character code from `crypto.randomInt` over an alphabet without look-alike characters. | Built in; streaming keeps memory flat. | An ID library | NFR7.11, BR3.3, BR7.5 |
| TS-7 | Inputs, the C5 result file and the stored label shapes are checked with zod strict schemas (already in the contracts unit). | One validation tool across the project; unknown fields refused. | A second validation library | NFR7.5 |
| TS-8 | The internal routes are REST route handlers under `app/internal/api/**`, described with OpenAPI, as for every unit. They use the internal boundary rules-access built: sign-in, roles, step-up, Origin check, `no-store`, and 120 calls a minute per session (CN-16). | The project's REST decision; one boundary for every internal route. | Server Actions (refused for this project) | NFR7.3 to NFR7.5, NFR7.9 |
| TS-9 | The three hourly jobs use the contracts job runner (`contracts/server/jobs/scheduledJobs.ts`) in the worker. No scheduler library is added. | The runner already gives no overlap, catch-up and the failed and missed alerts. | A separate cron service | NFR3.5, NFR3.7, NFR2.2 |
| TS-10 | Alerts, the dashboard and the founder's weekly summary use the log and alert service chosen with hosting (OQ2). If its free plan cannot page or keep the dashboard, the paid need is stated when it is chosen. | Keeps hosting open; no new outbound call from the unit. | A second monitoring vendor | NFR18.2, NFR18.3 |
| TS-11 | **Tests** use Jest and Playwright, the team's tools, and fast-check (MIT, development only) for the differences, the gate and the line-ID rules. Store tests run in the automatic checks against two throwaway containers: a real PostgreSQL-compatible database, so the roles, the partial unique index and the transactions are tested for real; and an S3-compatible test server, used only in tests and never shipped. Unit tests use an in-memory store. Every page in every test is synthetic. | The race rule and the role rights need a real store to test, and nothing real ever enters a test. | A mocked store for the constraint and role tests | NFR3.4, NFR7.2, NFR20.1 |

## Standing requirements this stack honours

| ID | Requirement | Verification | Source |
|---|---|---|---|
| NFR20.1 | The unit's code keeps at least 80% line coverage with Jest and Playwright, using synthetic data only. Each rule group BR1 to BR11 has a happy-path test and at least two edge or error cases. Scenarios S1 to S23 each have a test. `async` Server Components, if internal-ui adds any for these routes, are covered by end-to-end tests. | Coverage report in the automatic checks. | NFR20; `team.md` |
| NFR21.1 | Next.js usage reporting is off in every build and host (`NEXT_TELEMETRY_DISABLED=1`), and no store client sends usage data. | Build and host configuration review. | NFR21; `team.md` |

## Not decided here (left to hosting and Code Generation)

- The database product, the object store product, the host, the alerting service, the log service and the dashboard tool are chosen with hosting (OQ2, OQ-T1) and designed in Infrastructure Design.
- Exact versions of the two new dependencies (`@aws-sdk/client-s3`, `tar-stream`) are the current stable releases at Code Generation. They are recorded in the lockfile and reviewed like code, with the dependency and signature checks of `team.md`.

## Assumptions & Open Questions

- The S3-compatible test server is a container used only in the automatic checks. Its licence is checked when it is chosen, so that nothing under a licence the project cannot accept is shipped. [assumption]
- Free-tier sizes of object stores change over time; they are checked again when the product is chosen. [assumption]

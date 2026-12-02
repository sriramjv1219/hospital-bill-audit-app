# Logical Components — rules-access (U9)

This is the component-level view of where rules-access's NFR patterns apply: boundaries, failure domains, blast radius and what is shared. It bridges the other documents in this folder to Infrastructure Design. rules-access runs inside the Next.js app (internal routes) and the worker, with its snapshot reader also embedded in the offline runner.

## Sources

- Patterns placed here: `security-design.md`, `performance-design.md`, `scalability-design.md`, `reliability-design.md` and `observability-design.md` in this folder.
- Requirements: `construction/rules-access/nfr-requirements/` (all files).
- Operations and workflows: `construction/rules-access/functional-design/functional-spec.md`.
- Interfaces C2, C4, C13 and the time limits: `inception/contract-design/contract-summary.md`.
- Answers Q1 to Q3: `nfr-design-questions.md` in this folder.

## Component inventory

| Component | Runs in | Responsibility | Holds | Patterns applied |
|---|---|---|---|---|
| LibraryFacade | App, worker, offline runner | The C13 operations; checks inputs, calls the parts below; returns `Result` | Nothing | Strict schemas (NFR7.7); typed errors |
| SnapshotCache | Worker | Built snapshots by label; the fallback source | Up to 8 snapshots, 256 MB | Cache by immutable label; 1-hour fallback; warm-up (NFR1.1, NFR3.1, NFR14.2) |
| SnapshotBuilder | Worker, app, offline runner | Builds a snapshot from stored rows; serialises canonically | Nothing | In-force rule; sorted serialisation (NFR6.1, NFR1.1) |
| ChangeService | App, builder commands | Propose, approve, withdraw, switch now, promote, declaration sync | Nothing | One lock and one transaction (NFR3.4); re-checks (NFR3.6); data-only values (NFR7.7) |
| ImportReader | App, builder command | Reads and validates import files; produces one change set | One item at a time | Streaming validation; size limits (NFR7.7, NFR1.2) |
| DeclarationSync | App, builder command | Adds shadow rows and retirements for declared checks | Nothing | Idempotent, in one transaction (BR4.2) |
| SignInService | App | OpenID Connect sign-in, callback and step-up | Short-lived login cookie values | PKCE, nonce, `amr`, `auth_time` (NFR7.2, NFR7.14) |
| SessionStore | App | Staff sessions by token hash | Session records | Hash-only tokens; idle and total expiry (NFR7.4, NFR7.5) |
| AuthorizeGate | App, worker | Role check, step-up check and, for test-set data, the access-log write | Nothing | Deny by default; combined authorize and log (NFR7.6, NFR4.1) |
| AccountService | App, builder commands | Add, role, deactivate, activate, anonymise accounts | Nothing | Ops-only; last-ops rule (BR9) |
| AccessLogWriter | App, worker | Validated append-only entries and the second copy | Nothing | Fixed vocabulary; fail closed (NFR7.8, BR11) |
| RetentionJob | Worker | Daily deletion of access-log rows older than 180 days, sent outbox rows, used login states and old counters | Nothing | Own store role (NFR7.8) |
| AuditRelay | Worker | Sends each access-log entry to the logging service from the outbox and marks it sent | Outbox rows until sent | Outbox in the entry's transaction; retry until accepted (NFR7.8, NFR3.3) |
| LoginStateStore | App | Single-use `state` rows for the sign-in flow | `state` values for 10 minutes | Atomic consume (NFR7.14) |
| RateLimiter | App | Per-address and per-session counters | Counter rows | Store counters with host limiting first (NFR7.11, Q1 A) |
| SetUpCommands | Builder's machine | First account, recovery, large import, deployment sync, pause check | Nothing | Set-up role; named log entries; no web path (NFR7.11, Q3 A) |
| LibraryStore | Store | Library, changes, accounts, sessions, log, counters | All durable data | Transactions, unique keys, four roles (TS-1) |
| LoggingService (outside) | Outside | Second copy of access-log events and application logs | Allow-listed events | 180-day and 30-day retention (NFR7.8, NFR18.1) |
| IdentityProvider (outside) | Outside | Verified staff identity with a second factor | Staff credentials | Free plan, data-processing terms (NFR19.1, TS-2) |

## Failure domains and blast radius (what each failure reaches)

| Failure | Components affected | Families affected | Staff affected |
|---|---|---|---|
| Library store down | LibraryStore, ChangeService, SessionStore, AccessLogWriter | Runs use fallback snapshots for up to 1 hour, then new runs retry | Library tools and sign-in unavailable |
| Worker restarted | SnapshotCache | One build of up to 3 s on the first pin; none if warm-up succeeds | None |
| Identity provider down | SignInService | None | Cannot sign in; the pause command covers the urgent case |
| Logging service down | Second copy only | None | None; missing copy counted |
| App process down | Internal routes | None (families use the family side and the worker) | Tools unavailable until restart |
| A bad change approved | Library | Reports use new values from the next run | Fixed by a new change or the pause command |
| Cache full | SnapshotCache | None (rebuild) | None |

The blast radius of rules-access for families is limited to the worker's pins; everything else is staff-facing. Separate store roles (security design section 8) limit what a bug or a stolen credential in one part can do to another.

## Shared resources

- **LibraryStore** is shared by the library, accounts, sessions, the access log and counters. Whether the access log lives in a separate database is decided in Infrastructure Design; the design holds either way, but a shared store means a store outage also stops logged actions.
- **The contracts unit** is shared: typed IDs, the allow-list logger, schemas, the shared vocabulary and the check declarations.
- **The worker** is shared with case-processing; rules-access adds the cache, the warm-up and the retention job to it.

## Assumptions & Open Questions

- Which components run in the app and which in the worker is a logical split; Infrastructure Design maps them to processes on the chosen host.
- The access log's store (shared or separate) and the logging service are chosen with hosting (OQ2). [assumption]

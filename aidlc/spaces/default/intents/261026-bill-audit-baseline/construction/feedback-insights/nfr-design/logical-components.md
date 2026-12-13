# Logical Components — feedback-insights (U7)

This is the component-level view of where feedback-insights's NFR patterns apply: boundaries, failure domains, blast radius and what is shared. It bridges the other documents in this folder to Infrastructure Design. The unit runs in the web app (family routes, the store attempt at close, the quality view) and in the worker (the deletion job and `endSession` resumed by `idleSweep`). One command runs on the builder's machine.

## Sources

- Patterns placed here: `security-design.md`, `performance-design.md`, `scalability-design.md`, `reliability-design.md` and `observability-design.md` in this folder.
- Requirements: `construction/feedback-insights/nfr-requirements/` (all files).
- Operations and workflows: `construction/feedback-insights/functional-design/functional-spec.md`.
- Interfaces C1, C6, C7 and C12 and the time limits: `inception/contract-design/contract-summary.md`.
- Answers Q1 to Q3: `nfr-design-questions.md` in this folder.

## Component inventory

| Component | Runs in | Responsibility | Holds | Patterns applied |
|---|---|---|---|---|
| FeedbackRoutes | Web app | The four C1 feedback routes: Origin, session, rate limit, schema, then the operation | Nothing | Ordered checks; JSON only; no-store (security design, section 4) |
| RateLimiter | Web app | Counts calls per session and minute; answers 429 `RATE_LIMITED` above 60 | Counter rows in the session store, 2 minutes | `incrementIfOpen` (CN-FI12, CN-FI10) |
| FeedbackService | Web app | `rateFinding`, `clearRating`, `recordPlan` | Nothing | Guarded writes; strict schemas |
| InsuranceCounter | Web app | `addInsuranceInterest`: flag, then the atomic increment | Nothing | Insert-if-absent flag; `increment_insurance_total()` |
| SessionFeedbackStore | Web app, worker | This unit's `GuardedSessionStore` and its `GuardedEntity<T>` instances, one per session-keyed entity | Ratings, plan answer, flag, token, counter (in the session store) | Guarded operations, deadlines and expiry (CN-FI12); no unguarded write path (lint rule and test) |
| ConsentedRecordWriter | Web app, worker | `storeConsentedRecord`: reads, builds, token, `store_record` | Nothing | 10 s attempt; no inner retries; one token ID (reliability design, section 2) |
| RecordBuilder | Web app, worker | Pure building, scrub and record schema | Nothing | Deterministic; 64 KB limit (NFR6.1, NFR8.1) |
| SessionDataDeleter | Web app, worker | `deleteSessionData`: `markClosed` (at most 2 s), wait for the guard until 5 s, delete in the remaining 5 s | Nothing | One 10 s deadline; no deletion without the marker; safe to repeat (reliability design, section 2) |
| DeletionJob | Worker | `consented-record-deletion` every 60 s; publishes the store gauges | Nothing | Batches of 500 through the indexed cascade; deletion role only; `now` bounded by the store's clock (R-01, R-06, R-11, R-12) |
| QualityViewQuery | Web app (internal route, behind test-set-quality) | `groupedRatings`: `grouped_counts(now)`, which already applies the threshold, the "Other" fold and the hidden total; then the strict output schema | Nothing | Reader role only; 15 s stop; counts only; staff check before the call (R-02, R-09, Q2 A, NFR7.8) |
| InsuranceTotalCommand | Builder's machine | Prints the total once a month | Nothing | Total-reader credential, which reaches only `insurance_total()` (Q3 A, R-10) |
| RecordStoreClient | Web app, worker, builder's machine | One small pool per role held; server and client time limits | Connections | Bulkhead by role; destroy on timeout (TS-2) |
| RecordStore | Store | Records, their group rows, the total, run history; the functions | Durable records for 90 days | Own database; hardened functions only; no time columns; time values bounded by its own clock (security design, section 2) |
| SessionStore (session-privacy's) | Store | Session-keyed rows and the ClosedSessionMarker | Live sessions' data | Atomic guarded writes; no backups or copies beyond 24 hours (NFR8.6) |
| LogAndAlertService (outside) | Outside | Logs, metrics, absence alert, dashboard | Allow-listed events, 30 days | Chosen with hosting (OQ2) |

## Failure domains and blast radius

| Failure | Components affected | Families affected | Staff and builder affected |
|---|---|---|---|
| Session store down | FeedbackRoutes, SessionFeedbackStore, SessionDataDeleter | Feedback calls fail; the check, report and letters work if session-privacy can still resolve the session | Paged through the feedback error rate |
| Record store down | ConsentedRecordWriter, InsuranceCounter, DeletionJob, QualityViewQuery | Records at close are dropped after 4 attempts; Insurance Check clicks fail | Paged for dropped records and failed runs; the quality view is down |
| Worker stopped | DeletionJob, resumed `endSession` | None directly; reads still hide expired records | Paged by the outside check at 5 minutes |
| Quality view slow | QualityViewQuery, reader pool | None (own pool and role) | The view stops at 15 s |
| A stolen writer credential | Writer functions only | Fake records or an inflated total are possible; no record can be read or changed, and none can be stored to outlive its 90 days | Rotate the credential; inspect the total |
| A stolen reader credential | Reader functions only | Exactly what the staff view shows: groups of 5 or more records, "Other" and the total under the BR7.3 rules, all computed inside the store; no record content, ID or expired record | Rotate the credential |
| A stolen total-reader credential | `insurance_total()` only | The one total | Rotate the credential |
| A stolen deletion credential | Deletion functions only | Due records only, which are deleted anyway, because the store refuses a `now` more than 5 minutes from its own clock; no reads of content | Rotate the credential |
| The web app compromised | Writer and reader functions | As the writer and reader rows together; accepted, and revisited in Infrastructure Design (security design, section 2) | Rotate both credentials |

The blast radius for families is limited to feedback and the Insurance Check, which are never on the critical path of the check (NFR1.3). The four roles and their functions limit what a stolen credential can do. A stolen credential can lift its own time limit, so the server's connection limit per role caps the load it can add.

## Shared resources

- **The session store** is shared with session-privacy and every other owner of session-keyed data. This unit's rows are registered (CN-FI2), and its writes are guarded by its own ClosedSessionMarker (CN-FI12).
- **The record store** is used only by this unit.
- **The contracts unit** is shared: the new guarded session store (CN-FI12), the late-write guard with its optional store argument, the allow-list logger, the job runner, typed IDs and schemas.
- **The worker** is shared with case-processing, which registers the deletion job and calls the job runner at least every 15 s (CN-FI1).
- **The web app** is shared with every family and internal route. This unit adds two pools per web app process.
- **No component sends usage data.** Next.js usage reporting stays off (`NEXT_TELEMETRY_DISABLED=1`) for the web app and the worker, and the `pg` client sends none (NFR21.1).

## Assumptions & Open Questions

- Which processes the web app and the worker map to is decided in Infrastructure Design on the chosen host. [assumption]
- The internal quality view route runs in the same web app as the family routes. If hosting moves the internal tools to their own deployment, the reader credential and pool move with them (NFR7.7). [assumption]

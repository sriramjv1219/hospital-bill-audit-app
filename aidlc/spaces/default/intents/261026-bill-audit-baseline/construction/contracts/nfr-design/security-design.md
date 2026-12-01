# Security Design — contracts (U1)

How the contracts unit meets its security requirements (`construction/contracts/nfr-requirements/security-requirements.md`, NFR5.1 to NFR21.1) with the stack fixed in `tech-stack-decisions.md` (TS-1 to TS-9). The design covers the shared pieces every unit builds on: the boundary wrapper for REST routes, the schema layer, the ID generator, the allow-list logger, the late-write guard, and the walking-skeleton stand-ins' security behaviour. Encryption at rest, staff sign-in, roles and the access log belong to the units that hold stores or staff routes, and are designed there.

## Sources

- Requirements to meet: `construction/contracts/nfr-requirements/security-requirements.md` (data classification, NFR5.1 to NFR21.1, STRIDE summary).
- Technology: `construction/contracts/nfr-requirements/tech-stack-decisions.md` (zod, pino, built-in secure random, `server-only`, exact versions, axe, Jest).
- Behaviour to protect: `construction/contracts/functional-design/functional-spec.md` (workflows 1 to 7, stand-in table, change notes CN-1 to CN-6) and `rules.md` (BR1 to BR10).
- Boundary rules: `inception/contract-design/contract-summary.md` (C1 cookie, routes and error mapping; C3; C5; D-CD8; D-CD16).
- Framework guidance: `node_modules/next/dist/docs/01-app/03-api-reference/03-file-conventions/proxy.md` (do not rely on proxy alone) and `.../05-config/01-next-config-js/serverExternalPackages.md` (pino external by default).
- Answer Q1 and the applied decisions in `nfr-design-questions.md` in this folder.

## 1. Module layout and trust split (NFR7.6)

```
contracts/
  types/        types only: Result, ErrorCode, typed IDs, Paise, dates, shapes, interfaces
                (safe for client screens; no runtime code that touches data)
  server/       marked server-only:
    schemas/    zod schemas per boundary shape; types in types/ are derived from these
    errors/     the error registry (code -> browser code, status, message key)
    ids/        the ID generator
    log/        the allow-list logger wrapper
    guard/      the per-session late-write guard
    routes/     the shared REST boundary wrapper
    registry/   the session-keyed entity registry and its derived deletion list
  standins/     marked server-only: the seven walking-skeleton stand-ins
```

- The `types/` part re-exports the inferred types; it never imports `server/`.
- Every module in `server/` and `standins/` starts with Next.js's `server-only` marker; a client import fails the build (TS-5).
- Jest maps the `server-only` marker to an empty module in its configuration only, so server modules are unit-testable; the build keeps the guard (applied decision).
- A build-time test fixture: a client component importing `contracts/server` must fail `next build`.

## 2. The shared REST boundary wrapper (NFR7.1, NFR7.2, NFR7.5, NFR7.8; Q1 A)

Every route handler under `/api/` (and later `/internal/api/`) is created through one wrapper. The handler supplies only its input schema, whether the route changes state, whether it needs the gates, and the unit call. The wrapper runs, in order:

1. **No-store** — sets `Cache-Control: no-store` on every response, success or failure (FR2.10).
2. **Origin** — for POST, PUT, PATCH and DELETE: compares the `Origin` header with the configured site origin; a different or missing `Origin` returns `403 ORIGIN_REJECTED` (D-CD8, applied decision).
3. **Session** — resolves the `hbc_session` cookie through session-privacy (`resolveSession`); a missing or ended session returns `401 SESSION_INVALID`; when the route needs gates and they are not passed, `403 GATE_NOT_PASSED`.
4. **Input** — parses path parameters, query and body with the route's strict zod schema; any failure, including an unknown field, returns `422 VALIDATION_FAILED` with no detail of which value failed (NFR7.1, NFR7.2, NFR7.5).
5. **Call** — calls the unit with typed values; a thrown fault is caught and becomes `INTERNAL` (BR1.5).
6. **Map** — turns the `Result` into the response through the error registry: success with the route's status; failure with the registry's browser code, its status for that point in the flow, and the text-catalogue message for its key; `limit` only for `LIMIT_*` codes; the unit's `reason` goes to the log only (NFR7.5, BR1.6).

```
route = boundary({ changesState: true, needsGates: true, input: AppendChunkInput },
                 (session, input) => intake.appendChunk(session, input))
```

Coverage test: a test lists every route file under the app's `api` folders and fails if any exported handler was not produced by the wrapper (the wrapper marks what it produces).

`proxy.ts` is not used for these checks: Next.js warns that a path-pattern change can silently remove proxy coverage (`proxy.md`), and the wrapper runs in the same place as the handler.

## 3. Schema layer (NFR7.1, NFR7.2, NFR16.1; TS-1, TS-2)

- One zod schema per boundary shape; the TypeScript type is derived from it, never written separately.
- Shared refinements live once and are reused by every schema:
  - typed ID: the kind's prefix plus exactly 22 URL-safe base64 characters (random kinds) or the named-key pattern (`CheckId`);
  - Paise: whole number, magnitude at most 100,000,000,000, and non-negative unless the money field policy marks the field signed (BR2.2, BR2.3);
  - CalendarDate and Instant: ISO 8601 forms, Instant in UTC (BR2.6).
- File shapes (rule snapshot, accuracy result) and request bodies are strict objects at every depth; the accuracy import maps an unknown-field failure to `UNLISTED_FIELD` and reads `schemaVersion` first, returning `SCHEMA_VERSION_UNKNOWN` before any other check (BR4.1, BR4.2).
- The C1 and C2 OpenAPI documents are generated from these schemas by a script using zod's JSON Schema output; the automatic checks fail if the committed documents differ from freshly generated ones (TS-2).

## 4. Identifiers (NFR7.3, NFR7.4)

- `newId(kind)` = kind prefix + URL-safe base64 of 16 bytes from the platform's cryptographically secure random source; nothing else creates IDs (TS-4).
- Each typed ID is a branded type, so passing a `LineId` where a `FindingId` is expected fails the type check (BR3.1).
- Same-session lookups (BR3.3): every stand-in store is keyed by `(sessionId, recordId)`, so a lookup with another session's record ID finds nothing and returns `NOT_FOUND` through the same code path as a missing ID. There is no separate "exists but not yours" branch to leak timing or wording.

## 5. Allow-list logger (NFR8.1, NFR8.4; TS-3)

- The only logging entry point is `log(event, fields)`. `event` is a fixed string from a closed list of event names. `fields` is checked against the allow-list: `code`, `step`, `durationMs`, `count`, `ruleLibraryVersion`, and record IDs of non-session kinds (`JobId`, `CheckRunId`, `ReportId`, `StaffId`, `TestBillId`, `ChangeId`). Any other field is dropped, and a value that is not a number, a registry code or an ID of an allowed kind is dropped.
- Session IDs are never logged; where a log line must be correlated to a request, a per-request random correlation ID (not derived from the session) is added by the wrapper.
- Errors are logged by code and event only; a stack trace is logged only from `INTERNAL` faults, after the message is replaced by the fixed event name, so no input value travels inside it.
- pino writes JSON lines to standard output and stays outside the server bundle by Next.js default (`serverExternalPackages.md`; applied decision).
- Log-scan test: synthetic bill text, a synthetic password, a session ID and amounts are pushed through every failure path of every stand-in; all captured log output and error responses are scanned and must contain none of them.

## 6. Late-write guard for session deletion (NFR8.2; BR5.9)

For the skeleton's in-memory and temporary-file stores, the server-only `guard` provides, per owner:

- `closed`: a set of session IDs whose deletion has started (the ClosedSessionMarker, removed after 24 hours);
- `inFlight`: a count of writes in progress per session.

Write path: `beginWrite(session)` refuses with `SESSION_INVALID` if the session is in `closed`, else increments `inFlight`; `endWrite(session)` decrements it. Check-and-increment is one synchronous step in the single Node.js process, so no write can slip between them.

Delete path: `deleteSessionData` adds the session to `closed`, waits until `inFlight` for that session is zero, then deletes the records and temporary files, then answers `deleted`.

Owners with real stores (designed in their units) keep the same rule atomically in their own store, for example a conditional write that fails when a closed marker exists. Running more than one process needs that store-level form; it is decided with hosting.

## 7. Session cookie, headers and stand-in routes (NFR7.7, NFR7.8, NFR12.1)

- `hbc_session`: HttpOnly, Secure, SameSite=Lax, path `/`, no `Domain` attribute, session lifetime only (no `Max-Age`), value = the `SessionId` (C1).
- Baseline headers for every route, set once in the Next.js configuration: `Strict-Transport-Security` (two years, include subdomains), `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer`, and `Content-Security-Policy: frame-ancestors 'none'`. The full script policy for the family screens is family-ui's design (applied decision).
- The skeleton's screens use native, labelled form controls; the Playwright end-to-end test runs the axe check on the start, upload, progress and report screens (NFR12.1, TS-7).

## 8. Stand-in specifics (NFR8.3, NFR19.1, NFR5.1, NFR6.1)

- document-intake stand-in: originals live only in a per-session temporary folder created with owner-only permissions; `releaseOriginal` removes the file and any partial chunk files; `deleteSessionData` removes the whole folder. Tests check the folder is empty after a successful read, after the fixture marked to fail, and after `discardEverything` (NFR8.3).
- The only adapter that stand-ins and tests may wire is the recorded-output adapter. Wiring takes an adapter from a list held in configuration; a configuration test fails if the list in a test or skeleton build names anything else (NFR19.1).
- The stub report carries `ruleLibraryVersion` `stand-in-0` and its reference versions, shown on screen and in the PDF (NFR5.1).
- Rounding: one shared `roundPaise` function (half away from zero) is the only division helper for money; a unit test checks the half cases in both signs (for example 2.5 to 3 and -2.5 to -3 paise) as well as the two-run repeatability test (NFR6.1).

## 9. Error registry and text catalogue (NFR13.1, NFR7.5)

- The registry in `server/errors` is the closed list of 31 codes from `functional-spec.md` with browser code, status by point in the flow, and message key `error.<code in lower kebab case>`.
- A test checks that every code with a browser code has an entry in the text catalogue, and that no response body anywhere contains a unit's `reason`.

## 10. Supply chain and telemetry (NFR7.9, NFR21.1)

- A script in the automatic checks fails if any runtime dependency in `package.json` has a `^` or `~` range (TS-6); `npm ci`, `npm audit` (blocking high and critical) and signature verification run before merge (`team.md`).
- The check environment sets `NEXT_TELEMETRY_DISABLED=1`; `next.config.ts` keeps `experimental.agentFeedback` off (TS-9).

## 11. Upload limits (NFR7.1)

- `announceFile` refuses a file over 25,000,000 bytes with `LIMIT_FILE_SIZE` and a 21st file in a session with `LIMIT_FILES`, each with `limit` set; chunk routes refuse a body over 4,194,304 bytes with `VALIDATION_FAILED` before reading it fully (D-CD16).
- Tests: a file of exactly 25,000,000 bytes is accepted and one byte more is refused; the 20th file is accepted and the 21st refused.

## 12. Testing summary (NFR20.1)

| Test | Requirements |
|---|---|
| Shape tests for every interface operation; behaviour tests for implemented stand-in operations; NOT_IMPLEMENTED checks | NFR20.1 |
| Malformed-input matrix per boundary; strict-object extra-field tests; accuracy-file version and field tests | NFR7.1, NFR7.2, NFR16.1 |
| ID generator distinctness and format; cross-session lookups | NFR7.3, NFR7.4 |
| Error-body shape per failure class; catalogue completeness | NFR7.5, NFR13.1 |
| Client-import build fixture | NFR7.6 |
| Cookie attributes and URL scan; Origin and no-store route tests; wrapper coverage test | NFR7.7, NFR7.8 |
| Exact-version script; audit and signatures | NFR7.9 |
| Log-scan test | NFR8.1, NFR8.4 |
| Bolt 1 failure-path tests (failed read, late write, owner retry, registry drift) | NFR8.2, NFR8.3 |
| Stub report versions; rounding half cases; two-run repeatability | NFR5.1, NFR6.1 |
| Adapter wiring configuration test | NFR19.1 |
| axe check in the end-to-end test | NFR12.1 |
| Check environment and config inspection | NFR21.1 |
| Upload limit boundaries | NFR7.1 |

## Assumptions & Open Questions

- The late-write guard as designed relies on one Node.js process holding each owner's in-memory store; true for the skeleton, and replaced by store-level atomic checks when real stores and hosting are chosen.
- The site origin used by the Origin check comes from configuration per environment; its value is set when hosting is decided. In local development and tests it is the local server's origin.
- The design-check note on this unit's security requirements (that NFR7 and NFR8 are only partly met by the contracts unit; encryption, staff sign-in, roles, the access log, security testing and consented retention are met by the service units) stands; this design does not claim to cover those parts.

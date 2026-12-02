# Security Design — rules-access (U9)

This document turns the unit's security and privacy requirements (`construction/rules-access/nfr-requirements/security-requirements.md`, NFR4.1 to NFR19.1) into concrete patterns. It is design, not code; snippets are pseudocode. Names in square brackets are logical components, listed in `logical-components.md`.

## Sources

- Requirements: `construction/rules-access/nfr-requirements/security-requirements.md` and `tech-stack-decisions.md` (TS-1 to TS-11).
- Behaviour being protected: `construction/rules-access/functional-design/functional-spec.md` (workflows W1 to W11) and `rules.md` (BR1 to BR13).
- C2, C4, C13, D-CD8, D-CD14 and the error codes: `inception/contract-design/contract-summary.md`.
- Shared patterns reused from the contracts unit: the boundary schemas, the allow-list logger and typed IDs (`construction/contracts/nfr-design/security-design.md`).
- Answers Q1 to Q3 and the decisions applied directly: `nfr-design-questions.md` in this folder.

## 1. Sign-in flow (NFR7.2, NFR7.14)

[SignInService] is the only code that talks to the identity provider. It uses the `openid-client` library and holds no password.

1. `GET /internal/api/auth/sign-in` makes `state`, `nonce` and a PKCE verifier (S256) from the secure random generator, stores the `state` server-side (a row with a unique key and a 10-minute life) and the three values in the HttpOnly cookie `hbc_staff_login` (SameSite Lax, path limited to the sign-in routes, sealed with an HMAC key from the secret store, 10 minutes), and redirects to the provider with `max_age=300` and the registered redirect address.
2. `GET /internal/api/auth/callback` reads that cookie and consumes the server-side `state` row in one atomic step (a second use of the same `state`, even with a captured cookie, finds no row and is refused), then exchanges the code, checks the ID token's signature against the provider's published keys, the issuer, the audience, `exp` and `iat` (60 seconds of clock allowance), `nonce`, `amr` (a second factor) and `auth_time` (within 5 minutes before now).
3. It looks up the account by issuer and subject together. No account, a deactivated account or any failed check gives `NOT_SIGNED_IN` and, when the log write works, a `sign-in-refused` entry.
4. On success of a normal sign-in it sets the session's `lastSecondFactorAt` to the token's `auth_time` (a sign-in already needs a second factor within 5 minutes, so a first approval straight after it needs no second prompt), writes the `sign-in` entry first (the sign-in is refused if the write fails), makes a new session (BR9.1), ends any earlier session of that account on this browser, sets `hbc_staff`, and redirects to a return path that was checked against the list of internal paths.

```
signInCallback(req):
  login = takeOnce(req.cookie.hbc_staff_login)            # state, nonce, verifier
  tokens = exchange(req.code, login.verifier)             # provider call, 10 s, no retry
  id = verify(tokens.id_token, issuer, audience, login.nonce, skew=60s)
  require id.amr includes second factor and now - id.auth_time <= 5 min
  account = findActive(issuer, id.sub)  or refuse(NOT_SIGNED_IN)
  logAccess(sign-in) or refuse(STORE_UNAVAILABLE)         # log first
  session = newSession(account)                           # token hashed, record id separate
```

## 2. Sessions, cookies and step-up (NFR7.4, NFR7.5)

- [SessionStore] keeps, per session, a non-secret record ID, the SHA-256 of the token, the staff ID, the start time, the last activity time, the expiry and `lastSecondFactorAt`. A request is accepted only if the token's hash matches an unended session that is under 30 minutes idle and 8 hours old; each accepted request moves the last-activity time.
- The cookie `hbc_staff` is HttpOnly, Secure, SameSite Lax, host-only and limited to the internal path. Lax is used because the return from the provider is a cross-site navigation that must carry it; state-changing routes are POST, PUT or DELETE and are protected by the Origin check, so Lax does not open them to cross-site requests (NFR7.6).
- **Step-up.** The four guarded operations (account management, promotion, approving a change, exporting the snapshot file) check `lastSecondFactorAt` themselves. A request with a stale value gets a typed answer `STEP_UP_REQUIRED` with a step-up address. That route is bound to the current session: it asks the provider with `prompt=login` and `max_age=0`, and its callback requires the returned issuer and subject to equal those of the session's account (a different person's second factor is refused and logged as `sign-in-refused`), makes no new session and no new token, and sets only `lastSecondFactorAt`, and only when `amr` shows a second factor and `auth_time` is within 2 minutes. The screen keeps the person's draft, and the person repeats the action. The operations take the caller's session record ID, so test-set-quality's promotion call is checked by rules-access itself.
- The builder's commands (deployment sync, first account, recovery, large import, large approval, pause) run from the builder's own machine with direct store access under the set-up role and are exempt from step-up. Each writes a log entry marked `via command`, naming the ops account the operator states (no staff ID for the first-account and recovery commands, BR9.3, BR9.9). Nothing authenticates that name beyond the set-up credential itself: whoever holds the set-up role can already change the store directly, so the name is a record, not a control. This is accepted risk, and the operator's own machine login is also written in the command's output for the builder's records. [assumption]
- Sign-out is a POST (so the Origin check covers it), ends the session and redirects to the provider's end-session address when it offers one; a later sign-in is made with `max_age=300`, so an old provider session cannot give a free sign-in.

## 3. Authorization gate (NFR7.6, NFR4.1)

[AuthorizeGate] is the single place where a role is checked. Every C2 route handler and every C13 operation that needs a caller runs through it before reading data.

- Deny by default: a route with no role list is refused. Role lists are exactly those of BR10 and the matrix in the functional spec.
- For test-set data it is the combined `authorize` operation: it checks the session and role, writes the access-log entry (allowed or denied) and returns success only when the write succeeded. test-set-quality has no other way to get a staff ID that its routes accept; a contract test in test-set-quality asserts that every route calls `authorize` first.
- The Origin check (D-CD8) runs in the route layer for every state-changing route, before the gate.
- A lint rule on the dependency map (TS-9) allows only test-set-quality's module to import `setCheckLive`, and forbids rules-access importing bill-analysis or test-set-quality.
- `setCheckLive` additionally checks the shape of the promotion ID (`prm_` plus 22 characters), the ops role and a fresh `lastSecondFactorAt` from the session record ID it is given (NFR4.1, NFR7.5).

## 4. Input validation and data-only values (NFR7.7)

[ChangeService] and [ImportReader] validate every input at the boundary with strict zod schemas that refuse unknown fields (TS-7): change sets (1 to 50,000 edits, text lengths), import files (known schema version, at most 50,000 items, 4,000,000 bytes through the screen and 100,000,000 through the builder's command), and the snapshot file. A value that is not typed data is refused (BR4.9). Library values are stored as data and are only ever read as data: no value is evaluated, interpolated into a query, or used as a path. All store access uses parameterised statements.

## 5. The access log (NFR7.8, NFR10.1)

- [AccessLogWriter] appends one row per logged action with the fixed vocabulary of BR11.5 and validates it before writing. It writes with the app or worker role, which has insert and select on the log only.
- Every entry is also copied to the logging service as an `accesslog.entry` audit event carrying all of the entry's fields: its ID, staff ID, time, fixed action, fixed target type, target ID (an ID or a label), outcome and channel (web or command). Each of these is registered with the allow-list logger with its own value check, like bill-analysis's labels. The copy goes through an outbox: the row is written to the store's outbox table in the same transaction as the entry, and a relay in the worker sends it and marks it sent, retrying until the service accepts it. The action itself never waits for the logging service; the store write (entry and outbox row) does (BR11.2). The audit stream is kept 180 days, separate from the 30-day application logs (observability design 1), and a restore re-creates lost entries from it (reliability design 4).
- A refused sign-in is refused whether or not its entry can be written. A refused sign-in that matches no account is written at most 100 times a day per client address; later ones only increase a metric (NFR7.8).
- [RetentionJob], run once a day by the worker, calls one narrow store function owned by the retention role that deletes access-log rows older than 180 days, sent outbox rows, used login-state rows and rate-limit counters older than two windows, and writes its own entry. No application operation deletes a recent row.

## 6. Rate limits and client address (NFR7.11, Q1 A)

[RateLimiter] counts in a fixed window per client address (sign-in routes, 10 a minute) and per session record ID (internal API, 120 a minute) with a single indexed row update per window; the host's own request limiting is the first line when the chosen host offers it. The client address is read only from the one forwarding header the host sets itself (named in Infrastructure Design); with none, the connection address. Extra requests get HTTP 429. The counter table belongs to the app role only; counters older than two windows are removed by the retention job, so unauthenticated traffic cannot grow the table without bound.

## 7. Secrets, transport and headers (NFR7.1, NFR7.10, NFR21.1)

- The provider client secret, the HMAC key of the login cookie and the store credentials come from the platform's secret store at start-up; a missing one stops the start. Nothing is committed (secret scan in the automatic checks).
- TLS 1.2 or later for the browser, the store and the provider; plain connections are refused.
- Every internal response carries `Cache-Control: no-store`, a strict `Content-Security-Policy` for the internal tools, `X-Content-Type-Options: nosniff`, `Strict-Transport-Security` and `frame-ancestors 'none'`. Error answers carry the registry's code and the catalogue message only, never the unit's reason (contracts BR1.6).
- The Next.js usage reporting is off and the provider client sends no analytics (NFR21.1).

## 8. Database roles (least privilege)

| Role | Used by | Can do |
|---|---|---|
| app | The Next.js app (internal routes) | Read and write library, change and account tables; insert and select on the access log; counters |
| worker | The worker (pins, retention call) | Read library; insert on the access log; run the retention function |
| retention | One stored function called by the worker | Delete access-log rows older than 180 days only |
| set-up | The builder's commands | The set-up writes (first account, recovery, large import, sync, pause); no other use |

No role can update or delete an access-log row except retention's one delete. Library revisions and library versions are insert-only for every role. A change record can be updated only from `proposed` to `approved`, `withdrawn` or `stale` and never afterwards: a database trigger rejects any other update or delete on revisions, versions and change rows (BR1.4, BR2.7).

## 9. Threat coverage (by category)

| Threat | Design answer |
|---|---|
| Spoofing | Section 1 (provider, PKCE, second factor, freshness) and section 2 (session, step-up) |
| Tampering | Sections 4 and 8 (strict schemas, no update rights); BR3.2 stale-change refusal; checksum for damage (BR5.9) |
| Repudiation | Sections 3 and 5 (combined gate and log, change records, second log copy) |
| Information disclosure | Hashed tokens (section 2), allow-listed logs (section 5), headers (section 7) |
| Denial of service | Section 6 (limits), size limits (section 4), cache and fallback (reliability design) |
| Elevation of privilege | Section 3 (gate, one route to live), section 2 (step-up), last-ops-account rule (BR9.7), roles (section 8) |

## Assumptions & Open Questions

- The one forwarding header, the registered redirect address and the provider's end-session address are set in Infrastructure Design with the chosen host and provider.
- `STEP_UP_REQUIRED` is a new typed error answer for C2 and C13; it is listed with the other contract changes at the approval step. [assumption]
- The pause command (Q3 A) is a builder-machine command under the set-up role; it is listed with the Functional Design changes at the approval step. [assumption]

## 10. Mapping notes for requirements without a section of their own

- **Anonymise a deactivated account (NFR8.3).** [AccountService] offers one ops-only, step-up, logged operation: it refuses an active account; replaces the display name and identity subject with a unique placeholder (`former-` plus the staff ID); ends its sessions; writes an `account-deactivated` entry marked as anonymised; and marks the account as not reactivatable. The staff ID and every change record stay.
- **Where the personal data and logs sit (NFR9.1, NFR19.1).** The store, the logging service, the backups and the identity provider are all placed in the location the founder decides, and each must have standard data-processing terms with a no-training term. The logging service receives only the allow-listed audit and application events, never a token, subject, name or item value.
- **Security test scope (NFR7.13).** The third-party test covers: the sign-in and step-up flows (sections 1 and 2), the session and cookie handling, the role matrix on every C2 route, approval and promotion, the access log and its retention, rate limiting, the builder's commands, and the database role split (section 8).
- **Only promotion makes a check live (NFR16.1).** Section 3 (gate, ID shape, lint rule) and reliability design 5 (the declaration sync adds shadow rows only; the pause command never makes anything live).
- `LIBRARY_BUSY` and `STEP_UP_REQUIRED` are new typed answers, and `pinSnapshot` returns `{ snapshot, usedFallback }`; all are contract notes (C2, C13) for the approver. [assumption]
- An access-log entry gains a `channel` field (web or command) for the builder's commands; this is a Functional Design addition for the approver. [assumption]

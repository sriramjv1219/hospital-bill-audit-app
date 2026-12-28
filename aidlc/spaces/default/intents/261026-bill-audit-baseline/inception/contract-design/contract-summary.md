# Contract Summary — Hospital Bill Check (Phase 1)

This document pins down every boundary the product has to honour:
- **Between units:** the 12 units in `inception/units-generation/unit-of-work.md`, along the edges of `unit-of-work-dependency.md`.
- **With the outside:** the family's browser, the staff browser, the bill-reading service, the identity provider and the offline accuracy runner's output file.

For each boundary it gives what crosses, how, who owns the spec, and what happens on failure. Construction builds against these contracts, so units can be designed and built in parallel.

Entity names and fields come from `inception/domain-design/components.md`. Data types beyond what is needed at the boundary are set in Functional Design. Limits and targets come from `inception/requirements-analysis/requirements.md`.

## Sources

- Answers Q1 to Q8 and the follow-up Q2a in `contract-design-questions.md` in this folder, confirmed through the consolidated summary.
- Units and decisions D-UG1 to D-UG8: `inception/units-generation/unit-of-work.md`.
- Dependency edges and integration points: `inception/units-generation/unit-of-work-dependency.md`.
- Entities and component behaviour: `inception/domain-design/components.md`, and the decisions in `inception/domain-design/decisions.md` (ADR-002 deletion, ADR-003 coordinator, ADR-004 screen routes, ADR-005 adapter, ADR-006 checks and promotion, ADR-007 on-device PDF, ADR-009 withdrawal, ADR-014 beta hand-over).
- Limits and targets: `inception/requirements-analysis/requirements.md`, including FR2.3, FR2.8, FR2.10, FR4.4, FR4.9, FR11.3, NFR1, NFR2, NFR6, NFR11 and NFR19.

## Decisions taken in this stage

| ID | Decision | Source |
|---|---|---|
| D-CD1 | Every browser-to-server call, on the family side and in the internal tools, is a REST route handler described with OpenAPI. The internal tools use their own path prefix and sign-in | Q2 B, Q2a A |
| D-CD2 | The progress screen polls every 3 seconds. The progress endpoint is read-only and never counts as session activity | Q3 A; D-US13 |
| D-CD3 | Uploads use our own chunked protocol: fixed-size chunks (size in D-CD16), an offset query before resuming, and a SHA-256 checksum to complete each file | Q4 A; NFR11, D-US16 |
| D-CD4 | In-process contracts change in the same commit as every consumer, enforced by the type check. Adding a field is always allowed; removing or changing one needs a change note here. Every stored or file shape carries `schemaVersion`, and readers refuse an unknown version | Q5 A |
| D-CD5 | Every unit interface returns a typed `Result`: success, or a named error code with a plain reason. Nothing throws across a unit boundary. Retries happen only at outside edges, and the coordinator gives each step a time limit | Q6 A |
| D-CD6 | The bill-reader adapter returns a reader-neutral per-page result. It never logs page content, gives up on a page after 120 seconds and retries a failed page at most 3 times | Q7 A; ADR-005 |
| D-CD7 | The accuracy runner hands over one strict JSON file of IDs and scores. The import refuses any field the schema does not list | Q8 A; ADR-009 |
| D-CD8 | Every state-changing REST endpoint checks the `Origin` header against our own site, on top of the same-site session cookie, to block cross-site requests. This follows from D-CD1 with no other sensible choice | Q2 B (consequence) |
| D-CD9 | The carried review point R-01 is settled by a `ScheduledJob` interface in contracts. feedback-insights provides the 3-month deletion job, and case-processing's worker only registers and runs whatever jobs it is given | Q1 A |
| D-CD10 | The carried review point R-03 is settled by a `BetaHandoverSink` interface in contracts. test-set-quality implements it, and document-intake calls only the interface, so document-intake's code no longer depends on test-set-quality. The approved dependency map keeps its beta edge as a runtime link that ends at launch | Q1 A; ADR-014 |
| D-CD11 | Carried point R-02: NFR Requirements, NFR Design and Infrastructure Design cover the stores of bill-analysis (U4) and findings-report (U6), and U4's bill-reading service, exactly as they cover a service unit's, even though both units are tagged "library" | Q1 A |
| D-CD12 | Carried point R-04 goes to Delivery Planning: the first build slice cuts across several units and also owns repository scaffolding, test tooling and the automatic checks. R-05 stays accepted: the 8 Won't Have stories are deferred | Q1 A |
| D-CD13 | Every session ends through one operation, `endSession`, with a reason: `finished`, `idle` or `discarded`. Three triggers lead to it: "Discard everything" (`discarded`); the "I'm done" step on the before-you-go screen (`finished`); and a session-privacy sweep job that ends every session idle for 30 minutes (`idle`). The sweep runs every minute on the worker, so a closed phone still ends on time. The consented record is stored inside `endSession`, only for `finished` or `idle` with storage consent yes, and never for `discarded` | FR2.8, FR1.8, US7.2, AC7.2.6 |
| D-CD14 | Staff sign-in uses three routes outside the role-checked API: sign-in start, provider callback and sign-out. Every other internal route names the roles it allows | FR15.2, D-US4 |
| D-CD15 | Pages of one job are read in parallel, up to 6 at a time, within a read-step budget: 4 minutes for typed or PDF bills and 8 minutes for photographed bills. Within those budgets, each page's attempts stop after 6 minutes in total. The first look is ready once reading, the bill model and a first pass of checks on the lines as read are all done. These are the contract's starting values; NFR Design tunes them against the chosen reader's rate limits, but may not loosen NFR1 or NFR2 | NFR1, NFR2, D-US14 |
| D-CD16 | "25 MB" in FR4.4 means 25,000,000 bytes. Upload chunks are 4 MiB (4,194,304 bytes), under the 4.5 MB request-body limit of the working-assumption host, and are revisited when hosting is decided | FR4.4, OQ2 |

## Contracts

| # | Provider Unit | Consumer | Mechanism | Owner |
|---|---|---|---|---|
| C1 | family-ui (U8) | External: family's browser (public web) | REST over HTTPS, OpenAPI | family-ui |
| C2 | internal-ui (U11) | External: staff browser (builder and founder) | REST over HTTPS, OpenAPI | internal-ui |
| C3 | External: bill-reading service | bill-analysis (U4), through the adapter | Outbound adapter, shared schema | contracts (U1); each adapter implementation is in bill-analysis |
| C4 | External: identity provider | rules-access (U9) | Outbound sign-in, standard to be named in NFR Requirements | rules-access |
| C5 | accuracy-runner (U12) | test-set-quality (U10), through the internal tools | JSON file, shared schema | contracts (U1) |
| C6 | contracts (U1) | every unit | In-process shared schema: `Result`, error codes, IDs, `RuleSnapshot`, `SessionDataOwner`, `ScheduledJob`, `BetaHandoverSink` | contracts |
| C7 | session-privacy (U2) | family-ui (U8) | In-process interface | session-privacy |
| C8 | document-intake (U3) | family-ui (U8), session-privacy (U2), case-processing (U5) | In-process interface | document-intake |
| C9 | case-processing (U5) | family-ui (U8), session-privacy (U2) | In-process interface | case-processing |
| C10 | bill-analysis (U4) | case-processing (U5), family-ui (U8), session-privacy (U2), feedback-insights (U7), accuracy-runner (U12) | In-process interface | bill-analysis |
| C11 | findings-report (U6) | case-processing (U5), family-ui (U8), session-privacy (U2), feedback-insights (U7) | In-process interface | findings-report |
| C12 | feedback-insights (U7) | family-ui (U8), session-privacy (U2), test-set-quality (U10); its deletion job is run by case-processing's worker through C6 | In-process interface | feedback-insights |
| C13 | rules-access (U9) | case-processing (U5), findings-report (U6), test-set-quality (U10), internal-ui (U11), accuracy-runner (U12) | In-process interface; a rule-snapshot export file for the runner | rules-access |
| C14 | test-set-quality (U10) | internal-ui (U11); its `BetaHandoverSink` is called by document-intake (U3) through C6 | In-process interface | test-set-quality |

Every edge in the `unit-of-work-dependency.md` edge block is covered by one of C6 to C14. The "delete session data" calls from session-privacy to U3, U4, U5, U6 and U7 all go through `SessionDataOwner` (C6).

## Cross-Cutting Rules

These apply to every contract below.

- **Results, not exceptions (D-CD5).** Every operation in C6 to C14 returns `Result<T>`: either `{ ok: true, value }` or `{ ok: false, error: { code, reason } }`. Each contract lists its error codes. An unexpected failure inside a unit is returned as `INTERNAL`, with no bill content in `reason`.
- **Session scoping.** Every session-scoped operation takes a `sessionId` that has already been resolved and checked by family-ui through session-privacy (ADR-004). No unit reads the session cookie itself.
- **No bill content in logs or errors.** No `reason`, log line or error report contains page content, line descriptions, patient identifiers or amounts (FR2.3).
- **Money and dates.** Amounts cross every boundary as integer paise with currency INR. Dates cross as ISO 8601 calendar dates; times are shown in IST (NFR13). Functional Design may add types, but not change these two rules.
- **Pinned versions.** Any operation that depends on rules takes a `RuleSnapshot` (C6) and records its `ruleLibraryVersion` and `referenceDataVersions` (FR8.17, NFR6).
- **Time limits and retries.**

| Edge | Time limit | Retries | On final failure |
|---|---|---|---|
| Bill-reader adapter, per attempt (C3) | 120 s | up to 3, backoff 2 s, 4 s, 8 s with jitter; all attempts for one page stop at 6 min in total | page marked `READ_FAILED`; job continues with other pages; original still deleted (FR2.3) |
| Coordinator step: read (all pages of a job, up to 6 in parallel, D-CD15) | 4 min for typed or PDF bills; 8 min for photographed bills | none at step level (per-page retries above) | unread pages marked `READ_FAILED`; checks that need them record "could not run" (FR7.3) |
| Any store call inside a unit | 5 s | up to 3, backoff 100, 200, 400 ms | `STORE_UNAVAILABLE` returned to the caller |
| Coordinator step: build bill model | 60 s | none (deterministic) | step `FAILED`, retry offered (FR7.3) |
| Coordinator step: run checks | 60 s | none | step `FAILED`, retry offered |
| Coordinator step: build findings and report | 60 s | none | step `FAILED`, retry offered |
| Whole job | 15 min (NFR2) | — | job `TIMED_OUT`, completed steps kept, retry offered |
| Idle sweep (C7 `idleSweep`, D-CD13) | runs every 60 s | next run picks up anything missed | a missed run raises an alert; a session is never kept past 31 minutes idle |
| Session deletion, per owner (C6) | 10 s | up to 5, backoff 1 s doubling | alert raised; the session stays `ENDING` until every owner confirms (ADR-002) |
| Consented-record store at close (C12) | 10 s | up to 3 | record dropped, alert raised, deletion goes ahead (R-02 answer) |
| Beta hand-over (C6, C14) | 30 s | up to 3 | original deleted anyway, alert raised (R-03 answer) |

### Error code mapping

In-process operations return `{ code, reason }`. C1 and C2 return the same code with an HTTP status, and the response field is `message` (the plain reason, safe to show). Codes that never reach a browser are handled inside the server as shown.

| In-process code | Raised by | C1 or C2 code | HTTP |
|---|---|---|---|
| SESSION_INVALID | C7 | SESSION_INVALID | 401 |
| GATE_NOT_PASSED (consent or declarations missing) | C7 | GATE_NOT_PASSED | 403 |
| DECLARATION_INCOMPLETE | C7 | VALIDATION_FAILED | 422 |
| VALIDATION_FAILED | any | VALIDATION_FAILED | 422 |
| LIMIT_FILES, LIMIT_FILE_SIZE, LIMIT_PAGES | C8 | same | 409 (LIMIT_PAGES: 422 at completion) |
| UPLOAD_OFFSET_MISMATCH | C8 | same | 409 |
| CHECKSUM_MISMATCH | C8 | same | 422 |
| PASSWORD_REQUIRED, PASSWORD_WRONG | C8 | same | 422 |
| JOB_RUNNING | C9 | same | 409 |
| NOT_FOUND | any | same | 404 |
| STORE_UNAVAILABLE | any | same | 503 |
| READ_FAILED, READ_TIMEOUT, READ_REJECTED | C3, C10 | not an HTTP error: the page shows as failed in progress, and checks needing it show as "could not run" | — |
| CANCELLED | C9 | not an HTTP error: the session has ended, so the next request gets SESSION_INVALID | 401 |
| STORE_FAILED (consented record) | C12 | not an HTTP error: the record is dropped and an alert raised (D-CD13) | — |
| Job past 15 minutes | C9 | not an HTTP error: progress shows `timed-out` with a retry | — |
| NOT_SIGNED_IN | C13 | same | 401 |
| ROLE_DENIED | C13 | same | 403 |
| MISSING_PROVENANCE | C13 | same | 422 |
| PROMOTION_REQUIRED | C13 | PROMOTION_GATE_FAILED | 422 |
| PROMOTION_GATE_FAILED | C14 | same | 422 |
| SCHEMA_VERSION_UNKNOWN, UNLISTED_FIELD | C13, C14 | same | 422 |
| ORIGIN_REJECTED | route layer | same | 403 |
| INTERNAL, or any code a consumer does not know | any | INTERNAL | 500 |

## C1 Family public web API (family-ui)

All routes are route handlers under `/api/`. They are rendered per request and answer with `Cache-Control: no-store` (FR2.10). Every route resolves the session cookie through session-privacy and refuses with `401 SESSION_INVALID` when the session is missing or ended. Routes that need consent or declarations refuse with `403 GATE_NOT_PASSED` until those are recorded (US1.4 to US1.7). State-changing routes refuse a request whose `Origin` is not our own site with `403 ORIGIN_REJECTED` (D-CD8). Only real user actions count as activity; `GET /api/progress` never does (D-CD2, D-US13).

```yaml
openapi: 3.1.0
info:
  title: Hospital Bill Check - family API
  version: 1.0.0
servers:
  - url: /api
components:
  securitySchemes:
    sessionCookie:
      type: apiKey
      in: cookie
      name: hbc_session   # HttpOnly, Secure, SameSite=Lax; never in a URL (US7.9)
  schemas:
    Error:
      type: object
      required: [code, message]
      properties:
        code:
          type: string
          enum: [SESSION_INVALID, GATE_NOT_PASSED, ORIGIN_REJECTED, VALIDATION_FAILED, LIMIT_FILES, LIMIT_FILE_SIZE, LIMIT_PAGES, UPLOAD_OFFSET_MISMATCH, CHECKSUM_MISMATCH, PASSWORD_REQUIRED, PASSWORD_WRONG, JOB_RUNNING, NOT_FOUND, STORE_UNAVAILABLE, INTERNAL]
        message: { type: string, description: plain-language text safe to show; never contains bill content }
        limit: { type: integer, description: present for LIMIT_* codes, the limit that was hit }
    Relationship:
      type: string
      enum: [self, spouse, parent, child, other-family, authorised-representative, professional]
    BillStage:
      type: string
      enum: [still-in-hospital, at-discharge, already-paid]
    Progress:
      type: object
      required: [jobState, steps]
      properties:
        jobState: { type: string, enum: [queued, running, completed, failed, timed-out, cancelled] }
        steps:
          type: array
          items:
            type: object
            properties:
              step: { type: string, enum: [read, bill-model, checks, findings, report] }
              state: { type: string, enum: [pending, running, done, failed] }
        reportReady: { type: boolean }
        tooLong: { type: boolean, description: true when the job is past its expected time; drives the "This is taking too long" state (R-17) }
        firstLookReady: { type: boolean, description: "true once reading, the bill model and a first checks pass on the lines as read are done (D-CD15)" }
    Paise: { type: integer, description: money in paise, INR }
    ConfidentValue:
      type: object
      required: [value, confidence, confirmed]
      properties:
        value: { type: string, description: as shown to the user; dates are ISO 8601 }
        confidence: { type: number, minimum: 0, maximum: 1 }
        confirmed: { type: boolean }
    Case:
      type: object
      properties:
        hospitalName: { $ref: '#/components/schemas/ConfidentValue' }
        hospitalCity: { $ref: '#/components/schemas/ConfidentValue' }
        admissionDate: { $ref: '#/components/schemas/ConfidentValue' }
        dischargeDate: { $ref: '#/components/schemas/ConfidentValue' }
        treatmentType: { $ref: '#/components/schemas/ConfidentValue' }   # planned | emergency
        paymentMode: { $ref: '#/components/schemas/ConfidentValue' }     # cashless | reimbursement | self-pay
        insurerOrTpa: { $ref: '#/components/schemas/ConfidentValue' }
        billStage: { $ref: '#/components/schemas/BillStage' }
        billStageMismatch: { type: boolean, description: documents disagree with the stated bill stage (AC2.11.3) }
    CaseConfirmation:
      type: object
      description: only the fields the user confirms or corrects; unknown fields are refused
      properties:
        hospitalName: { type: string }
        hospitalCity: { type: string }
        admissionDate: { type: string, format: date }
        dischargeDate: { type: string, format: date }
        treatmentType: { type: string, enum: [planned, emergency] }
        paymentMode: { type: string, enum: [cashless, reimbursement, self-pay] }
        insurerOrTpa: { type: string }
        billStage: { $ref: '#/components/schemas/BillStage' }
    Line:
      type: object
      required: [lineId, originalDescription, category, netAmount, confirmed]
      properties:
        lineId: { type: string }
        sourcePage: { type: integer }
        originalDescription: { type: string }
        standardDescription: { type: string }
        category: { type: string, description: one of the 21 categories (FR6.7) }
        serviceDate: { $ref: '#/components/schemas/ConfidentValue' }
        quantity: { $ref: '#/components/schemas/ConfidentValue' }
        unitRate: { $ref: '#/components/schemas/ConfidentValue' }
        netAmount: { $ref: '#/components/schemas/ConfidentValue' }
        confirmed: { type: boolean }
    LineCorrection:
      type: object
      required: [field, newValue]
      properties:
        field: { type: string, enum: [description, serviceDate, quantity, unitRate, grossAmount, discount, tax, netAmount, category] }
        newValue: { type: string, description: amounts in paise as a decimal string; dates ISO 8601 }
    Checklist:
      type: object
      properties:
        present: { type: array, items: { type: string } }
        missing: { type: array, items: { type: string } }
        optional: { type: array, items: { type: string } }
        pagePrompts:
          type: array
          items:
            type: object
            properties:
              documentId: { type: string }
              fileId: { type: string, description: "optional for document-level prompts (document-intake CN-DI2)" }
              pageId: { type: string }
              pageNumber: { type: integer }
              prompt: { type: string, enum: [missing-page, duplicate-page, out-of-order, unreadable, read-failed, not-a-hospital-document, confirm-type, summary-bill] }
              missingPageNumbers: { type: array, items: { type: integer } }
              orderUsed: { type: array, items: { type: integer } }
    FirstLook:
      type: object
      properties:
        count: { type: integer }
        topics: { type: array, items: { type: string } }
    PlanAnswer:
      type: object
      required: [answer]
      properties:
        answer: { type: string, description: one of the fixed plan choices set in Functional Design }
security:
  - sessionCookie: []
paths:
  /session:
    post:
      summary: Start a session (sets the cookie). Idempotent for an existing live session.
      security: []
      responses: { '201': { description: session started }, '200': { description: existing session kept } }
    delete:
      summary: Discard everything (FR1.8). endSession with reason discarded; nothing is kept; the cookie is cleared.
      responses: { '202': { description: deletion started }, '401': { description: SESSION_INVALID } }
  /session/finish:
    post:
      summary: The "I'm done" step on the before-you-go screen. endSession with reason finished; the consented record is stored first when storage consent is yes (D-CD13)
      responses: { '202': { description: session ending }, '401': { description: SESSION_INVALID } }
  /session/keep-alive:
    post:
      summary: The "Keep going" button at 25 minutes; resets the idle timer (FR2.8)
      responses: { '204': { description: timer reset } }
  /session/status:
    get:
      summary: Idle state for the warning; read-only and not activity
      responses:
        '200':
          content:
            application/json:
              schema: { type: object, properties: { idleSeconds: { type: integer }, warn: { type: boolean }, paused: { type: boolean } } }
  /consent:
    post:
      summary: Record notice shown and processing consent, or decline (FR1.2, FR1.3, FR1.11)
      requestBody:
        content:
          application/json:
            schema: { type: object, required: [noticeShown, processingConsent], properties: { noticeShown: { type: boolean }, processingConsent: { type: boolean }, betaConsent: { type: boolean, description: closed beta only } } }
      responses: { '204': { description: recorded }, '422': { description: VALIDATION_FAILED } }
  /declaration:
    post:
      summary: Relationship and authority declarations (FR1.5 to FR1.7)
      requestBody:
        content:
          application/json:
            schema:
              type: object
              required: [relationship, authorisedToShare]
              properties:
                relationship: { $ref: '#/components/schemas/Relationship' }
                authorisedToShare: { type: boolean }
                patientIsMinor: { type: boolean }
                guardianDeclared: { type: boolean }
                adultConsentOrAuthorityDeclared: { type: boolean }
                patientDeceased: { type: boolean }
      responses: { '204': { description: recorded }, '422': { description: VALIDATION_FAILED, a required declaration is missing } }
  /storage-consent:
    post:
      summary: The optional storage choice after the report (FR1.4)
      requestBody:
        content: { application/json: { schema: { type: object, required: [keep], properties: { keep: { type: boolean } } } } }
      responses: { '204': { description: recorded } }
  /beta-consent:
    post:
      summary: The closed-beta answer, agree or decline, with the beta text's version ID; only while the beta switch is on (session-privacy change note CN-SP7)
      requestBody:
        content: { application/json: { schema: { type: object, required: [agree, betaTextVersion], properties: { agree: { type: boolean }, betaTextVersion: { type: string } } } } }
      responses: { '204': { description: recorded }, '409': { description: ANSWERS_LOCKED }, '422': { description: VALIDATION_FAILED } }
  /case/bill-stage:
    put:
      summary: Answer "When are you checking?" (US2.11)
      requestBody:
        content: { application/json: { schema: { type: object, required: [billStage], properties: { billStage: { $ref: '#/components/schemas/BillStage' } } } } }
      responses: { '204': { description: recorded }, '422': { description: VALIDATION_FAILED } }
  /uploads:
    post:
      summary: Announce a file before sending chunks; checks the file, size and page limits (FR4.4)
      requestBody:
        content:
          application/json:
            schema: { type: object, required: [fileName, sizeBytes, sha256, mediaType], properties: { fileName: { type: string }, sizeBytes: { type: integer, minimum: 1, description: "no schema maximum; over 25,000,000 bytes returns LIMIT_FILE_SIZE (D-CD16)" }, sha256: { type: string }, mediaType: { type: string } } }
      responses:
        '201':
          content: { application/json: { schema: { type: object, properties: { fileId: { type: string }, chunkSize: { type: integer, const: 4194304 } } } } }
        '409': { description: LIMIT_FILES (more than 20 files) or LIMIT_FILE_SIZE (over 25,000,000 bytes), with the limit named }
  /uploads/{fileId}:
    head:
      summary: How many bytes the server already has (resume after a drop or reload, D-US16)
      responses: { '200': { description: "header Upload-Offset carries the received byte count" } }
    patch:
      summary: Send the next chunk at the given offset
      parameters:
        - { name: Upload-Offset, in: header, required: true, schema: { type: integer } }
      requestBody: { content: { application/octet-stream: {} } }
      responses: { '204': { description: chunk stored }, '409': { description: UPLOAD_OFFSET_MISMATCH } }
    delete:
      summary: Remove a file (for example one flagged "not a bill")
      responses: { '204': { description: removed } }
  /uploads/{fileId}/complete:
    post:
      summary: Finish a file; the server checks the SHA-256 against the announced value
      responses: { '200': { description: file accepted }, '422': { description: "CHECKSUM_MISMATCH, LIMIT_PAGES (more than 60 pages in the session), or PASSWORD_REQUIRED (a protected PDF; the screen then asks for the password)" } }
  /uploads/{fileId}/password:
    post:
      summary: Unlock a protected PDF; the password is used once and never stored or logged (FR4.9)
      requestBody: { content: { application/json: { schema: { type: object, required: [password], properties: { password: { type: string } } } } } }
      responses: { '204': { description: unlocked }, '422': { description: "PASSWORD_WRONG (with attemptsLeft), or PASSWORD_ATTEMPTS_USED on the fifth wrong password (document-intake CN-DI2)" } }
  /uploads/{fileId}/type:
    put:
      summary: "Correct a file's document type (FR4.5); scope document (the default for a photo) sets every photo of its document, file this file only (document-intake CN-DI2)"
      requestBody: { content: { application/json: { schema: { type: object, required: [documentType], properties: { documentType: { type: string }, scope: { type: string, enum: [document, file] } } } } } }
      responses: { '204': { description: recorded } }
  /uploads/{fileId}/keep:
    post:
      summary: "Keep a file flagged \"This doesn't look like a hospital document\" (BR6.5; document-intake CN-DI2)"
      responses: { '204': { description: kept }, '404': { description: NOT_FOUND } }
  /pages/{pageId}/skip:
    post:
      summary: "Go on without a better copy of an unreadable or failed page (BR7.7; document-intake CN-DI2)"
      responses: { '204': { description: skipped }, '404': { description: NOT_FOUND } }
  /beta/reference-codes:
    get:
      summary: "Reference codes of originals handed to the closed beta and not yet confirmed shown; empty when the beta is off (BR8.5; document-intake CN-DI2)"
      responses: { '200': { content: { application/json: { schema: { type: object, required: [referenceCodes], properties: { referenceCodes: { type: array, maxItems: 80, items: { type: string } } } } } } } }
  /beta/reference-codes/shown:
    post:
      summary: "Confirm the listed reference codes were shown; only those are cleared (BR8.5; document-intake CN-DI2)"
      requestBody: { content: { application/json: { schema: { type: object, required: [referenceCodes], properties: { referenceCodes: { type: array, minItems: 1, maxItems: 80, items: { type: string } } } } } } }
      responses: { '204': { description: confirmed } }
  /probe/session:
    post:
      summary: "Probe only: start a synthetic, marked session behind the X-Probe-Token header from the secret store; NOT_FOUND without it (document-intake infrastructure-design review R-06)"
      responses: { '201': { description: probe session started }, '404': { description: NOT_FOUND } }
  /checklist:
    get:
      summary: Present, missing and optional documents, plus page prompts (FR4.6, FR4.7, FR4.10)
      responses:
        '200':
          content: { application/json: { schema: { $ref: '#/components/schemas/Checklist' } } }
  /processing:
    post:
      summary: Start processing (or re-run after an added document); queued in arrival order (US3.9)
      responses: { '202': { description: queued }, '409': { description: JOB_RUNNING } }
  /processing/retry:
    post:
      summary: Retry from the failed step (FR7.3)
      responses: { '202': { description: queued } }
  /progress:
    get:
      summary: Poll every 3 seconds; read-only; never counts as activity (D-CD2)
      responses:
        '200':
          content: { application/json: { schema: { $ref: '#/components/schemas/Progress' } } }
  /case:
    get:
      summary: Case details read from the documents, for confirmation (FR3.2)
      responses:
        '200':
          content: { application/json: { schema: { $ref: '#/components/schemas/Case' } } }
    put:
      summary: Confirm or correct case details; re-runs from the check step
      requestBody:
        content: { application/json: { schema: { $ref: '#/components/schemas/CaseConfirmation' } } }
      responses: { '202': { description: confirmed, re-run queued }, '409': { description: JOB_RUNNING }, '422': { description: VALIDATION_FAILED } }
  /lines:
    get:
      summary: Lines as read, unread lines, and items to confirm (FR5.6 to FR5.8, FR7.4)
      responses:
        '200':
          content:
            application/json:
              schema:
                type: object
                properties:
                  lines: { type: array, items: { $ref: '#/components/schemas/Line' } }
                  unreadLines: { type: array, items: { type: object, properties: { sourcePage: { type: integer }, reason: { type: string } } } }
                  toConfirm: { type: array, items: { type: string }, description: lineIds with low-confidence fields }
  /lines/{lineId}:
    patch:
      summary: Fix a line; recorded as a correction and re-runs from the check step (FR5.8)
      requestBody:
        content: { application/json: { schema: { $ref: '#/components/schemas/LineCorrection' } } }
      responses: { '202': { description: corrected, re-run queued }, '404': { description: NOT_FOUND }, '409': { description: JOB_RUNNING }, '422': { description: VALIDATION_FAILED } }
  /first-look:
    get:
      summary: Number of things worth a look and their topics only (D-US14)
      responses:
        '200':
          content: { application/json: { schema: { $ref: '#/components/schemas/FirstLook' } } }
        '409': { description: JOB_RUNNING, first look not ready }
  /report:
    get:
      summary: Report content for on-device rendering and PDF (FR10.1, FR10.2; ADR-007). The ReportContent schema is owned by findings-report and is fixed in its Functional Design, before family-ui's Code Generation starts
      responses: { '200': { description: ReportContent with rule and reference versions }, '409': { description: JOB_RUNNING, report not ready } }
  /findings/{findingId}/mark:
    put:
      summary: Will ask / Not pursuing (FR11.1)
      requestBody: { content: { application/json: { schema: { type: object, required: [mark], properties: { mark: { type: string, enum: [will-ask, not-pursuing] } } } } } }
      responses: { '204': { description: recorded } }
  /findings/{findingId}/rating:
    put:
      summary: Rate a finding with a fixed reason (FR12.1, D-US19)
      requestBody: { content: { application/json: { schema: { type: object, required: [rating], properties: { rating: { type: string, enum: [helpful, not-helpful, wrong] }, fixedReason: { type: string } } } } } }
      responses: { '204': { description: recorded } }
  /letters/{letterType}:
    get:
      summary: Generate a letter for the current findings; returned, never stored (FR9.4, ADR-007)
      responses: { '200': { description: letter text } }
  /plan:
    put:
      summary: '"What do you plan to do next" (FR12.2)'
      requestBody:
        content: { application/json: { schema: { $ref: '#/components/schemas/PlanAnswer' } } }
      responses: { '204': { description: recorded }, '422': { description: VALIDATION_FAILED } }
  /insurance-interest:
    post:
      summary: Add one to the anonymous Insurance Check total; counted once per session (FR12.4)
      responses: { '204': { description: counted or already counted } }
```

Not in C1 on purpose: no route returns an original file, and no route takes a report PDF back (ADR-007). No route or link carries a session or case ID in the URL (US7.9). No route sends anything to a hospital or insurer (FR11.3).

## C2 Internal tools API (internal-ui)

All routes sit under `/internal/api/`. The three `/auth/` routes are the only ones reachable without a staff session (D-CD14). Every other route requires a signed-in staff session and one of the roles in its `x-roles` list, checked through rules-access before any data is read. The roles are `ops`, `domain-admin` and `support` (FR15.2). Each access to test-set data is written to the access log (FR15.2). The Origin check (D-CD8) and `Cache-Control: no-store` apply as in C1. There is no route that searches for or opens a family's case (FR15.3).

```yaml
openapi: 3.1.0
info:
  title: Hospital Bill Check - internal tools API
  version: 1.0.0
servers:
  - url: /internal/api
components:
  securitySchemes:
    staffSession:
      type: apiKey
      in: cookie
      name: hbc_staff   # separate from the family cookie; issued after sign-in (C4)
  schemas:
    Error:
      type: object
      required: [code, message]
      properties:
        code: { type: string, enum: [NOT_SIGNED_IN, ROLE_DENIED, ORIGIN_REJECTED, VALIDATION_FAILED, MISSING_PROVENANCE, NOT_APPROVED, STEP_UP_REQUIRED, LIBRARY_BUSY, PROMOTION_GATE_FAILED, SCHEMA_VERSION_UNKNOWN, UNLISTED_FIELD, NOT_FOUND, RATE_LIMITED, STORE_UNAVAILABLE, INTERNAL] }
        message: { type: string }
security:
  - staffSession: []
paths:
  /auth/sign-in:
    get:
      summary: Start staff sign-in; redirects to the identity provider (C4). No staff session needed
      security: []
      responses: { '302': { description: redirect to the provider } }
  /auth/callback:
    get:
      summary: Receives the provider's response, verifies it, calls rules-access signIn (C13) and sets the hbc_staff cookie
      security: []
      responses: { '302': { description: signed in, redirect to the tools }, '303': { description: "any failure (CN-IU11): redirect to /internal/sign-in?reason=failed or ?reason=second-step (a refused step-up of the same live session: back to its page, CN-IU12), no body" } }
  /auth/step-up:
    get:
      summary: "Ask the provider for a fresh second factor for the current session (prompt=login, max_age=0); any signed-in role (CN-14, CN-15)"
      x-roles: [ops, domain-admin, support]
      responses: { '302': { description: redirect to the provider }, '401': { description: NOT_SIGNED_IN }, '429': { description: RATE_LIMITED } }
  /auth/sign-out:
    post:
      summary: End the staff session and clear the hbc_staff cookie; a Link header names the provider's end-session address when it has one (CN-15)
      responses: { '204': { description: signed out } }
  /health:
    get:
      summary: "Whether the process reaches its store; no data and no session (CN-14)"
      security: []
      responses: { '200': { description: the store answered }, '503': { description: STORE_UNAVAILABLE } }
  /accounts:
    get: { summary: "List staff accounts (name, roles, active); never the subject or issuer (BR9.4)", x-roles: [ops], responses: { '200': { description: accounts } } }
    post:
      summary: "Add a staff account; needs a recent second factor (BR9.4, BR9.5, NFR7.5)"
      x-roles: [ops]
      requestBody: { content: { application/json: { schema: { type: object, required: [displayName, issuer, subject, roles] } } } }
      responses: { '201': { description: added }, '401': { description: STEP_UP_REQUIRED } }
  /accounts/roles:
    put:
      summary: "Set an account's roles; the last active ops account keeps ops (BR9.7). The account ID is in the body"
      x-roles: [ops]
      requestBody: { content: { application/json: { schema: { type: object, required: [accountId, roles] } } } }
      responses: { '204': { description: roles set }, '401': { description: STEP_UP_REQUIRED } }
  /accounts/deactivate:
    post:
      summary: "Deactivate an account and end its sessions; never the last active ops account (BR9.6, BR9.7)"
      x-roles: [ops]
      requestBody: { content: { application/json: { schema: { type: object, required: [accountId] } } } }
      responses: { '204': { description: deactivated }, '401': { description: STEP_UP_REQUIRED } }
  /accounts/activate:
    post:
      summary: "Activate a deactivated account (BR9.4)"
      x-roles: [ops]
      requestBody: { content: { application/json: { schema: { type: object, required: [accountId] } } } }
      responses: { '204': { description: activated }, '401': { description: STEP_UP_REQUIRED } }
  /accounts/anonymise:
    post:
      summary: "Anonymise a deactivated account: name and subject replaced by former-<staffId>, staff ID kept, logged; needs a recent second factor (CN-16; NFR8.3)"
      x-roles: [ops]
      requestBody: { content: { application/json: { schema: { type: object, required: [accountId] } } } }
      responses: { '204': { description: anonymised }, '401': { description: STEP_UP_REQUIRED }, '422': { description: VALIDATION_FAILED, the account is active or already anonymised } }
  /rules/checks:
    get: { summary: "List checks with state and version", x-roles: [ops, domain-admin], responses: { '200': { description: checks } } }
  /rules/checks/{checkId}/state:
    put:
      summary: "Switch now: a check to shadow or off with a typed reason, proposed and approved in one action; needs a recent second factor. Live is refused here (PROMOTION_REQUIRED); use /promotions (ADR-006; CN-14, CN-16)"
      x-roles: [ops]
      requestBody: { content: { application/json: { schema: { type: object, required: [state, reason], properties: { state: { type: string, enum: [shadow, off] }, reason: { type: string, maxLength: 300 } } } } } }
      responses: { '200': { description: switched, the new library version }, '401': { description: STEP_UP_REQUIRED }, '422': { description: VALIDATION_FAILED } }
  /rules/reference-items:
    get: { summary: "Reference items, latest revision of each, a page at a time; the optional `list` query shows one list only (CN-IU8)", x-roles: [domain-admin, ops], responses: { '200': { description: items }, '422': { description: VALIDATION_FAILED, unknown list } } }
    post:
      summary: "Propose a change set of reference items (1 to 2,000 edits); refused without source, effective dates, owner and review date (FR14.2; CN-14, CN-16). A refusal lists the failing edits as problems"
      x-roles: [domain-admin]
      requestBody: { content: { application/json: { schema: { type: object, required: [edits, why, source] } } } }
      responses: { '202': { description: change proposed, with any keep-live warnings }, '422': { description: MISSING_PROVENANCE or VALIDATION_FAILED with problems } }
  /rules/catalogue-entries:
    get: { summary: "Catalogue entries, latest revision of each with value, provenance and revision, 200 a page; logged through authorize (CN-IU5)", x-roles: [domain-admin], responses: { '200': { description: entries } } }
    post:
      summary: "Propose a change set of catalogue entries (CN-14, CN-16)"
      x-roles: [domain-admin]
      requestBody: { content: { application/json: { schema: { type: object, required: [edits, why, source] } } } }
      responses: { '202': { description: change proposed }, '422': { description: MISSING_PROVENANCE or VALIDATION_FAILED with problems } }
  /rules/labelling-settings:
    get: { summary: "The labelling settings in force, with provenance and revision; logged through authorize (CN-IU5)", x-roles: [domain-admin], responses: { '200': { description: the settings }, '404': { description: NOT_FOUND, never set } } }
    put:
      summary: "Propose a change to the labelling settings (CN-14, CN-16)"
      x-roles: [domain-admin]
      requestBody: { content: { application/json: { schema: { type: object, required: [edits, why, source] } } } }
      responses: { '202': { description: change proposed }, '422': { description: MISSING_PROVENANCE or VALIDATION_FAILED with problems } }
  /rules/overdue:
    get: { summary: "Items whose review date has passed or whose owner is inactive (CN-14, CN-16)", x-roles: [ops, domain-admin], responses: { '200': { description: overdue items } } }
  /rules/changes:
    get: { summary: "Pending and past rule changes with who, what, why and source (NFR15)", x-roles: [ops, domain-admin], responses: { '200': { description: changes } } }
    post:
      summary: "Propose a change set of any item kinds, an edit or an import (1 to 2,000 edits); check edits need ops, other edits a domain admin (CN-16)"
      x-roles: [ops, domain-admin]
      requestBody: { content: { application/json: { schema: { type: object, required: [edits, why, source] } } } }
      responses: { '202': { description: change proposed }, '403': { description: ROLE_DENIED }, '422': { description: MISSING_PROVENANCE or VALIDATION_FAILED with problems } }
  /rules/changes/{changeId}:
    get: { summary: "One change with who, what, why and source, and a page of up to 200 of its edits, each with the value and provenance it replaces; logged through authorize (CN-IU4)", x-roles: [ops, domain-admin], responses: { '200': { description: the change and a page of edits }, '404': { description: NOT_FOUND } } }
  /rules/changes/{changeId}/approve:
    post:
      summary: "Approve a change; self-approval needs a reason and is logged (D-US18; BR3.3); needs a recent second factor; publishes a new library version"
      x-roles: [ops, domain-admin]
      requestBody: { content: { application/json: { schema: { type: object, properties: { selfApprovalReason: { type: string, maxLength: 300 } } } } } }
      responses: { '200': { description: approved, new library version }, '401': { description: STEP_UP_REQUIRED }, '409': { description: NOT_APPROVED, change already closed } }
  /rules/changes/{changeId}/withdraw:
    post:
      summary: "Withdraw a pending change: its proposer or ops (CN-16; BR2.6)"
      x-roles: [ops, domain-admin]
      responses: { '204': { description: withdrawn }, '404': { description: NOT_FOUND } }
  /rules/declaration-sync:
    post:
      summary: "The declaration sync as its own approval and library version, or none when nothing differs; needs a recent second factor (CN-16; BR4.2, BR4.3; R-21)"
      x-roles: [ops]
      responses: { '200': { description: counts added, retired and revived, and the new version when one was published }, '401': { description: STEP_UP_REQUIRED } }
  /rules/snapshot-export:
    get: { summary: "Download a rule snapshot file for the offline runner (C13); needs a recent second factor", x-roles: [ops], responses: { '200': { description: snapshot file with schemaVersion }, '401': { description: STEP_UP_REQUIRED } } }
  /test-bills:
    get: { summary: "List test bills with source and coverage fields and the caller's labelling status, never content; optional `state`, `source`, `realOnly` and `ownLabel` query filters (CN-IU7)", x-roles: [ops, domain-admin], responses: { '200': { description: bills }, '422': { description: VALIDATION_FAILED, unknown filter value } } }
    post: { summary: "Register a consented or synthetic test bill (FR16.2)", x-roles: [ops], responses: { '201': { description: registered } } }
  /test-bills/coverage:
    get: { summary: "The coverage report of the in-set bills against 300 (BR9.6; CN-40)", x-roles: [ops, domain-admin], responses: { '200': { description: coverage } } }
  /test-bills/{testBillId}:
    get: { summary: "One test bill with its state, coverage and redacted page numbers, never content (CN-40)", x-roles: [ops, domain-admin], responses: { '200': { description: the bill }, '404': { description: NOT_FOUND } } }
  /test-bills/{testBillId}/uploads:
    post: { summary: "Open a 24-hour upload of one redacted page in 4 MiB chunks (CN-TQ1; CN-40)", x-roles: [ops], responses: { '201': { description: upload opened }, '409': { description: REAL_BILLS_NOT_ALLOWED } } }
  /test-bills/{testBillId}/uploads/{uploadId}/chunks/{n}:
    put: { summary: "Put chunk n of an upload: 4 MiB at most; a repeat must have the same length (CN-TQ1; CN-40)", x-roles: [ops], requestBody: { content: { application/octet-stream: {} } }, responses: { '204': { description: chunk stored }, '422': { description: VALIDATION_FAILED } } }
  /test-bills/{testBillId}/uploads/{uploadId}/complete:
    post: { summary: "Complete an upload: quota, fingerprint and signature, the one-page PDF check (security-design 4; CN-40)", x-roles: [ops], responses: { '200': { description: page stored, with its SHA-256 }, '422': { description: VALIDATION_FAILED } } }
  /test-bills/{testBillId}/pages/{page}:
    get: { summary: "One redacted page's picture (image/png, sandboxed, inline); one access-log entry each; also while the bill awaits the identifier check (W4; CN-40)", x-roles: [ops, domain-admin], responses: { '200': { description: the page picture }, '404': { description: NOT_FOUND } } }
  /test-bills/{testBillId}/identifier-check:
    post: { summary: "Confirm no visible identifier, or report one (the bill is deleted); not the redactor (BR2.3; CN-40)", x-roles: [ops, domain-admin], responses: { '200': { description: in-set or deleted }, '409': { description: SAME_PERSON } } }
  /test-bills/{testBillId}/labelling:
    get: { summary: "The labelling data: pages, coverage, whether the other person submitted, and the caller's own label as a label envelope, never a lineId; logged (CN-IU2)", x-roles: [ops, domain-admin], responses: { '200': { description: labelling data }, '404': { description: NOT_FOUND } } }
  /test-bills/{testBillId}/label-draft:
    get: { summary: "The caller's own label draft, or revision 0 when none; logged (CN-IU3)", x-roles: [ops, domain-admin], responses: { '200': { description: the draft }, '404': { description: NOT_FOUND }, '409': { description: LABELS_COMPLETE } } }
    put: { summary: "Save the caller's label draft over the revision last read (0 creates only); at most 2 MiB; one access-log entry per staff session (CN-IU3)", x-roles: [ops, domain-admin], responses: { '200': { description: saved, with the new revision }, '409': { description: DRAFT_STALE or LABELS_COMPLETE }, '413': { description: DRAFT_TOO_LARGE } } }
    delete: { summary: "Discard the caller's label draft; none is not an error; logged (CN-IU3)", x-roles: [ops, domain-admin], responses: { '204': { description: discarded }, '404': { description: NOT_FOUND } } }
  /test-bills/{testBillId}/differences:
    get: { summary: "The differences between the two labels, once both exist (BR5.1; CN-40)", x-roles: [ops, domain-admin], responses: { '200': { description: differences }, '409': { description: LABELS_INCOMPLETE } } }
  /residency-decision:
    get: { summary: "Whether the founder's residency decision is in force, and its record (BR10; CN-40)", x-roles: [ops], responses: { '200': { description: the decision state } } }
    post: { summary: "Record the residency decision; ops with a recent second factor (BR10.1; CN-40)", x-roles: [ops], responses: { '201': { description: recorded }, '401': { description: STEP_UP_REQUIRED }, '409': { description: ALREADY_IN_FORCE } } }
  /test-set/health:
    get: { summary: "Answers ok or degraded for the test-set store and file area; no data and no session (CN-TQ7; CN-40)", security: [], responses: { '200': { description: ok }, '503': { description: degraded } } }
  /withdrawals:
    post: { summary: "Withdraw every bill of the consent a reference code names; ops with a recent second factor (BR6.6; CN-40)", x-roles: [ops], responses: { '200': { description: the withdrawals, each with its backup expiry }, '401': { description: STEP_UP_REQUIRED }, '404': { description: NOT_FOUND } } }
  /quarantine:
    get: { summary: "Beta originals awaiting redaction, never their content; ops only (BR2.5; CN-40)", x-roles: [ops], responses: { '200': { description: quarantined bills } } }
  /quarantine/{testBillId}/pages/{page}:
    get: { summary: "One page of a beta original (sandboxed, inline, never cached); one access-log entry each; ops only (BR2.5; CN-40)", x-roles: [ops], responses: { '200': { description: the page picture }, '404': { description: NOT_FOUND } } }
  /quarantine/{testBillId}/redaction:
    post: { summary: "Save the redaction of a beta original: the original is deleted and the bill awaits the check (BR2.6; CN-40)", x-roles: [ops], responses: { '200': { description: awaiting-check }, '404': { description: NOT_FOUND } } }
  /test-bills/{testBillId}/labels:
    get: { summary: "The caller's own label, or both once both exist, as label envelopes, never a lineId; logged (CN-IU2)", x-roles: [ops, domain-admin], responses: { '200': { description: labels }, '404': { description: NOT_FOUND } } }
    post:
      summary: "Submit one labeller's labels; the other labeller's labels and any AI output are never returned (FR16.7)"
      x-roles: [ops, domain-admin]
      responses: { '201': { description: stored } }
  /test-bills/{testBillId}/reconciliation:
    post: { summary: "Record the reconciliation with its reason (FR16.5)", x-roles: [ops, domain-admin], responses: { '201': { description: stored } } }
  /test-bills/{testBillId}/withdrawal:
    post:
      summary: "Withdraw a contributor's bill: delete original, labels and reconciliation; clear caches; record 30-day backup expiry (ADR-009)"
      x-roles: [ops]
      responses: { '202': { description: withdrawal recorded } }
  /accuracy-runs:
    get: { summary: "Imported accuracy runs, newest first, with real and since-withdrawn bills (BR7.5; AC9.3.2; CN-40)", x-roles: [ops, domain-admin], responses: { '200': { description: runs } } }
    post:
      summary: "Import an accuracy-runner result file (C5); refused on unknown schemaVersion or any unlisted field"
      x-roles: [ops]
      requestBody: { content: { application/json: {} } }
      responses: { '201': { description: imported }, '422': { description: SCHEMA_VERSION_UNKNOWN or UNLISTED_FIELD } }
  /accuracy-runs/{runId}:
    get: { summary: "One imported run with its per-check figures (BR7.5; CN-40)", x-roles: [ops, domain-admin], responses: { '200': { description: the run }, '404': { description: NOT_FOUND } } }
  /promotions:
    get: { summary: "Promotion records, newest first, each with its run's since-withdrawn bills (AC9.3.3; CN-40)", x-roles: [ops, domain-admin], responses: { '200': { description: records } } }
    post:
      summary: "Promote a check to live; needs a run with at least 10 bills with the error, 30 without, and the precision target met (FR16.12)"
      x-roles: [ops]
      requestBody: { content: { application/json: { schema: { type: object, required: [checkId, accuracyRunId], properties: { checkId: { type: string }, accuracyRunId: { type: string } } } } } }
      responses: { '201': { description: promotion record created, check set live }, '422': { description: PROMOTION_GATE_FAILED } }
  /promotions/{promotionId}:
    get: { summary: "One promotion record, settled first when pending 2 minutes or more (BR8.12; CN-40)", x-roles: [ops, domain-admin], responses: { '200': { description: the record }, '404': { description: NOT_FOUND } } }
  /dashboard:
    get: { summary: "Reading accuracy, precision by check, missed-issue rate, ratings from consented records (FR15.4)", x-roles: [ops, domain-admin], responses: { '200': { description: dashboard data } } }
  /exports:
    post: { summary: "Start an export of reconciled, in-set real bills for the offline runner; ops with a recent second factor (BR11.3; CN-TQ2; CN-40)", x-roles: [ops], responses: { '202': { description: building }, '401': { description: STEP_UP_REQUIRED }, '422': { description: EXPORT_TOO_LARGE } } }
  /exports/{exportId}:
    get: { summary: "An export's state, to the account that started it only (R-13; CN-TQ2; CN-40)", x-roles: [ops], responses: { '200': { description: the export }, '404': { description: NOT_FOUND } } }
  /exports/{exportId}/parts/{n}:
    get: { summary: "One part of a ready export (application/x-tar, attachment, never cached); part 1 needs a recent second factor (CN-TQ2; R-14; CN-40)", x-roles: [ops], responses: { '200': { description: the part }, '401': { description: STEP_UP_REQUIRED }, '404': { description: NOT_FOUND } } }
  /support-material:
    get: { summary: "Support material explaining data practices, as Markdown; no case lookup, no access-log entry (FR15.3; built by internal-ui, W23)", x-roles: [support, ops, domain-admin], responses: { '200': { description: support material } } }
  /access-log:
    get: { summary: "Access log entries, newest first; every reading is itself logged (BR11.6, BR11.7)", x-roles: [ops], responses: { '200': { description: entries } } }
```

## C3 Bill-reader adapter (outbound)

The only path for bill content to leave our system (ADR-005). An adapter implementation lives in bill-analysis, one per reading service, plus the recorded-output adapter for tests. Only services that have passed the data-processor check, under a no-training term, may be wired in (NFR19).

```yaml
shared-schema: BillReaderAdapter
schemaVersion: 1
owner: contracts
operation:
  name: readPage
  input:
    pageImage: bytes            # one page, already unlocked; never logged
    pageNumber: integer
    documentType: string        # from document-intake's classification
  output: "Result<PageReading>"
  timeLimitSeconds: 120
  retries: 3                    # backoff 2 s, 4 s, 8 s with jitter
  errors: [READ_TIMEOUT, READ_REJECTED, SERVICE_UNAVAILABLE, INTERNAL]
types:
  PageReading:
    readerName: string
    readerVersion: string
    pageNumber: integer
    pageOfPage: { current: "integer?", total: "integer?" }   # e.g. "Page 3 of 7" when printed
    legibility: number          # 0 to 1
    headerFields: [ReadValue]   # each with a field name, e.g. hospitalName, uhid, admissionDate
    lineItems: [ReadLine]
    totals: [ReadValue]
    dischargeSummaryFields: [ReadValue]
    unreadLines: [ { position: Position, reason: string } ]   # e.g. Hindi or regional script (FR5.6)
  ReadValue:
    field: string
    text: string                # as printed
    confidence: number          # 0 to 1 (FR5.7)
    position: Position
  ReadLine:
    cells: [ReadValue]          # description, code, quantity, unit, rate, gross, discount, tax, net, date, section
    position: Position
  Position:
    page: integer
    box: { x: number, y: number, w: number, h: number }   # fraction of page size
rules:
  - The adapter never writes page content, values or images to logs, error reports or temporary files.
  - A page that still fails after 3 retries is returned as READ_REJECTED or READ_TIMEOUT; the coordinator marks it READ_FAILED and continues.
  - Lakh and crore grouping is returned as printed text; parsing to paise happens in bill-analysis, not the adapter.
```

## C4 Identity provider (outbound sign-in)

rules-access signs staff in through an external identity provider (D-US4). The standard, provider and second factor are set in NFR Requirements. The contract fixed now:
- the provider returns a verified staff identity and nothing else;
- rules-access maps that identity to a `StaffAccount` and its roles, and issues the `hbc_staff` cookie (C2);
- the provider never receives family data.

## C5 Accuracy runner result file

Written on the offline machine by accuracy-runner (U12). It is carried to the internal tools and imported through `POST /internal/api/accuracy-runs` (C2). Only IDs and scores leave that machine (D-UG6, ADR-009).

```yaml
shared-schema: AccuracyRunResult
schemaVersion: 1
owner: contracts
additionalProperties: false     # the import refuses any field not listed here (D-CD7)
fields:
  schemaVersion: integer        # must equal a version the importer knows
  runId: string
  ranAt: string                 # ISO 8601 date-time
  readerName: string
  readerVersion: string
  promptOrModelVersion: string
  ruleLibraryVersion: string
  referenceDataVersions: { <list>: string }
  serviceApproved: boolean      # the reading service had passed the data-processor check
  perBill:
    - testBillId: string
      lineAccuracy: number      # 0 to 1
      format: { enum: [pdf, photo] }
  lineAccuracyPdf: number
  lineAccuracyPhoto: number
  perCheck:
    - checkId: string
      billsWithError: integer
      billsWithout: integer
      precision: number
      missedIssueRate: number
  coverage: { byState: object, byHospitalType: object, byProcedure: object, byFormat: object, byCaptureQuality: object }   # counts only
```

## C6 Shared contracts (contracts unit)

```yaml
shared-schema: Contracts
schemaVersion: 1
owner: contracts
types:
  "Result<T>":
    oneOf:
      - { ok: true, value: T }
      - { ok: false, error: { code: string, reason: string } }   # reason is plain and never carries bill content
  CommonErrorCodes: [NOT_FOUND, VALIDATION_FAILED, STORE_UNAVAILABLE, CANCELLED, INTERNAL]
  SessionId: string             # opaque, unguessable; resolved only by session-privacy
  Paise: integer                # money in paise, INR
  RuleSnapshot:
    schemaVersion: integer
    ruleLibraryVersion: string
    referenceDataVersions: { <list>: string }
    checks: [ { checkId: string, state: { enum: [live, shadow, off] }, thresholds: object } ]
    referenceItems: object
    catalogue: object
    labellingSettings: { complexCategories: [string], medicalNecessityIsComplex: boolean, complexValueThreshold: "Paise?" }
interfaces:
  SessionDataOwner:             # implemented by U3, U4, U5, U6, U7 (ADR-002; R-05 answer)
    deleteSessionData: { input: SessionId, output: "Result<{ deleted: true }>" }
    listSessionKeyedEntities: { output: [string] }   # used by the test that checks the deletion list is complete
  ScheduledJob:                 # R-01 answer (D-CD9); implemented by feedback-insights (3-month deletion, daily) and session-privacy (idle sweep, every 60 s, D-CD13)
    name: string
    schedule: string            # e.g. daily
    run: { output: "Result<{ processed: integer }>" }
  BetaHandoverSink:             # R-03 answer (D-CD10); implemented by test-set-quality; beta only
    acceptBetaOriginal: { input: { file: bytes, documentType: string, betaConsentId: string }, output: "Result<{ testBillId: string }>" }
```

## C7 to C14 In-process interfaces

Every operation returns `Result<T>` (C6), and every session-scoped operation takes a `SessionId` that family-ui has already checked. The error codes listed are added to the common ones.

```yaml
shared-schema: UnitInterfaces
schemaVersion: 1
C7_session-privacy:
  startSession: { output: "Result<{ sessionId: SessionId, isNew: boolean }>" }
  resolveSession: { input: { cookieValue: string }, output: "Result<{ sessionId: SessionId, gates: { noticeShown: boolean, processingConsent: boolean, declarationsComplete: boolean } }>", errors: [SESSION_INVALID] }
  recordConsent: { input: { sessionId, noticeShown, processingConsent, "betaConsent?" }, output: "Result<void>" }
  recordDeclaration: { input: { sessionId, relationship, authorisedToShare, "patientIsMinor?", "guardianDeclared?", "adultConsentOrAuthorityDeclared?", "patientDeceased?" }, output: "Result<void>", errors: [DECLARATION_INCOMPLETE] }
  recordStorageConsent: { input: { sessionId, keep: boolean }, output: "Result<void>" }
  touchActivity: { input: SessionId, output: "Result<void>" }          # real taps and typing only
  idleStatus: { input: SessionId, output: "Result<{ idleSeconds, warn, paused }>" }
  endSession:                    # the one way a session ends (D-CD13)
    input: { sessionId, reason: { enum: [finished, idle, discarded] } }
    output: "Result<{ ending: true }>"
    steps: [cancel the job (C9), store the consented record (C12) only when reason is finished or idle and storage consent is yes, ask every SessionDataOwner to delete, mark ended once all confirm]
  discardEverything: { input: SessionId, output: "Result<{ deletionStarted: true }>" }   # endSession with reason discarded
  idleSweep: ScheduledJob        # every 60 s on the worker: endSession(idle) for every session idle 30 min, skipping sessions whose report is being prepared (D-US13)
  implements: [ScheduledJob]
C8_document-intake:
  announceFile: { input: { sessionId, fileName, sizeBytes, sha256, mediaType }, output: "Result<{ fileId, chunkSize }>", errors: [LIMIT_FILES, LIMIT_FILE_SIZE] }
  receivedOffset: { input: { sessionId, fileId }, output: "Result<{ offset: integer }>" }
  appendChunk: { input: { sessionId, fileId, offset, bytes }, output: "Result<void>", errors: [UPLOAD_OFFSET_MISMATCH] }
  completeFile: { input: { sessionId, fileId }, output: "Result<void>", errors: [CHECKSUM_MISMATCH, LIMIT_PAGES, PASSWORD_REQUIRED] }
  unlockPdf: { input: { sessionId, fileId, password }, output: "Result<void>", errors: [PASSWORD_WRONG, PASSWORD_ATTEMPTS_USED] }   # PASSWORD_WRONG carries attemptsLeft (document-intake CN-DI2)
  setDocumentType: { input: { sessionId, fileId, documentType }, output: "Result<void>" }
  setBillStage: { input: { sessionId, billStage }, output: "Result<void>" }
  checklist: { input: SessionId, output: "Result<{ present, missing, optional, pagePrompts }>" }
  pagesToProcess: { input: SessionId, output: "Result<[{ fileId, pageId, pageNumber, documentType }]>" }   # for case-processing
  pageImage: { input: { sessionId, pageId }, output: "Result<bytes>" }                                     # for case-processing only
  recordReadResults: { input: { sessionId, pageId, readState, "legibility?", "pageOfPage?", "contentFound?", "printedTitle?" }, output: "Result<void>" }   # replaces recordPageQuality (document-intake CN-DI2)
  skipReupload: { input: { sessionId, pageId }, output: "Result<void>" }   # document-intake CN-DI2
  releaseOriginal: { input: { sessionId, fileId }, output: "Result<{ deleted: true }>" }   # after extraction, success or failure (FR2.3); beta sessions go through BetaHandoverSink first
  betaReferenceCodes: { input: SessionId, output: "Result<{ referenceCodes }>" }   # document-intake CN-DI2
  confirmBetaReferenceCodesShown: { input: { sessionId, referenceCodes }, output: "Result<void>" }   # document-intake CN-DI2
  markProbeSession: { input: SessionId, output: "Result<void>" }   # probe route only (document-intake infrastructure-design review R-06)
  implements: [SessionDataOwner]
C9_case-processing:
  startJob: { input: { sessionId, from: { enum: [read, checks] }, "onlyFileId?" }, output: "Result<{ jobId }>", errors: [JOB_RUNNING] }
  retryJob: { input: SessionId, output: "Result<{ jobId }>" }
  progress: { input: SessionId, output: "Result<Progress>" }   # same shape as C1 Progress
  isPreparing: { input: SessionId, output: "Result<boolean>" }  # pauses the idle timer (D-US13)
  cancel: { input: SessionId, output: "Result<void>" }
  registerScheduledJob: { input: ScheduledJob, output: "Result<void>" }   # worker start-up wiring (D-CD9)
  implements: [SessionDataOwner]
C10_bill-analysis:
  readPage: { input: { sessionId, pageId, pageImage, documentType, adapter }, output: "Result<ExtractionResult>", errors: [READ_FAILED] }
  buildBillModel: { input: { sessionId, snapshot: RuleSnapshot, billStage }, output: "Result<{ caseId, consistencyIssues }>" }
  applyCaseConfirmation: { input: { sessionId, fields }, output: "Result<void>" }
  applyLineCorrection: { input: { sessionId, lineId, field, newValue }, output: "Result<{ correctionId }>" }
  runChecks: { input: { sessionId, snapshot: RuleSnapshot }, output: "Result<{ checkRunId, outcomes: [CheckOutcome] }>" }   # deterministic for same lines and snapshot (NFR6)
  runChecksOnLabelled: { input: { labelledBill, snapshot: RuleSnapshot }, output: "Result<[CheckOutcome]>" }   # accuracy-runner only; no session
  viewCase: { input: SessionId, output: "Result<Case>" }
  viewLines: { input: SessionId, output: "Result<{ lines, unreadLines, toConfirm }>" }
  consentedExtract: { input: SessionId, output: "Result<{ case, lines, clinicalSummary }>" }   # for feedback-insights at close
  implements: [SessionDataOwner]
C11_findings-report:
  buildFindings: { input: { sessionId, outcomes: [CheckOutcome], snapshot: RuleSnapshot }, output: "Result<{ findingIds }>" }
  buildReport: { input: { sessionId, snapshot: RuleSnapshot }, output: "Result<{ reportId, revision }>" }
  firstLook: { input: SessionId, output: "Result<{ count, topics }>" }   # no class label, no rupee total (D-US14)
  reportContent: { input: SessionId, output: "Result<ReportContent>" }
  setMark: { input: { sessionId, findingId, mark }, output: "Result<void>" }
  generateLetter: { input: { sessionId, letterType }, output: "Result<{ text }>" }   # never stored (ADR-007)
  checkWording: { input: { text }, output: "Result<{ passes: boolean, problems }>" }   # the wording guard (FR13.2)
  consentedExtract: { input: SessionId, output: "Result<{ findings }>" }
  implements: [SessionDataOwner]
C12_feedback-insights:
  rateFinding: { input: { sessionId, findingId, rating, "fixedReason?" }, output: "Result<void>" }
  recordPlan: { input: { sessionId, answer }, output: "Result<void>" }
  addInsuranceInterest: { input: SessionId, output: "Result<{ counted: boolean }>" }   # counted once per session
  storeConsentedRecord: { input: SessionId, output: "Result<{ stored: true }>", errors: [STORE_FAILED] }   # called only by session-privacy's endSession (finished or idle, consent yes); failure means drop and alert (R-02 answer)
  groupedRatings: { output: "Result<object>" }   # consented records only (FR12.3), for test-set-quality
  deletionJob: ScheduledJob   # 3-month deletion, run by the worker (D-CD9)
  implements: [SessionDataOwner]
C13_rules-access:
  pinSnapshot: { output: "Result<RuleSnapshot>" }   # latest approved library version
  snapshotAt: { input: { ruleLibraryVersion }, output: "Result<RuleSnapshot>" }
  exportSnapshotFile: { output: "Result<bytes>" }   # for the offline runner
  loadSnapshotFile: { input: bytes, output: "Result<RuleSnapshot>", errors: [SCHEMA_VERSION_UNKNOWN] }   # used by accuracy-runner
  grievanceTimelines: { input: { ruleLibraryVersion }, output: "Result<object>" }   # for findings-report
  proposeChange: { input: { staffId, target, after, why, source }, output: "Result<{ changeId }>", errors: [MISSING_PROVENANCE] }
  approveChange: { input: { staffId, changeId }, output: "Result<{ ruleLibraryVersion }>" }
  setCheckLive: { input: { checkId, promotionRecordId }, output: "Result<void>", errors: [PROMOTION_REQUIRED] }   # only test-set-quality calls this
  signIn: { input: { verifiedIdentity }, output: "Result<{ staffId, roles }>", errors: [NOT_SIGNED_IN] }
  requireRole: { input: { staffId, role }, output: "Result<void>", errors: [ROLE_DENIED] }
  logAccess: { input: { staffId, action, targetType, targetId }, output: "Result<void>" }
C14_test-set-quality:
  registerTestBill: { input: { staffId, source, consent, coverageFields }, output: "Result<{ testBillId }>" }
  submitLabels: { input: { staffId, testBillId, labels }, output: "Result<void>" }   # never returns the other labeller's labels
  reconcile: { input: { staffId, testBillId, resolution, reason }, output: "Result<void>" }
  withdraw: { input: { staffId, testBillId }, output: "Result<{ withdrawalId }>" }
  importAccuracyRun: { input: { staffId, file: AccuracyRunResult }, output: "Result<{ accuracyRunId }>", errors: [SCHEMA_VERSION_UNKNOWN, UNLISTED_FIELD] }
  promote: { input: { staffId, checkId, accuracyRunId }, output: "Result<{ promotionId }>", errors: [PROMOTION_GATE_FAILED] }
  dashboard: { input: { staffId }, output: "Result<object>" }
  implements: [BetaHandoverSink]   # beta only; wired at start-up, removed at launch
```

## Contract Ownership Rules

- **Owner per spec.** The owner named in the Contracts table writes and changes its spec. contracts (U1) owns every shared type and interface in C3, C5 and C6.
- **Changes in one commit (D-CD4).** A change to an in-process contract (C6 to C14) lands in the same commit as every consumer's update, and the type check fails the merge otherwise.
- **Additive changes are safe.** Adding an optional field or a new operation needs no agreement. Consumers ignore fields they do not know.
- **Breaking changes need a note.** Removing or renaming a field, changing its meaning, or adding a required input needs a change note under "Change Notes" below, naming every consumer it affects.
- **Stored and file shapes are versioned.** The consented record, rule snapshots and C5 result files each carry `schemaVersion`. A reader refuses a version it does not know, and a writer never reuses a version number for a different shape.
- **External APIs (C1, C2).** These are versioned in their OpenAPI `info.version`. The family's browser always runs the matching release, so there is no separate public API version to keep alive.
- **Error codes are part of the contract.** Adding a code is additive, but a consumer must handle unknown codes as `INTERNAL`. Removing a code is a breaking change.

## Change Notes

Entered with the contracts unit (U1, Bolt 1) as its Functional Design requires (`construction/contracts/functional-design/functional-spec.md` section 11; BR4.4, D-CD4). No consumer code existed before this unit, so no consumer had to change existing code; each consumer builds against the shapes below.

| Note | Change | Kind | Consumers affected |
|---|---|---|---|
| CN-1 | C6 `ScheduledJob` gains a required `intervalSeconds` (60 to 86,400) that decides when the job runs; `schedule` stays as a label only; runs of one job never overlap (BR6.1, BR6.2) | Adding a required field: breaking | session-privacy (U2, idle sweep), feedback-insights (U7, deletion job), case-processing (U5, the worker that runs them) |
| CN-2 | C1 and C2 error `message` is the text-catalogue entry for the code, not the unit's reason; the unit's reason is never sent to a browser (BR1.6) | Changed meaning: breaking | family-ui (U8), internal-ui (U11); every unit, whose reasons become server-side only |
| CN-3 | C6 `SessionId` and every other ID become distinct typed IDs with a kind prefix; random IDs carry at least 128 bits; the wire form is still a string (BR3.1, BR3.2) | Narrowed type: breaking | every unit (U2 to U12) |
| CN-4 | C7 `idleSweep` also resumes every ENDING session from its recorded progress, and `endSession` never repeats a finished step (BR5.10) | Extended behaviour | session-privacy (U2), case-processing (U5, runs the sweep), feedback-insights (U7, never asked to store twice) |
| CN-5 | The error registry gains `NOT_IMPLEMENTED`, returned only by stand-ins, shown to a browser as `INTERNAL` (BR10.1, BR10.6) | Adding a code: additive | every unit's consumers (already handle unknown codes as INTERNAL) |
| CN-6 | Every SessionDataOwner refuses writes with `SESSION_INVALID` once deletion of the session has started (BR5.9) | Adding a code to owner operations: additive | document-intake (U3), bill-analysis (U4), case-processing (U5), findings-report (U6), feedback-insights (U7), and their callers family-ui (U8) and case-processing (U5) |
| CN-7 | C10 `readPage` gains the required inputs `fileId` and `pageNumber`, taken by case-processing from document-intake's `pagesToProcess`, which already returns both; `ReadPageInput` in `contracts/server/schemas/operations.ts` is updated and the case-processing stand-in passes both (bill-analysis functional-spec.md W1 and section 16). Entered with bill-analysis (U4), Bolt 2 | Adding a required input: breaking | case-processing (U5); the bill-analysis stand-in is replaced by U4 |
| CN-8 | Shapes owned by bill-analysis grow as its `functional-spec.md` section 16 lists: `ExtractionResult` (`state` gains `unreadable`; adds `legibility`, `pageOfPage`, `readerName`, `readerVersion`; Bolt 2), the session-keyed entity registry (BillDocument, PaymentReceipt and ImplantEvidence as children of Case; Bolt 2), then `ConsistencyIssue`, `CaseView`, `LineView`, `LinesView` and the ID kind `BillDocumentId` (prefix `bdc_`) with the bill model (Bolts 4 to 6), and `CheckOutcome` (`stateAtRun`, `reasonNotRun`, `missingInput`, `results`) with the checks (Bolts 7 to 10). Each part lands in the change that first uses it | Adding optional fields, enum values and registry entries: additive | case-processing (U5), findings-report (U6), family-ui (U8), session-privacy (U2, deletion list) |
| CN-9 | The allow-list logger gains four label fields, `checkId`, `reasonCode`, `readerName` and `readerVersion`, each kept only when the value check its provider registers through `registerLogValueValidator` accepts it, so the contracts unit never imports a provider (bill-analysis NFR Design R-10); the closed event list gains `reader.page.pdf.ok`, `reader.page.pdf.failed`, `reader.page.ocr.ok`, `reader.page.ocr.failed`, `reader.probe.ok`, `reader.probe.failed`, `reader.probe.left-out`, `reader.pool.process-replaced`, `reader.pool.unhealthy`, `bill_model.build`, `bill_model.lines`, `bill_model.unmatched`, `checks.run`, `key-ring.reloaded`, `key-ring.reload-failed`, `key-retirement.ran` and `key-retirement.key-destroyed` | Adding fields and events: additive | every unit's logs (unchanged fields); bill-analysis (U4) registers its value checks |
| CN-10 | A `reader-test` build profile: the skeleton's stand-ins with the self-hosted reader, in the reader test environment, on synthetic bills only. Its adapter allow-list is the approved-reader list's entries for the reader-test tier (`pdfjs-text`, `tesseract-js`, `paddleocr`); an adapter combining readers is named with `+` and every part must be listed. The recorded-output-only rule stays for `test` and `skeleton` (bill-analysis NFR Requirements R-10) | Adding a profile value: additive | the container (contracts), case-processing (U5), the reader-checks job |
| CN-11 | The money field policy lists `BillTotals.roundOff` as signed, because a round-off adjusts a bill total up or down (bill-analysis entities.md BillTotals, Q4 A); every other new money field of the bill model stays non-negative by default. Entered with bill-analysis (U4), Bolts 4 to 6, together with the CN-8 parts that land there: `ConsistencyIssue`, `CaseView` (admission and discharge times, `detailsConfirmed`, and the age band and gender for the consented extract only), `LineView` and the ID kind `BillDocumentId`, all optional fields or a new kind | Marking an unlisted field signed and adding optional fields: additive | findings-report (U6) and family-ui (U8), which read bill totals and the views |
| CN-12 | Entered with bill-analysis (U4), Bolts 7 to 10, together with the last CN-8 part: `CheckOutcome` gains the optional `stateAtRun`, `reasonNotRun` (the fixed list `CHECK_REASONS_NOT_RUN`), `missingInput` and `results`; the new shapes `CheckResult`, `LineRef` and `ReferenceUsed` (lists limited to `REFERENCE_LISTS`, BR6.12) hold keys, numbers and IDs only, never bill text (`facts` values are numbers, dates, instants or keys; `resultKey` is the check code and a SHA-256 of the line or document keys); the money field policy lists `CheckResult.billed` and `CheckResult.expected` as signed, because a printed or expected balance due can be a refund. The case-processing stand-in may pass the bill stage to `buildBillModel` (`billStageFor`), and the container accepts a test snapshot | Adding optional fields, shapes and signed fields: additive | case-processing (U5), findings-report (U6), which receives the outcomes unchanged and never shows a shadow one |
| CN-13 | Entered with rules-access (U9), Bolt 11. **C13 is reshaped** (`contracts/server/schemas/operations.ts`, `contracts/types/interfaces/units.ts`): `pinSnapshot` returns `{ snapshot, usedFallback }` (the one-hour fallback of the store-down case); `snapshotAt` and `grievanceTimelines` take a label `<number>.<yyyy-mm-dd>` (BR5.2) and `grievanceTimelines` returns a list of `{ step, days }`; `exportSnapshotFile` takes `{ staffId, staffSessionId? }` (ops, step-up, logged first); `proposeChange` takes a change set `{ staffId, edits (1 to 50,000), why, source, kind? }` instead of one target; `approveChange` takes an optional `selfApprovalReason` (required when the approver proposed the change) and `staffSessionId?`; `setCheckLive` takes `staffId` and `staffSessionId?` with the promotion record ID; `logAccess` takes the `outcome` and uses the fixed action and target-type lists; new operations `withdrawChange`, `listChecks`, `listChanges`, `listItems`, `listOverdue`, `signOut`, `authorize` (role check and access-log entry in one call), `addAccount`, `setRoles`, `deactivateAccount`, `activateAccount`, `listAccounts`, `readAccessLog`; `signIn` takes a verified identity `{ issuer, subject, strongSignIn }` and answers `{ staffId, staffSessionId, roles }`. **Two typed answers** are added to the error registry: `STEP_UP_REQUIRED` (401, browser code of the same name, a recent second factor is needed) and `LIBRARY_BUSY` (409, the library lock was not free in 30 s, try again). **The shared vocabulary and published shapes move to contracts with no change of meaning** (`contracts/server/vocabulary`, `contracts/server/schemas/snapshotContent.ts`): the 21 categories, device kinds, fee types, catalogue kinds, `DrugIdentity`, `AnalysisSettings`, `CatalogueEntryAsRead`, `KeywordRule`, `CatalogueContent` and `ReferenceItems`; bill-analysis re-exports them from the same import paths. `ReferenceItems` gains one optional field, `grievanceTimelines` (a list of `{ step, days }`, 1 to 365 days). **Declarations** (`contracts/server/declarations/checkDeclarations.ts`): the 33 `CheckDeclaration`s (no per-check threshold yet) and the `AnalysisSettingDeclaration` list; a test keeps them equal to bill-analysis's check list. **ID kinds** `StaffSessionId` (`sts_`) and `AccessLogId` (`alg_`), and the fixed lists of access-log actions (13) and target types (11). **Logger**: 17 rules-access events and the label field `changeKind` (kept only when its registered check accepts it, as CN-9). **Container**: `StandInContainer` gains `rulesAccess`, the real unit over an in-memory library, and case-processing can pin from it once per job (`pinFromRulesAccess`), recording the label and `rulesFallback` (`jobRules`); the stub snapshot stays the default | Reshaped operations and a changed return shape: breaking by shape, no consumer code existed beyond tests; the rest adds codes, kinds, lists and one optional field: additive | internal-ui (U11) and test-set-quality (U10), written against the new shapes; case-processing (U5, `usedFallback`); bill-analysis (U4, imports instead of defines) |
| CN-14 | Entered with rules-access (U9), Bolt 11, for the C2 routes that Bolts 12 and 13 build: `PUT /rules/checks/{checkId}/state` ("switch now") answers 200 with the new library version, because the change is approved in the same action (C2 showed 202) and carries the typed reason; the reference-items route becomes change-set based (a single item or a file); new routes for catalogue entries, labelling settings, overdue items, accounts, the step-up sign-in, and `GET /health` (touches the store, no session). The error codes `STEP_UP_REQUIRED` and `LIBRARY_BUSY` are added to the C2 error list now (`scripts/openapi/build.ts`; `openapi/internal-api.json` regenerated). The route handlers themselves arrive with Bolts 12 and 13 | Adding routes, a status and two codes: additive (the 200 for the state route replaces an unbuilt 202) | internal-ui (U11) |
| CN-15 | Entered with rules-access (U9), Bolt 12, with the C2 routes it builds (`units/rules-access/routes`, `app/internal/api/**`): `/auth/step-up` (GET, any signed-in role), `/health` (GET, no session), `/accounts` (GET, POST), `/accounts/roles` (PUT), `/accounts/deactivate` and `/accounts/activate` (POST), each account ID in the request body (`AddAccountBody`, `SetRolesBody`, `AccountRefBody` in `contracts/server/schemas/requests.ts`), never in a path; sign-out answers 204 with the provider's end-session address in a `Link` header, and a `STEP_UP_REQUIRED` answer names the step-up route in a `Link` header. **A new typed answer** `RATE_LIMITED` (429, raised by the route layer: 10 sign-in requests a minute per client address, 120 API requests a minute per session, NFR7.11), with the text `error.rate-limited`; it joins the C2 error list together with `STEP_UP_REQUIRED` and `LIBRARY_BUSY` (`scripts/openapi/build.ts`; `openapi/internal-api.json` regenerated). **Vocabulary**: `ACCESS_LOG_CHANNELS` (`web`, `command`). **Logger**: the events `accesslog.entry` (the audit copy) and `auth.sign-out`, the steps `access-log-relay` and `access-log-retention`, and the fields `accessLogId`, `entryAt`, `accessAction`, `accessTargetType`, `accessTargetId`, `accessOutcome` and `accessChannel`, each kept only when its registered check accepts it (as CN-9). **IDs**: `newSecretToken()` (256-bit, base64url) for the staff session token. **Container**: internal access is wired from `STAFF_*` settings (no provider configured means no one can sign in), seeds `SKELETON_STAFF_ACCOUNTS` in the skeleton and test profiles only, and registers the jobs `access-log-relay` (60 s, the JobRunner minimum) and `access-log-retention` (daily) | Adding routes, a code, a list, events, fields and jobs: additive | internal-ui (U11), which calls these routes; test-set-quality (U10), whose routes reuse the internal boundary; case-processing (U5), whose worker runs the two jobs |
| CN-16 | Entered with rules-access (U9), Bolt 13, with the C13 operations and C2 routes it builds (`units/rules-access/changes`, `units/rules-access/routes`, `app/internal/api/**`). **C13** (`contracts/server/schemas/operations.ts`, `contracts/types/interfaces/units.ts`): the new operations `switchCheckState` ("switch now": `SwitchCheckStateInput`, shadow or off with a typed reason of 1 to 300 characters, ops with step-up, answers the new library version), `syncDeclarations` (`SyncDeclarationsInput`, ops with step-up, answers `{ added, retired, revived, ruleLibraryVersion? }`) and `anonymiseAccount` (`AccountRefInput`, ops with step-up, a deactivated account only); `proposeChange` answers `{ changeId, warnings? }` (`ProposalWarning`: a live check kept live, R-15), and its refusal for bad edits carries `problems` (up to 100, by position; BR2.3). `EditTargetType` and `ItemEditInput` move to `requests.ts` and are re-exported from `operations.ts` unchanged. **C2**: `/accounts/anonymise` (POST, ops, the account ID in the body), `/rules/catalogue-entries` (POST), `/rules/labelling-settings` (PUT), `/rules/overdue` (GET), `/rules/changes` (POST), `/rules/changes/{changeId}/withdraw` (POST) and `/rules/declaration-sync` (POST); `CheckStateBody` gains the required `reason`; the change-set bodies `changeSetBodyFor(targetType)`, `ProposeChangeBody` (both 1 to 2,000 edits, `MAX_ROUTE_EDITS`) and `ApproveChangeBody` (`selfApprovalReason`); the change-set routes read bodies up to 4 MiB (`readJsonBody` takes an optional limit, 64 KiB by default as before); a refused change set's 422 body adds `problems` (position, key, field, reason) next to `code` and `message`; `/rules/snapshot-export` is built as a file download. **Vocabulary**: `ACCESS_LOG_MARKERS` (`anonymised`), the only marker an access-log entry may carry, on `account-deactivated` only. **Logger**: the events `library.change.withdrawn`, `library.check.switched`, `library.check.promoted` and `auth.account.anonymised`, and the field `accessMarker`, kept only when its registered check accepts it (as CN-9). **Launch profile** (rules-access internal, NFR7.11): `readStaffAuthSettings` refuses the launch profile when `STAFF_CLIENT_ADDRESS_HEADER` is not set, and sets `requireClientAddress`, with which the internal boundary refuses (`429 RATE_LIMITED`) a sign-in-limited request whose header is missing or over 64 characters instead of counting it in the shared bucket; the other profiles keep the shared bucket. Both bind only when the launch composition root builds internal access through `readStaffAuthSettings`, which no launch start path does yet (the stand-in container refuses the launch profile first, BR10.6). **Store**: migration `0004_changes.sql` adds the insert-only `check_promotions` table, the anonymised columns of `staff_accounts` and the `marker` column of `access_log` (`openapi/internal-api.json` regenerated) | Adding operations, routes, fields, a list, events and a table: additive; `CheckStateBody.reason` is a new required field of a route that was never built before this note | internal-ui (U11), which calls these routes; test-set-quality (U10), whose promotion calls `setCheckLive` and whose routes reuse the internal boundary |
| CN-17 | Entered with accuracy-runner (U12), Bolt 14 (code-generation Q5 A), so the offline runner reads and checks through bill-analysis's own entry point and never its internals. **C10** (`contracts/server/schemas/operations.ts`, `contracts/types/interfaces/units.ts`): a new interface `BillAnalysisAccuracy`, built by `createBillAnalysisAccuracy(reader?)` in `units/bill-analysis/index.ts`, with four operations: `checkLabelledBill` (`CheckLabelledBillInput`, the same input as `runChecksOnLabelled`; the same outcomes, with no store, vault or reader setup); `readAccuracyPage` (`ReadAccuracyPageInput`: page bytes, page number and document type) through bill-analysis's reader gateway, wired with a reader the caller supplies (`AccuracyReaderEngine`) on one of `ACCURACY_READER_TIERS` (`code-tests`, `reader-test`, `production-synthetic`; never the real-bill tier), answering `AccuracyPageReading` (state `read` or `unreadable`, reader name and version, legibility, header values, totals and line cells as read, and the count of unread lines; the six restricted header values are never returned, Indian-script lines are counted as unread, a page below the legibility minimum is `unreadable` with no values, nothing is stored or sealed; errors `VALIDATION_FAILED` for a refused page or no reader wired, `READ_FAILED` after the gateway's time limit and retries); and `isReaderApprovedForRealBills` (`ReaderApprovalInput`: reader name and exact version), answering `{ approved }` from bill-analysis's approved-reader list by the gateway's own real-bill rule; and `checkClasses` (code-generation Q8 B; no input), answering `AccuracyCheckClasses`: one `{ checkId, checkClass }` per check bill-analysis builds, sorted by check ID, where `checkClass` (`ACCURACY_CHECK_CLASSES`) is `likely-error` or `worth-asking` as the check's own definition says, and `no-class` when the definition gives neither (an "Explained" guidance check, or a `per-result` check whose class is decided per result), never a guess; the launcher's "stays in shadow" list uses it (below 90% for Likely error, below 75% for Worth asking), and test-set-quality needs the same source when it judges promotion. `BillAnalysis` and every existing operation are unchanged. **Logger**: the events `accuracy.run.started`, `accuracy.run.completed`, `accuracy.run.failed`, `accuracy.bill.scored`, `accuracy.bill.refused`, `accuracy.bill.failed`, `accuracy.cleanup`, `accuracy.summary.count`, `accuracy.summary.figure`, `accuracy.summary.check` and `accuracy.summary.result`; the fields `fraction` (0 to 1), `sha256` (64 hex characters) and `filePath` (an absolute path of letters, digits, spaces, `.`, `_`, `-` and `/` only, for the result file's printed path), and the labels `figure` and `runId`, each kept only when its registered check accepts it (as CN-9). No REST route changes, so the OpenAPI documents are not regenerated | Adding an interface, operations, schemas, events and fields: additive | accuracy-runner (U12), the only caller |
| CN-18 | Entered with accuracy-runner (U12), Bolt 14 (code-generation Q10 A; corrected after architecture review R-01), so the builder can export the rule snapshot an accuracy run reads from a throwaway database on the builder's machine, where no staff member can sign in. **C13 does not change**: no operation, input schema or type is added to `RulesAccess`, the facade or `contracts/`. The export is a builder set-up command only, `runSnapshotExport(store, access, { staffId }, env)` in `units/rules-access/setup/commands.ts`, beside `runLargeImport` and `runPause`; it takes the library store and access store connections directly and is reachable only by code that holds them (the builder's scripts), never through a `RulesAccess` object. What the code enforces, in order: (1) it refuses the launch profile and an unreadable build profile (`snapshotExportRefusal`, the same rule as the sample loader's; the other builder commands have no profile guard, so this guard is added for this command only); (2) its input is checked with a strict schema (`staffId` only; an unlisted field is `VALIDATION_FAILED`); (3) the named account must exist, be active and hold `ops` (BR10.3), else `ROLE_DENIED`; it has no session and so no step-up; (4) it pins the latest library version and writes the access-log entry first (action `export`, target type `rule-snapshot`, the library version as target, outcome `allowed`, channel `command`), and exports nothing when the entry cannot be written (BR11.1, BR11.2); (5) it answers the same bytes as `exportSnapshotFile` for the same library version. Errors are reported as `snapshot-export: refused (<code>)` with `ROLE_DENIED`, `VALIDATION_FAILED`, `NOT_FOUND`, `STORE_UNAVAILABLE` or `INTERNAL`. Nothing in the code checks that the connections are the set-up role's; that rests on who holds the set-up credentials (NFR7.10). `npm run accuracy:snapshot` (`scripts/accuracy/snapshot.ts`) calls it as the throwaway database's first ops account, made with the set-up path's `createFirstAccount` and a made-up identity no provider knows. `exportSnapshotFile` and every existing operation are unchanged: the web export still needs `ops` and a fresh second factor. No REST route changes, so the OpenAPI documents are not regenerated | None to C13 (a builder set-up command in rules-access only) | accuracy-runner (U12) through `accuracy:snapshot`, the only caller |
| CN-19 | Entered with findings-report (U6), code generation (findings-report functional-spec section 15; R-10, R-24). **C11** (`contracts/server/schemas/operations.ts`, `contracts/server/schemas/reportContent.ts`, `contracts/types/interfaces/units.ts`): `buildFindings` input adds required `run { checkRunId, purpose (first-look or full), ruleLibraryVersion }` and `billDetails` (`ReportBillDetailsInput`: documents, totals as printed, the could-not-be-assessed amount, at most 20,000 lines; no patient identifiers); its output becomes `{ findingIds, revision }` (R-10). `buildReport` input becomes `{ sessionId, checkRunId, revision, snapshot }` with `revision` a positive whole number: it completes exactly the revision `buildFindings` returned and never resolves "the building revision for a check run" (R-10). `FirstLook` adds optional `totalBilled`, `advancesPaid`, `balanceDue` and `largestCategories` (R-24; an old first look still parses). `reportContent` input becomes `ReportContentInput { sessionId, audience { patientDeceased }, includeDisputePack }`. `ReportContent` is replaced by the functional-spec section 14 shape, `schemaVersion` 1 (the skeleton stub, kind `stand-in-test-report`, stays as `StubReportContent` for the stand-in until findings-report plan Step 19). `LetterType` takes the five values `itemised-bill-request`, `billing-query-list`, `implant-package-request`, `revised-bill-or-refund`, `grievance-escalation`; `generateLetter` input adds optional `audience` and its output is `GeneratedLetter { letterType, title, body, disclaimer, text, contentVersion }`. `checkWording` returns `{ passes, problems: WordingProblem[] }`, `WordingProblem { kind: banned-term or withholding-phrase, term, start, end }`; it becomes a pure function family-ui bundles for the browser. `consentedExtract` findings are typed (`ConsentedFinding`, BR14.2). `FindingId` formation becomes derived (HMAC-SHA-256 of the group key keyed by the session ID), an exception to contracts rule 3.2; the wire form is unchanged. The session-keyed registry's `ReportContent` entry becomes `ReportRevision` (children `ReportBillDetails`, `WithheldFinding`), and `FirstLookSummary` is added. `/report` and `/first-look` OpenAPI documents regenerated for the additive `FirstLook` fields | Breaking (change note): input shapes, output shapes and the letter list | case-processing (U5), family-ui (U8), feedback-insights (U7), session-privacy (U2); the findings-report and case-processing stand-ins, kept on the stub shapes until findings-report plan Step 19 |
| CN-20 | Entered with findings-report (U6), code generation. **C10**: `CheckResult` adds optional `lineShares` (line ID to paise; each share at most its line's net amount, the rest is the result's unallocated difference, BR3.1, R-11), filled by every check; `BillAnalysis` adds `reportDetails(sessionId)`, answering `ReportBillDetailsInput` (no patient name, UHID or other identifiers, NFR8.4; `NOT_FOUND` across sessions). Both are filled in `units/bill-analysis/checks/` and `views/`, which are in the check-logic digest, so any real-bill release needs a new approved accuracy run | Additive | case-processing (U5), findings-report (U6) |
| CN-21 | Entered with findings-report (U6), code generation (R-26). **C13** (`contracts/server/schemas/snapshotContent.ts`, `contracts/server/vocabulary/vocabulary.ts`): `GrievanceTimeline.step` becomes the enum `GRIEVANCE_STEP_KEYS`: `billing-desk`, `patient-relations`, `medical-superintendent`, `state-authority`, `nppa`, `consumer-commission`. A snapshot step outside the six is refused; the synthetic rules-access timelines fixture moves to the keys | Breaking (change note) for snapshot content | rules-access (U9), findings-report (U6) |
| CN-22 | Entered with findings-report (U6), code generation (CN-IF2, R-17). A new interface `FindingClassifier` (`contracts/types/interfaces/units.ts`): `classify({ outcomes, billDetails, snapshot })` answering `{ findings: ClassifiedFinding[] }` (check ID, group key, class, confidence, route, line IDs, amount, unallocated difference; no wording, no session), built on the same grouping, money, class and route modules as `buildFindings`. Code review R-05 (2026-12-09): it also applies the same withholding checks that need no wording as `buildFindings` (missing profile, no line shares on a charge, no evidence, no required reference, an amount that is not its shares plus its unallocated difference), through one shared function, so a finding the report withholds before its wording is never scored | Additive | accuracy-runner (U12) |
| CN-23 | Entered with findings-report (U6), code generation (security-design section 9; plan Q1 A). **Logger** (`contracts/server/log/events.ts`, `logger.ts`): the events `report-build-completed`, `report-build-failed`, `report-publish-refused`, `report-content-served`, `report-content-failed`, `first-look-served`, `letter-generated`, `finding-withheld`, `timeline-missing` and `letter-wording-failed`, named as the design writes them; the validated labels `fieldName`, `templateId`, `stepKey`, `runPurpose` and `letterType`, each kept only when findings-report's registered check accepts it; and the number fields `lineCount`, `findingCount`, `withheldCount` and `revision`. None carries bill content | Additive | contracts logger, operations dashboards |
| CN-24 | Entered with feedback-insights (U7), code generation (CN-FI1). **C12** (`contracts/types/interfaces/units.ts`): the `consented-record-deletion` job runs every 60 s (`intervalSeconds` 60, schedule "every minute"), not daily; each record is deleted 90 days from its storing hour | Behavioural | job runner (deployment), feedback-insights (U7) |
| CN-25 | Entered with feedback-insights (U7), code generation (CN-FI2, widened). **Session-keyed registry** (`contracts/server/registry/sessionKeyed.ts`): `RecordWriteToken` and `FeedbackRateCount` are added for feedback-insights, so the unit owns five session-keyed entities (`FindingRating`, `PlanAnswer`, `InterestClickFlag`, `RecordWriteToken`, `FeedbackRateCount`) and session deletion covers them (BR4.3) | Additive | session-privacy (deletion list), feedback-insights (U7) |
| CN-26 | Entered with feedback-insights (U7), code generation (CN-FI3). **C12** (`contracts/server/schemas/operations.ts`, `contracts/types/interfaces/units.ts`): a new operation `clearRating(ClearRatingInput { sessionId, findingId }): Promise<Result<void>>`; **C1**: `DELETE /findings/{findingId}/rating` answering 204 (Step 11) | Additive | family web (U1), feedback-insights (U7) |
| CN-27 | Entered with feedback-insights (U7), code generation (CN-FI4). **C1, C12** (`contracts/server/vocabulary/feedback.ts`, `contracts/server/schemas/requests.ts`, `operations.ts`): `PlanBody.answer` becomes the `PlanChoice` enum (five codes) and `RatingBody.fixedReason` the `RatingReason` enum (nine codes, each with its rating); a reason with `helpful`, or a reason of another rating, is refused. The vocabulary sits outside the check-logic digest | Breaking (change note) for request bodies | family web (U1), feedback-insights (U7) |
| CN-28 | Entered with feedback-insights (U7), code generation (CN-FI5). **C12** (`contracts/server/schemas/shapes.ts`, `contracts/types/shapes.ts`): `groupedRatings` answers the strict `GroupedRatings` shape (threshold 5, total records or `hidden`, the groups of at least 5 records, and an "Other" group) in place of an untyped record | Breaking (change note) for the output type | internal tools (U10), feedback-insights (U7) |
| CN-29 | Entered with feedback-insights (U7), code generation (CN-FI6). **Logger** (`contracts/server/log/logger.ts`): `registerLogValueValidator(unit, label, accepts)` keeps one check per unit and label; a value passes if any registered check for that label accepts it, and registering again replaces only that unit's check. Every caller is updated in the same change (D-CD4) (Step 4) | Breaking (change note) for the logger signature | bill-analysis (U5), findings-report (U6), rules-access (U9), accuracy-runner (U12), feedback-insights (U7) |
| CN-30 | Entered with feedback-insights (U7), code generation (CN-FI7). **C10** (`contracts/types/interfaces/units.ts`, `contracts/server/schemas/shapes.ts`): `BillAnalysis.consentedExtract` answers a typed `clinicalSummary` (`ConsentedClinicalSummary`: `procedures`, `diagnoses` as matched standard names, at most 10 each, and the `proceduresNotOnList`, `diagnosesNotOnList` counts); the diagnoses and procedures as read never leave bill-analysis. The term matching is filled in `units/bill-analysis/views/` (in the check-logic digest), so a new approved accuracy run is needed before a real-bill release | Breaking (change note) for the output type | bill-analysis (U5), feedback-insights (U7) |
| CN-31 | Entered with feedback-insights (U7), code generation (CN-FI8). **C13** (`contracts/server/vocabulary/vocabulary.ts`, `contracts/server/schemas/snapshotContent.ts`): `REFERENCE_LISTS` gains `procedure-term` and `diagnosis-term`, whose items are `ClinicalTerm` (key, standard name, synonyms); `ReferenceItems` gains optional `procedureTerms` and `diagnosisTerms`. The check-logic digest changes | Additive | rules-access (U9), bill-analysis (U5) |
| CN-32 | Entered with feedback-insights (U7), code generation (CN-FI9). **C12**: `storeConsentedRecord` answers `StoreConsentedRecordOutput`, `{ stored: true }` or `{ stored: false, reason: "nothing-to-store" }` | Breaking (change note) for the output type | session-privacy (U3), feedback-insights (U7) |
| CN-33 | Entered with feedback-insights (U7), code generation (CN-FI10). **C1**: the four feedback routes (rate, clear rating, plan, insurance interest) may answer `RATE_LIMITED` (429) after 60 calls a minute per session | Additive | family web (U1) |
| CN-34 | Entered with feedback-insights (U7), code generation (CN-FI11). **C12**: two time-limit exceptions: the consented-record store attempt makes no inner retries (each call has the 5 s limit), and the quality view runs one query with a 15 s limit and no retry, answering `INTERNAL` on time-out with no partial counts | Behavioural | session-privacy (U3), internal tools (U10) |
| CN-35 | Entered with feedback-insights (U7), code generation (CN-FI12). **Contracts store** (`contracts/server/store/guardedSessionStore.ts`): a new owner-level asynchronous `GuardedSessionStore` (`markClosed`, `isClosed`, `deleteSession`, `entity<T>()` with `putIfOpen`, `insertIfAbsentIfOpen` answering the stored value and whether this call inserted it, `incrementIfOpen` answering `Result<number>`, `removeIfOpen`, `find`, `list`) and its in-memory implementation; every operation has a deadline and answers `STORE_UNAVAILABLE` when it is reached; a repeated `markClosed` keeps the first close (Step 6) | Additive | feedback-insights (U7); later owners may adopt it |
| CN-36 | Entered with feedback-insights (U7), code generation (NFR Design review-02 R-05). **Late-write guard** (`contracts/server/guard/lateWriteGuard.ts`). Changed signatures, exactly: (1) new `LateWriteGuard.closeWithin(sessionId, { deadlineAt, clock }): Promise<Result<{ drained: boolean }>>`, which records the local marker (a second call keeps the first) and resolves when no write is in flight or at the deadline, answering `{ drained: false }` at the deadline; (2) `FeedbackInsightsStandIn` is deleted, with its synchronous `isClosed` (Step 11). No other signature or caller changes: the synchronous guard API stays, so the document-intake and case-processing stand-ins are unchanged. The guarded store (CN-35) is the only authority on "deletion has started" across processes | Additive | feedback-insights (U7) |
| CN-37 | Entered with feedback-insights (U7), code generation. **Route boundary** (`contracts/server/routes/boundary.ts`): an optional `rateLimit(sessionId, container)` hook that runs after the session check and before the body is read, and an optional `maxBodyBytes` passed to `readJsonBody`. Existing routes pass neither and are unchanged (Step 11) | Additive | family web routes (U1), feedback-insights (U7) |
| CN-38 | Entered with feedback-insights (U7), code generation (plan Q5 A). **Logger** (`contracts/server/log/events.ts`, `logger.ts`): the events `feedback.call` (validated label `feedbackOperation`, error code, duration) and `record-store.gauges` (count fields `pastDue5m`, `pastDue1h`, `recordCount`, `groupRowCount`, `storeBytes`, `cleanupAgeHours`, `clockOffsetSeconds`), and the reason code `clock-out-of-bounds` registered by feedback-insights. A store attempt writes no line on success or on nothing-to-store (Step 4) | Additive | operations (alerting), feedback-insights (U7) |
| CN-39 | Entered with test-set-quality (U10), code generation Steps 3 and 41 (functional-spec section 10). **C14** (`contracts/server/schemas/operations.ts`, `contracts/types/interfaces/units.ts`, `contracts/types/errors.ts`, `contracts/server/errors/registry.ts`): additive operations `registerSyntheticSet`, `recordResidencyDecision`, `readResidencyDecision`, `createUpload`, `putChunk`, `completeUpload`, `readPage`, `confirmIdentifierCheck`, `readLabellingData`, `readLabels`, `readDifferences`, `coverageReport`, `withdrawByReferenceCode`, `listQuarantine`, `readQuarantinePage`, `completeRedaction` (Groups 1 and 2) and `importAccuracyRun`, `listAccuracyRuns`, `readAccuracyRun`, `promote`, `listPromotions`, `readPromotion`, `startExport`, `readExport`, `readExportPart` (Group 3, in place of `exportForRun`); strict typed inputs for `registerTestBill.consent`, `submitLabels.labels` and `reconcile.resolution`; `dashboard` answers the typed `TestSetDashboard` (breaking by shape for internal-ui only, which had no consumer yet). New error codes `REAL_BILLS_NOT_ALLOWED`, `BETA_OFF`, `SAME_PERSON`, `LABELS_COMPLETE`, `LABELS_INCOMPLETE`, `ALREADY_RECONCILED`, `ALREADY_IN_FORCE` (Bolt 24) and `RUN_BILLS_INVALID`, `ALREADY_IMPORTED`, `SERVICE_NOT_APPROVED`, `PROMOTION_GATE_FAILED`, `EXPORT_TOO_LARGE` (Bolt 26). `withdrawResidencyDecision` is not built (no requirement calls it in this build) | Additive | internal-ui (U11), accuracy-runner (U12) |
| CN-40 | Entered with test-set-quality (U10), code generation Group 1 (Step 22), recorded early by founder decision so the Group 1 commit passes the OpenAPI check. **C2**: the Bolt 24 test-set routes `/test-bills/coverage`, `/test-bills/{testBillId}`, the chunked page upload (`/uploads`, `/uploads/{uploadId}/chunks/{n}`, `/uploads/{uploadId}/complete`; CN-TQ1), `/test-bills/{testBillId}/pages/{page}`, `/identifier-check`, `/differences`, `/residency-decision` (read and record) and the session-free `/test-set/health` (CN-TQ7); and, with code generation Group 2 (Step 36), the Bolt 25 routes `/withdrawals` (by reference code), `/quarantine`, `/quarantine/{testBillId}/pages/{page}` and `/quarantine/{testBillId}/redaction`, next to the already listed `/test-bills/{testBillId}/withdrawal`.; and, with code generation Group 3 (Step 52), the Bolt 26 routes `/accuracy-runs` (import a C5 file of at most 4 MiB, and list), `/accuracy-runs/{runId}`, `/promotions` (promote, ops with a recent second factor, and list), `/promotions/{promotionId}` (settled first when pending 2 minutes or more), `/dashboard`, `/exports` (start, ops with a recent second factor; CN-TQ2), `/exports/{exportId}` and `/exports/{exportId}/parts/{n}` (`application/x-tar`, attachment, recorded only after a whole send, R-14). Every route keeps the Origin check on writes, `no-store` and the roles of BR11.2, and a refusal may carry the bounded `details` of CN-50. Completed at Step 59 | Additive | internal-ui (U11), operations |
| CN-41 | Entered with test-set-quality (U10), code generation Step 33. **C6 `BetaHandoverSink`** (`contracts/types/interfaces/c6.ts`): `acceptBetaOriginal` answers `{ testBillId, referenceCode }`, the reference code shown once to the family to ask for withdrawal later (BR3.3); the answer type is derived from its schema | Additive | document-intake (U3), family-ui (U8) |
| CN-42 | Entered with test-set-quality (U10), code generation Steps 3 and 41 (functional-spec section 10; CN-TQ5). **C13 access log** (`contracts/server/vocabulary/accessLog.ts`, `migrations/0005_test_set_access.sql`): target types `export`, `promotion`, `consent` and `residency-decision`, and the action `download` for the start of an export archive download | Additive | rules-access (U9), internal-ui (U11) |
| CN-43 | Entered with test-set-quality (U10), code generation Step 41 (CN-TQ5). **C13** (`operations.ts`, `units.ts`, rules-access gate and facade): `authorize` takes an optional `stepUp: { withinSeconds }` (1 to 600 s) with the caller's `staffSessionId`; without a second factor in that window it answers `STEP_UP_REQUIRED` and writes no entry. A new read `checkAccess` (with `stepUpWithinSeconds`) runs the same role, session and step-up checks with no access-log entry; an ESLint rule lets only test-set-quality's `export/` call it | Additive | rules-access (U9), test-set-quality (U10) |
| CN-44 | Entered with test-set-quality (U10), code generation Step 41 (functional-spec section 10; BR8.11; RF1 A). **C13** new read `promotionBasis({ checkId, sinceVersion })` answering `{ versionInForce, lastNonPromotionVersion, changedSinceRun, checkState, promotionRecordId? }` from the store, never a pinned snapshot; `changedSinceRun` ignores promotion-kind versions; the rules-access stores gain `checkState` and `latestNonPromotionVersion` | Additive | rules-access (U9), test-set-quality (U10) |
| CN-45 | Entered with test-set-quality (U10), code generation Steps 41 and 42 (CN-TQ6; FD review-02 R-14). **C13 `setCheckLive`** takes `expectedVersionInForce`, compared inside the library lock; a different version answers `LIBRARY_CHANGED` and changes nothing. The contracts result now matches the built code (the new version label), with its lock test in the same commit | Additive | rules-access (U9), test-set-quality (U10) |
| CN-46 | Entered with test-set-quality (U10), code generation Steps 41 and 42 (functional-spec section 10; Q6 A). **Contracts declarations** (`contracts/server/declarations/checkDeclarations.ts`): each `CheckDeclaration` gains `checkClass` (`likely-error`, `worth-asking`, `no-class`), with a drift test against bill-analysis's check classes | Additive | bill-analysis (U4), rules-access (U9), test-set-quality (U10) |
| CN-47 | Entered with test-set-quality (U10), code generation Step 3 (BR4.7). **Contracts IDs** (`contracts/types/ids.ts`, `contracts/server/ids/kinds.ts`, `contracts/server/ids/testSetLineId.ts`): new kinds `UploadId` (`upl_`), `ContributorConsentId` (`ccn_`) and `ExportId` (`exp_`), and the derived test-set line ID `testSetLineId` | Additive | test-set-quality (U10), internal-ui (U11) |
| CN-48 | Entered with test-set-quality (U10), code generation Steps 3, 34 and 48. **Logger** (`contracts/server/log/events.ts`): the `test-set.*` events (requests, registration, uploads, renders, labels, reconciliation, health, withdrawals, beta hand-over, redaction, file deletes, jobs, gauges, imported runs, promotions, exports), the alerts `alert.test-set.quarantine-past-due`, `withdrawal-incomplete`, `promotion-pending`, `export-stale` and `export-failed`, and the five job steps `test-set-quarantine-sweep`, `test-set-withdrawal-retry`, `test-set-render`, `test-set-promotion-settle` and `test-set-export-build`; counts, states, codes and IDs only | Additive | test-set-quality (U10), operations |
| CN-49 | Entered with test-set-quality (U10), code generation Step 34. **Contracts jobs** (`contracts/server/jobs/jobDriver.ts`): `startJobDriver` calls the job runner every interval without awaiting the previous call, so a 10-minute hourly job never holds back the one-minute jobs | Additive | test-set-quality (U10), operations |
| CN-50 | Entered with test-set-quality (U10), code generation Steps 21 and 52. **rules-access internal boundary** (`units/rules-access/routes/boundary.ts`): a file reply (`bytes`, content type, filename, `inline` or `attachment`, and `onComplete`, called only after the last byte was read, R-14), a binary request body with a size limit, and a refusal's bounded `details` (`shortfalls`, `sizeBytes`, `testBillIds`) passed through to the response body | Additive | rules-access (U9), test-set-quality (U10), internal-ui (U11) |
| CN-51 | Entered with test-set-quality (U10), code generation Step 3 (Q7 A). **Contracts** `LabelledBillValidator` (`contracts/types/interfaces/units.ts`): `(value: unknown) => Result<unknown>`, bound by the container to bill-analysis's strict `parseLabelledBill`, so contracts do not depend on bill-analysis | Additive | bill-analysis (U4), test-set-quality (U10) |
| CN-52 | Entered with test-set-quality (U10), code generation Steps 3 and 4 (Q8 A). **Contracts vocabulary** (`contracts/server/vocabulary/testSet.ts`): the runner lists test-set-quality shares with accuracy-runner (formats, capture qualities, bill features, coverage label and page-file patterns, sources, states, bill types, deletion kinds, shortfalls, the synthetic notice), each with a drift test against accuracy-runner | Additive | accuracy-runner (U12), test-set-quality (U10) |
| CN-IU1 | Entered with internal-ui (U11), code generation Step 7 (internal-ui functional-spec W1, section 9). **C13** (`contracts/server/schemas/operations.ts` `ResolveStaffSessionInput`, `contracts/types/interfaces/units.ts` `ResolvedStaffSession`, rules-access facade): the new read `resolveStaffSession({ staffCookie? })` answers `{ staffId, staffSessionId, displayName, roles }`, or `NOT_SIGNED_IN` (no cookie, or an unknown, ended, idle, expired or deactivated session; a cookie that does not parse) or `STORE_UNAVAILABLE` (the store could not be read, so the page fails closed and never loops through sign-in). It touches the 30-minute idle clock and writes no access-log entry. Used only by internal-ui's page guard, through `getContainer().rulesAccess` | Adding an operation: additive | internal-ui (U11) |
| CN-IU2 | Entered with internal-ui (U11), code generation Step 11 (functional-spec W9, W10, section 9; NFR8.3 (3)). **C2**: `GET /test-bills/{testBillId}/labelling` over the existing `readLabellingData` and `GET /test-bills/{testBillId}/labels` over the existing `readLabels` (ops, domain admin, `no-store`, logged by the unit's `authorize`). Both answer stored labels in the label envelope's shape (`{ labeller, submittedAt, frozen, label }`, the label converted by test-set-quality's `toLabelEnvelope`: positions instead of `lineId`s), so no `lineId` reaches the browser; `readLabels` still answers the caller's own label only until both exist | Adding routes: additive | internal-ui (U11) |
| CN-IU3 | Entered with internal-ui (U11), code generation Steps 9 to 11 (functional-spec W9, section 9; security-design section 9; NFR8.3; BR4.2, BR4.3). **Error codes**: `DRAFT_STALE` (409) and `DRAFT_TOO_LARGE` (413) in the registry, `ErrorCode`, `BrowserErrorCode` and the text catalogue. **C14**: `readLabelDraft(TestBillRefInput)` answers `LabelDraftView` (`revision` 0 and no draft when none), `saveLabelDraft(SaveLabelDraftInput)` (`staffSessionId`, `revision`, the loose `LabelDraft` of at most `LABEL_DRAFT_MAX_BYTES` = 2 MiB) answers `{ revision, savedAt }`, `discardLabelDraft(TestBillRefInput)`; each refuses `LABELS_COMPLETE` once both labels are in and `NOT_FOUND` when the bill is not in the set. Revision 0 creates only and `n` replaces revision `n` only, else `DRAFT_STALE`. A read and a discard write one access-log entry each; a save checks the role with `checkAccess` and writes one entry per staff session and bill (`loggedForSession`). **Store**: migration `0005_label_drafts.sql` (`ts_label_draft`, unique on bill and labeller, deleted with the bill by cascade, with its content on withdrawal; job role sees only `saved_at` for the 30-day sweep); the draft is deleted with `submitLabels` and the freeze in the same transaction. **C2**: `GET`, `PUT` (body limit 4 MiB) and `DELETE /test-bills/{testBillId}/label-draft` (Origin check on writes, `no-store`) | Adding codes, operations, a table and routes: additive | internal-ui (U11) |
| CN-IU4 | Entered with internal-ui (U11), code generation Step 8 (functional-spec section 9; R-01). **C13**: the new read `readChange({ staffId, changeId, after?, limit? })` (`ReadChangeInput`; types `ChangeDetail`, `ChangeEdit`, `ChangeEditBefore`) answers the change as `listChanges` lists it and a page of at most 200 of its edits, each with its position (from 0), target, operation, `beforeRevision`, the value and provenance of the revision it replaces or ends (absent for an add), the proposed `after` and `endOn`; `after` is the last position of the previous page. Ops and domain admin, through `authorize` (one `read` entry naming the change; a role refusal logged as `role-denied`). **Store**: `RulesAccessStore.revisionsByNumber` (in-memory and PostgreSQL) reads revisions by exact number. **C2**: `GET /rules/changes/{changeId}` (`no-store`) | Adding an operation, a store read and a route: additive | internal-ui (U11); accuracy-runner (U12), whose refusing rule store gains the new read |
| CN-IU5 | Entered with internal-ui (U11), code generation Step 8 (functional-spec section 9; R-02). **C13**: `listCatalogueEntries(ListInput)` answers each catalogue entry's latest revision with value, provenance and revision, 200 a page; `readLabellingSettings({ staffId })` (`ReadLabellingSettingsInput`) answers the labelling settings in force with provenance and revision, or `NOT_FOUND` when never set. Both domain admin (the role of the matching write), through `authorize` (`list` and `read` entries, target type `other`; a role refusal logged). **C2**: `GET /rules/catalogue-entries` and `GET /rules/labelling-settings`, with the unit running the role check so the refusal is logged | Adding operations and routes: additive | internal-ui (U11) |
| CN-IU6 | Entered with internal-ui (U11), code generation Step 3 (internal-ui security-design section 16; NFR Design R-12, R-15). **Contracts**: the browser-safe module `contracts/shared/library/` (no `server-only` import): `vocabulary.ts` (`CATEGORIES`, `Category`, `DEVICE_KINDS`, `FEE_TYPES`, `CATALOGUE_KINDS`, `REFERENCE_LISTS`, `GRIEVANCE_STEP_KEYS`, `GrievanceStepKey`), `ids.ts` (`ID_KINDS`, `idPattern`, the pattern constants, `NAMED_PART_MAX` and a branded `StaffId` schema), `dates.ts` (`calendarDate`), `analysisSettings.ts` (`ANALYSIS_SETTING_DECLARATIONS`, `SETTING_TYPES`) and `values.ts` (`REFERENCE_VALUES`, `referenceValueSchema`, `analysisSettingSchema`, `LISTS_WITH_UNIT`, the key and value schemas, `PROVENANCE_FIELDS`, `Provenance`, `splitReferenceKey`). The old files re-export every moved name, so behaviour is unchanged; `idSchema` and `ids` stay server-only, built on the shared `ID_KINDS`. `contracts/shared/format/` holds `formatRupees`, `groupIndian`, `formatIstDateTime` and `formatIstDate` (R-16), re-exported by findings-report. **Check-logic digest**: `contracts/shared/library/vocabulary.ts` joins `LOGIC_PATHS` because it now defines `CATEGORIES` (a one-time digest change; no approved accuracy run exists yet). ESLint refuses server, unit and app imports in `contracts/shared/**` | Moving names behind re-exports: additive | internal-ui (U11); rules-access (U9), bill-analysis (U4), findings-report (U6), which import through the old paths unchanged |
| CN-IU7 | Entered with internal-ui (U11), code generation Step 11 (functional-spec W9 step 1, section 9; NFR Requirements R-04, R-15). **C14**: `ListTestBillsInput` gains optional `state`, `source`, `realOnly` (consented and beta only) and `ownLabel` (`missing` or `submitted`, for the caller), applied in the store's query (`TestSetTx.listBills` filter; in-memory and PostgreSQL), so a filtered page is still up to 200 rows; each listed `TestBillSummary` gains `labelling: { ownSubmitted, otherSubmitted }` (store read `labelStatus`), never naming the other labeller or carrying a label value. **C2**: `GET /test-bills` takes the four as query fields (documented in the generated OpenAPI parameters); still one read, logged once | Adding optional fields: additive | internal-ui (U11) |
| CN-IU8 | Entered with internal-ui (U11), code generation Step 8 (security-design section 12). **C13**: `listItems` takes `ListItemsInput` (the list input plus an optional `list`, one of `REFERENCE_LISTS`; an unknown list is `VALIDATION_FAILED`), applied in the store's `listLatest` as a key prefix (in-memory and PostgreSQL). Like the other library lists, it writes no access-log entry. **C2**: `GET /rules/reference-items` takes `list` as a query field (documented in the generated OpenAPI parameters) | Adding an optional field: additive | internal-ui (U11) |
| CN-IU9 | Entered with internal-ui (U11), code generation Step 6 (security-design section 3; review R-14). rules-access's `internalBoundary()` defines a frozen, non-enumerable, read-only `INTERNAL_BOUNDARY_ROLES` property (a registered symbol) on each handler, holding the spec's roles; `internalBoundaryRoles(handler)` reads it. A test compares every built handler's roles with its operation's `x-roles` | Adding a read-only property: additive | internal-ui (U11) tests; test-set-quality (U10), whose routes use the same boundary |
| CN-IU11 | Entered with internal-ui (U11), code generation Step 19 (founder decision 2026-12-23, review finding 5b; functional-spec W2 step 2, AC10.2.4). `GET /auth/callback` is a browser navigation, so it never answers a JSON error: every failure (a refused, expired or replayed provider answer, no active account, a missing second factor, a rate limit, bad input or an unexpected fault) answers `303 See Other` to `/internal/sign-in?reason=<code>`, with no body. The codes are a closed list in `contracts/shared/auth/signInReasons.ts`: `second-step` for a known, active account whose token named no second factor, and `failed` for everything else, so the page never says which check failed. The Location is built from the error code only; provider text, tokens, emails and the incoming address are never echoed. The login cookie is still cleared, no staff cookie is set, `no-store` and the security headers stay, and the refusal entries are written as before. A refused step-up of a session that has ended (or that belongs to another session) also lands on the sign-in page with `failed`; a refused step-up of the same live session goes back to its page instead (CN-IU12). The sign-in page reads `reason`, draws the text of a listed code, and the generic text for any other value without drawing it. The boundary gains an optional `failureRedirect` (rules-access `internalBoundary()`); OpenAPI documents the 302 and the 303 only. CN-IU10 is taken by Infrastructure Design. |
| CN-IU12 | Entered with internal-ui (U11), code generation Group 2 (Steps 20 to 27; plan row D4). Three additive changes in rules-access (U9), no new unit dependency. (1) `GET /rules/checks` rows also carry `checkClass` (`likely-error`, `worth-asking` or `no-class`) from the check's declaration in `contracts/server/declarations/checkDeclarations.ts`, so the promote page can show the precision target the promotion gate applies (W17 step 2, BR5.1); a stored check with no declaration has no `checkClass`. (2) The sign-in and step-up return path (`safeReturnPath`) takes an internal page path of up to four segments of 1 to 64 letters, digits, `_` or `-` and at most 80 characters, so pages with an ID in their path (a check, a change, a test bill) can be returned to; `/internal/api` and anything with a query, fragment, `..`, doubled slash or backslash still go to Home. (3) A refused step-up (functional-spec W3 step 6) whose sealed login cookie names the same live staff session answers `303` back to its page, with the login cookie cleared and the session and its second factor unchanged; the page shows the action again and its prompt. A refused step-up whose session has ended, or that names another session, still goes to `/internal/sign-in?reason=failed` (CN-IU11). |
| CN-IU13 | Entered with internal-ui (U11), code generation Group 3 (Steps 31 to 39; plan Q4). Additive, browser-safe, no new unit dependency and no change to any server contract. `contracts/shared/testSet/testSet.ts` holds copies of the test-set lists and limits the internal pages check in the browser: the formats, capture qualities and `qualityFitsFormat`, bill types, sources, states, bill features, the coverage-label, cell-field, reference-code, version-label and SHA-256 patterns, the synthetic notice, the 4 MiB chunk, the 60-page and 25 MB page limits, the 2 MiB draft limit, the settlement limits, and the field lists of `TestBillCoverage`, `NewConsentInput`, `RegisterSyntheticSetInput`, `LabelEnvelope` (with its page lines, cells, issue labels and line positions) and `SettlementInput`. The server copies in `contracts/server/vocabulary/testSet.ts` and `contracts/server/schemas/operations.ts` are not changed (they are in the logic digest, which stays `1b976e2e…`), so `tests/unit/contracts/shared/testSet.test.ts` compares every value and field list with the server schema, and a change on either side fails the automatic checks. The API stays the authority; the copies only save a round trip. |
| CN-CP1 | Entered with case-processing (U5), code generation Steps 3, 15 and 16 (case-processing functional-spec section 10; Q1 A). **C10** (`contracts/server/schemas/operations.ts` `RunChecksAnswer`, `contracts/types/interfaces/units.ts`, `units/bill-analysis/checks/runner.ts`, `units/bill-analysis/index.ts`): the `runChecks` answer adds `purpose` (`first-look` or `full`), the value bill-analysis already decides with `purposeOf` and stores (its BR6.6); case-processing passes it to `buildFindings` and never decides it itself (case-processing BR3.5). The check-logic digest changed once (Step 15), so a real-bill release needs a new approved accuracy run | Additive | bill-analysis (U4), case-processing (U5), accuracy runner (U12, digest) |
| CN-CP2 | Entered with case-processing (U5), code generation Steps 3 and 19 (functional-spec section 10; Q4 A; BR2.3). **C9**: `startJob` from `bill-model` or `checks`, or from `read` with `onlyFileId`, while a job is queued or running, is accepted as a held follow-up and answers the held job's `jobId`; `JOB_RUNNING` stays only for a start from `read` with no file. C1 `PUT /case` and `PATCH /lines/{lineId}` therefore drop `JOB_RUNNING` from their documented errors when family-ui builds them | Behavioural (fewer refusals) | family-ui (U8), document-intake (U3) and bill-analysis (U4) change routes |
| CN-CP3 | Entered with case-processing (U5), code generation Steps 3 and 15 (BR3.2, BR6.2). **C8** (`contracts/server/schemas/operations.ts` `PageSource`, `PageToProcess`, `PagesToProcessAnswer`; `units/document-intake/reading/pages.ts` `pageSourceOf`): `pagesToProcess` items add `source` (`pdf` or `image`), from the file's format document-intake already holds (its document's kind while the format is unknown), for the 8-minute read budget and the 10-minute first-look expectation; the answer is a strict list of at most 60 pages | Additive | document-intake (U3), case-processing (U5) |
| CN-CP4 | Entered with case-processing (U5), code generation Steps 3, 19 and 27 (BR2.6, BR2.9). **C9 and C1 errors** (`contracts/types/interfaces/units.ts`, `openapi/family-api.json`): `startJob` answers `VALIDATION_FAILED` (bad input, or nothing to read), `SESSION_INVALID` (deletion started), `JOB_RUNNING` (first start only), `STORE_UNAVAILABLE` (including `pagesToProcess`'s) and `INTERNAL`; `retryJob` answers `NOT_FOUND`, `JOB_RUNNING`, `VALIDATION_FAILED` (nothing to retry), `SESSION_INVALID`, `STORE_UNAVAILABLE` and `INTERNAL`. C1 `POST /processing` documents 202 (empty body), 401, 403, 409 `JOB_RUNNING`, 422 and 429 `RATE_LIMITED`; `POST /processing/retry` is built (`x-skeleton` `implemented`) and documents 202 (empty body), 401, 403 `GATE_NOT_PASSED` or `ORIGIN_REJECTED`, 404 `NOT_FOUND`, 409 `JOB_RUNNING`, 422 and 429; `GET /progress` adds 429; every route keeps 503 `STORE_UNAVAILABLE` | Additive (codes already in the registry) | family-ui (U8) |
| CN-CP5 | Entered with case-processing (U5), code generation Steps 3, 25 and 45, as extended by the NFR Design (observability-design section 5; monitoring-design "Good-call ratio"). **Closed log and alert lists** (`contracts/server/log/events.ts`, `logger.ts`): the events `job.queued`, `job.claimed`, `job.resumed`, `job.timed-out`, `job.failed`, `job.first-look`, `job.report-ready` and `scheduled-job.lock-lost`; the gauges `case-processing.queue` (`count` queued jobs, `durationMs` oldest queued age), `case-processing.running`, `case-processing.workers`, `case-processing.calls` and `case-processing.bad-calls` (`count` only, sent only for a minute with calls); the validated labels `billKind`, `jobKind` and `fromStep`; `case-processing` joins `LOG_VALUE_UNITS` and registers value checks for `reasonCode` (`STEP_FAILED`, `STEP_TIMEOUT`, `JOB_TIMEOUT`, `INTERRUPTED`, `RULES_UNAVAILABLE`, `INTERNAL`, `SESSION_INVALID`), `step`, `billKind`, `jobKind` and `fromStep`; `ALERT_EVENTS` adds `alert.case-processing.queue-age`, `alert.case-processing.build-step-failed`, `alert.case-processing.job-interrupted` and `alert.case-processing.registration-failed`. The other nine alerts are rules on these events in `monitoring/alerts/case-processing.yml`, not events | Additive | operations, findings-report (U6) alert need |
| CN-CP6 | Entered with case-processing (U5), code generation Step 27, as extended (reliability-design section 7; Q8 A). **C1 change routes queue the follow-up on the server** (`contracts/standins/familyApi.ts`): once processing has started (`progress` not `NOT_FOUND`), upload complete and password unlock call `startJob` from `read` with that file, remove file, bill stage and document type from `bill-model`, after the change succeeded; a failed `startJob` is answered with its code. `POST /processing` keeps no request body and starts only the first run. `PUT /case` and `PATCH /lines/{lineId}` are still `notBuilt`; family-ui adds the call from `checks` when it builds them. document-intake's and bill-analysis's handlers are unchanged | Behavioural | family-ui (U8) |
| CN-CP7 | Entered with case-processing (U5), code generation Steps 11 and 55 (infrastructure-design cicd-pipeline section 4; Q2 A; R-09). **Record store server**: case-processing's `case_processing` schema lives on document-intake's PostgreSQL server; the bootstrap (`infra/case-processing/bootstrap.sql`), run once per environment under the server's administrative login, creates the schema, `cp_owner` (no login) and `cp_migrate`; the migration (`migrations/case-processing/0001_tables_roles_grants.sql`) creates `cp_operations` and `cp_job` with rights only on that schema. document-intake's record store row "No other unit's role exists on this server" becomes "each unit's roles have rights only on its own schema", and the server's connection limit is at least 100. document-intake's frozen design files are not edited; this note and `units/case-processing/README.md` record the amended row | Infrastructure (no code contract change) | document-intake (U3) store settings, infrastructure code (hosting, OQ2) |
| CN-CP8 | Entered with case-processing (U5), code generation Steps 3 and 4 (NFR Design change note; reliability-design section 6; TS-4; NFR3.11). **C6 and the job runner** (`contracts/server/jobs/runLock.ts`, `scheduledJobs.ts`, `limits.ts`, `contracts/types/interfaces/c6.ts`): the interface `ScheduledRunLock` (`take`, `renew`, `finish`, `lastStartedAt`) with an in-memory form; `JobRunner` takes an optional `lock`, so each registered job runs once per interval on one worker at a time; `ScheduledJob.run(signal?)` receives an `AbortSignal` fired when the lock is lost (a job that ignores it finishes its run, which is safe because every scheduled job may be repeated); the interval bounds moved to `limits.ts`. case-processing implements the lock on its `scheduled_job_run` table | Additive (optional input) | every unit with a scheduled job (U2, U3, U7, U9, U10), case-processing (U5) |
| CN-CP9 | Entered with case-processing (U5), code generation Step 3 (NFR Design change note; security-design section 6; NFR8.2; BR9.1). **Session-keyed registry** (`contracts/server/registry/sessionKeyed.ts`): `SessionProcessing` and `ProcessingRateCount` are added for case-processing beside `ProcessingJob`, so session deletion covers them; session-privacy's deletion-list test reads this list | Additive | session-privacy (U2), case-processing (U5) |
| CN-CP10 | Entered with case-processing (U5), code generation Steps 3 and 11 (NFR Design change note; entities.md; observability-design section 2; reliability-design sections 2 and 6). **Processing record fields** (case-processing's own store, no other unit reads them): `ProcessingJob` adds `releaseMarker`, `recordedEnd` and `requeuedAt`; `SessionProcessing` adds `idleSince` and `idleMs`; the worker heartbeat row adds `release`, `startedAt` and `registeredAt` | Additive (owner-internal) | case-processing (U5); operations (post-deploy checks) |
| CN-CP11 | Entered with case-processing (U5), code generation Steps 3 and 38 (TS-5; infrastructure-specification "Worker settings" and "Test time scale"; R-01, R-14). **Contracts settings and composition** (`contracts/server/config/processingConfig.ts`, `contracts/standins/workerComposition.ts`, `contracts/standins/container.ts`): `readCaseProcessingConfig(env, profile)` and `readProcessingSettings` are the one place a worker or `JobRunner` duration is read, already multiplied by the time scale (1 everywhere, 1/10 only in `test`); a value out of range or a scale other than 1 outside `test` is refused at start. The container wires the real unit in place of the stand-in, which is deleted (Step 54; `STAND_INS` loses `case-processing`) | Additive | case-processing (U5), every unit's scheduled job (interval read through the runner) |
| CN-CP12 | Entered with case-processing (U5), code generation Steps 45 and 46 (R-16 via Q4). **Route helper** (`contracts/server/routes/afterResponse.ts`): `afterResponse(task)` schedules a task with Next.js `after()` and, outside a request scope (tests, scripts), runs it at once; the processing routes use it to flush the call counts at the end of a request when 60 s have passed since the last flush | Additive | family web routes (U1) |
| CN-SP1 | Entered with session-privacy (U2), code generation Steps 3 and 20 to 27 (session-privacy functional-spec section 12). **C7 `resolveSession` output** (`contracts/types/interfaces/units.ts`, `contracts/server/schemas/operations.ts`) adds `patientDeceased` (true only for a complete declaration with `adultDeclaration` `patient-has-passed-away`) and `answersLocked`; the report and letter routes in `familyApi.ts` pass `patientDeceased` as the audience to `reportContent` and `generateLetter` (BR1.2, BR3.7). This is the change findings-report recorded as owed by U2 | Additive | findings-report (U6, through the family routes), family-ui (U8) |
| CN-SP2 | Entered with session-privacy (U2), code generation Steps 3 and 4. **`SessionGates`** adds `betaAnswered` (always true while the beta switch is off), and the route boundary's gate level `all` also requires it (`contracts/server/routes/boundary.ts` `gatesPassed`; BR4.1, BR9.2) | Additive; behaviour unchanged while the switch is off | every gated family route |
| CN-SP3 | Entered with session-privacy (U2), code generation Steps 3, 20, 26 and 27 (Q1 A; BR3.2 to BR3.5). **C7 `recordDeclaration` and C1 `POST /declaration`** (`operations.ts` `RecordDeclarationInput`, `requests.ts` `DeclarationBody`, `openapi/family-api.json`): `adultConsentOrAuthorityDeclared` and `patientDeceased` are replaced by `adultDeclaration` (`patient-agrees`, `patient-cannot-decide`, `patient-has-passed-away`), exactly one on the adult path; a field of another path is refused with `VALIDATION_FAILED`; `guardianDeclared` stays for the minor path. The skeleton start screen, `app/_skeleton/forms.ts`, the declaration text keys and the skeleton end-to-end tests change in the same commit | Breaking (change note): input shape | family-ui (U8), the skeleton screens (changed by U2) |
| CN-SP4 | Entered with session-privacy (U2), code generation Steps 3, 20, 26 and 27 (Q9 A; BR2.1). **C7 `recordConsent` and C1 `POST /consent`**: required `noticeVersion` and `consentWordingVersion` (text-catalogue version IDs; an unknown one is refused); `betaConsent` is removed (now CN-SP7); `processingConsent` true without `noticeShown` true is refused with `VALIDATION_FAILED`; a repeat keeps the beta and storage answers. `text/catalogue.ts` holds the version IDs and the lookup that checks them | Breaking (change note): required fields and a removed field | family-ui (U8), the skeleton screens and the probe route (changed by U2) |
| CN-SP5 | Entered with session-privacy (U2), code generation Steps 3, 20, 26 and 27 (BR2.4). **Error code `ANSWERS_LOCKED`** (in-process; C1 409) in `contracts/server/errors/registry.ts`, the browser codes and the text catalogue, answered by `recordConsent`, `recordDeclaration` and `recordBetaConsent` once the answers are locked; on the `/consent`, `/declaration` and `/beta-consent` OpenAPI documents | Additive | family-ui (U8) |
| CN-SP6 | Entered with session-privacy (U2), code generation Steps 3, 4, 20 and 26 (Q2 A; BR2.4). **New C7 operation `lockAnswers(sessionId)` and gate level `upload`**: the chunk route `PATCH /uploads/{fileId}` locks the answers before its first chunk is passed on (safe to repeat); `GateLevel` adds `upload` (every gate and `answersLocked`), used by `POST /uploads/{fileId}/complete` and `POST /uploads/{fileId}/password`, which answer `GATE_NOT_PASSED` until locked. `POST /uploads` is unchanged | Additive operation and gate level; a new refusal on three routes | document-intake (U3, through the routes), family-ui (U8) |
| CN-SP7 | Entered with session-privacy (U2), code generation Steps 3, 20 and 26 (Q8 A; BR9.1, BR9.2). **New C7 operation `recordBetaConsent({ sessionId, agree, betaTextVersion })` and C1 `POST /beta-consent`** (`app/api/beta-consent/route.ts`; gate level consent; 204, 401, 403 `GATE_NOT_PASSED`, 409 `ANSWERS_LOCKED`, 422 `VALIDATION_FAILED`, also while the beta switch is off). `BetaConsent` is held inside `ConsentRecord`, so the session-keyed registry is unchanged | Additive | family-ui (U8, the beta screen); nothing sends it while the switch is off |
| CN-SP8 | Entered with session-privacy (U2), code generation Steps 20 and 26 (Q6 A; BR8.1, BR8.2). **C7 `recordStorageConsent` and C1 `POST /storage-consent`** are built: refused with `GATE_NOT_PASSED` (403) until case-processing `progress` answers `reportReady`; 204, 401, 403, 503; the latest answer replaces the previous one until the session ends | Behavioural (a new refusal) | family-ui (U8, the storage question); until then every session counts as no |
| CN-SP9 | Entered with session-privacy (U2), code generation Steps 20 and 26 (Q3 A, Q4 A; BR5.1 to BR5.4). **C1 `POST /session/keep-alive` and `GET /session/status`** are built: the keep-alive takes an optional `{ kind: "keep-going" or "interaction" }` (used only for the `session.keep-going` count) and answers 204 or 401; the status answers `{ idleSeconds, warn, paused }` (`paused` while a report is being prepared or its state is unknown; `idleSeconds` from the later of the last activity and the end of preparation; `warn` from 1,500 s); reading the status is never activity | Behavioural; an optional body field | family-ui (U8, the warning dialog and the interaction keep-alive) |
| CN-SP10 | Entered with session-privacy (U2), code generation Steps 3 and 17 (Q3 A; BR5.3). **New C9 read `preparationStatus(sessionId)`** (`units/case-processing`) answering `{ preparing, preparationEndedAt? }`: `preparing` as `isPreparing`; `preparationEndedAt` from `SessionProcessing.idleSince` (CN-CP10), absent when no job ever ran; writes nothing. `isPreparing` stays for other callers | Additive | case-processing (U5, built in U2's change) |
| CN-SP11 | Entered with session-privacy (U2), code generation Steps 3, 23 and 26 (Q5 A; BR1.1, BR7.3). **C7 `startSession` and C1 `POST /session`**: optional `replaceExisting` (C1 optional body) ends a live session as discarded, waits as CN-SP12 (at most 7 s, CN-SP21), then starts a new one; a kept session past its idle end is replaced without asking; the output adds optional `previousDeleted` | Additive | family-ui (U8, the "Start a new check" confirmation) |
| CN-SP12 | Entered with session-privacy (U2), code generation Steps 3, 23, 26 and 27 (BR7.4). **C7 `endSession` and `discardEverything` outputs** add `deletionConfirmed`, answered within 10 s (true when every owner confirmed; a session row found gone answers true, NFR Design R-15). **C1 `DELETE /session` and `POST /session/finish`** answer 202 with `{ deleted }` and clear the cookie | Additive | family-ui (U8), the skeleton's discard and finish handling (changed by U2) |
| CN-SP13 | Entered with session-privacy (U2), code generation Steps 3 and 43. **Closed log and alert lists** (`contracts/server/log/events.ts`): the events `session.idle-warning`, `session.keep-going`, `session.answers-locked`, `session.storage-answer`, `session.discard-override`, `session.sweep`, `session.operator-command`; the gauges `session-privacy.active`, `session-privacy.ending`, `session-privacy.ending-over-1h`, `session-privacy.calls` and `session-privacy.expired-rows` (counts only); `ALERT_EVENTS` adds `alert.session-privacy.preparation-unknown`, `alert.session-privacy.deletion-pending`, `alert.session-privacy.ending-stuck` (the 1-hour page) and `alert.session-privacy.start-surge` (CN-SP27), each with a count and no session ID (BR11.1); the rules are in `monitoring/alerts/session-privacy.yml` | Additive | operations |
| CN-SP14 | Entered with session-privacy (U2), code generation Steps 20 and 29 (BR5.5). **C7 `resolveSession` may start an idle end**: a request for an ACTIVE session already past its idle end is refused with `SESSION_INVALID` and makes the ENDING write (CN-SP25); the sweep does the rest, so a family never continues past 30:00 | Behavioural | every family route (already handles 401) |
| CN-SP15 | Entered with session-privacy (U2), code generation Steps 3, 4, 22 and 23 (BR1.2, BR6.1, BR7.1). **C7 `resolveSession` input** adds optional `purpose: "discard"`, passed only by `DELETE /session` (the boundary's `resolvePurpose`): the session is answered whether ACTIVE (no idle-end check) or ENDING. **`discardEverything`** on an ENDING session whose consented record is pending sets the reason to `discarded` and `discardRequestedAt`, and asks feedback-insights to delete at once if a store attempt may be in flight; otherwise it continues the ending. This is the one change to the contracts rule that an ending keeps its first reason | Behavioural; an optional input field | feedback-insights (U7, `deleteSessionData` called unchanged) |
| CN-SP16 | Entered with session-privacy (U2), code generation Steps 7 and 33 (Q3 A; BR5.6). **C7 `idleSweep` and the 2-hour ceiling**: a session is ended as idle 2 hours after the later of its last real action and its last end of preparation, even while a report is still being prepared or the preparation state is unknown. This departs from the C7 line "skipping sessions whose report is being prepared" (D-US13) only for preparation lasting 2 hours since the family's last action | Behavioural | case-processing (U5, runs the sweep, unchanged), family-ui (U8) |
| CN-SP17 | Entered with session-privacy (U2), code generation Steps 10, 12, 47 and 56 (Infrastructure Design; cicd-pipeline section 4). **Shared session server** (amends CN-CP7's access row "each unit's roles have rights only on its own schema"): the one stated exception is `session_privacy_worker`'s `USAGE` on each owner schema and `EXECUTE` on its count-returning `remove_expired()` only. The bootstrap (`infra/session-privacy/bootstrap.sql`), run once per environment under the server's administrative login, creates the `session_privacy` schema and its roles, each owner schema with its owner and migration roles (`session_feedback_insights` first), and the check-only login `session_privacy_check`. The server's `max_connections` minimum is **250** (R-08: about 166 at the sharing units' limits plus about 10 reserved, about 230 once bill-analysis and findings-report move to owner schemas; each later move re-checks the total), checked by the configuration check | Behavioural (server set-up); new roles and credentials | document-intake (U3, owns the server), case-processing (U5), every owner that moves to an owner schema, the release workflow |
| CN-SP18 | Entered with session-privacy (U2), code generation Steps 18 and 26 (NFR Design change note, security-design section 11; NFR Requirements R-12, NFR Design Q1 A). **New C8 read `checkChunk({ sessionId, fileId, offset, firstBytes, size })`** in document-intake, with the refusal codes of security-design section 6 and the unsupported-format marking; the chunk route runs `checkChunk` → `lockAnswers` → `appendChunk` while the answers are unlocked | Additive operation; behavioural route | document-intake (U3, built in U2's change), `familyApi.ts` chunk route |
| CN-SP19 | Entered with session-privacy (U2), code generation Steps 3, 4 and 23 (NFR Design change note; R-13). **C7 `resolveSession` purpose `finish`**: `POST /session/finish` resolves an ENDING session too, with no reason change, and a retry answers 202 with the current state | Behavioural; optional input | `operations.ts`, `boundary.ts`, the finish route |
| CN-SP20 | Entered with session-privacy (U2), code generation Steps 3 and 26 (NFR Design change note). **C7 `startSession` input `probe`**, passed only by `POST /probe/session`: sets `is_probe`; probe starts are not counted and probe sessions are left out of the `session-privacy.active` gauge; the probe route sends the current consent and declaration version IDs | Additive | `operations.ts`, `familyApi.ts` probe route, the post-deploy check |
| CN-SP21 | Entered with session-privacy (U2), code generation Steps 22 and 23 (NFR Design change note; R-13). **`startSession` with `replaceExisting`** applies the BR7.1 override to an ACTIVE or ENDING old session and waits at most 7 s, extending CN-SP11 | Behavioural | `POST /session`, family-ui (U8) |
| CN-SP22 | Entered with session-privacy (U2), code generation Step 3 (NFR Design change note; R-05). **Session-keyed registry** (`contracts/server/registry/sessionKeyed.ts`): `SessionRateCount` is added, with the cascading foreign key in this unit's schema | Additive | session deletion coverage tests |
| CN-SP23 | Entered with session-privacy (U2), code generation Steps 3 and 4 (NFR Design change note; review-01 R-04). **Route boundary** (`contracts/server/routes/boundary.ts`): the spec fields `deadlineMs` (a request deadline passed to `resolveSession`, `rateLimit`, `touchActivity` and the call; `RouteCall` gains `deadline`), `resolvePurpose` per route, and `onOutcome` (called once per request on every return path, run after the response); no step of the CN-37 order moves. **The `Deadline` helper** (`contracts/server/deadline.ts`: end time and injected clock, `capped(policy)`, `msLeft()`), and the optional deadline on `resolveSession`, `touchActivity` and the `rateLimit` hook. **`afterResponse`, `afterOrInline`, `afterOrDetach`** and the R-02 setting `SESSION_PRIVACY_AFTER_RESPONSE` (`contracts/server/routes/afterResponse.ts`, `contracts/server/config/afterResponseMode.ts`) | Additive | every family route (unchanged), `units.ts`, `operations.ts` |
| CN-SP24 | Entered with session-privacy (U2), code generation Steps 10 to 12 (NFR Design change note; R-05, R-17). **The PostgreSQL deadline transaction** (`contracts/server/store/pgTransaction.ts`): every call in an explicit transaction with `set_config('statement_timeout', …, true)` before each statement and a deadline check before `COMMIT`; unnamed statements only, so it runs through a transaction-mode pooler | Additive | `contracts/server/store/`, every PostgreSQL store that adopts it |
| CN-SP25 | Entered with session-privacy (U2), code generation Steps 10, 20 and 22 (NFR Design change note; R-01, R-02, R-08, R-10, R-13, R-15). **Ending and idle fields and rules** (this unit's schema): `lastAttemptAt` and `nextAttemptAt`, `ownersAlerted` and `cancelAlerted` on the ending progress, `idleSkippedAt` on the session; the ending claim is taken only when free or expired by every runner, family requests included, and a non-holder records the discard override and waits; the over-idle idle end started by `resolveSession` or `POST /session` makes only the ENDING write, with no claim | Behavioural (W1, W2, W11, W12 made exact); additive fields | `endSession`, `discardEverything`, `startSession`, `resolveSession` |
| CN-SP26 | Entered with session-privacy (U2), code generation Steps 10 and 43 (NFR Design change note; R-16). **Counter tables**: `session_call_count` and `session_start_count` (one row per minute) and `alert_state`, in this unit's schema; `SessionStartCount` rows are kept 15 minutes, `SessionCallCount` rows are deleted when emitted | Additive | this unit's schema, the sweep's counters |
| CN-SP27 | Entered with session-privacy (U2), code generation Steps 3 and 43 (NFR Design change note). **Logger** (`contracts/server/log/logger.ts`, `events.ts`): `COUNT_FIELDS` adds `failed`; `ALERT_EVENTS` adds `alert.session-privacy.start-surge` (more than 300 starts in 10 minutes); the log list adds the `session-privacy.calls` gauge | Additive | operations |
| CN-SP28 | Entered with session-privacy (U2), code generation Step 27 (NFR Design change note). **C1 OpenAPI**: `RATE_LIMITED` (429) on the documents of the five refusable routes | Additive | family-ui (U8) |
| CN-SP29 | Entered with session-privacy (U2), code generation Steps 11, 12 and 19 (NFR Design change note; Q2 A; R-03, R-07, R-09, R-11). **The PostgreSQL `GuardedSessionStore`** (`contracts/server/store/pgGuardedSessionStore.ts`) and its owner-schema migration template (`contracts/server/store/ownerSchemaTemplate.ts`: `closed_session` and `guarded_row` with `seq`, expiry filters on read, and `remove_expired()` with no argument, `SECURITY DEFINER`, a fixed `search_path`, at most 1,000 rows a call, `REVOKE … FROM PUBLIC` and `EXECUTE` for `session_privacy_worker` only). **feedback-insights** moves to `session_feedback_insights` (`migrations/session-feedback-insights/`), with the roles `session_feedback_insights_owner`, `_app` and `_worker` (5 s, 2 s and 10 s limits; pools of 2 per app process and 5 in the worker; credentials from the secret store); its record write checks `isClosed` last, and its writer role's 4 s limit is kept | Additive (contracts); behavioural with new credentials (feedback-insights) | feedback-insights (U7, changed in U2's change), every later owner schema |
| CN-SP30 | Entered with session-privacy (U2), code generation Steps 10, 12 and 47 (NFR Design change note; review R-12; Infrastructure Design R-01). **The check-only login `session_privacy_check`** (`pg_read_all_settings`, `pg_monitor`, no table rights) and the configuration check (`scripts/session-privacy/config-check.ts`, before and after the migrations; `scripts/session-privacy/deploy-gate.ts`), run in CI by the database job; the launch-only `SESSION_PRIVACY_CHECK_REPLICA_DATABASE_URLS` for each replica's apply delay | Additive | the release workflow, Build and Test |
| CN-SP31 | Entered with session-privacy (U2), code generation Step 55. **The stand-ins are removed**: `contracts/standins/sessionPrivacy.ts`, `sessionLiveness.ts` and `betaConsentLookup.ts` are deleted and `session-privacy` leaves `STAND_INS` (`contracts/server/registry/standIns.ts`), leaving three; their tests now run against the real unit | Removal of stand-ins (no consumer used them since Group 2) | contracts tests, document-intake tests |

## Open Questions

| Contract | Question | Blocks |
|---|---|---|
| C3 | Which reading service wins the reader trial (requirements OQ8), and does its output map cleanly to `PageReading`? | bill-analysis (U4) adapter implementation |
| C4 | Sign-in standard, provider and second factor for staff (D-US4) | rules-access (U9), internal-ui (U11) |
| C1, C2 | Hosting (OQ2): the chosen host's request-size and duration limits may change the 4 MiB chunk size (D-CD16) or the 3-second poll | document-intake (U3), family-ui (U8) |
| C6 `ScheduledJob` | Which scheduler runs the worker's jobs (OQ2); the idle sweep needs one that can run every 60 seconds | case-processing (U5), session-privacy (U2), feedback-insights (U7) |
| C3, D-CD15 | The chosen reader's rate limits: can it serve 6 pages in parallel per job at 10 times pilot volume (NFR14)? | bill-analysis (U4), case-processing (U5) |
| C6 `BetaHandoverSink` | Whether the closed beta runs before hosting is decided; if not, the hand-over may never be wired | document-intake (U3), test-set-quality (U10) |
| C11, C1 | The exact fields of `ReportContent` for the seven report parts (FR10.1); due in findings-report's Functional Design, before family-ui's Code Generation | findings-report (U6), family-ui (U8) |
| C1 `PlanAnswer` | The fixed list of plan choices (FR12.2); due in feedback-insights' Functional Design | feedback-insights (U7), family-ui (U8) |

## Assumptions & Open Questions

- Every unit runs in one codebase, so the in-process contracts (C6 to C14) are TypeScript interfaces in the contracts unit. The YAML above is their language-neutral description, and Code Generation writes the TypeScript from it. Type expressions such as `"Result<...>"` and optional markers such as `"betaConsent?"` are quoted so every block parses as YAML.
- The family and staff cookies are separate and never interchangeable. NFR Design confirms the cookie settings and session lifetimes.
- The money and date rules (integer paise, ISO dates, IST display) are fixed here because they cross every boundary. Functional Design may add stricter types, but not change them.

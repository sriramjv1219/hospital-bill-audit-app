// The C2 internal tools API paths (contract-summary.md, C2), with the request schemas the
// contracts unit defines (plan Step 5). This table feeds the OpenAPI document, which internal-ui
// builds against. rules-access builds the sign-in, health, account and access-log routes (Bolt 12,
// CN-15) and the rule-library routes (Bolt 13, CN-16; units/rules-access/routes); the test-set,
// accuracy-run, promotion, dashboard and support routes come with test-set-quality (U10).
import { z } from "zod";
import type { ErrorCode } from "@/contracts/types/errors";
import { ids } from "@/contracts/server/schemas/primitives";
import { REFERENCE_LISTS } from "@/contracts/server/vocabulary/vocabulary";
import { TEST_BILL_SOURCES, TEST_BILL_STATES } from "@/contracts/server/vocabulary/testSet";
import {
  AccountRefBody,
  AddAccountBody,
  ApproveChangeBody,
  changeSetBodyFor,
  CheckStateBody,
  PromotionBody,
  ProposeChangeBody,
  SetRolesBody,
} from "@/contracts/server/schemas/requests";
import { AccuracyRunResult } from "@/contracts/server/schemas/shapes";
import * as Ops from "@/contracts/server/schemas/operations";

/** The staff roles (FR15.2). */
export type StaffRoleName = "ops" | "domain-admin" | "support";

/** One C2 route as documented. */
export interface InternalRoute {
  readonly summary: string;
  /** True for the sign-in routes and the health route, reachable without a staff session (D-CD14). */
  readonly public?: boolean;
  readonly changesState: boolean;
  readonly roles?: readonly StaffRoleName[];
  readonly params?: z.ZodObject;
  /** Documented query fields (internal-ui CN-IU7, CN-IU8: list filters); every field optional. */
  readonly query?: z.ZodObject;
  readonly body?: z.ZodType;
  /** A binary body (an upload chunk), sent as `application/octet-stream` (test-set-quality CN-TQ1). */
  readonly bytesBody?: true;
  readonly success: { readonly status: number; readonly description: string };
  readonly errors: readonly ErrorCode[];
  /**
   * A navigation route whose every failure is a `303` to a page, never a JSON error (CN-IU11: the
   * sign-in callback). Its `errors` list is then empty.
   */
  readonly failureRedirect?: { readonly status: 303; readonly description: string };
}

const checkParams = z.strictObject({ checkId: ids.CheckId });
const changeParams = z.strictObject({ changeId: ids.ChangeId });
const testBillParams = z.strictObject({ testBillId: ids.TestBillId });
const uploadParams = z.strictObject({ testBillId: ids.TestBillId, uploadId: ids.UploadId });

/*
 * The request bodies of the test-set routes (test-set-quality Bolt 24; CN-39, CN-TQ1): the C14 input
 * without the fields the route supplies (the caller's staff ID and session, and the path's IDs).
 */
const withoutRouteFields = <T extends z.ZodRawShape>(shape: T, drop: readonly string[]) =>
  z.strictObject(Object.fromEntries(Object.entries(shape).filter(([k]) => !drop.includes(k))));
const RegisterTestBillBody = z.union(
  Ops.RegisterTestBillInput.options.map((o) => withoutRouteFields(o.shape, ["staffId"])),
);
const CreateUploadBody = withoutRouteFields(Ops.CreateUploadInput.shape, ["staffId", "testBillId"]);
const IdentifierCheckBody = withoutRouteFields(Ops.IdentifierCheckInput.shape, ["staffId", "testBillId"]);
const LabelsBody = withoutRouteFields(Ops.SubmitLabelsInput.shape, ["staffId", "testBillId"]);
const ReconcileBody = withoutRouteFields(Ops.ReconcileInput.shape, ["staffId", "testBillId"]);
const LabelDraftBody = withoutRouteFields(Ops.SaveLabelDraftInput.shape, [
  "staffId",
  "staffSessionId",
  "testBillId",
]);
const ResidencyDecisionBody = withoutRouteFields(Ops.RecordResidencyDecisionInput.shape, [
  "staffId",
  "staffSessionId",
]);
const WithdrawBody = withoutRouteFields(Ops.WithdrawInput.shape, ["staffId", "testBillId"]);
const WithdrawByCodeBody = withoutRouteFields(Ops.WithdrawByReferenceCodeInput.shape, [
  "staffId",
  "staffSessionId",
]);
const RedactionBody = withoutRouteFields(Ops.CompleteRedactionInput.shape, ["staffId", "testBillId"]);
const pageParams = testBillParams.extend({ page: z.int().min(1).max(60) });
const LABELLER_ROLES: StaffRoleName[] = ["ops", "domain-admin"];
const runParams = z.strictObject({ runId: ids.AccuracyRunId });
const promotionParams = z.strictObject({ promotionId: ids.PromotionId });
const exportParams = z.strictObject({ exportId: ids.ExportId });
const partParams = exportParams.extend({ n: z.int().min(1).max(Ops.MAX_EXPORT_PARTS) });
const ExportBody = withoutRouteFields(Ops.StartExportInput.shape, ["staffId", "staffSessionId"]);
const STRICT_ERRORS: readonly ErrorCode[] = ["UNLISTED_FIELD", "SCHEMA_VERSION_UNKNOWN", "RATE_LIMITED"];

const read = (summary: string, roles: StaffRoleName[]): InternalRoute => ({
  summary,
  changesState: false,
  roles,
  success: { status: 200, description: "OK" },
  errors: [],
});

/** A rule-library list for ops and domain admins (rules-access Bolt 13; performance design 4). */
const libraryList = (summary: string): InternalRoute => ({
  ...read(summary, ["ops", "domain-admin"]),
  errors: ["RATE_LIMITED"],
});

/** What a change-set route can refuse with (BR2.1 to BR2.4; CN-16). */
const PROPOSE_ERRORS: readonly ErrorCode[] = [
  "MISSING_PROVENANCE",
  "PROMOTION_REQUIRED",
  "NOT_APPROVED",
  "LIBRARY_BUSY",
  "RATE_LIMITED",
];

/** A change-set route: proposed, awaits approval (CN-16). */
const propose = (summary: string, roles: StaffRoleName[], body: z.ZodType): InternalRoute => ({
  summary,
  changesState: true,
  roles,
  body,
  success: { status: 202, description: "change proposed, awaits approval" },
  errors: PROPOSE_ERRORS,
});

/** Every C2 path by OpenAPI path and method. */
export const INTERNAL_PATHS: Readonly<Record<string, Readonly<Record<string, InternalRoute>>>> = {
  "/auth/sign-in": {
    GET: {
      summary: "Start staff sign-in; redirects to the identity provider (C4).",
      public: true,
      changesState: false,
      success: { status: 302, description: "redirect to the provider" },
      errors: ["RATE_LIMITED"],
    },
  },
  "/auth/callback": {
    GET: {
      summary: "Receive the provider's response, call rules-access signIn (C13), set hbc_staff.",
      public: true,
      changesState: false,
      success: { status: 302, description: "signed in, redirect to the tools" },
      errors: [],
      failureRedirect: {
        status: 303,
        description:
          "not signed in (any failure, including a refused, expired or replayed answer, a rate limit and a fault): redirect to /internal/sign-in?reason=failed or ?reason=second-step; a refused step-up of the same live session redirects back to its page instead; no body (CN-IU11, CN-IU12)",
      },
    },
  },
  "/auth/step-up": {
    GET: {
      summary:
        "Ask the provider for a fresh second factor for the current session (prompt=login, max_age=0).",
      changesState: false,
      roles: ["ops", "domain-admin", "support"],
      success: { status: 302, description: "redirect to the provider" },
      errors: ["RATE_LIMITED"],
    },
  },
  "/auth/sign-out": {
    POST: {
      summary:
        "End the staff session and clear the hbc_staff cookie; a Link header names the provider's end-session address.",
      public: true,
      changesState: true,
      success: { status: 204, description: "signed out" },
      errors: [],
    },
  },
  "/health": {
    GET: {
      summary: "Answers whether the process can reach its store; no data and no session.",
      public: true,
      changesState: false,
      success: { status: 200, description: "the store answered" },
      errors: [],
    },
  },
  "/accounts": {
    GET: {
      summary: "List staff accounts (name, roles, active); never the subject or issuer (BR9.4).",
      changesState: false,
      roles: ["ops"],
      success: { status: 200, description: "OK" },
      errors: ["RATE_LIMITED"],
    },
    POST: {
      summary: "Add a staff account; needs a recent second factor (BR9.4, BR9.5, NFR7.5).",
      changesState: true,
      roles: ["ops"],
      body: AddAccountBody,
      success: { status: 201, description: "added" },
      errors: ["STEP_UP_REQUIRED", "RATE_LIMITED"],
    },
  },
  "/accounts/roles": {
    PUT: {
      summary: "Set an account's roles; the last active ops account keeps ops (BR9.7).",
      changesState: true,
      roles: ["ops"],
      body: SetRolesBody,
      success: { status: 204, description: "roles set" },
      errors: ["STEP_UP_REQUIRED", "NOT_FOUND", "RATE_LIMITED"],
    },
  },
  "/accounts/deactivate": {
    POST: {
      summary: "Deactivate an account and end its sessions; never the last active ops account (BR9.6, BR9.7).",
      changesState: true,
      roles: ["ops"],
      body: AccountRefBody,
      success: { status: 204, description: "deactivated" },
      errors: ["STEP_UP_REQUIRED", "NOT_FOUND", "RATE_LIMITED"],
    },
  },
  "/accounts/activate": {
    POST: {
      summary: "Activate a deactivated account (BR9.4).",
      changesState: true,
      roles: ["ops"],
      body: AccountRefBody,
      success: { status: 204, description: "activated" },
      errors: ["STEP_UP_REQUIRED", "NOT_FOUND", "RATE_LIMITED"],
    },
  },
  "/accounts/anonymise": {
    POST: {
      summary:
        "Anonymise a deactivated account: name and subject replaced, staff ID kept, logged (CN-16; NFR8.3).",
      changesState: true,
      roles: ["ops"],
      body: AccountRefBody,
      success: { status: 204, description: "anonymised" },
      errors: ["STEP_UP_REQUIRED", "NOT_FOUND", "VALIDATION_FAILED", "RATE_LIMITED"],
    },
  },
  "/rules/checks": {
    GET: libraryList("List checks with state and version, a page at a time (NFR15)."),
  },
  "/rules/checks/{checkId}/state": {
    PUT: {
      summary:
        'Switch now: a check to shadow or off with a typed reason, proposed and approved at once (CN-14, CN-16; BR4.5, BR4.6). Live is refused here (PROMOTION_REQUIRED); use /promotions (ADR-006).',
      changesState: true,
      roles: ["ops"],
      params: checkParams,
      body: CheckStateBody,
      success: { status: 200, description: "switched; the body names the new library version" },
      errors: [
        "STEP_UP_REQUIRED",
        "PROMOTION_REQUIRED",
        "NOT_FOUND",
        "LIBRARY_BUSY",
        "RATE_LIMITED",
      ],
    },
  },
  "/rules/reference-items": {
    GET: {
      ...libraryList(
        "Reference items, latest revision of each, a page at a time; `list` shows one list only (CN-IU8).",
      ),
      query: z.strictObject({ list: z.enum(REFERENCE_LISTS).optional() }),
      errors: ["VALIDATION_FAILED", "RATE_LIMITED"],
    },
    POST: propose(
      "Propose new or changed reference items; refused without provenance (FR14.2; BR2.1, BR2.2).",
      ["domain-admin"],
      changeSetBodyFor("reference-item"),
    ),
  },
  "/rules/catalogue-entries": {
    GET: {
      ...read(
        "Catalogue entries, latest revision of each with provenance, a page of 200 at a time (CN-IU5).",
        ["domain-admin"],
      ),
      errors: ["RATE_LIMITED"],
    },
    POST: propose(
      "Propose new or changed catalogue entries (CN-16; BR2.1, BR2.2).",
      ["domain-admin"],
      changeSetBodyFor("catalogue-entry"),
    ),
  },
  "/rules/labelling-settings": {
    GET: {
      ...read("The labelling settings in force, with provenance and revision (CN-IU5).", [
        "domain-admin",
      ]),
      errors: ["NOT_FOUND", "RATE_LIMITED"],
    },
    PUT: propose(
      "Propose a change to the labelling settings (CN-16; BR2.1, BR5.6).",
      ["domain-admin"],
      changeSetBodyFor("labelling-settings"),
    ),
  },
  "/rules/overdue": {
    GET: libraryList(
      "Items whose review date has passed or whose owner is inactive (CN-16; BR8.1, BR9.6).",
    ),
  },
  "/rules/changes": {
    GET: libraryList("Pending and past rule changes with who, what, why and source (NFR15)."),
    POST: propose(
      "Propose a change set of up to 2,000 edits of any item kind (CN-16; BR2.1); check edits need ops.",
      ["ops", "domain-admin"],
      ProposeChangeBody,
    ),
  },
  "/rules/changes/{changeId}": {
    GET: {
      ...read(
        "One change with who, what, why and source, and a page of up to 200 of its edits, each with the value and provenance it replaces (CN-IU4).",
        ["ops", "domain-admin"],
      ),
      params: changeParams,
      errors: ["NOT_FOUND", "RATE_LIMITED"],
    },
  },
  "/rules/changes/{changeId}/approve": {
    POST: {
      summary:
        "Approve a change; self-approval needs a reason and is logged (D-US18; BR3.3); needs a recent second factor.",
      changesState: true,
      roles: ["ops", "domain-admin"],
      params: changeParams,
      body: ApproveChangeBody,
      success: { status: 200, description: "approved, new library version" },
      errors: [
        "STEP_UP_REQUIRED",
        "NOT_APPROVED",
        "NOT_FOUND",
        "MISSING_PROVENANCE",
        "LIBRARY_BUSY",
        "RATE_LIMITED",
      ],
    },
  },
  "/rules/changes/{changeId}/withdraw": {
    POST: {
      summary: "Withdraw a pending change: its proposer or ops (CN-16; BR2.6).",
      changesState: true,
      roles: ["ops", "domain-admin"],
      params: changeParams,
      success: { status: 204, description: "withdrawn" },
      errors: ["NOT_FOUND", "RATE_LIMITED"],
    },
  },
  "/rules/declaration-sync": {
    POST: {
      summary:
        "Run the declaration sync as its own approval and version, or none when nothing differs (CN-16; BR4.2, BR4.3; R-21).",
      changesState: true,
      roles: ["ops"],
      success: { status: 200, description: "counts added, retired and revived" },
      errors: ["STEP_UP_REQUIRED", "LIBRARY_BUSY", "RATE_LIMITED"],
    },
  },
  "/rules/snapshot-export": {
    GET: {
      ...read("Download a rule snapshot file for the offline runner (C13; BR5.9).", ["ops"]),
      errors: ["STEP_UP_REQUIRED", "NOT_FOUND", "RATE_LIMITED"],
    },
  },
  "/test-bills": {
    GET: {
      ...read(
        "List test bills with source, coverage and the caller's labelling status, never content; filters by state, source, realOnly and ownLabel (CN-IU7).",
        LABELLER_ROLES,
      ),
      query: z.strictObject({
        state: z.enum(TEST_BILL_STATES).optional(),
        source: z.enum(TEST_BILL_SOURCES).optional(),
        realOnly: z.boolean().optional(),
        ownLabel: z.enum(["missing", "submitted"]).optional(),
      }),
      errors: ["VALIDATION_FAILED", ...STRICT_ERRORS],
    },
    POST: {
      summary: "Register a consented or synthetic test bill (FR16.2; BR1.1 to BR1.6, BR3.1, BR3.2).",
      changesState: true,
      roles: ["ops"],
      body: RegisterTestBillBody,
      success: { status: 201, description: "registered" },
      errors: ["REAL_BILLS_NOT_ALLOWED", "NOT_FOUND", ...STRICT_ERRORS],
    },
  },
  "/test-bills/coverage": {
    GET: {
      ...read("The coverage report of the in-set bills against 300 (BR9.6).", LABELLER_ROLES),
      errors: STRICT_ERRORS,
    },
  },
  "/test-bills/{testBillId}": {
    GET: {
      ...read("One test bill with its state, coverage and redacted page numbers.", LABELLER_ROLES),
      params: testBillParams,
      errors: ["NOT_FOUND", ...STRICT_ERRORS],
    },
  },
  "/test-bills/{testBillId}/uploads": {
    POST: {
      summary: "Open a 24-hour upload of one redacted page in 4 MiB chunks (CN-TQ1).",
      changesState: true,
      roles: ["ops"],
      params: testBillParams,
      body: CreateUploadBody,
      success: { status: 201, description: "upload opened" },
      errors: ["NOT_FOUND", "REAL_BILLS_NOT_ALLOWED", ...STRICT_ERRORS],
    },
  },
  "/test-bills/{testBillId}/uploads/{uploadId}/chunks/{n}": {
    PUT: {
      summary: "Put chunk n of an upload: 4 MiB at most; a repeat must have the same length.",
      changesState: true,
      roles: ["ops"],
      params: uploadParams.extend({ n: z.int().min(1).max(6) }),
      bytesBody: true,
      success: { status: 204, description: "chunk stored" },
      errors: ["NOT_FOUND", "RATE_LIMITED"],
    },
  },
  "/test-bills/{testBillId}/uploads/{uploadId}/complete": {
    POST: {
      summary:
        "Complete an upload: quota, fingerprint and signature, the one-page PDF check (security-design 4).",
      changesState: true,
      roles: ["ops"],
      params: uploadParams,
      success: { status: 200, description: "page stored, with its SHA-256" },
      errors: ["NOT_FOUND", "RATE_LIMITED"],
    },
  },
  "/test-bills/{testBillId}/pages/{page}": {
    GET: {
      ...read(
        "One redacted page's picture (image/png, sandboxed, inline, page-NN.png); one access-log entry each.",
        LABELLER_ROLES,
      ),
      params: testBillParams.extend({ page: z.int().min(1).max(60) }),
      errors: ["NOT_FOUND", "RATE_LIMITED"],
    },
  },
  "/test-bills/{testBillId}/identifier-check": {
    POST: {
      summary: "Confirm no visible identifier, or report one (the bill is deleted); not the redactor (BR2.3).",
      changesState: true,
      roles: LABELLER_ROLES,
      params: testBillParams,
      body: IdentifierCheckBody,
      success: { status: 200, description: "in-set or deleted" },
      errors: ["SAME_PERSON", "NOT_FOUND", ...STRICT_ERRORS],
    },
  },
  "/test-bills/{testBillId}/labelling": {
    GET: {
      ...read(
        "The labelling data: pages, coverage, whether the other person submitted, and the caller's own label as a label envelope, never a lineId (CN-IU2).",
        LABELLER_ROLES,
      ),
      params: testBillParams,
      errors: ["NOT_FOUND", "VALIDATION_FAILED", ...STRICT_ERRORS],
    },
  },
  "/test-bills/{testBillId}/label-draft": {
    GET: {
      ...read(
        "The caller's own label draft, or revision 0 when none; logged as test-set access (CN-IU3).",
        LABELLER_ROLES,
      ),
      params: testBillParams,
      errors: ["NOT_FOUND", "LABELS_COMPLETE", "VALIDATION_FAILED", ...STRICT_ERRORS],
    },
    PUT: {
      summary:
        "Save the caller's label draft over the revision last read (0 creates only); at most 2 MiB; one access-log entry per staff session (CN-IU3).",
      changesState: true,
      roles: LABELLER_ROLES,
      params: testBillParams,
      body: LabelDraftBody,
      success: { status: 200, description: "saved, with the new revision" },
      errors: [
        "DRAFT_STALE",
        "DRAFT_TOO_LARGE",
        "NOT_FOUND",
        "LABELS_COMPLETE",
        "VALIDATION_FAILED",
        ...STRICT_ERRORS,
      ],
    },
    DELETE: {
      summary: "Discard the caller's label draft; none is not an error (CN-IU3).",
      changesState: true,
      roles: LABELLER_ROLES,
      params: testBillParams,
      success: { status: 204, description: "discarded" },
      errors: ["NOT_FOUND", "LABELS_COMPLETE", "VALIDATION_FAILED", "RATE_LIMITED"],
    },
  },
  "/test-bills/{testBillId}/labels": {
    GET: {
      ...read(
        "The caller's own label, or both once both exist, as label envelopes, never a lineId (CN-IU2).",
        LABELLER_ROLES,
      ),
      params: testBillParams,
      errors: ["NOT_FOUND", "VALIDATION_FAILED", ...STRICT_ERRORS],
    },
    POST: {
      summary: "Submit one labeller's labels; the other's are never returned (FR16.7).",
      changesState: true,
      roles: LABELLER_ROLES,
      params: testBillParams,
      body: LabelsBody,
      success: { status: 201, description: "stored" },
      errors: ["NOT_FOUND", "LABELS_COMPLETE", ...STRICT_ERRORS],
    },
  },
  "/test-bills/{testBillId}/differences": {
    GET: {
      ...read("The differences between the two labels, once both exist (BR5.1).", LABELLER_ROLES),
      params: testBillParams,
      errors: ["NOT_FOUND", "LABELS_INCOMPLETE", ...STRICT_ERRORS],
    },
  },
  "/test-bills/{testBillId}/reconciliation": {
    POST: {
      summary: "Record the reconciliation with its reason (FR16.5).",
      changesState: true,
      roles: LABELLER_ROLES,
      params: testBillParams,
      body: ReconcileBody,
      success: { status: 201, description: "stored" },
      errors: ["NOT_FOUND", "LABELS_INCOMPLETE", "ALREADY_RECONCILED", ...STRICT_ERRORS],
    },
  },
  "/residency-decision": {
    GET: {
      ...read("Whether the founder's residency decision is in force, and its record (BR10).", ["ops"]),
      errors: STRICT_ERRORS,
    },
    POST: {
      summary: "Record the residency decision; ops with a recent second factor (BR10.1).",
      changesState: true,
      roles: ["ops"],
      body: ResidencyDecisionBody,
      success: { status: 201, description: "recorded" },
      errors: ["STEP_UP_REQUIRED", "ALREADY_IN_FORCE", ...STRICT_ERRORS],
    },
  },
  "/test-set/health": {
    GET: {
      summary: "Answers ok or degraded for the test-set store and file area; no data and no session.",
      public: true,
      changesState: false,
      success: { status: 200, description: "ok (503 with degraded otherwise)" },
      errors: [],
    },
  },
  "/test-bills/{testBillId}/withdrawal": {
    POST: {
      summary:
        "Withdraw a bill: delete its files, labels and reconciliation; answer when the last backup expires (ADR-009; BR6).",
      changesState: true,
      roles: ["ops"],
      params: testBillParams,
      body: WithdrawBody,
      success: { status: 202, description: "withdrawal recorded, with backupExpiresAt" },
      errors: ["NOT_FOUND", ...STRICT_ERRORS],
    },
  },
  "/withdrawals": {
    POST: {
      summary:
        "Withdraw every bill of the consent a reference code names; ops with a recent second factor (BR6.6).",
      changesState: true,
      roles: ["ops"],
      body: WithdrawByCodeBody,
      success: { status: 200, description: "the withdrawals, each with backupExpiresAt" },
      errors: ["NOT_FOUND", "STEP_UP_REQUIRED", ...STRICT_ERRORS],
    },
  },
  "/quarantine": {
    GET: {
      ...read("Beta originals awaiting redaction, never their content; ops only (BR2.5).", ["ops"]),
      errors: STRICT_ERRORS,
    },
  },
  "/quarantine/{testBillId}/pages/{page}": {
    GET: {
      ...read(
        "One page of a beta original (sandboxed, inline, never cached); one access-log entry each; ops only (BR2.5).",
        ["ops"],
      ),
      params: pageParams,
      errors: ["NOT_FOUND", "RATE_LIMITED"],
    },
  },
  "/quarantine/{testBillId}/redaction": {
    POST: {
      summary:
        "Save the redaction of a beta original: the original is deleted and the bill awaits the check (BR2.6).",
      changesState: true,
      roles: ["ops"],
      params: testBillParams,
      body: RedactionBody,
      success: { status: 200, description: "awaiting-check" },
      errors: ["NOT_FOUND", ...STRICT_ERRORS],
    },
  },
  // Bolt 26 (test-set-quality code-generation Step 52; CN-40, CN-TQ2).
  "/accuracy-runs": {
    GET: {
      ...read("Imported accuracy runs, newest first, with real and since-withdrawn bills (BR7.5; AC9.3.2).", LABELLER_ROLES),
      errors: STRICT_ERRORS,
    },
    POST: {
      summary:
        "Import an accuracy-runner result file (C5, at most 4 MiB); version first, then every field, then the bills (BR7.1 to BR7.4).",
      changesState: true,
      roles: ["ops"],
      body: AccuracyRunResult,
      success: { status: 201, description: "imported, with its accuracyRunId" },
      errors: [
        "SCHEMA_VERSION_UNKNOWN",
        "UNLISTED_FIELD",
        "VALIDATION_FAILED",
        "RUN_BILLS_INVALID",
        "ALREADY_IMPORTED",
        "SERVICE_NOT_APPROVED",
        "RATE_LIMITED",
      ],
    },
  },
  "/accuracy-runs/{runId}": {
    GET: {
      ...read("One imported run with its per-check figures (BR7.5).", LABELLER_ROLES),
      params: runParams,
      errors: ["NOT_FOUND", ...STRICT_ERRORS],
    },
  },
  "/promotions": {
    GET: {
      ...read("Promotion records, newest first, each with its run's since-withdrawn bills (AC9.3.3).", LABELLER_ROLES),
      errors: STRICT_ERRORS,
    },
    POST: {
      summary:
        "Promote a check to live once its run meets the gate; ops with a recent second factor; answers the record applied, failed or pending (BR8.1 to BR8.12).",
      changesState: true,
      roles: ["ops"],
      body: PromotionBody,
      success: { status: 201, description: "promotion record, applied, failed or pending" },
      errors: [
        "PROMOTION_GATE_FAILED",
        "LIBRARY_BUSY",
        "STEP_UP_REQUIRED",
        "NOT_FOUND",
        ...STRICT_ERRORS,
      ],
    },
  },
  "/promotions/{promotionId}": {
    GET: {
      ...read("One promotion record, settled first when pending 2 minutes or more (BR8.12).", LABELLER_ROLES),
      params: promotionParams,
      errors: ["NOT_FOUND", ...STRICT_ERRORS],
    },
  },
  "/dashboard": {
    GET: {
      ...read(
        "Reading accuracy, precision by check, missed-issue rate, coverage, pending promotions and ratings, never cached (BR9.1 to BR9.5).",
        LABELLER_ROLES,
      ),
      errors: STRICT_ERRORS,
    },
  },
  "/exports": {
    POST: {
      summary:
        "Start an export of reconciled, in-set real bills for the offline runner; ops with a recent second factor (BR11.3; CN-TQ2).",
      changesState: true,
      roles: ["ops"],
      body: ExportBody,
      success: { status: 202, description: "building, with its exportId" },
      errors: [
        "REAL_BILLS_NOT_ALLOWED",
        "EXPORT_TOO_LARGE",
        "ALREADY_IN_FORCE",
        "VALIDATION_FAILED",
        "STEP_UP_REQUIRED",
        ...STRICT_ERRORS,
      ],
    },
  },
  "/exports/{exportId}": {
    GET: {
      ...read("An export's state, to the account that started it only (R-13).", ["ops"]),
      params: exportParams,
      errors: ["NOT_FOUND", ...STRICT_ERRORS],
    },
  },
  "/exports/{exportId}/parts/{n}": {
    GET: {
      ...read(
        "One part of a ready export (application/x-tar, attachment, never cached); part 1 needs a recent second factor (CN-TQ2; R-14).",
        ["ops"],
      ),
      params: partParams,
      errors: ["NOT_FOUND", "STEP_UP_REQUIRED", "RATE_LIMITED"],
    },
  },
  "/support-material": {
    GET: read(
      "Support material explaining data practices, as Markdown ({ format, text }); no case lookup, no access-log entry (FR15.3; internal-ui W23).",
      ["support", "ops", "domain-admin"],
    ),
  },
  "/access-log": {
    GET: {
      ...read("Access log entries, newest first; every reading is itself logged (BR11.6, BR11.7).", [
        "ops",
      ]),
      errors: ["RATE_LIMITED"],
    },
  },
};

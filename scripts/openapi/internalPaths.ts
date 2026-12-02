// The C2 internal tools API paths (contract-summary.md, C2), with the request schemas the
// contracts unit defines (plan Step 5). This table feeds the OpenAPI document, which internal-ui
// builds against. rules-access builds the sign-in, health, account and access-log routes (Bolt 12,
// CN-15, units/rules-access/routes); the other routes come with later units.
import { z } from "zod";
import type { ErrorCode } from "@/contracts/types/errors";
import { ids } from "@/contracts/server/schemas/primitives";
import {
  AccountRefBody,
  AddAccountBody,
  CheckStateBody,
  PromotionBody,
  SetRolesBody,
} from "@/contracts/server/schemas/requests";
import { AccuracyRunResult } from "@/contracts/server/schemas/shapes";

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
  readonly body?: z.ZodType;
  readonly success: { readonly status: number; readonly description: string };
  readonly errors: readonly ErrorCode[];
}

const checkParams = z.strictObject({ checkId: ids.CheckId });
const changeParams = z.strictObject({ changeId: ids.ChangeId });
const testBillParams = z.strictObject({ testBillId: ids.TestBillId });

const read = (summary: string, roles: StaffRoleName[]): InternalRoute => ({
  summary,
  changesState: false,
  roles,
  success: { status: 200, description: "OK" },
  errors: [],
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
      errors: ["NOT_SIGNED_IN", "RATE_LIMITED"],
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
  "/rules/checks": { GET: read("List checks with state and version.", ["ops", "domain-admin"]) },
  "/rules/checks/{checkId}/state": {
    PUT: {
      summary: "Switch a check to shadow or off. Live is refused here; use /promotions (ADR-006).",
      changesState: true,
      roles: ["ops"],
      params: checkParams,
      body: CheckStateBody,
      success: { status: 202, description: "change proposed, awaits approval" },
      errors: [],
    },
  },
  "/rules/reference-items": {
    GET: read("Reference data.", ["domain-admin", "ops"]),
    POST: {
      summary: "Propose a new or changed reference item; refused without provenance (FR14.2).",
      changesState: true,
      roles: ["domain-admin"],
      success: { status: 202, description: "change proposed" },
      errors: ["MISSING_PROVENANCE"],
    },
  },
  "/rules/changes": {
    GET: read("Pending and past rule changes with who, what, why and source (NFR15).", [
      "ops",
      "domain-admin",
    ]),
  },
  "/rules/changes/{changeId}/approve": {
    POST: {
      summary: "Approve a change; self-approval allowed and logged (D-US18).",
      changesState: true,
      roles: ["ops", "domain-admin"],
      params: changeParams,
      success: { status: 200, description: "approved, new library version" },
      errors: ["NOT_APPROVED", "NOT_FOUND"],
    },
  },
  "/rules/snapshot-export": {
    GET: read("Download a rule snapshot file for the offline runner (C13).", ["ops"]),
  },
  "/test-bills": {
    GET: read("List test bills with source and coverage fields, never content.", [
      "ops",
      "domain-admin",
    ]),
    POST: {
      summary: "Register a consented or synthetic test bill (FR16.2).",
      changesState: true,
      roles: ["ops"],
      success: { status: 201, description: "registered" },
      errors: [],
    },
  },
  "/test-bills/{testBillId}/labels": {
    POST: {
      summary: "Submit one labeller's labels; the other's are never returned (FR16.7).",
      changesState: true,
      roles: ["ops", "domain-admin"],
      params: testBillParams,
      success: { status: 201, description: "stored" },
      errors: ["NOT_FOUND"],
    },
  },
  "/test-bills/{testBillId}/reconciliation": {
    POST: {
      summary: "Record the reconciliation with its reason (FR16.5).",
      changesState: true,
      roles: ["ops", "domain-admin"],
      params: testBillParams,
      success: { status: 201, description: "stored" },
      errors: ["NOT_FOUND"],
    },
  },
  "/test-bills/{testBillId}/withdrawal": {
    POST: {
      summary: "Withdraw a contributor's bill: delete original, labels and reconciliation (ADR-009).",
      changesState: true,
      roles: ["ops"],
      params: testBillParams,
      success: { status: 202, description: "withdrawal recorded" },
      errors: ["NOT_FOUND"],
    },
  },
  "/accuracy-runs": {
    POST: {
      summary: "Import an accuracy-runner result file (C5); refused on unknown version or field.",
      changesState: true,
      roles: ["ops"],
      body: AccuracyRunResult,
      success: { status: 201, description: "imported" },
      errors: ["SCHEMA_VERSION_UNKNOWN", "UNLISTED_FIELD"],
    },
  },
  "/promotions": {
    POST: {
      summary: "Promote a check to live once its accuracy run meets the gate (FR16.12).",
      changesState: true,
      roles: ["ops"],
      body: PromotionBody,
      success: { status: 201, description: "promotion record created, check set live" },
      errors: ["PROMOTION_GATE_FAILED"],
    },
  },
  "/dashboard": {
    GET: read("Reading accuracy, precision by check, missed-issue rate, ratings (FR15.4).", [
      "ops",
      "domain-admin",
    ]),
  },
  "/support-material": {
    GET: read("Support material explaining data practices; no case lookup (FR15.3).", [
      "support",
      "ops",
      "domain-admin",
    ]),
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

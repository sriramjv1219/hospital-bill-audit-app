/*
 * Every C2 operation the internal pages may call (internal-ui security-design section 3; code-
 * generation Step 17), as `"<METHOD> <path template>"`, exactly as in `openapi/internal-api.json`,
 * which `npm run openapi:generate` writes from `scripts/openapi/internalPaths.ts`. The unit may not
 * import the generator (lint boundary), so the list is kept here and a test requires it to equal
 * the document's operations. `ApiClient` accepts only these keys: a raw URL cannot be passed.
 */
export const OPERATION_KEYS = [
  "GET /auth/sign-in",
  "GET /auth/callback",
  "GET /auth/step-up",
  "POST /auth/sign-out",
  "GET /health",
  "GET /accounts",
  "POST /accounts",
  "PUT /accounts/roles",
  "POST /accounts/deactivate",
  "POST /accounts/activate",
  "POST /accounts/anonymise",
  "GET /rules/checks",
  "PUT /rules/checks/{checkId}/state",
  "GET /rules/reference-items",
  "POST /rules/reference-items",
  "GET /rules/catalogue-entries",
  "POST /rules/catalogue-entries",
  "GET /rules/labelling-settings",
  "PUT /rules/labelling-settings",
  "GET /rules/overdue",
  "GET /rules/changes",
  "POST /rules/changes",
  "GET /rules/changes/{changeId}",
  "POST /rules/changes/{changeId}/approve",
  "POST /rules/changes/{changeId}/withdraw",
  "POST /rules/declaration-sync",
  "GET /rules/snapshot-export",
  "GET /test-bills",
  "POST /test-bills",
  "GET /test-bills/coverage",
  "GET /test-bills/{testBillId}",
  "POST /test-bills/{testBillId}/uploads",
  "PUT /test-bills/{testBillId}/uploads/{uploadId}/chunks/{n}",
  "POST /test-bills/{testBillId}/uploads/{uploadId}/complete",
  "GET /test-bills/{testBillId}/pages/{page}",
  "POST /test-bills/{testBillId}/identifier-check",
  "GET /test-bills/{testBillId}/labelling",
  "GET /test-bills/{testBillId}/label-draft",
  "PUT /test-bills/{testBillId}/label-draft",
  "DELETE /test-bills/{testBillId}/label-draft",
  "GET /test-bills/{testBillId}/labels",
  "POST /test-bills/{testBillId}/labels",
  "GET /test-bills/{testBillId}/differences",
  "POST /test-bills/{testBillId}/reconciliation",
  "GET /residency-decision",
  "POST /residency-decision",
  "GET /test-set/health",
  "POST /test-bills/{testBillId}/withdrawal",
  "POST /withdrawals",
  "GET /quarantine",
  "GET /quarantine/{testBillId}/pages/{page}",
  "POST /quarantine/{testBillId}/redaction",
  "GET /accuracy-runs",
  "POST /accuracy-runs",
  "GET /accuracy-runs/{runId}",
  "GET /promotions",
  "POST /promotions",
  "GET /promotions/{promotionId}",
  "GET /dashboard",
  "POST /exports",
  "GET /exports/{exportId}",
  "GET /exports/{exportId}/parts/{n}",
  "GET /support-material",
  "GET /access-log",
] as const;

/** One C2 operation of the internal API. */
export type OperationKey = (typeof OPERATION_KEYS)[number];

const KNOWN: ReadonlySet<string> = new Set(OPERATION_KEYS);

/** True for a key of the list above. */
export function isOperationKey(key: string): key is OperationKey {
  return KNOWN.has(key);
}

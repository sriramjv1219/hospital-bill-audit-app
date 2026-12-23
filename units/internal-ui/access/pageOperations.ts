/*
 * The C2 operations each internal page calls (internal-ui functional-spec section 3; security-design
 * section 3; NFR7.2; code-generation Step 15), as `"<METHOD> <path template>"` exactly as in
 * `openapi/internal-api.json`. Test (b) keeps each page's roles equal to the union of these
 * operations' `x-roles`; each page's Jest test fails on a call outside its row. Data only.
 */

/** The operations of one page. */
export type PageOperations = readonly string[];

/** Every internal page by route pattern; sign-in and Home call no operation (Home only links). */
export const INTERNAL_PAGE_OPERATIONS: Readonly<Record<string, PageOperations>> = Object.freeze({
  "/internal/sign-in": Object.freeze([]),
  "/internal": Object.freeze([]),
  "/internal/rules/checks": Object.freeze(["GET /rules/checks"]),
  "/internal/rules/checks/{checkId}": Object.freeze([
    "GET /rules/checks",
    "PUT /rules/checks/{checkId}/state",
  ]),
  "/internal/rules/reference-items": Object.freeze([
    "GET /rules/reference-items",
    "POST /rules/reference-items",
  ]),
  "/internal/rules/catalogue": Object.freeze([
    "GET /rules/catalogue-entries",
    "POST /rules/catalogue-entries",
  ]),
  "/internal/rules/labelling-settings": Object.freeze([
    "GET /rules/labelling-settings",
    "PUT /rules/labelling-settings",
  ]),
  "/internal/rules/changes": Object.freeze(["GET /rules/changes", "POST /rules/changes"]),
  "/internal/rules/changes/{changeId}": Object.freeze([
    "GET /rules/changes/{changeId}",
    "POST /rules/changes/{changeId}/approve",
    "POST /rules/changes/{changeId}/withdraw",
  ]),
  "/internal/rules/overdue": Object.freeze(["GET /rules/overdue"]),
  "/internal/rules/tools": Object.freeze([
    "POST /rules/declaration-sync",
    "GET /rules/snapshot-export",
  ]),
  "/internal/test-set/bills": Object.freeze(["GET /test-bills"]),
  "/internal/test-set/labelling": Object.freeze(["GET /test-bills"]),
  "/internal/test-set/bills/new": Object.freeze(["POST /test-bills"]),
  "/internal/test-set/bills/{testBillId}": Object.freeze([
    "GET /test-bills/{testBillId}",
    "GET /test-bills/{testBillId}/pages/{page}",
    "POST /test-bills/{testBillId}/uploads",
    "PUT /test-bills/{testBillId}/uploads/{uploadId}/chunks/{n}",
    "POST /test-bills/{testBillId}/uploads/{uploadId}/complete",
  ]),
  // `GET test-bills/{id}` added in Group 3 for the page list (Step 34; same roles, listed for the founder).
  "/internal/test-set/bills/{testBillId}/identifier-check": Object.freeze([
    "GET /test-bills/{testBillId}",
    "GET /test-bills/{testBillId}/pages/{page}",
    "POST /test-bills/{testBillId}/identifier-check",
  ]),
  "/internal/test-set/bills/{testBillId}/label": Object.freeze([
    "GET /test-bills/{testBillId}/labelling",
    "GET /test-bills/{testBillId}/label-draft",
    "PUT /test-bills/{testBillId}/label-draft",
    "DELETE /test-bills/{testBillId}/label-draft",
    "POST /test-bills/{testBillId}/labels",
    "GET /test-bills/{testBillId}/pages/{page}",
  ]),
  "/internal/test-set/bills/{testBillId}/reconcile": Object.freeze([
    "GET /test-bills/{testBillId}/differences",
    "GET /test-bills/{testBillId}/labels",
    "POST /test-bills/{testBillId}/reconciliation",
  ]),
  "/internal/test-set/bills/{testBillId}/withdraw": Object.freeze([
    "POST /test-bills/{testBillId}/withdrawal",
  ]),
  "/internal/test-set/withdrawals": Object.freeze(["POST /withdrawals"]),
  "/internal/test-set/quarantine": Object.freeze(["GET /quarantine"]),
  // `GET quarantine` added in Group 3 for the page count (Step 38; same role, listed for the founder).
  "/internal/test-set/quarantine/{testBillId}": Object.freeze([
    "GET /quarantine",
    "GET /quarantine/{testBillId}/pages/{page}",
    "POST /test-bills/{testBillId}/uploads",
    "PUT /test-bills/{testBillId}/uploads/{uploadId}/chunks/{n}",
    "POST /test-bills/{testBillId}/uploads/{uploadId}/complete",
    "POST /quarantine/{testBillId}/redaction",
  ]),
  "/internal/test-set/coverage": Object.freeze(["GET /test-bills/coverage"]),
  "/internal/quality/runs": Object.freeze(["GET /accuracy-runs", "POST /accuracy-runs"]),
  "/internal/quality/runs/{runId}": Object.freeze(["GET /accuracy-runs/{runId}"]),
  "/internal/quality/promotions": Object.freeze([
    "GET /promotions",
    "GET /promotions/{promotionId}",
  ]),
  "/internal/quality/promote/{checkId}": Object.freeze([
    "GET /rules/checks",
    "GET /accuracy-runs",
    "GET /accuracy-runs/{runId}",
    "POST /promotions",
  ]),
  "/internal/quality/dashboard": Object.freeze(["GET /dashboard"]),
  "/internal/quality/exports": Object.freeze([
    "POST /exports",
    "GET /exports/{exportId}",
    "GET /exports/{exportId}/parts/{n}",
  ]),
  "/internal/admin/accounts": Object.freeze([
    "GET /accounts",
    "POST /accounts",
    "PUT /accounts/roles",
    "POST /accounts/deactivate",
    "POST /accounts/activate",
    "POST /accounts/anonymise",
  ]),
  "/internal/admin/access-log": Object.freeze(["GET /access-log"]),
  "/internal/admin/residency": Object.freeze([
    "GET /residency-decision",
    "POST /residency-decision",
  ]),
  "/internal/support": Object.freeze(["GET /support-material"]),
});

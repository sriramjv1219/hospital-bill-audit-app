import "server-only";
import type { Result } from "@/contracts/types/errors";
import { fail, ok } from "@/contracts/server/errors/result";
import { LABELLED_BILL_VERSIONS, LabelledBill } from "@/units/bill-analysis/model/checks";

/**
 * bill-analysis's strict LabelledBill check, for test-set-quality's labels (test-set-quality
 * code-generation Q7 A; change note CN-51). The container binds it as the contracts
 * `LabelledBillValidator`, so test-set-quality checks a label against the one schema the accuracy
 * runner's checks read, without importing bill-analysis. Pure: no store, no reader, no logging.
 *
 * The version is read first (`SCHEMA_VERSION_UNKNOWN`), then the whole value against the strict
 * schema (`VALIDATION_FAILED`, whose reason names the first failing path, never a value).
 */
export function parseLabelledBill(value: unknown): Result<LabelledBill> {
  const version =
    typeof value === "object" && value !== null
      ? (value as { schemaVersion?: unknown }).schemaVersion
      : undefined;
  if (!(LABELLED_BILL_VERSIONS as readonly unknown[]).includes(version)) {
    return fail("SCHEMA_VERSION_UNKNOWN", "labelled bill version is not known");
  }
  const parsed = LabelledBill.safeParse(value);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    const path = (issue?.path ?? []).map(String).join(".").slice(0, 150);
    return fail(
      "VALIDATION_FAILED",
      `labelled bill does not match its shape at ${path || "(root)"}`,
    );
  }
  return ok(parsed.data);
}

import "@/units/test-set-quality/boundary";
import { createHash } from "node:crypto";
import type { Result } from "@/contracts/types/errors";
import type { AccuracyRunId } from "@/contracts/types/ids";
import type { AccuracyRunDetail, AccuracyRunSummary } from "@/contracts/types/interfaces/units";
import { fail, ok } from "@/contracts/server/errors/result";
import { newId } from "@/contracts/server/ids/newId";
import { log } from "@/contracts/server/log/logger";
import {
  AccuracyRunRefInput,
  ImportAccuracyRunInput,
  TestSetStaffInput,
} from "@/contracts/server/schemas/operations";
import { readVersioned } from "@/contracts/server/versioning/readVersioned";
import {
  AccuracyRunRecord,
  realBillsOf,
  withdrawnSinceOf,
} from "@/units/test-set-quality/model/runs";
import {
  authorize,
  instantOf,
  LABELLERS,
  OPS,
  parse,
  runOperation,
  type OperationDeps,
} from "@/units/test-set-quality/run";
import type { TestSetStore } from "@/units/test-set-quality/store/store";

/*
 * Importing an accuracy run and reading runs (functional-spec W8; BR7.1 to BR7.5; AC9.3.2;
 * code-generation Step 48). The result file is read in this order: its version first
 * (SCHEMA_VERSION_UNKNOWN), then the strict C5 schema (UNLISTED_FIELD, VALIDATION_FAILED), then
 * the bills it names. The file is never echoed and never logged: the run keeps IDs and scores only,
 * with the file's fingerprint and who imported it.
 */

/** What the import and the run reads need. */
export interface ImportDeps extends OperationDeps {
  readonly store: TestSetStore;
}

/** The most bill IDs a RUN_BILLS_INVALID answer lists (BR7.2). */
export const MAX_INVALID_IDS = 100;

/**
 * The fingerprint of an imported file: SHA-256 of its JSON as received (the route parses the body
 * once, so this is the JSON text of that value with its own key order).
 */
export function fileFingerprint(file: unknown): string {
  return createHash("sha256").update(JSON.stringify(file)).digest("hex");
}

/** W8: imports one result file (BR7.1 to BR7.5). */
export function importAccuracyRun(
  deps: ImportDeps,
  raw: unknown,
): Promise<Result<{ accuracyRunId: AccuracyRunId }>> {
  return runOperation(deps, "importAccuracyRun", async () => {
    const input = parse(ImportAccuracyRunInput, raw);
    if (!input.ok) return input;
    const i = input.value;
    const allowed = await authorize(deps, {
      staffId: i.staffId,
      roles: OPS,
      action: "write",
      targetType: "accuracy-run",
    });
    if (!allowed.ok) return allowed;
    // BR7.1: version first, then every field at every depth.
    const result = readVersioned("accuracy-run-result", i.file);
    if (!result.ok) return result;
    const file = result.value;
    const record = AccuracyRunRecord.parse({
      accuracyRunId: newId("AccuracyRunId"),
      runId: file.runId,
      fileSha256: fileFingerprint(i.file),
      ranAt: file.ranAt,
      readerName: file.readerName,
      readerVersion: file.readerVersion,
      promptOrModelVersion: file.promptOrModelVersion,
      ruleLibraryVersion: file.ruleLibraryVersion,
      referenceDataVersions: file.referenceDataVersions,
      serviceApproved: file.serviceApproved,
      perBill: file.perBill,
      lineAccuracyPdf: file.lineAccuracyPdf,
      lineAccuracyPhoto: file.lineAccuracyPhoto,
      perCheck: file.perCheck,
      coverage: file.coverage,
      importedBy: i.staffId,
      importedAt: instantOf(deps.clock),
    });
    const answer = await deps.store.transaction("app", async (tx) => {
      const named = [...new Set(record.perBill.map((b) => b.testBillId))];
      const bills = new Map((await tx.billsByIds(named)).map((b) => [b.testBillId as string, b]));
      // BR7.2: every bill registered, and not withdrawn before the run's date.
      const ranAt = Date.parse(record.ranAt);
      const invalid = named.filter((id) => {
        const bill = bills.get(id);
        return (
          !bill ||
          (bill.state === "withdrawn" &&
            bill.withdrawnAt !== undefined &&
            Date.parse(bill.withdrawnAt) < ranAt)
        );
      });
      if (invalid.length > 0) {
        const refused = fail("RUN_BILLS_INVALID", "the run names bills not in the set at its date");
        return { ...refused, details: { testBillIds: invalid.slice(0, MAX_INVALID_IDS) } };
      }
      // BR7.4: a run naming a real bill must have been read on an approved service.
      if (!record.serviceApproved && realBillsOf(record, bills) > 0)
        return fail("SERVICE_NOT_APPROVED", "a run naming a real bill needs an approved service");
      // BR7.3: once only (refused ALREADY_IMPORTED by the store).
      await tx.insertRun(record);
      return ok({ accuracyRunId: record.accuracyRunId });
    });
    if (answer.ok)
      log("test-set.run-imported", { count: record.perBill.length, testSetOutcome: "ok" });
    return answer;
  });
}

/** The staff view of a run (BR7.5; AC9.3.2): IDs and scores, with its withdrawn bills counted. */
export function runSummaryOf(
  run: AccuracyRunRecord,
  sources: ReadonlyMap<string, { source: "consented" | "synthetic" | "beta" }>,
  withdrawn: ReadonlySet<string>,
): AccuracyRunSummary {
  return {
    accuracyRunId: run.accuracyRunId,
    runId: run.runId,
    ranAt: run.ranAt,
    ruleLibraryVersion: run.ruleLibraryVersion,
    serviceApproved: run.serviceApproved,
    bills: run.perBill.length,
    realBills: realBillsOf(run, sources),
    lineAccuracyPdf: run.lineAccuracyPdf,
    lineAccuracyPhoto: run.lineAccuracyPhoto,
    checksMeasured: run.perCheck.length,
    importedBy: run.importedBy,
    importedAt: run.importedAt,
    withdrawnSince: withdrawnSinceOf(run, withdrawn),
  };
}

/** The sources and the withdrawn set the run views need, read in one transaction. */
export async function runFacts(
  tx: Parameters<Parameters<TestSetStore["transaction"]>[1]>[0],
  runs: readonly AccuracyRunRecord[],
): Promise<{
  sources: Map<string, { source: "consented" | "synthetic" | "beta" }>;
  withdrawn: Set<string>;
}> {
  const named = [...new Set(runs.flatMap((r) => r.perBill.map((b) => b.testBillId)))];
  const bills = await tx.billsByIds(named);
  return {
    sources: new Map(bills.map((b) => [b.testBillId as string, { source: b.source }])),
    withdrawn: new Set(await tx.withdrawnBillIds()),
  };
}

/** Every imported run, newest first, each with its withdrawn bills marked (AC9.3.2). */
export function listAccuracyRuns(
  deps: ImportDeps,
  raw: unknown,
): Promise<Result<{ runs: readonly AccuracyRunSummary[] }>> {
  return runOperation(deps, "listAccuracyRuns", async () => {
    const input = parse(TestSetStaffInput, raw);
    if (!input.ok) return input;
    const allowed = await authorize(deps, {
      staffId: input.value.staffId,
      roles: LABELLERS,
      action: "list",
      targetType: "accuracy-run",
    });
    if (!allowed.ok) return allowed;
    return deps.store.transaction("app", async (tx) => {
      const runs = await tx.runs();
      const facts = await runFacts(tx, runs);
      return ok({ runs: runs.map((r) => runSummaryOf(r, facts.sources, facts.withdrawn)) });
    });
  });
}

/** One run with its per-check scores (AC9.3.2: the scores stand; withdrawn bills are counted). */
export function readAccuracyRun(
  deps: ImportDeps,
  raw: unknown,
): Promise<Result<AccuracyRunDetail>> {
  return runOperation(deps, "readAccuracyRun", async () => {
    const input = parse(AccuracyRunRefInput, raw);
    if (!input.ok) return input;
    const i = input.value;
    const allowed = await authorize(deps, {
      staffId: i.staffId,
      roles: LABELLERS,
      action: "read",
      targetType: "accuracy-run",
      targetId: i.accuracyRunId,
    });
    if (!allowed.ok) return allowed;
    return deps.store.transaction("app", async (tx) => {
      const run = await tx.run(i.accuracyRunId);
      if (!run) return fail("NOT_FOUND", "no such run");
      const facts = await runFacts(tx, [run]);
      return ok({
        ...runSummaryOf(run, facts.sources, facts.withdrawn),
        perCheck: run.perCheck,
      });
    });
  });
}

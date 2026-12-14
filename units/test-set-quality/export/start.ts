import "@/units/test-set-quality/boundary";
import type { ErrorCode, Failure, Result } from "@/contracts/types/errors";
import type { ExportId, StaffId, StaffSessionId, TestBillId } from "@/contracts/types/ids";
import type { ExportView } from "@/contracts/types/interfaces/units";
import type { AccessLogAction } from "@/contracts/server/vocabulary/accessLog";
import { fail, ok } from "@/contracts/server/errors/result";
import { newId } from "@/contracts/server/ids/newId";
import { log } from "@/contracts/server/log/logger";
import { ExportRefInput, StartExportInput } from "@/contracts/server/schemas/operations";
import { STEP_UP_WITHIN_SECONDS } from "@/units/test-set-quality/boundary";
import type { ExportArchiveRecord } from "@/units/test-set-quality/model/entities";
import { inForce } from "@/units/test-set-quality/model/residency";
import {
  MAX_EXPORT_BYTES,
  TAR_BLOCK,
  servedParts,
  tarEntryBytes,
} from "@/units/test-set-quality/model/runs";
import {
  authorize,
  instantOf,
  OPS,
  parse,
  runOperation,
  type OperationDeps,
} from "@/units/test-set-quality/run";
import type { TestSetStore, TestSetTx } from "@/units/test-set-quality/store/store";

/*
 * Starting an export and reading its state (functional-spec W12; security-design section 6;
 * BR11.3; NFR7.11, NFR14.5; infrastructure R-13; code-generation Step 50).
 *
 * `startExport` (ops with a second factor within 10 minutes) checks the selection before anything
 * is logged or written: a residency decision in force (REAL_BILLS_NOT_ALLOWED), and every bill
 * registered, real, in the set and reconciled (VALIDATION_FAILED naming the IDs). It refuses
 * EXPORT_TOO_LARGE, naming the size, when the selection's stored size plus a margin for tar
 * headers and labels is over 2 GiB. Then it writes one access-log entry per bill (action `export`,
 * target type `export`) and, in one transaction, the archive in state `building` at generation 0
 * with its stored selection; a second export of the same account while one is building, or ready
 * and not expired, is ALREADY_IN_FORCE (NFR14.5).
 *
 * `readExport` answers the archive to the account that started it only, with no entry: the access
 * check runs through `checkAccess` (R-13). Any other account gets NOT_FOUND.
 */

/** A refusal with bounded details, which the internal boundary passes on (CN-50). */
type DetailedFailure = Failure & {
  readonly details: { readonly testBillIds?: readonly string[]; readonly sizeBytes?: number };
};

/** What starting and reading an export need. */
export interface ExportDeps extends OperationDeps {
  readonly store: TestSetStore;
}

/** Bytes added per bill for its three JSON files beyond the labels' own size (headers included). */
export const PER_BILL_MARGIN_BYTES = 3 * TAR_BLOCK + 8 * 1024;

/**
 * The access check with no entry (CN-TQ5): the role, and with `stepUp` a second factor within 10
 * minutes. A missing session is STEP_UP_REQUIRED with `stepUp`, else NOT_SIGNED_IN. A role
 * refusal is passed to `authorize`, so it is logged as role-denied like every other (BR11.2).
 */
export async function checkExportAccess(
  deps: OperationDeps,
  request: {
    readonly staffId: StaffId;
    readonly staffSessionId?: StaffSessionId;
    readonly action: AccessLogAction;
    readonly exportId: ExportId;
    readonly stepUp: boolean;
  },
): Promise<Result<void>> {
  if (!request.staffSessionId) {
    return request.stepUp
      ? fail("STEP_UP_REQUIRED", "a recent second factor is needed")
      : fail("NOT_SIGNED_IN", "no staff session");
  }
  const answer = await deps.access.checkAccess({
    staffId: request.staffId,
    staffSessionId: request.staffSessionId,
    roles: [...OPS],
    action: request.action,
    targetType: "export",
    targetId: request.exportId,
    ...(request.stepUp ? { stepUpWithinSeconds: STEP_UP_WITHIN_SECONDS } : {}),
  });
  if (answer.ok) return answer;
  if (answer.error.code === "ROLE_DENIED") {
    // BR11.2: a role refusal is logged as role-denied; `authorize` writes that entry and refuses.
    const denied = await authorize(deps, {
      staffId: request.staffId,
      roles: OPS,
      action: request.action,
      targetType: "export",
      targetId: request.exportId,
    });
    return denied.ok ? fail("ROLE_DENIED", "role missing") : denied;
  }
  const passed: readonly ErrorCode[] = ["STEP_UP_REQUIRED", "STORE_UNAVAILABLE", "NOT_SIGNED_IN"];
  return passed.includes(answer.error.code)
    ? answer
    : fail("STORE_UNAVAILABLE", "the access check could not be made");
}

/** The selection's checked size: pages as tar entries, a margin per bill, the manifest and end. */
async function selectionSize(tx: TestSetTx, ids: readonly TestBillId[]): Promise<number> {
  let total = tarEntryBytes(64 * ids.length + 256) + 2 * TAR_BLOCK;
  for (const id of ids) {
    for (const file of await tx.billFiles(id)) {
      if (file.kind === "redacted") total += tarEntryBytes(file.sizeBytes);
    }
    const labels = await tx.labels(id);
    const largest = Math.max(0, ...labels.map((l) => JSON.stringify(l).length));
    // answer-key.json and labelled-bill.json each hold at most the label's content, pretty-printed.
    total += 2 * 2 * largest + PER_BILL_MARGIN_BYTES;
  }
  return total;
}

/** Why a selected bill cannot be exported, or undefined when it can. */
async function unusable(tx: TestSetTx, id: TestBillId): Promise<boolean> {
  const bill = await tx.bill(id);
  if (!bill || bill.source === "synthetic" || bill.state !== "in-set") return true;
  return (await tx.reconciliation(id)) === undefined;
}

/** W12: starts an export of reconciled, in-set real bills (BR11.3). */
export function startExport(
  deps: ExportDeps,
  raw: unknown,
): Promise<Result<{ exportId: ExportId }>> {
  return runOperation(deps, "startExport", async () => {
    const input = parse(StartExportInput, raw);
    if (!input.ok) return input;
    const i = input.value;
    const exportId = newId("ExportId");
    // The role and the second factor first, with no entry: nothing is logged for a refusal.
    const access = await checkExportAccess(deps, {
      staffId: i.staffId,
      ...(i.staffSessionId ? { staffSessionId: i.staffSessionId } : {}),
      action: "export",
      exportId,
      stepUp: true,
    });
    if (!access.ok) return access;
    const ids = [...i.testBillIds].sort();
    const checked = await deps.store.transaction(
      "app",
      async (tx): Promise<Result<void> | DetailedFailure> => {
        if (!inForce(await tx.decisionInForce())) {
          return fail("REAL_BILLS_NOT_ALLOWED", "no residency decision is in force");
        }
        const refused: TestBillId[] = [];
        for (const id of ids) if (await unusable(tx, id)) refused.push(id);
        if (refused.length > 0) {
          return {
            ...fail(
              "VALIDATION_FAILED",
              `${refused.length} bill(s) are not reconciled real bills in the set`,
            ),
            details: { testBillIds: refused.slice(0, 100) },
          };
        }
        const sizeBytes = await selectionSize(tx, ids);
        if (sizeBytes > MAX_EXPORT_BYTES) {
          return {
            ...fail("EXPORT_TOO_LARGE", "the selection is over 2 GiB"),
            details: { sizeBytes },
          };
        }
        return ok(undefined);
      },
    );
    if (!checked.ok) return checked;
    // One access-log entry per bill before anything is written (BR11.3).
    for (const id of ids) {
      const allowed = await authorize(deps, {
        staffId: i.staffId,
        roles: OPS,
        action: "export",
        targetType: "export",
        targetId: id,
        stepUp: i.staffSessionId ? { staffSessionId: i.staffSessionId } : {},
      });
      if (!allowed.ok) return allowed;
    }
    const now = instantOf(deps.clock);
    const archive: ExportArchiveRecord = {
      exportId,
      state: "building",
      createdBy: i.staffId,
      createdAt: now,
      generation: 0,
      attempts: 0,
      partsServed: "",
    };
    const started = await deps.store.transaction("app", async (tx) => {
      await tx.startArchive(archive, ids, now);
      return ok({ exportId });
    });
    log("test-set.export", {
      count: ids.length,
      testSetOutcome: started.ok ? "building" : started.error.code,
    });
    return started;
  });
}

/** The archive as its account sees it (R-13): no key, no generation, no bill ID. */
export function exportViewOf(archive: ExportArchiveRecord, bills: number, now: number): ExportView {
  // A ready archive past its hour is shown expired before the hourly job closes it.
  const expired =
    archive.state === "ready" &&
    archive.expiresAt !== undefined &&
    Date.parse(archive.expiresAt) <= now;
  return {
    exportId: archive.exportId,
    state: expired ? "expired" : archive.state,
    bills,
    ...(archive.sizeBytes !== undefined ? { sizeBytes: archive.sizeBytes } : {}),
    ...(archive.partCount !== undefined ? { partCount: archive.partCount } : {}),
    ...(archive.sha256 !== undefined ? { sha256: archive.sha256 } : {}),
    ...(archive.expiresAt !== undefined ? { expiresAt: archive.expiresAt } : {}),
    partsServed: servedParts(archive.partsServed),
  };
}

/** The archive's state, to the account that started it only (R-13). */
export function readExport(deps: ExportDeps, raw: unknown): Promise<Result<ExportView>> {
  return runOperation(deps, "readExport", async () => {
    const input = parse(ExportRefInput, raw);
    if (!input.ok) return input;
    const i = input.value;
    const access = await checkExportAccess(deps, {
      staffId: i.staffId,
      ...(i.staffSessionId ? { staffSessionId: i.staffSessionId } : {}),
      action: "read",
      exportId: i.exportId,
      stepUp: false,
    });
    if (!access.ok) return access;
    return deps.store.transaction("app", async (tx) => {
      const archive = await tx.archive(i.exportId);
      if (!archive || archive.createdBy !== i.staffId) return fail("NOT_FOUND", "no such export");
      const bills = (await tx.archiveBillIds(i.exportId)).length;
      return ok(exportViewOf(archive, bills, deps.clock.now()));
    });
  });
}

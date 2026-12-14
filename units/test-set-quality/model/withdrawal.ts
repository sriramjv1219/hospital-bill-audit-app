import "server-only";
import type { Result } from "@/contracts/types/errors";
import type { StaffId } from "@/contracts/types/ids";
import { fail, ok } from "@/contracts/server/errors/result";
import {
  billPageKey,
  billRenderKey,
  exportKey,
  quarantineOriginalKey,
  quarantineRenderKey,
  uploadChunkKey,
} from "@/units/test-set-quality/files/keys";
import {
  CLOSED_EXPORT_STATES,
  type BillFileRecord,
  type ExportArchiveRecord,
  type TestBillRecord,
  type UploadSessionRecord,
  type WithdrawalRecord,
} from "@/units/test-set-quality/model/entities";
import { transition } from "@/units/test-set-quality/model/stateMachine";

/*
 * The withdrawal plan (functional-spec W7; BR6.1 to BR6.3; security-design section 7;
 * code-generation Step 27). A pure function: given the bill, its files, the archives that name it
 * and its open uploads, it answers every record to change and every file key to queue, so the
 * store can make all of it in one transaction. Keys are worked out from the rows, never listed, so
 * no list right is needed; deleting a key that does not exist succeeds.
 */

/** How long a backup may still hold a withdrawn bill (BR6.3): 30 days. */
export const BACKUP_RETENTION_MS = 30 * 24 * 60 * 60 * 1000;

/** What a withdrawal is planned from. */
export interface WithdrawalPlanInput {
  readonly bill: TestBillRecord;
  readonly files: readonly BillFileRecord[];
  /** Every archive whose stored selection names the bill (locked by the store first). */
  readonly archives: readonly ExportArchiveRecord[];
  /** The bill's open upload sessions. */
  readonly uploads: readonly UploadSessionRecord[];
  readonly withdrawalId: string;
  readonly processedBy: StaffId;
  readonly requestedBy: WithdrawalRecord["requestedBy"];
  readonly now: number;
}

/** Every change a withdrawal makes, for one transaction. */
export interface WithdrawalPlan {
  /** The bill as it is kept: the BR6.1 attributes, state withdrawn, staff links cleared. */
  readonly bill: TestBillRecord;
  readonly withdrawal: WithdrawalRecord;
  /** The archives to set `withdrawn` (those not already closed). */
  readonly archives: readonly ExportArchiveRecord[];
  /** The open uploads, set `withdrawn`. */
  readonly uploads: readonly UploadSessionRecord[];
  /** Every file key to queue and delete, sorted, each once. */
  readonly keys: readonly string[];
}

/** The keys a bill's file rows stand for: each page or original and every picture of it. */
export function fileKeysOf(files: readonly BillFileRecord[]): string[] {
  const keys: string[] = [];
  for (const f of files) {
    if (f.kind === "redacted") {
      if (f.fileFormat === "jpeg") continue; // a redacted page is PDF or PNG only (BR2.1)
      keys.push(billPageKey(f.testBillId, f.pageNumber, f.fileFormat));
      keys.push(billRenderKey(f.testBillId, f.pageNumber));
      continue;
    }
    keys.push(quarantineOriginalKey(f.testBillId, f.fileFormat));
    for (let page = 1; page <= f.pageCount; page += 1) {
      keys.push(quarantineRenderKey(f.testBillId, page));
    }
  }
  return keys;
}

/** The keys of every build attempt of an archive: generations 1 to its current one. */
export function archiveKeysOf(archive: Pick<ExportArchiveRecord, "exportId" | "generation">) {
  return Array.from({ length: archive.generation }, (_, g) => exportKey(archive.exportId, g + 1));
}

/** The chunk keys of an upload: 1 to its declared chunk count, received or not. */
export function uploadKeysOf(upload: Pick<UploadSessionRecord, "uploadId" | "chunkCount">) {
  return Array.from({ length: upload.chunkCount }, (_, n) =>
    uploadChunkKey(upload.uploadId, n + 1),
  );
}

/**
 * Plans one withdrawal (BR6.1). Refused `VALIDATION_FAILED` for a bill already withdrawn: the
 * caller answers the existing withdrawal instead.
 */
export function withdrawalPlan(input: WithdrawalPlanInput): Result<WithdrawalPlan> {
  const { bill } = input;
  const next = transition(bill.state, "withdraw");
  if (!next.ok) return next;
  if (next.value !== "withdrawn") return fail("VALIDATION_FAILED", "withdrawal must withdraw");
  const at = new Date(input.now).toISOString();
  const kept: TestBillRecord = {
    testBillId: bill.testBillId,
    source: bill.source,
    state: "withdrawn",
    ...(bill.contributorConsentId ? { contributorConsentId: bill.contributorConsentId } : {}),
    coverage: bill.coverage,
    registeredAt: bill.registeredAt,
    withdrawnAt: at,
  };
  const withdrawal: WithdrawalRecord = {
    withdrawalId: input.withdrawalId,
    testBillId: bill.testBillId,
    requestedBy: input.requestedBy,
    processedBy: input.processedBy,
    withdrawnAt: at,
    contentDeletedAt: at,
    backupExpiresAt: new Date(input.now + BACKUP_RETENTION_MS).toISOString(),
  };
  const archives = input.archives
    .filter((a) => !CLOSED_EXPORT_STATES.includes(a.state))
    .map((a) => ({ ...a, state: "withdrawn" as const, closedAt: at }));
  const uploads = input.uploads
    .filter((u) => u.state === "open")
    .map((u) => ({ ...u, state: "withdrawn" as const, closedAt: at }));
  const keys = new Set<string>([
    ...fileKeysOf(input.files.filter((f) => f.testBillId === bill.testBillId)),
    ...input.archives.flatMap(archiveKeysOf),
    ...input.uploads.flatMap(uploadKeysOf),
  ]);
  return ok({ bill: kept, withdrawal, archives, uploads, keys: [...keys].sort() });
}

/** True when a withdrawal has nothing left to do: no queued file and caches cleared. */
export function withdrawalComplete(
  withdrawal: Pick<WithdrawalRecord, "cachesClearedAt">,
  pendingKeys: number,
): boolean {
  return pendingKeys === 0 && withdrawal.cachesClearedAt !== undefined;
}

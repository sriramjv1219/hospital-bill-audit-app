import "server-only";
import { z } from "zod";
import type { TestBillId } from "@/contracts/types/ids";
import { ids, instant } from "@/contracts/server/schemas/primitives";
import { parseTestSetKey, quarantineOriginalKey } from "@/units/test-set-quality/files/keys";
import type { BillFileRecord, TestBillRecord } from "@/units/test-set-quality/model/entities";
import type { SweepFacts } from "@/units/test-set-quality/model/sweep";

/*
 * The restore rules (reliability-design section 8, steps 3 to 6; BR6.3; code-generation Step 27).
 * Pure functions: the restore script reads the restored store and file area, and these decide what
 * to change. Steps 1 and 7 (closing the store, restoring the backups, opening the store again) stay
 * with a person.
 */

/**
 * One line of the access log's second copy in the logging service (rules-access's
 * `accesslog.entry` audit copy). Only the fields the restore needs are read; any other field of the
 * line is ignored, and a line of another event is skipped.
 */
export const AccessLogCopyLine = z.object({
  event: z.literal("accesslog.entry"),
  staffId: ids.StaffId.optional(),
  entryAt: instant,
  accessAction: z.string().min(1).max(64),
  accessTargetType: z.string().min(1).max(64),
  accessTargetId: z.string().min(1).max(80).optional(),
  accessOutcome: z.string().min(1).max(64).optional(),
});
/** One access-log copy line. */
export type AccessLogCopyLine = z.output<typeof AccessLogCopyLine>;

/** What the access log says happened to the test set after the backup time. */
export interface AccessLogAfterBackup {
  /** Bills withdrawn after the backup, each with who processed it (step 3). */
  readonly withdrawals: readonly { readonly testBillId: TestBillId; readonly staffId: string }[];
  /** Bills written by a staff member after the backup: identifier checks among them (step 5). */
  readonly checked: ReadonlySet<TestBillId>;
}

const isBillId = (value: string | undefined): value is TestBillId =>
  value !== undefined && ids.TestBillId.safeParse(value).success;

/**
 * Reads the access-log copy (JSON lines) and keeps the allowed test-set entries after `backupAt`
 * (steps 3 and 5). A withdrawal is an allowed `write` of target type `withdrawal` naming a bill. An
 * identifier check is an allowed `write` of a `test-bill` naming a bill: the only such write on an
 * in-set bill, since uploads take only bills awaiting the check.
 */
export function accessLogAfter(lines: readonly unknown[], backupAt: number): AccessLogAfterBackup {
  const withdrawals = new Map<TestBillId, string>();
  const checked = new Set<TestBillId>();
  for (const raw of lines) {
    const parsed = AccessLogCopyLine.safeParse(raw);
    if (!parsed.success) continue;
    const line = parsed.data;
    if (Date.parse(line.entryAt) <= backupAt) continue;
    if (line.accessOutcome !== undefined && line.accessOutcome !== "allowed") continue;
    if (line.accessAction !== "write" || !isBillId(line.accessTargetId)) continue;
    if (line.accessTargetType === "withdrawal" && line.staffId) {
      if (!withdrawals.has(line.accessTargetId)) withdrawals.set(line.accessTargetId, line.staffId);
    }
    if (line.accessTargetType === "test-bill") checked.add(line.accessTargetId);
  }
  return {
    withdrawals: [...withdrawals].map(([testBillId, staffId]) => ({ testBillId, staffId })),
    checked,
  };
}

/**
 * Step 4: every restored bill awaiting redaction whose original is gone from `quarantine/` (the
 * file area was not restored with the database) is lost: it is deleted with its consent and a
 * `lost-in-restore` deletion event. One whose original still exists is kept.
 */
export function lostInRestore(
  bills: readonly TestBillRecord[],
  files: readonly BillFileRecord[],
  stored: ReadonlySet<string>,
): TestBillId[] {
  return bills
    .filter((b) => b.state === "awaiting-redaction")
    .filter((b) => {
      const original = files.find(
        (f) => f.testBillId === b.testBillId && f.kind === "quarantined-original",
      );
      return !original || !stored.has(quarantineOriginalKey(b.testBillId, original.fileFormat));
    })
    .map((b) => b.testBillId)
    .sort();
}

/**
 * Step 5: every restored in-set real bill whose identifier check is in the access log after the
 * backup goes back to awaiting the check, with the check cleared, so a second person checks it
 * again.
 */
export function returnToCheck(
  bills: readonly TestBillRecord[],
  checked: ReadonlySet<TestBillId>,
): TestBillRecord[] {
  return bills
    .filter((b) => b.state === "in-set" && b.source !== "synthetic" && checked.has(b.testBillId))
    .map((b) => {
      const { identifierCheckedBy: _by, identifierCheckedAt: _at, ...rest } = b;
      void _by;
      void _at;
      return { ...rest, state: "awaiting-check" as const };
    });
}

/**
 * Step 6: an object of the restored file area with no matching row was accepted after the backup
 * and goes; so does everything under `exports/` and `quarantine/tmp/`. Unlike the hourly sweep
 * there is no grace period: the store is closed while this runs. A key outside the fixed forms is
 * kept for a person to look at.
 */
export function restoreOrphan(key: string, facts: SweepFacts): boolean {
  const parsed = parseTestSetKey(key);
  if (!parsed) return false;
  const row = (id: string, kind: BillFileRecord["kind"], page?: number) =>
    facts.files.some(
      (f) =>
        f.testBillId === id && f.kind === kind && (page === undefined || f.pageNumber === page),
    );
  switch (parsed.kind) {
    case "export":
    case "quarantine-tmp":
      return true;
    case "bill-page":
      return (
        !facts.bills.has(parsed.testBillId) ||
        facts.bills.get(parsed.testBillId) === "withdrawn" ||
        !row(parsed.testBillId, "redacted", parsed.page)
      );
    case "bill-render":
      return !row(parsed.testBillId, "redacted", parsed.page);
    case "quarantine-original":
    case "quarantine-render":
      return !row(parsed.testBillId, "quarantined-original");
    case "upload-chunk":
      return !facts.uploads.has(parsed.uploadId);
    case "health":
      return false;
  }
}

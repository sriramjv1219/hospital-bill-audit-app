// Step 29: the withdrawal plan (BR6.1 to BR6.3; security-design section 7) for every bill state,
// with archives in each state and open uploads. Synthetic data only.
import type { ExportId, StaffId, TestBillId, UploadId } from "@/contracts/types/ids";
import {
  EXPORT_ARCHIVE_STATES,
  ExportArchiveRecord,
  FileDeletionPendingRecord,
  WithdrawalRecord,
  type BillFileRecord,
  type TestBillRecord,
  type UploadSessionRecord,
} from "@/units/test-set-quality/model/entities";
import {
  archiveKeysOf,
  BACKUP_RETENTION_MS,
  fileKeysOf,
  uploadKeysOf,
  withdrawalComplete,
  withdrawalPlan,
} from "@/units/test-set-quality/model/withdrawal";
import { billRecord } from "./fixtures";

const STAFF = "stf_WWWWWWWWWWWWWWWWWWWWWW" as StaffId;
const NOW = Date.parse("2026-12-13T10:00:00.000Z");
const WITHDRAWAL = "wdr_AAAAAAAAAAAAAAAAAAAAAA";

function page(id: TestBillId, n: number, format: "pdf" | "png" = "png"): BillFileRecord {
  return {
    testBillId: id,
    kind: "redacted",
    pageNumber: n,
    fileFormat: format,
    sha256: "a".repeat(64),
    sizeBytes: 10,
    storedAt: "2026-12-13T09:00:00.000Z",
    pageCount: 1,
    pagesRendered: 1,
    renderAttempts: 0,
  };
}

function original(id: TestBillId, pageCount = 3): BillFileRecord {
  return {
    ...page(id, 1, "png"),
    kind: "quarantined-original",
    fileFormat: "pdf",
    pageCount,
    pagesRendered: 0,
    deleteBy: "2026-12-20T09:00:00.000Z",
  };
}

function archive(state: ExportArchiveRecord["state"], generation = 2): ExportArchiveRecord {
  const closed = ["withdrawn", "downloaded", "expired", "deleted", "failed"].includes(state);
  return {
    exportId: `exp_${state.padEnd(22, "X").slice(0, 22)}` as ExportId,
    state,
    createdBy: STAFF,
    createdAt: "2026-12-13T09:00:00.000Z",
    generation,
    attempts: generation,
    partsServed: "",
    ...(state === "ready"
      ? {
          readyGeneration: generation,
          expiresAt: "2026-12-13T11:00:00.000Z",
          partCount: 1,
          sha256: "b".repeat(64),
        }
      : {}),
    ...(closed ? { closedAt: "2026-12-13T09:30:00.000Z" } : {}),
  };
}

function upload(id: TestBillId, state: UploadSessionRecord["state"] = "open"): UploadSessionRecord {
  return {
    uploadId: "upl_UUUUUUUUUUUUUUUUUUUUUU" as UploadId,
    testBillId: id,
    pageNumber: 2,
    format: "png",
    totalBytes: 5_000_000,
    chunkCount: 2,
    chunks: { "1": 4_194_304 },
    state,
    createdBy: STAFF,
    createdAt: "2026-12-13T09:00:00.000Z",
    expiresAt: "2026-12-14T09:00:00.000Z",
    ...(state === "open" ? {} : { closedAt: "2026-12-13T09:10:00.000Z" }),
  };
}

function plan(bill: TestBillRecord, extra: Partial<Parameters<typeof withdrawalPlan>[0]> = {}) {
  return withdrawalPlan({
    bill,
    files: [],
    archives: [],
    uploads: [],
    withdrawalId: WITHDRAWAL,
    processedBy: STAFF,
    requestedBy: "contributor",
    now: NOW,
    ...extra,
  });
}

describe("withdrawalPlan (BR6.1)", () => {
  const states = ["awaiting-redaction", "awaiting-check", "in-set"] as const;
  for (const state of states) {
    it(`withdraws a bill from ${state}, keeping only the BR6.1 attributes`, () => {
      const bill = billRecord({
        source: "consented",
        state,
        contributorConsentId: "ccn_CCCCCCCCCCCCCCCCCCCCCC" as never,
        registeredBy: STAFF,
        redactedBy: STAFF,
        identifierCheckedBy: STAFF,
        identifierCheckedAt: "2026-12-13T09:00:00.000Z",
      });
      const answer = plan(bill);
      expect(answer.ok).toBe(true);
      if (!answer.ok) return;
      expect(Object.keys(answer.value.bill).sort()).toEqual(
        [
          "contributorConsentId",
          "coverage",
          "registeredAt",
          "source",
          "state",
          "testBillId",
          "withdrawnAt",
        ].sort(),
      );
      expect(answer.value.bill.state).toBe("withdrawn");
      expect(answer.value.bill.withdrawnAt).toBe(new Date(NOW).toISOString());
      expect(WithdrawalRecord.safeParse(answer.value.withdrawal).success).toBe(true);
    });
  }

  it("refuses a bill that is already withdrawn, so the caller answers the earlier withdrawal", () => {
    const answer = plan(
      billRecord({ state: "withdrawn", withdrawnAt: "2026-12-01T00:00:00.000Z" }),
    );
    expect(answer.ok).toBe(false);
    if (!answer.ok) expect(answer.error.code).toBe("VALIDATION_FAILED");
  });

  it("sets backupExpiresAt exactly 30 days after the request (BR6.3, AC9.3.2)", () => {
    const answer = plan(billRecord());
    if (!answer.ok) throw new Error("plan");
    expect(Date.parse(answer.value.withdrawal.backupExpiresAt) - NOW).toBe(BACKUP_RETENTION_MS);
    expect(BACKUP_RETENTION_MS).toBe(30 * 86_400_000);
    expect(answer.value.withdrawal.completedAt).toBeUndefined();
    expect(answer.value.withdrawal.cachesClearedAt).toBeUndefined();
  });

  it("keeps no consent link for a synthetic bill and records a staff request", () => {
    const answer = plan(billRecord(), { requestedBy: "staff" });
    if (!answer.ok) throw new Error("plan");
    expect(answer.value.bill.contributorConsentId).toBeUndefined();
    expect(answer.value.withdrawal.requestedBy).toBe("staff");
  });

  it("queues every page, picture, original, original picture and chunk key, each once", () => {
    const bill = billRecord({ source: "beta", state: "awaiting-redaction" });
    const id = bill.testBillId;
    const answer = plan(bill, {
      files: [page(id, 1, "pdf"), page(id, 2, "png"), original(id, 2)],
      uploads: [upload(id)],
    });
    if (!answer.ok) throw new Error("plan");
    expect(answer.value.keys).toEqual(
      [
        `bills/${id}/page-01.pdf`,
        `bills/${id}/page-02.png`,
        `bills/${id}/render/page-01.png`,
        `bills/${id}/render/page-02.png`,
        `quarantine/${id}/original.pdf`,
        `quarantine/${id}/render/page-001.png`,
        `quarantine/${id}/render/page-002.png`,
        "uploads/upl_UUUUUUUUUUUUUUUUUUUUUU/1",
        "uploads/upl_UUUUUUUUUUUUUUUUUUUUUU/2",
      ].sort(),
    );
    expect(new Set(answer.value.keys).size).toBe(answer.value.keys.length);
    for (const key of answer.value.keys) {
      const row = { key, queuedAt: new Date(NOW).toISOString(), attempts: 0 };
      expect(FileDeletionPendingRecord.safeParse(row).success).toBe(true);
    }
  });

  it("sets open uploads withdrawn and leaves closed ones as they were", () => {
    const bill = billRecord({ source: "consented", state: "awaiting-check" });
    const answer = plan(bill, {
      uploads: [upload(bill.testBillId), upload(bill.testBillId, "completed")],
    });
    if (!answer.ok) throw new Error("plan");
    expect(answer.value.uploads).toHaveLength(1);
    expect(answer.value.uploads[0]).toMatchObject({ state: "withdrawn" });
    expect(answer.value.uploads[0]!.closedAt).toBe(new Date(NOW).toISOString());
  });

  for (const state of EXPORT_ARCHIVE_STATES) {
    it(`handles an archive in state ${state}: keys of every generation, withdrawn unless closed`, () => {
      const a = archive(state, 3);
      expect(ExportArchiveRecord.safeParse(a).success).toBe(true);
      const answer = plan(billRecord(), { archives: [a] });
      if (!answer.ok) throw new Error("plan");
      expect(answer.value.keys).toEqual([1, 2, 3].map((g) => `exports/${a.exportId}/${g}.tar`));
      const open = state === "building" || state === "ready";
      expect(answer.value.archives.map((x) => x.state)).toEqual(open ? ["withdrawn"] : []);
    });
  }
});

describe("the key helpers", () => {
  it("gives no key for an archive that was never claimed", () => {
    expect(
      archiveKeysOf({ exportId: "exp_AAAAAAAAAAAAAAAAAAAAAA" as ExportId, generation: 0 }),
    ).toEqual([]);
  });

  it("gives every chunk number of an upload, received or not", () => {
    expect(
      uploadKeysOf({ uploadId: "upl_AAAAAAAAAAAAAAAAAAAAAA" as UploadId, chunkCount: 3 }),
    ).toEqual([1, 2, 3].map((n) => `uploads/upl_AAAAAAAAAAAAAAAAAAAAAA/${n}`));
  });

  it("skips a redacted JPEG row, which BR2.1 never stores", () => {
    const id = billRecord().testBillId;
    expect(fileKeysOf([{ ...page(id, 1), fileFormat: "jpeg" }])).toEqual([]);
  });
});

describe("withdrawalComplete", () => {
  it("is complete only with no queued file and caches cleared", () => {
    expect(withdrawalComplete({ cachesClearedAt: "2026-12-13T10:00:00.000Z" }, 0)).toBe(true);
    expect(withdrawalComplete({ cachesClearedAt: "2026-12-13T10:00:00.000Z" }, 1)).toBe(false);
    expect(withdrawalComplete({}, 0)).toBe(false);
  });
});

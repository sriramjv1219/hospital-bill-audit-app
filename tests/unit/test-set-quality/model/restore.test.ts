// Step 29: the restore rules of reliability-design section 8, steps 3 to 6. Synthetic data only.
import type { StaffId, TestBillId } from "@/contracts/types/ids";
import {
  accessLogAfter,
  lostInRestore,
  restoreOrphan,
  returnToCheck,
} from "@/units/test-set-quality/model/restore";
import type { BillFileRecord } from "@/units/test-set-quality/model/entities";
import type { SweepFacts } from "@/units/test-set-quality/model/sweep";
import { billRecord } from "./fixtures";

const BACKUP = Date.parse("2026-12-13T00:00:00.000Z");
const STAFF = "stf_RRRRRRRRRRRRRRRRRRRRRR" as StaffId;
const A = "tbl_AAAAAAAAAAAAAAAAAAAAAA" as TestBillId;
const B = "tbl_BBBBBBBBBBBBBBBBBBBBBB" as TestBillId;

const entry = (over: Record<string, unknown>) => ({
  event: "accesslog.entry",
  staffId: STAFF,
  entryAt: "2026-12-13T05:00:00.000Z",
  accessAction: "write",
  accessTargetType: "withdrawal",
  accessTargetId: A,
  accessOutcome: "allowed",
  accessChannel: "web",
  ...over,
});

describe("accessLogAfter (steps 3 and 5)", () => {
  it("keeps allowed withdrawals and test-bill writes after the backup, once each", () => {
    const after = accessLogAfter(
      [
        entry({}),
        entry({}),
        entry({ accessTargetType: "test-bill", accessTargetId: B }),
        entry({ entryAt: "2026-12-12T23:00:00.000Z", accessTargetId: B }),
      ],
      BACKUP,
    );
    expect(after.withdrawals).toEqual([{ testBillId: A, staffId: STAFF }]);
    expect([...after.checked]).toEqual([B]);
  });

  it("skips denied entries, reads, other events, lines it cannot read and non-bill targets", () => {
    const after = accessLogAfter(
      [
        entry({ accessOutcome: "denied" }),
        entry({ accessAction: "read" }),
        { ...entry({}), event: "auth.sign-in" },
        "not a line",
        entry({ accessTargetId: "exp_AAAAAAAAAAAAAAAAAAAAAA" }),
        entry({ entryAt: "yesterday" }),
      ],
      BACKUP,
    );
    expect(after.withdrawals).toEqual([]);
    expect(after.checked.size).toBe(0);
  });

  it("ignores an entry exactly at the backup time", () => {
    const after = accessLogAfter([entry({ entryAt: new Date(BACKUP).toISOString() })], BACKUP);
    expect(after.withdrawals).toEqual([]);
  });
});

function original(id: TestBillId, format: BillFileRecord["fileFormat"] = "pdf"): BillFileRecord {
  return {
    testBillId: id,
    kind: "quarantined-original",
    pageNumber: 1,
    fileFormat: format,
    sha256: "c".repeat(64),
    sizeBytes: 10,
    storedAt: "2026-12-12T00:00:00.000Z",
    deleteBy: "2026-12-19T00:00:00.000Z",
    pageCount: 1,
    pagesRendered: 0,
    renderAttempts: 0,
  };
}

describe("lostInRestore (step 4)", () => {
  it("names a bill awaiting redaction whose original is gone, and keeps one whose original exists", () => {
    const lost = billRecord({ source: "beta", state: "awaiting-redaction" });
    const kept = billRecord({ source: "beta", state: "awaiting-redaction" });
    const stored = new Set([`quarantine/${kept.testBillId}/original.jpg`]);
    expect(
      lostInRestore(
        [lost, kept, billRecord()],
        [original(lost.testBillId), original(kept.testBillId, "jpeg")],
        stored,
      ),
    ).toEqual([lost.testBillId]);
  });

  it("names a bill awaiting redaction that has no original row at all", () => {
    const bare = billRecord({ source: "beta", state: "awaiting-redaction" });
    expect(lostInRestore([bare], [], new Set())).toEqual([bare.testBillId]);
  });
});

describe("returnToCheck (step 5)", () => {
  it("returns an in-set real bill checked after the backup to awaiting the check, check cleared", () => {
    const bill = billRecord({
      source: "consented",
      contributorConsentId: "ccn_CCCCCCCCCCCCCCCCCCCCCC" as never,
      identifierCheckedBy: STAFF,
      identifierCheckedAt: "2026-12-13T05:00:00.000Z",
    });
    const [back] = returnToCheck([bill], new Set([bill.testBillId]));
    expect(back).toMatchObject({ state: "awaiting-check", testBillId: bill.testBillId });
    expect(back!.identifierCheckedBy).toBeUndefined();
    expect(back!.identifierCheckedAt).toBeUndefined();
  });

  it("leaves synthetic bills, unnamed bills and bills not in the set alone", () => {
    const synthetic = billRecord();
    const unnamed = billRecord({ source: "consented" });
    const waiting = billRecord({ source: "consented", state: "awaiting-check" });
    expect(
      returnToCheck(
        [synthetic, unnamed, waiting],
        new Set([synthetic.testBillId, waiting.testBillId]),
      ),
    ).toEqual([]);
  });
});

describe("restoreOrphan (step 6)", () => {
  const facts: SweepFacts = {
    bills: new Map([
      [A, "in-set"],
      [B, "withdrawn"],
    ]),
    files: [{ testBillId: A, kind: "redacted", pageNumber: 1, fileFormat: "png" }],
    uploads: new Map([["upl_UUUUUUUUUUUUUUUUUUUUUU", "completed"]]),
    archives: new Map(),
  };

  it("deletes everything under exports/ and quarantine/tmp/, with no grace", () => {
    expect(restoreOrphan("exports/exp_EEEEEEEEEEEEEEEEEEEEEE/1.tar", facts)).toBe(true);
    expect(restoreOrphan("quarantine/tmp/TTTTTTTTTTTTTTTTTTTTTT", facts)).toBe(true);
  });

  it("deletes objects with no matching row and keeps those with one", () => {
    expect(restoreOrphan(`bills/${A}/page-01.png`, facts)).toBe(false);
    expect(restoreOrphan(`bills/${A}/page-02.png`, facts)).toBe(true);
    expect(restoreOrphan(`bills/${B}/page-01.png`, facts)).toBe(true);
    expect(restoreOrphan(`bills/${A}/render/page-01.png`, facts)).toBe(false);
    expect(restoreOrphan(`quarantine/${A}/original.pdf`, facts)).toBe(true);
    expect(restoreOrphan("uploads/upl_UUUUUUUUUUUUUUUUUUUUUU/1", facts)).toBe(false);
    expect(restoreOrphan("uploads/upl_VVVVVVVVVVVVVVVVVVVVVV/1", facts)).toBe(true);
  });

  it("keeps health/probe and keys outside the fixed forms", () => {
    expect(restoreOrphan("health/probe", facts)).toBe(false);
    expect(restoreOrphan("bills/odd", facts)).toBe(false);
  });
});

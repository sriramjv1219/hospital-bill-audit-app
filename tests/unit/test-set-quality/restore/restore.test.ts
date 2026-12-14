// Step 35: the automated restore steps 2 to 6 (reliability-design section 8; BR6.3) against a
// synthetic in-memory store: a withdrawal, an identifier check and a beta hand-over after the
// backup time, a re-appearing withdrawn bill's pages, a deletion event and objects with no row.
import type { TestBillId } from "@/contracts/types/ids";
import { ok } from "@/contracts/server/errors/result";
import { newRecordId } from "@/units/test-set-quality/model/recordIds";
import type { Harness } from "../harness";
import { decided, handOver, HOUR, ORIGINALS } from "../bolt25";
import { inSetBill, OPS_A, OPS_B, redactedBill } from "../scenario";

async function read<T>(h: Harness, fn: Parameters<Harness["store"]["transaction"]>[1]) {
  const answer = await h.store.transaction("app", fn);
  if (!answer.ok) throw new Error(answer.error.code);
  return answer.value as T;
}
const stateOf = async (h: Harness, id: TestBillId) =>
  (await read<{ state: string } | undefined>(h, async (tx) => ok(await tx.bill(id))))?.state;

const line = (fields: Record<string, unknown>) => ({ event: "accesslog.entry", ...fields });

describe("restoreTestSet (steps 2 to 6)", () => {
  it("re-applies withdrawals and deletions, applies the access log after the backup, and clears what has no row", async () => {
    const h = await decided();
    const backupAt = new Date(h.clock.now()).toISOString();
    // Step 2: a withdrawal on record whose pages a restore of bills/ brought back.
    const withdrawn = await inSetBill(h);
    expect((await h.unit.withdraw({ staffId: OPS_A, testBillId: withdrawn })).ok).toBe(true);
    h.files.seed(`bills/${withdrawn}/page-01.png`, Uint8Array.of(1));
    // Step 2: a bill deleted for an identifier that a database restore brought back.
    const back = await redactedBill(h, 1);
    await h.store.transaction("app", async (tx) => {
      await tx.insertDeletionEvent({
        eventId: newRecordId("deletionEvent"),
        testBillId: back,
        kind: "identifier-found",
        at: backupAt,
      });
      return ok(undefined);
    });
    // Step 3: a withdrawal after the backup, only in the access log.
    const laterWithdrawn = await inSetBill(h, 2);
    // Step 4: a beta bill whose original did not survive (the file area was not restored).
    const lost = (await handOver(h)).testBillId;
    await h.files.delete(`quarantine/${lost}/original.png`);
    // A beta bill whose original survived (a database-only restore) is kept.
    h.clock.advance(1000);
    const kept = (await handOver(h, ORIGINALS.jpeg())).testBillId;
    // Step 5: an identifier check after the backup.
    const checked = await inSetBill(h, 3);
    // Step 6: objects with no row, and every export.
    const orphan = `bills/tbl_${"ORPHAN".padEnd(22, "A")}/page-01.png`;
    h.files.seed(orphan, Uint8Array.of(1));
    h.files.seed(`exports/exp_${"EXPORT".padEnd(22, "A")}/1.tar`, Uint8Array.of(1));
    h.files.seed(`quarantine/tmp/${"T".repeat(22)}`, Uint8Array.of(1));
    h.clock.advance(HOUR);
    const later = new Date(h.clock.now()).toISOString();
    const accessLogLines = [
      line({
        staffId: OPS_A,
        entryAt: later,
        accessAction: "write",
        accessTargetType: "withdrawal",
        accessTargetId: laterWithdrawn,
        accessOutcome: "allowed",
      }),
      line({
        staffId: OPS_B,
        entryAt: later,
        accessAction: "write",
        accessTargetType: "test-bill",
        accessTargetId: checked,
        accessOutcome: "allowed",
      }),
      { event: "something.else" },
      "not json at all",
    ];

    const report = await h.unit.restore({ backupAt, accessLogLines });
    expect(report.ok).toBe(true);
    if (!report.ok) return;
    expect(report.value).toEqual(
      expect.objectContaining({
        withdrawalsReapplied: 1,
        deletionsReapplied: 1,
        withdrawalsFromAccessLog: 1,
        lostInRestore: 1,
        returnedToCheck: 1,
      }),
    );
    expect(h.files.keys().filter((k) => k.includes(withdrawn))).toEqual([]);
    expect(await stateOf(h, back)).toBeUndefined();
    expect(await stateOf(h, laterWithdrawn)).toBe("withdrawn");
    expect(await stateOf(h, lost)).toBeUndefined();
    expect(await stateOf(h, kept)).toBe("awaiting-redaction");
    expect(await stateOf(h, checked)).toBe("awaiting-check");
    const checkedBill = await read<{ identifierCheckedBy?: string }>(h, async (tx) =>
      ok(await tx.bill(checked)),
    );
    expect(checkedBill.identifierCheckedBy).toBeUndefined();
    const kinds = (
      await read<{ kind: string; testBillId?: string }[]>(h, async (tx) =>
        ok(await tx.deletionEvents()),
      )
    ).filter((e) => e.testBillId === lost);
    expect(kinds.map((e) => e.kind)).toEqual(["lost-in-restore"]);
    expect(h.files.keys()).not.toContain(orphan);
    expect(
      h.files.keys().filter((k) => k.startsWith("exports/") || k.startsWith("quarantine/tmp/")),
    ).toEqual([]);
    expect(h.files.keys()).toContain(`quarantine/${kept}/original.jpg`);
  });

  it("answers STORE_UNAVAILABLE when the file area cannot be listed", async () => {
    const h = await decided();
    h.files.list = async () => ({
      ok: false,
      error: { code: "STORE_UNAVAILABLE", reason: "down" },
    });
    await inSetBill(h);
    const withdrawn = await inSetBill(h, 1);
    await h.unit.withdraw({ staffId: OPS_A, testBillId: withdrawn });
    const report = await h.unit.restore({
      backupAt: new Date(h.clock.now()).toISOString(),
      accessLogLines: [],
    });
    expect(!report.ok && report.error.code).toBe("STORE_UNAVAILABLE");
  });
});

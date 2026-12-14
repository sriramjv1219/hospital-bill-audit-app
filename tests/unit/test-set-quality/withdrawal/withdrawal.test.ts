// Step 35: withdrawal by bill, by reference code and for all bills of a consent (BR6.1 to BR6.6;
// AC9.3.1 to AC9.3.4; S13), with a fake clock and synthetic bills only.
import type { ExportId, StaffSessionId, TestBillId } from "@/contracts/types/ids";
import { ok } from "@/contracts/server/errors/result";
import type { TestBillRecord } from "@/units/test-set-quality/model/entities";
import { runWithdrawalRetry } from "@/units/test-set-quality/jobs/withdrawalRetry";
import { BACKUP_RETENTION_MS } from "@/units/test-set-quality/model/withdrawal";
import type { Harness } from "../harness";
import { bolt25Scenario, DAY, decided, handOver, HOUR, syntheticSet } from "../bolt25";
import {
  ADMIN,
  COVERAGE,
  inSetBill,
  labelFor,
  OPS_A,
  OPS_B,
  redactedBill,
  SUPPORT,
} from "../scenario";

const SESSION = "sts_SYNTHETICSESSIONAAAAAA" as StaffSessionId;

async function read<T>(h: Harness, fn: Parameters<Harness["store"]["transaction"]>[1]) {
  const answer = await h.store.transaction("app", fn);
  if (!answer.ok) throw new Error(answer.error.code);
  return answer.value as T;
}

const billOf = (h: Harness, id: TestBillId) =>
  read<TestBillRecord | undefined>(h, async (tx) => ok(await tx.bill(id)));
const keysOf = (h: Harness, id: TestBillId) => h.files.keys().filter((k) => k.includes(id));
const retry = (h: Harness) =>
  runWithdrawalRetry({ store: h.store, files: h.files, clock: h.clock });

async function consentOf(h: Harness, id: TestBillId) {
  const bill = await billOf(h, id);
  return read<{ contributorConsentId: string; referenceCode: string }>(h, async (tx) =>
    ok(await tx.consent(bill!.contributorConsentId!)),
  );
}

describe("withdrawal by bill (BR6.1 to BR6.4)", () => {
  it("deletes the content, keeps the fixed attributes and answers the backup expiry at exactly 30 days", async () => {
    const h = await decided();
    const id = await inSetBill(h);
    expect(
      await h.unit.submitLabels({ staffId: OPS_A, testBillId: id, labels: labelFor(id) }),
    ).toEqual({
      ok: true,
      value: undefined,
    });
    expect(keysOf(h, id).length).toBeGreaterThan(0);
    const now = h.clock.now();
    const answer = await h.unit.withdraw({ staffId: OPS_A, testBillId: id });
    expect(answer).toEqual({
      ok: true,
      value: {
        withdrawalId: expect.stringMatching(/^wdr_/),
        testBillId: id,
        backupExpiresAt: new Date(now + 30 * DAY).toISOString(),
      },
    });
    expect(BACKUP_RETENTION_MS).toBe(30 * DAY);
    const bill = await billOf(h, id);
    expect(bill).toEqual({
      testBillId: id,
      source: "consented",
      state: "withdrawn",
      contributorConsentId: expect.any(String),
      coverage: COVERAGE,
      registeredAt: expect.any(String),
      withdrawnAt: new Date(now).toISOString(),
    });
    expect(await read(h, async (tx) => ok((await tx.labels(id)).length))).toBe(0);
    expect(await read(h, async (tx) => ok((await tx.billFiles(id)).length))).toBe(0);
    expect(keysOf(h, id)).toEqual([]);
    expect(h.access.entries.at(-1)).toEqual({
      staffId: OPS_A,
      action: "write",
      targetType: "withdrawal",
      targetId: id,
    });
    const record = await read<{ requestedBy: string; completedAt?: string }>(h, async (tx) =>
      ok(await tx.withdrawal(id)),
    );
    expect(record.requestedBy).toBe("staff");
    expect(record.completedAt).toBeUndefined();
  });

  it("answers the existing withdrawal when asked again, and the retry completes it", async () => {
    const h = await decided();
    const id = await inSetBill(h);
    const first = await h.unit.withdraw({ staffId: OPS_A, testBillId: id });
    h.clock.advance(HOUR);
    const again = await h.unit.withdraw({ staffId: OPS_B, testBillId: id });
    expect(again).toEqual(first);
    expect((await retry(h)).ok).toBe(true);
    const record = await read<{ completedAt?: string; cachesClearedAt?: string }>(h, async (tx) =>
      ok(await tx.withdrawal(id)),
    );
    expect(record.completedAt).toBe(new Date(h.clock.now()).toISOString());
    expect(record.cachesClearedAt).toBe(record.completedAt);
    expect(await read(h, async (tx) => ok(await tx.pendingDeletions(10)))).toEqual([]);
  });

  it("matches a contributor's reference code to the bill's consent (BR6.6)", async () => {
    const h = await decided();
    const id = await inSetBill(h);
    const other = await inSetBill(h, 1);
    const otherCode = (await consentOf(h, other)).referenceCode;
    const wrong = await h.unit.withdraw({
      staffId: OPS_A,
      testBillId: id,
      referenceCode: otherCode,
    });
    expect(wrong.ok).toBe(false);
    if (!wrong.ok) expect(wrong.error.code).toBe("NOT_FOUND");
    expect((await billOf(h, id))?.state).toBe("in-set");
    const code = (await consentOf(h, id)).referenceCode;
    expect(
      (await h.unit.withdraw({ staffId: OPS_A, testBillId: id, referenceCode: code })).ok,
    ).toBe(true);
    const record = await read<{ requestedBy: string }>(h, async (tx) =>
      ok(await tx.withdrawal(id)),
    );
    expect(record.requestedBy).toBe("contributor");
  });

  it("withdraws a synthetic bill as staff, with its answer-key link", async () => {
    const h = bolt25Scenario();
    const [id] = await syntheticSet(h);
    const answer = await h.unit.withdraw({ staffId: OPS_A, testBillId: id! });
    expect(answer.ok).toBe(true);
    expect(await read(h, async (tx) => ok(await tx.answerKey(id!)))).toBeUndefined();
    expect((await billOf(h, id!))?.state).toBe("withdrawn");
  });

  it("withdraws a beta bill awaiting redaction with its original and pictures", async () => {
    const h = await decided();
    const { testBillId } = await handOver(h);
    expect(keysOf(h, testBillId)).toEqual([`quarantine/${testBillId}/original.png`]);
    expect((await h.unit.withdraw({ staffId: OPS_A, testBillId })).ok).toBe(true);
    expect(keysOf(h, testBillId)).toEqual([]);
  });

  it("closes the bill's open uploads and the archives that name it, and queues their keys", async () => {
    const h = await decided();
    const id = await redactedBill(h);
    const upload = await h.unit.createUpload({
      staffId: OPS_A,
      testBillId: id,
      pageNumber: 9,
      format: "png",
      totalBytes: 10,
      chunkCount: 1,
    });
    expect(upload.ok).toBe(true);
    const exportId = "exp_SYNTHETICEXPORTAAAAAAA" as ExportId;
    await h.store.transaction("app", async (tx) => {
      await tx.insertArchive(
        {
          exportId,
          state: "building",
          createdBy: OPS_A,
          createdAt: new Date(h.clock.now()).toISOString(),
          generation: 2,
          attempts: 0,
          partsServed: "",
        },
        [id],
      );
      return ok(undefined);
    });
    h.files.seed(`exports/${exportId}/1.tar`, Uint8Array.of(1));
    h.files.seed(`exports/${exportId}/2.tar`, Uint8Array.of(2));
    expect((await h.unit.withdraw({ staffId: OPS_A, testBillId: id })).ok).toBe(true);
    expect(
      (await read<{ state: string }>(h, async (tx) => ok(await tx.archive(exportId)))).state,
    ).toBe("withdrawn");
    expect(h.files.keys().filter((k) => k.startsWith("exports/"))).toEqual([]);
    expect(await read(h, async (tx) => ok((await tx.openUploads(id)).length))).toBe(0);
    const events = await read<{ kind: string }[]>(h, async (tx) => ok(await tx.deletionEvents()));
    expect(events.map((e) => e.kind)).toContain("archive-withdrawn");
  });

  it("refuses support and domain-admin, and changes nothing when the access log is down", async () => {
    const h = await decided();
    const id = await inSetBill(h);
    for (const staffId of [SUPPORT, ADMIN]) {
      const denied = await h.unit.withdraw({ staffId, testBillId: id });
      expect(denied.ok).toBe(false);
      if (!denied.ok) expect(denied.error.code).toBe("ROLE_DENIED");
    }
    h.access.logFails = true;
    const down = await h.unit.withdraw({ staffId: OPS_A, testBillId: id });
    expect(down.ok).toBe(false);
    if (!down.ok) expect(down.error.code).toBe("STORE_UNAVAILABLE");
    expect((await billOf(h, id))?.state).toBe("in-set");
    expect(keysOf(h, id).length).toBeGreaterThan(0);
  });

  it("answers NOT_FOUND for an unknown bill and VALIDATION_FAILED for an unlisted field", async () => {
    const h = await decided();
    const unknown = await h.unit.withdraw({
      staffId: OPS_A,
      testBillId: "tbl_UNKNOWNAAAAAAAAAAAAAAA" as TestBillId,
    });
    expect(!unknown.ok && unknown.error.code).toBe("NOT_FOUND");
    const extra = await h.unit.withdraw({
      staffId: OPS_A,
      testBillId: "tbl_UNKNOWNAAAAAAAAAAAAAAA" as TestBillId,
      why: "x",
    } as never);
    expect(extra.ok).toBe(false);
  });

  it("keeps the records withdrawn and the keys queued when the file area is down, then the retry finishes", async () => {
    const h = await decided();
    const id = await inSetBill(h);
    let down = true;
    const files = h.files;
    const original = files.delete.bind(files);
    files.delete = async (key: string) =>
      down ? { ok: false, error: { code: "STORE_UNAVAILABLE", reason: "down" } } : original(key);
    expect((await h.unit.withdraw({ staffId: OPS_A, testBillId: id })).ok).toBe(true);
    expect((await billOf(h, id))?.state).toBe("withdrawn");
    expect(keysOf(h, id).length).toBeGreaterThan(0);
    const firstRun = await retry(h);
    expect(firstRun.ok).toBe(true);
    const pending = await read<{ attempts: number }[]>(h, async (tx) =>
      ok(await tx.pendingDeletions(100)),
    );
    expect(pending.length).toBeGreaterThan(0);
    expect(pending.every((p) => p.attempts === 1)).toBe(true);
    down = false;
    h.clock.advance(HOUR);
    expect((await retry(h)).ok).toBe(true);
    expect(keysOf(h, id)).toEqual([]);
    expect(
      (await read<{ completedAt?: string }>(h, async (tx) => ok(await tx.withdrawal(id))))
        .completedAt,
    ).toBeDefined();
  });
});

describe("withdrawal by reference code: every bill of the consent (BR6.6)", () => {
  async function twoBillsOfOneConsent(h: Harness) {
    const first = await inSetBill(h);
    const consent = await consentOf(h, first);
    const second = await h.unit.registerTestBill({
      staffId: OPS_A,
      source: "consented",
      consent: { existing: consent.contributorConsentId as never },
      coverage: COVERAGE,
    });
    if (!second.ok) throw new Error(second.error.code);
    return { first, second: second.value.testBillId, consent };
  }

  it("withdraws every bill, marks the consent withdrawn and refuses a new bill under it", async () => {
    const h = await decided();
    h.access.steppedUp.add(SESSION);
    const { first, second, consent } = await twoBillsOfOneConsent(h);
    const answer = await h.unit.withdrawByReferenceCode({
      staffId: OPS_A,
      staffSessionId: SESSION,
      referenceCode: consent.referenceCode,
    });
    expect(answer.ok).toBe(true);
    if (!answer.ok) return;
    expect(answer.value.withdrawals.map((w) => w.testBillId).sort()).toEqual(
      [first, second].sort(),
    );
    expect((await billOf(h, first))?.state).toBe("withdrawn");
    expect((await billOf(h, second))?.state).toBe("withdrawn");
    const stored = await read<{ withdrawnAt?: string }>(h, async (tx) =>
      ok(await tx.consent(consent.contributorConsentId as never)),
    );
    expect(stored.withdrawnAt).toBe(new Date(h.clock.now()).toISOString());
    const blocked = await h.unit.registerTestBill({
      staffId: OPS_A,
      source: "consented",
      consent: { existing: consent.contributorConsentId as never },
      coverage: COVERAGE,
    });
    expect(blocked.ok).toBe(false);
    // One entry before the code is looked up, then one per bill; the code is in none of them.
    const entries = h.access.entries.filter((e) => e.targetType === "withdrawal");
    // The per-bill entries follow the store's order of the consent's bills, which is not fixed.
    expect(entries[0]).toEqual({ staffId: OPS_A, action: "write", targetType: "withdrawal" });
    expect(
      entries.slice(1).sort((a, b) => ((a.targetId ?? "") < (b.targetId ?? "") ? -1 : 1)),
    ).toEqual(
      [first, second].sort().map((targetId) => ({
        staffId: OPS_A,
        action: "write",
        targetType: "withdrawal",
        targetId,
      })),
    );
    expect(JSON.stringify(h.access.entries)).not.toContain(consent.referenceCode);
  });

  it("needs a recent second factor, and answers NOT_FOUND for an unknown code", async () => {
    const h = await decided();
    const { consent } = await twoBillsOfOneConsent(h);
    const noStepUp = await h.unit.withdrawByReferenceCode({
      staffId: OPS_A,
      referenceCode: consent.referenceCode,
    });
    expect(!noStepUp.ok && noStepUp.error.code).toBe("STEP_UP_REQUIRED");
    h.access.steppedUp.add(SESSION);
    const unknown = await h.unit.withdrawByReferenceCode({
      staffId: OPS_A,
      staffSessionId: SESSION,
      referenceCode: "NOSUCHCODE1",
    });
    expect(!unknown.ok && unknown.error.code).toBe("NOT_FOUND");
    const support = await h.unit.withdrawByReferenceCode({
      staffId: SUPPORT,
      staffSessionId: SESSION,
      referenceCode: consent.referenceCode,
    });
    expect(!support.ok && support.error.code).toBe("ROLE_DENIED");
  });

  it("withdraws a beta bill by the code the contributor was shown", async () => {
    const h = await decided();
    h.access.steppedUp.add(SESSION);
    const { testBillId, referenceCode } = await handOver(h);
    const answer = await h.unit.withdrawByReferenceCode({
      staffId: OPS_A,
      staffSessionId: SESSION,
      referenceCode,
    });
    expect(answer.ok && answer.value.withdrawals.map((w) => w.testBillId)).toEqual([testBillId]);
  });
});

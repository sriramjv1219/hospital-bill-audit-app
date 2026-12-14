// The shared test-set store suite (code-generation Step 11; NFR3.8): every Bolt 24 operation, the
// refusals, the retry of a transient fault and STORE_UNAVAILABLE after the last retry. It runs
// against the in-memory store (store.memory.test.ts) and the PostgreSQL store on the throwaway
// server (tests/db/test-set-quality/store.test.ts). Synthetic data only.
import type { ContributorConsentId, StaffId, TestBillId, UploadId } from "@/contracts/types/ids";
import { ok, okVoid } from "@/contracts/server/errors/result";
import type { TestSetStore } from "@/units/test-set-quality/store/store";
import { TransientStoreFault } from "@/units/test-set-quality/store/retry";
import type {
  BillFileRecord,
  ConsentRecord,
  LabelRecord,
  ResidencyDecisionRecord,
  TestBillRecord,
  UploadSessionRecord,
} from "@/units/test-set-quality/model/entities";
import { newRecordId } from "@/units/test-set-quality/model/recordIds";

const STAFF_A = "stf_AAAAAAAAAAAAAAAAAAAAAA" as StaffId;
const STAFF_B = "stf_BBBBBBBBBBBBBBBBBBBBBB" as StaffId;
const NOW = "2026-12-13T10:00:00.000Z";

let seq = 0;
const id = (prefix: string) => `${prefix}${String((seq += 1)).padStart(22, "0")}`;

export function decision(): ResidencyDecisionRecord {
  return {
    decisionId: newRecordId("decision"),
    decidedOn: "2026-12-01",
    summary: "made-up decision for tests",
    whereRecorded: "test",
    recordedBy: STAFF_A,
    recordedAt: NOW,
    origin: "test-setup",
  };
}

export function consent(code = `REF${String((seq += 1)).padStart(6, "0")}`): ConsentRecord {
  return {
    contributorConsentId: id("ccn_") as ContributorConsentId,
    consentKind: "personal-network-written",
    referenceCode: code,
    givenOn: "2026-12-01",
    collectedBy: STAFF_A,
  };
}

export function bill(overrides: Partial<TestBillRecord> = {}): TestBillRecord {
  return {
    testBillId: id("tbl_") as TestBillId,
    source: "synthetic",
    state: "in-set",
    coverage: {
      documentFormat: "pdf",
      captureQuality: "digital",
      indianState: "kerala",
      hospitalType: "private",
      procedureType: "appendectomy",
      billType: "final",
      hasDischargeSummary: true,
    },
    registeredBy: STAFF_A,
    registeredAt: NOW,
    ...overrides,
  };
}

export function file(testBillId: TestBillId, pageNumber = 1): BillFileRecord {
  return {
    testBillId,
    kind: "redacted",
    pageNumber,
    fileFormat: "png",
    sha256: "a".repeat(64),
    sizeBytes: 100,
    storedAt: NOW,
    pageCount: 1,
    pagesRendered: 1,
    renderAttempts: 0,
  };
}

export function upload(testBillId: TestBillId): UploadSessionRecord {
  return {
    uploadId: id("upl_") as UploadId,
    testBillId,
    pageNumber: 1,
    format: "png",
    totalBytes: 10,
    chunkCount: 1,
    chunks: {},
    state: "open",
    createdBy: STAFF_A,
    createdAt: NOW,
    expiresAt: "2026-12-14T10:00:00.000Z",
  };
}

export function label(testBillId: TestBillId, labeller: StaffId): LabelRecord {
  return {
    labelId: newRecordId("label"),
    testBillId,
    labeller,
    labelledBill: { schemaVersion: 1 },
    pageLines: [{ pageNumber: 1, lines: [] }],
    issueLabels: [],
    submittedAt: NOW,
    frozen: false,
  };
}

/** What the suite needs of a store under test. */
export interface StoreUnderTest {
  readonly store: TestSetStore;
  close(): Promise<void>;
}

/** Runs the shared suite; `make` gives a fresh, empty store for each test. */
export function storeContract(make: () => Promise<StoreUnderTest>): void {
  let sut: StoreUnderTest;
  let store: TestSetStore;
  beforeEach(async () => {
    sut = await make();
    store = sut.store;
  });
  afterEach(async () => {
    await sut.close();
  });

  const run = <T>(fn: Parameters<TestSetStore["transaction"]>[1]) =>
    store.transaction("app", fn) as Promise<{ ok: boolean; value?: T; error?: { code: string } }>;

  describe("residency decision (BR10)", () => {
    it("has none in force at first, then the one inserted", async () => {
      const d = decision();
      expect(await run(async (tx) => ok(await tx.decisionInForce()))).toEqual({
        ok: true,
        value: undefined,
      });
      await run(async (tx) => (await tx.insertDecision(d), okVoid()));
      const read = await run<ResidencyDecisionRecord>(async (tx) => ok(await tx.decisionInForce()));
      expect(read.value).toEqual(d);
    });

    it("refuses a second while one is in force with ALREADY_IN_FORCE", async () => {
      await run(async (tx) => (await tx.insertDecision(decision()), okVoid()));
      const second = await run(async (tx) => (await tx.insertDecision(decision()), okVoid()));
      expect(second.error?.code).toBe("ALREADY_IN_FORCE");
    });
  });

  describe("consents (BR3)", () => {
    it("stores a consent, reads it by ID and by code, and deletes it", async () => {
      const c = consent();
      await run(async (tx) => (await tx.insertConsent(c), okVoid()));
      expect((await run(async (tx) => ok(await tx.consent(c.contributorConsentId)))).value).toEqual(
        c,
      );
      expect((await run(async (tx) => ok(await tx.consentByCode(c.referenceCode)))).value).toEqual(
        c,
      );
      await run(async (tx) => (await tx.deleteConsent(c.contributorConsentId), okVoid()));
      expect(
        (await run(async (tx) => ok(await tx.consent(c.contributorConsentId)))).value,
      ).toBeUndefined();
    });

    it("refuses a reference code already used", async () => {
      await run(async (tx) => (await tx.insertConsent(consent("DUPCODE1")), okVoid()));
      const again = await run(
        async (tx) => (await tx.insertConsent(consent("DUPCODE1")), okVoid()),
      );
      expect(again.error?.code).toBe("VALIDATION_FAILED");
    });

    it("refuses to delete a consent that still backs a bill", async () => {
      const c = consent();
      const b = bill({
        source: "consented",
        state: "awaiting-check",
        contributorConsentId: c.contributorConsentId,
      });
      await run(async (tx) => (await tx.insertConsent(c), await tx.insertBill(b), okVoid()));
      const del = await run(
        async (tx) => (await tx.deleteConsent(c.contributorConsentId), okVoid()),
      );
      expect(del.ok).toBe(false);
    });
  });

  describe("bills (BR1, BR2)", () => {
    it("inserts, reads, updates and lists bills in ID order with a keyset", async () => {
      const bills = [bill(), bill(), bill()];
      await run(async (tx) => {
        for (const b of bills) await tx.insertBill(b);
        return okVoid();
      });
      const first = await run<TestBillRecord[]>(async (tx) => ok(await tx.listBills(undefined, 2)));
      expect(first.value?.map((b) => b.testBillId)).toEqual([
        bills[0]!.testBillId,
        bills[1]!.testBillId,
      ]);
      const next = await run<TestBillRecord[]>(async (tx) =>
        ok(await tx.listBills(bills[1]!.testBillId, 2)),
      );
      expect(next.value?.map((b) => b.testBillId)).toEqual([bills[2]!.testBillId]);
      const changed = { ...bills[0]!, redactedBy: STAFF_B };
      await run(async (tx) => (await tx.updateBill(changed), okVoid()));
      expect((await run(async (tx) => ok(await tx.bill(changed.testBillId)))).value).toEqual(
        changed,
      );
    });

    it("refuses a bill registered twice", async () => {
      const b = bill();
      await run(async (tx) => (await tx.insertBill(b), okVoid()));
      const again = await run(async (tx) => (await tx.insertBill(b), okVoid()));
      expect(again.error?.code).toBe("VALIDATION_FAILED");
    });

    it("refuses a bill naming a consent that does not exist", async () => {
      const b = bill({
        source: "consented",
        state: "awaiting-check",
        contributorConsentId: "ccn_ZZZZZZZZZZZZZZZZZZZZZZ" as ContributorConsentId,
      });
      const answer = await run(async (tx) => (await tx.insertBill(b), okVoid()));
      expect(answer.error?.code).toBe("NOT_FOUND");
    });

    it("answers in-set bills only, and stores an answer key", async () => {
      const a = bill();
      const c = consent();
      const b = bill({
        source: "consented",
        state: "awaiting-check",
        contributorConsentId: c.contributorConsentId,
      });
      await run(async (tx) => {
        await tx.insertConsent(c);
        await tx.insertBill(a);
        await tx.insertBill(b);
        await tx.insertAnswerKey({
          testBillId: a.testBillId,
          fingerprint: "b".repeat(64),
          generatorVersion: "1.0.0",
        });
        return okVoid();
      });
      const inSet = await run<TestBillRecord[]>(async (tx) => ok(await tx.inSetBills()));
      expect(inSet.value?.map((x) => x.testBillId)).toEqual([a.testBillId]);
      const key = await run(async (tx) => ok(await tx.answerKey(a.testBillId)));
      expect(key.value).toEqual({
        testBillId: a.testBillId,
        fingerprint: "b".repeat(64),
        generatorVersion: "1.0.0",
      });
    });

    it("deletes a bill with its files, uploads, labels and reconciliation", async () => {
      const b = bill();
      await run(async (tx) => {
        await tx.insertBill(b);
        await tx.insertBillFile(file(b.testBillId));
        await tx.insertUpload(upload(b.testBillId));
        await tx.putLabel(label(b.testBillId, STAFF_A));
        return okVoid();
      });
      await run(async (tx) => (await tx.deleteBill(b.testBillId), okVoid()));
      const left = await run<unknown[]>(async (tx) =>
        ok([
          await tx.bill(b.testBillId),
          (await tx.billFiles(b.testBillId)).length,
          (await tx.labels(b.testBillId)).length,
          (await tx.openUploads(b.testBillId)).length,
        ]),
      );
      expect(left.value).toEqual([undefined, 0, 0, 0]);
    });
  });

  describe("files and uploads", () => {
    it("stores bill files by page and refuses the same page twice", async () => {
      const b = bill();
      await run(
        async (tx) => (
          await tx.insertBill(b),
          await tx.insertBillFile(file(b.testBillId, 1)),
          await tx.insertBillFile(file(b.testBillId, 2)),
          okVoid()
        ),
      );
      const files = await run<BillFileRecord[]>(async (tx) => ok(await tx.billFiles(b.testBillId)));
      expect(files.value?.map((f) => f.pageNumber).sort()).toEqual([1, 2]);
      expect(files.value?.[0]).toEqual(expect.objectContaining({ pageCount: 1, sizeBytes: 100 }));
      const again = await run(
        async (tx) => (await tx.insertBillFile(file(b.testBillId, 1)), okVoid()),
      );
      expect(again.error?.code).toBe("VALIDATION_FAILED");
    });

    it("refuses a file for a bill that does not exist", async () => {
      const answer = await run(
        async (tx) => (
          await tx.insertBillFile(file("tbl_YYYYYYYYYYYYYYYYYYYYYY" as TestBillId)),
          okVoid()
        ),
      );
      expect(answer.ok).toBe(false);
    });

    it("keeps an upload's chunks and lists open uploads only", async () => {
      const b = bill();
      const u = upload(b.testBillId);
      await run(async (tx) => (await tx.insertBill(b), await tx.insertUpload(u), okVoid()));
      await run(async (tx) => (await tx.updateUpload({ ...u, chunks: { "1": 10 } }), okVoid()));
      const read = await run<UploadSessionRecord>(async (tx) =>
        ok(await tx.upload(u.uploadId, { forUpdate: true })),
      );
      expect(read.value?.chunks).toEqual({ "1": 10 });
      await run(
        async (tx) => (
          await tx.updateUpload({ ...u, chunks: { "1": 10 }, state: "completed", closedAt: NOW }),
          okVoid()
        ),
      );
      const open = await run<UploadSessionRecord[]>(async (tx) =>
        ok(await tx.openUploads(b.testBillId)),
      );
      expect(open.value).toEqual([]);
    });
  });

  describe("labels and reconciliation (BR4, BR5)", () => {
    it("replaces a labeller's own label and freezes both", async () => {
      const b = bill();
      await run(
        async (tx) => (
          await tx.insertBill(b),
          await tx.putLabel(label(b.testBillId, STAFF_A)),
          okVoid()
        ),
      );
      const replaced = {
        ...label(b.testBillId, STAFF_A),
        labelledBill: { schemaVersion: 1, v: 2 },
      };
      await run(
        async (tx) => (
          await tx.putLabel(replaced),
          await tx.putLabel(label(b.testBillId, STAFF_B)),
          okVoid()
        ),
      );
      await run(async (tx) => (await tx.freezeLabels(b.testBillId), okVoid()));
      const labels = await run<LabelRecord[]>(async (tx) => ok(await tx.labels(b.testBillId)));
      expect(labels.value).toHaveLength(2);
      expect(labels.value?.every((l) => l.frozen)).toBe(true);
      expect(labels.value?.find((l) => l.labeller === STAFF_A)?.labelledBill).toEqual({
        schemaVersion: 1,
        v: 2,
      });
    });

    it("refuses a label change and a second reconciliation once reconciled", async () => {
      const b = bill();
      const rec = (rid: string) => ({
        reconciliationId: rid,
        testBillId: b.testBillId,
        settlements: [],
        reason: "agreed",
        reconciledBy: STAFF_A,
        reconciledAt: NOW,
      });
      await run(
        async (tx) => (
          await tx.insertBill(b),
          await tx.putLabel(label(b.testBillId, STAFF_A)),
          await tx.putLabel(label(b.testBillId, STAFF_B)),
          okVoid()
        ),
      );
      await run(
        async (tx) => (await tx.insertReconciliation(rec(newRecordId("reconciliation"))), okVoid()),
      );
      expect((await run(async (tx) => ok(await tx.reconciliation(b.testBillId)))).value).toEqual(
        expect.objectContaining({ reason: "agreed" }),
      );
      const change = await run(
        async (tx) => (await tx.putLabel(label(b.testBillId, STAFF_A)), okVoid()),
      );
      expect(change.error?.code).toBe("ALREADY_RECONCILED");
      const second = await run(
        async (tx) => (await tx.insertReconciliation(rec(newRecordId("reconciliation"))), okVoid()),
      );
      expect(second.error?.code).toBe("ALREADY_RECONCILED");
    });
  });

  describe("deletion events (BR2.3, BR11.6)", () => {
    it("records events that outlive their bill", async () => {
      const b = bill();
      await run(async (tx) => (await tx.insertBill(b), okVoid()));
      await run(async (tx) => {
        await tx.deleteBill(b.testBillId);
        await tx.insertDeletionEvent({
          eventId: newRecordId("deletionEvent"),
          testBillId: b.testBillId,
          kind: "identifier-found",
          at: NOW,
        });
        return okVoid();
      });
      const events = await run<{ kind: string }[]>(async (tx) => ok(await tx.deletionEvents()));
      expect(events.value?.map((e) => e.kind)).toEqual(["identifier-found"]);
    });
  });

  describe("transactions (NFR3.8)", () => {
    it("rolls back every write of a call that answers a refusal", async () => {
      const b = bill();
      const answer = await run(async (tx) => {
        await tx.insertBill(b);
        return { ok: false as const, error: { code: "VALIDATION_FAILED" as const, reason: "no" } };
      });
      expect(answer.ok).toBe(false);
      expect((await run(async (tx) => ok(await tx.bill(b.testBillId)))).value).toBeUndefined();
    });

    it("retries a transient fault and succeeds", async () => {
      let attempts = 0;
      const b = bill();
      const answer = await run(async (tx) => {
        attempts += 1;
        await tx.insertBill(b);
        if (attempts < 3) throw new TransientStoreFault("serialization failure");
        return okVoid();
      });
      expect(answer.ok).toBe(true);
      expect(attempts).toBe(3);
      expect((await run(async (tx) => ok(await tx.bill(b.testBillId)))).value).toEqual(b);
    });

    it("answers STORE_UNAVAILABLE after the last retry (1 try and 3 retries)", async () => {
      let attempts = 0;
      const answer = await run(async () => {
        attempts += 1;
        throw new TransientStoreFault("serialization failure");
      });
      expect(answer.error?.code).toBe("STORE_UNAVAILABLE");
      expect(attempts).toBe(4);
    });

    it("answers STORE_UNAVAILABLE at once for an unexpected fault", async () => {
      let attempts = 0;
      const answer = await run(async () => {
        attempts += 1;
        throw new Error("boom");
      });
      expect(answer.error?.code).toBe("STORE_UNAVAILABLE");
      expect(attempts).toBe(1);
    });

    it("answers a ping", async () => {
      expect((await store.ping()).ok).toBe(true);
    });
  });
}

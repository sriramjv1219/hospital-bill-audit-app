// The shared label-draft store suite (internal-ui CN-IU3; internal-ui code-generation Step 10): the
// create-only insert, the revision-guarded update, the deletes and the 30-day sweep, and the drafts
// going with their bill and with its content. It runs against the in-memory store
// (tests/unit/test-set-quality/drafts/draftStore.memory.test.ts) and the PostgreSQL store on the
// throwaway server (tests/db/test-set-quality/labelDrafts.test.ts), each call under the role that
// makes it in production. Synthetic data only.
import type { StaffId, StaffSessionId, TestBillId } from "@/contracts/types/ids";
import { fail, ok, okVoid } from "@/contracts/server/errors/result";
import type { LabelDraftRecord } from "@/units/test-set-quality/model/drafts";
import type { TestSetStore } from "@/units/test-set-quality/store/store";
import { bill } from "./storeContract";

const STAFF_A = "stf_AAAAAAAAAAAAAAAAAAAAAA" as StaffId;
const STAFF_B = "stf_BBBBBBBBBBBBBBBBBBBBBB" as StaffId;
const SESSION = "sts_AAAAAAAAAAAAAAAAAAAAAA" as StaffSessionId;
const SAVED = "2026-12-13T10:00:00.000Z";

/** A made-up draft of `testBillId` by `labeller`. */
export function draftRecord(
  testBillId: TestBillId,
  labeller: StaffId = STAFF_A,
  overrides: Partial<LabelDraftRecord> = {},
): LabelDraftRecord {
  return {
    testBillId,
    labeller,
    revision: 1,
    draft: {
      schemaVersion: 1,
      labelledBill: { caseType: "made-up", nested: { a: [1, "two", null] } },
      pageLines: [{ pageNumber: 1, lines: [] }],
      issueLabels: [],
    },
    loggedForSession: SESSION,
    savedAt: SAVED,
    ...overrides,
  };
}

type Fresh = () => Promise<{ store: TestSetStore; close: () => Promise<void> }>;

/** The suite; `fresh` gives an empty store each time. */
export function storeContractDrafts(fresh: Fresh): void {
  let store: TestSetStore;
  let close: () => Promise<void>;
  beforeEach(async () => {
    ({ store, close } = await fresh());
  });
  afterEach(async () => {
    await close();
  });

  const withBill = async (): Promise<TestBillId> => {
    const b = bill();
    const done = await store.transaction("app", async (tx) => {
      await tx.insertBill(b);
      return okVoid();
    });
    if (!done.ok) throw new Error(done.error.code);
    return b.testBillId;
  };
  const app = <T>(fn: Parameters<TestSetStore["transaction"]>[1]) =>
    store.transaction("app", fn) as Promise<{ ok: boolean; value?: T; error?: { code: string } }>;

  it("inserts a draft and reads it back unchanged, by bill and labeller only", async () => {
    const id = await withBill();
    const d = draftRecord(id);
    expect((await app(async (tx) => (await tx.insertLabelDraft(d), okVoid()))).ok).toBe(true);
    const read = await app<[unknown, unknown]>(async (tx) =>
      ok([await tx.labelDraft(id, STAFF_A), await tx.labelDraft(id, STAFF_B)]),
    );
    expect(read.value).toEqual([d, undefined]);
  });

  it("refuses a second insert for the same bill and labeller with DRAFT_STALE and keeps the first", async () => {
    const id = await withBill();
    await app(async (tx) => (await tx.insertLabelDraft(draftRecord(id)), okVoid()));
    const again = await app(async (tx) => {
      await tx.insertLabelDraft(draftRecord(id, STAFF_A, { draft: {} }));
      return okVoid();
    });
    expect(again.error?.code).toBe("DRAFT_STALE");
    const read = await app<LabelDraftRecord>(async (tx) => ok(await tx.labelDraft(id, STAFF_A)));
    expect(read.value?.draft).toEqual(draftRecord(id).draft);
    const other = await app(async (tx) => {
      await tx.insertLabelDraft(draftRecord(id, STAFF_B));
      return okVoid();
    });
    expect(other.ok).toBe(true);
  });

  it("refuses a draft of a bill that does not exist with NOT_FOUND", async () => {
    const missing = bill().testBillId;
    const answer = await app(async (tx) => {
      await tx.insertLabelDraft(draftRecord(missing));
      return okVoid();
    });
    expect(answer.error?.code).toBe("NOT_FOUND");
  });

  it("updates only over the expected revision", async () => {
    const id = await withBill();
    await app(async (tx) => (await tx.insertLabelDraft(draftRecord(id)), okVoid()));
    const next = draftRecord(id, STAFF_A, {
      revision: 2,
      draft: { labelledBill: { caseType: "made-up two" } },
      savedAt: "2026-12-13T10:01:00.000Z",
    });
    const stale = await app<boolean>(async (tx) => ok(await tx.updateLabelDraft(next, 2)));
    expect(stale.value).toBe(false);
    const done = await app<boolean>(async (tx) => ok(await tx.updateLabelDraft(next, 1)));
    expect(done.value).toBe(true);
    const read = await app<LabelDraftRecord>(async (tx) => ok(await tx.labelDraft(id, STAFF_A)));
    expect(read.value).toEqual(next);
    const gone = await app<boolean>(async (tx) =>
      ok(await tx.updateLabelDraft(draftRecord(id, STAFF_B, { revision: 2 }), 1)),
    );
    expect(gone.value).toBe(false);
  });

  it("deletes one labeller's draft, or every draft of the bill, and answers how many", async () => {
    const id = await withBill();
    await app(async (tx) => {
      await tx.insertLabelDraft(draftRecord(id, STAFF_A));
      await tx.insertLabelDraft(draftRecord(id, STAFF_B));
      return okVoid();
    });
    const one = await app<number>(async (tx) => ok(await tx.deleteLabelDrafts(id, STAFF_A)));
    expect(one.value).toBe(1);
    const none = await app<number>(async (tx) => ok(await tx.deleteLabelDrafts(id, STAFF_A)));
    expect(none.value).toBe(0);
    const rest = await app<number>(async (tx) => ok(await tx.deleteLabelDrafts(id)));
    expect(rest.value).toBe(1);
  });

  it("drafts go with the bill and with the bill's content", async () => {
    const kept = await withBill();
    const deleted = await withBill();
    const emptied = await withBill();
    await app(async (tx) => {
      for (const id of [kept, deleted, emptied]) await tx.insertLabelDraft(draftRecord(id));
      return okVoid();
    });
    await app(async (tx) => {
      await tx.deleteBill(deleted);
      await tx.deleteBillContent(emptied);
      return okVoid();
    });
    const read = await app<unknown[]>(async (tx) =>
      ok([
        await tx.labelDraft(kept, STAFF_A),
        await tx.labelDraft(deleted, STAFF_A),
        await tx.labelDraft(emptied, STAFF_A),
      ]),
    );
    expect(read.value?.map((d) => d !== undefined)).toEqual([true, false, false]);
  });

  it("the sweep (job role) deletes drafts saved at or before the limit only", async () => {
    const id = await withBill();
    await app(async (tx) => {
      await tx.insertLabelDraft(draftRecord(id, STAFF_A, { savedAt: "2026-11-13T10:00:00.000Z" }));
      await tx.insertLabelDraft(draftRecord(id, STAFF_B, { savedAt: "2026-11-13T10:00:00.001Z" }));
      return okVoid();
    });
    const swept = await store.transaction("job", async (tx) =>
      ok(await tx.deleteLabelDraftsSavedBefore("2026-11-13T10:00:00.000Z")),
    );
    expect(swept.ok && swept.value).toBe(1);
    const read = await app<unknown[]>(async (tx) =>
      ok([await tx.labelDraft(id, STAFF_A), await tx.labelDraft(id, STAFF_B)]),
    );
    expect(read.value?.map((d) => d !== undefined)).toEqual([false, true]);
  });

  it("a failed transaction leaves no draft behind", async () => {
    const id = await withBill();
    const failed = await store.transaction("app", async (tx) => {
      await tx.insertLabelDraft(draftRecord(id));
      return fail("VALIDATION_FAILED", "test rollback");
    });
    expect(failed.ok).toBe(false);
    const read = await app<unknown>(async (tx) => ok(await tx.labelDraft(id, STAFF_A)));
    expect(read.value).toBeUndefined();
  });
}

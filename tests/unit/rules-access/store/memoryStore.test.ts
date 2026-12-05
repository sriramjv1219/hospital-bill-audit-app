// Step 6: the contract tests run against the in-memory store, plus what only it can do.
import { InMemoryRulesAccessStore } from "@/units/rules-access/store/memoryStore";
import { applyEdits, refAdd } from "../helpers";
import { describeChangesContract } from "./changesContract";
import { describeStoreContract } from "./storeContract";

describeStoreContract("in-memory", async (limits) => ({
  store: new InMemoryRulesAccessStore(limits),
  cleanup: async () => undefined,
}));

describeChangesContract("in-memory", async (limits) => ({
  store: new InMemoryRulesAccessStore(limits),
  cleanup: async () => undefined,
}));

describe("the in-memory store's down switch (a store that is not answering)", () => {
  it("answers STORE_UNAVAILABLE to every call while down, and recovers", async () => {
    const store = new InMemoryRulesAccessStore();
    await applyEdits(store, [refAdd("gst-rate", "a", { rate: 0.1 })]);
    store.down = true;
    for (const result of [
      await store.ping(),
      await store.latestVersion(),
      await store.versions([1]),
      await store.snapshotRows(1, "2026-12-02"),
      await store.highestRevisions([]),
      await store.listLatest({ itemType: "check", limit: 1 }),
      await store.listChanges({ limit: 1 }),
      await store.listReviewDue({ day: "2026-12-02", owners: [], limit: 1 }),
      await store.promotionsOf("chk_dup-01"),
      await store.withLibraryLock(async () => ({ ok: true as const, value: 1 })),
    ]) {
      expect(result).toMatchObject({ ok: false, error: { code: "STORE_UNAVAILABLE" } });
    }
    store.down = false;
    expect((await store.latestVersion()).ok).toBe(true);
    expect(store.dump()).toHaveLength(1);
  });
});

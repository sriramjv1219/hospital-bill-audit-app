// Step 16 (repository layer, Bolt 12): the access store contract against the in-memory store, plus its
// own fault hooks and retention. Synthetic data only.
import { InMemoryAccessStore } from "@/units/rules-access/store/memoryAccessStore";
import { describeAccessStoreContract, syntheticEntry } from "./accessStoreContract";

describeAccessStoreContract("in memory", async () => ({
  store: new InMemoryAccessStore(),
  cleanup: async () => undefined,
}));

describe("the in-memory access store", () => {
  const NOW = new Date("2026-12-02T06:00:00.000Z");
  const daysAgo = (d: number) => new Date(NOW.getTime() - d * 86_400_000).toISOString();

  it("leaves neither the entry nor its outbox row when the write fails between them (BR11.2)", async () => {
    const store = new InMemoryAccessStore(() => NOW);
    store.failBetweenLogAndOutbox = true;
    const entry = syntheticEntry();
    expect(await store.appendLog(entry)).toMatchObject({
      ok: false,
      error: { code: "STORE_UNAVAILABLE" },
    });
    expect(store.dumpLog()).toEqual([]);
    expect(await store.pendingOutbox(10)).toEqual({ ok: true, value: [] });
    expect((await store.appendLog(entry)).ok).toBe(true);
  });

  it("answers STORE_UNAVAILABLE for every call while it is down", async () => {
    const store = new InMemoryAccessStore();
    store.down = true;
    const calls = [
      store.ping(),
      store.readLog({ limit: 1 }),
      store.appendLog(syntheticEntry()),
      store.hit(`api:${"0".repeat(32)}`, NOW.toISOString()),
      store.withAccountsLock(async () => ({ ok: true as const, value: 1 })),
      store.runRetention(),
    ];
    for (const r of await Promise.all(calls))
      expect(r).toMatchObject({ ok: false, error: { code: "STORE_UNAVAILABLE" } });
  });

  it("refuses a counter key that is not hashed", async () => {
    const store = new InMemoryAccessStore();
    expect((await store.hit("sign-in:203.0.113.9", NOW.toISOString())).ok).toBe(false);
  });

  it("removes only sent entries older than 180 days, used or expired logins and old counters (NFR7.8)", async () => {
    const store = new InMemoryAccessStore(() => NOW);
    const old = syntheticEntry({ at: daysAgo(181) });
    const oldUnsent = syntheticEntry({ at: daysAgo(200) });
    const recent = syntheticEntry({ at: daysAgo(179) });
    store.seedLog(old, true);
    store.seedLog(oldUnsent, false);
    store.seedLog(recent, true);
    await store.saveLoginState({
      stateHash: "1".repeat(64),
      purpose: "sign-in",
      createdAt: daysAgo(1),
      expiresAt: new Date(Date.parse(daysAgo(1)) + 600_000).toISOString(),
    });
    await store.saveLoginState({
      stateHash: "2".repeat(64),
      purpose: "sign-in",
      createdAt: NOW.toISOString(),
      expiresAt: new Date(NOW.getTime() + 600_000).toISOString(),
    });
    await store.hit(`sign-in:${"a".repeat(32)}`, new Date(NOW.getTime() - 180_000).toISOString());
    await store.hit(`sign-in:${"a".repeat(32)}`, NOW.toISOString());
    await store.hit(`refused:${"a".repeat(32)}`, daysAgo(1));
    await store.hit(`refused:${"a".repeat(32)}`, daysAgo(3));
    expect(await store.runRetention()).toEqual({
      ok: true,
      value: { logRows: 1, outboxRows: 1, loginRows: 1, counterRows: 2 },
    });
    expect(
      store
        .dumpLog()
        .map((e) => e.accessLogId)
        .sort(),
    ).toEqual([oldUnsent.accessLogId, recent.accessLogId].sort());
    expect(await store.runRetention()).toEqual({
      ok: true,
      value: { logRows: 0, outboxRows: 0, loginRows: 0, counterRows: 0 },
    });
  });
});

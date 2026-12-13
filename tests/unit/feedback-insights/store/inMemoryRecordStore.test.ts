// Plan Step 8: the conformance suite against the in-memory record store, plus its own cases.
import { InMemoryRecordStore } from "@/units/feedback-insights/store/inMemoryRecordStore";
import { recordStoreConformance, type ConformanceTarget } from "./conformance";
import { syntheticGroups, syntheticRecord } from "./syntheticRecords";

function inMemoryTarget(): ConformanceTarget {
  let now = Date.UTC(2026, 0, 1, 12, 30);
  const clock = { now: () => now };
  let store = new InMemoryRecordStore({ clock });
  return {
    get store() {
      return store;
    },
    now: () => now,
    async advance(ms) {
      now += ms;
    },
    async reset() {
      now = Date.UTC(2026, 0, 1, 12, 30);
      store = new InMemoryRecordStore({ clock });
    },
  };
}

recordStoreConformance("in memory", inMemoryTarget);

describe("in-memory record store", () => {
  it("answers a store fault as its code and changes nothing", async () => {
    const now = Date.UTC(2026, 0, 1, 12);
    const store = new InMemoryRecordStore({
      clock: { now: () => now },
      fault: (op) => (op === "storeRecord" ? "STORE_UNAVAILABLE" : undefined),
    });
    const record = syntheticRecord({ now });
    expect((await store.storeRecord(record, syntheticGroups(record))).ok).toBe(false);
    expect(store.allRecords()).toEqual([]);
  });

  it("bounds time by its own clock plus the offset (R-06)", async () => {
    const now = Date.UTC(2026, 0, 1, 12);
    const store = new InMemoryRecordStore({ clock: { now: () => now }, offsetSeconds: 600 });
    expect((await store.groupedCounts(now)).ok).toBe(false);
    expect((await store.groupedCounts(now + 600_000)).ok).toBe(true);
    expect(await store.clockOffset()).toEqual({ ok: true, value: 600 });
    store.setInsuranceTotal(41);
    expect(await store.insuranceTotal()).toEqual({ ok: true, value: 41 });
  });

  it("refuses an invalid record, a bad batch and a bad grace", async () => {
    const now = Date.UTC(2026, 0, 1, 12);
    const store = new InMemoryRecordStore({ clock: { now: () => now } });
    const record = syntheticRecord({ now });
    expect((await store.storeRecord({ ...record, schemaVersion: 2 } as never, [])).ok).toBe(false);
    expect((await store.deleteDueRecords(now, 0)).ok).toBe(false);
    expect((await store.countDueRecords(now, -1)).ok).toBe(false);
    expect(
      (
        await store.recordDeletionRun({
          ranAt: "x",
          recordsDeleted: 0,
          status: "succeeded",
        } as never)
      ).ok,
    ).toBe(false);
  });
});

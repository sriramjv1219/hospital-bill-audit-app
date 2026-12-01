// Step 6: the session store and its key-usage index (security-design.md section 5;
// Infrastructure Design section 6; NFR7.3, NFR8.2).
import { MARKER_TTL_MS } from "@/contracts/server/guard/lateWriteGuard";
import { newId } from "@/contracts/server/ids/newId";
import { InMemoryBillAnalysisStore, sealedKeyIds } from "@/units/bill-analysis/store/inMemoryStore";
import { readRecord, session } from "./records";

const code = (r: { ok: boolean; error?: { code: string } }) => (r.ok ? "OK" : r.error!.code);
const model = { schemaVersion: 1, lines: [] };

describe("BillAnalysisStore (in memory)", () => {
  let store: InMemoryBillAnalysisStore;
  beforeEach(() => {
    store = new InMemoryBillAnalysisStore();
  });

  it("writes and reads a page reading, a bill model and check runs", async () => {
    const sid = session();
    const record = readRecord(sid);
    expect(code(await store.putPageReading(record))).toBe("OK");
    expect(await store.getPageReading(sid, record.pageId)).toEqual({ ok: true, value: record });
    await store.putBillModel(sid, model);
    expect(await store.getBillModel(sid)).toEqual({ ok: true, value: model });
    await store.putCheckRun(sid, { schemaVersion: 1, runNumber: 2 });
    await store.putCheckRun(sid, { schemaVersion: 1, runNumber: 1 });
    const runs = await store.listCheckRuns(sid);
    expect(runs.ok && runs.value.map((r) => r.runNumber)).toEqual([1, 2]);
    expect(code(await store.getCheckRun(sid, 2))).toBe("OK");
  });

  it("answers NOT_FOUND for another session's key exactly as for a missing key (NFR7.3)", async () => {
    const owner = session();
    const record = readRecord(owner);
    await store.putPageReading(record);
    await store.putBillModel(owner, model);
    const other = await store.getPageReading(session(), record.pageId);
    const missing = await store.getPageReading(owner, newId("PageId"));
    expect(other).toEqual(missing);
    expect(code(other)).toBe("NOT_FOUND");
    expect(await store.getBillModel(session())).toEqual(await store.getBillModel(session()));
    expect(code(await store.getCheckRun(owner, 1))).toBe("NOT_FOUND");
  });

  it("hands out copies, so a caller cannot change what is stored", async () => {
    const sid = session();
    const record = readRecord(sid);
    await store.putPageReading(record);
    const read = await store.getPageReading(sid, record.pageId);
    if (read.ok) (read.value.headerFields as unknown[]).length = 0;
    const again = await store.getPageReading(sid, record.pageId);
    expect(again.ok && again.value.headerFields).toHaveLength(1);
  });

  it("refuses every write after the closed-session marker with SESSION_INVALID", async () => {
    const sid = session();
    await store.closeSession(sid);
    expect(code(await store.putPageReading(readRecord(sid)))).toBe("SESSION_INVALID");
    expect(code(await store.putBillModel(sid, model))).toBe("SESSION_INVALID");
    expect(code(await store.putCheckRun(sid, { schemaVersion: 1, runNumber: 1 }))).toBe(
      "SESSION_INVALID",
    );
    expect(await store.isClosed(sid)).toEqual({ ok: true, value: true });
  });

  it("refuses a write that started before the marker and lands after it", async () => {
    const sid = session();
    const record = readRecord(sid);
    let land!: () => void;
    const landing = new Promise<void>((resolve) => (land = resolve));
    const write = (async () => {
      await landing; // the write is under way (for example sealing) when deletion starts
      return store.putPageReading(record);
    })();
    await store.closeSession(sid);
    land();
    expect(code(await write)).toBe("SESSION_INVALID");
    expect(store.countFor(sid)).toBe(0);
  });

  it("sweeps every document of the session, leaves other sessions, and is idempotent", async () => {
    const gone = session();
    const kept = session();
    await store.putPageReading(readRecord(gone));
    await store.putBillModel(gone, model);
    await store.putCheckRun(gone, { schemaVersion: 1, runNumber: 1 });
    await store.putPageReading(readRecord(kept));
    expect(await store.closeSession(gone)).toEqual({ ok: true, value: { deleted: true } });
    expect(await store.closeSession(gone)).toEqual({ ok: true, value: { deleted: true } });
    expect(store.countFor(gone)).toBe(0);
    expect(store.countFor(kept)).toBe(1);
    const listed = await store.listPageReadings(gone);
    expect(listed.ok && listed.value).toEqual([]);
  });

  it("drops a marker after 24 hours", async () => {
    let now = 1_000_000;
    const timed = new InMemoryBillAnalysisStore({ now: () => now });
    const sid = session();
    await timed.closeSession(sid);
    now += MARKER_TTL_MS;
    expect(await timed.isClosed(sid)).toEqual({ ok: true, value: false });
  });

  it("lists a session's readings by when they were read", async () => {
    const sid = session();
    await store.putPageReading(readRecord(sid, { readAt: "2026-11-30T10:00:05Z" }));
    await store.putPageReading(readRecord(sid, { readAt: "2026-11-30T10:00:01Z" }));
    const listed = await store.listPageReadings(sid);
    expect(listed.ok && listed.value.map((r) => r.readAt)).toEqual([
      "2026-11-30T10:00:01Z",
      "2026-11-30T10:00:05Z",
    ]);
  });
});

describe("key-usage index (CN-IF1)", () => {
  let store: InMemoryBillAnalysisStore;
  beforeEach(() => {
    store = new InMemoryBillAnalysisStore();
  });

  it("adds a member when a sealed reading is written", async () => {
    const sid = session();
    expect(await store.isKeyUnused("key_a")).toEqual({ ok: true, value: true });
    const record = readRecord(sid, { sealedWith: "key_a" });
    await store.putPageReading(record);
    expect(store.keyUsageMembers("key_a")).toEqual([
      `${sid} ${record.pageId} ${record.extractionId}`,
    ]);
    expect(await store.isKeyUnused("key_a")).toEqual({ ok: true, value: false });
    expect(sealedKeyIds(record)).toEqual(["key_a"]);
  });

  it("replaces the old member on a re-read in the same write", async () => {
    const sid = session();
    const first = readRecord(sid, { sealedWith: "key_a" });
    await store.putPageReading(first);
    await store.putPageReading(readRecord(sid, { pageId: first.pageId, sealedWith: "key_b" }));
    expect(await store.isKeyUnused("key_a")).toEqual({ ok: true, value: true });
    expect(store.keyUsageMembers("key_b")).toHaveLength(1);
  });

  it("changes nothing on a repeated write of the same reading", async () => {
    const sid = session();
    const record = readRecord(sid, { sealedWith: "key_a" });
    await store.putPageReading(record);
    await store.putPageReading(record);
    expect(store.keyUsageMembers("key_a")).toHaveLength(1);
  });

  it("removes a session's members in the sweep, keeping other sessions' members", async () => {
    const gone = session();
    const kept = session();
    await store.putPageReading(readRecord(gone, { sealedWith: "key_a" }));
    await store.putPageReading(readRecord(kept, { sealedWith: "key_a" }));
    await store.closeSession(gone);
    expect(store.keyUsageMembers("key_a")).toHaveLength(1);
    await store.closeSession(kept);
    expect(await store.isKeyUnused("key_a")).toEqual({ ok: true, value: true });
  });
});

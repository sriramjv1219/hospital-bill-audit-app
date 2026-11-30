// Step 8: the session-keyed in-memory store (BR3.3, NFR7.4).
import { KeyedStore } from "@/contracts/server/store/keyedStore";
import { newId } from "@/contracts/server/ids/newId";

describe("KeyedStore", () => {
  const sessionA = newId("SessionId");
  const sessionB = newId("SessionId");

  it("puts and gets a record of a session", () => {
    const store = new KeyedStore<{ n: number }>();
    store.put(sessionA, "r1", { n: 1 });
    expect(store.get(sessionA, "r1")).toEqual({ ok: true, value: { n: 1 } });
    expect(store.find(sessionA, "r1")).toEqual({ n: 1 });
  });

  it("answers another session's record ID exactly as a missing ID (NOT_FOUND)", () => {
    const store = new KeyedStore<string>();
    store.put(sessionA, "r1", "value-a");
    const crossSession = store.get(sessionB, "r1");
    const missing = store.get(sessionA, "no-such-record");
    expect(crossSession).toEqual({
      ok: false,
      error: { code: "NOT_FOUND", reason: "record not found" },
    });
    expect(crossSession).toEqual(missing);
  });

  it("replaces a record on a second put", () => {
    const store = new KeyedStore<string>();
    store.put(sessionA, "r1", "first");
    store.put(sessionA, "r1", "second");
    expect(store.list(sessionA)).toEqual(["second"]);
  });

  it("lists only the session's own records", () => {
    const store = new KeyedStore<string>();
    store.put(sessionA, "r1", "a1");
    store.put(sessionA, "r2", "a2");
    store.put(sessionB, "r1", "b1");
    expect(store.list(sessionA)).toEqual(["a1", "a2"]);
    expect(store.list(sessionB)).toEqual(["b1"]);
    expect(store.list(newId("SessionId"))).toEqual([]);
  });

  it("deletes one session and leaves other sessions intact", () => {
    const store = new KeyedStore<string>();
    store.put(sessionA, "r1", "a1");
    store.put(sessionB, "r1", "b1");
    store.deleteSession(sessionA);
    expect(store.countFor(sessionA)).toBe(0);
    expect(store.get(sessionB, "r1").ok).toBe(true);
    expect(store.sessionCount()).toBe(1);
  });

  it("removes a single record and forgets an emptied session", () => {
    const store = new KeyedStore<string>();
    store.put(sessionA, "r1", "a1");
    expect(store.remove(sessionA, "r1")).toBe(true);
    expect(store.remove(sessionA, "r1")).toBe(false);
    expect(store.sessionCount()).toBe(0);
  });
});

// feedback-insights plan Step 8: the guarded session store (CN-35; contracts BR5.9; NFR3.9, NFR7.5,
// NFR8.4; security-design section 3).
import { z } from "zod";
import { newId } from "@/contracts/server/ids/newId";
import {
  GUARDED_MARKER_TTL_MS,
  InMemoryGuardedBacking,
  InMemoryGuardedSessionStore,
} from "@/contracts/server/store/guardedSessionStore";

const HOUR = 60 * 60 * 1000;

function clockAt(start: number) {
  let now = start;
  return {
    now: () => now,
    advance: (ms: number) => (now += ms),
  };
}

const Value = z.strictObject({ n: z.int() });

function setup(options: { backing?: InMemoryGuardedBacking; start?: number } = {}) {
  const clock = clockAt(options.start ?? Date.UTC(2026, 0, 1, 12));
  const store = new InMemoryGuardedSessionStore("feedback-insights", {
    clock,
    backing: options.backing,
  });
  return {
    clock,
    store,
    ratings: store.entity("FindingRating", Value),
    counter: store.entity("FeedbackRateCount", z.int().min(1)),
  };
}

describe("GuardedSessionStore (CN-35)", () => {
  it("writes and reads while the session is open", async () => {
    const { ratings } = setup();
    const session = newId("SessionId");
    expect((await ratings.putIfOpen(session, "a", { n: 1 })).ok).toBe(true);
    expect(await ratings.find(session, "a")).toEqual({ ok: true, value: { n: 1 } });
    expect(await ratings.list(session)).toEqual({ ok: true, value: [{ n: 1 }] });
  });

  it("refuses every guarded write after markClosed with SESSION_INVALID", async () => {
    const { store, ratings, counter, clock } = setup();
    const session = newId("SessionId");
    await ratings.putIfOpen(session, "a", { n: 1 });
    expect((await store.markClosed(session, { now: clock.now() })).ok).toBe(true);
    const refused = [
      await ratings.putIfOpen(session, "b", { n: 2 }),
      await ratings.insertIfAbsentIfOpen(session, "c", { n: 3 }),
      await counter.incrementIfOpen(session, "w", { expiresAt: clock.now() + HOUR }),
      await ratings.removeIfOpen(session, "a"),
    ];
    for (const result of refused) {
      expect(result).toEqual({
        ok: false,
        error: expect.objectContaining({ code: "SESSION_INVALID" }),
      });
    }
    expect(await ratings.list(session)).toEqual({ ok: true, value: [{ n: 1 }] });
  });

  it("refuses a write through a second handle on the same backing (a second process)", async () => {
    const backing = new InMemoryGuardedBacking();
    const first = setup({ backing });
    const second = setup({ backing });
    const session = newId("SessionId");
    await first.store.markClosed(session, { now: first.clock.now() });
    expect(await second.store.isClosed(session)).toEqual({ ok: true, value: true });
    const late = await second.ratings.putIfOpen(session, "a", { n: 1 });
    expect(late.ok).toBe(false);
    expect(second.store.rowCount(session)).toBe(0);
  });

  it("keeps the first closedAt on a second markClosed and only moves the expiry", async () => {
    const { store, clock } = setup();
    const session = newId("SessionId");
    const first = clock.now();
    await store.markClosed(session, { now: first });
    clock.advance(HOUR);
    await store.markClosed(session, { now: clock.now() });
    expect(store.closedAt(session)).toBe(first);
    expect(store.markerExpiresAt(session)).toBe(clock.now() + GUARDED_MARKER_TTL_MS);
  });

  it("leaves only the marker after deleteSession, and a late deletion extends it by 24 hours (NFR3.9)", async () => {
    const { store, ratings, counter, clock } = setup();
    const session = newId("SessionId");
    await ratings.putIfOpen(session, "a", { n: 1 });
    await counter.incrementIfOpen(session, "w", { expiresAt: clock.now() + HOUR });
    await store.markClosed(session, { now: clock.now() });
    clock.advance(23 * HOUR);
    await store.deleteSession(session, { now: clock.now() });
    expect(store.rowCount(session)).toBe(0);
    expect(await store.isClosed(session)).toEqual({ ok: true, value: true });
    expect(store.markerExpiresAt(session)).toBe(clock.now() + GUARDED_MARKER_TTL_MS);
    clock.advance(2 * HOUR);
    expect(await store.isClosed(session)).toEqual({ ok: true, value: true });
    clock.advance(GUARDED_MARKER_TTL_MS);
    expect(await store.isClosed(session)).toEqual({ ok: true, value: false });
  });

  it("records the marker when deleteSession comes without markClosed", async () => {
    const { store, ratings, clock } = setup();
    const session = newId("SessionId");
    await store.deleteSession(session, { now: clock.now() });
    expect((await ratings.putIfOpen(session, "a", { n: 1 })).ok).toBe(false);
  });

  it("counts 1, 2, 3, expires the counter at its absolute time and refuses it after close", async () => {
    const { store, counter, clock } = setup();
    const session = newId("SessionId");
    const expiresAt = clock.now() + 2 * 60 * 1000;
    const counts = [];
    for (let i = 0; i < 3; i += 1)
      counts.push(await counter.incrementIfOpen(session, "w", { expiresAt }));
    expect(counts.map((c) => (c.ok ? c.value : -1))).toEqual([1, 2, 3]);
    clock.advance(2 * 60 * 1000);
    expect(await counter.find(session, "w")).toEqual({ ok: true, value: undefined });
    expect(await counter.incrementIfOpen(session, "w", { expiresAt: clock.now() + 1000 })).toEqual({
      ok: true,
      value: 1,
    });
    await store.markClosed(session, { now: clock.now() });
    expect((await counter.incrementIfOpen(session, "w", { expiresAt })).ok).toBe(false);
  });

  it("answers the first stored value to two racing insertIfAbsentIfOpen calls, and only one inserted", async () => {
    const { ratings } = setup();
    const session = newId("SessionId");
    const [a, b] = await Promise.all([
      ratings.insertIfAbsentIfOpen(session, "token", { n: 1 }),
      ratings.insertIfAbsentIfOpen(session, "token", { n: 2 }),
    ]);
    expect(a).toEqual({ ok: true, value: { value: { n: 1 }, inserted: true } });
    expect(b).toEqual({ ok: true, value: { value: { n: 1 }, inserted: false } });
  });

  it("refuses an entity name that is not one of the owner's registry entities", () => {
    const { store } = setup();
    expect(() => store.entity("UploadedFile", Value)).toThrow(/not a session-keyed entity/);
    expect(() => store.entity("Anything", Value)).toThrow(/not a session-keyed entity/);
    expect(store.createdEntities()).toEqual(["FindingRating", "FeedbackRateCount"]);
  });

  it("answers STORE_UNAVAILABLE at the deadline and does not apply the write", async () => {
    jest.useFakeTimers();
    try {
      const clock = clockAt(Date.UTC(2026, 0, 1));
      const backing = new InMemoryGuardedBacking();
      const slow = new InMemoryGuardedSessionStore("feedback-insights", {
        clock,
        backing,
        delay: () => new Promise((resolve) => setTimeout(resolve, 10_000)),
      });
      const ratings = slow.entity("FindingRating", Value);
      const session = newId("SessionId");
      const pending = ratings.putIfOpen(session, "a", { n: 1 }, { deadlineMs: 100 });
      await jest.advanceTimersByTimeAsync(100);
      expect(await pending).toEqual({
        ok: false,
        error: expect.objectContaining({ code: "STORE_UNAVAILABLE" }),
      });
      await jest.advanceTimersByTimeAsync(10_000);
      const plain = new InMemoryGuardedSessionStore("feedback-insights", { clock, backing });
      expect(await plain.entity("FindingRating", Value).find(session, "a")).toEqual({
        ok: true,
        value: undefined,
      });
    } finally {
      jest.useRealTimers();
    }
  });

  it("uses the 5 s store policy deadline by default", async () => {
    jest.useFakeTimers();
    try {
      const store = new InMemoryGuardedSessionStore("feedback-insights", {
        clock: clockAt(0),
        delay: () => new Promise((resolve) => setTimeout(resolve, 6_000)),
      });
      const pending = store.isClosed(newId("SessionId"));
      await jest.advanceTimersByTimeAsync(5_000);
      expect((await pending).ok).toBe(false);
    } finally {
      jest.useRealTimers();
    }
  });

  it("answers a fault from the store as its code", async () => {
    const store = new InMemoryGuardedSessionStore("feedback-insights", {
      clock: clockAt(0),
      fault: (op) => (op === "markClosed" ? "STORE_UNAVAILABLE" : undefined),
    });
    const result = await store.markClosed(newId("SessionId"), { now: 0 });
    expect(result).toEqual({
      ok: false,
      error: expect.objectContaining({ code: "STORE_UNAVAILABLE" }),
    });
  });

  it("never reaches another session's rows", async () => {
    const { store, ratings, clock } = setup();
    const mine = newId("SessionId");
    const theirs = newId("SessionId");
    await ratings.putIfOpen(mine, "a", { n: 1 });
    await ratings.putIfOpen(theirs, "a", { n: 2 });
    expect(await ratings.find(theirs, "a")).toEqual({ ok: true, value: { n: 2 } });
    await store.deleteSession(mine, { now: clock.now() });
    expect(await ratings.list(theirs)).toEqual({ ok: true, value: [{ n: 2 }] });
    expect((await ratings.putIfOpen(theirs, "b", { n: 3 })).ok).toBe(true);
  });

  it("refuses an invalid value, an invalid session ID and a stored copy cannot be changed", async () => {
    const { ratings } = setup();
    const session = newId("SessionId");
    expect((await ratings.putIfOpen(session, "a", { n: 1.5 } as never)).ok).toBe(false);
    expect((await ratings.putIfOpen("ses_bad" as never, "a", { n: 1 })).ok).toBe(false);
    const value = { n: 1 };
    await ratings.putIfOpen(session, "a", value);
    value.n = 9;
    expect(await ratings.find(session, "a")).toEqual({ ok: true, value: { n: 1 } });
  });

  it("removes a value while open and sweeps expired rows", async () => {
    const { store, ratings, counter, clock } = setup();
    const session = newId("SessionId");
    await ratings.putIfOpen(session, "a", { n: 1 });
    expect(await ratings.removeIfOpen(session, "a")).toEqual({
      ok: true,
      value: { removed: true },
    });
    expect(await ratings.removeIfOpen(session, "a")).toEqual({
      ok: true,
      value: { removed: false },
    });
    await counter.incrementIfOpen(session, "w", { expiresAt: clock.now() + 1000 });
    clock.advance(1000);
    store.sweep();
    expect(store.rowCount(session)).toBe(0);
  });
});

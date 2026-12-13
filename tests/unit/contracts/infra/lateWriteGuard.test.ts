// Step 8: the late-write guard (BR5.9, NFR8.2).
import { LateWriteGuard, MARKER_TTL_MS } from "@/contracts/server/guard/lateWriteGuard";
import { ok } from "@/contracts/server/errors/result";
import { newId } from "@/contracts/server/ids/newId";

function deferred() {
  let release!: () => void;
  const promise = new Promise<void>((resolve) => (release = resolve));
  return { promise, release };
}

describe("LateWriteGuard", () => {
  afterEach(() => jest.useRealTimers());

  it("lets writes through before close", async () => {
    const guard = new LateWriteGuard();
    const session = newId("SessionId");
    expect(await guard.run(session, async () => ok("written"))).toEqual(ok("written"));
    expect(guard.inFlightCount(session)).toBe(0);
  });

  it("makes close wait for a write already in flight, which then finishes", async () => {
    const guard = new LateWriteGuard();
    const session = newId("SessionId");
    const hold = deferred();
    const order: string[] = [];
    const write = guard.run(session, async () => {
      await hold.promise;
      order.push("write committed");
      return ok(true);
    });
    const closing = guard.close(session).then(() => order.push("close resolved"));
    await Promise.resolve();
    expect(order).toEqual([]);
    hold.release();
    expect(await write).toEqual(ok(true));
    await closing;
    expect(order).toEqual(["write committed", "close resolved"]);
  });

  it("refuses a write after close with SESSION_INVALID", async () => {
    const guard = new LateWriteGuard();
    const session = newId("SessionId");
    await guard.close(session);
    const late = await guard.run(session, async () => ok("should not run"));
    expect(late).toEqual({
      ok: false,
      error: { code: "SESSION_INVALID", reason: "session deletion has started" },
    });
  });

  it("does not affect other sessions", async () => {
    const guard = new LateWriteGuard();
    const closed = newId("SessionId");
    const open = newId("SessionId");
    await guard.close(closed);
    expect(guard.beginWrite(open).ok).toBe(true);
    guard.endWrite(open);
  });

  it("is idempotent: a second close resolves and keeps the first closedAt", async () => {
    jest.useFakeTimers({ now: new Date("2026-11-15T10:00:00Z") });
    const guard = new LateWriteGuard();
    const session = newId("SessionId");
    await guard.close(session);
    jest.setSystemTime(new Date("2026-11-15T11:00:00Z"));
    await guard.close(session);
    expect(guard.marker(session)).toEqual({
      sessionId: session,
      closedAt: "2026-11-15T10:00:00.000Z",
    });
  });

  it("waits for every in-flight write before close resolves", async () => {
    const guard = new LateWriteGuard();
    const session = newId("SessionId");
    const first = deferred();
    const second = deferred();
    const w1 = guard.run(session, async () => (await first.promise, ok(1)));
    const w2 = guard.run(session, async () => (await second.promise, ok(2)));
    let closed = false;
    const closing = guard.close(session).then(() => (closed = true));
    first.release();
    await w1;
    await Promise.resolve();
    expect(closed).toBe(false);
    second.release();
    await w2;
    await closing;
    expect(closed).toBe(true);
  });

  it("removes the marker after 24 hours", async () => {
    jest.useFakeTimers({ now: new Date("2026-11-15T10:00:00Z") });
    const guard = new LateWriteGuard();
    const session = newId("SessionId");
    await guard.close(session);
    jest.setSystemTime(Date.now() + MARKER_TTL_MS - 1);
    expect(guard.isClosed(session)).toBe(true);
    jest.setSystemTime(Date.now() + 1);
    expect(guard.isClosed(session)).toBe(false);
    expect(guard.marker(session)).toBeUndefined();
  });

  it("ends the write even when the write throws", async () => {
    const guard = new LateWriteGuard();
    const session = newId("SessionId");
    await expect(
      guard.run(session, async () => {
        throw new Error("synthetic fault");
      }),
    ).rejects.toThrow("synthetic fault");
    expect(guard.inFlightCount(session)).toBe(0);
    await expect(guard.close(session)).resolves.toBeUndefined();
  });
});

describe("LateWriteGuard.closeWithin (CN-36)", () => {
  afterEach(() => jest.useRealTimers());
  const clock = { now: () => Date.now() };

  it("answers drained: true at once with no write in flight", async () => {
    const guard = new LateWriteGuard();
    const session = newId("SessionId");
    expect(await guard.closeWithin(session, { deadlineAt: Date.now() + 1000, clock })).toEqual(
      ok({ drained: true }),
    );
    expect(guard.isClosed(session)).toBe(true);
  });

  it("answers drained: true when the write in flight ends before the deadline", async () => {
    const guard = new LateWriteGuard();
    const session = newId("SessionId");
    const hold = deferred();
    const write = guard.run(session, async () => {
      await hold.promise;
      return ok(true);
    });
    const closing = guard.closeWithin(session, { deadlineAt: Date.now() + 5_000, clock });
    hold.release();
    await write;
    expect(await closing).toEqual(ok({ drained: true }));
  });

  it("answers drained: false at its deadline with a write still in flight", async () => {
    jest.useFakeTimers();
    const guard = new LateWriteGuard();
    const session = newId("SessionId");
    const hold = deferred();
    const write = guard.run(session, async () => {
      await hold.promise;
      return ok(true);
    });
    const closing = guard.closeWithin(session, { deadlineAt: Date.now() + 3_000, clock });
    await jest.advanceTimersByTimeAsync(3_000);
    expect(await closing).toEqual(ok({ drained: false }));
    expect(guard.beginWrite(session).ok).toBe(false);
    hold.release();
    await write;
  });

  it("keeps the first marker on a second call and refuses a deadline that is not a number", async () => {
    const guard = new LateWriteGuard();
    const session = newId("SessionId");
    const first = Date.now();
    let now = first;
    const fixed = { now: () => now };
    await guard.closeWithin(session, { deadlineAt: now + 10, clock: fixed });
    now = first + 50_000;
    await guard.closeWithin(session, { deadlineAt: now + 10, clock: fixed });
    expect(guard.marker(session)?.closedAt).toBe(new Date(first).toISOString());
    expect((await guard.closeWithin(session, { deadlineAt: Number.NaN, clock: fixed })).ok).toBe(
      false,
    );
  });
});

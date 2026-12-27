// Step 8: the idle clock (W9; BR5.1 to BR5.6; NFR3.4), with a fake clock and property tests.
import fc from "fast-check";
import { ceilingReached, idleAnswer, idleStart } from "@/units/session-privacy/model/idle";

const T0 = Date.UTC(2026, 11, 27, 9, 0, 0);
const s = (seconds: number) => seconds * 1000;
const at = (seconds: number) => T0 + s(seconds);

describe("the idle clock", () => {
  it("gives no warning at 1,499 s and a warning at 1,500 s", () => {
    expect(idleAnswer({ now: at(1_499), lastActivityAt: T0, paused: false })).toMatchObject({
      idleSeconds: 1_499,
      warn: false,
      idleEndDue: false,
    });
    expect(idleAnswer({ now: at(1_500), lastActivityAt: T0, paused: false })).toMatchObject({
      idleSeconds: 1_500,
      warn: true,
      idleEndDue: false,
    });
  });

  it("is due to end at 1,800 s and not at 1,799 s", () => {
    expect(idleAnswer({ now: at(1_799), lastActivityAt: T0, paused: false }).idleEndDue).toBe(
      false,
    );
    expect(idleAnswer({ now: at(1_800), lastActivityAt: T0, paused: false }).idleEndDue).toBe(true);
  });

  it("pauses while preparing: 0 s, no warning, no idle end before the ceiling", () => {
    const answer = idleAnswer({ now: at(5_000), lastActivityAt: T0, paused: true });
    expect(answer).toEqual({
      idleSeconds: 0,
      warn: false,
      paused: true,
      idleEndDue: false,
      ceilingReached: false,
    });
  });

  it("restarts the clock from the end of preparation", () => {
    const preparationEndedAt = at(3_000);
    expect(idleStart(T0, preparationEndedAt)).toBe(preparationEndedAt);
    expect(idleStart(at(4_000), preparationEndedAt)).toBe(at(4_000));
    const answer = idleAnswer({
      now: at(3_000 + 1_499),
      lastActivityAt: T0,
      paused: false,
      preparationEndedAt,
    });
    expect(answer).toMatchObject({ idleSeconds: 1_499, warn: false, idleEndDue: false });
  });

  it("ends at the 7,200 s ceiling from the later of last activity and the end of preparation", () => {
    const pausedFrom = (now: number, preparationEndedAt?: number) =>
      idleAnswer({ now, lastActivityAt: T0, paused: true, preparationEndedAt });
    expect(pausedFrom(at(7_199)).idleEndDue).toBe(false);
    expect(pausedFrom(at(7_200))).toMatchObject({ idleEndDue: true, ceilingReached: true });
    expect(pausedFrom(at(7_200), at(600)).idleEndDue).toBe(false);
    expect(pausedFrom(at(7_800), at(600)).idleEndDue).toBe(true);
    expect(ceilingReached(at(7_200), T0)).toBe(true);
    expect(ceilingReached(at(7_199), T0)).toBe(false);
  });

  it("never answers negative idle time for a clock that moved back", () => {
    expect(idleAnswer({ now: T0 - s(30), lastActivityAt: T0, paused: false }).idleSeconds).toBe(0);
  });

  describe("properties", () => {
    const inputs = fc.record({
      idleMs: fc.integer({ min: 0, max: s(10_000) }),
      paused: fc.boolean(),
      preparationEndedOffset: fc.option(fc.integer({ min: 0, max: s(10_000) }), { nil: undefined }),
    });

    it("warns exactly from 1,500 s and is due exactly from 1,800 s while unpaused", () => {
      fc.assert(
        fc.property(fc.integer({ min: 0, max: s(7_199) }), (idleMs) => {
          const a = idleAnswer({ now: T0 + idleMs, lastActivityAt: T0, paused: false });
          expect(a.idleSeconds).toBe(Math.floor(idleMs / 1000));
          expect(a.warn).toBe(a.idleSeconds >= 1_500);
          expect(a.idleEndDue).toBe(a.idleSeconds >= 1_800);
        }),
      );
    });

    it("a paused clock never warns, and ends only at the ceiling; warn always precedes the end", () => {
      fc.assert(
        fc.property(inputs, ({ idleMs, paused, preparationEndedOffset }) => {
          const preparationEndedAt =
            preparationEndedOffset === undefined ? undefined : T0 + preparationEndedOffset;
          const now = T0 + idleMs + (preparationEndedOffset ?? 0);
          const a = idleAnswer({ now, lastActivityAt: T0, paused, preparationEndedAt });
          if (paused) {
            expect(a.warn).toBe(false);
            expect(a.idleSeconds).toBe(0);
            expect(a.idleEndDue).toBe(a.ceilingReached);
          }
          if (a.idleEndDue && !a.ceilingReached) expect(a.warn).toBe(true);
          expect(a.idleSeconds).toBeGreaterThanOrEqual(0);
        }),
      );
    });

    it("activity later than the idle start only ever shortens the idle time", () => {
      fc.assert(
        fc.property(
          fc.integer({ min: 0, max: s(9_000) }),
          fc.integer({ min: 0, max: s(9_000) }),
          (gap, later) => {
            const now = T0 + gap + later;
            const before = idleAnswer({ now, lastActivityAt: T0, paused: false });
            const after = idleAnswer({ now, lastActivityAt: T0 + later, paused: false });
            expect(after.idleSeconds).toBeLessThanOrEqual(before.idleSeconds);
          },
        ),
      );
    });
  });
});

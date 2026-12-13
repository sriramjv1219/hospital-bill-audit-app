// feedback-insights plan Step 10: the feedback rate limiter (NFR7.5; NFR Design R-11). Synthetic.
import { RATE_COUNTER_TTL_MS } from "@/units/feedback-insights/model/sessionRows";
import { RATE_WINDOW_MS, windowStartOf } from "@/units/feedback-insights/ratelimit/rateLimiter";
import { manualClock, setup } from "../logicHarness";

const code = (result: { ok: boolean; error?: { code: string } }) =>
  result.ok ? "ok" : result.error?.code;

describe("RateLimiter (NFR7.5)", () => {
  it("allows 60 calls in one minute and answers RATE_LIMITED to the 61st", async () => {
    const clock = manualClock(Date.UTC(2026, 0, 1, 12, 0, 0));
    const t = setup({ clock });
    const { sessionId } = t.session(0);
    for (let i = 0; i < 60; i += 1) expect(code(await t.limiter.check(sessionId))).toBe("ok");
    expect(code(await t.limiter.check(sessionId))).toBe("RATE_LIMITED");
    expect(code(await t.limiter.check(sessionId))).toBe("RATE_LIMITED");
  });

  it("starts again in the next window, and keeps sessions apart", async () => {
    const clock = manualClock(Date.UTC(2026, 0, 1, 12, 0, 30));
    const t = setup({ clock });
    const a = t.session(0).sessionId;
    const b = t.session(0).sessionId;
    for (let i = 0; i < 61; i += 1) await t.limiter.check(a);
    expect(code(await t.limiter.check(b))).toBe("ok");
    clock.advance(30_000);
    expect(code(await t.limiter.check(a))).toBe("ok");
  });

  it("the counter expires 2 minutes after its window starts", async () => {
    const start = Date.UTC(2026, 0, 1, 12, 0, 10);
    const clock = manualClock(start);
    const t = setup({ clock });
    const { sessionId } = t.session(0);
    await t.limiter.check(sessionId);
    const key = String(windowStartOf(start));
    expect(await t.sessions.rateCount.find(sessionId, key)).toEqual({ ok: true, value: 1 });
    clock.advance(windowStartOf(start) + RATE_COUNTER_TTL_MS - start);
    expect(await t.sessions.rateCount.find(sessionId, key)).toEqual({ ok: true, value: undefined });
    expect(t.store.rowCount(sessionId)).toBe(0);
  });

  it("is refused after close", async () => {
    const t = setup();
    const { sessionId } = t.session(0);
    await t.deleter.deleteSessionData(sessionId);
    expect(code(await t.limiter.check(sessionId))).toBe("SESSION_INVALID");
    expect(t.store.rowCount(sessionId)).toBe(0);
  });

  it("refuses a malformed session ID and answers a thrown store fault as INTERNAL", async () => {
    const t = setup();
    expect(code(await t.limiter.check("x" as never))).toBe("VALIDATION_FAILED");
    const { sessionId } = t.session(0);
    jest.spyOn(t.sessions.rateCount, "incrementIfOpen").mockRejectedValueOnce(new Error("boom"));
    expect(code(await t.limiter.check(sessionId))).toBe("INTERNAL");
  });

  it("windows are fixed minutes", () => {
    expect(RATE_WINDOW_MS).toBe(60_000);
    expect(windowStartOf(Date.UTC(2026, 0, 1, 12, 0, 59, 999))).toBe(Date.UTC(2026, 0, 1, 12));
  });
});

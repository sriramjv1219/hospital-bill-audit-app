// The per-session rate count's rule and its in-memory form (security-design section 3; NFR7.4).
import type { SessionId } from "@/contracts/types/ids";
import {
  checkRate,
  InMemoryRateCounter,
  RATE_LIMIT_PER_MINUTE,
  RATE_WINDOW_MS,
} from "@/units/document-intake/store/rateCount";

const A = `ses_${"A".repeat(22)}` as SessionId;
const B = `ses_${"B".repeat(22)}` as SessionId;

describe("the rate count", () => {
  it("allows 300 calls in a window and refuses the 301st", async () => {
    const clock = { now: () => 10 * RATE_WINDOW_MS + 5 };
    const counter = new InMemoryRateCounter(clock);
    for (let i = 0; i < RATE_LIMIT_PER_MINUTE; i += 1)
      expect((await checkRate(counter, A)).ok).toBe(true);
    const over = await checkRate(counter, A);
    expect(!over.ok && over.error.code).toBe("RATE_LIMITED");
    expect((await checkRate(counter, B)).ok).toBe(true);
  });

  it("starts again on the next minute and prunes ended windows", async () => {
    let now = 3 * RATE_WINDOW_MS;
    const counter = new InMemoryRateCounter({ now: () => now });
    for (let i = 0; i < 301; i += 1) await counter.count(A);
    await counter.count(B);
    now += RATE_WINDOW_MS;
    expect(await counter.count(A)).toBe(1);
    expect(counter.size).toBe(1);
    counter.forget(A);
    expect(counter.size).toBe(0);
  });

  it("answers STORE_UNAVAILABLE when the count cannot be reached", async () => {
    const broken = { count: async () => Promise.reject(new Error("down")) };
    const answer = await checkRate(broken, A);
    expect(!answer.ok && answer.error.code).toBe("STORE_UNAVAILABLE");
  });
});

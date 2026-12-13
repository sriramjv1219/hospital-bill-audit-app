// Runner readiness for feedback-insights (plan Step 2): proves the Jest set-up the unit's tests rely
// on, before the first test step.
import "server-only";
import nextConfig from "@/next.config";
import { systemClock } from "@/units/feedback-insights";

describe("feedback-insights Jest runner readiness", () => {
  it("runs in the node environment by default", () => {
    expect(typeof window).toBe("undefined");
  });

  it("maps the server-only marker to an empty module in tests", () => {
    expect(jest.requireActual("server-only")).toEqual({});
  });

  it("resolves the @/ alias to the unit and keeps agentFeedback off (NFR21.1)", () => {
    expect(typeof systemClock.now()).toBe("number");
    expect(nextConfig.experimental?.agentFeedback).toBeUndefined();
  });

  it("controls time with Jest's fake timers, so no test waits for real", () => {
    jest.useFakeTimers({ now: new Date("2026-03-03T10:00:00Z") });
    try {
      let fired = false;
      setTimeout(() => (fired = true), 5_000);
      jest.advanceTimersByTime(5_000);
      expect(fired).toBe(true);
      expect(systemClock.now()).toBe(Date.parse("2026-03-03T10:00:05Z"));
    } finally {
      jest.useRealTimers();
    }
  });
});

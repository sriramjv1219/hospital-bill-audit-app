// Step 8: the settings and the shared time scale (NFR3.4 to NFR3.6; infrastructure-specification
// "Test time scale").
import {
  BACKOFF_CEILING_MS,
  BACKOFF_WAITS_MS,
  IDLE_LIMITS_S,
  SCALED_DURATIONS_MS,
  SESSION_PRIVACY_COUNTS,
  sessionPrivacySettings,
  UNSCALED_WINDOWS_MS,
  type TimeScale,
} from "@/units/session-privacy/settings";

describe("session-privacy settings", () => {
  it("holds the real values at scale 1", () => {
    const s = sessionPrivacySettings(1);
    expect(s.durations).toEqual({
      claim: 120_000,
      sweepStartWindow: 45_000,
      sweepRunBudget: 55_000,
      perSessionBudget: 15_000,
      ownerAttempt: 10_000,
      cancel: 5_000,
      preparationStatus: 2_000,
      endRouteDeadline: 10_000,
      endRouteAnswerBy: 9_500,
      startNewWait: 7_000,
      reread: 500,
      dueTolerance: 5_000,
      outcomeCap: 200,
    });
    expect(s.backoffWaitsMs).toEqual([1_000, 2_000, 4_000, 8_000, 16_000]);
    expect(s.backoffCeilingMs).toBe(60_000);
    expect(s.counts).toEqual({
      endingSlots: 10,
      reservedSlots: 5,
      markingBatch: 200,
      markingConcurrency: 10,
      rateLimitPerWindow: 60,
      startSurge: 300,
    });
  });

  it("scales every duration to 1/10 at scale 0.1, as the infrastructure table says", () => {
    const s = sessionPrivacySettings(0.1);
    for (const [name, ms] of Object.entries(SCALED_DURATIONS_MS)) {
      expect([name, s.durations[name as keyof typeof SCALED_DURATIONS_MS]]).toEqual([
        name,
        Math.round(ms / 10),
      ]);
    }
    expect(s.durations).toMatchObject({ claim: 12_000, endRouteAnswerBy: 950, reread: 50 });
    expect(s.backoffWaitsMs).toEqual(BACKOFF_WAITS_MS.map((ms) => ms / 10));
    expect(s.backoffCeilingMs).toBe(BACKOFF_CEILING_MS / 10);
  });

  it("never scales the idle limits, the counts or the rate and calendar windows", () => {
    const real = sessionPrivacySettings(1);
    const fast = sessionPrivacySettings(0.1);
    expect(fast.idleLimitsS).toEqual({ warn: 1_500, end: 1_800, ceiling: 7_200 });
    expect(fast.idleLimitsS).toBe(IDLE_LIMITS_S);
    expect(fast.counts).toEqual(real.counts);
    expect(fast.counts).toBe(SESSION_PRIVACY_COUNTS);
    expect(fast.windowsMs).toEqual({
      rateWindow: 60_000,
      startSurgeWindow: 600_000,
      startRowsKept: 900_000,
    });
    expect(fast.windowsMs).toBe(UNSCALED_WINDOWS_MS);
  });

  it("keeps the claim longer than one attempt and its longest wait, at both scales (BR6.6)", () => {
    for (const scale of [1, 0.1] as const) {
      const s = sessionPrivacySettings(scale);
      expect(s.durations.claim).toBeGreaterThan(
        s.durations.ownerAttempt + Math.max(...s.backoffWaitsMs),
      );
      expect(s.durations.endRouteAnswerBy).toBeLessThan(s.durations.endRouteDeadline);
      expect(s.durations.sweepStartWindow).toBeLessThan(s.durations.sweepRunBudget);
    }
  });

  it("refuses any factor but 1 and 0.1, and is frozen", () => {
    for (const scale of [0.5, 0, 2, Number.NaN]) {
      expect(() => sessionPrivacySettings(scale as TimeScale)).toThrow(RangeError);
    }
    const s = sessionPrivacySettings(1);
    expect(Object.isFrozen(s)).toBe(true);
    expect(Object.isFrozen(s.durations)).toBe(true);
    expect(Object.isFrozen(s.backoffWaitsMs)).toBe(true);
  });
});

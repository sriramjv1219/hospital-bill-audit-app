// case-processing code-generation Step 6: the processing settings and the test time scale of
// Step 5 (TS-5; infrastructure-specification "Worker settings" and "Test time scale"; review R-01,
// R-14).
import {
  defaultProcessingSettings,
  FIXED_DURATIONS_MS,
  PROCESSING_SETTING_RANGES,
  readProcessingSettings,
  scheduledIntervalMs,
  type ProcessingSettingName,
} from "@/contracts/server/config/processingConfig";

const code = (result: { ok: boolean; error?: { code: string } }) =>
  result.ok ? "OK" : result.error!.code;

describe("processing settings (TS-5)", () => {
  it("answers the defaults at scale 1", () => {
    const settings = defaultProcessingSettings("launch");
    expect(settings).toMatchObject({
      profile: "launch",
      timeScale: 1,
      maxConcurrentJobs: 2,
      workerCount: 1,
      queueAgeAlertMs: 60_000,
      drainMs: 300_000,
    });
    expect(settings.durations).toEqual(FIXED_DURATIONS_MS);
    expect(settings.storeBackoffsMs).toEqual([100, 200, 400]);
    expect(Object.isFrozen(settings)).toBe(true);
  });

  const names = Object.keys(PROCESSING_SETTING_RANGES) as ProcessingSettingName[];

  it.each(names)("accepts %s at both range edges and refuses one past each", (name) => {
    const { min, max } = PROCESSING_SETTING_RANGES[name];
    expect(code(readProcessingSettings({ profile: "test", [name]: String(min) }))).toBe("OK");
    expect(code(readProcessingSettings({ profile: "test", [name]: String(max) }))).toBe("OK");
    expect(code(readProcessingSettings({ profile: "test", [name]: String(min - 1) }))).toBe(
      "VALIDATION_FAILED",
    );
    expect(code(readProcessingSettings({ profile: "test", [name]: String(max + 1) }))).toBe(
      "VALIDATION_FAILED",
    );
  });

  it.each(["", "two", "2.5", "-1", " 2"])(
    "treats %p for maxConcurrentJobs as unset or refuses it",
    (raw) => {
      const result = readProcessingSettings({ profile: "test", maxConcurrentJobs: raw });
      if (raw === "") expect(result.ok && result.value.maxConcurrentJobs).toBe(2);
      else expect(code(result)).toBe("VALIDATION_FAILED");
    },
  );

  it("scales every duration at 1/10 in the test profile, the 50 s floor included (R-14)", () => {
    const result = readProcessingSettings({ profile: "test", timeScale: "0.1" });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const s = result.value;
    expect(s.timeScale).toBe(0.1);
    for (const [name, ms] of Object.entries(FIXED_DURATIONS_MS)) {
      expect(s.durations[name as keyof typeof FIXED_DURATIONS_MS]).toBe(Math.round(ms / 10));
    }
    expect(s.durations.buildFindingsFloor).toBe(5_000);
    expect(s.durations.lease).toBe(4_500);
    expect(s.durations.selfStop).toBe(4_000);
    expect(s.durations.jobLimit).toBe(90_000);
    expect(s.queueAgeAlertMs).toBe(6_000);
    expect(s.drainMs).toBe(30_000);
    expect(s.storeBackoffsMs).toEqual([10, 20, 40]);
  });

  it("keeps the self-stop before the lease ends at both scales", () => {
    for (const timeScale of ["1", "0.1"]) {
      const result = readProcessingSettings({ profile: "test", timeScale });
      if (!result.ok) throw new Error("settings refused");
      expect(result.value.durations.selfStop).toBeLessThan(result.value.durations.lease);
      expect(result.value.durations.dueTolerance).toBeLessThan(
        result.value.durations.schedulerTick,
      );
    }
  });

  it.each(["skeleton", "reader-test", "launch"] as const)(
    "refuses a time scale of 0.1 in the %s profile",
    (profile) => {
      expect(code(readProcessingSettings({ profile, timeScale: "0.1" }))).toBe("VALIDATION_FAILED");
      expect(code(readProcessingSettings({ profile, timeScale: "1" }))).toBe("OK");
    },
  );

  it.each(["0.5", "10", "0", "1.0"])("refuses a time scale of %s", (timeScale) => {
    expect(code(readProcessingSettings({ profile: "test", timeScale }))).toBe("VALIDATION_FAILED");
  });

  it("checks registration bounds on the unscaled interval, then scales it", () => {
    expect(scheduledIntervalMs(60, 0.1)).toEqual({ ok: true, value: 6_000 });
    expect(scheduledIntervalMs(86_400, 0.1)).toEqual({ ok: true, value: 8_640_000 });
    expect(scheduledIntervalMs(3_600, 1)).toEqual({ ok: true, value: 3_600_000 });
    expect(code(scheduledIntervalMs(59, 0.1))).toBe("VALIDATION_FAILED");
    expect(code(scheduledIntervalMs(86_401, 1))).toBe("VALIDATION_FAILED");
    expect(code(scheduledIntervalMs(60.5, 1))).toBe("VALIDATION_FAILED");
  });
});

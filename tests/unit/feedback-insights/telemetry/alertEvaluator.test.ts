// Alert injection tests (plan Step 21; monitoring-design Alerts; NFR18.2; Infra R-02): each rule
// of telemetry/alerts.json fires on its condition and clears when the condition ends. Events are
// made up, plus one pass over real log lines of the deletion job.
import {
  AlertRules,
  firingAlerts,
  loadAlertRules,
  percentile,
  type AlertRule,
  type MetricEvent,
} from "@/units/feedback-insights/telemetry/alertEvaluator";
import ALERTS_FILE from "@/units/feedback-insights/telemetry/alerts.json";
import { createDeletionJob } from "@/units/feedback-insights/deletion/deletionJob";
import { InMemoryRecordStore } from "@/units/feedback-insights/store/inMemoryRecordStore";
import { registerFeedbackInsightsLabels } from "@/units/feedback-insights/telemetry/labels";
import { captureLogs } from "@/tests/unit/contracts/harness/logCapture";

const NOW = Date.UTC(2026, 2, 6, 12);
const MIN = 60_000;

function rules(): AlertRule[] {
  const loaded = loadAlertRules();
  if (!loaded.ok) throw new Error("alert rules did not load");
  return loaded.value;
}

function firing(events: MetricEvent[], now = NOW): string[] {
  return firingAlerts(rules(), events, now).map((a) => a.id);
}

const gauges = (over: Partial<MetricEvent>, at = NOW - MIN): MetricEvent => ({
  event: "record-store.gauges",
  at,
  pastDue5m: 0,
  pastDue1h: 0,
  storeBytes: 1_000,
  recordCount: 10,
  groupRowCount: 30,
  cleanupAgeHours: 1,
  clockOffsetSeconds: 0,
  ...over,
});

const calls = (
  count: number,
  over: Partial<MetricEvent> = {},
  operation = "recordPlan",
  spacingMs = 1_000,
): MetricEvent[] =>
  Array.from({ length: count }, (_, i) => ({
    event: "feedback.call",
    at: NOW - (count - i) * spacingMs,
    feedbackOperation: operation,
    durationMs: 20,
    ...over,
  }));

describe("the alert rules file", () => {
  it("loads and names every rule of monitoring-design this unit drives", () => {
    expect(rules().map((r) => r.id)).toEqual([
      "records-past-due",
      "store-clock-offset",
      "store-time-refused",
      "feedback-error-rate",
      "feedback-p95-slow",
      "feedback-p99-slow",
      "quality-view-failing",
      "quality-view-slow",
      "cleanup-not-running",
      "capacity-store-size",
      "capacity-records",
      "capacity-group-rows-per-record",
    ]);
    expect(rules().find((r) => r.id === "feedback-p99-slow")).toMatchObject({
      percentile: 99,
      above: 1000,
    });
  });

  it("refuses an unknown event name or kind", () => {
    const broken = structuredClone(ALERTS_FILE) as { rules: Record<string, unknown>[] };
    broken.rules[2].events = ["not.an.event"];
    expect(AlertRules.safeParse(broken).success).toBe(false);
    broken.rules[2] = { ...broken.rules[2], events: ["unit.failure"], kind: "guess" };
    expect(AlertRules.safeParse(broken).success).toBe(false);
  });

  it("uses the nearest-rank percentile", () => {
    expect(percentile([], 95)).toBeUndefined();
    expect(percentile([5, 1, 3, 2, 4], 95)).toBe(5);
    expect(
      percentile(
        Array.from({ length: 100 }, (_, i) => i + 1),
        99,
      ),
    ).toBe(99);
  });

  it("fires nothing on healthy events", () => {
    expect(firing([gauges({}), ...calls(200)])).toEqual([]);
  });
});

describe("each rule fires and clears", () => {
  it.each<[string, Partial<MetricEvent>]>([
    ["records-past-due", { pastDue1h: 1 }],
    ["store-clock-offset", { clockOffsetSeconds: -3 }],
    ["cleanup-not-running", { cleanupAgeHours: 25 }],
    ["capacity-store-size", { storeBytes: 9_100_000_001 }],
    ["capacity-records", { recordCount: 200_001, groupRowCount: 200_001 }],
    ["capacity-group-rows-per-record", { recordCount: 10, groupRowCount: 501 }],
  ])("gauge %s", (id, over) => {
    expect(firing([gauges(over)])).toEqual([id]);
    // A later healthy reading clears it, and so does the window passing.
    expect(firing([gauges(over, NOW - 2 * MIN), gauges({}, NOW - MIN)])).toEqual([]);
    expect(firing([gauges(over, NOW - 11 * MIN)])).toEqual([]);
  });

  it("store-time-refused on any clock-out-of-bounds failure", () => {
    const refused: MetricEvent = {
      event: "unit.failure",
      at: NOW - MIN,
      code: "INTERNAL",
      reasonCode: "clock-out-of-bounds",
    };
    expect(firing([refused])).toEqual(["store-time-refused"]);
    expect(firing([{ ...refused, reasonCode: "deletion-failed" }])).toEqual([]);
    expect(firing([refused], NOW + 5 * MIN)).toEqual([]);
  });

  it("feedback-error-rate over 5% for 10 minutes, not counting the caller's errors", () => {
    const failing = [...calls(90), ...calls(10, { code: "STORE_UNAVAILABLE" }, "rateFinding")];
    expect(firing(failing)).toEqual(["feedback-error-rate"]);
    const fivePercent = [...calls(95), ...calls(5, { code: "INTERNAL" })];
    expect(firing(fivePercent)).toEqual([]);
    expect(firing([...calls(50), ...calls(50, { code: "VALIDATION_FAILED" })])).toEqual([]);
    expect(firing([...calls(10, { code: "INTERNAL" })])).toEqual([]);
    expect(firing(failing, NOW + 11 * MIN)).toEqual([]);
  });

  it("feedback-p95-slow over 300 ms and feedback-p99-slow over 1 s", () => {
    const p95 = [...calls(90), ...calls(10, { durationMs: 400 })];
    expect(firing(p95)).toEqual(["feedback-p95-slow"]);
    const p99 = [...calls(97), ...calls(3, { durationMs: 1_500 })];
    expect(firing(p99)).toEqual(["feedback-p99-slow"]);
    const both = [...calls(80), ...calls(20, { durationMs: 1_200 })];
    expect(firing(both)).toEqual(["feedback-p95-slow", "feedback-p99-slow"]);
    expect(firing(calls(99, { durationMs: 5_000 }))).toEqual([]);
    expect(firing(both, NOW + 61 * MIN)).toEqual([]);
  });

  it("quality-view-failing after 3 failures in a row; a success clears it", () => {
    const failed = calls(3, { code: "INTERNAL" }, "groupedRatings");
    expect(firing(failed)).toEqual(["quality-view-failing"]);
    expect(firing(calls(2, { code: "INTERNAL" }, "groupedRatings"))).toEqual([]);
    const recovered = [...failed, { ...calls(1, {}, "groupedRatings")[0], at: NOW }];
    expect(firing(recovered)).toEqual([]);
  });

  it("quality-view-slow over 4 s at the 95th percentile with at least 20 requests a day", () => {
    const slow = calls(20, { durationMs: 4_500 }, "groupedRatings", 60 * MIN);
    expect(firing(slow)).toEqual(["quality-view-slow"]);
    expect(firing(calls(19, { durationMs: 4_500 }, "groupedRatings"))).toEqual([]);
    expect(firing(calls(20, { durationMs: 3_900 }, "groupedRatings"))).toEqual([]);
  });

  it("the quality view's calls never count towards the family feedback rules", () => {
    expect(firing(calls(200, { durationMs: 5_000 }, "groupedRatings", 100))).toEqual([
      "quality-view-slow",
    ]);
  });
});

describe("rules over real log lines", () => {
  it("the deletion job's gauges with a non-zero store clock offset fire store-clock-offset", async () => {
    registerFeedbackInsightsLabels();
    const logs = captureLogs();
    try {
      const clock = { now: () => NOW };
      const store = new InMemoryRecordStore({ clock, offsetSeconds: 120 });
      await createDeletionJob({ deletion: store, clock }).run();
      const events = logs.lines().map((line) => ({
        ...(line as unknown as MetricEvent),
        at: NOW - MIN,
      }));
      expect(firing(events)).toEqual(["store-clock-offset"]);
    } finally {
      logs.stop();
    }
  });
});

// The five alert rules and their local evaluator (findings-report plan Step 26; security-design
// section 13; NFR18.2, NFR18.3): each rule fires on its injected events and clears when they leave
// the window, the sample floors hold, and the weekly timing summary is built from the same events.
import {
  AlertRules,
  firingAlerts,
  loadAlertRules,
  percentile,
  weeklySummary,
  type AlertRule,
  type MetricEvent,
} from "@/units/findings-report/telemetry/alertEvaluator";
import ALERTS_FILE from "@/units/findings-report/telemetry/alerts.json";

const HOUR = 60 * 60_000;
const T0 = Date.UTC(2026, 11, 9, 9, 0, 0);

function rules(): AlertRule[] {
  const loaded = loadAlertRules();
  if (!loaded.ok) throw new Error("alert rules invalid");
  return loaded.value;
}

const ids = (events: MetricEvent[], now: number) =>
  firingAlerts(rules(), events, now).map((a) => a.id);

/** `n` events spread over the minutes before `end`. */
function many(n: number, event: string, extra: Partial<MetricEvent>, end = T0): MetricEvent[] {
  return Array.from({ length: n }, (_, i) => ({ event, at: end - (i + 1) * 1000, ...extra }));
}

describe("alert rules file", () => {
  it("holds the five rules of section 13 with their thresholds", () => {
    const byId = Object.fromEntries(rules().map((r) => [r.id, r]));
    expect(Object.keys(byId).sort()).toEqual([
      "build-slow",
      "builds-failing",
      "content-gap",
      "first-look-slow",
      "report-or-letter-slow",
    ]);
    expect(byId["content-gap"]).toMatchObject({ kind: "count", atLeast: 1 });
    expect(byId["builds-failing"]).toMatchObject({ atLeast: 3, windowMinutes: 60 });
    expect(byId["build-slow"]).toMatchObject({
      percentile: 90,
      above: 4000,
      minEvents: 20,
      maxLineCount: 2000,
    });
    expect(byId["report-or-letter-slow"]).toMatchObject({
      percentile: 95,
      above: 400,
      minEvents: 100,
    });
    expect(byId["first-look-slow"]).toMatchObject({ percentile: 95, above: 160, minEvents: 100 });
  });

  it("refuses an unknown event name and an extra field", () => {
    const bad = structuredClone(ALERTS_FILE) as { rules: Record<string, unknown>[] };
    bad.rules[0].events = ["report-build-exploded"];
    expect(AlertRules.safeParse(bad).success).toBe(false);
    const extra = structuredClone(ALERTS_FILE) as { rules: Record<string, unknown>[] };
    extra.rules[1].channel = "email";
    expect(AlertRules.safeParse(extra).success).toBe(false);
  });
});

describe("alert injection: each alert fires and clears", () => {
  it("content gap: any single withheld finding, missing timeline or failed letter wording, with its name", () => {
    for (const event of [
      { event: "finding-withheld", at: T0 - 1000, checkId: "chk_dup-01" },
      { event: "timeline-missing", at: T0 - 1000, stepKey: "nppa" },
      { event: "letter-wording-failed", at: T0 - 1000, templateId: "letter-billing-query-list" },
    ]) {
      const firing = firingAlerts(rules(), [event], T0);
      expect(firing).toEqual([
        {
          id: "content-gap",
          urgency: "next-business-day",
          names: [event.checkId ?? event.stepKey ?? event.templateId],
        },
      ]);
      expect(ids([event], T0 + 25 * HOUR)).toEqual([]);
    }
  });

  it("builds failing: three failures in one hour, not two, and clears after the hour", () => {
    const three = many(3, "report-build-failed", {});
    expect(ids(three, T0)).toEqual(["builds-failing"]);
    expect(ids(three.slice(0, 2), T0)).toEqual([]);
    expect(ids(three, T0 + HOUR)).toEqual([]);
  });

  it("build slow: p90 above 4 s with 20 builds of 2,000 lines or fewer", () => {
    const slow = many(20, "report-build-completed", { durationMs: 4500, lineCount: 2000 });
    expect(ids(slow, T0)).toEqual(["build-slow"]);
    expect(ids(slow.slice(0, 19), T0)).toEqual([]);
    // Bills above 2,000 lines are not counted (their target is 30 s).
    const large = many(20, "report-build-completed", { durationMs: 9000, lineCount: 20_000 });
    expect(ids(large, T0)).toEqual([]);
    const fast = many(20, "report-build-completed", { durationMs: 3900, lineCount: 1500 });
    expect(ids(fast, T0)).toEqual([]);
    expect(ids(slow, T0 + HOUR)).toEqual([]);
  });

  it("report or letter slow: p95 above 400 ms with 100 reads", () => {
    const reads = [
      ...many(60, "report-content-served", { durationMs: 450 }),
      ...many(40, "letter-generated", { durationMs: 450 }),
    ];
    expect(ids(reads, T0)).toEqual(["report-or-letter-slow"]);
    expect(ids(reads.slice(0, 99), T0)).toEqual([]);
    expect(ids(reads, T0 + HOUR)).toEqual([]);
  });

  it("first look slow: p95 above 160 ms with 100 reads", () => {
    const reads = many(100, "first-look-served", { durationMs: 170 });
    expect(ids(reads, T0)).toEqual(["first-look-slow"]);
    expect(ids(many(100, "first-look-served", { durationMs: 150 }), T0)).toEqual([]);
    expect(ids(reads, T0 + HOUR)).toEqual([]);
  });

  it("ignores events after now and events of other names", () => {
    expect(ids([{ event: "finding-withheld", at: T0 + 1 }], T0)).toEqual([]);
    expect(ids(many(5, "report-build-completed", { durationMs: 10 }), T0)).toEqual([]);
  });
});

describe("percentile and the weekly timing summary", () => {
  it("uses the nearest rank", () => {
    expect(percentile([], 90)).toBeUndefined();
    expect(percentile([5], 90)).toBe(5);
    expect(percentile([1, 2, 3, 4, 5, 6, 7, 8, 9, 10], 90)).toBe(9);
    expect(percentile([10, 1], 50)).toBe(1);
  });

  it("lists each speed figure against its target, and counts failures and gaps", () => {
    const events: MetricEvent[] = [
      { event: "report-build-completed", at: T0 - HOUR, durationMs: 1200, lineCount: 800 },
      { event: "report-build-completed", at: T0 - HOUR, durationMs: 9000, lineCount: 15_000 },
      { event: "report-content-served", at: T0 - HOUR, durationMs: 40 },
      { event: "letter-generated", at: T0 - HOUR, durationMs: 5 },
      { event: "first-look-served", at: T0 - HOUR, durationMs: 20 },
      { event: "report-build-failed", at: T0 - HOUR },
      { event: "timeline-missing", at: T0 - HOUR, stepKey: "nppa" },
      // Outside the week:
      { event: "report-build-failed", at: T0 - 8 * 24 * HOUR },
    ];
    const summary = weeklySummary(events, T0);
    expect(summary.to - summary.from).toBe(7 * 24 * HOUR);
    expect(summary.figures).toEqual([
      { figure: "build-up-to-2000-lines", count: 1, p90Ms: 1200, p95Ms: 1200, targetMs: 5000 },
      { figure: "build-up-to-20000-lines", count: 1, p90Ms: 9000, p95Ms: 9000, targetMs: 30_000 },
      { figure: "report-and-letters", count: 2, p90Ms: 40, p95Ms: 40, targetMs: 500 },
      { figure: "first-look", count: 1, p90Ms: 20, p95Ms: 20, targetMs: 200 },
    ]);
    expect(summary.buildFailures).toBe(1);
    expect(summary.contentGaps).toBe(1);
    expect(weeklySummary([], T0).figures[0]).toMatchObject({ count: 0, p90Ms: undefined });
  });
});

import "server-only";
import { z } from "zod";
import type { Result } from "@/contracts/types/errors";
import { LOG_EVENTS } from "@/contracts/server/log/events";
import { fail, ok } from "@/contracts/server/errors/result";
import ALERTS_FILE from "@/units/bill-analysis/telemetry/alerts.json";

const eventName = z.string().refine((name) => Object.hasOwn(LOG_EVENTS, name), "not a known event");
const window = { windowMinutes: z.int().min(1).max(10_080), minEvents: z.int().min(1) };

/** One alert rule (security-design.md section 12; NFR18.2), written against event names only. */
export const AlertRule = z.discriminatedUnion("kind", [
  z.strictObject({
    id: z.string().min(1).max(64),
    kind: z.literal("percentile"),
    events: z.array(eventName).min(1),
    field: z.literal("durationMs"),
    percentile: z.number().min(1).max(100),
    above: z.number().min(0),
    ...window,
  }),
  z.strictObject({
    id: z.string().min(1).max(64),
    kind: z.literal("ratio"),
    numerator: z.array(eventName).min(1),
    denominator: z.array(eventName).min(1),
    above: z.number().min(0).max(1),
    ...window,
  }),
  z.strictObject({
    id: z.string().min(1).max(64),
    kind: z.literal("ratio-of-counts"),
    numerator: eventName,
    denominator: eventName,
    above: z.number().min(0).max(1),
    ...window,
  }),
  z.strictObject({
    id: z.string().min(1).max(64),
    kind: z.literal("consecutive"),
    failure: eventName,
    success: eventName,
    atLeast: z.int().min(1),
  }),
]);
export type AlertRule = z.output<typeof AlertRule>;

export const AlertRules = z.strictObject({
  schemaVersion: z.literal(1),
  notice: z.string(),
  rules: z.array(AlertRule).min(1),
});

/** One metric event as the log collector sees it: a fixed name, a time and allow-listed numbers. */
export interface MetricEvent {
  readonly event: string;
  /** Milliseconds since the epoch. */
  readonly at: number;
  readonly durationMs?: number;
  readonly count?: number;
}

/** The committed alert rules (`telemetry/alerts.json`), checked on load. */
export function loadAlertRules(): Result<AlertRule[]> {
  const parsed = AlertRules.safeParse(ALERTS_FILE);
  return parsed.success
    ? ok(parsed.data.rules)
    : fail("VALIDATION_FAILED", "alert rules do not match their shape");
}

function inWindow(events: readonly MetricEvent[], minutes: number, now: number): MetricEvent[] {
  const from = now - minutes * 60_000;
  return events.filter((e) => e.at > from && e.at <= now);
}

/** The nearest-rank percentile of the values. */
export function percentile(values: readonly number[], p: number): number {
  const sorted = [...values].sort((a, b) => a - b);
  const rank = Math.max(1, Math.ceil((p / 100) * sorted.length));
  return sorted[rank - 1];
}

function fires(rule: AlertRule, events: readonly MetricEvent[], now: number): boolean {
  if (rule.kind === "consecutive") {
    let run = 0;
    for (const e of [...events].filter((x) => x.at <= now).sort((a, b) => a.at - b.at)) {
      if (e.event === rule.failure) run += 1;
      else if (e.event === rule.success) run = 0;
    }
    return run >= rule.atLeast;
  }
  const recent = inWindow(events, rule.windowMinutes, now);
  if (rule.kind === "percentile") {
    const values = recent
      .filter((e) => rule.events.includes(e.event) && typeof e.durationMs === "number")
      .map((e) => e.durationMs as number);
    return values.length >= rule.minEvents && percentile(values, rule.percentile) > rule.above;
  }
  if (rule.kind === "ratio") {
    const total = recent.filter((e) => rule.denominator.includes(e.event)).length;
    const part = recent.filter((e) => rule.numerator.includes(e.event)).length;
    return total >= rule.minEvents && part / total > rule.above;
  }
  const sum = (name: string) =>
    recent.filter((e) => e.event === name).reduce((acc, e) => acc + (e.count ?? 0), 0);
  const total = sum(rule.denominator);
  return total >= rule.minEvents && sum(rule.numerator) / total > rule.above;
}

/**
 * A local evaluator of the alert rules over a stream of metric events (Infrastructure Design
 * section 3, alert injection): the IDs of the rules firing at `now`. The host's own alerting
 * evaluates the same rules once hosting is chosen.
 */
export function firingAlerts(
  rules: readonly AlertRule[],
  events: readonly MetricEvent[],
  now: number,
): string[] {
  return rules.filter((rule) => fires(rule, events, now)).map((rule) => rule.id);
}

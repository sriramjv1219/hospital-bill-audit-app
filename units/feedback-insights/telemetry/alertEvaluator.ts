import "@/units/feedback-insights/boundary";
import { z } from "zod";
import type { Result } from "@/contracts/types/errors";
import { fail, ok } from "@/contracts/server/errors/result";
import { LOG_EVENTS } from "@/contracts/server/log/events";
import ALERTS_FILE from "@/units/feedback-insights/telemetry/alerts.json";

/*
 * A local evaluator of the alert rules this unit's events drive (monitoring-design, Alerts;
 * NFR18.2; Infra R-02; plan Step 21). It follows findings-report's evaluator but does not import it
 * (units stay independent). The host's own alerting evaluates the same rules once hosting is chosen.
 * Rules read only the allow-listed fields of the log lines: counts, durations, codes, operation
 * names, reason codes and the deletion job's gauges.
 */

const eventName = z.string().refine((name) => Object.hasOwn(LOG_EVENTS, name), "unknown event");
const common = {
  id: z.string().min(1).max(64),
  windowMinutes: z.int().min(1).max(10_080),
  severity: z.enum(["page", "ticket"]),
};
const operations = z.array(z.string().min(1).max(64)).min(1).optional();

/** One alert rule, written against event names and allow-listed fields only. */
export const AlertRule = z.discriminatedUnion("kind", [
  z.strictObject({
    ...common,
    kind: z.literal("count"),
    events: z.array(eventName).min(1),
    where: z.record(z.string(), z.string()).optional(),
    atLeast: z.int().min(1),
  }),
  z.strictObject({
    ...common,
    kind: z.literal("ratio"),
    events: z.array(eventName).min(1),
    operations,
    /** Codes that are the caller's error, not a failure of the unit. */
    clientCodes: z.array(z.string()).default([]),
    above: z.number().min(0).max(1),
    minEvents: z.int().min(1),
  }),
  z.strictObject({
    ...common,
    kind: z.literal("percentile"),
    events: z.array(eventName).min(1),
    operations,
    percentile: z.number().min(1).max(100),
    above: z.number().min(0),
    minEvents: z.int().min(1),
  }),
  z.strictObject({
    ...common,
    kind: z.literal("consecutive"),
    events: z.array(eventName).min(1),
    operations,
    failures: z.int().min(1),
  }),
  z.strictObject({
    ...common,
    kind: z.literal("gauge"),
    field: z.string().min(1).max(64),
    /** Divides the field by this one first (group rows a record). */
    perField: z.string().min(1).max(64).optional(),
    above: z.number().optional(),
    notEqual: z.number().optional(),
  }),
]);
/** One alert rule. */
export type AlertRule = z.output<typeof AlertRule>;

/** The committed alert file. */
export const AlertRules = z.strictObject({
  schemaVersion: z.literal(1),
  notice: z.string(),
  rules: z.array(AlertRule).min(1),
});

/** One log line as the log collector sees it: a fixed name, a time and allow-listed fields. */
export interface MetricEvent {
  readonly event: string;
  /** Milliseconds since the epoch. */
  readonly at: number;
  readonly code?: string;
  readonly durationMs?: number;
  readonly feedbackOperation?: string;
  readonly reasonCode?: string;
  readonly step?: string;
  readonly pastDue5m?: number;
  readonly pastDue1h?: number;
  readonly storeBytes?: number;
  readonly recordCount?: number;
  readonly groupRowCount?: number;
  readonly cleanupAgeHours?: number;
  readonly clockOffsetSeconds?: number;
}

/** A firing alert. */
export interface FiringAlert {
  readonly id: string;
  readonly severity: AlertRule["severity"];
}

/** The committed alert rules (`telemetry/alerts.json`), checked on load. */
export function loadAlertRules(): Result<AlertRule[]> {
  const parsed = AlertRules.safeParse(ALERTS_FILE);
  return parsed.success
    ? ok(parsed.data.rules)
    : fail("VALIDATION_FAILED", "alert rules do not match their shape");
}

/** The nearest-rank percentile of the values; undefined for no values. */
export function percentile(values: readonly number[], p: number): number | undefined {
  if (values.length === 0) return undefined;
  const sorted = [...values].sort((a, b) => a - b);
  const rank = Math.max(1, Math.ceil((p / 100) * sorted.length));
  return sorted[rank - 1];
}

const GAUGE_EVENT = "record-store.gauges";

function inWindow(rule: AlertRule, events: readonly MetricEvent[], now: number): MetricEvent[] {
  const from = now - rule.windowMinutes * 60_000;
  return events.filter((e) => e.at > from && e.at <= now).sort((a, b) => a.at - b.at);
}

function ofRule(
  rule: { events: string[]; operations?: string[] },
  events: readonly MetricEvent[],
): MetricEvent[] {
  return events.filter(
    (e) =>
      rule.events.includes(e.event) &&
      (rule.operations === undefined || rule.operations.includes(e.feedbackOperation ?? "")),
  );
}

function fires(rule: AlertRule, all: readonly MetricEvent[], now: number): boolean {
  const recent = inWindow(rule, all, now);
  switch (rule.kind) {
    case "count": {
      const where = Object.entries(rule.where ?? {});
      const matching = ofRule(rule, recent).filter((e) =>
        where.every(([field, value]) => (e as unknown as Record<string, unknown>)[field] === value),
      );
      return matching.length >= rule.atLeast;
    }
    case "ratio": {
      const calls = ofRule(rule, recent);
      const failing = calls.filter(
        (e) => e.code !== undefined && !rule.clientCodes.includes(e.code),
      );
      return calls.length >= rule.minEvents && failing.length / calls.length > rule.above;
    }
    case "percentile": {
      const values = ofRule(rule, recent)
        .map((e) => e.durationMs)
        .filter((d): d is number => typeof d === "number");
      const p = percentile(values, rule.percentile);
      return values.length >= rule.minEvents && p !== undefined && p > rule.above;
    }
    case "consecutive": {
      const calls = ofRule(rule, recent);
      const last = calls.slice(-rule.failures);
      return last.length === rule.failures && last.every((e) => e.code !== undefined);
    }
    case "gauge": {
      // The latest gauges line decides: a later healthy reading clears the alert.
      const latest = recent.filter((e) => e.event === GAUGE_EVENT).at(-1) as
        Record<string, unknown> | undefined;
      const raw = latest?.[rule.field];
      if (typeof raw !== "number") return false;
      let value = raw;
      if (rule.perField !== undefined) {
        const divisor = latest?.[rule.perField];
        if (typeof divisor !== "number" || divisor <= 0) return false;
        value = raw / divisor;
      }
      if (rule.above !== undefined && value > rule.above) return true;
      return rule.notEqual !== undefined && value !== rule.notEqual;
    }
  }
}

/** The alerts firing at `now`. */
export function firingAlerts(
  rules: readonly AlertRule[],
  events: readonly MetricEvent[],
  now: number,
): FiringAlert[] {
  return rules
    .filter((rule) => fires(rule, events, now))
    .map((rule) => ({ id: rule.id, severity: rule.severity }));
}

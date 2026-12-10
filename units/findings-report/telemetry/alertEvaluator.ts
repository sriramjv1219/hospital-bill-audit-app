import "server-only";
import { z } from "zod";
import type { Result } from "@/contracts/types/errors";
import { LOG_EVENTS } from "@/contracts/server/log/events";
import { fail, ok } from "@/contracts/server/errors/result";
import ALERTS_FILE from "@/units/findings-report/telemetry/alerts.json";

/*
 * A local evaluator of findings-report's five alert rules (security-design section 13; NFR18.2,
 * NFR18.3) over a stream of metric events, and the weekly timing summary built from the same
 * events. It follows bill-analysis's evaluator but does not import it (units stay independent).
 * The host's own alerting evaluates the same rules once hosting is chosen.
 */

const eventName = z.string().refine((name) => Object.hasOwn(LOG_EVENTS, name), "unknown event");
const common = {
  id: z.string().min(1).max(64),
  events: z.array(eventName).min(1),
  windowMinutes: z.int().min(1).max(10_080),
  urgency: z.enum(["next-business-day", "same-working-day"]),
};

/** One alert rule, written against event names only. */
export const AlertRule = z.discriminatedUnion("kind", [
  z.strictObject({ ...common, kind: z.literal("count"), atLeast: z.int().min(1) }),
  z.strictObject({
    ...common,
    kind: z.literal("percentile"),
    percentile: z.number().min(1).max(100),
    above: z.number().min(0),
    minEvents: z.int().min(1),
    /** Counts only builds of at most this many lines (the line count is in the event). */
    maxLineCount: z.int().min(1).optional(),
  }),
]);
export type AlertRule = z.output<typeof AlertRule>;

export const AlertRules = z.strictObject({
  schemaVersion: z.literal(1),
  notice: z.string(),
  rules: z.array(AlertRule).length(5),
});

/** One metric event as the log collector sees it: a fixed name, a time and allow-listed fields. */
export interface MetricEvent {
  readonly event: string;
  /** Milliseconds since the epoch. */
  readonly at: number;
  readonly durationMs?: number;
  readonly lineCount?: number;
  /** The label a content-gap event names: a check ID, step key or template ID. */
  readonly checkId?: string;
  readonly stepKey?: string;
  readonly templateId?: string;
}

/** A firing alert: the rule and, for a content gap, what it names. */
export interface FiringAlert {
  readonly id: string;
  readonly urgency: AlertRule["urgency"];
  readonly names: string[];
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

function matching(rule: AlertRule, events: readonly MetricEvent[], now: number): MetricEvent[] {
  const from = now - rule.windowMinutes * 60_000;
  return events.filter((e) => e.at > from && e.at <= now && rule.events.includes(e.event));
}

function fires(rule: AlertRule, events: readonly MetricEvent[], now: number): boolean {
  const recent = matching(rule, events, now);
  if (rule.kind === "count") return recent.length >= rule.atLeast;
  const values = recent
    .filter((e) => rule.maxLineCount === undefined || (e.lineCount ?? 0) <= rule.maxLineCount)
    .map((e) => e.durationMs)
    .filter((d): d is number => typeof d === "number");
  const p = percentile(values, rule.percentile);
  return values.length >= rule.minEvents && p !== undefined && p > rule.above;
}

/** The alerts firing at `now`, each with the labels its events name (content gap). */
export function firingAlerts(
  rules: readonly AlertRule[],
  events: readonly MetricEvent[],
  now: number,
): FiringAlert[] {
  return rules
    .filter((rule) => fires(rule, events, now))
    .map((rule) => ({
      id: rule.id,
      urgency: rule.urgency,
      names: [
        ...new Set(
          matching(rule, events, now)
            .flatMap((e) => [e.checkId, e.stepKey, e.templateId])
            .filter((n): n is string => typeof n === "string"),
        ),
      ].sort(),
    }));
}

/** One speed figure of the weekly summary. */
export interface TimingFigure {
  readonly figure: string;
  readonly count: number;
  readonly p90Ms?: number;
  readonly p95Ms?: number;
  readonly targetMs: number;
}

/** The weekly timing summary (section 13): each speed figure and the build failure count. */
export interface WeeklySummary {
  readonly from: number;
  readonly to: number;
  readonly figures: TimingFigure[];
  readonly buildFailures: number;
  readonly contentGaps: number;
}

const WEEK_MS = 7 * 24 * 60 * 60_000;

/** The summary of the week ending at `to`, against the NFR1.1, NFR1.2 and NFR2.1 targets. */
export function weeklySummary(events: readonly MetricEvent[], to: number): WeeklySummary {
  const from = to - WEEK_MS;
  const week = events.filter((e) => e.at > from && e.at <= to);
  const durations = (names: string[], keep: (e: MetricEvent) => boolean = () => true) =>
    week
      .filter((e) => names.includes(e.event) && keep(e))
      .map((e) => e.durationMs)
      .filter((d): d is number => typeof d === "number");
  const figure = (name: string, values: number[], targetMs: number): TimingFigure => ({
    figure: name,
    count: values.length,
    p90Ms: percentile(values, 90),
    p95Ms: percentile(values, 95),
    targetMs,
  });
  const builds = (max: number, min = 0) =>
    durations(
      ["report-build-completed"],
      (e) => (e.lineCount ?? 0) > min && (e.lineCount ?? 0) <= max,
    );
  return {
    from,
    to,
    figures: [
      figure("build-up-to-2000-lines", builds(2000), 5000),
      figure("build-up-to-20000-lines", builds(20_000, 2000), 30_000),
      figure("report-and-letters", durations(["report-content-served", "letter-generated"]), 500),
      figure("first-look", durations(["first-look-served"]), 200),
    ],
    buildFailures: week.filter((e) => e.event === "report-build-failed").length,
    contentGaps: week.filter((e) =>
      ["finding-withheld", "timeline-missing", "letter-wording-failed"].includes(e.event),
    ).length,
  };
}

/**
 * The local evaluator of test-set-quality's alert definitions (code-generation Step 55;
 * monitoring-design.md, Alerts (a) to (l); NFR18.1 to NFR18.3, NFR13.1). It reads
 * `monitoring/alerts/test-set-quality.yml` (written in the JSON-compatible subset of YAML) with
 * `JSON.parse`, takes a synthetic stream of log events and metric samples, and answers when each
 * alert fires and clears. The host's alerting service evaluates the same definitions once hosting
 * is chosen; this script lets the alert tests (Step 56) check them without one.
 *
 * Stream items carry a name (a log event such as `test-set.gauges`, or a metric such as
 * `test_set_health_probe`), a time and allow-listed fields only: counts, ages, states, codes, job
 * names and archive IDs. Never bill content.
 *
 * A rule fires while any of its conditions holds:
 *   event        a matching event within the window, not yet followed by its `clearOn` event
 *                (same `groupBy` value);
 *   gauge        the latest sample of a group (no older than the window) matches `where` and its
 *                `field` is above the threshold;
 *   count        at least `atLeast` matching events in the trailing window;
 *   consecutive  the last `count` samples are all bad, the latest within the window;
 *   absent       no sample for the whole window (counted from the stream's start at first);
 *   documented   raised by another unit; never evaluated here.
 *
 * Usage: `npx tsx scripts/test-set-quality/check-alerts.ts --stream <stream.json>
 * [--rules monitoring/alerts/test-set-quality.yml]`. The stream file is
 * `{ "from": <ISO>, "to": <ISO>, "items": [{ "at": <ISO>, "name": ..., "fields": {...} }] }`.
 */
import { readFile } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";

/** The committed definitions file. */
export const ALERT_DEFINITIONS = "monitoring/alerts/test-set-quality.yml";

const fieldValue = z.union([z.string(), z.number(), z.boolean()]);
const where = z.record(z.string().min(1), z.array(z.string().min(1)).min(1));
const source = z.string().min(1).max(64);

/** One condition of a rule. */
export const AlertCondition = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("event"),
    source,
    where: where.optional(),
    groupBy: z.string().min(1).optional(),
    clearOn: source.optional(),
  }),
  z.strictObject({
    kind: z.literal("gauge"),
    source,
    groupBy: z.string().min(1).optional(),
    where: where.optional(),
    field: z.string().min(1),
    above: z.number(),
  }),
  z.strictObject({
    kind: z.literal("count"),
    source,
    where: where.optional(),
    atLeast: z.int().min(1),
  }),
  z.strictObject({
    kind: z.literal("consecutive"),
    source,
    badWhen: z.strictObject({
      field: z.string().min(1),
      notIn: z.array(z.string().min(1)).min(1),
      durationAbove: z.number().min(0),
    }),
    count: z.int().min(1),
  }),
  z.strictObject({ kind: z.literal("absent"), source }),
  z.strictObject({ kind: z.literal("documented"), source, where: where.optional() }),
]);
export type AlertCondition = z.output<typeof AlertCondition>;

/** One alert, (a) to (l). */
export const AlertDefinition = z.strictObject({
  id: z.string().regex(/^[a-l]$/),
  alerts: z.array(z.string().min(1)).min(1),
  description: z.string().min(1),
  severity: z.enum(["page", "ticket"]),
  route: z.string().min(1),
  raisedBy: z.string().min(1),
  windowMinutes: z.int().min(1).max(10_080),
  conditions: z.array(AlertCondition).min(1),
});
export type AlertDefinition = z.output<typeof AlertDefinition>;

/** The definitions file. */
export const AlertDefinitions = z.strictObject({
  schemaVersion: z.literal(1),
  unit: z.literal("test-set-quality"),
  notice: z.string().min(1),
  rules: z.array(AlertDefinition).min(1),
});

/** One log line or metric sample of a synthetic stream; `at` is milliseconds since the epoch. */
export interface StreamItem {
  readonly at: number;
  readonly name: string;
  readonly fields?: Readonly<Record<string, string | number | boolean>>;
}

/** One firing period of an alert; `clearedAt` is absent while it still fires at the end. */
export interface Episode {
  readonly firedAt: number;
  readonly clearedAt?: number;
}

/** Each alert's firing periods over the stream. */
export interface Evaluation {
  readonly id: string;
  readonly evaluated: boolean;
  readonly episodes: readonly Episode[];
}

/** Parses the definitions text (JSON-compatible YAML), refusing anything off the shape. */
export function parseDefinitions(text: string): AlertDefinition[] {
  const parsed = AlertDefinitions.safeParse(JSON.parse(text));
  if (!parsed.success)
    throw new Error(`alert definitions do not match their shape: ${parsed.error.message}`);
  const ids = parsed.data.rules.map((r) => r.id);
  if (new Set(ids).size !== ids.length) throw new Error("alert definitions repeat an id");
  return parsed.data.rules;
}

/** Reads and parses the committed definitions. */
export async function loadDefinitions(file = ALERT_DEFINITIONS): Promise<AlertDefinition[]> {
  return parseDefinitions(await readFile(path.resolve(file), "utf8"));
}

function matches(item: StreamItem, name: string, filter?: Record<string, string[]>): boolean {
  if (item.name !== name) return false;
  return Object.entries(filter ?? {}).every(([field, allowed]) =>
    allowed.includes(String(item.fields?.[field])),
  );
}

function groupOf(item: StreamItem, groupBy?: string): string {
  return groupBy === undefined ? "" : String(item.fields?.[groupBy]);
}

/** Whether one condition holds at `t`, over the items at or before `t`. */
function holds(
  condition: AlertCondition,
  items: readonly StreamItem[],
  t: number,
  windowMs: number,
  from: number,
): boolean {
  const seen = items.filter((i) => i.at <= t);
  switch (condition.kind) {
    case "event": {
      const latest = new Map<string, StreamItem>();
      for (const item of seen)
        if (matches(item, condition.source, condition.where))
          latest.set(groupOf(item, condition.groupBy), item);
      return [...latest.entries()].some(([group, fired]) => {
        if (t - fired.at >= windowMs) return false;
        if (condition.clearOn === undefined) return true;
        return !seen.some(
          (c) =>
            c.name === condition.clearOn &&
            c.at > fired.at &&
            groupOf(c, condition.groupBy) === group,
        );
      });
    }
    case "gauge": {
      const latest = new Map<string, StreamItem>();
      for (const item of seen)
        if (item.name === condition.source && t - item.at < windowMs)
          latest.set(groupOf(item, condition.groupBy), item);
      return [...latest.values()].some((sample) => {
        if (!matches(sample, condition.source, condition.where)) return false;
        const value = sample.fields?.[condition.field];
        return typeof value === "number" && value > condition.above;
      });
    }
    case "count":
      return (
        seen.filter((i) => t - i.at < windowMs && matches(i, condition.source, condition.where))
          .length >= condition.atLeast
      );
    case "consecutive": {
      const samples = seen.filter((i) => i.name === condition.source);
      const last = samples.slice(-condition.count);
      if (last.length < condition.count || t - last.at(-1)!.at >= windowMs) return false;
      const { field, notIn, durationAbove } = condition.badWhen;
      return last.every((s) => {
        const duration = s.fields?.durationMs;
        return (
          !notIn.includes(String(s.fields?.[field])) ||
          (typeof duration === "number" && duration > durationAbove)
        );
      });
    }
    case "absent": {
      const last = seen.filter((i) => i.name === condition.source).at(-1);
      return t - (last?.at ?? from) >= windowMs;
    }
    case "documented":
      return false;
  }
}

/**
 * Each alert's fire and clear times over `[from, to]`. The state is evaluated at every time it can
 * change: each item, each item plus the window (a sample going stale, an event aging out), and
 * the stream's start plus the window (nothing seen yet).
 */
export function evaluate(
  rules: readonly AlertDefinition[],
  stream: readonly StreamItem[],
  from: number,
  to: number,
): Evaluation[] {
  const items = [...stream].sort((a, b) => a.at - b.at);
  return rules.map((rule) => {
    const windowMs = rule.windowMinutes * 60_000;
    const evaluated = rule.conditions.some((c) => c.kind !== "documented");
    const times = new Set<number>([from, from + windowMs, to]);
    for (const item of items) {
      times.add(item.at);
      times.add(item.at + windowMs);
    }
    const episodes: Episode[] = [];
    let firedAt: number | undefined;
    for (const t of [...times].filter((x) => x >= from && x <= to).sort((a, b) => a - b)) {
      const firing = rule.conditions.some((c) => holds(c, items, t, windowMs, from));
      if (firing && firedAt === undefined) firedAt = t;
      if (!firing && firedAt !== undefined) {
        episodes.push({ firedAt, clearedAt: t });
        firedAt = undefined;
      }
    }
    if (firedAt !== undefined) episodes.push({ firedAt });
    return { id: rule.id, evaluated, episodes };
  });
}

const StreamFile = z.strictObject({
  from: z.iso.datetime(),
  to: z.iso.datetime(),
  items: z.array(
    z.strictObject({
      at: z.iso.datetime(),
      name: source,
      fields: z.record(z.string(), fieldValue).optional(),
    }),
  ),
});

/** The command: prints each alert's fire and clear times as ISO instants. */
export async function checkAlertsCommand(args: readonly string[]): Promise<string> {
  const option = (name: string) => {
    const at = args.indexOf(name);
    return at >= 0 ? args[at + 1] : undefined;
  };
  const streamPath = option("--stream");
  if (!streamPath) throw new Error("usage: check-alerts --stream <stream.json> [--rules <file>]");
  const rules = await loadDefinitions(option("--rules") ?? ALERT_DEFINITIONS);
  const file = StreamFile.parse(JSON.parse(await readFile(path.resolve(streamPath), "utf8")));
  const items = file.items.map((i) => ({
    at: Date.parse(i.at),
    name: i.name,
    ...(i.fields ? { fields: i.fields } : {}),
  }));
  const iso = (ms: number) => new Date(ms).toISOString();
  const answer = evaluate(rules, items, Date.parse(file.from), Date.parse(file.to)).map((e) => ({
    id: e.id,
    evaluated: e.evaluated,
    episodes: e.episodes.map((p) => ({
      firedAt: iso(p.firedAt),
      ...(p.clearedAt !== undefined ? { clearedAt: iso(p.clearedAt) } : {}),
    })),
  }));
  return JSON.stringify(answer, null, 2);
}

const isMain = process.argv[1] && /check-alerts\.ts$/.test(process.argv[1]);
if (isMain) {
  checkAlertsCommand(process.argv.slice(2))
    .then((text) => console.log(text))
    .catch((error: unknown) => {
      console.error("check-alerts: failed", error instanceof Error ? error.message : error);
      process.exitCode = 1;
    });
}

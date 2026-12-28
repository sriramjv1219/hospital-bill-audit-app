/**
 * The local evaluator of a unit's alert definitions, shared by test-set-quality and
 * document-intake (test-set-quality code-generation Step 55; document-intake code-generation
 * Step 60, Q6; each unit's monitoring-design.md, Alerts). It reads
 * `monitoring/alerts/<unit>.yml` (written in the JSON-compatible subset of YAML) with
 * `JSON.parse`, takes a synthetic stream of log events and metric samples, and answers when each
 * alert fires and clears. The host's alerting service evaluates the same definitions once hosting
 * is chosen; this script lets the alert tests check them without one.
 *
 * Stream items carry a name (a log event such as `test-set.gauges`, or a metric), a time and
 * allow-listed fields only: counts, ages, states, codes, outcomes, job names. Never bill content.
 *
 * A rule fires while any of its conditions holds:
 *   event        a matching event within the window, not yet followed by its `clearOn` event
 *                (same `groupBy` value);
 *   gauge        the latest sample of a group (no older than the window) matches `where` and its
 *                `field` (divided by its `of` field, when given) is above `above`, or at least
 *                `atLeast`;
 *   count        at least `atLeast` matching events in the trailing window;
 *   consecutive  the last `count` samples are all bad, the latest within the window;
 *   absent       no matching sample for the whole window (counted from the stream's start at
 *                first);
 *   ratio        at least `minTotal` matching events in the trailing window, of which the
 *                `failed` ones are more than `above` of them;
 *   low-volume   at least `failedAtLeast` failed events in the trailing window while the matching
 *                events number fewer than `totalBelow`;
 *   documented   raised by another unit; never evaluated here.
 *
 * The `ratio`, `low-volume`, `absent` filter, gauge `of`/`atLeast` and optional `durationAbove`
 * forms were added for document-intake; the earlier forms answer exactly as before.
 *
 * case-processing (code-generation Step 47; its monitoring-design.md, Alerts) adds, again without
 * changing any earlier form:
 *   percentile   at least `minTotal` matching events in the trailing window whose numeric `field`
 *                has its `percentile` (nearest rank) above `above`;
 *   share        at least `minTotal` events named `source` or in `alsoSources` in the trailing
 *                window, of which those named in `failedSources` are more than `above` of them;
 *   count-any    at least `atLeast` events named `source` or in `alsoSources` in the trailing
 *                window;
 *   sum-ratio    the sum of `field` over the `source` samples in the trailing window, divided by
 *                the sum over the `of` samples, is above `above`, with the `of` sum at least
 *                `minTotal`;
 *   sum          the sum of `field` over the `source` samples in the trailing window is at least
 *                `atLeast`;
 *   below        a whole window has passed since the stream's start, the window holds at least one
 *                `source` sample, and every one has its numeric `field` below `below`;
 * and a numeric `above` in `failed` (an event is failed when that field is above the value), so
 * `low-volume` can express "with fewer than 10 events, any one over 5 minutes".
 *
 * session-privacy (code-generation Step 45; its monitoring-design.md, Alerts) adds, again without
 * changing any earlier form, an optional `ofField` on `sum-ratio`: the `of` sum then reads that
 * field instead of `field`, so one gauge carrying both counts (`session-privacy.calls` with `failed`
 * and `count`) can be a ratio of its own fields.
 */
import { readFile } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";

const fieldValue = z.union([z.string(), z.number(), z.boolean()]);
const where = z.record(z.string().min(1), z.array(z.string().min(1)).min(1));
const source = z.string().min(1).max(64);

/** Which events count as failed: a field's value in, or not in, a list, or above a number. */
const failedWhen = z
  .strictObject({
    field: z.string().min(1),
    in: z.array(z.string().min(1)).min(1).optional(),
    notIn: z.array(z.string().min(1)).min(1).optional(),
    above: z.number().optional(),
  })
  .refine((f) => [f.in, f.notIn, f.above].filter((option) => option !== undefined).length === 1, {
    message: "failed takes exactly one of in, notIn and above",
  });
const sources = z.array(source).min(1);

/** One condition of a rule. */
export const AlertCondition = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("event"),
    source,
    where: where.optional(),
    groupBy: z.string().min(1).optional(),
    clearOn: source.optional(),
  }),
  z
    .strictObject({
      kind: z.literal("gauge"),
      source,
      groupBy: z.string().min(1).optional(),
      where: where.optional(),
      field: z.string().min(1),
      of: z.string().min(1).optional(),
      above: z.number().optional(),
      atLeast: z.number().optional(),
    })
    .refine((g) => (g.above === undefined) !== (g.atLeast === undefined), {
      message: "a gauge takes exactly one of above and atLeast",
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
      durationAbove: z.number().min(0).optional(),
    }),
    count: z.int().min(1),
  }),
  z.strictObject({ kind: z.literal("absent"), source, where: where.optional() }),
  z.strictObject({
    kind: z.literal("ratio"),
    source,
    where: where.optional(),
    failed: failedWhen,
    above: z.number().min(0).max(1),
    minTotal: z.int().min(1),
  }),
  z.strictObject({
    kind: z.literal("low-volume"),
    source,
    where: where.optional(),
    failed: failedWhen,
    failedAtLeast: z.int().min(1),
    totalBelow: z.int().min(1),
  }),
  z.strictObject({ kind: z.literal("documented"), source, where: where.optional() }),
  z.strictObject({
    kind: z.literal("percentile"),
    source,
    where: where.optional(),
    field: z.string().min(1),
    percentile: z.number().gt(0).max(1),
    above: z.number(),
    minTotal: z.int().min(1),
  }),
  z.strictObject({
    kind: z.literal("share"),
    source,
    alsoSources: sources,
    failedSources: sources,
    above: z.number().min(0).max(1),
    minTotal: z.int().min(1),
  }),
  z.strictObject({
    kind: z.literal("count-any"),
    source,
    alsoSources: sources,
    atLeast: z.int().min(1),
  }),
  z.strictObject({
    kind: z.literal("sum-ratio"),
    source,
    of: source,
    field: z.string().min(1),
    /** The field the `of` sum reads; `field` when absent. */
    ofField: z.string().min(1).optional(),
    above: z.number().min(0),
    minTotal: z.number().min(1),
  }),
  z.strictObject({
    kind: z.literal("sum"),
    source,
    field: z.string().min(1),
    atLeast: z.number().min(1),
  }),
  z.strictObject({
    kind: z.literal("below"),
    source,
    field: z.string().min(1),
    below: z.number(),
  }),
]);
export type AlertCondition = z.output<typeof AlertCondition>;

/** One alert rule; `idPattern` is the unit's id range, for example `^[a-l]$`. */
export function alertDefinitionSchema(idPattern: RegExp) {
  return z.strictObject({
    id: z.string().regex(idPattern),
    alerts: z.array(z.string().min(1)).min(1),
    description: z.string().min(1),
    severity: z.enum(["page", "ticket"]),
    route: z.string().min(1),
    raisedBy: z.string().min(1),
    windowMinutes: z.int().min(1).max(10_080),
    conditions: z.array(AlertCondition).min(1),
  });
}

/** The widest rule shape: any single lower-case letter as the id. */
export const AlertDefinition = alertDefinitionSchema(/^[a-z]$/);
export type AlertDefinition = z.output<typeof AlertDefinition>;

/** What a unit's definitions file must be. */
export interface DefinitionsShape {
  readonly unit: string;
  readonly idPattern: RegExp;
}

/** The definitions file of one unit. */
export function alertDefinitionsSchema(shape: DefinitionsShape) {
  return z.strictObject({
    schemaVersion: z.literal(1),
    unit: z.literal(shape.unit),
    notice: z.string().min(1),
    rules: z.array(alertDefinitionSchema(shape.idPattern)).min(1),
  });
}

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

/** Parses one unit's definitions text (JSON-compatible YAML), refusing anything off the shape. */
export function parseUnitDefinitions(text: string, shape: DefinitionsShape): AlertDefinition[] {
  const parsed = alertDefinitionsSchema(shape).safeParse(JSON.parse(text));
  if (!parsed.success)
    throw new Error(`alert definitions do not match their shape: ${parsed.error.message}`);
  const ids = parsed.data.rules.map((r) => r.id);
  if (new Set(ids).size !== ids.length) throw new Error("alert definitions repeat an id");
  return parsed.data.rules;
}

/** Reads and parses one unit's definitions file. */
export async function loadUnitDefinitions(
  file: string,
  shape: DefinitionsShape,
): Promise<AlertDefinition[]> {
  return parseUnitDefinitions(await readFile(path.resolve(file), "utf8"), shape);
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

function isFailed(item: StreamItem, failed: z.output<typeof failedWhen>): boolean {
  const raw = item.fields?.[failed.field];
  if (failed.above !== undefined) return typeof raw === "number" && raw > failed.above;
  const value = String(raw);
  return failed.in ? failed.in.includes(value) : !failed.notIn!.includes(value);
}

/** The numeric values of `field` on the items that carry one. */
function numbers(items: readonly StreamItem[], field: string): number[] {
  return items.flatMap((i) => {
    const value = i.fields?.[field];
    return typeof value === "number" ? [value] : [];
  });
}

/** The nearest-rank percentile `p` (0 to 1] of a non-empty list. */
export function nearestRank(values: readonly number[], p: number): number {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.max(0, Math.ceil(p * sorted.length) - 1)]!;
}

const sum = (values: readonly number[]) => values.reduce((total, v) => total + v, 0);

/** Whether one condition holds at `t`, over the items at or before `t`. */
function holds(
  condition: AlertCondition,
  items: readonly StreamItem[],
  t: number,
  windowMs: number,
  from: number,
): boolean {
  const seen = items.filter((i) => i.at <= t);
  const inWindow = (where?: Record<string, string[]>) =>
    seen.filter((i) => t - i.at < windowMs && matches(i, condition.source, where));
  const namedIn = (names: readonly string[]) =>
    seen.filter((i) => t - i.at < windowMs && names.includes(i.name));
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
        const raw = sample.fields?.[condition.field];
        if (typeof raw !== "number") return false;
        let value = raw;
        if (condition.of !== undefined) {
          const of = sample.fields?.[condition.of];
          if (typeof of !== "number" || of <= 0) return false;
          value = raw / of;
        }
        return condition.above !== undefined
          ? value > condition.above
          : value >= condition.atLeast!;
      });
    }
    case "count":
      return inWindow(condition.where).length >= condition.atLeast;
    case "consecutive": {
      const samples = seen.filter((i) => i.name === condition.source);
      const last = samples.slice(-condition.count);
      if (last.length < condition.count || t - last.at(-1)!.at >= windowMs) return false;
      const { field, notIn, durationAbove } = condition.badWhen;
      return last.every((s) => {
        const duration = s.fields?.durationMs;
        return (
          !notIn.includes(String(s.fields?.[field])) ||
          (durationAbove !== undefined && typeof duration === "number" && duration > durationAbove)
        );
      });
    }
    case "absent": {
      const last = seen.filter((i) => matches(i, condition.source, condition.where)).at(-1);
      return t - (last?.at ?? from) >= windowMs;
    }
    case "ratio": {
      const all = inWindow(condition.where);
      if (all.length < condition.minTotal) return false;
      const failed = all.filter((i) => isFailed(i, condition.failed)).length;
      return failed / all.length > condition.above;
    }
    case "low-volume": {
      const all = inWindow(condition.where);
      if (all.length >= condition.totalBelow) return false;
      return all.filter((i) => isFailed(i, condition.failed)).length >= condition.failedAtLeast;
    }
    case "documented":
      return false;
    case "percentile": {
      const values = numbers(inWindow(condition.where), condition.field);
      if (values.length < condition.minTotal) return false;
      return nearestRank(values, condition.percentile) > condition.above;
    }
    case "share": {
      const all = namedIn([condition.source, ...condition.alsoSources]);
      if (all.length < condition.minTotal) return false;
      const failed = all.filter((i) => condition.failedSources.includes(i.name)).length;
      return failed / all.length > condition.above;
    }
    case "count-any":
      return namedIn([condition.source, ...condition.alsoSources]).length >= condition.atLeast;
    case "sum-ratio": {
      const recent = seen.filter((i) => t - i.at < windowMs);
      const total = sum(
        numbers(
          recent.filter((i) => i.name === condition.of),
          condition.ofField ?? condition.field,
        ),
      );
      if (total < condition.minTotal) return false;
      const part = sum(
        numbers(
          recent.filter((i) => i.name === condition.source),
          condition.field,
        ),
      );
      return part / total > condition.above;
    }
    case "sum":
      return sum(numbers(inWindow(), condition.field)) >= condition.atLeast;
    case "below": {
      if (t - from < windowMs) return false;
      const samples = inWindow();
      if (samples.length === 0) return false;
      return samples.every((s) => {
        const value = s.fields?.[condition.field];
        return typeof value === "number" && value < condition.below;
      });
    }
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

/**
 * The command: prints each alert's fire and clear times as ISO instants, for the stream file named
 * by `--stream`, against `--rules` (default: the unit's committed file).
 */
export async function checkAlertsWith(
  args: readonly string[],
  load: (file?: string) => Promise<AlertDefinition[]>,
): Promise<string> {
  const option = (name: string) => {
    const at = args.indexOf(name);
    return at >= 0 ? args[at + 1] : undefined;
  };
  const streamPath = option("--stream");
  if (!streamPath) throw new Error("usage: check-alerts --stream <stream.json> [--rules <file>]");
  const rules = await load(option("--rules"));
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

/** Runs a unit's command when its script is the process's main file. */
export function runIfMain(pattern: RegExp, command: (args: string[]) => Promise<string>): void {
  const isMain = process.argv[1] && pattern.test(process.argv[1]);
  if (!isMain) return;
  command(process.argv.slice(2))
    .then((text) => console.log(text))
    .catch((error: unknown) => {
      console.error("check-alerts: failed", error instanceof Error ? error.message : error);
      process.exitCode = 1;
    });
}

// Alert tests (test-set-quality code-generation Step 56; cicd stage 6 "Alert tests";
// monitoring-design.md, Alerts (a) to (l)). Synthetic event streams are fed to the local evaluator
// `scripts/test-set-quality/check-alerts.ts`, which reads the committed definitions in
// `monitoring/alerts/test-set-quality.yml`; each alert fires at its threshold and clears after.
// Streams carry made-up counts, ages, states and IDs only. No path filter: stage 1 runs these.
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { ALERT_EVENTS, LOG_EVENTS, LOG_STEPS } from "@/contracts/server/log/events";
import { TEST_SET_JOB_NAMES } from "@/units/test-set-quality/jobs/jobRun";
import {
  checkAlertsCommand,
  evaluate,
  loadDefinitions,
  parseDefinitions,
  type AlertDefinition,
  type Evaluation,
  type StreamItem,
} from "@/scripts/test-set-quality/check-alerts";

const T0 = Date.parse("2026-12-14T00:00:00.000Z");
const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

let rules: AlertDefinition[];
beforeAll(async () => {
  rules = await loadDefinitions();
});

const at = (minutes: number) => T0 + minutes * MIN;
const item = (minutes: number, name: string, fields?: StreamItem["fields"]): StreamItem => ({
  at: at(minutes),
  name,
  ...(fields ? { fields } : {}),
});

/** The episodes of one alert over the stream, from T0 to `toMinutes`. */
function episodesOf(id: string, stream: StreamItem[], toMinutes: number): Evaluation["episodes"] {
  const answer = evaluate(rules, stream, T0, at(toMinutes)).find((e) => e.id === id);
  if (!answer) throw new Error(`no alert ${id}`);
  return answer.episodes;
}

/** Every alert that fires at some point over the stream. */
function firingIds(stream: StreamItem[], toMinutes: number): string[] {
  return evaluate(rules, stream, T0, at(toMinutes))
    .filter((e) => e.episodes.length > 0)
    .map((e) => e.id)
    .sort();
}

/** A healthy probe each minute over `[fromMin, toMin)`, so (l) stays quiet. */
function probes(fromMin: number, toMin: number, status = "ok", durationMs = 120): StreamItem[] {
  const out: StreamItem[] = [];
  for (let m = fromMin; m < toMin; m += 1)
    out.push(item(m, "test_set_health_probe", { status, durationMs }));
  return out;
}

describe("the alert definitions file", () => {
  it("is JSON-compatible YAML naming (a) to (l), each with a source, window, severity and route", () => {
    expect(rules.map((r) => r.id)).toEqual("abcdefghijkl".split(""));
    for (const rule of rules) {
      expect(rule.severity).toBe("page");
      expect(rule.route).toBe("builder");
      expect(rule.windowMinutes).toBeGreaterThan(0);
      expect(rule.conditions.length).toBeGreaterThan(0);
    }
  });

  it("names only known log events and alert events, and covers the unit's raised alerts", () => {
    const known = new Set<string>([...Object.keys(LOG_EVENTS), ...ALERT_EVENTS]);
    const sources = rules.flatMap((r) =>
      r.conditions.flatMap((c) => [c.source, ...("clearOn" in c && c.clearOn ? [c.clearOn] : [])]),
    );
    for (const name of sources) {
      // Metric names use underscores; event names are dotted and must be on the closed lists.
      if (/^[a-z_]+$/.test(name)) continue;
      expect(known.has(name)).toBe(true);
    }
    const listed = new Set(rules.flatMap((r) => r.alerts));
    const raised = ALERT_EVENTS.filter(
      (e) => e.startsWith("alert.test-set.") || e.startsWith("alert.scheduled-job"),
    );
    for (const alert of raised) expect(listed.has(alert)).toBe(true);
  });

  it("watches exactly the five test-set jobs in (a), by their step names", () => {
    const a = rules.find((r) => r.id === "a")!;
    const jobs = Object.values(TEST_SET_JOB_NAMES).sort();
    for (const condition of a.conditions) {
      expect(condition.kind).toBe("event");
      if (condition.kind === "event") expect([...condition.where!.step!].sort()).toEqual(jobs);
    }
    for (const job of jobs) expect(LOG_STEPS).toContain(job);
  });

  it("refuses a definitions file off the shape, or repeating an id", () => {
    const text = JSON.stringify({ schemaVersion: 1, unit: "test-set-quality", notice: "n", rules });
    expect(parseDefinitions(text)).toHaveLength(12);
    const twice = JSON.stringify({
      schemaVersion: 1,
      unit: "test-set-quality",
      notice: "n",
      rules: [rules[0], rules[0]],
    });
    expect(() => parseDefinitions(twice)).toThrow("repeat an id");
    const extra = JSON.stringify({
      schemaVersion: 1,
      unit: "test-set-quality",
      notice: "n",
      rules,
      x: 1,
    });
    expect(() => parseDefinitions(extra)).toThrow("do not match their shape");
    expect(() => parseDefinitions("not json")).toThrow();
  });
});

describe("alerts (a) to (l) fire at their thresholds and clear afterwards", () => {
  it("raises nothing on a quiet, healthy stream", () => {
    const stream = [
      ...probes(0, 120),
      item(30, "test-set.gauges", { quarantinePastDue: 0, renderGaveUp: 0 }),
      item(30, "test_set_withdrawal_oldest_age_s", { value: 3600 }),
      item(30, "test_set_promotions_pending", { value: 0 }),
      item(30, "test_set_file_area_quota_ratio", { bucket: "pages", value: 0.4 }),
    ];
    expect(firingIds(stream, 119)).toEqual([]);
  });

  it("(a) fires when a test-set job fails or misses, and clears on its next run; other jobs are ignored", () => {
    const stream = [
      ...probes(0, 180),
      item(10, "alert.scheduled-job-failed", {
        step: "test-set-render",
        code: "STORE_UNAVAILABLE",
      }),
      item(11, "scheduled-job.ran", { step: "test-set-quarantine-sweep", count: 0 }),
      item(12, "scheduled-job.ran", { step: "test-set-render", count: 3 }),
      item(60, "alert.scheduled-job-missed", { step: "test-set-export-build" }),
      item(90, "scheduled-job.ran", { step: "test-set-export-build", count: 0 }),
      item(120, "alert.scheduled-job-failed", { step: "case-processing-sweep" }),
    ];
    expect(episodesOf("a", stream, 179)).toEqual([
      { firedAt: at(10), clearedAt: at(12) },
      { firedAt: at(60), clearedAt: at(90) },
    ]);
  });

  it("(b): an original surviving one sweep past 7 days raises on that sweep; one exactly at 7 days, deleted, raises nothing", () => {
    // The hourly sweep counts originals older than 7 days after its own deletions. An original
    // uploaded at -7 days is exactly 7 days old at the sweep at minute 0 and is deleted: 0 left.
    const deletedAtSevenDays = [
      ...probes(0, 180),
      item(0, "test-set.gauges", { quarantinePastDue: 0, renderGaveUp: 0 }),
      item(60, "test-set.gauges", { quarantinePastDue: 0, renderGaveUp: 0 }),
    ];
    expect(episodesOf("b", deletedAtSevenDays, 179)).toEqual([]);
    // Its deletion fails at minute 0 (still 7 days old, not past due); at minute 60 it is past
    // 7 days and survives that sweep: (b) fires on that sweep, and clears once a sweep deletes it.
    const survived = [
      ...probes(0, 240),
      item(0, "test-set.gauges", { quarantinePastDue: 0, renderGaveUp: 0 }),
      item(60, "test-set.gauges", { quarantinePastDue: 1, renderGaveUp: 0 }),
      item(120, "test-set.gauges", { quarantinePastDue: 0, renderGaveUp: 0 }),
    ];
    expect(episodesOf("b", survived, 239)).toEqual([{ firedAt: at(60), clearedAt: at(120) }]);
    expect(firingIds(survived, 239)).toEqual(["b"]);
  });

  it("(c) fires when the oldest open withdrawal passes 24 hours, not at exactly 24 hours", () => {
    const stream = [
      ...probes(0, 240),
      item(0, "test_set_withdrawal_oldest_age_s", { value: DAY / 1000 }),
      item(60, "test_set_withdrawal_oldest_age_s", { value: DAY / 1000 + 3600 }),
      item(120, "test_set_withdrawal_oldest_age_s", { value: 0 }),
    ];
    expect(episodesOf("c", stream, 239)).toEqual([{ firedAt: at(60), clearedAt: at(120) }]);
  });

  it("(d) fires while a record is still pending after a settle run, and clears once settled", () => {
    const stream = [
      ...probes(0, 240),
      item(2, "test_set_promotions_pending", { value: 1 }),
      item(62, "test_set_promotions_pending", { value: 1 }),
      item(122, "test_set_promotions_pending", { value: 0 }),
    ];
    expect(episodesOf("d", stream, 239)).toEqual([{ firedAt: at(2), clearedAt: at(122) }]);
  });

  it("(e): a ready archive past 2 hours raises it; a downloaded one clears it", () => {
    const stream = [
      ...probes(0, 240),
      item(1, "test_set_export_archive", { exportId: "exp_A", state: "ready", ageSeconds: 3600 }),
      item(61, "test_set_export_archive", { exportId: "exp_A", state: "ready", ageSeconds: 7200 }),
      item(62, "test_set_export_archive", { exportId: "exp_A", state: "ready", ageSeconds: 7260 }),
      item(63, "test_set_export_archive", {
        exportId: "exp_A",
        state: "downloaded",
        ageSeconds: 7320,
      }),
    ];
    expect(episodesOf("e", stream, 239)).toEqual([{ firedAt: at(62), clearedAt: at(63) }]);
  });

  it("(e) fires for a building archive with no progress for 30 minutes, and clears on progress", () => {
    const stream = [
      ...probes(0, 120),
      item(1, "test_set_export_archive", {
        exportId: "exp_B",
        state: "building",
        ageSeconds: 1800,
        sinceProgressSeconds: 1800,
      }),
      item(2, "test_set_export_archive", {
        exportId: "exp_B",
        state: "building",
        ageSeconds: 1860,
        sinceProgressSeconds: 1860,
      }),
      item(3, "test_set_export_archive", {
        exportId: "exp_B",
        state: "building",
        ageSeconds: 1920,
        sinceProgressSeconds: 20,
      }),
    ];
    expect(episodesOf("e", stream, 119)).toEqual([{ firedAt: at(2), clearedAt: at(3) }]);
  });

  it("a failed archive raises (j) and not (e), even past 2 hours", () => {
    const stream = [
      ...probes(0, 240),
      item(5, "alert.test-set.export-failed", { count: 1 }),
      item(5, "test_set_export_archive", { exportId: "exp_C", state: "failed", ageSeconds: 9000 }),
      item(6, "test_set_export_archive", {
        exportId: "exp_C",
        state: "failed",
        ageSeconds: 9060,
        sinceProgressSeconds: 9060,
      }),
    ];
    expect(firingIds(stream, 239)).toEqual(["j"]);
    // (j) is a page on the event; it ages out after its 60-minute window.
    expect(episodesOf("j", stream, 239)).toEqual([{ firedAt: at(5), clearedAt: at(65) }]);
  });

  it("(f) fires when either bucket passes 80% of its quota, per bucket", () => {
    const stream = [
      ...probes(0, 240),
      item(0, "test_set_file_area_quota_ratio", { bucket: "pages", value: 0.5 }),
      item(0, "test_set_file_area_quota_ratio", { bucket: "working", value: 0.8 }),
      item(60, "test_set_file_area_quota_ratio", { bucket: "working", value: 0.81 }),
      item(120, "test_set_file_area_quota_ratio", { bucket: "working", value: 0.6 }),
    ];
    expect(episodesOf("f", stream, 239)).toEqual([{ firedAt: at(60), clearedAt: at(120) }]);
  });

  it("(g) fires after 5 bad probes in a row (failed, slow or degraded), not after 4, and clears on a good one", () => {
    const four = [
      ...probes(0, 10),
      item(10, "test_set_health_probe", { status: "degraded", durationMs: 100 }),
      item(11, "test_set_health_probe", { status: "failed", durationMs: 0 }),
      item(12, "test_set_health_probe", { status: "ok", durationMs: 2500 }),
      item(13, "test_set_health_probe", { status: "degraded", durationMs: 100 }),
      ...probes(14, 30),
    ];
    expect(episodesOf("g", four, 29)).toEqual([]);
    const five = [
      ...probes(0, 10),
      item(10, "test_set_health_probe", { status: "degraded", durationMs: 100 }),
      item(11, "test_set_health_probe", { status: "failed", durationMs: 0 }),
      item(12, "test_set_health_probe", { status: "ok", durationMs: 2500 }),
      item(13, "test_set_health_probe", { status: "degraded", durationMs: 100 }),
      item(14, "test_set_health_probe", { status: "ok", durationMs: 2001 }),
      ...probes(15, 30),
    ];
    expect(episodesOf("g", five, 29)).toEqual([{ firedAt: at(14), clearedAt: at(15) }]);
    // A probe at exactly 2 s is not slow.
    const twoSeconds = [...probes(0, 10), ...probes(10, 15, "ok", 2000), ...probes(15, 30)];
    expect(episodesOf("g", twoSeconds, 29)).toEqual([]);
  });

  it("(h) is documented as raised by document-intake and never evaluated here", () => {
    const h = rules.find((r) => r.id === "h")!;
    expect(h.raisedBy).toBe("document-intake");
    const stream = [
      ...probes(0, 60),
      item(5, "test-set.request", { testSetOperation: "acceptBetaOriginal", code: "INTERNAL" }),
    ];
    const answer = evaluate(rules, stream, T0, at(59)).find((e) => e.id === "h")!;
    expect(answer).toEqual({ id: "h", evaluated: false, episodes: [] });
  });

  it("(i) fires at 5 timeout or memory renders in an hour, not at 4, and clears as they age out", () => {
    const renders = (minutes: number[], outcome: string) =>
      minutes.map((m) => item(m, "test-set.render", { testSetOutcome: outcome, durationMs: 5000 }));
    const four = [
      ...probes(0, 120),
      ...renders([1, 2, 3], "timeout"),
      ...renders([4], "memory"),
      ...renders([5, 6, 7], "ok"),
      ...renders([8], "refused"),
    ];
    expect(episodesOf("i", four, 119)).toEqual([]);
    const five = [...four, ...renders([30], "memory")];
    // Fires at the fifth; the first leaves the hour at minute 61.
    expect(episodesOf("i", five, 119)).toEqual([{ firedAt: at(30), clearedAt: at(61) }]);
  });

  it("(k) fires while an original has given up rendering, and clears when none has", () => {
    const stream = [
      ...probes(0, 240),
      item(0, "test-set.gauges", { quarantinePastDue: 0, renderGaveUp: 0 }),
      item(60, "test-set.gauges", { quarantinePastDue: 0, renderGaveUp: 2 }),
      item(120, "test-set.gauges", { quarantinePastDue: 0, renderGaveUp: 0 }),
    ];
    expect(episodesOf("k", stream, 239)).toEqual([{ firedAt: at(60), clearedAt: at(120) }]);
  });

  it("(l) fires after 10 minutes without a probe result, which (g) alone cannot see, and clears on the next one", () => {
    const stream = [...probes(0, 20), ...probes(40, 60)];
    // The last probe is at minute 19; (l) fires at 29 and clears when the probe returns at 40.
    expect(episodesOf("l", stream, 59)).toEqual([{ firedAt: at(29), clearedAt: at(40) }]);
    expect(episodesOf("g", stream, 59)).toEqual([]);
    // No probe at all since the stream started: (l) fires 10 minutes in.
    expect(episodesOf("l", [], 30)).toEqual([{ firedAt: at(10) }]);
  });
});

describe("the check-alerts command", () => {
  let dir: string;
  beforeEach(async () => {
    dir = await mkdtemp(path.join(tmpdir(), "test-set-alerts-"));
  });
  afterEach(async () => rm(dir, { recursive: true, force: true }));

  it("answers fire and clear times as ISO instants for a synthetic stream file", async () => {
    const file = path.join(dir, "stream.json");
    const iso = (minutes: number) => new Date(at(minutes)).toISOString();
    const items = [
      ...probes(0, 90).map((p) => ({
        at: new Date(p.at).toISOString(),
        name: p.name,
        fields: p.fields,
      })),
      { at: iso(10), name: "test-set.gauges", fields: { quarantinePastDue: 2, renderGaveUp: 0 } },
      { at: iso(70), name: "test-set.gauges", fields: { quarantinePastDue: 0, renderGaveUp: 0 } },
    ];
    await writeFile(file, JSON.stringify({ from: iso(0), to: iso(89), items }));
    const answer = JSON.parse(await checkAlertsCommand(["--stream", file])) as Array<{
      id: string;
      episodes: Array<{ firedAt: string; clearedAt?: string }>;
    }>;
    expect(answer.find((a) => a.id === "b")!.episodes).toEqual([
      { firedAt: iso(10), clearedAt: iso(70) },
    ]);
    expect(answer.filter((a) => a.episodes.length > 0).map((a) => a.id)).toEqual(["b"]);
  });

  it("refuses a missing --stream, and a stream file off its shape", async () => {
    await expect(checkAlertsCommand([])).rejects.toThrow("usage");
    const file = path.join(dir, "bad.json");
    await writeFile(file, JSON.stringify({ from: "yesterday", to: "today", items: [] }));
    await expect(checkAlertsCommand(["--stream", file])).rejects.toThrow();
  });
});

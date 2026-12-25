// Alert tests for case-processing (code-generation Steps 47 and 48; infrastructure-design
// monitoring-design.md, Alerts; cicd-pipeline stage 5; NFR18.2, NFR18.3). Synthetic event streams,
// and for (b) the line the real executor telemetry logs, go through the shared evaluator
// (`scripts/lib/check-alerts.ts`) against the committed `monitoring/alerts/case-processing.yml`.
// Each alert fires on its breach and stays quiet just below it; the pilot-volume fallbacks fire on a
// single breach with fewer than 10 events. Streams carry closed-list fields and counts only.
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { PROCESSING_SETTING_RANGES } from "@/contracts/server/config/processingConfig";
import { ALERT_EVENTS, LOG_EVENTS } from "@/contracts/server/log/events";
import {
  checkProcessingAlertsCommand,
  evaluate,
  loadProcessingDefinitions,
  parseProcessingDefinitions,
  type AlertDefinition,
  type StreamItem,
} from "@/scripts/case-processing/check-alerts";
import { nearestRank } from "@/scripts/lib/check-alerts";
import { alertBuildStepFailed } from "@/units/case-processing/telemetry/events";
import { registerCaseProcessingLogValues } from "@/units/case-processing/telemetry/logValues";
import { captureLogs } from "../worker/workerHarness";

const T0 = Date.parse("2026-12-25T00:00:00.000Z");
const MIN = 60_000;
const SEC = 1_000;
const at = (minutes: number) => T0 + minutes * MIN;

let rules: AlertDefinition[];
beforeAll(async () => {
  rules = await loadProcessingDefinitions();
});

/** A healthy worker: a queue gauge every minute and one live worker every 30 s. */
function quiet(from = 0, to = 120): StreamItem[] {
  const items: StreamItem[] = [];
  for (let s = from * 60; s < to * 60; s += 30) {
    const t = T0 + s * SEC;
    if (s % 60 === 0)
      items.push({ at: t, name: "case-processing.queue", fields: { count: 0, durationMs: 0 } });
    items.push({ at: t, name: "case-processing.workers", fields: { count: 1 } });
  }
  return items;
}

/** The ids that fire at any time over the stream, on top of a quiet worker. */
function fired(extra: StreamItem[], background = quiet()): string[] {
  return evaluate(rules, [...background, ...extra], at(0), at(120))
    .filter((e) => e.episodes.length > 0)
    .map((e) => e.id);
}

/** `durations` (ms) of one event, a second apart from minute 30, with the given fields. */
function events(
  name: string,
  durations: number[],
  fields: Record<string, string> = {},
): StreamItem[] {
  return durations.map((durationMs, i) => ({
    at: at(30) + i * SEC,
    name,
    fields: { ...fields, durationMs },
  }));
}

/** `n` copies of `value`. */
const times = (n: number, value: number) => Array.from({ length: n }, () => value);

describe("the definitions file", () => {
  it("names (a) to (m), the thirteen alerts, each paging the builder", () => {
    expect(rules.map((r) => r.id)).toEqual("abcdefghijklm".split(""));
    for (const rule of rules) {
      expect(rule.severity).toBe("page");
      expect(rule.route).toBe("builder");
      expect(rule.conditions.length).toBeGreaterThan(0);
    }
  });

  it("reads only known log and alert events, and covers the four alerts the unit raises", () => {
    const known = new Set<string>([...Object.keys(LOG_EVENTS), ...ALERT_EVENTS]);
    for (const c of rules.flatMap((r) => r.conditions)) {
      expect(known.has(c.source)).toBe(true);
      for (const name of [
        ...("alsoSources" in c ? c.alsoSources : []),
        ...("failedSources" in c ? c.failedSources : []),
        ...("of" in c && c.kind === "sum-ratio" ? [c.of] : []),
      ])
        expect(known.has(name)).toBe(true);
    }
    const raised = ALERT_EVENTS.filter((a) => a.startsWith("alert.case-processing."));
    expect(raised.sort()).toEqual(
      rules
        .slice(0, 4)
        .flatMap((r) => r.alerts)
        .sort(),
    );
  });

  it("sets worker missing at the default configured worker count, and refuses a bad file", () => {
    const missing = rules.find((r) => r.id === "f")!.conditions[0]!;
    expect(missing).toMatchObject({
      kind: "below",
      below: PROCESSING_SETTING_RANGES.workerCount.defaultValue,
    });
    const text = JSON.stringify({
      schemaVersion: 1,
      unit: "case-processing",
      notice: "x",
      rules: [],
    });
    expect(() => parseProcessingDefinitions(text)).toThrow("do not match");
    const wrongId = JSON.stringify({
      schemaVersion: 1,
      unit: "case-processing",
      notice: "x",
      rules: [{ ...rules[0], id: "n" }],
    });
    expect(() => parseProcessingDefinitions(wrongId)).toThrow("do not match");
  });

  it("stays quiet on a healthy worker with nothing to report", () => {
    expect(fired([])).toEqual([]);
  });
});

describe("the alerts the unit raises (a to d)", () => {
  it("(a) fires on the queue-age alert and clears after its 5-minute gap", () => {
    const evaluation = evaluate(
      rules,
      [
        ...quiet(),
        { at: at(10), name: "alert.case-processing.queue-age", fields: { durationMs: 90_000 } },
      ],
      at(0),
      at(120),
    ).find((e) => e.id === "a")!;
    expect(evaluation.episodes).toEqual([{ firedAt: at(10), clearedAt: at(15) }]);
  });

  it("(b) fires on the build-step alert the executor raises, for findings and report only", () => {
    registerCaseProcessingLogValues();
    const logs = captureLogs();
    try {
      alertBuildStepFailed("report", "STEP_TIMEOUT");
      alertBuildStepFailed("checks", "STEP_FAILED");
    } finally {
      logs.stop();
    }
    const raised = logs.lines.map((line) => {
      const { event, step, reasonCode } = JSON.parse(line) as Record<string, string>;
      return { at: at(20), name: event!, fields: { step: step!, reasonCode: reasonCode! } };
    });
    expect(raised).toHaveLength(1);
    expect(fired(raised)).toEqual(["b"]);
    expect(
      fired([
        { at: at(20), name: "alert.case-processing.build-step-failed", fields: { step: "read" } },
      ]),
    ).toEqual([]);
  });

  it("(c) and (d) fire on an interrupted job and on a failed registration", () => {
    expect(fired([{ at: at(5), name: "alert.case-processing.job-interrupted" }])).toEqual(["c"]);
    expect(fired([{ at: at(5), name: "alert.case-processing.registration-failed" }])).toEqual([
      "d",
    ]);
  });
});

describe("no worker and worker missing (e, f)", () => {
  it("(e) fires after 3 minutes without a queue gauge, not after a 2-minute gap", () => {
    const gap = (minutes: number) =>
      quiet().filter(
        (i) => !(i.name === "case-processing.queue" && i.at > at(40) && i.at < at(40 + minutes)),
      );
    expect(fired([], gap(3.5))).toEqual(["e"]);
    expect(fired([], gap(2))).toEqual([]);
  });

  it("(f) fires when live workers stay below the configured count for 3 minutes", () => {
    const zeroFor = (minutes: number) =>
      quiet().map((i) =>
        i.name === "case-processing.workers" && i.at >= at(40) && i.at < at(40 + minutes)
          ? { ...i, fields: { count: 0 } }
          : i,
      );
    expect(fired([], zeroFor(4))).toEqual(["f"]);
    expect(fired([], zeroFor(2.5))).toEqual([]);
  });
});

describe("the family-wait percentiles (g, h, i, k, l)", () => {
  const cases = [
    {
      id: "g",
      name: "job.first-look",
      fields: { billKind: "typed" },
      p90: 240_000,
      single: 300_000,
    },
    {
      id: "h",
      name: "job.first-look",
      fields: { billKind: "photo" },
      p90: 480_000,
      single: 600_000,
    },
    {
      id: "i",
      name: "job.report-ready",
      fields: { billKind: "typed" },
      p90: 720_000,
      single: 900_000,
    },
    { id: "k", name: "job.claimed", fields: {}, p90: 24_000, single: 30_000 },
    {
      id: "l",
      name: "job.completed",
      fields: { jobKind: "follow-up", fromStep: "checks" },
      p90: 48_000,
      single: 60_000,
    },
  ] as const;

  it.each(cases)("($id) fires when the 90th percentile of 10 is over its threshold", (c) => {
    const over = [...times(8, c.p90 - SEC), ...times(2, c.p90 + SEC)];
    expect(fired(events(c.name, over, c.fields))).toEqual([c.id]);
  });

  it.each(cases)(
    "($id) stays quiet when only one of 10 is over (the 90th percentile under)",
    (c) => {
      const under = [...times(9, c.p90 - SEC), c.p90 + SEC];
      expect(fired(events(c.name, under, c.fields))).toEqual([]);
    },
  );

  it.each(cases)("($id) with fewer than 10 events, fires on a single one over the target", (c) => {
    expect(fired(events(c.name, [c.single + SEC], c.fields))).toEqual([c.id]);
    expect(fired(events(c.name, [c.single, c.single - SEC, SEC], c.fields))).toEqual([]);
  });

  it("keeps typed and photo first looks apart, and follow-ups from read out of (l)", () => {
    expect(fired(events("job.first-look", [500_000], { billKind: "photo" }))).toEqual([]);
    expect(
      fired(events("job.completed", [120_000], { jobKind: "follow-up", fromStep: "read" })),
    ).toEqual([]);
    expect(
      fired(events("job.completed", [120_000], { jobKind: "first", fromStep: "checks" })),
    ).toEqual([]);
  });
});

describe("job failures and bad calls (j, m)", () => {
  /** `total` job ends at minute 30, the first `failed` of them failed or timed out. */
  function ends(total: number, failed: number): StreamItem[] {
    return Array.from({ length: total }, (_, i) => ({
      at: at(30) + i * SEC,
      name: i < failed ? (i % 2 === 0 ? "job.failed" : "job.timed-out") : "job.completed",
    }));
  }

  it("(j) fires over 5% of at least 20 ends, or at 3 failures at any count", () => {
    expect(fired(ends(20, 2))).toEqual(["j"]);
    expect(fired(ends(20, 1))).toEqual([]);
    expect(fired(ends(5, 3))).toEqual(["j"]);
    expect(fired(ends(5, 2))).toEqual([]);
  });

  /** One calls and one bad-calls gauge a minute from minute 10, summing to the totals given. */
  function callGauges(calls: number, bad: number, minutes = 10): StreamItem[] {
    return Array.from({ length: minutes }, (_, m) => [
      { at: at(10 + m), name: "case-processing.calls", fields: { count: calls / minutes } },
      { at: at(10 + m), name: "case-processing.bad-calls", fields: { count: bad / minutes } },
    ]).flat();
  }

  it("(m) fires over 1% bad calls with at least 200 calls, or at 20 bad calls at any count", () => {
    expect(fired(callGauges(200, 3, 1))).toEqual(["m"]);
    expect(fired(callGauges(200, 2, 1))).toEqual([]);
    expect(fired(callGauges(100, 20))).toEqual(["m"]);
    expect(fired(callGauges(1_900, 19, 1))).toEqual([]);
    expect(fired(callGauges(100, 10))).toEqual([]);
  });
});

describe("the evaluator additions and the command", () => {
  it("answers the nearest-rank percentile", () => {
    expect(nearestRank([5, 1, 4, 2, 3, 6, 7, 8, 9, 10], 0.9)).toBe(9);
    expect(nearestRank([3], 0.9)).toBe(3);
    expect(nearestRank([1, 2], 0.5)).toBe(1);
  });

  it("checks the committed file, and prints fire and clear times for a stream file", async () => {
    expect(await checkProcessingAlertsCommand([])).toBe(
      "case-processing alert definitions valid: a, b, c, d, e, f, g, h, i, j, k, l, m",
    );
    const dir = await mkdtemp(path.join(tmpdir(), "cp-alerts-"));
    try {
      const file = path.join(dir, "stream.json");
      await writeFile(
        file,
        JSON.stringify({
          from: new Date(at(0)).toISOString(),
          to: new Date(at(10)).toISOString(),
          items: [
            { at: new Date(at(1)).toISOString(), name: "alert.case-processing.queue-age" },
            ...quiet(0, 10).map((i) => ({ ...i, at: new Date(i.at).toISOString() })),
          ],
        }),
      );
      const answer = JSON.parse(await checkProcessingAlertsCommand(["--stream", file])) as {
        id: string;
        episodes: { firedAt: string; clearedAt?: string }[];
      }[];
      expect(answer.find((a) => a.id === "a")!.episodes).toEqual([
        { firedAt: new Date(at(1)).toISOString(), clearedAt: new Date(at(6)).toISOString() },
      ]);
      expect(answer.filter((a) => a.episodes.length > 0).map((a) => a.id)).toEqual(["a"]);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});

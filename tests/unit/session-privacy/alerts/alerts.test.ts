// Step 46: session-privacy's alert definitions (Step 45; monitoring-design.md, Alerts; cicd-pipeline
// stage 6; Infrastructure Design R-10; NFR18.2, NFR18.3). Synthetic event streams, and the lines the
// real sweep writes, go through the shared evaluator (`scripts/lib/check-alerts.ts`) against the
// committed `monitoring/alerts/session-privacy.yml`. Each rule fires on its breach and stays quiet
// just below it. Streams carry closed-list fields and counts only.
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fail } from "@/contracts/server/errors/result";
import { ALERT_EVENTS, LOG_EVENTS } from "@/contracts/server/log/events";
import {
  checkSessionAlertsCommand,
  evaluate,
  loadSessionDefinitions,
  parseSessionDefinitions,
  type AlertDefinition,
  type StreamItem,
} from "@/scripts/session-privacy/check-alerts";
import { AlertDefinition as AnyRule } from "@/scripts/lib/check-alerts";
import { harness, settle } from "../service/harness";

const T0 = Date.parse("2026-12-28T00:00:00.000Z");
const MIN = 60_000;
const SEC = 1_000;
const at = (minutes: number) => T0 + minutes * MIN;

let rules: AlertDefinition[];
beforeAll(async () => {
  rules = await loadSessionDefinitions();
});

/** A healthy sweep: one run a minute with its gauges, from minute `from` to `to`. */
function quiet(from = 0, to = 120, skip: (minute: number) => boolean = () => false): StreamItem[] {
  const items: StreamItem[] = [];
  for (let m = from; m < to; m += 1) {
    if (skip(m)) continue;
    const t = at(m) + 5 * SEC;
    items.push({ at: t, name: "session.sweep", fields: { processed: 0, durationMs: 40 } });
    items.push({ at: t, name: "session-privacy.ending", fields: { count: 0, durationMs: 0 } });
    items.push({ at: t, name: "session-privacy.expired-rows", fields: { count: 0, failed: 0 } });
  }
  return items;
}

/** One `session-privacy.calls` line per minute from `from`, each with `count` calls and `failed`. */
function calls(from: number, minutes: number, count: number, failed: (m: number) => number) {
  return Array.from({ length: minutes }, (_, m) => ({
    at: at(from + m) + 6 * SEC,
    name: "session-privacy.calls",
    fields: { count, failed: failed(m) },
  }));
}

/** The ids that fire at any time over the stream. */
function fired(stream: StreamItem[], to = 120): string[] {
  return evaluate(rules, stream, at(0), at(to))
    .filter((e) => e.episodes.length > 0)
    .map((e) => e.id);
}

describe("the definitions file", () => {
  it("names (a) to (l), each paging the builder", () => {
    expect(rules.map((r) => r.id)).toEqual("abcdefghijkl".split(""));
    for (const rule of rules) {
      expect(rule.severity).toBe("page");
      expect(rule.route).toBe("builder");
    }
  });

  it("reads only known log and alert events, and covers every alert the unit raises", () => {
    const known = new Set<string>([...Object.keys(LOG_EVENTS), ...ALERT_EVENTS]);
    for (const c of rules.flatMap((r) => r.conditions)) {
      expect(known.has(c.source)).toBe(true);
      if (c.kind === "sum-ratio") expect(known.has(c.of)).toBe(true);
    }
    const raised = ALERT_EVENTS.filter((a) => a.startsWith("alert.session-privacy."));
    const covered = rules.filter((r) => r.conditions.every((c) => c.kind === "event"));
    expect(raised.every((a) => covered.some((r) => r.alerts.includes(a)))).toBe(true);
    for (const a of [
      "alert.owner-delete-failed",
      "alert.job-cancel-failed",
      "alert.consented-record-dropped",
    ]) {
      expect(covered.some((r) => r.alerts.includes(a))).toBe(true);
    }
  });

  it("refuses a file off the shape", () => {
    const base = { schemaVersion: 1, unit: "session-privacy", notice: "x" };
    expect(() => parseSessionDefinitions(JSON.stringify({ ...base, rules: [] }))).toThrow(
      "do not match",
    );
    expect(() =>
      parseSessionDefinitions(JSON.stringify({ ...base, rules: [{ ...rules[0], id: "m" }] })),
    ).toThrow("do not match");
    expect(() =>
      parseSessionDefinitions(JSON.stringify({ ...base, rules: [rules[0], rules[0]] })),
    ).toThrow("repeat an id");
  });

  it("stays quiet on a healthy sweep with calls and no failures", () => {
    expect(fired([...quiet(), ...calls(0, 120, 50, () => 0)])).toEqual([]);
  });
});

describe("(a) sweep not running", () => {
  it("fires when no session.sweep arrives for 3 minutes", () => {
    const gap = quiet(0, 120, (m) => m >= 30 && m < 33);
    expect(fired(gap)).toEqual(["a"]);
  });

  it("stays quiet with a gap just under 3 minutes", () => {
    const items = quiet(0, 120, (m) => m === 31 || m === 32);
    // The run of minute 33 is a little early: 2 minutes 59 seconds after the one of minute 30.
    const shifted = items.map((i) => (i.at === at(33) + 5 * SEC ? { ...i, at: i.at - SEC } : i));
    expect(fired(shifted)).toEqual([]);
  });
});

describe("(b) first attempt late", () => {
  const withEnding = (durationMs: number) =>
    quiet().map((i) =>
      i.name === "session-privacy.ending" && i.at === at(40) + 5 * SEC
        ? { ...i, fields: { count: 1, durationMs } }
        : i,
    );

  it("fires on an ending gauge over 120,000 ms", () => {
    expect(fired(withEnding(120_001))).toEqual(["b"]);
  });

  it("stays quiet at 120,000 ms, and clears with the next run's gauge", () => {
    expect(fired(withEnding(120_000))).toEqual([]);
    const episodes = evaluate(rules, withEnding(150_000), at(0), at(120)).find(
      (e) => e.id === "b",
    )!.episodes;
    expect(episodes).toEqual([{ firedAt: at(40) + 5 * SEC, clearedAt: at(41) + 5 * SEC }]);
  });
});

describe("(c) and (d) session call failures", () => {
  it("(c) fires on more than 1% failed over 60 minutes with at least 200 calls", () => {
    // 240 calls in 60 minutes, 3 failed (1.25%), spread so no 10-minute window holds 10 failures.
    const stream = [...quiet(), ...calls(0, 60, 4, (m) => (m % 20 === 0 ? 1 : 0))];
    expect(fired(stream)).toEqual(["c"]);
  });

  it("(c) stays quiet at 1% or less, and below 200 calls", () => {
    const atOnePercent = [...quiet(), ...calls(0, 50, 4, (m) => (m % 25 === 0 ? 1 : 0))]; // 2 of 200
    expect(fired(atOnePercent)).toEqual([]);
    const few = [...quiet(), ...calls(0, 33, 6, (m) => (m % 15 === 0 ? 1 : 0))]; // 3 of 198
    expect(fired(few)).toEqual([]);
  });

  it("(d) fires on 10 failures in 10 minutes below 200 calls, and stays quiet at 9", () => {
    const ten = [...quiet(), ...calls(20, 10, 5, () => 1)];
    expect(fired(ten)).toEqual(["d"]);
    const nine = [...quiet(), ...calls(20, 9, 5, () => 1)];
    expect(fired(nine)).toEqual([]);
  });
});

describe("(e) expired-row removal failing (R-10)", () => {
  const failingRuns = (n: number) => {
    let seen = 0;
    return quiet().map((i) => {
      if (i.name !== "session-privacy.expired-rows" || i.at < at(50)) return i;
      seen += 1;
      return seen <= n ? { ...i, fields: { count: 0, failed: 1 } } : i;
    });
  };

  it("fires on failed above 0 in 5 consecutive runs, inside NFR7.3's 5 minutes", () => {
    const episodes = evaluate(rules, failingRuns(5), at(0), at(120)).find(
      (e) => e.id === "e",
    )!.episodes;
    expect(episodes).toHaveLength(1);
    expect(episodes[0]!.firedAt - (at(50) + 5 * SEC)).toBeLessThanOrEqual(5 * MIN);
  });

  it("stays quiet after 4 failing runs followed by a clean one", () => {
    expect(fired(failingRuns(4))).toEqual([]);
  });

  it("fires on the lines the real sweep writes when an owner's remove_expired() keeps failing", async () => {
    const h = harness({
      removers: [
        {
          schema: "session_feedback_insights",
          removeExpired: async () => fail("STORE_UNAVAILABLE", "synthetic"),
        },
      ],
    });
    try {
      for (let run = 0; run < 5; run += 1) {
        await settle(h, h.unit.service.idleSweep.run(), 70 * SEC);
        h.jump(MIN);
      }
      const stream: StreamItem[] = h.logs.lines().map((line) => ({
        at: Date.parse(String(line.time)),
        name: String(line.event),
        fields: Object.fromEntries(
          Object.entries(line).filter(
            ([, v]) => typeof v === "number" || typeof v === "string" || typeof v === "boolean",
          ),
        ) as Record<string, string | number | boolean>,
      }));
      const from = stream[0]!.at;
      const ids = evaluate(rules, stream, from, from + 6 * MIN)
        .filter((e) => e.episodes.length > 0)
        .map((e) => e.id);
      expect(ids).toContain("e");
      expect(ids).not.toContain("a");
    } finally {
      h.stop();
    }
  });
});

describe("(f) to (l) the alerts the unit raises", () => {
  it.each([
    ["f", "alert.session-privacy.deletion-pending"],
    ["g", "alert.session-privacy.ending-stuck"],
    ["h", "alert.session-privacy.preparation-unknown"],
    ["i", "alert.session-privacy.start-surge"],
    ["j", "alert.owner-delete-failed"],
    ["k", "alert.job-cancel-failed"],
    ["l", "alert.consented-record-dropped"],
  ])("(%s) fires on %s and on nothing else", (id, name) => {
    const stream = [...quiet(), { at: at(30), name, fields: { count: 1 } }];
    expect(fired(stream)).toEqual([id]);
  });
});

describe("the evaluator's sum-ratio ofField (Step 45)", () => {
  const rule = (ofField?: string) =>
    AnyRule.parse({
      id: "x",
      alerts: ["x"],
      description: "x",
      severity: "page",
      route: "builder",
      raisedBy: "test",
      windowMinutes: 60,
      conditions: [
        {
          kind: "sum-ratio",
          source: "g",
          of: "g",
          field: "failed",
          ...(ofField ? { ofField } : {}),
          above: 0.01,
          minTotal: 10,
        },
      ],
    });
  const stream: StreamItem[] = [{ at: at(1), name: "g", fields: { failed: 1, count: 20 } }];

  it("reads the of sum from ofField when given", () => {
    expect(evaluate([rule("count")], stream, at(0), at(2))[0]!.episodes).toHaveLength(1);
  });

  it("reads field for both sums when absent, as before", () => {
    // failed / failed = 1 but the of sum (1) is below minTotal: quiet, as the earlier form answers.
    expect(evaluate([rule()], stream, at(0), at(2))[0]!.episodes).toHaveLength(0);
  });
});

describe("the command", () => {
  it("checks the committed file, and prints fire and clear times for a stream file", async () => {
    expect(await checkSessionAlertsCommand([])).toBe(
      "session-privacy alert definitions valid: a, b, c, d, e, f, g, h, i, j, k, l",
    );
    const dir = await mkdtemp(path.join(tmpdir(), "sp-alerts-"));
    try {
      const file = path.join(dir, "stream.json");
      await writeFile(
        file,
        JSON.stringify({
          from: new Date(at(0)).toISOString(),
          to: new Date(at(10)).toISOString(),
          items: [
            {
              at: new Date(at(2)).toISOString(),
              name: "alert.session-privacy.start-surge",
              fields: { count: 301 },
            },
          ],
        }),
      );
      const answer = JSON.parse(await checkSessionAlertsCommand(["--stream", file])) as {
        id: string;
        episodes: unknown[];
      }[];
      expect(answer.find((e) => e.id === "i")!.episodes).toEqual([
        { firedAt: new Date(at(2)).toISOString() },
      ]);
      expect(answer.find((e) => e.id === "a")!.episodes).toHaveLength(1);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});

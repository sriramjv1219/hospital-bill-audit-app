// Alert tests for document-intake (code-generation Steps 60 and 61; infrastructure-design
// monitoring-design.md, Alerts (a) to (l); NFR18.1 to NFR18.3). Synthetic event streams, and for (a)
// the lines the real clean-up job logs, go through the shared evaluator
// (`scripts/lib/check-alerts.ts`) against the committed `monitoring/alerts/document-intake.yml`.
// Streams carry closed-list fields and counts only.
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { ALERT_EVENTS, LOG_EVENTS } from "@/contracts/server/log/events";
import {
  checkIntakeAlertsCommand,
  evaluate,
  loadIntakeDefinitions,
  parseIntakeDefinitions,
  type AlertDefinition,
  type StreamItem,
} from "@/scripts/document-intake/check-alerts";
import { BYTE_CAP_MS } from "@/units/document-intake/jobs/sweep";
import { captureLogs } from "../../contracts/harness/logCapture";
import { okRun, setUp, syntheticFile } from "../uploads/harness";

const T0 = Date.parse("2026-12-21T00:00:00.000Z");
const MIN = 60_000;
const at = (minutes: number) => T0 + minutes * MIN;

let rules: AlertDefinition[];
beforeAll(async () => {
  rules = await loadIntakeDefinitions();
});

/** The ids that fire at any time over the stream. */
function fired(stream: StreamItem[], from = 0, to = 120): string[] {
  return evaluate(rules, stream, at(from), at(to))
    .filter((e) => e.episodes.length > 0)
    .map((e) => e.id);
}

/** Probe results every 5 minutes, all ok, and sweep runs every 5 minutes: a quiet stream. */
function quiet(from: number, to: number): StreamItem[] {
  const items: StreamItem[] = [];
  for (let m = from; m < to; m += 5) {
    items.push({ at: at(m), name: "document-intake.probe", fields: { intakeOutcome: "ok" } });
    items.push({
      at: at(m),
      name: "scheduled-job.ran",
      fields: { step: "document-intake-sweep", count: 0 },
    });
  }
  return items;
}

/** `total` calls in the minute after `minute`, the first `failed` of them with `outcome`. */
function calls(
  minute: number,
  total: number,
  failed: number,
  outcome = "unavailable",
  probe = "no",
): StreamItem[] {
  return Array.from({ length: total }, (_, i) => ({
    at: at(minute) + i * 100,
    name: "document-intake.call",
    fields: {
      intakeOperation: "listFiles",
      intakeOutcome: i < failed ? outcome : "ok",
      intakeProbe: probe,
    },
  }));
}

function renders(minute: number, total: number, failed: number): StreamItem[] {
  return Array.from({ length: total }, (_, i) => ({
    at: at(minute) + i * 100,
    name: "document-intake.render",
    fields: { rendererMode: "intake-cut", rendererOutcome: i < failed ? "damaged" : "ok" },
  }));
}

describe("the definitions file", () => {
  it("names (a) to (l), each paging the builder, in the JSON-compatible YAML shape", () => {
    expect(rules.map((r) => r.id)).toEqual("abcdefghijkl".split(""));
    for (const rule of rules) {
      expect(rule.severity).toBe("page");
      expect(rule.route).toBe("builder");
    }
  });

  it("reads only known log and alert events", () => {
    const known = new Set<string>([...Object.keys(LOG_EVENTS), ...ALERT_EVENTS]);
    for (const c of rules.flatMap((r) => r.conditions)) {
      expect(known.has(c.source)).toBe(true);
      if ("clearOn" in c && c.clearOn) expect(known.has(c.clearOn)).toBe(true);
    }
  });

  it("refuses another unit's file, an id past (l) and a repeated id", () => {
    const base = { schemaVersion: 1, notice: "n", rules };
    expect(
      parseIntakeDefinitions(JSON.stringify({ ...base, unit: "document-intake" })),
    ).toHaveLength(12);
    expect(() =>
      parseIntakeDefinitions(JSON.stringify({ ...base, unit: "test-set-quality" })),
    ).toThrow("do not match their shape");
    expect(() =>
      parseIntakeDefinitions(
        JSON.stringify({ ...base, unit: "document-intake", rules: [{ ...rules[0], id: "m" }] }),
      ),
    ).toThrow("do not match their shape");
    expect(() =>
      parseIntakeDefinitions(
        JSON.stringify({ ...base, unit: "document-intake", rules: [rules[0], rules[0]] }),
      ),
    ).toThrow("repeat an id");
  });

  it("raises nothing over a quiet stream", () => {
    expect(fired(quiet(0, 125))).toEqual([]);
  });
});

describe("(a) to (d): bytes, the sweep and the beta", () => {
  it("raises (a) from the real sweep's lines for a file one second past the cap", async () => {
    const logs = captureLogs();
    try {
      const h = setUp();
      await h.stage();
      h.state.script = okRun(1);
      const fileId = await h.upload(syntheticFile("pdf", 4_000));
      expect((await h.complete(fileId)).ok).toBe(true);
      h.clock.time += BYTE_CAP_MS + 1_000;
      expect((await h.unit.sweep.run()).ok).toBe(true);
      const stream: StreamItem[] = logs
        .lines()
        .filter((l) => typeof l.event === "string")
        .map((l) => ({ at: at(10), name: String(l.event), fields: l as never }));
      expect(fired([...quiet(0, 30), ...stream], 0, 30)).toEqual(["a"]);
    } finally {
      logs.stop();
    }
  });

  it("raises nothing for a file deleted at the cap, and clears (a) on a run that finds none", () => {
    const gauges = (m: number, n: number): StreamItem => ({
      at: at(m),
      name: "document-intake.gauges",
      fields: { filesPastCap: n, bytesHeld: 0, oldestByteAgeS: 0 },
    });
    expect(fired([...quiet(0, 30), gauges(5, 0)], 0, 30)).toEqual([]);
    const [a] = evaluate(rules, [...quiet(0, 30), gauges(5, 1), gauges(10, 0)], at(0), at(30));
    expect(a.episodes).toEqual([{ firedAt: at(5), clearedAt: at(10) }]);
  });

  it("raises (b) on a failed sweep run and clears it on the next good one", () => {
    const stream = [
      ...quiet(0, 60),
      { at: at(12), name: "alert.scheduled-job-failed", fields: { step: "document-intake-sweep" } },
    ];
    const b = evaluate(rules, stream, at(0), at(60)).find((e) => e.id === "b")!;
    expect(b.episodes).toEqual([{ firedAt: at(12), clearedAt: at(15) }]);
  });

  it("raises (c) after 15 minutes with no sweep run, and not for another job's runs", () => {
    const probes = quiet(0, 60).filter((i) => i.name === "document-intake.probe");
    const other = Array.from({ length: 12 }, (_, i) => ({
      at: at(i * 5),
      name: "scheduled-job.ran",
      fields: { step: "test-set-render" },
    }));
    expect(fired([...probes, ...other], 0, 60)).toEqual(["c"]);
  });

  it("raises (d) on a failed beta hand-over", () => {
    const stream = [
      ...quiet(0, 60),
      { at: at(20), name: "alert.beta-handover-failed", fields: { step: "beta-handover" } },
    ];
    expect(fired(stream, 0, 60)).toEqual(["d"]);
  });

  it("leaves (e) to session-privacy, never evaluating it here", () => {
    const e = evaluate(rules, quiet(0, 30), at(0), at(30)).find((r) => r.id === "e")!;
    expect(e.evaluated).toBe(false);
  });
});

describe("(f) and (g): the renderer and the area", () => {
  it("raises nothing from (f) for 9 renderer calls all failing", () => {
    expect(fired([...quiet(0, 30), ...renders(10, 9, 9)], 0, 30)).toEqual([]);
  });

  it("raises (f) for 10 calls with 3 failing, and not with 2", () => {
    expect(fired([...quiet(0, 30), ...renders(10, 10, 3)], 0, 30)).toEqual(["f"]);
    expect(fired([...quiet(0, 30), ...renders(10, 10, 2)], 0, 30)).toEqual([]);
  });

  it("counts wrong-password as a good renderer outcome", () => {
    const wrong = renders(10, 10, 0).map((r, i) =>
      i < 5 ? { ...r, fields: { ...r.fields, rendererOutcome: "wrong-password" } } : r,
    );
    expect(fired([...quiet(0, 30), ...wrong], 0, 30)).toEqual([]);
  });

  it("raises (g) at 80% of the quota, not below", () => {
    const g = (held: number): StreamItem => ({
      at: at(10),
      name: "document-intake.gauges",
      fields: { filesPastCap: 0, bytesHeld: held, quotaBytes: 1000, oldestByteAgeS: 0 },
    });
    expect(fired([...quiet(0, 30), g(800)], 0, 30)).toEqual(["g"]);
    expect(fired([...quiet(0, 30), g(799)], 0, 30)).toEqual([]);
  });
});

describe("(h) to (j): the error rate (R-17)", () => {
  it("raises (j) and not (i) for 49 calls with 5 failures", () => {
    expect(fired([...quiet(0, 30), ...calls(10, 49, 5)], 0, 30)).toEqual(["j"]);
  });

  it("raises (i) for 50 calls with 2 failures, and nothing for 50 with 1", () => {
    expect(fired([...quiet(0, 30), ...calls(10, 50, 2)], 0, 30)).toEqual(["i"]);
    expect(fired([...quiet(0, 30), ...calls(10, 50, 1)], 0, 30)).toEqual([]);
  });

  it("counts busy answers as failures", () => {
    expect(fired([...quiet(0, 30), ...calls(10, 49, 5, "busy")], 0, 30)).toEqual(["j"]);
    expect(fired([...quiet(0, 30), ...calls(10, 49, 5, "refused")], 0, 30)).toEqual([]);
  });

  it("raises (h) for 200 calls in an hour with 2 failures, and not (i) when spread out", () => {
    const spread = Array.from({ length: 4 }, (_, k) =>
      calls(k * 15, 50, k === 0 ? 1 : k === 2 ? 1 : 0),
    ).flat();
    expect(fired([...quiet(0, 70), ...spread], 0, 70)).toEqual(["h"]);
  });

  it("leaves probe calls out of the error rate", () => {
    expect(fired([...quiet(0, 30), ...calls(10, 49, 5, "unavailable", "yes")], 0, 30)).toEqual([]);
  });
});

describe("(k) and (l): the probe", () => {
  it("raises (k) for two failed probe runs in a row", () => {
    const stream = quiet(0, 30).map((i) =>
      i.name === "document-intake.probe" && (i.at === at(10) || i.at === at(15))
        ? { ...i, fields: { intakeOutcome: "failed" } }
        : i,
    );
    expect(fired(stream, 0, 30)).toEqual(["k"]);
  });

  it("raises (l) and not (k) when the probe stops", () => {
    const stream = quiet(0, 60).filter((i) => i.name !== "document-intake.probe" || i.at < at(20));
    expect(fired(stream, 0, 60)).toEqual(["l"]);
  });
});

describe("the check-alerts command", () => {
  let dir: string;
  beforeEach(async () => {
    dir = await mkdtemp(path.join(tmpdir(), "intake-alerts-"));
  });
  afterEach(async () => rm(dir, { recursive: true, force: true }));

  it("answers fire and clear times as ISO instants for a stream file", async () => {
    const file = path.join(dir, "stream.json");
    const iso = (m: number) => new Date(at(m)).toISOString();
    const items = quiet(0, 30)
      .filter((i) => i.name !== "document-intake.probe" || i.at < at(10))
      .map((i) => ({ at: new Date(i.at).toISOString(), name: i.name, fields: i.fields }));
    await writeFile(file, JSON.stringify({ from: iso(0), to: iso(29), items }));
    const answer = JSON.parse(await checkIntakeAlertsCommand(["--stream", file])) as Array<{
      id: string;
      episodes: Array<{ firedAt: string }>;
    }>;
    expect(answer.filter((a) => a.episodes.length > 0).map((a) => a.id)).toEqual(["l"]);
    expect(answer.find((a) => a.id === "l")!.episodes[0].firedAt).toBe(iso(20));
  });

  it("refuses a missing --stream", async () => {
    await expect(checkIntakeAlertsCommand([])).rejects.toThrow("usage");
  });
});

// findings-report timing and load tests (plan Step 26; NFR1.1, NFR1.2, NFR2.1, NFR11.1, NFR11.3,
// NFR14.1, NFR18.2, NFR18.3) against the in-memory store with a configured delay per call and
// made-up bills from the line generator. `FINDINGS_REPORT_PERF=short|full` picks the form. Results
// go to `perf-results/findings-report.json`, compared with the targets and recorded. Only these
// fail a run: the 2,000-line build p90 above 5 s (NFR1.1), a 20,000-line build above the 60-second
// step limit (founder decision; its 30 s target is recorded, not enforced, on CI runners), the read
// targets (NFR1.2, NFR2.1), the 300 KB payload at 2,000 lines (NFR11.1), the wording check budget
// (NFR11.3), and an alert that does not fire and clear. Synthetic data only.
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { gzipSync } from "node:zlib";
import type { Result } from "@/contracts/types/errors";
import type { SessionId } from "@/contracts/types/ids";
import type { FindingsReport } from "@/contracts/types/interfaces/units";
import type { LetterType } from "@/contracts/types/shapes";
import { ok } from "@/contracts/server/errors/result";
import { setLogDestination } from "@/contracts/server/log/logger";
import {
  createFindingsReport,
  InMemoryReportStore,
  registerFindingsReportLabels,
} from "@/units/findings-report";
import { checkWording } from "@/units/findings-report/checkWording";
import {
  firingAlerts,
  loadAlertRules,
  percentile,
  weeklySummary,
  type MetricEvent,
} from "@/units/findings-report/telemetry/alertEvaluator";
import { crn, sid } from "@/tests/fixtures/synthetic/findings-report/builders";
import { largeBill } from "@/tests/fixtures/synthetic/findings-report/lineGenerator";
import {
  ALL_TIMELINES,
  s21FirstLook,
  type Scenario,
} from "@/tests/fixtures/synthetic/findings-report/scenarios";

const FORM = process.env.FINDINGS_REPORT_PERF === "full" ? "full" : "short";
/** The store's delay per call, standing in for a network round trip. */
const STORE_DELAY_MS = Number(process.env.FINDINGS_REPORT_STORE_DELAY_MS ?? "2");
/** The target phone runs scripts about this many times slower than a CI runner (NFR11.3). */
const PHONE_SLOWDOWN = Number(process.env.FINDINGS_REPORT_PHONE_SLOWDOWN ?? "6");
const RESULTS = path.resolve(__dirname, "../../../perf-results/findings-report.json");

const PLAN = {
  short: { builds2k: 10, builds20k: 1, loadMinutes: 10, compression: 60 },
  full: { builds2k: 30, builds20k: 3, loadMinutes: 60, compression: 60 },
}[FORM];

const TARGETS = {
  build2kP90Ms: 5000,
  build20kP90Ms: 30_000,
  build20kStepLimitMs: 60_000,
  readP95Ms: 500,
  firstLookP95Ms: 200,
  payload2kGzipBytes: 300 * 1024,
  checkWordingMs: 50,
};

const results: Record<string, unknown> = {
  form: FORM,
  storeDelayMs: STORE_DELAY_MS,
  phoneSlowdown: PHONE_SLOWDOWN,
  targets: TARGETS,
  startedAt: new Date().toISOString(),
};

/** Every metric event the unit logs during the run, as the collector would see it. */
const events: MetricEvent[] = [];

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
const ms = (start: bigint) => Number(process.hrtime.bigint() - start) / 1e6;

/** A delayed store that also counts the bytes of what a build stores. */
function delayedStore() {
  const store = new InMemoryReportStore({ yield: () => sleep(STORE_DELAY_MS) });
  let storedBytes = 0;
  const counting = new Proxy(store, {
    get(target, prop, receiver) {
      const value = Reflect.get(target, prop, receiver);
      if (typeof value !== "function") return value;
      return (...args: unknown[]) => {
        if (prop === "writeChunk" || prop === "writeHeader")
          storedBytes += Buffer.byteLength(JSON.stringify(args.at(-1)));
        return value.apply(target, args);
      };
    },
  });
  return { store: counting, storedBytes: () => storedBytes, reset: () => void (storedBytes = 0) };
}

function unit(store: InMemoryReportStore) {
  return createFindingsReport({
    store,
    rulesAccess: {
      grievanceTimelines: async (): Promise<Result<readonly { step: string; days: number }[]>> =>
        ok(ALL_TIMELINES),
    },
  });
}

let runs = 0;
async function publish(fr: FindingsReport, s: Scenario, sessionId: SessionId) {
  runs += 1;
  const checkRunId = crn(`perf-${runs}`);
  const built = await fr.buildFindings({
    sessionId,
    run: { checkRunId, purpose: s.purpose, ruleLibraryVersion: s.snapshot.ruleLibraryVersion },
    outcomes: s.outcomes,
    snapshot: s.snapshot,
    billDetails: s.details,
  });
  if (!built.ok) throw new Error(`buildFindings refused: ${built.error.code}`);
  const report = await fr.buildReport({
    sessionId,
    checkRunId,
    revision: built.value.revision,
    snapshot: s.snapshot,
  });
  if (!report.ok) throw new Error(`buildReport refused: ${report.error.code}`);
}

/** Times W1 and W2 together for one bill, as one build. */
async function timedBuild(fr: FindingsReport, s: Scenario, sessionId: SessionId) {
  const start = process.hrtime.bigint();
  await publish(fr, s, sessionId);
  return ms(start);
}

beforeAll(() => {
  registerFindingsReportLabels();
  setLogDestination({
    write: (line: string) => {
      const parsed = JSON.parse(line) as Record<string, unknown>;
      events.push({ ...(parsed as object), event: String(parsed.event), at: Date.now() });
    },
  });
});

afterAll(() => {
  setLogDestination(undefined);
  results.finishedAt = new Date().toISOString();
  results.weeklySummary = weeklySummary(events, Date.now());
  mkdirSync(path.dirname(RESULTS), { recursive: true });
  writeFileSync(RESULTS, `${JSON.stringify(results, null, 2)}\n`);
});

describe(`findings-report performance (${FORM} form)`, () => {
  it("builds findings and the report for 2,000 lines within 5 s at p90 (NFR1.1)", async () => {
    const { store, storedBytes, reset } = delayedStore();
    const fr = unit(store);
    const bill = largeBill({ lineCount: 2000 });
    const times: number[] = [];
    for (let i = 0; i < PLAN.builds2k; i += 1) {
      reset();
      times.push(await timedBuild(fr, bill, sid(`perf-2k-${i}`)));
    }
    const p90 = percentile(times, 90)!;
    results.build2k = {
      runs: times.length,
      p90Ms: p90,
      maxMs: Math.max(...times),
      storedBytes: storedBytes(),
    };
    expect(p90).toBeLessThanOrEqual(TARGETS.build2kP90Ms);
  });

  it("builds 20,000 lines, recording the time and stored size (fails only above the 60 s step limit)", async () => {
    const { store, storedBytes, reset } = delayedStore();
    const fr = unit(store);
    const bill = largeBill({ lineCount: 20_000 });
    const times: number[] = [];
    for (let i = 0; i < PLAN.builds20k; i += 1) {
      reset();
      times.push(await timedBuild(fr, bill, sid(`perf-20k-${i}`)));
    }
    const p90 = percentile(times, 90)!;
    results.build20k = {
      runs: times.length,
      p90Ms: p90,
      maxMs: Math.max(...times),
      storedBytes: storedBytes(),
      meetsTarget: p90 <= TARGETS.build20kP90Ms,
    };
    expect(Math.max(...times)).toBeLessThanOrEqual(TARGETS.build20kStepLimitMs);
  });

  it("records the gzipped report payload up to 20,000 lines; 2,000 lines stays within 300 KB (NFR11.1)", async () => {
    const sizes: Record<string, { rawBytes: number; gzipBytes: number }> = {};
    for (const lineCount of [2000, 5000, 20_000]) {
      const fr = unit(new InMemoryReportStore());
      const sessionId = sid(`perf-size-${lineCount}`);
      await publish(fr, largeBill({ lineCount }), sessionId);
      const content = await fr.reportContent({
        sessionId,
        audience: { patientDeceased: false },
        includeDisputePack: false,
      });
      if (!content.ok) throw new Error(`reportContent refused: ${content.error.code}`);
      const body = JSON.stringify(content.value);
      sizes[String(lineCount)] = {
        rawBytes: Buffer.byteLength(body),
        gzipBytes: gzipSync(body, { level: 6 }).byteLength,
      };
    }
    results.payloadSizes = sizes;
    expect(sizes["2000"].gzipBytes).toBeLessThanOrEqual(TARGETS.payload2kGzipBytes);
  });

  it("serves reads under the busy-hour rate, compressed in time (NFR14.1, NFR2.1, NFR1.2)", async () => {
    // About 170 builds and 1,100 reads an hour (NFR14.1), over the form's minutes.
    const builds = Math.round((170 * PLAN.loadMinutes) / 60);
    const reads = Math.round((1100 * PLAN.loadMinutes) / 60);
    const spanMs = (PLAN.loadMinutes * 60_000) / PLAN.compression;
    const { store } = delayedStore();
    const fr = unit(store);
    const sessions: SessionId[] = [];
    const letterTypes: LetterType[] = ["billing-query-list", "revised-bill-or-refund"];
    const readTimes: number[] = [];
    const firstLookTimes: number[] = [];
    const buildTimes: number[] = [];

    const work: Promise<void>[] = [];
    for (let i = 0; i < builds; i += 1) {
      const sessionId = sid(`perf-load-${i}`);
      work.push(
        sleep((i / builds) * spanMs).then(async () => {
          await publish(fr, s21FirstLook(), sessionId);
          buildTimes.push(await timedBuild(fr, largeBill({ lineCount: 300 }), sessionId));
          sessions.push(sessionId);
        }),
      );
    }
    for (let i = 0; i < reads; i += 1) {
      work.push(
        sleep(spanMs * 0.1 + (i / reads) * spanMs * 0.9).then(async () => {
          const sessionId = sessions[i % Math.max(sessions.length, 1)];
          if (!sessionId) return;
          const start = process.hrtime.bigint();
          if (i % 5 === 0) {
            const look = await fr.firstLook(sessionId);
            if (!look.ok) throw new Error(`firstLook refused: ${look.error.code}`);
            firstLookTimes.push(ms(start));
          } else if (i % 5 === 1) {
            const letter = await fr.generateLetter({ sessionId, letterType: letterTypes[i % 2] });
            if (!letter.ok) throw new Error(`generateLetter refused: ${letter.error.code}`);
            readTimes.push(ms(start));
          } else {
            const content = await fr.reportContent({
              sessionId,
              audience: { patientDeceased: false },
              includeDisputePack: false,
            });
            if (!content.ok) throw new Error(`reportContent refused: ${content.error.code}`);
            readTimes.push(ms(start));
          }
        }),
      );
    }
    await Promise.all(work);
    const readP95 = percentile(readTimes, 95)!;
    const firstLookP95 = percentile(firstLookTimes, 95)!;
    results.load = {
      minutes: PLAN.loadMinutes,
      compression: PLAN.compression,
      builds,
      reads: readTimes.length + firstLookTimes.length,
      buildP90Ms: percentile(buildTimes, 90),
      readP95Ms: readP95,
      firstLookP95Ms: firstLookP95,
    };
    expect(readTimes.length + firstLookTimes.length).toBeGreaterThan(reads * 0.8);
    expect(readP95).toBeLessThanOrEqual(TARGETS.readP95Ms);
    expect(firstLookP95).toBeLessThanOrEqual(TARGETS.firstLookP95Ms);
  });

  it("checks 5,000 characters of a letter within 50 ms on the target phone profile (NFR11.3)", () => {
    const sentence = "Please check whether this charge was billed more than once and correct it. ";
    const text = sentence.repeat(Math.ceil(5000 / sentence.length)).slice(0, 5000);
    for (let i = 0; i < 5; i += 1) checkWording(text); // warm up
    const times = Array.from({ length: 50 }, () => {
      const start = process.hrtime.bigint();
      checkWording(text);
      return ms(start) * PHONE_SLOWDOWN;
    });
    const p95 = percentile(times, 95)!;
    results.checkWording = { characters: text.length, phoneP95Ms: p95 };
    expect(p95).toBeLessThanOrEqual(TARGETS.checkWordingMs);
  });

  it("alert injection: each alert fires on its events and clears afterwards (NFR18.2, NFR18.3)", () => {
    const loaded = loadAlertRules();
    if (!loaded.ok) throw new Error("alert rules invalid");
    const rules = loaded.value;
    const now = Date.now();
    const injected: Record<string, MetricEvent[]> = {
      "content-gap": [
        { event: "finding-withheld", at: now - 1000, checkId: "chk_dup-01" },
        { event: "timeline-missing", at: now - 1000, stepKey: "nppa" },
        { event: "letter-wording-failed", at: now - 1000, templateId: "letter-billing-query-list" },
      ],
      "builds-failing": [1, 2, 3].map((i) => ({
        event: "report-build-failed",
        at: now - i * 1000,
      })),
      "build-slow": Array.from({ length: 20 }, (_, i) => ({
        event: "report-build-completed",
        at: now - (i + 1) * 1000,
        durationMs: 4500,
        lineCount: 2000,
      })),
      "report-or-letter-slow": Array.from({ length: 100 }, (_, i) => ({
        event: i % 2 ? "report-content-served" : "letter-generated",
        at: now - (i + 1) * 1000,
        durationMs: 450,
      })),
      "first-look-slow": Array.from({ length: 100 }, (_, i) => ({
        event: "first-look-served",
        at: now - (i + 1) * 1000,
        durationMs: 170,
      })),
    };
    const outcome: Record<string, { fired: boolean; cleared: boolean }> = {};
    for (const [id, sample] of Object.entries(injected)) {
      const fired = firingAlerts(rules, sample, now).map((a) => a.id);
      const cleared = firingAlerts(rules, sample, now + 25 * 60 * 60_000).map((a) => a.id);
      outcome[id] = { fired: fired.includes(id), cleared: !cleared.includes(id) };
    }
    // The run's own events, at the measured speeds, fire nothing but content gaps it injected.
    const fromRun = firingAlerts(rules, events, Date.now()).map((a) => a.id);
    results.alerts = { injected: outcome, firingFromRun: fromRun };
    for (const id of Object.keys(injected))
      expect(outcome[id]).toEqual({ fired: true, cleared: true });
    expect(fromRun.filter((id) => id !== "content-gap")).toEqual([]);
  });
});

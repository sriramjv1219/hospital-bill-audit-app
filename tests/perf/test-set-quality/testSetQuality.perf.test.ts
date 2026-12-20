// test-set-quality timing and load tests (code-generation Step 57; NFR1.1 to NFR1.6, NFR2.1,
// NFR2.2, NFR14.1; performance-design section 9) against the throwaway PostgreSQL and the
// S3-compatible file area, with made-up bills only. The seed of 2,000 synthetic bills comes from
// `scripts/test-set-quality/make-fixtures.ts --seed 2000` (perf-results/test-set-quality-seed.json),
// or is made the same way in-process when that file is absent.
//
// `TEST_SET_PERF_FORM=short` (every merge that touches the unit): page open; one chunk; a page
// completion with a 25,000,000-byte synthetic PDF; a list at 2,000 bills; a 200 MB export with its
// parts; and a 10-minute hourly job beside the one-minute jobs on a fake clock.
// `TEST_SET_PERF_FORM=full` (on schedule) adds a 2 GiB export, the coverage report and the
// dashboard at 2,000 bills, and 5 staff at once at 10 times the pilot volume.
//
// Results go to `perf-results/test-set-quality.json`, each compared with its section 9 target. A
// miss is reported there and in the job log; it fails the run only when a test errors.
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { CHUNK_SIZE } from "@/contracts/server/schemas/operations";
import { ok } from "@/contracts/server/errors/result";
import { JobRunner } from "@/contracts/server/jobs/scheduledJobs";
import { setLogDestination } from "@/contracts/server/log/logger";
import type { ScheduledJob } from "@/contracts/types/interfaces/c6";
import type { ExportId, StaffId, TestBillId } from "@/contracts/types/ids";
import { billPageKey } from "@/units/test-set-quality/files/keys";
import { TEST_SET_JOB_NAMES } from "@/units/test-set-quality/jobs/jobRun";
import { PERF_SEED_FILE, perfSeed } from "@/scripts/test-set-quality/make-fixtures";
import { paddedPdf } from "@/scripts/test-set-quality/fixtures";
import { captureLogs } from "../../unit/contracts/harness/logCapture";
import { reconciledBill, SESSION_A } from "../../unit/test-set-quality/bolt26";
import type { Harness } from "../../unit/test-set-quality/harness";
import {
  ADMIN,
  OPS_A,
  OPS_B,
  inSetBill,
  registerConsented,
} from "../../unit/test-set-quality/scenario";
import { dbHarness, truncateAll, type DbHarness } from "../../db/test-set-quality/bolt25Db";
import { storeAs } from "../../db/test-set-quality/s3Harness";
import {
  createTsTestDatabase,
  describeDb,
  type TsTestDatabase,
} from "../../db/test-set-quality/tsDbHarness";

const FORM = process.env.TEST_SET_PERF_FORM === "full" ? "full" : "short";
const RESULTS = path.resolve(__dirname, "../../../perf-results/test-set-quality.json");
const MB = 1_000_000;
const PAGE_BYTES = 25 * MB;
const SILENT = { write: () => {} };

const PLAN = {
  short: { samples: 20, exportPages: 8, loadSeconds: 0, staff: 0 },
  full: { samples: 50, exportPages: 80, loadSeconds: 120, staff: 5 },
}[FORM];

/** The section 9 targets, in milliseconds. */
const TARGETS = {
  readP95: 1000,
  coverageP95: 2000,
  pageOpenP95: 1000,
  chunkP95: 2000,
  completePage25MbP95: 5000,
  exportReady2GiB: 15 * 60 * 1000,
  exportPartP95: 2000,
  dashboardP95: 5000,
  dashboardP99: 16_000,
  hourlyJob: 10 * 60 * 1000,
};

interface Measurement {
  readonly samples: number;
  readonly p50Ms: number;
  readonly p95Ms: number;
  readonly p99Ms: number;
  readonly maxMs: number;
  readonly targetMs?: number;
  readonly target?: string;
  readonly met?: boolean;
  readonly note?: string;
}

const measurements: Record<string, Measurement> = {};
const misses: string[] = [];

/** The nearest-rank percentile of the values. */
function pct(values: readonly number[], p: number): number {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.max(1, Math.ceil((p / 100) * sorted.length)) - 1] ?? 0;
}

/** Records the samples of one operation against a target on its p95 (or `on`). */
function record(
  name: string,
  values: readonly number[],
  target?: { ms: number; on?: "p95" | "p99" | "max"; note?: string },
): void {
  const round = (n: number) => Math.round(n * 10) / 10;
  const stats = {
    samples: values.length,
    p50Ms: round(pct(values, 50)),
    p95Ms: round(pct(values, 95)),
    p99Ms: round(pct(values, 99)),
    maxMs: round(Math.max(...values)),
  };
  const on = target?.on ?? "p95";
  const measured = on === "p95" ? stats.p95Ms : on === "p99" ? stats.p99Ms : stats.maxMs;
  const met = target ? measured <= target.ms : undefined;
  measurements[name] = {
    ...stats,
    ...(target ? { targetMs: target.ms, target: on, met } : {}),
    ...(target?.note ? { note: target.note } : {}),
  };
  if (met === false) misses.push(`${name}: ${on} ${measured} ms over ${target!.ms} ms`);
}

async function timed<T>(fn: () => Promise<T>): Promise<{ ms: number; value: T }> {
  const start = performance.now();
  const value = await fn();
  return { ms: performance.now() - start, value };
}

function expectOk<T>(r: { ok: true; value: T } | { ok: false; error: { code: string } }): T {
  if (!r.ok) throw new Error(`refused: ${r.error.code}`);
  return r.value;
}

/** The 2,000-bill seed: the committed writer's file when the job wrote it, else made in-process. */
function seed() {
  const file = path.resolve(__dirname, "../../..", PERF_SEED_FILE);
  return existsSync(file)
    ? (JSON.parse(readFileSync(file, "utf8")) as ReturnType<typeof perfSeed>)
    : perfSeed(2000);
}

describeDb(`test-set-quality performance (${FORM} form)`, () => {
  let db: TsTestDatabase;
  let h: DbHarness;
  const started = new Date().toISOString();

  beforeAll(async () => {
    // The unit's request lines are not needed here; the job test captures its own.
    setLogDestination(SILENT);
    db = await createTsTestDatabase();
  });
  beforeEach(async () => {
    await truncateAll(db);
    h = await dbHarness(db, { overrides: { exportFiles: storeAs("export") } });
    h.access.steppedUp.add(SESSION_A);
  });
  afterEach(async () => {
    await h.pg.close();
  });
  afterAll(async () => {
    setLogDestination(undefined);
    await db.drop();
    mkdirSync(path.dirname(RESULTS), { recursive: true });
    writeFileSync(
      RESULTS,
      `${JSON.stringify(
        {
          unit: "test-set-quality",
          form: FORM,
          startedAt: started,
          finishedAt: new Date().toISOString(),
          targets: TARGETS,
          measurements,
          misses,
          notice: "Synthetic bills only. A miss is reported, not failed (code-generation Step 57).",
        },
        null,
        2,
      )}\n`,
    );
    if (misses.length > 0) console.warn(`test-set-quality timing misses:\n${misses.join("\n")}`);
  });

  /** Registers the 2,000-bill seed in one all-or-nothing call. */
  async function seedSet(): Promise<number> {
    const { bills, notice } = seed();
    const { ms } = await timed(async () =>
      expectOk(
        await h.unit.registerSyntheticSet({
          staffId: OPS_A,
          manifest: { schemaVersion: 1, notice, testBillIds: bills.map((b) => b.testBillId) },
          bills,
        } as never),
      ),
    );
    record("seed: registerSyntheticSet 2,000 bills", [ms]);
    return bills.length;
  }

  it("a list at 2,000 bills: each 200-bill page within the read target", async () => {
    expect(await seedSet()).toBe(2000);
    const firstPage: number[] = [];
    for (let i = 0; i < PLAN.samples; i += 1) {
      const { ms, value } = await timed(() => h.unit.listTestBills({ staffId: OPS_A, limit: 200 }));
      expect(value.ok).toBe(true);
      firstPage.push(ms);
    }
    record("list: first 200 of 2,000", firstPage, { ms: TARGETS.readP95 });
    const walk: number[] = [];
    let after: TestBillId | undefined;
    let seen = 0;
    do {
      const { ms, value } = await timed(() =>
        h.unit.listTestBills({ staffId: OPS_A, limit: 200, ...(after ? { after } : {}) }),
      );
      const page = expectOk(value);
      walk.push(ms);
      seen += page.rows.length;
      after = page.next as TestBillId | undefined;
    } while (after);
    expect(seen).toBe(2000);
    record("list: every page of 2,000", walk, { ms: TARGETS.readP95 });
  });

  it("a page open: the stored picture of a redacted page within 1 s", async () => {
    const bill = await inSetBill(h as unknown as Harness);
    const opens: number[] = [];
    for (let i = 0; i < PLAN.samples; i += 1) {
      const { ms, value } = await timed(() =>
        h.unit.readPage({ staffId: OPS_B, testBillId: bill, page: 1 }),
      );
      expect(expectOk(value).bytes.byteLength).toBeGreaterThan(0);
      opens.push(ms);
    }
    record("page open (redacted page)", opens, { ms: TARGETS.pageOpenP95 });
  });

  it("one chunk and a 25,000,000-byte page completion", async () => {
    const bill = await registerConsented(h as unknown as Harness);
    const pdf = paddedPdf(PAGE_BYTES);
    const chunkCount = Math.ceil(pdf.byteLength / CHUNK_SIZE);
    const upload = expectOk(
      await h.unit.createUpload({
        staffId: OPS_A,
        testBillId: bill,
        pageNumber: 1,
        format: "pdf",
        totalBytes: pdf.byteLength,
        chunkCount,
      }),
    );
    const chunks: number[] = [];
    for (let n = 1; n <= chunkCount; n += 1) {
      const { ms, value } = await timed(() =>
        h.unit.putChunk({
          staffId: OPS_A,
          testBillId: bill,
          uploadId: upload.uploadId,
          n,
          bytes: pdf.subarray((n - 1) * CHUNK_SIZE, n * CHUNK_SIZE),
        }),
      );
      expectOk(value);
      chunks.push(ms);
    }
    record("upload chunk (4 MiB)", chunks, { ms: TARGETS.chunkP95 });
    const { ms, value } = await timed(() =>
      h.unit.completeUpload({ staffId: OPS_A, testBillId: bill, uploadId: upload.uploadId }),
    );
    expectOk(value);
    record("complete a page (25,000,000 bytes)", [ms], { ms: TARGETS.completePage25MbP95 });
  });

  /**
   * Reconciled bills carrying `pages` extra 25,000,000-byte synthetic pages in the file area, at
   * most 40 a bill (pages 21 to 60; a bill holds at most 60).
   */
  async function largeBills(pages: number): Promise<TestBillId[]> {
    const pdf = paddedPdf(PAGE_BYTES);
    const sha256 = createHash("sha256").update(pdf).digest("hex");
    const bills: TestBillId[] = [];
    for (let index = 0; pages > 0; index += 1) {
      const bill = await reconciledBill(h as unknown as Harness, index);
      bills.push(bill);
      const here = Math.min(40, pages);
      pages -= here;
      for (let n = 0; n < here; n += 1) {
        const pageNumber = 21 + n;
        expectOk(await h.files.put(billPageKey(bill, pageNumber, "pdf"), pdf));
        await h.pg.transaction("app", async (tx) => {
          await tx.insertBillFile({
            testBillId: bill,
            kind: "redacted",
            pageNumber,
            fileFormat: "pdf",
            sha256,
            sizeBytes: pdf.byteLength,
            storedAt: new Date(h.clock.now()).toISOString(),
            pageCount: 1,
            pagesRendered: 1,
            renderAttempts: 0,
          } as never);
          return ok(undefined);
        });
      }
    }
    return bills;
  }

  /** Starts, builds and downloads an export; records the build and the parts. */
  async function exportRun(label: string, pages: number, readyTarget?: number): Promise<void> {
    const testBillIds = await largeBills(pages);
    const start = await timed(() =>
      h.unit.startExport({ staffId: OPS_A, staffSessionId: SESSION_A, testBillIds }),
    );
    const exportId: ExportId = expectOk(start.value).exportId;
    record(`${label}: start`, [start.ms], { ms: TARGETS.readP95 });
    const built = await timed(async () => {
      await h.unit.exportJob.runOnce();
      await h.unit.exportJob.idle();
    });
    expect(h.unit.exportJob.outcomes.at(-1)).toBe("ready");
    record(
      `${label}: build to ready`,
      [built.ms],
      readyTarget ? { ms: readyTarget, on: "max" } : undefined,
    );
    const view = expectOk(
      await h.unit.readExport({ staffId: OPS_A, staffSessionId: SESSION_A, exportId }),
    );
    const partCount = view.partCount ?? 0;
    expect(partCount).toBeGreaterThan(0);
    const parts: number[] = [];
    let bytes = 0;
    for (let part = 1; part <= partCount; part += 1) {
      const { ms, value } = await timed(async () => {
        const file = expectOk(
          await h.unit.readExportPart({
            staffId: OPS_A,
            staffSessionId: SESSION_A,
            exportId,
            part,
          }),
        );
        await file.onComplete();
        return file.bytes.byteLength;
      });
      bytes += value;
      parts.push(ms);
    }
    expect(bytes).toBeGreaterThan(pages * PAGE_BYTES);
    record(`${label}: part`, parts, { ms: TARGETS.exportPartP95 });
  }

  it("a 200 MB export: built, and each part within its target", async () => {
    await exportRun("export 200 MB", PLAN.exportPages);
  });

  it("a 10-minute hourly job beside the one-minute jobs on a fake clock", async () => {
    const logs = captureLogs();
    try {
      const minute = 60_000;
      let now = h.clock.now();
      // The hourly sweep takes 10 fake minutes: it ends once the clock has moved 10 minutes on.
      const sweepStarted = now;
      let sweepFinishedAt: number | undefined;
      const jobs = h.unit.jobs.map((job): ScheduledJob => {
        if (job.name !== TEST_SET_JOB_NAMES.quarantineSweep) return job;
        return {
          ...job,
          run: async () => {
            const result = await job.run();
            while (now - sweepStarted < 10 * minute) await new Promise((r) => setTimeout(r, 5));
            sweepFinishedAt = now;
            return result;
          },
        };
      });
      const runner = new JobRunner();
      for (const job of jobs) expectOk(runner.register(job));
      const oneMinute = [TEST_SET_JOB_NAMES.render, TEST_SET_JOB_NAMES.exportBuild];
      const statuses: Record<string, string[]> = Object.fromEntries(oneMinute.map((n) => [n, []]));
      const runs: number[] = [];
      // Minute 0 starts every job, the 10-minute sweep among them; that call is not awaited, as a
      // scheduler would not wait on it. Its one-minute runs end within the first minute.
      const first = runner.runDue(now);
      await new Promise((r) => setTimeout(r, 1000));
      for (let m = 1; m <= 12; m += 1) {
        now += minute;
        h.clock.advance(minute);
        const { ms, value } = await timed(() => runner.runDue(now));
        for (const name of oneMinute) statuses[name]!.push(value[name]?.status ?? "not-due");
        runs.push(ms);
      }
      const pending = [first];
      await Promise.all(pending);
      expect(sweepFinishedAt! - sweepStarted).toBeGreaterThanOrEqual(10 * minute);
      const missed = logs.alerts().filter((a) => a.event === "alert.scheduled-job-missed");
      expect(missed).toEqual([]);
      for (const name of oneMinute) expect(statuses[name]).toEqual(Array(12).fill("ran"));
      record("one-minute jobs per minute beside a 10-minute hourly sweep", runs, {
        ms: 60_000,
        on: "max",
        note: "each minute, both one-minute jobs ran (not skipped) within the minute; no missed-run alert",
      });
    } finally {
      logs.stop();
      setLogDestination(SILENT);
    }
  });

  if (FORM === "full") {
    it("a 2 GiB export ready within 15 minutes, and its parts", async () => {
      await exportRun("export 2 GiB", PLAN.exportPages, TARGETS.exportReady2GiB);
    });

    it("the coverage report and the dashboard at 2,000 bills", async () => {
      await seedSet();
      const coverage: number[] = [];
      const dashboard: number[] = [];
      for (let i = 0; i < PLAN.samples; i += 1) {
        coverage.push((await timed(() => h.unit.coverageReport({ staffId: ADMIN }))).ms);
        dashboard.push((await timed(() => h.unit.dashboard({ staffId: ADMIN }))).ms);
      }
      record("coverage report at 2,000 bills", coverage, { ms: TARGETS.coverageP95 });
      record("dashboard at 2,000 bills", dashboard, { ms: TARGETS.dashboardP95 });
      record("dashboard at 2,000 bills (p99)", dashboard, { ms: TARGETS.dashboardP99, on: "p99" });
    });

    it("5 staff at once at 10 times the pilot volume", async () => {
      await seedSet();
      const bill = await inSetBill(h as unknown as Harness);
      const staff: StaffId[] = [OPS_A, OPS_B, ADMIN, OPS_A, OPS_B].slice(0, PLAN.staff);
      const reads: number[] = [];
      const pages: number[] = [];
      const until = Date.now() + PLAN.loadSeconds * 1000;
      await Promise.all(
        staff.map(async (staffId) => {
          while (Date.now() < until) {
            reads.push((await timed(() => h.unit.listTestBills({ staffId, limit: 50 }))).ms);
            reads.push((await timed(() => h.unit.readTestBill({ staffId, testBillId: bill }))).ms);
            pages.push(
              (await timed(() => h.unit.readPage({ staffId, testBillId: bill, page: 1 }))).ms,
            );
          }
        }),
      );
      record("load: reads, 5 staff", reads, { ms: TARGETS.readP95 });
      record("load: page opens, 5 staff", pages, { ms: TARGETS.pageOpenP95 });
    });
  }
});

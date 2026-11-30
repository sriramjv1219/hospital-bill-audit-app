// Stage 6 performance runs on the reader image with synthetic bills (bill-analysis
// Infrastructure Design sections 1.2 and 3; NFR1.1, NFR3.1, NFR14.1, NFR18.2). Results are written
// to READER_RESULTS_DIR as a build artifact; a missed target is recorded, never failed here, and
// blocks only a release. READER_PERF=full (nightly) runs the one-hour load; anything else the
// 10-minute load. Functional checks (the pool restarts a reader, alert rules fire) do assert.
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { dockerReaderCommand } from "@/scripts/lib/reader-run";
import { performanceBill } from "@/scripts/synthetic-bills/performance";
import { ReaderPool } from "@/units/bill-analysis/reading/pool";
import {
  firingAlerts,
  loadAlertRules,
  percentile,
  type MetricEvent,
} from "@/units/bill-analysis/telemetry/alertEvaluator";
import { describeWithDocker } from "./docker";
import { readerImage, REPO_ROOT } from "./image";

/** NFR1.1 sizing figures: 99th-percentile page times, and the busy-hour rate (NFR14.1). */
const TARGETS = {
  pdfPageP99Ms: 22_000,
  photoPageP99Ms: 45_000,
  pagesPerHour: 830,
  restartMs: 60_000,
};
const FULL = process.env.READER_PERF === "full";
const LOAD_MINUTES = FULL ? 60 : 10;
const results: Record<string, unknown> = { targets: TARGETS, mode: FULL ? "full" : "short" };

function record(name: string, value: unknown) {
  results[name] = value;
  const dir = path.resolve(REPO_ROOT, process.env.READER_RESULTS_DIR ?? "reader-results");
  mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(dir, "reader-performance.json"), `${JSON.stringify(results, null, 2)}\n`);
}

describeWithDocker("reader performance (recorded, blocks only a release)", () => {
  let pool: ReaderPool;
  beforeAll(async () => {
    const [command, ...args] = dockerReaderCommand(readerImage());
    pool = new ReaderPool({ command, args, name: "pdfjs-text+tesseract-js" });
    expect((await pool.start()).ok).toBe(true);
  });
  afterAll(() => pool?.stop());

  async function readAll(pages: readonly Uint8Array[]) {
    const started = Date.now();
    const times: number[] = [];
    let failed = 0;
    await Promise.all(
      Array.from({ length: 6 }, async (_, worker) => {
        for (let i = worker; i < pages.length; i += 6) {
          const t = Date.now();
          const read = await pool.readPage({
            pageImage: pages[i],
            pageNumber: 1,
            documentType: "final-bill",
          });
          times.push(Date.now() - t);
          if (!read.ok) failed += 1;
        }
      }),
    );
    return {
      jobMs: Date.now() - started,
      p99Ms: percentile(times, 99),
      failed,
      pages: pages.length,
    };
  }

  it("times a 60-page digital-PDF bill and a 60-page photographed bill (NFR1.1)", async () => {
    const pdf = await readAll(performanceBill("pdf", 60));
    const photo = await readAll(performanceBill("photo", 60));
    record("job60", {
      pdf: { ...pdf, met: pdf.p99Ms <= TARGETS.pdfPageP99Ms },
      photo: { ...photo, met: photo.p99Ms <= TARGETS.photoPageP99Ms },
    });
    expect(pdf.failed + photo.failed).toBe(0);
  });

  it(`holds ${TARGETS.pagesPerHour} pages an hour for ${LOAD_MINUTES} minutes (NFR14.1)`, async () => {
    const total = Math.round((TARGETS.pagesPerHour * LOAD_MINUTES) / 60);
    const pages = [
      ...performanceBill("pdf", Math.ceil(total / 2)),
      ...performanceBill("photo", Math.floor(total / 2)),
    ];
    const gapMs = 3_600_000 / TARGETS.pagesPerHour;
    const events: MetricEvent[] = [];
    const started = Date.now();
    await Promise.all(
      pages.map(async (bytes, i) => {
        await new Promise((r) => setTimeout(r, i * gapMs));
        const t = Date.now();
        const read = await pool.readPage({
          pageImage: bytes,
          pageNumber: 1,
          documentType: "final-bill",
        });
        const kind = bytes[0] === 0x25 ? "pdf" : "ocr";
        events.push({
          event: `reader.page.${kind}.${read.ok ? "ok" : "failed"}`,
          at: Date.now(),
          durationMs: Date.now() - t,
        });
      }),
    );
    const rules = loadAlertRules();
    const firing = rules.ok ? firingAlerts(rules.value, events, Date.now()) : ["rules-invalid"];
    record("load", {
      minutes: LOAD_MINUTES,
      pages: pages.length,
      elapsedMs: Date.now() - started,
      firing,
    });
  });

  it("replaces a crashed reader within 60 seconds (NFR3.1)", async () => {
    const started = Date.now();
    const killer = new ReaderPool({ ...poolOptions(), size: 1, attemptTimeoutMs: 1 });
    await killer.start();
    await killer.readPage({
      pageImage: performanceBill("photo", 1)[0],
      pageNumber: 1,
      documentType: "final-bill",
    });
    const restartMs = Date.now() - started;
    const healthy = killer.isHealthy() && killer.processCount() === 1;
    killer.stop();
    record("restart", { restartMs, met: restartMs <= TARGETS.restartMs, healthy });
    expect(healthy).toBe(true);
  });

  it("fires the reader-slow and reader-failing alerts on injected event streams (NFR18.2)", () => {
    const rules = loadAlertRules();
    if (!rules.ok) throw new Error("alert rules invalid");
    const now = Date.now();
    const slow = Array.from({ length: 60 }, (_, i) => ({
      event: "reader.page.ocr.ok",
      at: now - i * 1000,
      durationMs: 40_000,
    }));
    const failing = Array.from({ length: 60 }, (_, i) => ({
      event: i < 5 ? "reader.page.pdf.failed" : "reader.page.pdf.ok",
      at: now - i * 1000,
    }));
    expect(firingAlerts(rules.value, slow, now)).toContain("reader-slow-ocr");
    expect(firingAlerts(rules.value, failing, now)).toContain("reader-failing");
  });
});

function poolOptions() {
  const [command, ...args] = dockerReaderCommand(readerImage());
  return { command, args, name: "pdfjs-text+tesseract-js" };
}

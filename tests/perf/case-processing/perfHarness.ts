// The case-processing speed and capacity harness (code-generation Step 52): workers built from the
// real worker core on the PostgreSQL store of a throwaway database, with stub steps that take the
// times the other units' designs give (a typed page 22 s, a photographed page 45 s, six readers per
// worker; bill model, checks, findings and report a few seconds each), every duration multiplied by
// the time scale. Measured times are divided by the scale before they are compared with a target,
// except the store's own time, which is real. Synthetic sessions and pages only: no bill content.
import {
  readProcessingSettings,
  type ProcessingSettings,
} from "@/contracts/server/config/processingConfig";
import type { Result } from "@/contracts/types/errors";
import type { CheckRunId, FileId, PageId, SessionId } from "@/contracts/types/ids";
import type { PageToProcess } from "@/contracts/types/interfaces/units";
import type { ExtractionResult, RuleSnapshot } from "@/contracts/types/shapes";
import { fail, ok, okVoid } from "@/contracts/server/errors/result";
import { newId } from "@/contracts/server/ids/newId";
import { setLogDestination } from "@/contracts/server/log/logger";
import { STUB_RULE_SNAPSHOT } from "@/contracts/standins/stubSnapshot";
import { systemClock } from "@/units/case-processing/boundary";
import type { OperationsContext } from "@/units/case-processing/operations/context";
import { startJob } from "@/units/case-processing/operations/startJob";
import type { ProcessingUnits } from "@/units/case-processing/ports";
import type { PgStoreHooks } from "@/units/case-processing/store/pg/pgStore";
import { registerCaseProcessingLogValues } from "@/units/case-processing/telemetry/logValues";
import { WorkerCore } from "@/units/case-processing/worker/workerCore";
import { createCpTestDatabase, type CpTestDatabase } from "../../db/case-processing/cpDbHarness";
import { createTestStore, type TestStore } from "../../db/case-processing/pgStoreHarness";

/** The time scale of the run (0.1 unless the environment says otherwise). */
export const SCALE = Number(process.env.CASE_PROCESSING_TIME_SCALE ?? "0.1");

/** The settings at the run's scale. */
export function perfSettings(maxConcurrentJobs = 2): ProcessingSettings {
  const read = readProcessingSettings({ profile: "test", timeScale: SCALE, maxConcurrentJobs });
  if (!read.ok) throw new Error(read.error.reason);
  return read.value;
}

/** Unscaled stub step times, in milliseconds. */
export const STEP_MS = {
  typedPage: 22_000,
  photoPage: 45_000,
  billModel: 5_000,
  checks: 5_000,
  findings: 3_000,
  report: 3_000,
} as const;

const wait = (unscaledMs: number) =>
  unscaledMs > 0
    ? new Promise((resolve) => setTimeout(resolve, unscaledMs * SCALE))
    : Promise.resolve();

/** `count` synthetic pages of one file. */
export function syntheticPages(count: number, source: "pdf" | "image"): PageToProcess[] {
  const fileId = newId("FileId") as FileId;
  const documentId = newId("DocumentId");
  return Array.from({ length: count }, (_, i) => ({
    fileId,
    pageId: newId("PageId") as PageId,
    pageNumber: i + 1,
    documentId,
    documentType: "final-bill",
    source,
  })) as PageToProcess[];
}

/** Stub units over many sessions; `instant` makes every step answer at once. */
export function stubUnits(options: { instant?: boolean } = {}) {
  const pages = new Map<SessionId, PageToProcess[]>();
  const sources = new Map<PageId, "pdf" | "image">();
  const runs = new Map<SessionId, number>();
  const timed = (ms: number) => (options.instant ? Promise.resolve() : wait(ms));
  const units: ProcessingUnits = {
    intake: {
      pagesToProcess: async (sessionId) => ok([...(pages.get(sessionId) ?? [])]),
      pageImage: async () => ok(new Uint8Array([1, 2, 3])),
      recordReadResults: async () => okVoid(),
      releaseOriginal: async () => ok({ deleted: true as const }),
      billModelInputs: async () => ok({ documents: [] }),
      recordBillModelResults: async () => okVoid(),
    },
    analysis: {
      readPage: async (input): Promise<Result<ExtractionResult>> => {
        await timed(sources.get(input.pageId) === "image" ? STEP_MS.photoPage : STEP_MS.typedPage);
        return ok({
          extractionId: newId("ExtractionId"),
          pageId: input.pageId,
          state: "read",
          lineCount: 3,
          legibility: 0.9,
          pageOfPage: { current: input.pageNumber, total: 99 },
          contentFound: true,
        } as ExtractionResult);
      },
      buildBillModel: async () => {
        await timed(STEP_MS.billModel);
        return ok({
          caseId: newId("CaseId"),
          consistencyIssues: [],
          duplicatePages: [],
          summaryBillFileIds: [],
        });
      },
      runChecks: async (input) => {
        await timed(STEP_MS.checks);
        const sessionId = (input as { sessionId: SessionId }).sessionId;
        const run = (runs.get(sessionId) ?? 0) + 1;
        runs.set(sessionId, run);
        return ok({
          checkRunId: newId("CheckRunId") as CheckRunId,
          purpose: run === 1 ? ("first-look" as const) : ("full" as const),
          outcomes: [],
        });
      },
      reportDetails: async () => ok({} as never),
    },
    findings: {
      buildFindings: async () => {
        await timed(STEP_MS.findings);
        return ok({ findingIds: [], revision: 1 });
      },
      buildReport: async () => {
        await timed(STEP_MS.report);
        return ok({ reportId: newId("ReportId"), revision: 1 });
      },
    },
    rules: {
      pinSnapshot: async () => ok({ snapshot: STUB_RULE_SNAPSHOT, usedFallback: false }),
      snapshotAt: async (input): Promise<Result<RuleSnapshot>> =>
        ok({ ...STUB_RULE_SNAPSHOT, ruleLibraryVersion: input.ruleLibraryVersion }),
    },
    adapter: {
      name: "recorded-output",
      schemaVersion: 1,
      readPage: async () => fail("INTERNAL", "never called directly"),
    },
  };
  return {
    units,
    /** Gives a session its pages before its first start. */
    give(sessionId: SessionId, list: PageToProcess[]) {
      pages.set(sessionId, list);
      for (const page of list) sources.set(page.pageId, page.source);
    },
  };
}

/** Captured log lines, parsed. */
export function captureEvents() {
  const lines: Record<string, unknown>[] = [];
  registerCaseProcessingLogValues();
  setLogDestination({
    write: (line: string) => void lines.push(JSON.parse(line) as Record<string, unknown>),
  });
  return {
    lines,
    of: (event: string, where: Record<string, string> = {}) =>
      lines.filter((l) => l.event === event && Object.entries(where).every(([k, v]) => l[k] === v)),
    stop: () => setLogDestination(undefined),
  };
}

/** The nearest-rank percentile of a non-empty list. */
export function pct(values: readonly number[], p: number): number {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.max(0, Math.ceil(p * sorted.length) - 1)] ?? NaN;
}

/** A throwaway database with the store, the operations and `workers` worker cores. */
export async function perfRig(options: {
  workers: number;
  instant?: boolean;
  maxConcurrentJobs?: number;
  hooks?: PgStoreHooks;
}) {
  const db: CpTestDatabase = await createCpTestDatabase();
  const built: TestStore = await createTestStore(db, options.hooks ? { hooks: options.hooks } : {});
  const settings = perfSettings(options.maxConcurrentJobs ?? 2);
  const stubs = stubUnits(options.instant ? { instant: true } : {});
  const cores = Array.from(
    { length: options.workers },
    (_, i) =>
      new WorkerCore({
        store: built.store,
        settings,
        units: stubs.units,
        holder: `w-perf-${i + 1}`,
        clock: systemClock,
      }),
  );
  const context: OperationsContext = {
    store: built.store,
    settings,
    clock: systemClock,
    intake: stubs.units.intake,
  };
  return {
    db,
    store: built.store,
    settings,
    stubs,
    cores,
    context,
    start() {
      for (const core of cores) core.start();
    },
    /** Starts a session's first run from read, with its pages. */
    async check(pages: PageToProcess[]): Promise<SessionId> {
      const sessionId = newId("SessionId") as SessionId;
      stubs.give(sessionId, pages);
      const started = await startJob(context, { sessionId, from: "read" });
      if (!started.ok) throw new Error(`startJob failed: ${started.error.code}`);
      return sessionId;
    },
    /** Resolves when the session has nothing queued, running or held. */
    async settled(sessionId: SessionId, limitMs = 30 * 60_000): Promise<void> {
      const giveUp = Date.now() + limitMs;
      for (;;) {
        const view = await built.store.readSession(sessionId);
        if (
          view.ok &&
          view.value.jobs.every((j) => !["queued", "running", "held"].includes(j.state))
        )
          return;
        if (Date.now() > giveUp) throw new Error("the session did not settle");
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
    },
    async end() {
      await Promise.all(cores.map((core) => core.stop()));
      await built.end();
      await db.drop();
    },
  };
}

export type PerfRig = Awaited<ReturnType<typeof perfRig>>;

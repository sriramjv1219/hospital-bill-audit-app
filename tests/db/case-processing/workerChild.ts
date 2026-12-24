// One worker process of the multi-process harness (code-generation Step 40). Forked by
// processHarness.ts with the worker's own environment (the `test` profile at the 1/10 time scale,
// both credentials of the throwaway database, telemetry off) and run through tsx with the same
// `react-server` condition and server-only hook as `npm run case-processing:worker`.
//
// It runs the real start-up checks and `startWorker` (the PostgreSQL store, run lock, heartbeat,
// claimer, lease keeper, lease check, release tasks and scheduler), on pools that allow a plain
// connection to the throwaway server only. The other units are stubs that ask the parent over IPC,
// so the parent's synthetic world answers every call, can pause one at a named point, and can tell a
// call that reached it from one a killed worker never saw answered. The scheduled jobs are synthetic
// too: each run asks the parent. A `SIGTERM` drains and exits 0; a lost parent exits 1.
import type { ErrorCode, Result } from "@/contracts/types/errors";
import type { ScheduledJob } from "@/contracts/types/interfaces/c6";
import { fail, ok } from "@/contracts/server/errors/result";
import type { ProcessingUnits } from "@/units/case-processing/ports";
import { createJobClient } from "@/units/case-processing/store/pg/jobClient";
import { createOperationsClient } from "@/units/case-processing/store/pg/operationsClient";
import { checkWorkerStartup, startWorker } from "@/units/case-processing/worker/startup";

/** What the parent passes as the child's one argument (JSON). */
export interface ChildSpec {
  readonly workerId: string;
  readonly release: string;
  readonly scheduled: readonly { readonly name: string; readonly intervalSeconds: number }[];
}

/** Messages from the child. */
export type ChildMessage =
  | { readonly t: "call"; readonly id: number; readonly name: string; readonly input: unknown }
  | { readonly t: "started" }
  | { readonly t: "refused"; readonly code: ErrorCode }
  | { readonly t: "drained" };

/** Messages from the parent. */
export type ParentMessage = { readonly t: "answer"; readonly id: number; readonly result: unknown };

const send = (message: ChildMessage) => {
  if (process.connected) process.send?.(message);
};

/** Drops what cannot or need not cross the IPC channel: functions, signals and page bytes. */
function plain(value: unknown): unknown {
  if (value instanceof Uint8Array) return { bytes: value.byteLength };
  if (typeof value === "function") return undefined;
  if (Array.isArray(value)) return value.map(plain);
  if (value && typeof value === "object") {
    if (typeof AbortSignal !== "undefined" && value instanceof AbortSignal) return undefined;
    const out: Record<string, unknown> = {};
    for (const [key, inner] of Object.entries(value)) {
      if (key === "adapter") continue;
      const mapped = plain(inner);
      if (mapped !== undefined) out[key] = mapped;
    }
    return out;
  }
  return value;
}

let sequence = 0;
const pending = new Map<number, (result: unknown) => void>();
process.on("message", (message: ParentMessage) => {
  if (message?.t !== "answer") return;
  const resolve = pending.get(message.id);
  pending.delete(message.id);
  resolve?.(message.result);
});
// The parent is the test: without it the child has nothing to do.
process.on("disconnect", () => process.exit(1));

function ask<T>(name: string, input: unknown): Promise<Result<T>> {
  sequence += 1;
  const id = sequence;
  return new Promise((resolve) => {
    pending.set(id, (result) => resolve(result as Result<T>));
    send({ t: "call", id, name, input: plain(input) });
  });
}

const units: ProcessingUnits = {
  intake: {
    pagesToProcess: (sessionId) => ask("pagesToProcess", { sessionId }),
    pageImage: (input) => ask("pageImage", input),
    recordReadResults: (input) => ask("recordReadResults", input),
    releaseOriginal: (input) => ask("releaseOriginal", input),
    billModelInputs: (input) => ask("billModelInputs", input),
    recordBillModelResults: (input) => ask("recordBillModelResults", input),
  },
  analysis: {
    readPage: (input) => ask("readPage", input),
    buildBillModel: (input) => ask("buildBillModel", input),
    runChecks: (input) => ask("runChecks", input),
    reportDetails: (input) => ask("reportDetails", input),
  },
  findings: {
    buildFindings: (input) => ask("buildFindings", input),
    buildReport: (input) => ask("buildReport", input),
  },
  rules: {
    pinSnapshot: () => ask("pinSnapshot", {}),
    snapshotAt: (input) => ask("snapshotAt", input),
  },
  adapter: {
    name: "recorded-output",
    schemaVersion: 1,
    readPage: async () => fail("INTERNAL", "never called directly"),
  },
};

async function main(): Promise<void> {
  const spec = JSON.parse(process.argv[2] ?? "{}") as ChildSpec;
  const checked = checkWorkerStartup(process.env);
  if (!checked.ok) {
    send({ t: "refused", code: checked.error.code });
    process.exit(1);
  }
  const { config } = checked.value;
  // A plain connection only because this is the throwaway server of the database job.
  const operations = createOperationsClient(config, { allowPlainConnection: true });
  const job = createJobClient(config, { allowPlainConnection: true });
  if (!operations.ok || !job.ok) {
    send({ t: "refused", code: "VALIDATION_FAILED" });
    process.exit(1);
  }
  const scheduled: ScheduledJob[] = spec.scheduled.map((entry) => ({
    name: entry.name,
    schedule: `every ${entry.intervalSeconds} s`,
    intervalSeconds: entry.intervalSeconds,
    run: async () => {
      const answer = await ask<{ processed: number }>("scheduled", { name: entry.name });
      return answer.ok ? ok({ processed: answer.value.processed }) : answer;
    },
  }));
  const started = await startWorker({
    pools: { operations: operations.value, job: job.value },
    composition: { units, scheduledJobs: async () => ok(scheduled) },
    settings: config.settings,
    workerId: spec.workerId,
    release: spec.release,
  });
  if (!started.ok) {
    send({ t: "refused", code: started.error.code });
    process.exit(1);
  }
  send({ t: "started" });
  let stopping = false;
  process.on("SIGTERM", () => {
    if (stopping) return;
    stopping = true;
    void started.value.stop().then(() => {
      send({ t: "drained" });
      process.exit(0);
    });
  });
}

void main().catch(() => {
  send({ t: "refused", code: "INTERNAL" });
  process.exit(1);
});

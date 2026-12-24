// The worker process's start-up checks and wiring (functional-spec.md W11; BR7.1 to BR7.3; NFR3.2,
// NFR7.7, NFR7.9, NFR21.1; security-design sections 1 and 8; infrastructure-specification "Worker
// host settings" and "Worker settings"; cicd-pipeline section 5; code-generation Step 38).
//
// The checks refuse the start, naming the variable only, never its value:
//   - the profile must be a known one; the separate worker runs in every profile (the in-app worker
//     is the one refused in `launch`, by its own constructor);
//   - `CASE_PROCESSING_PROCESS=worker`, with both credentials it needs (`cp_operations`, `cp_job`)
//     and never the migration credential (config.ts);
//   - every worker setting in its range and a time scale of 1 outside `test` (config.ts, TS-5);
//   - `NEXT_TELEMETRY_DISABLED=1` (NFR21.1), and `NODE_ENV=production` in `launch`.
// Then it builds the two pools (verified TLS; config.ts never allows a plain connection), the
// PostgreSQL store, run lock and heartbeat rows, takes the composition of the other units, and
// starts the worker. A refused start answers a non-zero exit code; the host restarts the worker.
import "@/units/case-processing/boundary";
import type { Result } from "@/contracts/types/errors";
import {
  readBuildProfile,
  type BuildProfile,
  type ConfigEnv,
} from "@/contracts/server/config/runtimeConfig";
import { fail, ok } from "@/contracts/server/errors/result";
import { newId } from "@/contracts/server/ids/newId";
import { log } from "@/contracts/server/log/logger";
import {
  JOB_DATABASE_URL_ENV,
  OPERATIONS_DATABASE_URL_ENV,
  PROCESS_ENV,
  readCaseProcessingConfig,
  type CaseProcessingConfig,
} from "@/units/case-processing/config";
import { createJobClient } from "@/units/case-processing/store/pg/jobClient";
import { PgWorkerRows } from "@/units/case-processing/store/pg/heartbeat";
import { createOperationsClient } from "@/units/case-processing/store/pg/operationsClient";
import { createPgProcessingStore } from "@/units/case-processing/store/pg/pgStore";
import type { ProcessingPool } from "@/units/case-processing/store/pg/pool";
import { PgRunLock } from "@/units/case-processing/store/pg/runLock";
import { registerCaseProcessingLogValues } from "@/units/case-processing/telemetry/logValues";
import { ProcessingWorker } from "@/units/case-processing/worker/processingWorker";
import type { WorkerComposition } from "@/units/case-processing/worker/registrations";

/** The release tag when none is given (local runs only; a deploy always sets one). */
export const DEFAULT_RELEASE = "local";

/** What the start-up checks answer. */
export interface WorkerStartupConfig {
  readonly profile: BuildProfile;
  readonly config: CaseProcessingConfig;
}

/** The start-up checks (see the file comment). */
export function checkWorkerStartup(env: ConfigEnv): Result<WorkerStartupConfig> {
  const profile = readBuildProfile(env);
  if (!profile.ok) return profile;
  if (env.NEXT_TELEMETRY_DISABLED !== "1") {
    return fail("VALIDATION_FAILED", "NEXT_TELEMETRY_DISABLED must be 1 on the worker (NFR21.1)");
  }
  if (profile.value === "launch" && env.NODE_ENV !== "production") {
    return fail("VALIDATION_FAILED", "NODE_ENV must be production in the launch profile");
  }
  const config = readCaseProcessingConfig(env, profile.value);
  if (!config.ok) return config;
  if (config.value.process !== "worker") {
    return fail("VALIDATION_FAILED", `${PROCESS_ENV} must be worker in the worker process`);
  }
  if (!config.value.operationsDatabaseUrl) {
    return fail("VALIDATION_FAILED", `${OPERATIONS_DATABASE_URL_ENV} must be set on the worker`);
  }
  if (!config.value.jobDatabaseUrl) {
    return fail("VALIDATION_FAILED", `${JOB_DATABASE_URL_ENV} must be set on the worker`);
  }
  return ok({ profile: profile.value, config: config.value });
}

/** An opaque worker instance ID: never a host name or an address. */
export function newWorkerId(): string {
  return `w-${newId("JobId").slice("job_".length)}`;
}

/** The pools a worker built, so it can close them at exit. */
export interface WorkerPools {
  readonly operations: ProcessingPool;
  readonly job: ProcessingPool;
}

/** What a started worker answers. */
export interface StartedWorker {
  readonly worker: ProcessingWorker;
  /** Drains, then closes the pools. */
  stop(): Promise<void>;
}

/** What the worker is wired with besides its configuration (the process harness passes these). */
export interface WorkerWiring {
  readonly pools: WorkerPools;
  readonly composition: WorkerComposition;
  readonly settings: CaseProcessingConfig["settings"];
  readonly release?: string;
  readonly healthPort?: number;
  readonly workerId?: string;
}

/** Builds the PostgreSQL parts on two pools and starts the worker. */
export async function startWorker(wiring: WorkerWiring): Promise<Result<StartedWorker>> {
  registerCaseProcessingLogValues();
  const { pools, settings } = wiring;
  const store = await createPgProcessingStore({
    operations: pools.operations,
    job: pools.job,
    backoffsMs: settings.storeBackoffsMs,
  });
  if (!store.ok) return store;
  const worker = new ProcessingWorker({
    store: store.value,
    rows: new PgWorkerRows(pools.job),
    lock: new PgRunLock({
      job: pools.job,
      leaseMs: settings.durations.runLockLease,
      dueToleranceMs: settings.durations.dueTolerance,
    }),
    settings,
    composition: wiring.composition,
    workerId: wiring.workerId ?? newWorkerId(),
    release: wiring.release ?? DEFAULT_RELEASE,
    ...(wiring.healthPort !== undefined ? { healthPort: wiring.healthPort } : {}),
  });
  const started = await worker.start();
  const closePools = async () => {
    await pools.operations.pool.end().catch(() => undefined);
    await pools.job.pool.end().catch(() => undefined);
  };
  if (!started.ok) {
    await wiring.composition.close?.();
    await closePools();
    return started;
  }
  return ok({
    worker,
    stop: async () => {
      await worker.drain();
      await closePools();
    },
  });
}

/** Where the worker takes the composition of the other units from, by profile. */
export type CompositionLoader = (profile: BuildProfile) => Promise<Result<WorkerComposition>>;

/**
 * The worker process from its environment: the checks, the pools with verified TLS, the
 * composition, the start. Answers the started worker, or the refusal (logged by its code).
 */
export async function startWorkerFromEnv(
  env: ConfigEnv,
  loadComposition: CompositionLoader,
): Promise<Result<StartedWorker>> {
  const checked = checkWorkerStartup(env);
  if (!checked.ok) return refused(checked);
  const { profile, config } = checked.value;
  const operations = createOperationsClient(config);
  if (!operations.ok) return refused(operations);
  const job = createJobClient(config);
  if (!job.ok) {
    await operations.value.pool.end();
    return refused(job);
  }
  const composition = await loadComposition(profile);
  if (!composition.ok) {
    await operations.value.pool.end();
    await job.value.pool.end();
    return refused(composition);
  }
  const started = await startWorker({
    pools: { operations: operations.value, job: job.value },
    composition: composition.value,
    settings: config.settings,
    ...(config.release !== undefined ? { release: config.release } : {}),
    ...(config.healthPort !== undefined ? { healthPort: config.healthPort } : {}),
  });
  return started.ok ? started : refused(started);
}

function refused<T>(result: Result<T> & { ok: false }): Result<never> {
  log("unit.failure", { code: result.error.code });
  return result;
}

/**
 * The composition by profile: the stand-in profiles take the contracts container's units and jobs;
 * `launch` has none until hosting decides the other units' stores (OQ2), so the start is refused.
 */
export const defaultCompositionLoader: CompositionLoader = async (profile) => {
  if (profile === "launch") {
    return fail(
      "SERVICE_UNAVAILABLE",
      "the launch composition of the other units is built once hosting is decided (OQ2)",
    );
  }
  const { standInWorkerComposition } = await import("@/contracts/standins/workerComposition");
  return standInWorkerComposition();
};

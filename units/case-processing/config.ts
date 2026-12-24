import "@/units/case-processing/boundary";
import type { Result } from "@/contracts/types/errors";
import type { BuildProfile } from "@/contracts/server/config/runtimeConfig";
import {
  readProcessingSettings,
  type ProcessingSettings,
} from "@/contracts/server/config/processingConfig";
import { fail, ok } from "@/contracts/server/errors/result";

/*
 * The case-processing environment (code-generation plan, ground rule "Secrets and environment
 * names"; security-design sections 1 and 8; infrastructure-specification "Credentials per process"
 * and "Worker settings"; cicd-pipeline section 5; NFR7.7, NFR7.9; TS-3, TS-5). Every case-processing
 * environment name is read here and nowhere else. Values come from the environment only, filled
 * from the platform's secret store, never from a file in the repository.
 *
 * Start-up refuses a credential the process does not need: the app holds only `cp_operations`; the
 * worker holds `cp_operations` and `cp_job`; no running process holds the migration credential,
 * which only the migration command reads. A refusal names the variable, never its value.
 */

/** Which process this is (CASE_PROCESSING_PROCESS): the Next.js app, or the long-lived worker. */
export const PROCESS_KINDS = ["app", "worker"] as const;
/** A case-processing process kind. */
export type ProcessKind = (typeof PROCESS_KINDS)[number];

/** The variable naming the process kind. */
export const PROCESS_ENV = "CASE_PROCESSING_PROCESS";
/** `cp_operations`: the app and the worker. */
export const OPERATIONS_DATABASE_URL_ENV = "CASE_PROCESSING_OPERATIONS_DATABASE_URL";
/** `cp_job`: the worker only. */
export const JOB_DATABASE_URL_ENV = "CASE_PROCESSING_JOB_DATABASE_URL";
/** `cp_migrate`: the migration command only, never a running process. */
export const MIGRATION_DATABASE_URL_ENV = "CASE_PROCESSING_MIGRATION_DATABASE_URL";

/** The worker settings' variables, by the settings name they fill (TS-5). */
export const SETTING_ENV = {
  workerCount: "CASE_PROCESSING_WORKER_COUNT",
  drainSeconds: "CASE_PROCESSING_DRAIN_SECONDS",
  maxConcurrentJobs: "CASE_PROCESSING_MAX_CONCURRENT_JOBS",
  queueAgeAlertSeconds: "CASE_PROCESSING_QUEUE_AGE_ALERT_SECONDS",
  timeScale: "CASE_PROCESSING_TIME_SCALE",
} as const;

/** The release tag written to the worker's heartbeat row (review R-02). */
export const RELEASE_ENV = "CASE_PROCESSING_RELEASE";
/** The optional private health-check port of the worker (NFR7.9). */
export const HEALTH_PORT_ENV = "CASE_PROCESSING_HEALTH_PORT";

/** Every variable this file reads, for the configuration test and the README. */
export const CASE_PROCESSING_ENV_NAMES = [
  PROCESS_ENV,
  OPERATIONS_DATABASE_URL_ENV,
  JOB_DATABASE_URL_ENV,
  MIGRATION_DATABASE_URL_ENV,
  SETTING_ENV.workerCount,
  RELEASE_ENV,
  SETTING_ENV.drainSeconds,
  SETTING_ENV.maxConcurrentJobs,
  SETTING_ENV.queueAgeAlertSeconds,
  SETTING_ENV.timeScale,
  HEALTH_PORT_ENV,
] as const;

/** The case-processing configuration of one process, read once at start-up. */
export interface CaseProcessingConfig {
  readonly process: ProcessKind;
  /** The `cp_operations` connection string, when this process has one. Never logged. */
  readonly operationsDatabaseUrl?: string;
  /** The `cp_job` connection string: the worker only. Never logged. */
  readonly jobDatabaseUrl?: string;
  /** The release tag for the heartbeat row (worker only). */
  readonly release?: string;
  /** The private health-check port (worker only). */
  readonly healthPort?: number;
  /** The worker settings, already scaled (TS-5). */
  readonly settings: ProcessingSettings;
}

/** The environment as start-up reads it. */
export type CaseProcessingEnv = Readonly<Record<string, string | undefined>>;

const present = (env: CaseProcessingEnv, name: string) => (env[name] ?? "") !== "";
/** A release tag: a short label, never an address or a host name with odd characters. */
const RELEASE_PATTERN = /^[A-Za-z0-9._-]{1,64}$/;

function readProcessKind(env: CaseProcessingEnv): Result<ProcessKind> {
  const raw = env[PROCESS_ENV] ?? "";
  if (raw === "") return ok("app");
  if (!(PROCESS_KINDS as readonly string[]).includes(raw)) {
    return fail("VALIDATION_FAILED", `${PROCESS_ENV} must be app or worker`);
  }
  return ok(raw as ProcessKind);
}

function readHealthPort(env: CaseProcessingEnv, kind: ProcessKind): Result<number | undefined> {
  if (!present(env, HEALTH_PORT_ENV)) return ok(undefined);
  if (kind !== "worker") {
    return fail("VALIDATION_FAILED", `${HEALTH_PORT_ENV} is not needed by the app process`);
  }
  const raw = env[HEALTH_PORT_ENV]!;
  const port = /^\d{4,5}$/.test(raw) ? Number(raw) : NaN;
  if (!(port >= 1024 && port <= 65535)) {
    return fail("VALIDATION_FAILED", `${HEALTH_PORT_ENV} must be a port from 1024 to 65535`);
  }
  return ok(port);
}

function readRelease(env: CaseProcessingEnv, kind: ProcessKind): Result<string | undefined> {
  if (!present(env, RELEASE_ENV)) return ok(undefined);
  if (kind !== "worker") {
    return fail("VALIDATION_FAILED", `${RELEASE_ENV} is not needed by the app process`);
  }
  if (!RELEASE_PATTERN.test(env[RELEASE_ENV]!)) {
    return fail("VALIDATION_FAILED", `${RELEASE_ENV} is not in the expected form`);
  }
  return ok(env[RELEASE_ENV]);
}

/**
 * Reads the case-processing configuration (ground rules; security-design sections 1 and 8).
 * Refuses, naming the variable only: an unknown process kind; the migration credential in any
 * running process; the job credential in the app; a release tag or health port in the app or in a
 * bad form; any worker setting outside its range; a time scale other than 1 outside `test`.
 */
export function readCaseProcessingConfig(
  env: CaseProcessingEnv,
  profile: BuildProfile,
): Result<CaseProcessingConfig> {
  const kind = readProcessKind(env);
  if (!kind.ok) return kind;
  if (present(env, MIGRATION_DATABASE_URL_ENV)) {
    return fail(
      "VALIDATION_FAILED",
      `${MIGRATION_DATABASE_URL_ENV} is for the migration step only`,
    );
  }
  if (kind.value === "app" && present(env, JOB_DATABASE_URL_ENV)) {
    return fail("VALIDATION_FAILED", `${JOB_DATABASE_URL_ENV} is not needed by the app process`);
  }
  const release = readRelease(env, kind.value);
  if (!release.ok) return release;
  const healthPort = readHealthPort(env, kind.value);
  if (!healthPort.ok) return healthPort;
  const settings = readProcessingSettings({
    profile,
    workerCount: env[SETTING_ENV.workerCount],
    drainSeconds: env[SETTING_ENV.drainSeconds],
    maxConcurrentJobs: env[SETTING_ENV.maxConcurrentJobs],
    queueAgeAlertSeconds: env[SETTING_ENV.queueAgeAlertSeconds],
    timeScale: env[SETTING_ENV.timeScale],
  });
  if (!settings.ok) return settings;
  return ok({
    process: kind.value,
    ...(present(env, OPERATIONS_DATABASE_URL_ENV)
      ? { operationsDatabaseUrl: env[OPERATIONS_DATABASE_URL_ENV]! }
      : {}),
    ...(present(env, JOB_DATABASE_URL_ENV) ? { jobDatabaseUrl: env[JOB_DATABASE_URL_ENV]! } : {}),
    ...(release.value !== undefined ? { release: release.value } : {}),
    ...(healthPort.value !== undefined ? { healthPort: healthPort.value } : {}),
    settings: settings.value,
  });
}

/** Reads the migration credential: the migration command only (cicd-pipeline section 5). */
export function readMigrationDatabaseUrl(env: CaseProcessingEnv): Result<string> {
  if (!present(env, MIGRATION_DATABASE_URL_ENV)) {
    return fail("VALIDATION_FAILED", `${MIGRATION_DATABASE_URL_ENV} must be set`);
  }
  for (const name of [OPERATIONS_DATABASE_URL_ENV, JOB_DATABASE_URL_ENV]) {
    if (present(env, name)) {
      return fail("VALIDATION_FAILED", `${name} is not needed by the migration step`);
    }
  }
  return ok(env[MIGRATION_DATABASE_URL_ENV]!);
}

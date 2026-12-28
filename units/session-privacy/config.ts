import "@/units/session-privacy/boundary";
import type { Result } from "@/contracts/types/errors";
import type { BuildProfile } from "@/contracts/server/config/runtimeConfig";
import {
  AFTER_RESPONSE_ENV,
  readAfterResponseMode,
  type AfterResponseMode,
} from "@/contracts/server/config/afterResponseMode";
import { readTimeScale, TIME_SCALES } from "@/contracts/server/config/processingConfig";
import { fail, ok } from "@/contracts/server/errors/result";

/*
 * The session-privacy environment (code-generation plan, ground rule "Secrets and environment
 * names"; infrastructure-specification "Secrets", "App host settings" and "Test time scale";
 * security-design sections 2 and 8; NFR7.2, NFR7.10, NFR21.1). Every session-privacy environment
 * name is read here and nowhere else. Values come from the environment only, filled from the
 * platform's secret store, never from a file in the repository.
 *
 * Start-up refuses a credential the process does not need: the app refuses the worker, migration
 * and check credentials; the worker and the operator commands refuse the app, migration and check
 * credentials. The migration and check credentials are read only by their own steps. A refusal
 * names the variable, never its value.
 *
 * Two settings are not credentials:
 * - `SESSION_PRIVACY_AFTER_RESPONSE` (R-02): `available` (the default) or `unavailable`, read
 *   through the contracts setting so the route boundary uses the same value;
 * - `SESSION_PRIVACY_BETA_ENABLED`: the closed-beta switch, fixed off outside the `test` profile
 *   (AC9.5.3), so `true` there is refused.
 *
 * The time scale is case-processing's `CASE_PROCESSING_TIME_SCALE`, read through the contracts
 * processing configuration, so one factor keeps the sweep's run lock, its interval and the claim in
 * step; it is honoured only in `test`.
 */

/** Which process this is. The entry point says so; it is never read from the environment. */
export const PROCESS_KINDS = ["app", "worker", "operator"] as const;
/** A session-privacy process kind: the Next.js app, the long-lived worker, or an operator command. */
export type ProcessKind = (typeof PROCESS_KINDS)[number];

/** `session_privacy_app`: the app processes only. */
export const APP_DATABASE_URL_ENV = "SESSION_PRIVACY_APP_DATABASE_URL";
/** `session_privacy_worker`: the worker and the operator commands only. */
export const WORKER_DATABASE_URL_ENV = "SESSION_PRIVACY_WORKER_DATABASE_URL";
/** `session_privacy_migrate`: the migration step only, never a running process. */
export const MIGRATION_DATABASE_URL_ENV = "SESSION_PRIVACY_MIGRATION_DATABASE_URL";
/** `session_privacy_check`: the configuration-check step only. */
export const CHECK_DATABASE_URL_ENV = "SESSION_PRIVACY_CHECK_DATABASE_URL";
/**
 * The replicas the configuration check reads `recovery_min_apply_delay` on (`launch` only;
 * security-design section 4): a comma-separated list of `session_privacy_check` connection strings,
 * one per replica, read by the configuration-check step only. Empty when the server has none.
 */
export const CHECK_REPLICA_URLS_ENV = "SESSION_PRIVACY_CHECK_REPLICA_DATABASE_URLS";
/** The closed-beta switch (BR9.1): `true` only in the `test` profile. */
export const BETA_ENABLED_ENV = "SESSION_PRIVACY_BETA_ENABLED";
/** The shared time scale (infrastructure-specification "Test time scale"). */
export const TIME_SCALE_ENV = "CASE_PROCESSING_TIME_SCALE";
export { AFTER_RESPONSE_ENV };

/** Every variable this file reads, for the configuration test and the README. */
export const SESSION_PRIVACY_ENV_NAMES = [
  APP_DATABASE_URL_ENV,
  WORKER_DATABASE_URL_ENV,
  MIGRATION_DATABASE_URL_ENV,
  CHECK_DATABASE_URL_ENV,
  CHECK_REPLICA_URLS_ENV,
  AFTER_RESPONSE_ENV,
  BETA_ENABLED_ENV,
  TIME_SCALE_ENV,
] as const;

/** The credential each running process holds, and the ones it refuses. */
const HOLDS: Readonly<Record<ProcessKind, string>> = {
  app: APP_DATABASE_URL_ENV,
  worker: WORKER_DATABASE_URL_ENV,
  operator: WORKER_DATABASE_URL_ENV,
};
const REFUSES: Readonly<Record<ProcessKind, readonly string[]>> = {
  app: [
    WORKER_DATABASE_URL_ENV,
    MIGRATION_DATABASE_URL_ENV,
    CHECK_DATABASE_URL_ENV,
    CHECK_REPLICA_URLS_ENV,
  ],
  worker: [
    APP_DATABASE_URL_ENV,
    MIGRATION_DATABASE_URL_ENV,
    CHECK_DATABASE_URL_ENV,
    CHECK_REPLICA_URLS_ENV,
  ],
  operator: [
    APP_DATABASE_URL_ENV,
    MIGRATION_DATABASE_URL_ENV,
    CHECK_DATABASE_URL_ENV,
    CHECK_REPLICA_URLS_ENV,
  ],
};

/** The session-privacy configuration of one process, read once at start-up. */
export interface SessionPrivacyConfig {
  readonly process: ProcessKind;
  readonly profile: BuildProfile;
  /** This process's own connection string, when it has one. Never logged. */
  readonly databaseUrl?: string;
  /** Whether the host runs `after()` callbacks (R-02). */
  readonly afterResponse: AfterResponseMode;
  /** The closed-beta switch; always false outside `test` (AC9.5.3). */
  readonly betaEnabled: boolean;
  /** The shared time scale: 1, or 0.1 in `test` only. */
  readonly timeScale: (typeof TIME_SCALES)[number];
}

/** The environment as start-up reads it. */
export type SessionPrivacyEnv = Readonly<Record<string, string | undefined>>;

const present = (env: SessionPrivacyEnv, name: string) => (env[name] ?? "") !== "";

function readBetaEnabled(env: SessionPrivacyEnv, profile: BuildProfile): Result<boolean> {
  const raw = env[BETA_ENABLED_ENV] ?? "";
  if (raw === "" || raw === "false") return ok(false);
  if (raw !== "true") return fail("VALIDATION_FAILED", `${BETA_ENABLED_ENV} must be true or false`);
  if (profile !== "test") {
    return fail("VALIDATION_FAILED", `${BETA_ENABLED_ENV} is fixed false outside the test profile`);
  }
  return ok(true);
}

/**
 * Reads the configuration of a running process (ground rules; infrastructure-specification
 * "Secrets"). Refuses, naming the variable only: an unknown process kind; a credential the process
 * does not need; in `launch`, the process's own credential missing (the in-memory stores are never
 * used there, Q3 A); a bad R-02 setting; the beta switch on outside `test`; a time scale other
 * than 1 outside `test`.
 */
export function readSessionPrivacyConfig(
  env: SessionPrivacyEnv,
  profile: BuildProfile,
  kind: ProcessKind,
): Result<SessionPrivacyConfig> {
  if (!(PROCESS_KINDS as readonly string[]).includes(kind)) {
    return fail("VALIDATION_FAILED", "the process kind must be app, worker or operator");
  }
  for (const name of REFUSES[kind]) {
    if (present(env, name)) {
      return fail("VALIDATION_FAILED", `${name} is not needed by the ${kind} process`);
    }
  }
  const own = HOLDS[kind];
  if (profile === "launch" && !present(env, own)) {
    return fail("VALIDATION_FAILED", `${own} must be set in the launch profile`);
  }
  const afterResponse = readAfterResponseMode(env);
  if (!afterResponse.ok) return afterResponse;
  const betaEnabled = readBetaEnabled(env, profile);
  if (!betaEnabled.ok) return betaEnabled;
  const timeScale = readTimeScale(profile, env[TIME_SCALE_ENV]);
  if (!timeScale.ok) return timeScale;
  return ok(
    Object.freeze({
      process: kind,
      profile,
      ...(present(env, own) ? { databaseUrl: env[own]! } : {}),
      afterResponse: afterResponse.value,
      betaEnabled: betaEnabled.value,
      timeScale: timeScale.value,
    }),
  );
}

/** Reads one step's own credential and refuses every other session-privacy credential. */
function readStepUrl(env: SessionPrivacyEnv, own: string, step: string): Result<string> {
  if (!present(env, own)) return fail("VALIDATION_FAILED", `${own} must be set`);
  const others = [
    APP_DATABASE_URL_ENV,
    WORKER_DATABASE_URL_ENV,
    MIGRATION_DATABASE_URL_ENV,
    CHECK_DATABASE_URL_ENV,
    ...(own === CHECK_DATABASE_URL_ENV ? [] : [CHECK_REPLICA_URLS_ENV]),
  ].filter((name) => name !== own);
  for (const name of others) {
    if (present(env, name)) {
      return fail("VALIDATION_FAILED", `${name} is not needed by the ${step} step`);
    }
  }
  return ok(env[own]!);
}

/** Reads the migration credential: the migration step only (cicd-pipeline, migration step). */
export function readMigrationDatabaseUrl(env: SessionPrivacyEnv): Result<string> {
  return readStepUrl(env, MIGRATION_DATABASE_URL_ENV, "migration");
}

/** Reads the check credential: the configuration-check step only (security-design section 4). */
export function readCheckDatabaseUrl(env: SessionPrivacyEnv): Result<string> {
  return readStepUrl(env, CHECK_DATABASE_URL_ENV, "configuration-check");
}

/**
 * Reads the replica connection strings of the configuration check (`launch` only): none when the
 * variable is unset. Refuses an entry that is not a PostgreSQL URL, naming the variable only.
 */
export function readCheckReplicaUrls(env: SessionPrivacyEnv): Result<readonly string[]> {
  const raw = env[CHECK_REPLICA_URLS_ENV] ?? "";
  if (raw.trim() === "") return ok([]);
  const urls = raw.split(",").map((part) => part.trim());
  for (const url of urls) {
    let parsed: URL;
    try {
      parsed = new URL(url);
    } catch {
      return fail(
        "VALIDATION_FAILED",
        `${CHECK_REPLICA_URLS_ENV} holds an entry that is not a URL`,
      );
    }
    if (!["postgres:", "postgresql:"].includes(parsed.protocol)) {
      return fail(
        "VALIDATION_FAILED",
        `${CHECK_REPLICA_URLS_ENV} holds an entry that is not PostgreSQL`,
      );
    }
  }
  return ok(Object.freeze(urls));
}

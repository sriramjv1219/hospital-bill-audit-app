import "@/units/feedback-insights/boundary";
import type { Result } from "@/contracts/types/errors";
import type { BuildProfile } from "@/contracts/server/config/runtimeConfig";
import { fail, ok } from "@/contracts/server/errors/result";

/*
 * The credentials of feedback-insights' owner schema `session_feedback_insights` on the session
 * server (session-privacy security-design sections 3 and 11; infrastructure-specification
 * "Secrets" and "Owner schemas"; session-privacy code-generation Step 19). Each process holds only
 * its own role's credential and refuses the others; values come from the environment only, filled
 * from the platform's secret store, never from a file. A refusal names the variable, never its value.
 *
 * - `app`: the Next.js app, as `session_feedback_insights_app`;
 * - `worker`: the long-lived worker, as `session_feedback_insights_worker`;
 * - `migration`: the owner migration step, as `session_feedback_insights_migrate`.
 *
 * The `test`, `skeleton` and `reader-test` profiles use the in-memory guarded store (Q3 A), so no
 * credential is needed there; `launch` needs the process's own.
 */

/** `session_feedback_insights_app`: the app processes only. */
export const FI_SESSION_APP_URL_ENV = "SESSION_FEEDBACK_INSIGHTS_APP_DATABASE_URL";
/** `session_feedback_insights_worker`: the worker only. */
export const FI_SESSION_WORKER_URL_ENV = "SESSION_FEEDBACK_INSIGHTS_WORKER_DATABASE_URL";
/** `session_feedback_insights_migrate`: the owner migration step only. */
export const FI_SESSION_MIGRATION_URL_ENV = "SESSION_FEEDBACK_INSIGHTS_MIGRATION_DATABASE_URL";

/** The three owner-schema credentials. */
export const FI_SESSION_URL_ENVS = [
  FI_SESSION_APP_URL_ENV,
  FI_SESSION_WORKER_URL_ENV,
  FI_SESSION_MIGRATION_URL_ENV,
] as const;

/** Which process reads the owner-schema configuration. */
export const FI_SESSION_PROCESS_KINDS = ["app", "worker", "migration"] as const;
/** A process kind; the entry point says which, it is never read from the environment. */
export type FeedbackSessionProcess = (typeof FI_SESSION_PROCESS_KINDS)[number];

const HOLDS: Readonly<Record<FeedbackSessionProcess, string>> = {
  app: FI_SESSION_APP_URL_ENV,
  worker: FI_SESSION_WORKER_URL_ENV,
  migration: FI_SESSION_MIGRATION_URL_ENV,
};

/** The profiles that use the in-memory guarded store (Q3 A). */
export const IN_MEMORY_SESSION_PROFILES: readonly BuildProfile[] = [
  "test",
  "skeleton",
  "reader-test",
];

/** The owner-schema configuration of one process. */
export interface FeedbackSessionConfig {
  readonly process: FeedbackSessionProcess;
  readonly profile: BuildProfile;
  /** True in the in-memory profiles: the guarded store is in memory. */
  readonly inMemory: boolean;
  /** This process's own connection string, when set. Never logged. */
  readonly databaseUrl?: string;
}

const present = (env: Readonly<Record<string, string | undefined>>, name: string) =>
  (env[name] ?? "") !== "";

/**
 * Reads the owner-schema configuration. Refuses, naming the variable only: an unknown process
 * kind; a credential of another process; in `launch`, the process's own credential missing.
 */
export function readFeedbackSessionConfig(
  env: Readonly<Record<string, string | undefined>>,
  profile: BuildProfile,
  kind: FeedbackSessionProcess,
): Result<FeedbackSessionConfig> {
  if (!(FI_SESSION_PROCESS_KINDS as readonly string[]).includes(kind)) {
    return fail("VALIDATION_FAILED", "the process kind must be app, worker or migration");
  }
  const own = HOLDS[kind];
  for (const name of FI_SESSION_URL_ENVS) {
    if (name !== own && present(env, name)) {
      return fail("VALIDATION_FAILED", `${name} is not needed by the ${kind} process`);
    }
  }
  const inMemory = IN_MEMORY_SESSION_PROFILES.includes(profile);
  if (!inMemory && !present(env, own)) {
    return fail("VALIDATION_FAILED", `${own} must be set in the ${profile} profile`);
  }
  return ok(
    Object.freeze({
      process: kind,
      profile,
      inMemory,
      ...(present(env, own) ? { databaseUrl: env[own]! } : {}),
    }),
  );
}

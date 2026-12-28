// What the two operator commands share (code-generation Step 35; W14 step 4; BR6.8; NFR3.9,
// NFR7.10, NFR10.1; Infrastructure Design R-09): the output streams, the one log line per run and
// the start-up reading of the operator's configuration. Both commands run from a shell on a worker
// host with the worker credential, have no HTTP route, are safe to repeat, and log only their step,
// counts and outcomes: a session ID is printed only by `stuck-endings`, only to the operator's own
// terminal, never to a log.
import type { ErrorCode, Result } from "@/contracts/types/errors";
import { readBuildProfile, type BuildProfile } from "@/contracts/server/config/runtimeConfig";
import { fail } from "@/contracts/server/errors/result";
import { log } from "@/contracts/server/log/logger";
import {
  readSessionPrivacyConfig,
  SESSION_PRIVACY_ENV_NAMES,
  type SessionPrivacyConfig,
} from "@/units/session-privacy/config";

/** Where a command writes: the operator's terminal. */
export interface OperatorStreams {
  /** Standard output: the listing or the count. */
  out(text: string): void;
  /** Standard error: refusals and failures, never a session ID. */
  err(text: string): void;
}

/** The process's own streams. */
export const processStreams: OperatorStreams = {
  out: (text) => process.stdout.write(text),
  err: (text) => process.stderr.write(text),
};

/** The exit codes: done, the store failed, or the command was refused (usage or rule). */
export const EXIT = Object.freeze({ ok: 0, failed: 1, refused: 2 } as const);

/** The one log line of a command run: its step, counts and outcome code only. */
export function logRun(
  step: "stuck-endings" | "continue-endings",
  fields: { count?: number; processed?: number; failed?: number; code?: ErrorCode },
): void {
  log("session.operator-command", { step, ...fields });
}

/** The operator's start-up: the build profile and the `operator` configuration (worker credential). */
export function readOperatorConfig(
  env: Readonly<Record<string, string | undefined>> = process.env,
): Result<{ profile: BuildProfile; config: SessionPrivacyConfig }> {
  const profile = readBuildProfile(env);
  if (!profile.ok) return profile;
  const config = readSessionPrivacyConfig(env, profile.value, "operator");
  if (!config.ok) return config;
  if (!config.value.databaseUrl) {
    // The in-memory store lives inside another process, so a command needs the PostgreSQL store.
    return fail(
      "VALIDATION_FAILED",
      "the operator commands need SESSION_PRIVACY_WORKER_DATABASE_URL (from the secret store)",
    );
  }
  return { ok: true, value: { profile: profile.value, config: config.value } };
}

/**
 * Removes the session-privacy credentials from this process's environment once they are read, so
 * nothing else the command loads (the stand-in container in the test profiles) can see them.
 */
export function forgetSessionCredentials(env: Record<string, string | undefined> = process.env) {
  for (const name of SESSION_PRIVACY_ENV_NAMES) {
    if (name.endsWith("_DATABASE_URL")) delete env[name];
  }
}

/** The usage line of a command. */
export function usage(streams: OperatorStreams, text: string): number {
  streams.err(`usage: ${text}\n`);
  return EXIT.refused;
}

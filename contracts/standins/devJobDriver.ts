import "server-only";
import {
  startJobDriver,
  type DriverTimers,
  type DueRunner,
  type JobDriver,
} from "@/contracts/server/jobs/jobDriver";
import { readBuildProfile, type ConfigEnv } from "@/contracts/server/config/runtimeConfig";
import {
  processSingleton,
  resetProcessSingleton,
} from "@/contracts/server/config/processSingleton";

/*
 * The job driver for the dev and E2E profile (document-intake code-generation Q11 A, Step 57).
 * Until case-processing's worker adopts the driver (Bolt 31), `instrumentation.ts` starts it once
 * per Next.js server process over the container's JobRunner, so `document-intake-sweep` runs every
 * 5 minutes, and the other registered jobs on their own intervals. It starts only in the Node.js
 * runtime, only in the `skeleton` profile (local development and the Playwright production build),
 * never during `next build`, never in the `launch` profile and never under Jest. The interval is
 * unref'd, so the driver never keeps a process alive on its own.
 */

/** Why the driver did or did not start; the reason is a fixed code, never a value. */
export type DevJobDriverDecision =
  | { readonly start: true }
  | {
      readonly start: false;
      readonly reason: "not-nodejs" | "next-build" | "jest" | "profile";
    };

/** Decides from the environment whether this process runs the dev and E2E job driver. */
export function devJobDriverDecision(env: ConfigEnv): DevJobDriverDecision {
  if (env.NEXT_RUNTIME !== "nodejs") return { start: false, reason: "not-nodejs" };
  if (env.NEXT_PHASE === "phase-production-build") return { start: false, reason: "next-build" };
  if (env.JEST_WORKER_ID !== undefined || env.NODE_ENV === "test") {
    return { start: false, reason: "jest" };
  }
  const profile = readBuildProfile(env);
  if (!profile.ok || profile.value !== "skeleton") return { start: false, reason: "profile" };
  return { start: true };
}

/** Real timers whose interval never keeps the process alive. */
const unrefTimers: DriverTimers = {
  setInterval: (callback, ms) => {
    const handle = setInterval(callback, ms);
    handle.unref();
    return handle;
  },
  clearInterval: (handle) => clearInterval(handle as ReturnType<typeof setInterval>),
};

/** The container's JobRunner, built on the first tick so start-up never builds the container. */
const containerRunner: DueRunner = {
  runDue: async (now) => {
    const { getContainer } = await import("@/contracts/standins/container");
    return getContainer().caseProcessing.runner.runDue(now);
  },
};

/** What tests replace. */
export interface DevJobDriverOptions {
  readonly runner?: DueRunner;
  readonly timers?: DriverTimers;
  readonly intervalMs?: number;
}

const DRIVER_KEY = "dev-job-driver";

/**
 * Starts the driver once per process when the environment allows it, and answers the running
 * driver (the same one on every later call), or `undefined` when it must not run here.
 */
export function startDevJobDriver(
  env: ConfigEnv = process.env,
  options: DevJobDriverOptions = {},
): JobDriver | undefined {
  if (!devJobDriverDecision(env).start) return undefined;
  return processSingleton(DRIVER_KEY, () =>
    startJobDriver(options.runner ?? containerRunner, {
      timers: options.timers ?? unrefTimers,
      ...(options.intervalMs !== undefined ? { intervalMs: options.intervalMs } : {}),
    }),
  );
}

/** Stops the driver, if this process started one, so a later start begins a new one. */
export function stopDevJobDriver(): void {
  const driver = processSingleton<JobDriver | undefined>(DRIVER_KEY, () => undefined);
  driver?.stop();
  resetProcessSingleton(DRIVER_KEY);
}

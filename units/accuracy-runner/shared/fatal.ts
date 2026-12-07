import "server-only";
import { log } from "@/contracts/server/log/logger";
import { registerAccuracyLabels } from "./logLabels";

/*
 * The top-level handlers of the runner's container entry point and of the launcher
 * (security-design.md section 8; NFR8.1; architecture review R-03). An exception thrown in an event
 * callback or a timer, or a promise rejection nobody handles, never reaches Node's default handler,
 * which would print its message and stack trace. Instead one line is logged through the allow-list
 * logger: `accuracy.run.failed` with reason code `internal-error` and the run ID when it is known.
 * The error's message, stack and value are never read. The process then exits with code 1.
 */

/** The process the handlers are registered on, and how it is ended (replaced in tests). */
export interface FatalTarget {
  on(event: "uncaughtException" | "unhandledRejection", listener: () => void): unknown;
  exit(code: number): void;
}

/** Sets the run ID the handlers log, once the entry point knows it. */
export type SetRunId = (runId: string) => void;

/**
 * Registers the handlers for uncaught exceptions and unhandled rejections (security-design.md
 * section 8, NFR8.1). Returns the setter for the run ID they log.
 */
export function installFatalHandlers(
  target: FatalTarget = process,
  initialRunId?: string,
): SetRunId {
  registerAccuracyLabels();
  let runId = initialRunId;
  let ended = false;
  const handle = () => {
    if (ended) return;
    ended = true;
    log("accuracy.run.failed", {
      ...(runId !== undefined ? { runId } : {}),
      reasonCode: "internal-error",
    });
    target.exit(1);
  };
  // The listeners take no argument on purpose: the error is never looked at, so nothing in it can
  // be printed.
  target.on("uncaughtException", () => handle());
  target.on("unhandledRejection", () => handle());
  return (next) => {
    runId = next;
  };
}

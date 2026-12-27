import "server-only";
import { after } from "next/server";
import type { Result } from "@/contracts/types/errors";
import {
  afterResponseMode,
  type AfterResponseMode,
} from "@/contracts/server/config/afterResponseMode";
import { log, logFault } from "@/contracts/server/log/logger";

/*
 * Work after the answer, guarded by the R-02 setting (session-privacy Infrastructure Design R-02;
 * code-generation Step 4). In `available` mode work runs through Next.js `after()`
 * (node_modules/next/dist/docs/01-app/03-api-reference/04-functions/after.md). In `unavailable`
 * mode `after()` is never called, because it throws on a host without `waitUntil`
 * (node_modules/next/dist/server/after/after-context.js); each caller then picks one of two
 * helpers: `afterOrInline` (run before the answer under a cap) or `afterOrDetach` (start, do not
 * wait, register nothing).
 */

/** A piece of work after the answer: its failure is logged and never changes the answer. */
export type AfterTask = () => void | Promise<void | Result<unknown>>;

/** How work is handed to the host; `after()` unless a test supplies its own. */
export type Schedule = (task: () => void | Promise<unknown>) => void;

/** The options every helper takes; tests inject the mode and the scheduler. */
export interface AfterOptions {
  readonly mode?: AfterResponseMode;
  readonly schedule?: Schedule;
}

/**
 * Runs `task`, logging a thrown fault as `unit.fault` and a failed `Result` as `unit.failure`, so
 * no failure inside work after the answer escapes (security-design section 5).
 */
async function guarded(task: AfterTask): Promise<void> {
  try {
    const result = await task();
    if (result && typeof result === "object" && "ok" in result && !result.ok) {
      log("unit.failure", { code: result.error.code, step: "after-response" });
    }
  } catch (error) {
    logFault("unit.fault", error, { step: "after-response" });
  }
}

/** True when `error` is `after()` refusing because it was called outside a request scope. */
function outsideRequestScope(error: unknown): boolean {
  return error instanceof Error && error.message.includes("outside a request scope");
}

/**
 * Runs `task` once the response has been sent. Used by the processing routes to flush
 * case-processing's call counts when a minute has passed since the last flush (case-processing
 * code-generation Step 45; Infrastructure Design review-02 R-16 via Q4 A).
 *
 * - `available`: through `after()`. Outside a request scope (a route handler called directly, as
 *   the route tests do) `after()` throws; the task then runs at once, so the work is never dropped.
 *   Any other error is thrown.
 * - `unavailable`: `after()` is never called; the task runs at once, before the answer.
 */
export function afterResponse(
  task: () => void | Promise<unknown>,
  schedule: Schedule = after,
  mode: AfterResponseMode = afterResponseMode(),
): void {
  if (mode === "unavailable") {
    void task();
    return;
  }
  try {
    schedule(task);
  } catch (error) {
    if (!outsideRequestScope(error)) throw error;
    void task();
  }
}

/**
 * The outcome hook's helper (R-02). `available`: the task runs through `after()` and this answers
 * at once, so it adds no time to the answer. `unavailable`: the task runs before the answer, for at
 * most `capMs`; on the cap it is dropped (not awaited further) and logged as `unit.failure` with
 * `TIMED_OUT`. Either way a failure inside the task never reaches the caller.
 */
export async function afterOrInline(
  task: AfterTask,
  options: AfterOptions & { readonly capMs: number },
): Promise<void> {
  const mode = options.mode ?? afterResponseMode();
  if (mode === "available") {
    afterResponse(() => guarded(task), options.schedule ?? after, "available");
    return;
  }
  const capMs = Math.max(0, Math.floor(options.capMs));
  let timer: ReturnType<typeof setTimeout> | undefined;
  const capped = new Promise<"capped">((resolve) => {
    timer = setTimeout(() => resolve("capped"), capMs);
  });
  try {
    const finished = await Promise.race([guarded(task).then(() => "done" as const), capped]);
    if (finished === "capped") log("unit.failure", { code: "TIMED_OUT", step: "after-response" });
  } finally {
    clearTimeout(timer);
  }
}

/**
 * The helper for ending attempts already in flight (R-02). `available`: the task runs through
 * `after()`, so the host lets it finish after the answer. `unavailable`: the task is started and
 * not awaited, and nothing is registered with the host; if the host stops the process first, the
 * claim expires and the sweep continues the work (infrastructure-specification "App host
 * settings").
 */
export function afterOrDetach(task: AfterTask, options: AfterOptions = {}): void {
  const mode = options.mode ?? afterResponseMode();
  if (mode === "available") {
    afterResponse(() => guarded(task), options.schedule ?? after, "available");
    return;
  }
  void guarded(task);
}

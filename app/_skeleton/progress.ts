// Progress polling for the progress screen (D-CD2): every 3 seconds, read-only, stopping
// once the report is ready, the job has ended, or a call fails.
import type { ApiFailure, ApiResult } from "./api";

/** The poll interval the contract fixes (D-CD2). */
export const POLL_INTERVAL_MS = 3000;

/** The C1 Progress shape, as the screen reads it. */
export interface ProgressView {
  readonly jobState: "queued" | "running" | "completed" | "failed" | "timed-out" | "cancelled";
  readonly steps: readonly { readonly step: string; readonly state: string }[];
  readonly reportReady: boolean;
  readonly firstLookReady: boolean;
  readonly tooLong: boolean;
  readonly failedPages: number;
}

const ENDED_STATES: ReadonlySet<string> = new Set([
  "completed",
  "failed",
  "timed-out",
  "cancelled",
]);

/** True when polling should stop for this progress. */
export function isFinished(progress: ProgressView): boolean {
  return progress.reportReady || ENDED_STATES.has(progress.jobState);
}

export interface PollOptions {
  readonly fetchProgress: () => Promise<ApiResult<ProgressView>>;
  readonly onProgress: (progress: ProgressView) => void;
  readonly onError: (failure: ApiFailure) => void;
  readonly intervalMs?: number;
  readonly schedule?: (run: () => void, ms: number) => unknown;
  readonly cancelSchedule?: (handle: unknown) => void;
}

/**
 * Starts polling at once, then every `intervalMs`. Returns a function that stops it; no
 * call is made after that.
 */
export function startPolling(options: PollOptions): () => void {
  const interval = options.intervalMs ?? POLL_INTERVAL_MS;
  const schedule = options.schedule ?? ((run, ms) => setTimeout(run, ms));
  const cancel = options.cancelSchedule ?? ((handle) => clearTimeout(handle as number));
  let stopped = false;
  let handle: unknown;

  const tick = async () => {
    if (stopped) return;
    const result = await options.fetchProgress();
    if (stopped) return;
    if (!result.ok) {
      stopped = true;
      options.onError(result);
      return;
    }
    options.onProgress(result.data);
    if (isFinished(result.data)) {
      stopped = true;
      return;
    }
    handle = schedule(() => void tick(), interval);
  };

  void tick();
  return () => {
    stopped = true;
    if (handle !== undefined) cancel(handle);
  };
}

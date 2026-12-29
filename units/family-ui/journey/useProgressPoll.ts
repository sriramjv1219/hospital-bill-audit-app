"use client";
// The one progress poll of a tab (BR5.1; NFR2.1 to NFR2.3, NFR11.9; performance design section 7).
// It lives in `JourneyProvider`, so the progress screen and the report screen's wait share it. It
// reads `GET /progress` every 3 s while the page is visible and the job is queued or running,
// stops when the page is hidden or the job ends, reads once on return to view, and waits 10 s
// after a 429. Reads are never closer than 3 s, so it never passes 20 reads a minute.
import { useEffect, useRef } from "react";
import type { Progress } from "@/contracts/types/shapes";

/** The poll interval (D-CD2). */
export const POLL_INTERVAL_MS = 3_000;
/** The wait after a 429 on the poll (BR5.1). */
export const POLL_RATE_LIMIT_WAIT_MS = 10_000;

/** The outcome of one progress read. */
export type ProgressRead =
  | { readonly kind: "progress"; readonly progress: Progress }
  | { readonly kind: "rate-limited" }
  | { readonly kind: "not-found" }
  | { readonly kind: "failed"; readonly code: string };

/** True while a job is still running, so the poll goes on. */
export function isActive(job: Progress | undefined): boolean {
  return job?.jobState === "queued" || job?.jobState === "running";
}

/** One read of progress into the store. */
export interface ProgressReader {
  (): Promise<ProgressRead>;
}

/** What the poll needs: the read, the clock and the timer functions (tests fake them). */
export interface PollDeps {
  readonly read: ProgressReader;
  readonly now?: () => number;
}

/** A started poll: `stop()` cancels the next read; no read is sent after it. */
export interface ProgressPoll {
  stop(): void;
}

let lastReadAt = Number.NEGATIVE_INFINITY;

/** Forgets the time of the last read (tests, and a fresh tab). */
export function resetPollClock(): void {
  lastReadAt = Number.NEGATIVE_INFINITY;
}

/**
 * Starts the poll. `immediate` reads at once (the return to view), else after one interval. A read
 * whose answer ends the job stops nothing by itself: the owner stops the poll when the store's
 * job is no longer active.
 */
export function startProgressPoll(deps: PollDeps, immediate: boolean): ProgressPoll {
  const now = deps.now ?? (() => Date.now());
  let stopped = false;
  let timer: ReturnType<typeof setTimeout> | undefined;

  const schedule = (ms: number) => {
    if (stopped) return;
    const gap = Math.max(ms, lastReadAt + POLL_INTERVAL_MS - now());
    timer = setTimeout(() => void tick(), gap);
  };

  const tick = async () => {
    if (stopped) return;
    lastReadAt = now();
    const result = await deps.read();
    if (stopped) return;
    if (result.kind === "rate-limited") return schedule(POLL_RATE_LIMIT_WAIT_MS);
    if (result.kind === "not-found") return;
    if (result.kind === "progress" && !isActive(result.progress)) return;
    schedule(POLL_INTERVAL_MS);
  };

  schedule(immediate ? 0 : POLL_INTERVAL_MS);
  return {
    stop() {
      stopped = true;
      if (timer !== undefined) clearTimeout(timer);
    },
  };
}

/** True while the document is visible (jsdom and old browsers count as visible). */
function documentVisible(): boolean {
  return typeof document === "undefined" || document.visibilityState !== "hidden";
}

/**
 * The provider's poll: runs while `job` is queued or running and the page is visible. `listen`
 * is the provider's page-event registry, so the poll follows `visibilitychange`.
 */
export function useProgressPoll(
  job: Progress | undefined,
  read: ProgressReader,
  listen: (event: "visibilitychange", handler: (e: Event) => void) => () => void,
): void {
  const active = isActive(job);
  const readRef = useRef(read);
  useEffect(() => {
    readRef.current = read;
  }, [read]);

  useEffect(() => {
    if (!active) return;
    let poll: ProgressPoll | undefined = documentVisible()
      ? startProgressPoll({ read: () => readRef.current() }, false)
      : undefined;
    const remove = listen("visibilitychange", () => {
      poll?.stop();
      poll = documentVisible()
        ? startProgressPoll({ read: () => readRef.current() }, true)
        : undefined;
    });
    return () => {
      remove();
      poll?.stop();
    };
  }, [active, listen]);
}

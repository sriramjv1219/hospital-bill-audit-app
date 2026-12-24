// A processing job's state machine (functional-spec.md section 6; code-generation Step 7). Pure.
// A job starts `queued` or `held`; a held job takes later changes into itself and is queued or
// cancelled with the job in front; a running job ends completed, failed, timed-out or cancelled, or
// goes back to `queued` once after a lost lease. The four final states never change again.
import "@/units/case-processing/boundary";
import type { JobState } from "@/units/case-processing/model/records";

/** The final states: a job in one never changes again (entities.md constraints). */
export const FINAL_STATES: ReadonlySet<JobState> = new Set([
  "completed",
  "failed",
  "timed-out",
  "cancelled",
]);

/** The states in which a job is in the queue or on a worker (BR2.1: at most one per session). */
export const ACTIVE_STATES: ReadonlySet<JobState> = new Set(["queued", "running"]);

/** The states in which a report counts as being prepared (BR6.3). */
export const PREPARING_STATES: ReadonlySet<JobState> = new Set(["held", "queued", "running"]);

/** True for a final state. */
export function isFinal(state: JobState): boolean {
  return FINAL_STATES.has(state);
}

/** The states a new job may start in. */
export const INITIAL_STATES: ReadonlySet<JobState> = new Set(["queued", "held"]);

/**
 * The allowed transitions (functional-spec.md section 6). `held -> held` is a merge;
 * `running -> running` is a step done or a lease renewed; `running -> queued` is the one resume
 * after a lost lease (BR5.2).
 */
export const TRANSITIONS: Readonly<Record<JobState, ReadonlySet<JobState>>> = Object.freeze({
  held: new Set<JobState>(["held", "queued", "cancelled"]),
  queued: new Set<JobState>(["running", "cancelled"]),
  running: new Set<JobState>([
    "running",
    "completed",
    "failed",
    "timed-out",
    "cancelled",
    "queued",
  ]),
  completed: new Set<JobState>(),
  failed: new Set<JobState>(),
  "timed-out": new Set<JobState>(),
  cancelled: new Set<JobState>(),
});

/** True when a job may go from `from` to `to`; `from` null is a new job. */
export function canTransition(from: JobState | null, to: JobState): boolean {
  if (from === null) return INITIAL_STATES.has(to);
  return TRANSITIONS[from].has(to);
}

/**
 * The queue order (BR2.4): the oldest `queuedAt` first, ties by `jobId`; jobs never queued (held)
 * come last. There is no other ordering: no urgent lane, no preference for a waiting session.
 */
export function byQueueOrder(
  a: { readonly queuedAt?: number; readonly jobId: string },
  b: { readonly queuedAt?: number; readonly jobId: string },
): number {
  const qa = a.queuedAt ?? Number.MAX_SAFE_INTEGER;
  const qb = b.queuedAt ?? Number.MAX_SAFE_INTEGER;
  return qa - qb || (a.jobId < b.jobId ? -1 : a.jobId > b.jobId ? 1 : 0);
}

// The column grants of the two roles (security-design section 1; NFR7.2; code-generation Step 9),
// in one place. The database enforces them for the PostgreSQL store (migration 0001 grants exactly
// these columns); the in-memory store checks a write against the same lists, so a decision that
// would be refused in production is refused in every unit test too.
import "@/units/case-processing/boundary";
import type {
  JobField,
  JobPatch,
  SessionField,
  SessionPatch,
  StoreActor,
} from "@/units/case-processing/store/store";

/** Job columns `cp_operations` may update (the app, the lease check). */
export const OPERATIONS_JOB_FIELDS: ReadonlySet<JobField> = new Set<JobField>([
  "state",
  "fromStep",
  "onlyFileIds",
  "queuedAt",
  "finishedAt",
  "stopRequested",
  "leaseToken",
  "leaseHolder",
  "leaseExpiresAt",
  "resumeCount",
  "steps",
  "currentStep",
  "pagesAnswered",
  "failedPages",
  "failureCode",
  "originalsReleased",
  "releaseMarker",
  "recordedEnd",
  "requeuedAt",
]);

/** Job columns `cp_job` may update on the job it holds (the worker). Never `stopRequested`. */
export const WORKER_JOB_FIELDS: ReadonlySet<JobField> = new Set<JobField>([
  "state",
  "startedAt",
  "finishedAt",
  "steps",
  "currentStep",
  "leaseHolder",
  "leaseToken",
  "leaseExpiresAt",
  "runFileIds",
  "pagesAnswered",
  "failedPages",
  "hasPhotoPages",
  "checkRunId",
  "runPurpose",
  "findingsRevision",
  "ruleLibraryVersion",
  "failureCode",
  "originalsReleased",
  "releaseMarker",
  "recordedEnd",
]);

/** Job columns `cp_job` may update on the session's held job only (W3 step 9; BR2.9). */
export const WORKER_HELD_JOB_FIELDS: ReadonlySet<JobField> = new Set<JobField>([
  "state",
  "queuedAt",
  "requeuedAt",
  "fromStep",
  "onlyFileIds",
  "finishedAt",
]);

/** SessionProcessing columns each role may update; the store raises `revision` itself. */
export const SESSION_FIELDS: Readonly<Record<StoreActor, ReadonlySet<SessionField>>> = {
  operations: new Set<SessionField>(["photoPagesSeen", "idleSince", "idleMs"]),
  job: new Set<SessionField>([
    "ruleLibraryVersion",
    "rulesFromFallback",
    "photoPagesSeen",
    "firstLookReadyAt",
    "reportReadyAt",
    "idleSince",
    "idleMs",
  ]),
};

/** The patch's keys that set or clear something. */
export function patchKeys<P extends object>(patch: P): (keyof P)[] {
  return (Object.keys(patch) as (keyof P)[]).filter((key) => patch[key] !== undefined);
}

/** The first field of `patch` outside `allowed`, if any. */
export function fieldOutside<K extends string>(
  patch: Partial<Record<K, unknown>>,
  allowed: ReadonlySet<K>,
): K | undefined {
  return patchKeys(patch).find((key) => !allowed.has(key as K)) as K | undefined;
}

/** The job columns a role may write on a job: its own (fenced) one, or the session's held one. */
export function jobFieldsFor(actor: StoreActor, target: "own" | "held"): ReadonlySet<JobField> {
  if (actor === "operations") return OPERATIONS_JOB_FIELDS;
  return target === "own" ? WORKER_JOB_FIELDS : WORKER_HELD_JOB_FIELDS;
}

/** True when `patch` stays inside what `actor` may write on that job. */
export function jobPatchAllowed(
  actor: StoreActor,
  target: "own" | "held",
  patch: JobPatch,
): boolean {
  return fieldOutside(patch, jobFieldsFor(actor, target)) === undefined;
}

/** True when `patch` stays inside what `actor` may write on SessionProcessing. */
export function sessionPatchAllowed(actor: StoreActor, patch: SessionPatch): boolean {
  return fieldOutside(patch, SESSION_FIELDS[actor]) === undefined;
}

/** Applies a patch to a record: a value sets the field, `null` clears it, `undefined` leaves it. */
export function applyPatch<T extends object>(record: T, patch: object): T {
  const next = { ...record } as Record<string, unknown>;
  for (const [key, value] of Object.entries(patch)) {
    if (value === undefined) continue;
    if (value === null) delete next[key];
    else next[key] = value;
  }
  return next as T;
}

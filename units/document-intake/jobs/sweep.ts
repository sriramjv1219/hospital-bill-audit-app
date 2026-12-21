// W16 `document-intake-sweep`, LC-8 (code-generation Steps 57 and 58; BR9.1 to BR9.4; NFR3.9,
// NFR14.7, NFR18.1; reliability-design sections 3 and 9; security-design section 12; R-04, R-12).
// A `ScheduledJob` every 5 minutes. case-processing's worker registers it from Bolt 31; until then
// the contracts job driver runs it in the dev and E2E profile (Q11). One run:
//   1. takes the 200 oldest sessions with records and asks `SessionLiveness` for each: `ended` runs
//      the session deletion, `unavailable` (any error, or no liveness wired) leaves the session;
//   2. over every session: deletes the bytes of any file whose last write is more than 24 hours
//      ago and refuses it TIMED_OUT, with `alert.document-intake.stale-original` and the count
//      (BR9.3); resets cuts stuck in `splitting` for more than 2 minutes with no renderer call
//      under way, by their attempt (BR9.4); and finishes `cleanupPending` files by deleting their
//      reverted attempts' keys and lowering the attempt number (R-04);
//   3. lists the area and deletes every key no record needs: a key left by a delete that failed
//      (removed, refused or released files, a complete file's chunks, an original not kept for the
//      beta, a part of another attempt), and a key with no record once its session is ended or the
//      object is more than 24 hours old;
//   4. expires rate-count rows, renderer tickets and arrival rows;
//   5. sets the health gauges and the files-by-state gauge, and logs counts only.
// Every write goes through the session lock, conditional on the state read, so a run never
// overtakes a call under way; a run that cannot read the store fails whole, and the job runner
// raises `alert.scheduled-job-failed`.
import "@/units/document-intake/boundary";
import type { Result } from "@/contracts/types/errors";
import type { FileId, SessionId } from "@/contracts/types/ids";
import type { ScheduledJob, SessionLiveness } from "@/contracts/types/interfaces/c6";
import { ok } from "@/contracts/server/errors/result";
import { raiseAlert } from "@/contracts/server/log/alerts";
import { BETA_OFF, keepsOriginal } from "@/units/document-intake/deletion/beta";
import type { StoredObject } from "@/units/document-intake/files/byteStore";
import { KEY_ROOT, parseKey, partKey } from "@/units/document-intake/files/keys";
import type { IntakeFile } from "@/units/document-intake/model/records";
import type { IntakeExpirer } from "@/units/document-intake/jobs/expiry";
import type { IntakeSweepStore } from "@/units/document-intake/store/store";
import {
  logFilesByState,
  logGauges,
  logSweep,
  type DeletionKind,
  type SweepCounts,
} from "@/units/document-intake/telemetry/events";
import { deleteKeys, keysOfFile, type IntakeDeps } from "@/units/document-intake/uploads/context";

/** The job's name, as the runner and the alerts know it (CN-DI2 step name). */
export const SWEEP_JOB_NAME = "document-intake-sweep";
/** Every 5 minutes (BR9.1). */
export const SWEEP_INTERVAL_SECONDS = 300;
/** Sessions asked about in one run (reliability-design section 9, step 1). */
export const SWEEP_SESSION_LIMIT = 200;
/** Files handled in one run; the rest wait for the next. */
export const SWEEP_FILE_LIMIT = 1_000;
/** Sessions of the area's listing handled in one run; the rest wait for the next. */
export const SWEEP_LISTED_SESSION_LIMIT = 1_000;
/** The 24-hour cap on any byte (BR9.3). */
export const BYTE_CAP_MS = 24 * 60 * 60_000;
/** A cut is stuck after this long in `splitting` (BR9.4). */
export const STUCK_CUT_MS = 2 * 60_000;

/** What the clean-up job reads and calls beside the unit's own parts. */
export interface SweepDeps extends IntakeDeps {
  readonly sweepStore: IntakeSweepStore;
  /** session-privacy's liveness (CN-DI4); with none wired every session is `unavailable`. */
  readonly liveness?: SessionLiveness;
  readonly expirer?: IntakeExpirer;
  /** Whether a renderer call holds a permit for the file now (BR9.4). */
  readonly rendering?: { holdsPermit(fileId: FileId): Promise<boolean> };
  /** The area's planned quota, for the 80% gauge (observability-design section 2). */
  readonly quotaBytes?: number;
  /** Runs W15 for an ended session, through the unit's own operation (its call line included). */
  deleteSession(sessionId: SessionId): Promise<Result<{ deleted: true }>>;
}

type Counts = { -readonly [K in keyof SweepCounts]: number };

const zero = (): Counts => ({
  sessionsExamined: 0,
  sessionsDeleted: 0,
  filesPastCap: 0,
  cutsReset: 0,
  cleanupsDone: 0,
  strayKeysDeleted: 0,
  rowsExpired: 0,
});

/** The states in which a file holds no stored bytes (functional-spec section 6). */
const WITHOUT_BYTES: readonly IntakeFile["uploadState"][] = ["refused", "removed", "released"];

/** The keys of one cut attempt (1 to 5): its 60 possible parts. */
function attemptKeys(file: Pick<IntakeFile, "sessionId" | "fileId">, attempt: number): string[] {
  return Array.from({ length: 60 }, (_, i) => partKey(file.sessionId, file.fileId, attempt, i + 1));
}

const isLiveWord = async (liveness: SessionLiveness | undefined, sessionId: SessionId) => {
  if (!liveness) return "unavailable" as const;
  try {
    const answer = await liveness.isLive(sessionId);
    return answer.ok ? answer.value : ("unavailable" as const);
  } catch {
    return "unavailable" as const;
  }
};

/** Step 1: ended sessions are deleted; any other answer leaves the session. */
async function endedSessions(deps: SweepDeps, counts: Counts): Promise<Result<void>> {
  const sessions = await deps.sweepStore.sweepSessions(SWEEP_SESSION_LIMIT);
  if (!sessions.ok) return sessions;
  for (const sessionId of sessions.value) {
    counts.sessionsExamined += 1;
    if ((await isLiveWord(deps.liveness, sessionId)) !== "ended") continue;
    const deleted = await deps.deleteSession(sessionId);
    if (deleted.ok) counts.sessionsDeleted += 1;
  }
  return ok(undefined);
}

/** Step 2a (BR9.3): the bytes go first, then the file is refused TIMED_OUT, if unchanged. */
async function capFile(deps: SweepDeps, file: IntakeFile): Promise<boolean> {
  const deleted = await deleteKeys(deps, keysOfFile(file), "cap");
  if (!deleted.ok) return false;
  const refused = await deps.store.withSessionLock(file.sessionId, {}, async (tx) => {
    const checklist = await tx.checklist();
    // A session being deleted is finished by its own deletion.
    if (checklist?.deletionStartedAt !== undefined) return ok(false);
    const updated = await tx.updateFile(
      file.fileId,
      {
        uploadState: "refused",
        refusalCode: "TIMED_OUT",
        splitStartedAt: undefined,
        chunkWriteStartedAt: undefined,
        cleanupPending: false,
      },
      { states: [file.uploadState], splitAttempt: file.splitAttempt },
    );
    return ok(updated !== undefined);
  });
  return refused.ok && refused.value;
}

/**
 * Step 2b (BR9.4; reliability-design section 3): back to `receiving` with its pages gone, only
 * while still `splitting` at the same attempt; the attempt's keys go after the commit. The attempt
 * number stays, so a crashed cut counts. A failed key delete marks `cleanupPending` (R-04).
 */
async function resetStuckCut(deps: SweepDeps, file: IntakeFile): Promise<boolean> {
  if (await deps.rendering?.holdsPermit(file.fileId)) return false;
  const attempt = file.splitAttempt;
  const reset = await deps.store.withSessionLock(file.sessionId, {}, async (tx) => {
    const checklist = await tx.checklist();
    if (checklist?.deletionStartedAt !== undefined) return ok(false);
    const updated = await tx.updateFile(
      file.fileId,
      { uploadState: "receiving", pageCount: undefined, splitStartedAt: undefined },
      { states: ["splitting"], splitAttempt: attempt },
    );
    if (!updated) return ok(false);
    await tx.deletePagesOf(file.fileId);
    return ok(true);
  });
  if (!reset.ok || !reset.value) return false;
  if (attempt >= 1) {
    const deleted = await deleteKeys(deps, attemptKeys(file, attempt), "stuck-reset");
    if (!deleted.ok) {
      await deps.store.withSessionLock(file.sessionId, {}, async (tx) => {
        await tx.updateFile(
          file.fileId,
          { cleanupPending: true },
          { states: ["receiving"], splitAttempt: attempt },
        );
        return ok(undefined);
      });
    }
  }
  return true;
}

/**
 * Step 2c (R-04): a reverted cut whose attempt keys could not be deleted. The keys of every attempt
 * up to the recorded one go, but the committed attempt of a complete file; then, only if the file
 * is unchanged, `cleanupPending` is cleared and, for a file waiting to be cut again, the attempt
 * number is lowered by one, so the platform failure does not use up an attempt.
 */
async function finishCleanup(deps: SweepDeps, file: IntakeFile): Promise<boolean> {
  if (file.uploadState === "splitting") return false;
  const top = file.splitAttempt;
  const keep = file.uploadState === "complete" ? top : 0;
  const keys: string[] = [];
  for (let a = 1; a <= top; a += 1) if (a !== keep) keys.push(...attemptKeys(file, a));
  if (keys.length > 0) {
    const deleted = await deleteKeys(deps, keys, "stuck-reset");
    if (!deleted.ok) return false;
  }
  const waiting = file.uploadState === "receiving" || file.uploadState === "locked";
  const done = await deps.store.withSessionLock(file.sessionId, {}, async (tx) => {
    const updated = await tx.updateFile(
      file.fileId,
      {
        cleanupPending: false,
        ...(waiting && top >= 1 ? { splitAttempt: top - 1 } : {}),
      },
      { states: [file.uploadState], splitAttempt: top },
    );
    return ok(updated !== undefined);
  });
  return done.ok && done.value;
}

/** Step 2 over every session, file by file. */
async function sweepFiles(deps: SweepDeps, counts: Counts, now: number): Promise<Result<void>> {
  const files = await deps.sweepStore.sweepFiles({
    lastWriteBefore: now - BYTE_CAP_MS,
    splitStartedBefore: now - STUCK_CUT_MS,
    limit: SWEEP_FILE_LIMIT,
  });
  if (!files.ok) return files;
  for (const file of files.value) {
    const pastCap =
      !WITHOUT_BYTES.includes(file.uploadState) && now - file.lastWriteAt > BYTE_CAP_MS;
    if (pastCap) {
      if (await capFile(deps, file)) counts.filesPastCap += 1;
      continue;
    }
    const stuck =
      file.uploadState === "splitting" &&
      file.splitStartedAt !== undefined &&
      now - file.splitStartedAt > STUCK_CUT_MS;
    if (stuck) {
      if (await resetStuckCut(deps, file)) counts.cutsReset += 1;
      continue;
    }
    if (file.cleanupPending && (await finishCleanup(deps, file))) counts.cleanupsDone += 1;
  }
  return ok(undefined);
}

const ATTEMPT_OF = /\/a([1-5])\/p\d{1,2}$/;

/** Why a listed key is no longer needed, as a deletion kind, or `undefined` to keep it. */
async function strayKind(
  deps: SweepDeps,
  object: StoredObject,
  file: IntakeFile | undefined,
  sessionEnded: () => Promise<boolean>,
  now: number,
): Promise<DeletionKind | undefined> {
  const parsed = parseKey(object.key);
  if (!file) {
    if (now - object.storedAt > BYTE_CAP_MS) return "cap";
    if (parsed && (await sessionEnded())) return "session";
    return undefined;
  }
  if (file.uploadState === "removed") return "removal";
  if (file.uploadState === "refused") return "refusal";
  if (file.uploadState === "released") return "release";
  if (file.uploadState !== "complete" || !parsed) return undefined;
  if (parsed.kind === "chunk") return "release";
  if (parsed.kind === "original") {
    return (await keepsOriginal(deps.beta ?? BETA_OFF, file)) ? undefined : "release";
  }
  const attempt = Number(ATTEMPT_OF.exec(object.key)?.[1]);
  return attempt !== file.splitAttempt ? "stuck-reset" : undefined;
}

/** What the listing found: bytes held and the oldest byte left after the run's deletions. */
interface AreaGauges {
  readonly listed: boolean;
  readonly bytesHeld: number;
  readonly oldestByteAgeS: number;
}

/** Step 3: keys no record needs, from the area's listing (the worker credential). */
async function strayKeys(deps: SweepDeps, counts: Counts, now: number): Promise<AreaGauges> {
  const listed = await deps.bytes.listObjects(`${KEY_ROOT}/`);
  if (!listed.ok) return { listed: false, bytesHeld: 0, oldestByteAgeS: 0 };
  const bySession = new Map<string, StoredObject[]>();
  const orphans: StoredObject[] = [];
  for (const object of listed.value) {
    const parsed = parseKey(object.key);
    if (!parsed) {
      orphans.push(object);
      continue;
    }
    const list = bySession.get(parsed.sessionId) ?? [];
    list.push(object);
    bySession.set(parsed.sessionId, list);
  }
  const kept: StoredObject[] = [];
  // Keys outside the layout belong to no record: they go once older than the cap.
  for (const object of orphans) {
    if (now - object.storedAt > BYTE_CAP_MS) {
      const deleted = await deleteKeys(deps, [object.key], "cap");
      if (deleted.ok) {
        counts.strayKeysDeleted += 1;
        continue;
      }
    }
    kept.push(object);
  }
  let handled = 0;
  for (const [sessionId, objects] of bySession) {
    if (handled >= SWEEP_LISTED_SESSION_LIMIT) {
      kept.push(...objects);
      continue;
    }
    handled += 1;
    const sid = sessionId as SessionId;
    const files = await deps.store.read(sid, async (r) => ok(await r.files()));
    if (!files.ok) {
      kept.push(...objects);
      continue;
    }
    const byId = new Map(files.value.map((f) => [f.fileId, f]));
    let ended: boolean | undefined;
    const sessionEnded = async () => {
      ended ??= (await isLiveWord(deps.liveness, sid)) === "ended";
      return ended;
    };
    const groups = new Map<DeletionKind, string[]>();
    for (const object of objects) {
      const fileId = parseKey(object.key)!.fileId;
      const kind = await strayKind(deps, object, byId.get(fileId), sessionEnded, now);
      if (!kind) {
        kept.push(object);
        continue;
      }
      groups.set(kind, [...(groups.get(kind) ?? []), object.key]);
    }
    for (const [kind, keys] of groups) {
      const deleted = await deleteKeys(deps, keys, kind);
      if (deleted.ok) counts.strayKeysDeleted += keys.length;
      else kept.push(...objects.filter((o) => keys.includes(o.key)));
    }
  }
  const bytesHeld = kept.reduce((sum, o) => sum + o.sizeBytes, 0);
  const oldest = kept.reduce((min, o) => Math.min(min, o.storedAt), now);
  return {
    listed: true,
    bytesHeld,
    oldestByteAgeS: Math.max(0, Math.floor((now - oldest) / 1000)),
  };
}

/** The clean-up job. One instance per process; the job runner never overlaps its runs. */
export class IntakeSweep {
  private lastSuccessAt?: number;

  constructor(private readonly deps: SweepDeps) {}

  /** The job as the contracts job runner registers it (C6 `ScheduledJob`). */
  job(): ScheduledJob {
    return {
      name: SWEEP_JOB_NAME,
      schedule: "every 5 minutes",
      intervalSeconds: SWEEP_INTERVAL_SECONDS,
      run: () => this.run(),
    };
  }

  /** One run; answers how many sessions, files and keys it dealt with. */
  async run(): Promise<Result<{ processed: number }>> {
    const deps = this.deps;
    const startedAt = deps.clock.now();
    const counts = zero();
    const sessions = await endedSessions(deps, counts);
    if (!sessions.ok) return sessions;
    const files = await sweepFiles(deps, counts, deps.clock.now());
    if (!files.ok) return files;
    const area = await strayKeys(deps, counts, deps.clock.now());
    if (deps.expirer) {
      const expired = await deps.expirer.expire(deps.clock.now());
      if (expired.ok) {
        counts.rowsExpired =
          expired.value.rateCounts + expired.value.tickets + expired.value.arrivals;
      }
    }
    const states = await deps.sweepStore.stateCounts();
    if (states.ok) logFilesByState(states.value);
    if (counts.filesPastCap > 0) {
      raiseAlert("alert.document-intake.stale-original", {
        step: SWEEP_JOB_NAME,
        count: counts.filesPastCap,
      });
    }
    const now = deps.clock.now();
    logGauges({
      oldestByteAgeS: area.oldestByteAgeS,
      filesPastCap: counts.filesPastCap,
      bytesHeld: area.bytesHeld,
      ...(deps.quotaBytes !== undefined ? { quotaBytes: deps.quotaBytes } : {}),
      ...(this.lastSuccessAt !== undefined
        ? { sinceLastSweepS: Math.floor((now - this.lastSuccessAt) / 1000) }
        : {}),
    });
    logSweep(counts, now - startedAt);
    this.lastSuccessAt = now;
    return ok({
      processed:
        counts.sessionsDeleted +
        counts.filesPastCap +
        counts.cutsReset +
        counts.cleanupsDone +
        counts.strayKeysDeleted,
    });
  }
}

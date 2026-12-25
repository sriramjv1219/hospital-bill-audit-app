// The start-first worker deploy (cicd-pipeline section 6, step 3; Q3 A of Infrastructure Design;
// reliability-design section 5; code-generation Step 49). After the new worker is started, the
// release step waits for its heartbeat row: the new release tag, `started_at` after the deploy
// began, `registered_at` set (every scheduled-job registration succeeded) and `beat_at` under 90 s
// old. The old worker's row has the old release tag, so it can never pass. Only then is the old
// worker sent `SIGTERM` (it drains for up to 300 s and exits). If no such row appears within
// 3 minutes the deploy fails and the old worker keeps running.
//
// The rows are read under `cp_operations`, which has select on `worker_heartbeat` (R-18). Never run
// against a real environment until hosting is decided: the tests use the throwaway store.
import type { Pool } from "pg";
import { FIXED_DURATIONS_MS } from "@/contracts/server/config/processingConfig";

/** A heartbeat row as the step reads it (opaque worker ID, release tag, times in ms). */
export interface HeartbeatRow {
  readonly workerId: string;
  readonly release: string;
  readonly startedAt: number;
  readonly registeredAt?: number;
  readonly beatAt: number;
}

/** What the new worker's row must show. */
export interface NewWorkerExpectation {
  readonly release: string;
  readonly deployStartedAt: number;
  readonly now: number;
  /** The live window, 90 s. */
  readonly liveWindowMs?: number;
}

/** The longest the step waits for the new worker's row (cicd section 6). */
export const NEW_WORKER_WAIT_MS = 3 * 60_000;
/** How often the step reads the rows. */
export const POLL_MS = 5_000;

/** Whether a row is the new worker, registered and beating. */
export function isNewWorkerRow(row: HeartbeatRow, expect: NewWorkerExpectation): boolean {
  const live = expect.liveWindowMs ?? FIXED_DURATIONS_MS.liveWindow;
  return (
    row.release === expect.release &&
    row.startedAt > expect.deployStartedAt &&
    row.registeredAt !== undefined &&
    expect.now - row.beatAt < live
  );
}

/** How the step ended. */
export type StartFirstOutcome =
  | { readonly ok: true; readonly workerId: string; readonly startedAt: number }
  | { readonly ok: false; readonly reason: string };

/** What the step is built with. */
export interface StartFirstDeps {
  readonly release: string;
  readonly deployStartedAt: number;
  readonly readRows: () => Promise<readonly HeartbeatRow[]>;
  /** Sends the old worker its stop signal; called only once the new worker passed. */
  readonly signalOld: () => Promise<void>;
  readonly now: () => number;
  readonly sleep: (ms: number) => Promise<void>;
  readonly waitMs?: number;
  readonly pollMs?: number;
  readonly liveWindowMs?: number;
}

/** Waits for the new worker's row, then signals the old worker; fails the deploy otherwise. */
export async function startFirstDeploy(deps: StartFirstDeps): Promise<StartFirstOutcome> {
  if (!/^[A-Za-z0-9._-]{1,64}$/.test(deps.release))
    return { ok: false, reason: "the release tag is not in the expected form" };
  const waitMs = deps.waitMs ?? NEW_WORKER_WAIT_MS;
  const pollMs = deps.pollMs ?? POLL_MS;
  const giveUpAt = deps.now() + waitMs;
  for (;;) {
    let rows: readonly HeartbeatRow[] = [];
    let readFailed = false;
    try {
      rows = await deps.readRows();
    } catch {
      readFailed = true;
    }
    const now = deps.now();
    const ready = rows.find((row) =>
      isNewWorkerRow(row, {
        release: deps.release,
        deployStartedAt: deps.deployStartedAt,
        now,
        ...(deps.liveWindowMs !== undefined ? { liveWindowMs: deps.liveWindowMs } : {}),
      }),
    );
    if (ready) {
      await deps.signalOld();
      return { ok: true, workerId: ready.workerId, startedAt: ready.startedAt };
    }
    if (now >= giveUpAt) {
      return {
        ok: false,
        reason: readFailed
          ? "the heartbeat rows could not be read; the old worker keeps running"
          : "the new worker's heartbeat row did not appear within 3 minutes; the old worker keeps running",
      };
    }
    await deps.sleep(Math.min(pollMs, giveUpAt - now));
  }
}

/** Reads every heartbeat row; `pool` signs in as `cp_operations`. */
export async function readHeartbeatRows(pool: Pool): Promise<HeartbeatRow[]> {
  const rows = await pool.query<{
    worker_id: string;
    release: string;
    started_at: Date;
    registered_at: Date | null;
    beat_at: Date;
  }>(
    "SELECT worker_id, release, started_at, registered_at, beat_at FROM case_processing.worker_heartbeat",
  );
  return rows.rows.map((r) => ({
    workerId: r.worker_id,
    release: r.release,
    startedAt: r.started_at.getTime(),
    ...(r.registered_at ? { registeredAt: r.registered_at.getTime() } : {}),
    beatAt: r.beat_at.getTime(),
  }));
}

/* istanbul ignore next -- the command-line entry, built with hosting; startFirstDeploy is tested */
if (require.main === module) {
  console.error(
    "case-processing start-first deploy: the host's worker start and stop commands are chosen " +
      "with hosting (OQ2); until then this step runs only in the tests, against the throwaway store.",
  );
  process.exitCode = 1;
}

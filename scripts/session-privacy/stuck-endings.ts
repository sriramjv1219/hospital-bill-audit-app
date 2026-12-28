// stuck-endings (code-generation Step 35; W14 step 4; BR6.7, BR6.8; NFR3.9, NFR7.10, NFR10.1;
// Infrastructure Design R-09): lists the sessions ENDING for 1 hour or more, with when each began
// ending, its reason, its unconfirmed owners and its attempt counts, on standard output only.
//
// The listing carries session IDs, so it runs only by hand at a terminal: without `--count-only`
// the command refuses to run when standard output is not a terminal (a pipe, a file, a CI log).
// `--count-only` prints only the count and is what automation and the post-deploy check use. Run on
// a worker host, as the worker role, with the credential from the secret store:
//   SESSION_PRIVACY_WORKER_DATABASE_URL=... npm run session-privacy:stuck-endings [-- --count-only]
// It reads only, logs only the count, and is safe to repeat.
import { deletionList } from "@/contracts/server/registry/sessionKeyed";
import { PgSessionStore } from "@/units/session-privacy/store/pg/pgStore";
import { createWorkerSessionPool } from "@/units/session-privacy/store/pg/workerClient";
import type { SessionStore, StuckEnding } from "@/units/session-privacy/store/store";
import { ENDING_STUCK_AFTER_MS } from "@/units/session-privacy/sweep/housekeeping";
import {
  EXIT,
  logRun,
  processStreams,
  readOperatorConfig,
  usage,
  type OperatorStreams,
} from "./operator";

/** The most sessions one listing prints. */
export const LISTING_LIMIT = 1_000;

const USAGE = "stuck-endings [--count-only]";

/** What the command runs with. */
export interface StuckEndingsDeps {
  readonly store: Pick<SessionStore, "listStuckEndings" | "countSessions">;
  readonly now: () => number;
  readonly streams: OperatorStreams;
  /** True when standard output is a terminal. */
  readonly isTTY: boolean;
}

/** One listing line: tab-separated, so the operator can read it or paste it into continue-endings. */
export function listingLine(stuck: StuckEnding): string {
  const e = stuck.ending;
  const unconfirmed = deletionList().filter((owner) => !e.ownersConfirmed.includes(owner));
  const owners = Object.entries(stuck.ownerAttempts)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([owner, n]) => `${owner}:${n}`)
    .join(",");
  return [
    stuck.sessionId,
    new Date(e.endingSince).toISOString(),
    e.reason,
    `unconfirmed=${unconfirmed.join(",") || "-"}`,
    `cancel=${e.jobCancelled ? "done" : e.cancelAttempts}`,
    `record=${e.consentedRecordStep}:${e.consentedRecordAttempts}`,
    `owners=${owners || "-"}`,
  ].join("\t");
}

/** Runs the command; answers its exit code. */
export async function stuckEndings(
  args: readonly string[],
  deps: StuckEndingsDeps,
): Promise<number> {
  const countOnly = args.length === 1 && args[0] === "--count-only";
  if (!countOnly && args.length > 0) return usage(deps.streams, USAGE);
  const since = deps.now() - ENDING_STUCK_AFTER_MS;
  if (countOnly) {
    const counted = await deps.store.countSessions(since);
    if (!counted.ok) {
      deps.streams.err(`stuck-endings: the session store did not answer (${counted.error.code})\n`);
      logRun("stuck-endings", { code: counted.error.code });
      return EXIT.failed;
    }
    deps.streams.out(`${counted.value.endingOverHour}\n`);
    logRun("stuck-endings", { count: counted.value.endingOverHour });
    return EXIT.ok;
  }
  if (!deps.isTTY) {
    deps.streams.err(
      "stuck-endings: the listing shows session IDs, so it runs only at a terminal. " +
        "Use --count-only for a count.\n",
    );
    logRun("stuck-endings", { code: "VALIDATION_FAILED" });
    return EXIT.refused;
  }
  const listed = await deps.store.listStuckEndings({ endingSince: since, limit: LISTING_LIMIT });
  if (!listed.ok) {
    deps.streams.err(`stuck-endings: the session store did not answer (${listed.error.code})\n`);
    logRun("stuck-endings", { code: listed.error.code });
    return EXIT.failed;
  }
  deps.streams.out(
    `${listed.value.length} session(s) ENDING for 1 hour or more` +
      `${listed.value.length === LISTING_LIMIT ? ` (the first ${LISTING_LIMIT})` : ""}\n`,
  );
  for (const stuck of listed.value) deps.streams.out(`${listingLine(stuck)}\n`);
  logRun("stuck-endings", { count: listed.value.length });
  return EXIT.ok;
}

/** The command line: the worker's own store, then the command. */
async function main(): Promise<number> {
  const read = readOperatorConfig();
  if (!read.ok) {
    processStreams.err(`stuck-endings: ${read.error.reason}\n`);
    return EXIT.refused;
  }
  const pool = createWorkerSessionPool(read.value.config);
  if (!pool.ok) {
    processStreams.err(`stuck-endings: ${pool.error.reason}\n`);
    return EXIT.refused;
  }
  try {
    return await stuckEndings(process.argv.slice(2), {
      store: new PgSessionStore({ pool: pool.value }),
      now: () => Date.now(),
      streams: processStreams,
      isTTY: process.stdout.isTTY === true,
    });
  } finally {
    await pool.value.pool.end();
  }
}

// tsx runs these files as CommonJS (the package has no "type": "module"), so there is no top-level await.
if (require.main === module) {
  main()
    .then((code) => {
      process.exitCode = code;
    })
    .catch(() => {
      processStreams.err("stuck-endings: failed\n");
      process.exitCode = EXIT.failed;
    });
}

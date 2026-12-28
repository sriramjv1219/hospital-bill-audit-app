// continue-endings (code-generation Step 35; W14 step 4; BR6.6, BR6.8; NFR3.9, NFR7.10; NFR Design
// R-01, R-16): continues stuck endings by hand once the builder has fixed the failing owner, the
// hand-run deletion within 1 day that feedback-insights NFR3.9 asks for.
//
//   continue-endings <session-id>   one session from the stuck-endings listing
//   continue-endings --all          every ENDING session that is due
//
// It takes only a free or expired claim, as every runner does, so it never runs beside the sweep or
// a family request on the same session. It keeps its own worked set, so each session is visited once
// per invocation, and it respects `next_attempt_at`: a session still waiting after a failed attempt
// is left for its time. Each session gets the sweep's per-session budget (15 s) and continues from its
// recorded progress (cancel, the consented record, every unconfirmed owner, the own entries). A
// session that is not ENDING is refused. It prints and logs only counts and outcomes, never an ID,
// and is safe to repeat. Run on a worker host, as the worker role:
//   SESSION_PRIVACY_WORKER_DATABASE_URL=... npm run session-privacy:continue-endings -- --all
import type { SessionId } from "@/contracts/types/ids";
import { ids } from "@/contracts/server/schemas/primitives";
import type { SessionPrivacyUnit } from "@/units/session-privacy";
import type { RunOutcome } from "@/units/session-privacy/ending/endingRunner";
import type { Claim } from "@/units/session-privacy/store/store";
import {
  EXIT,
  forgetSessionCredentials,
  logRun,
  processStreams,
  readOperatorConfig,
  usage,
  type OperatorStreams,
} from "./operator";

const USAGE = "continue-endings <session-id> | --all";

/** What the command runs with: the worker's session-privacy (its store, runner and settings). */
export interface ContinueEndingsDeps {
  readonly unit: Pick<SessionPrivacyUnit, "store" | "runner" | "settings" | "clock">;
  readonly streams: OperatorStreams;
}

/** The outcome counts of one invocation. */
export interface ContinueCounts {
  /** Sessions this invocation worked on. */
  processed: number;
  /** Sessions whose ending finished. */
  deleted: number;
  /** Sessions still waiting for an owner, a cancel or the store. */
  pending: number;
  /** One session's answer when it was not worked on: waiting, held, or already ended. */
  skipped?: "waiting" | "held" | "ended";
}

async function runOne(deps: ContinueEndingsDeps, claim: Claim): Promise<RunOutcome> {
  const now = deps.unit.clock.now();
  const end = now + deps.unit.settings.durations.perSessionBudget;
  return deps.unit.runner.run(claim, { startBy: end, limitBy: end });
}

function tally(counts: ContinueCounts, outcome: RunOutcome): void {
  counts.processed += 1;
  if (outcome.stop === "deleted" || outcome.stop === "gone") counts.deleted += 1;
  else counts.pending += 1;
}

/** One session by its ID. */
async function continueOne(
  deps: ContinueEndingsDeps,
  sessionId: SessionId,
  counts: ContinueCounts,
): Promise<number> {
  const { store, clock, settings } = deps.unit;
  const read = await store.readSession(sessionId);
  if (!read.ok) return failed(deps, read.error.code);
  const view = read.value;
  if (!view) {
    counts.skipped = "ended";
    return EXIT.ok;
  }
  if (view.session.state !== "ENDING") {
    deps.streams.err("continue-endings: that session is not ENDING; nothing was changed\n");
    logRun("continue-endings", { code: "VALIDATION_FAILED" });
    return EXIT.refused;
  }
  const nextAt = view.session.ending?.nextAttemptAt;
  if (nextAt !== undefined && nextAt > clock.now()) {
    counts.skipped = "waiting";
    return EXIT.ok;
  }
  const claimed = await store.claimForRequest(sessionId, {
    now: clock.now(),
    until: clock.now() + settings.durations.claim,
  });
  if (!claimed.ok) return failed(deps, claimed.error.code);
  if (claimed.value.kind === "missing") counts.skipped = "ended";
  else if (claimed.value.kind === "held") counts.skipped = "held";
  else if (claimed.value.kind === "claimed") tally(counts, await runOne(deps, claimed.value.claim));
  return EXIT.ok;
}

/** Every due ENDING session, each once (its own worked set). */
async function continueAll(deps: ContinueEndingsDeps, counts: ContinueCounts): Promise<number> {
  const { store, clock, settings } = deps.unit;
  const worked: SessionId[] = [];
  for (;;) {
    const claimed = await store.claimNextForSweep({
      now: clock.now(),
      until: clock.now() + settings.durations.claim,
      worked,
      dueTolerance: 0,
      neverAttemptedOnly: false,
    });
    if (!claimed.ok) return failed(deps, claimed.error.code);
    if (!claimed.value) return EXIT.ok;
    worked.push(claimed.value.sessionId);
    tally(counts, await runOne(deps, claimed.value));
  }
}

function failed(deps: ContinueEndingsDeps, code: string): number {
  deps.streams.err(`continue-endings: the session store did not answer (${code})\n`);
  return EXIT.failed;
}

/** Runs the command; answers its exit code. */
export async function continueEndings(
  args: readonly string[],
  deps: ContinueEndingsDeps,
): Promise<number> {
  if (args.length !== 1) return usage(deps.streams, USAGE);
  const counts: ContinueCounts = { processed: 0, deleted: 0, pending: 0 };
  let exit: number;
  if (args[0] === "--all") exit = await continueAll(deps, counts);
  else {
    const parsed = ids.SessionId.safeParse(args[0]);
    if (!parsed.success) {
      deps.streams.err(
        "continue-endings: that is not a session ID from the stuck-endings listing\n",
      );
      logRun("continue-endings", { code: "VALIDATION_FAILED" });
      return EXIT.refused;
    }
    exit = await continueOne(deps, parsed.data as SessionId, counts);
    if (exit === EXIT.refused) return exit;
  }
  const skipped = {
    waiting: "it is waiting for its next attempt time; run again later",
    held: "another runner holds it now; run again later",
    ended: "its ending has already finished",
  } as const;
  deps.streams.out(
    counts.skipped
      ? `continue-endings: not continued: ${skipped[counts.skipped]}\n`
      : `continue-endings: continued ${counts.processed}: ${counts.deleted} deleted, ` +
          `${counts.pending} still pending\n`,
  );
  logRun("continue-endings", {
    processed: counts.processed,
    count: counts.deleted,
    failed: counts.pending,
    ...(exit === EXIT.failed ? { code: "STORE_UNAVAILABLE" as const } : {}),
  });
  return exit;
}

/**
 * The command line. The owners' own stores and credentials for `launch` come with the hosting
 * decision (OQ2), as case-processing's worker composition does, so `launch` is refused until then.
 * In the test profiles the owners are the stand-in container's (synthetic, in this process).
 */
async function main(): Promise<number> {
  const read = readOperatorConfig();
  if (!read.ok) {
    processStreams.err(`continue-endings: ${read.error.reason}\n`);
    return EXIT.refused;
  }
  if (read.value.profile === "launch") {
    processStreams.err(
      "continue-endings: the launch composition (each owner's store) is built with hosting (OQ2)\n",
    );
    return EXIT.refused;
  }
  forgetSessionCredentials();
  const { getContainer } = await import("@/contracts/standins/container");
  const { createWorkerSessionPrivacy } = await import("@/units/session-privacy/sweep/workerParts");
  const container = getContainer();
  const parts = createWorkerSessionPrivacy({
    config: read.value.config,
    peers: {
      caseProcessing: container.caseProcessing,
      feedbackInsights: container.feedbackInsights,
      owners: container.owners,
    },
    pool: { allowPlainConnection: read.value.profile === "test" },
  });
  if (!parts.ok) {
    processStreams.err(`continue-endings: ${parts.error.reason}\n`);
    return EXIT.refused;
  }
  try {
    return await continueEndings(process.argv.slice(2), {
      unit: parts.value.unit,
      streams: processStreams,
    });
  } finally {
    await parts.value.close();
    container.shutdown();
  }
}

// tsx runs these files as CommonJS (the package has no "type": "module"), so there is no top-level await.
if (require.main === module) {
  main()
    .then((code) => {
      process.exitCode = code;
    })
    .catch(() => {
      processStreams.err("continue-endings: failed\n");
      process.exitCode = EXIT.failed;
    });
}

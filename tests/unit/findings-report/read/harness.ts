// Publishes synthetic scenarios through the RevisionPublisher into an in-memory store, for the
// read-side tests (findings-report plan Step 18).
import type { SessionId } from "@/contracts/types/ids";
import { ok } from "@/contracts/server/errors/result";
import { RevisionPublisher } from "@/units/findings-report/publish/revisionPublisher";
import { InMemoryReportStore } from "@/units/findings-report/store/inMemoryReportStore";
import { crn, sid } from "@/tests/fixtures/synthetic/findings-report/builders";
import { ALL_TIMELINES, type Scenario } from "@/tests/fixtures/synthetic/findings-report/scenarios";

export const SESSION: SessionId = sid("read-side");
export const NOW = () => "2026-03-12T09:30:00.000Z";

let runs = 0;

/** A store and a publisher on it. */
export function readSide() {
  const store = new InMemoryReportStore();
  const publisher = new RevisionPublisher({ store, timelines: async () => ok(ALL_TIMELINES) });
  return { store, publisher };
}

/** Builds and publishes one scenario for the session; throws if either step refuses. */
export async function publish(
  publisher: RevisionPublisher,
  s: Scenario,
  session: SessionId = SESSION,
): Promise<number> {
  runs += 1;
  const checkRunId = crn(`read-${runs}`);
  const built = await publisher.buildFindings({
    sessionId: session,
    run: { checkRunId, purpose: s.purpose, ruleLibraryVersion: s.snapshot.ruleLibraryVersion },
    outcomes: s.outcomes,
    snapshot: s.snapshot,
    billDetails: s.details,
  });
  if (!built.ok)
    throw new Error(`buildFindings refused: ${built.error.code} ${built.error.reason}`);
  const report = await publisher.buildReport({
    sessionId: session,
    checkRunId,
    revision: built.value.revision,
    snapshot: s.snapshot,
  });
  if (!report.ok)
    throw new Error(`buildReport refused: ${report.error.code} ${report.error.reason}`);
  return report.value.revision;
}

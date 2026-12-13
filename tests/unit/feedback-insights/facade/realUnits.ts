// A session with a real report, built through the container's real bill-analysis and
// findings-report units on the synthetic canary page (feedback-insights plan Step 12). The pattern
// is findings-report's integration test. Synthetic data only.
import type { FindingId, SessionId } from "@/contracts/types/ids";
import type { RuleSnapshot } from "@/contracts/types/shapes";
import { newId } from "@/contracts/server/ids/newId";
import { RecordedOutputAdapter } from "@/units/bill-analysis/reading/recordedOutputAdapter";
import { loadSampleLibrary } from "@/tests/fixtures/synthetic/rules-access/sampleLibrary";
import { generatedRecordings } from "@/tests/unit/bill-analysis/deps";
import { pageBytes } from "@/tests/unit/bill-analysis/helpers";
import {
  openSession,
  testContainer,
  type TestContainer,
} from "@/tests/unit/contracts/harness/standIns";
import type { ContainerOverrides } from "@/contracts/standins/container";

/** A test container with the sample library pinned and the recorded synthetic pages. */
export async function realUnitsContainer(
  overrides: ContainerOverrides = {},
): Promise<{ env: TestContainer; snapshot: RuleSnapshot }> {
  const env = await testContainer({
    adapter: new RecordedOutputAdapter(generatedRecordings()),
    billStageFor: () => "at-discharge",
    pinFromRulesAccess: true,
    ...overrides,
  });
  const loaded = await loadSampleLibrary(env.c.rulesAccess, { fixtureStates: true });
  if (!loaded.ok) throw new Error("sample library did not load");
  const pinned = await env.c.rulesAccess.pinSnapshot();
  if (!pinned.ok) throw new Error("sample library could not be pinned");
  return { env, snapshot: pinned.value.snapshot };
}

/** A further synthetic page read into the same session before the case is built. */
export interface ExtraPage {
  readonly page: string;
  readonly documentType: string;
}

/**
 * Reads a synthetic page (the canary page by default) and any extra pages, runs the checks and
 * publishes the report; answers its finding IDs.
 */
export async function reportedSession(
  env: TestContainer,
  snapshot: RuleSnapshot,
  page = "canary-bill",
  extraPages: readonly ExtraPage[] = [],
): Promise<{ sessionId: SessionId; findingIds: FindingId[] }> {
  const sessionId = await openSession(env.c);
  const ba = env.c.billAnalysis;
  for (const one of [{ page, documentType: "final-bill" }, ...extraPages]) {
    const read = await ba.readPage({
      sessionId,
      fileId: newId("FileId"),
      pageId: newId("PageId"),
      pageNumber: 1,
      pageImage: await pageBytes(one.page),
      documentType: one.documentType,
      adapter: env.c.adapter,
    });
    if (!read.ok) throw new Error(`readPage refused: ${read.error.code}`);
  }
  const model = await ba.buildBillModel({ sessionId, snapshot, billStage: "at-discharge" });
  if (!model.ok) throw new Error(`buildBillModel refused: ${model.error.code}`);
  const checks = await ba.runChecks({ sessionId, snapshot });
  if (!checks.ok) throw new Error(`runChecks refused: ${checks.error.code}`);
  const details = await ba.reportDetails(sessionId);
  if (!details.ok) throw new Error(`reportDetails refused: ${details.error.code}`);
  const fr = env.c.findingsReport;
  const built = await fr.buildFindings({
    sessionId,
    run: {
      checkRunId: checks.value.checkRunId,
      purpose: "full",
      ruleLibraryVersion: snapshot.ruleLibraryVersion,
    },
    outcomes: checks.value.outcomes,
    snapshot,
    billDetails: details.value,
  });
  if (!built.ok) throw new Error(`buildFindings refused: ${built.error.code}`);
  const report = await fr.buildReport({
    sessionId,
    checkRunId: checks.value.checkRunId,
    revision: built.value.revision,
    snapshot,
  });
  if (!report.ok) throw new Error(`buildReport refused: ${report.error.code}`);
  const extract = await fr.consentedExtract(sessionId);
  if (!extract.ok) throw new Error(`consentedExtract refused: ${extract.error.code}`);
  return { sessionId, findingIds: extract.value.findings.map((f) => f.findingId) };
}

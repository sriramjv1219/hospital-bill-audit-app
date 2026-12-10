// The facade in-process with the real bill-analysis (U4) and rules-access (U9) units on synthetic
// pages: the data inventory (Q3 A), the ladder from the pinned library (R-26), the log scan, and R-10
// through the case-processing stand-in (findings-report plan Step 20). Synthetic data only.
import type { BuildFindingsInput, BuildReportInput } from "@/contracts/types/interfaces/units";
import type { RuleSnapshot } from "@/contracts/types/shapes";
import { newId } from "@/contracts/server/ids/newId";
import { createFindingsReport, InMemoryReportStore } from "@/units/findings-report";
import { revisionOf } from "@/units/findings-report/store/keys";
import { RecordedOutputAdapter } from "@/units/bill-analysis/reading/recordedOutputAdapter";
import { CANARIES, CANARY_VALUES } from "@/scripts/synthetic-bills/canaries";
import { loadSampleLibrary } from "@/tests/fixtures/synthetic/rules-access/sampleLibrary";
import { generatedRecordings } from "@/tests/unit/bill-analysis/deps";
import { pageBytes } from "@/tests/unit/bill-analysis/helpers";
import { captureLogs } from "@/tests/unit/contracts/harness/logCapture";
import {
  openSession,
  processAll,
  readFixture,
  reportOf,
  testContainer,
  upload,
  type TestContainer,
} from "@/tests/unit/contracts/harness/standIns";

/** The six identifiers the synthetic canary page holds; none may reach findings-report. */
const IDENTIFIERS = [
  CANARIES.patientName,
  CANARIES.uhid,
  CANARIES.phone,
  CANARIES.address,
  CANARIES.policyNumber,
  CANARIES.age,
];

let env: TestContainer;
let snapshot: RuleSnapshot;

beforeEach(async () => {
  env = await testContainer({
    adapter: new RecordedOutputAdapter(generatedRecordings()),
    billStageFor: () => "at-discharge",
    pinFromRulesAccess: true,
  });
  const loaded = await loadSampleLibrary(env.c.rulesAccess, { fixtureStates: true });
  if (!loaded.ok) throw new Error("sample library did not load");
  const pinned = await env.c.rulesAccess.pinSnapshot();
  if (!pinned.ok) throw new Error("sample library could not be pinned");
  snapshot = pinned.value.snapshot;
});
afterEach(() => env.cleanup());

/** Reads the canary page through bill-analysis and returns the build input for findings-report. */
async function canaryBuildInput(): Promise<BuildFindingsInput> {
  const sessionId = await openSession(env.c);
  const ba = env.c.billAnalysis;
  const read = await ba.readPage({
    sessionId,
    fileId: newId("FileId"),
    pageId: newId("PageId"),
    pageNumber: 1,
    pageImage: await pageBytes("canary-bill"),
    documentType: "final-bill",
    adapter: env.c.adapter,
  });
  if (!read.ok) throw new Error(`readPage refused: ${read.error.code}`);
  const model = await ba.buildBillModel({ sessionId, snapshot, billStage: "at-discharge" });
  if (!model.ok) throw new Error(`buildBillModel refused: ${model.error.code}`);
  const checks = await ba.runChecks({ sessionId, snapshot });
  if (!checks.ok) throw new Error(`runChecks refused: ${checks.error.code}`);
  const details = await ba.reportDetails(sessionId);
  if (!details.ok) throw new Error(`reportDetails refused: ${details.error.code}`);
  return {
    sessionId,
    run: {
      checkRunId: checks.value.checkRunId,
      purpose: "full",
      ruleLibraryVersion: snapshot.ruleLibraryVersion,
    },
    outcomes: checks.value.outcomes,
    snapshot,
    billDetails: details.value,
  };
}

function findingsUnit() {
  const store = new InMemoryReportStore();
  return { store, fr: createFindingsReport({ store, rulesAccess: env.c.rulesAccess }) };
}

async function build(fr: ReturnType<typeof findingsUnit>["fr"], input: BuildFindingsInput) {
  const built = await fr.buildFindings(input);
  if (!built.ok) throw new Error(`buildFindings refused: ${built.error.code}`);
  const report = await fr.buildReport({
    sessionId: input.sessionId,
    checkRunId: input.run.checkRunId,
    revision: built.value.revision,
    snapshot: input.snapshot,
  });
  if (!report.ok) throw new Error(`buildReport refused: ${report.error.code}`);
  return report.value.revision;
}

describe("the data inventory (Q3 A; NFR8.4, NFR8.5)", () => {
  it("keeps every identifier out, and the canary line only in the current revision and its content", async () => {
    const input = await canaryBuildInput();
    expect(JSON.stringify(input)).not.toContain(CANARIES.patientName);
    const { store, fr } = findingsUnit();
    await build(fr, input);
    const current = await build(fr, input); // a rebuild: the earlier revision is cleaned up
    const session = input.sessionId;
    const served = await fr.reportContent({
      sessionId: session,
      audience: { patientDeceased: false },
      includeDisputePack: true,
    });
    expect(served.ok).toBe(true);
    const extract = await fr.consentedExtract(session);
    const stored = store.storedItemsFor(session);
    const everything = [...stored, JSON.stringify(served), JSON.stringify(extract)].join("\n");
    for (const id of IDENTIFIERS) expect(everything).not.toContain(id);
    expect(JSON.stringify(served)).toContain(CANARIES.lineDescription);
    expect(JSON.stringify(extract)).not.toContain(CANARIES.lineDescription);
    for (const item of stored) {
      const { key } = JSON.parse(item) as { key: string };
      const revision = revisionOf(key);
      if (revision !== undefined) expect(revision).toBe(current);
      else expect(item).not.toContain(CANARIES.lineDescription);
    }
  });

  it("takes the ladder's deadlines from the pinned library's six timelines (R-26)", async () => {
    const input = await canaryBuildInput();
    const { fr } = findingsUnit();
    await build(fr, input);
    const served = await fr.reportContent({
      sessionId: input.sessionId,
      audience: { patientDeceased: false },
      includeDisputePack: false,
    });
    expect(served.ok && served.value.versions.ruleLibraryVersion).toBe(snapshot.ruleLibraryVersion);
    const deadlines = served.ok
      ? served.value.nextSteps.ladder.steps.map((s) => s.deadlineText)
      : [];
    expect(deadlines).toHaveLength(6);
    expect(deadlines.every((d) => d.startsWith("Expect a reply within"))).toBe(true);
  });

  it("writes no canary to any log on the whole path, including a refused late publish", async () => {
    const logs = captureLogs();
    try {
      const input = await canaryBuildInput();
      const { fr } = findingsUnit();
      const overtaken = await fr.buildFindings(input);
      await build(fr, input);
      if (overtaken.ok) {
        const refused = await fr.buildReport({
          sessionId: input.sessionId,
          checkRunId: input.run.checkRunId,
          revision: overtaken.value.revision,
          snapshot,
        });
        expect(refused.ok).toBe(false);
      }
      await fr.deleteSessionData(input.sessionId);
      for (const canary of CANARY_VALUES) expect(logs.raw()).not.toContain(canary);
      expect(logs.raw()).not.toContain("Sample Care Hospital");
    } finally {
      logs.stop();
    }
  });
});

describe("R-10 through the case-processing stand-in", () => {
  it("passes the revision buildFindings opened, and a step retry publishes only its own revision", async () => {
    const fr = env.c.findingsReport;
    const builds: BuildFindingsInput[] = [];
    const reports: BuildReportInput[] = [];
    const opened: number[] = [];
    const buildFindings = fr.buildFindings.bind(fr);
    const buildReport = fr.buildReport.bind(fr);
    jest.spyOn(fr, "buildFindings").mockImplementation(async (i) => {
      builds.push(i);
      const r = await buildFindings(i);
      if (r.ok) opened.push(r.value.revision);
      return r;
    });
    jest.spyOn(fr, "buildReport").mockImplementation(async (i) => {
      reports.push(i);
      return buildReport(i);
    });
    const sessionId = await openSession(env.c);
    await upload(env.c, sessionId, await readFixture("skeleton-bill.pdf"));
    await processAll(env.c, sessionId);
    jest.restoreAllMocks();
    expect(builds).toHaveLength(1);
    expect(reports).toEqual([
      expect.objectContaining({ checkRunId: builds[0].run.checkRunId, revision: opened[0] }),
    ]);
    // The coordinator's step retry reuses the run's checkRunId (R-10).
    const retry = await fr.buildFindings(builds[0]);
    expect(retry.ok).toBe(true);
    if (!retry.ok) return;
    const stale = await fr.buildReport(reports[0]);
    expect(stale.ok).toBe(false);
    const published = await fr.buildReport({ ...reports[0], revision: retry.value.revision });
    expect(published.ok && published.value.revision).toBe(retry.value.revision);
    const served = await reportOf(env.c, sessionId);
    expect(served.ok && served.value.revision).toBe(retry.value.revision);
  });
});

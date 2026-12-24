// Step 9: the contracts container wires the real rules-access unit, and case-processing (the real
// unit since its code-generation Step 26) pins from it once per job and records whether the fallback supplied the rules (CN-13; NFR5.1).
import type { Result } from "@/contracts/types/errors";
import type { PinnedSnapshot } from "@/contracts/types/interfaces/units";
import { RecordedOutputAdapter } from "@/units/bill-analysis/reading/recordedOutputAdapter";
import {
  openSession,
  processAll,
  readFixture,
  reportOf,
  testContainer,
  upload,
  type TestContainer,
} from "../../contracts/harness/standIns";
import { generatedRecordings } from "../../bill-analysis/deps";
import { loadSampleLibrary } from "../../../fixtures/synthetic/rules-access/sampleLibrary";

let env: TestContainer;
afterEach(() => env?.cleanup());

async function run(overrides: Parameters<typeof testContainer>[0] = {}) {
  env = await testContainer({
    adapter: new RecordedOutputAdapter(generatedRecordings()),
    billStageFor: () => "at-discharge",
    ...overrides,
  });
  const sessionId = await openSession(env.c);
  await upload(env.c, sessionId, await readFixture("skeleton-bill.pdf"));
  await processAll(env.c, sessionId);
  return sessionId;
}

describe("case-processing and the rules library", () => {
  it("wires the real unit into the container, and keeps the stub snapshot unless asked", async () => {
    const sessionId = await run();
    expect(env.c.rulesAccess).toBeDefined();
    // The real case-processing unit records the label of every pin, the stub's included (BR4.1).
    expect(env.c.caseProcessing.jobRules(sessionId)).toEqual({
      ruleLibraryVersion: "stand-in-0",
      rulesFallback: false,
    });
    const report = await reportOf(env.c, sessionId);
    expect(report).toMatchObject({
      ok: true,
      value: { versions: { ruleLibraryVersion: "stand-in-0" } },
    });
  });

  it("fails the job, with a retry, on an empty library (BR5.5)", async () => {
    const sessionId = await run({ pinFromRulesAccess: true });
    const progress = await env.c.caseProcessing.progress(sessionId);
    expect(progress).toMatchObject({ ok: true, value: { jobState: "failed", reportReady: false } });
    expect(env.c.caseProcessing.jobRules(sessionId)).toEqual({ rulesFallback: false });
  });

  it("pins once at the start of a run and records the label it ran with", async () => {
    env = await testContainer({
      adapter: new RecordedOutputAdapter(generatedRecordings()),
      billStageFor: () => "at-discharge",
      pinFromRulesAccess: true,
    });
    const loaded = await loadSampleLibrary(env.c.rulesAccess, { fixtureStates: true });
    expect(loaded.ok).toBe(true);
    const sessionId = await openSession(env.c);
    await upload(env.c, sessionId, await readFixture("skeleton-bill.pdf"));
    await processAll(env.c, sessionId);
    const progress = await env.c.caseProcessing.progress(sessionId);
    expect(progress).toMatchObject({
      ok: true,
      value: { jobState: "completed", reportReady: true },
    });
    const rules = env.c.caseProcessing.jobRules(sessionId);
    expect(rules?.ruleLibraryVersion).toMatch(/^\d+\.\d{4}-\d{2}-\d{2}$/);
    expect(rules?.rulesFallback).toBe(false);
    // The ladder's deadlines come from the pinned version's six grievance timelines (R-26).
    const report = await reportOf(env.c, sessionId);
    expect(report).toMatchObject({
      ok: true,
      value: { versions: { ruleLibraryVersion: rules?.ruleLibraryVersion } },
    });
    expect(
      report.ok &&
        report.value.nextSteps.ladder.steps.every((s) => s.deadlineText.startsWith("Expect")),
    ).toBe(true);
  });

  it("records rulesFallback when the pin came from the one-hour fallback", async () => {
    let calls = 0;
    const pinning = {
      pinSnapshot: async (): Promise<Result<PinnedSnapshot>> => {
        calls += 1;
        const inner = await env.c.rulesAccess.pinSnapshot();
        return inner.ok
          ? { ok: true, value: { snapshot: inner.value.snapshot, usedFallback: true } }
          : inner;
      },
    };
    env = await testContainer({
      adapter: new RecordedOutputAdapter(generatedRecordings()),
      billStageFor: () => "at-discharge",
      pinFromRulesAccess: pinning,
    });
    await loadSampleLibrary(env.c.rulesAccess, { fixtureStates: true });
    const sessionId = await openSession(env.c);
    await upload(env.c, sessionId, await readFixture("skeleton-bill.pdf"));
    await processAll(env.c, sessionId);
    expect(calls).toBe(1);
    expect(env.c.caseProcessing.jobRules(sessionId)?.rulesFallback).toBe(true);
  });
});

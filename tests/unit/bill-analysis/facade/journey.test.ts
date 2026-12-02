// Step 26: the whole unit through the facade, in-process, on the skeleton's case-processing path
// (read, bill model, checks, findings, report) with the fixture snapshot: every live check gives an
// outcome, the run is stored, the stub report is still produced, a confirmation and a correction
// re-run the checks (S9), and deletion leaves nothing. Synthetic bills only.
import path from "node:path";
import { newId } from "@/contracts/server/ids/newId";
import { CheckOutcome } from "@/contracts/server/schemas/shapes";
import { FIXTURE_SNAPSHOT } from "@/units/bill-analysis/fixtures/snapshot";
import { CHECK_DEFINITIONS } from "@/units/bill-analysis/checks/definitions";
import {
  openSession,
  processAll,
  readFixture,
  testContainer,
  upload,
  type TestContainer,
} from "../../contracts/harness/standIns";
import { RecordedOutputAdapter } from "@/units/bill-analysis/reading/recordedOutputAdapter";
import { generatedRecordings } from "../deps";
import { pageBytes } from "../helpers";

const code = (r: { ok: boolean; error?: { code: string } }) => (r.ok ? "OK" : r.error!.code);
const LIVE = CHECK_DEFINITIONS.filter((d) => d.wave !== "shadow").length;

let env: TestContainer;
beforeAll(async () => {
  env = await testContainer({
    adapter: new RecordedOutputAdapter(generatedRecordings()),
    snapshot: FIXTURE_SNAPSHOT,
    billStageFor: () => "at-discharge",
  });
});
afterAll(() => env.cleanup());

describe("the skeleton path with the real checks", () => {
  it("gives an outcome for every live check, and shadow ones marked, and still builds the report", async () => {
    const sessionId = await openSession(env.c);
    await upload(env.c, sessionId, await readFixture("skeleton-bill.pdf"));
    await processAll(env.c, sessionId);
    const progress = await env.c.caseProcessing.progress(sessionId);
    expect(progress).toMatchObject({
      ok: true,
      value: { jobState: "completed", reportReady: true },
    });
    const run = await env.c.billAnalysis.runChecks({ sessionId, snapshot: FIXTURE_SNAPSHOT });
    expect(code(run)).toBe("OK");
    if (!run.ok) return;
    const outcomes = run.value.outcomes;
    expect(outcomes).toHaveLength(33);
    expect(outcomes.filter((o) => o.stateAtRun === "live")).toHaveLength(LIVE);
    expect(outcomes.filter((o) => o.stateAtRun === "shadow")).toHaveLength(33 - LIVE);
    for (const o of outcomes) expect(CheckOutcome.safeParse(o).success).toBe(true);
    const report = await env.c.findingsReport.reportContent(sessionId);
    expect(report).toMatchObject({
      ok: true,
      value: { kind: "stand-in-test-report", ruleLibraryVersion: "fixture-1" },
    });
    const view = await env.c.billAnalysis.viewCase(sessionId);
    expect(view.ok && view.value.billStage).toBe("at-discharge");
    expect((await env.leftovers()).filter((entry) => entry.includes(path.sep))).toEqual([]);
  });

  it("re-runs after a confirmation and a line fix: the CAL-01 finding goes away (S9)", async () => {
    const sessionId = await openSession(env.c);
    const ba = env.c.billAnalysis;
    // One synthetic page whose line amount does not match quantity x rate, read as recorded.
    const fileId = newId("FileId");
    const read = await ba.readPage({
      sessionId,
      fileId,
      pageId: newId("PageId"),
      pageNumber: 1,
      pageImage: await pageBytes("final-bill-p1"),
      documentType: "final-bill",
      adapter: env.c.adapter,
    });
    expect(code(read)).toBe("OK");
    expect(code(await ba.buildBillModel({ sessionId, snapshot: FIXTURE_SNAPSHOT }))).toBe("OK");
    const cal01 = async () => {
      const run = await ba.runChecks({ sessionId, snapshot: FIXTURE_SNAPSHOT });
      if (!run.ok) throw new Error(run.error.code);
      return run.value.outcomes.find((o) => o.checkId === "chk_cal-01")!;
    };
    expect((await cal01()).outcome).toBe("no-finding"); // every line's quantity x rate matches
    const lines = await ba.viewLines(sessionId);
    if (!lines.ok) throw new Error("no lines");
    const room = lines.value.lines.find((l) => l.originalDescription.startsWith("Room"))!;
    // The family enters a different amount: 3 x 2,500.00 is no longer 8,000.00, a finding.
    expect(
      code(
        await ba.applyLineCorrection({
          sessionId,
          lineId: room.lineId,
          field: "netAmount",
          newValue: "8,000.00",
        }),
      ),
    ).toBe("OK");
    const wrong = await cal01();
    expect(wrong.outcome).toBe("finding");
    expect(wrong.results?.[0].lineRefs.map((r) => r.lineId)).toEqual([room.lineId]);
    // Fixed back: the finding goes away and the line stays marked corrected (AC3.5.2, AC3.5.3).
    expect(
      code(
        await ba.applyLineCorrection({
          sessionId,
          lineId: room.lineId,
          field: "netAmount",
          newValue: "7,500.00",
        }),
      ),
    ).toBe("OK");
    expect((await cal01()).outcome).toBe("no-finding");
    const relines = await ba.viewLines(sessionId);
    expect(
      relines.ok && relines.value.lines.find((l) => l.lineId === room.lineId)?.correctedByUser,
    ).toBe(true);
    // Case confirmation through the facade.
    expect(
      code(await ba.applyCaseConfirmation({ sessionId, fields: { hospitalCity: "Bengaluru" } })),
    ).toBe("OK");
    const extract = await ba.consentedExtract(sessionId);
    expect(code(extract)).toBe("OK");
  });

  it("deletes readings, the model and every run, and refuses later writes (W8)", async () => {
    const sessionId = await openSession(env.c);
    await upload(env.c, sessionId, await readFixture("skeleton-bill.pdf"));
    await processAll(env.c, sessionId);
    await env.c.billAnalysis.runChecks({ sessionId, snapshot: FIXTURE_SNAPSHOT });
    const running = env.c.billAnalysis.runChecks({ sessionId, snapshot: FIXTURE_SNAPSHOT });
    expect(await env.c.billAnalysis.deleteSessionData(sessionId)).toEqual({
      ok: true,
      value: { deleted: true },
    });
    expect(["OK", "SESSION_INVALID"]).toContain(code(await running));
    expect(code(await env.c.billAnalysis.viewLines(sessionId))).toBe("NOT_FOUND");
    expect(
      code(await env.c.billAnalysis.runChecks({ sessionId, snapshot: FIXTURE_SNAPSHOT })),
    ).toBe("SESSION_INVALID");
    expect(await env.c.billAnalysis.deleteSessionData(sessionId)).toEqual({
      ok: true,
      value: { deleted: true },
    });
  });
});

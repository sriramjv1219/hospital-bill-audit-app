// Step 10: findings-report and feedback-insights stand-ins (C11, C12; BR5.8, BR8.1, BR10.4, NFR5.1, NFR6.1).
import type { Result } from "@/contracts/types/errors";
import type { SessionId } from "@/contracts/types/ids";
import type { ReportContent } from "@/contracts/types/shapes";
import { fail, ok } from "@/contracts/server/errors/result";
import { FeedbackInsightsStandIn } from "@/contracts/standins/feedbackInsights";
import {
  FindingsReportStandIn,
  STUB_REPORT_SUMMARY_KEY,
} from "@/contracts/standins/findingsReport";
import { STUB_RULE_SNAPSHOT } from "@/contracts/standins/stubSnapshot";
import { openSession, processAll, readFixture, testContainer, upload } from "../harness/standIns";

const sessionId = "ses_CCCCCCCCCCCCCCCCCCCCCC" as SessionId;

function code(result: Result<unknown>) {
  return result.ok ? "OK" : result.error.code;
}

describe("findings-report stand-in", () => {
  let fr: FindingsReportStandIn;
  beforeEach(() => (fr = new FindingsReportStandIn()));

  it("builds no findings", async () => {
    expect(
      await fr.buildFindings({ sessionId, outcomes: [], snapshot: STUB_RULE_SNAPSHOT }),
    ).toEqual(ok({ findingIds: [] }));
  });

  it("builds a stub report that says it is a test report, lists every check as not run and carries the versions", async () => {
    const built = await fr.buildReport({ sessionId, snapshot: STUB_RULE_SNAPSHOT });
    expect(built).toEqual(ok({ reportId: expect.stringMatching(/^rep_/), revision: 1 }));
    const content = await fr.reportContent(sessionId);
    expect(content).toEqual(
      ok({
        reportId: expect.stringMatching(/^rep_/),
        revision: 1,
        kind: "stand-in-test-report",
        summaryKey: STUB_REPORT_SUMMARY_KEY,
        checks: STUB_RULE_SNAPSHOT.checks.map((c) => ({ checkId: c.checkId, outcome: "not-run" })),
        findingCount: 0,
        ruleLibraryVersion: "stand-in-0",
        referenceDataVersions: {
          "reference-prices": "stand-in-0",
          "grievance-timelines": "stand-in-0",
        },
        generatedAt: expect.stringMatching(/Z$/),
      }),
    );
  });

  it("increments the revision on a rebuild", async () => {
    await fr.buildReport({ sessionId, snapshot: STUB_RULE_SNAPSHOT });
    expect(await fr.buildReport({ sessionId, snapshot: STUB_RULE_SNAPSHOT })).toEqual(
      ok({ reportId: expect.any(String), revision: 2 }),
    );
  });

  it("answers JOB_RUNNING for the report and the first look before they are built", async () => {
    expect(await fr.reportContent(sessionId)).toEqual(fail("JOB_RUNNING", "report not ready"));
    expect(await fr.firstLook(sessionId)).toEqual(fail("JOB_RUNNING", "first look not ready"));
    await fr.buildFindings({ sessionId, outcomes: [], snapshot: STUB_RULE_SNAPSHOT });
    expect(await fr.firstLook(sessionId)).toEqual(ok({ count: 0, topics: [] }));
  });

  it("passes every wording check and refuses text over the limit", async () => {
    expect(await fr.checkWording({ text: "Please ask the hospital about this line." })).toEqual(
      ok({ passes: true, problems: [] }),
    );
    expect(code(await fr.checkWording({ text: "x".repeat(20_001) }))).toBe("VALIDATION_FAILED");
  });

  it("deletes the session's findings and report and refuses later writes", async () => {
    await fr.buildFindings({ sessionId, outcomes: [], snapshot: STUB_RULE_SNAPSHOT });
    await fr.buildReport({ sessionId, snapshot: STUB_RULE_SNAPSHOT });
    expect(await fr.deleteSessionData(sessionId)).toEqual(ok({ deleted: true }));
    expect(code(await fr.reportContent(sessionId))).toBe("JOB_RUNNING");
    expect(code(await fr.buildReport({ sessionId, snapshot: STUB_RULE_SNAPSHOT }))).toBe(
      "SESSION_INVALID",
    );
    expect(fr.listSessionKeyedEntities()).toEqual(["Finding", "ReportContent"]);
  });

  it("gives two runs of the fixture identical stub reports apart from IDs and times (NFR6.1)", async () => {
    const env = await testContainer();
    try {
      const strip = ({ reportId, generatedAt, ...rest }: ReportContent) => (
        void reportId,
        void generatedAt,
        rest
      );
      const reports: unknown[] = [];
      for (let run = 0; run < 2; run += 1) {
        const sid = await openSession(env.c);
        await upload(env.c, sid, await readFixture("skeleton-bill.pdf"));
        await processAll(env.c, sid);
        const content = await env.c.findingsReport.reportContent(sid);
        if (!content.ok) throw new Error("no report");
        reports.push(JSON.stringify(strip(content.value)));
      }
      expect(reports[0]).toBe(reports[1]);
    } finally {
      await env.cleanup();
    }
  });
});

describe("feedback-insights stand-in (empty owner, BR5.8)", () => {
  it("records the closed marker and answers deleted, idempotently", async () => {
    const fi = new FeedbackInsightsStandIn();
    expect(await fi.deleteSessionData(sessionId)).toEqual(ok({ deleted: true }));
    expect(fi.isClosed(sessionId)).toBe(true);
    expect(await fi.deleteSessionData(sessionId)).toEqual(ok({ deleted: true }));
  });

  it("refuses a malformed session ID", async () => {
    expect(code(await new FeedbackInsightsStandIn().deleteSessionData("bad" as SessionId))).toBe(
      "VALIDATION_FAILED",
    );
  });

  it("lists its three registry entities and exposes its daily deletion job", () => {
    const fi = new FeedbackInsightsStandIn();
    expect(fi.listSessionKeyedEntities()).toEqual([
      "FindingRating",
      "PlanAnswer",
      "InterestClickFlag",
    ]);
    expect(fi.deletionJob).toEqual(
      expect.objectContaining({
        name: "consented-record-deletion",
        schedule: "daily",
        intervalSeconds: 86_400,
      }),
    );
  });

  it("leaves every other operation to the real unit", async () => {
    const fi = new FeedbackInsightsStandIn();
    expect(await fi.storeConsentedRecord(sessionId)).toEqual(fail("NOT_IMPLEMENTED", "stand-in"));
    expect(await fi.deletionJob.run()).toEqual(fail("NOT_IMPLEMENTED", "stand-in"));
  });
});

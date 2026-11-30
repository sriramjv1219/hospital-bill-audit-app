import "server-only";
import type { Result } from "@/contracts/types/errors";
import type { FindingId, ReportId, SessionId } from "@/contracts/types/ids";
import type {
  BuildFindingsInput,
  BuildReportInput,
  CheckWordingInput,
  FindingsReport,
  GenerateLetterInput,
  SetMarkInput,
} from "@/contracts/types/interfaces/units";
import type { FirstLook, ReportContent } from "@/contracts/types/shapes";
import { fail, notImplemented, ok } from "@/contracts/server/errors/result";
import { LateWriteGuard } from "@/contracts/server/guard/lateWriteGuard";
import { newId } from "@/contracts/server/ids/newId";
import {
  BuildFindingsInput as BuildFindingsSchema,
  BuildReportInput as BuildReportSchema,
  CheckWordingInput as CheckWordingSchema,
} from "@/contracts/server/schemas/operations";
import { ids } from "@/contracts/server/schemas/primitives";
import { ReportContent as ReportContentSchema } from "@/contracts/server/schemas/shapes";
import { KeyedStore } from "@/contracts/server/store/keyedStore";
import { nowInstant, operation } from "@/contracts/standins/operation";

/** Text-catalogue key of the stub report's summary, which says it is a test report (BR10.4). */
export const STUB_REPORT_SUMMARY_KEY = "report.stub-summary";

const FINDINGS_KEY = "findings";
const REPORT_KEY = "report";

/**
 * The findings-report stand-in (C11; functional-spec.md section 7): no findings, and a stub
 * report that says plainly it is a test report from the stand-in, lists every check as not
 * run, and carries the snapshot's rule and reference versions (BR8.1, BR10.4, NFR5.1).
 */
export class FindingsReportStandIn implements FindingsReport {
  private readonly findings = new KeyedStore<{ findingIds: FindingId[] }>();
  private readonly reports = new KeyedStore<ReportContent>();
  private readonly guard = new LateWriteGuard();

  buildFindings(input: BuildFindingsInput): Promise<Result<{ findingIds: FindingId[] }>> {
    return operation(BuildFindingsSchema, input, (i) =>
      this.guard.run(i.sessionId, async () => {
        this.findings.put(i.sessionId, FINDINGS_KEY, { findingIds: [] });
        return ok({ findingIds: [] });
      }),
    );
  }

  buildReport(input: BuildReportInput): Promise<Result<{ reportId: ReportId; revision: number }>> {
    return operation(BuildReportSchema, input, (i) =>
      this.guard.run(i.sessionId, async () => {
        const previous = this.reports.find(i.sessionId, REPORT_KEY);
        const report = ReportContentSchema.parse({
          reportId: newId("ReportId"),
          revision: (previous?.revision ?? 0) + 1,
          kind: "stand-in-test-report",
          summaryKey: STUB_REPORT_SUMMARY_KEY,
          checks: i.snapshot.checks.map((check) => ({
            checkId: check.checkId,
            outcome: "not-run",
          })),
          findingCount: 0,
          ruleLibraryVersion: i.snapshot.ruleLibraryVersion,
          referenceDataVersions: { ...i.snapshot.referenceDataVersions },
          generatedAt: nowInstant(),
        });
        this.reports.put(i.sessionId, REPORT_KEY, report);
        return ok({ reportId: report.reportId, revision: report.revision });
      }),
    );
  }

  firstLook(sessionId: SessionId): Promise<Result<FirstLook>> {
    return operation(ids.SessionId, sessionId, async (sid) => {
      if (!this.findings.find(sid, FINDINGS_KEY))
        return fail("JOB_RUNNING", "first look not ready");
      return ok({ count: 0, topics: [] });
    });
  }

  reportContent(sessionId: SessionId): Promise<Result<ReportContent>> {
    return operation(ids.SessionId, sessionId, async (sid) => {
      const report = this.reports.find(sid, REPORT_KEY);
      return report ? ok(report) : fail("JOB_RUNNING", "report not ready");
    });
  }

  async setMark(input: SetMarkInput): Promise<Result<void>> {
    void input;
    return notImplemented();
  }

  async generateLetter(input: GenerateLetterInput): Promise<Result<{ text: string }>> {
    void input;
    return notImplemented();
  }

  checkWording(input: CheckWordingInput): Promise<Result<{ passes: boolean; problems: string[] }>> {
    return operation(CheckWordingSchema, input, async () => ok({ passes: true, problems: [] }));
  }

  async consentedExtract(sessionId: SessionId): Promise<Result<{ findings: unknown[] }>> {
    void sessionId;
    return notImplemented();
  }

  deleteSessionData(sessionId: SessionId): Promise<Result<{ deleted: true }>> {
    return operation(ids.SessionId, sessionId, async (sid) => {
      await this.guard.close(sid);
      this.findings.deleteSession(sid);
      this.reports.deleteSession(sid);
      if (this.findings.countFor(sid) + this.reports.countFor(sid) > 0) {
        return fail("STORE_UNAVAILABLE", "session data remains after deletion");
      }
      return ok({ deleted: true as const });
    });
  }

  listSessionKeyedEntities(): readonly string[] {
    return ["Finding", "ReportContent"];
  }
}

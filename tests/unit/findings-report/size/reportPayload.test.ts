// The report payload size (findings-report plan Step 23; TS-8, NFR11.1): the report content for the
// 2,000-line synthetic bill, serialised as `/report` sends it (JSON), is at most 300 KB gzipped
// with Node `zlib` at the default level 6. Synthetic data only.
import { gzipSync } from "node:zlib";
import type { Result } from "@/contracts/types/errors";
import { ok } from "@/contracts/server/errors/result";
import { ReportContent } from "@/contracts/server/schemas/reportContent";
import {
  createFindingsReport,
  InMemoryReportStore,
  registerFindingsReportLabels,
} from "@/units/findings-report";
import { crn, sid } from "@/tests/fixtures/synthetic/findings-report/builders";
import { largeBill } from "@/tests/fixtures/synthetic/findings-report/lineGenerator";
import { ALL_TIMELINES, type Scenario } from "@/tests/fixtures/synthetic/findings-report/scenarios";

const LIMIT_BYTES = 300 * 1024;
const GZIP_LEVEL = 6;

async function reportBody(s: Scenario, includeDisputePack: boolean) {
  const fr = createFindingsReport({
    store: new InMemoryReportStore(),
    rulesAccess: {
      grievanceTimelines: async (): Promise<Result<readonly { step: string; days: number }[]>> =>
        ok(ALL_TIMELINES),
    },
  });
  const sessionId = sid("size");
  const checkRunId = crn("size");
  const built = await fr.buildFindings({
    sessionId,
    run: { checkRunId, purpose: "full", ruleLibraryVersion: s.snapshot.ruleLibraryVersion },
    outcomes: s.outcomes,
    snapshot: s.snapshot,
    billDetails: s.details,
  });
  if (!built.ok) throw new Error(`buildFindings refused: ${built.error.code}`);
  const report = await fr.buildReport({
    sessionId,
    checkRunId,
    revision: built.value.revision,
    snapshot: s.snapshot,
  });
  if (!report.ok) throw new Error(`buildReport refused: ${report.error.code}`);
  const content = await fr.reportContent({
    sessionId,
    audience: { patientDeceased: false },
    includeDisputePack,
  });
  if (!content.ok) throw new Error(`reportContent refused: ${content.error.code}`);
  return { content: content.value, body: JSON.stringify(content.value) };
}

beforeAll(() => registerFindingsReportLabels());

describe("report payload size (TS-8, NFR11.1)", () => {
  jest.setTimeout(60_000);

  it("the generator makes a 2,000-line bill with 100 findings", () => {
    const s = largeBill({ lineCount: 2000 });
    expect(s.details.lines).toHaveLength(2000);
    expect(s.outcomes[0].results).toHaveLength(100);
    expect(new Set(s.details.lines.map((l) => l.lineId)).size).toBe(2000);
  });

  it.each([false, true])(
    "the 2,000-line report (dispute pack %s) is at most 300 KB gzipped",
    async (includeDisputePack) => {
      const { content, body } = await reportBody(
        largeBill({ lineCount: 2000 }),
        includeDisputePack,
      );
      expect(ReportContent.safeParse(content).success).toBe(true);
      expect(content.lineAppendix.rows).toHaveLength(2000);
      const findings = content.findingsByCategory.groups.flatMap((g) => g.findings);
      expect(findings.length + content.findingsByCategory.folded.findings.length).toBe(100);
      const gzipped = gzipSync(body, { level: GZIP_LEVEL }).byteLength;
      console.info(`report payload: ${body.length} bytes raw, ${gzipped} bytes gzipped`);
      expect(gzipped).toBeLessThanOrEqual(LIMIT_BYTES);
    },
  );
});

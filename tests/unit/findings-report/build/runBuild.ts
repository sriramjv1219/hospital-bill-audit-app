// Runs a synthetic scenario through the FindingBuilder, the ReportBuilder and the content
// assembler, as the publisher and the read side will (findings-report plan Step 14).
import type { ReportId } from "@/contracts/types/ids";
import type { ReportContent } from "@/contracts/types/shapes";
import {
  buildFindingsFrom,
  type BuiltFindings,
  type FindingBuildInput,
} from "@/units/findings-report/build/findingBuilder";
import type { ReportHead } from "@/units/findings-report/model/stored";
import { assembleContent, type AssembleInput } from "@/units/findings-report/report/assemble";
import { buildReportHead } from "@/units/findings-report/report/reportBuilder";
import { crn, idOf, sid } from "@/tests/fixtures/synthetic/findings-report/builders";
import type { Scenario } from "@/tests/fixtures/synthetic/findings-report/scenarios";

export const REPORT_ID = idOf<ReportId>("rep_", "scenario");
export const GENERATED_AT = "2026-03-12T09:30:00.000Z";

/** What one scenario run gives. */
export interface ScenarioRun {
  readonly built: BuiltFindings;
  readonly head: ReportHead;
  readonly content: ReportContent;
}

/** Builds the findings of a scenario; throws if the build refuses. */
export async function buildScenario(
  s: Scenario,
  extra: Partial<FindingBuildInput> = {},
): Promise<BuiltFindings> {
  const built = await buildFindingsFrom({
    sessionId: sid(1),
    reportId: REPORT_ID,
    revision: 1,
    run: {
      checkRunId: crn(1),
      purpose: s.purpose,
      ruleLibraryVersion: s.snapshot.ruleLibraryVersion,
    },
    outcomes: s.outcomes,
    snapshot: s.snapshot,
    details: s.details,
    ...extra,
  });
  if (!built.ok) throw new Error(`build refused: ${built.error.code} ${built.error.reason}`);
  return built.value;
}

/** Runs a scenario to its content; throws if any step refuses. */
export async function runScenario(
  s: Scenario,
  opts: {
    build?: Partial<FindingBuildInput>;
    read?: Partial<Pick<AssembleInput, "marks" | "patientDeceased" | "disputeLetters">>;
  } = {},
): Promise<ScenarioRun> {
  const built = await buildScenario(s, opts.build);
  const head = buildReportHead(built, {
    purpose: s.purpose,
    snapshot: s.snapshot,
    timelines: s.timelines,
    generatedAt: GENERATED_AT,
  });
  if (!head.ok) throw new Error(`report refused: ${head.error.code} ${head.error.reason}`);
  const content = assembleContent({
    reportId: REPORT_ID,
    revision: 1,
    ruleLibraryVersion: s.snapshot.ruleLibraryVersion,
    referenceDataVersions: s.snapshot.referenceDataVersions,
    head: head.value,
    findings: built.findings,
    evidence: built.evidence,
    details: s.details,
    ...opts.read,
  });
  return { built, head: head.value, content };
}

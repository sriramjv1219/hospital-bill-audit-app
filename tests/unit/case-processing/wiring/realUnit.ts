// The real case-processing unit with its in-app worker over stub units (code-generation Step 54):
// the tests that used to build the contracts stand-in `CaseProcessingStandIn` build this instead.
// Each part a test leaves out answers from synthetic data. Every ID and value is synthetic.
import type { BillStage } from "@/contracts/types/shapes";
import type { SessionId } from "@/contracts/types/ids";
import { fail, ok, okVoid } from "@/contracts/server/errors/result";
import { newId } from "@/contracts/server/ids/newId";
import { STUB_RULE_SNAPSHOT } from "@/contracts/standins/stubSnapshot";
import { createCaseProcessing, type CaseProcessingUnit } from "@/units/case-processing";
import type {
  AnalysisPort,
  FindingsPort,
  IntakePort,
  ProcessingUnits,
} from "@/units/case-processing/ports";

/** The parts a test supplies; each is merged over a synthetic default. */
export interface RealUnitParts {
  readonly intake?: Partial<IntakePort>;
  readonly analysis?: Partial<AnalysisPort>;
  readonly findings?: Partial<FindingsPort>;
  readonly billStageFor?: (sessionId: SessionId) => BillStage | undefined;
}

/**
 * Each method of `defaults`, taken from `given` (bound to it, so a class instance such as the real
 * document-intake service keeps its prototype methods) when it has one.
 */
function pick<T extends object>(defaults: T, given?: Partial<T>): T {
  const out = { ...defaults } as Record<string, unknown>;
  for (const key of Object.keys(defaults)) {
    const method = (given as Record<string, unknown> | undefined)?.[key];
    if (typeof method === "function") out[key] = method.bind(given);
  }
  return out as T;
}

/** Builds the real unit (test profile, in-memory store, in-app worker). */
export function realUnit(parts: RealUnitParts = {}): CaseProcessingUnit {
  const intake: IntakePort = pick<IntakePort>(
    {
      pagesToProcess: async () => ok([]),
      pageImage: async () => ok(Uint8Array.of(1)),
      recordReadResults: async () => okVoid(),
      releaseOriginal: async () => ok({ deleted: true as const }),
      billModelInputs: async () => ok({ documents: [] }),
      recordBillModelResults: async () => okVoid(),
    },
    parts.intake,
  );
  const analysis: AnalysisPort = pick<AnalysisPort>(
    {
      readPage: async () => fail("READ_REJECTED", "no reader in this test"),
      buildBillModel: async () =>
        ok({
          caseId: newId("CaseId"),
          consistencyIssues: [],
          duplicatePages: [],
          summaryBillFileIds: [],
        }),
      runChecks: async () =>
        ok({ checkRunId: newId("CheckRunId"), purpose: "full" as const, outcomes: [] }),
      reportDetails: async () => ok({} as never),
    },
    parts.analysis,
  );
  const findings: FindingsPort = pick<FindingsPort>(
    {
      buildFindings: async () => ok({ findingIds: [], revision: 1 }),
      buildReport: async () => ok({ reportId: newId("ReportId"), revision: 1 }),
    },
    parts.findings,
  );
  const units: ProcessingUnits = {
    intake,
    analysis,
    findings,
    rules: {
      pinSnapshot: async () => ok({ snapshot: STUB_RULE_SNAPSHOT, usedFallback: false }),
      snapshotAt: async (input) =>
        ok({ ...STUB_RULE_SNAPSHOT, ruleLibraryVersion: input.ruleLibraryVersion }),
    },
    adapter: {
      name: "recorded-output",
      schemaVersion: 1,
      readPage: async () => fail("INTERNAL", "never called"),
    },
    ...(parts.billStageFor ? { billStageFor: parts.billStageFor } : {}),
  };
  return createCaseProcessing({ profile: "test", units });
}

/** Starts a job, waits for it to settle and answers the session's progress. */
export async function runToEnd(
  unit: CaseProcessingUnit,
  sessionId: SessionId,
  from: "read" | "bill-model" | "checks",
) {
  const started = await unit.startJob({ sessionId, from });
  if (!started.ok) throw new Error(`startJob refused: ${started.error.code}`);
  await unit.jobSettled(sessionId);
  const progress = await unit.progress(sessionId);
  if (!progress.ok) throw new Error("no progress");
  return progress.value;
}

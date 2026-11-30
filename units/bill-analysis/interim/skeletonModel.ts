import "server-only";
import { z } from "zod";
import type { Result } from "@/contracts/types/errors";
import type { CaseId, CheckRunId, SessionId } from "@/contracts/types/ids";
import type { BuildBillModelInput, RunChecksInput } from "@/contracts/types/interfaces/units";
import type {
  CaseView,
  CheckOutcome,
  ConfidentValue,
  ConsistencyIssue,
  LineView,
  LinesView,
} from "@/contracts/types/shapes";
import { fail, ok } from "@/contracts/server/errors/result";
import { newId } from "@/contracts/server/ids/newId";
import { fraction, ids } from "@/contracts/server/schemas/primitives";
import { BillStage } from "@/contracts/server/schemas/shapes";
import type { BillAnalysisStore } from "@/units/bill-analysis/store/billAnalysisStore";

/*
 * TODO(bill-analysis Group 2 and 3): an interim bill model and check run, kept only so the
 * walking-skeleton journey runs end to end on the real `readPage` while the bill model (plan
 * Steps 15 to 20) and the checks (Steps 22 to 26) are not yet built. It reads the stored page
 * readings, lists their lines as printed with no parsing, matching or checks, and runs every
 * snapshot check as "could not run". It is replaced, not extended, by `builder/`, `checks/` and
 * `views/`. It never touches a sealed restricted value.
 */

const INTERIM_SCHEMA_VERSION = 0;

const InterimValue = z.strictObject({ text: z.string().max(2000), confidence: fraction });

/** The interim bill model, stored whole per session. */
const InterimModel = z.strictObject({
  schemaVersion: z.literal(INTERIM_SCHEMA_VERSION),
  kind: z.literal("interim"),
  caseId: ids.CaseId,
  header: z.record(z.string(), InterimValue),
  lines: z.array(
    z.strictObject({
      lineId: ids.LineId,
      sourcePage: z.int().min(1),
      description: z.string().max(2000),
      net: InterimValue,
    }),
  ),
  unreadLines: z.array(
    z.strictObject({ sourcePage: z.int().min(1), reason: z.string().min(1).max(200) }),
  ),
  billStage: BillStage.optional(),
  ruleLibraryVersion: z.string(),
  referenceDataVersions: z.record(z.string(), z.string()),
});
type InterimModel = z.output<typeof InterimModel>;

const CASE_FIELDS = ["hospitalName", "hospitalCity", "admissionDate", "dischargeDate"] as const;

const confident = (value: { text: string; confidence: number }): ConfidentValue => ({
  value: value.text,
  confidence: value.confidence,
  confirmed: false,
});

async function loadModel(
  store: BillAnalysisStore,
  sessionId: SessionId,
): Promise<Result<InterimModel>> {
  const stored = await store.getBillModel(sessionId);
  if (!stored.ok) return stored;
  const parsed = InterimModel.safeParse(stored.value);
  return parsed.success
    ? ok(parsed.data)
    : fail("INTERNAL", "stored bill model did not match its shape");
}

/** Interim `buildBillModel`: the read pages' lines as printed, versions recorded (BR8.1). */
export async function buildInterimModel(
  store: BillAnalysisStore,
  input: BuildBillModelInput,
): Promise<Result<{ caseId: CaseId; consistencyIssues: ConsistencyIssue[] }>> {
  const readings = await store.listPageReadings(input.sessionId);
  if (!readings.ok) return readings;
  const read = readings.value.filter((r) => r.state === "read");
  const header: InterimModel["header"] = {};
  for (const value of read.flatMap((r) => r.headerFields)) {
    if ("sealed" in value) continue; // restricted values stay sealed in the readings (BR1.7)
    header[value.field] ??= { text: value.text, confidence: value.confidence };
  }
  const model: InterimModel = {
    schemaVersion: INTERIM_SCHEMA_VERSION,
    kind: "interim",
    caseId: newId("CaseId"),
    header,
    lines: read.flatMap((r) =>
      r.lineRows.map((row) => {
        const net = row.cells.find((c) => c.field === "net");
        return {
          lineId: newId("LineId"),
          sourcePage: r.pageNumber,
          description: row.cells.find((c) => c.field === "description")?.text ?? "",
          net: { text: net?.text ?? "", confidence: net?.confidence ?? 0 },
        };
      }),
    ),
    unreadLines: read.flatMap((r) =>
      r.unreadLines.map((u) => ({ sourcePage: r.pageNumber, reason: u.reason })),
    ),
    ...(input.billStage ? { billStage: input.billStage } : {}),
    ruleLibraryVersion: input.snapshot.ruleLibraryVersion,
    referenceDataVersions: { ...input.snapshot.referenceDataVersions },
  };
  const written = await store.putBillModel(input.sessionId, model);
  if (!written.ok) return written;
  return ok({ caseId: model.caseId, consistencyIssues: [] });
}

/** Interim `runChecks`: every snapshot check could not run, recorded as a numbered run. */
export async function runInterimChecks(
  store: BillAnalysisStore,
  input: RunChecksInput,
): Promise<Result<{ checkRunId: CheckRunId; outcomes: CheckOutcome[] }>> {
  const model = await loadModel(store, input.sessionId);
  if (!model.ok) return model;
  const runs = await store.listCheckRuns(input.sessionId);
  if (!runs.ok) return runs;
  const outcomes: CheckOutcome[] = input.snapshot.checks.map((check) => ({
    checkId: check.checkId,
    outcome: "could-not-run",
    note: "not-built",
  }));
  const checkRunId = newId("CheckRunId");
  const written = await store.putCheckRun(input.sessionId, {
    schemaVersion: INTERIM_SCHEMA_VERSION,
    runNumber: (runs.value.at(-1)?.runNumber ?? 0) + 1,
    checkRunId,
    outcomes,
    ruleLibraryVersion: input.snapshot.ruleLibraryVersion,
  });
  if (!written.ok) return written;
  return ok({ checkRunId, outcomes });
}

/** Interim `viewCase`: the case details as read, none confirmed. */
export async function viewInterimCase(
  store: BillAnalysisStore,
  sessionId: SessionId,
): Promise<Result<CaseView>> {
  const model = await loadModel(store, sessionId);
  if (!model.ok) return model;
  const view: CaseView = { billStageMismatch: false };
  for (const field of CASE_FIELDS) {
    const value = model.value.header[field];
    if (value) view[field] = confident(value);
  }
  if (model.value.billStage) view.billStage = model.value.billStage;
  return ok(view);
}

/** Interim `viewLines`: every line as read, uncategorised, nothing to confirm. */
export async function viewInterimLines(
  store: BillAnalysisStore,
  sessionId: SessionId,
): Promise<Result<LinesView>> {
  const model = await loadModel(store, sessionId);
  if (!model.ok) return model;
  const lines: LineView[] = model.value.lines.map((line) => ({
    lineId: line.lineId,
    sourcePage: line.sourcePage,
    originalDescription: line.description,
    category: "uncategorised",
    netAmount: confident(line.net),
    confirmed: false,
  }));
  return ok({ lines, unreadLines: model.value.unreadLines, toConfirm: [] });
}

import "server-only";
import { createHash } from "node:crypto";
import type { Result } from "@/contracts/types/errors";
import type { CaseId, CheckId, CheckRunId, SessionId } from "@/contracts/types/ids";
import type {
  RunChecksAnswer,
  RunChecksInput,
  RunChecksOnLabelledInput,
} from "@/contracts/types/interfaces/units";
import type { CheckOutcome, CheckSetting, RuleSnapshot } from "@/contracts/types/shapes";
import { fail, ok } from "@/contracts/server/errors/result";
import { newId } from "@/contracts/server/ids/newId";
import { log } from "@/contracts/server/log/logger";
import type { BillLine, BillModel, ValueRead } from "@/units/bill-analysis/model/billModel";
import {
  CheckOutcomeRecord,
  LABELLED_BILL_VERSIONS,
  LabelledBill,
} from "@/units/bill-analysis/model/checks";
import type { ExtractionRecord } from "@/units/bill-analysis/model/reading";
import {
  readSnapshotContent,
  type SnapshotContent,
} from "@/units/bill-analysis/model/snapshotContent";
import { anyGateFieldLow } from "@/units/bill-analysis/builder/reapply";
import { checkIdOf, type CheckCode } from "@/units/bill-analysis/checks/checkIds";
import type { CheckFn } from "@/units/bill-analysis/checks/check";
import {
  CheckContext,
  OutcomeBuilder,
  byText,
  type CheckInput,
  type PageFact,
} from "@/units/bill-analysis/checks/context";
import { CHECK_DEFINITIONS } from "@/units/bill-analysis/checks/definitions";
import { CHECKS } from "@/units/bill-analysis/checks/registry";
import type { BillAnalysisStore } from "@/units/bill-analysis/store/billAnalysisStore";
import type { BillModelRepository } from "@/units/bill-analysis/store/billModelRepository";
import {
  sortedOutcomes,
  type CheckRunRepository,
} from "@/units/bill-analysis/store/checkRunRepository";

/*
 * The check runner: W5 `runChecks` and W6 `runChecksOnLabelled` (functional-spec.md sections 9
 * and 11; BR6.1 to BR6.14). States come from the snapshot only: a check set live or shadow runs, a
 * check set off or absent from the snapshot does not and records nothing, and a snapshot entry
 * with no code is ignored (BR6.1). bill-analysis never sets a state (BR6.3). The checks run in
 * check ID order over lines in their order, with no clock, random value or outside call, so the
 * same input and snapshot give identical outcomes (BR6.11; NFR6.1).
 */

/** The checks of the snapshot that run, with their state (BR6.1). */
export function runnableChecks(
  checks: readonly CheckSetting[],
): { code: CheckCode; state: "live" | "shadow" }[] {
  const states = new Map(checks.map((c) => [c.checkId as string, c.state]));
  const out: { code: CheckCode; state: "live" | "shadow" }[] = [];
  for (const def of CHECK_DEFINITIONS) {
    const state = states.get(checkIdOf(def.checkId));
    if (state === "live" || state === "shadow") out.push({ code: def.checkId, state });
  }
  return out;
}

/** The note of a `finding` outcome whose check also has candidates waiting (CN-FU7). */
export const AWAITING_CONFIRMATION_NOTE = "awaiting-confirmation";

/** One check's outcome from what it reported (BR6.4, BR6.5). */
function outcomeOf(
  code: CheckCode,
  state: "live" | "shadow",
  out: OutcomeBuilder,
): CheckOutcomeRecord {
  const base = { checkId: checkIdOf(code) as CheckId, stateAtRun: state };
  if (out.results.length > 0) {
    const results = [...out.results].sort((a, b) => byText(a.resultKey, b.resultKey));
    const unique = results.filter((r, i) => i === 0 || r.resultKey !== results[i - 1].resultKey);
    // Some results and some candidates waiting (CN-FU7): a finding, noted so the report lists the
    // check as waiting for the family's confirmation too.
    return {
      ...base,
      outcome: "finding",
      ...(out.awaiting > 0 ? { note: AWAITING_CONFIRMATION_NOTE } : {}),
      results: unique,
    };
  }
  if (out.awaiting > 0) {
    return {
      ...base,
      outcome: "could-not-run",
      reasonNotRun: "awaiting-confirmation",
      results: [],
    };
  }
  const notRun = out.notRun[0];
  if (notRun) {
    return {
      ...base,
      outcome: "could-not-run",
      reasonNotRun: notRun.reason,
      ...(notRun.missingInput ? { missingInput: notRun.missingInput } : {}),
      results: [],
    };
  }
  return { ...base, outcome: "no-finding", ...(out.note ? { note: out.note } : {}), results: [] };
}

/** "Could not run - internal error" for one check, logged with its check ID only (BR6.13). */
function internalError(code: CheckCode, state: "live" | "shadow"): CheckOutcomeRecord {
  log("unit.fault", { checkId: checkIdOf(code), step: "checks", code: "INTERNAL" });
  return {
    checkId: checkIdOf(code) as CheckId,
    stateAtRun: state,
    outcome: "could-not-run",
    reasonNotRun: "internal-error",
    results: [],
  };
}

/**
 * Runs every runnable check on one input (W5 steps 4 to 6). Each check's outcome is checked
 * against the stored outcome and result shapes as soon as it is made. A check that faults, or
 * whose outcome does not match those shapes, records "could not run - internal error", logged
 * with its check ID only, and every other check still runs and is stored (BR6.13). `registry`
 * replaces the checks in code (tests plant a faulting check this way).
 */
export function runAllChecks(
  input: CheckInput,
  checks: readonly CheckSetting[],
  registry: Readonly<Record<CheckCode, CheckFn>> = CHECKS,
): CheckOutcomeRecord[] {
  const context = new CheckContext(input);
  const outcomes: CheckOutcomeRecord[] = [];
  for (const { code, state } of runnableChecks(checks)) {
    const out = new OutcomeBuilder(code, context);
    try {
      registry[code](context, out);
      const parsed = CheckOutcomeRecord.safeParse(outcomeOf(code, state, out));
      outcomes.push(parsed.success ? parsed.data : internalError(code, state));
    } catch {
      outcomes.push(internalError(code, state));
    }
  }
  return sortedOutcomes(outcomes);
}

/** JSON with every object's keys sorted, so the same values always give the same text. */
function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value !== null && typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => byText(a, b));
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonical(v)}`).join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
}

/**
 * The input digest (BR6.11; entities.md CheckRun `inputDigest`): SHA-256 over the canonical form
 * of what the checks read: the bill model's case, bills, lines, unread lines, supporting records
 * and consistency issues (not its build time or the family's raw submissions, already applied),
 * the snapshot's settings and the page facts.
 */
export function inputDigest(input: CheckInput): string {
  const { model } = input;
  const caseRecord = { ...model.case } as Partial<BillModel["case"]>;
  delete caseRecord.builtAt;
  const read = {
    case: caseRecord,
    billDocuments: model.billDocuments,
    lines: model.lines,
    unreadLines: model.unreadLines,
    paymentReceipts: model.paymentReceipts,
    clinicalSummary: model.clinicalSummary,
    packageTerms: model.packageTerms,
    implantEvidence: model.implantEvidence,
    consistencyIssues: model.consistencyIssues,
    settings: input.settings,
    referenceDataVersions: input.referenceDataVersions,
    pages: input.pages,
  };
  return createHash("sha256").update(canonical(read), "utf8").digest("hex");
}

/**
 * The run purpose (BR6.6 as changed by CN-FU7, OQ-FU10): full once the family has submitted the
 * case details ("Confirm and see my report"), so every later run is full and a result that uses a
 * value still to confirm waits instead (`OutcomeBuilder.add`). Before that, first-look while any
 * line of a checked bill is to confirm or any gate case field is low and unconfirmed, and full once
 * none is. Empty fields and times never hold it.
 */
export function purposeOf(model: BillModel, content: SnapshotContent): "first-look" | "full" {
  if (model.caseConfirmation !== undefined) return "full";
  const checked = new Set(
    model.billDocuments.filter((d) => d.checked).map((d) => d.billDocumentId),
  );
  const lineToConfirm = model.lines.some((l) => checked.has(l.billDocumentId) && l.toConfirm);
  return lineToConfirm || anyGateFieldLow(model.case, content.settings) ? "first-look" : "full";
}

/** The page facts the checks read from the session's readings (DOC-02; BR6.4 page-unreadable). */
export function pageFactsOf(readings: readonly ExtractionRecord[]): PageFact[] {
  return readings
    .map((r) => ({
      fileId: r.fileId,
      pageNumber: r.pageNumber,
      state: r.state,
      ...(r.pageOfPage ? { pageOfPage: { ...r.pageOfPage } } : {}),
    }))
    .sort((a, b) => byText(a.fileId, b.fileId) || a.pageNumber - b.pageNumber);
}

/** The check input from a model and a snapshot. */
export function checkInputOf(
  model: BillModel,
  content: SnapshotContent,
  snapshot: RuleSnapshot,
  pages: readonly PageFact[],
): CheckInput {
  return {
    model,
    settings: content.settings,
    catalogue: content.catalogue.entries,
    abbreviations: content.catalogue.abbreviations,
    ...(content.referenceItems ? { referenceItems: content.referenceItems } : {}),
    referenceDataVersions: snapshot.referenceDataVersions,
    pages,
  };
}

/** One `checks.run` event per check, with its reason code when it could not run (CN-9). */
function logOutcomes(outcomes: readonly CheckOutcomeRecord[], checkRunId?: CheckRunId): void {
  for (const outcome of outcomes) {
    log("checks.run", {
      checkId: outcome.checkId,
      ...(outcome.reasonNotRun ? { reasonCode: outcome.reasonNotRun } : {}),
      ...(checkRunId ? { checkRunId } : {}),
      count: outcome.results.length,
    });
  }
}

/** What `runChecks` is built with. */
export interface RunDeps {
  readonly store: BillAnalysisStore;
  readonly models: BillModelRepository;
  readonly runs: CheckRunRepository;
  /** Stamps the run's start and end only; the checks themselves never read a clock (BR6.11). */
  readonly now?: () => Date;
}

const isoSeconds = (date: Date) => date.toISOString().replace(/\.\d{3}Z$/, "Z");

/**
 * W5, `runChecks` (functional-spec.md section 9). Refused with `SESSION_INVALID` once deletion
 * has started; `NOT_FOUND` without a bill model. The run is stored with the next run number and
 * its outcomes (sorted by check ID, results by result key) and returned with shadow outcomes
 * marked; findings-report never shows a shadow outcome (BR6.2). The time limit is 60 s; a
 * 2,000-line case runs well inside 5 s (NFR1.2).
 */
export async function runChecks(
  deps: RunDeps,
  input: RunChecksInput,
): Promise<Result<RunChecksAnswer>> {
  const sessionId: SessionId = input.sessionId;
  const now = deps.now ?? (() => new Date());
  const closed = await deps.store.isClosed(sessionId);
  if (!closed.ok) return closed;
  if (closed.value) return fail("SESSION_INVALID", "session deletion has started");
  const content = readSnapshotContent(input.snapshot);
  if (!content.ok) return content;
  const model = await deps.models.load(sessionId);
  if (!model.ok) return model;
  const readings = await deps.store.listPageReadings(sessionId);
  if (!readings.ok) return readings;
  const startedAt = isoSeconds(now());
  const started = performance.now();
  const checkInput = checkInputOf(
    model.value,
    content.value,
    input.snapshot,
    pageFactsOf(readings.value),
  );
  const outcomes = runAllChecks(checkInput, input.snapshot.checks);
  const checkRunId = newId("CheckRunId");
  // The purpose decided here is stored with the run and answered with it (change note CN-CP1),
  // so case-processing passes it on and never decides it itself.
  const purpose = purposeOf(model.value, content.value);
  const recorded = await deps.runs.record(sessionId, {
    schemaVersion: 1,
    kind: "check-run",
    checkRunId,
    sessionId,
    purpose,
    ruleLibraryVersion: input.snapshot.ruleLibraryVersion,
    referenceDataVersions: { ...input.snapshot.referenceDataVersions },
    inputDigest: inputDigest(checkInput),
    startedAt,
    completedAt: isoSeconds(now()),
    outcomes,
  });
  if (!recorded.ok) return recorded;
  logOutcomes(outcomes, checkRunId);
  log("checks.run", {
    checkRunId,
    durationMs: performance.now() - started,
    count: outcomes.length,
  });
  return ok({ checkRunId, purpose, outcomes });
}

/** Every value of a labelled bill confirmed (BR6.14). */
function confirmed<T>(value: ValueRead<T> | undefined): ValueRead<T> | undefined {
  return value ? { ...value, confirmed: true } : undefined;
}

const LINE_VALUES = [
  "serviceDate",
  "serviceTime",
  "quantity",
  "unitRate",
  "grossAmount",
  "discount",
  "tax",
  "netAmount",
  "mrp",
] as const;

/** A fixed placeholder ID: a labelled run has no session and no case (W6 step 3). */
const LABELLED_CASE = "cas_labelledBill0000000000" as CaseId;
const LABELLED_SESSION = "ses_labelledBill0000000000" as SessionId;

/** The in-memory bill model of a labelled bill, every value confirmed; nothing is stored. */
export function modelOfLabelled(bill: LabelledBill, content: SnapshotContent): BillModel {
  const lines: BillLine[] = [];
  const billDocuments = bill.billDocuments.map((doc) => {
    const { lines: docLines, ...rest } = doc;
    for (const line of docLines) {
      const next: Record<string, unknown> = {
        ...line,
        caseId: LABELLED_CASE,
        billDocumentId: doc.billDocumentId,
        descriptionConfirmed: true,
        toConfirm: false,
        confirmed: true,
      };
      for (const field of LINE_VALUES) {
        const v = confirmed(line[field] as ValueRead<unknown> | undefined);
        if (v) next[field] = v;
      }
      lines.push(next as BillLine);
    }
    const totals: Record<string, unknown> = { ...rest.totals };
    for (const [field, value] of Object.entries(rest.totals)) {
      if (Array.isArray(value)) {
        totals[field] = value.map((v) =>
          "amount" in v ? { ...v, amount: confirmed(v.amount) } : confirmed(v),
        );
      } else if (value && typeof value === "object") {
        totals[field] = confirmed(value as ValueRead<unknown>);
      }
    }
    return { ...rest, caseId: LABELLED_CASE, totals } as BillModel["billDocuments"][number];
  });
  const withCase = <T extends object>(record: T) => ({ ...record, caseId: LABELLED_CASE });
  return {
    schemaVersion: 1,
    kind: "bill-model",
    case: {
      ...bill.case,
      caseId: LABELLED_CASE,
      sessionId: LABELLED_SESSION,
      ruleLibraryVersion: "labelled",
      referenceDataVersions: {},
      builtAt: "1970-01-01T00:00:00Z",
    },
    billDocuments,
    lines,
    unreadLines: [],
    paymentReceipts: bill.paymentReceipts.map((r) =>
      withCase({
        ...r,
        amount: confirmed(r.amount)!,
        ...(r.date ? { date: confirmed(r.date)! } : {}),
      }),
    ),
    ...(bill.clinicalSummary ? { clinicalSummary: withCase(bill.clinicalSummary) } : {}),
    ...(bill.packageTerms ? { packageTerms: withCase(bill.packageTerms) } : {}),
    implantEvidence: bill.implantEvidence.map(withCase),
    consistencyIssues: [],
    lineCorrections: [],
    settings: content.settings,
  } as BillModel;
}

/**
 * W6, `runChecksOnLabelled` (functional-spec.md section 11; BR6.14): the version is read first
 * (`SCHEMA_VERSION_UNKNOWN`), then the whole file is checked against the LabelledBill shape
 * (`VALIDATION_FAILED` for any field outside it). The checks then run exactly as for a family's
 * bill on an in-memory model with every value confirmed. Every outcome is returned, shadow
 * included; nothing is stored and no session is involved.
 */
export function runChecksOnLabelled(input: RunChecksOnLabelledInput): Result<CheckOutcome[]> {
  const version = input.labelledBill.schemaVersion;
  if (!(LABELLED_BILL_VERSIONS as readonly unknown[]).includes(version)) {
    return fail("SCHEMA_VERSION_UNKNOWN", "labelled bill version is not known");
  }
  const parsed = LabelledBill.safeParse(input.labelledBill);
  if (!parsed.success) return fail("VALIDATION_FAILED", "labelled bill does not match its shape");
  const content = readSnapshotContent(input.snapshot);
  if (!content.ok) return content;
  const model = modelOfLabelled(parsed.data, content.value);
  const outcomes = runAllChecks(
    checkInputOf(model, content.value, input.snapshot, []),
    input.snapshot.checks,
  );
  logOutcomes(outcomes);
  return ok(outcomes);
}

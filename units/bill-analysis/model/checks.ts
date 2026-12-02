import "server-only";
import { z } from "zod";
import { ids, instant, versionLabel } from "@/contracts/server/schemas/primitives";
import {
  CheckOutcome,
  CheckResult,
  referenceDataVersions,
} from "@/contracts/server/schemas/shapes";
import {
  BillDocument,
  BillLine,
  CaseRecord,
  ClinicalSummary,
  ImplantEvidence,
  PackageTerms,
  PaymentReceipt,
} from "@/units/bill-analysis/model/billModel";
import { CHECK_CODES } from "@/units/bill-analysis/checks/checkIds";

/*
 * The check part of the bill-analysis entity model (entities.md Part 3; plan Step 22). Strict zod
 * shapes: an unknown field at any depth is refused (NFR7.4). The outcome and result shapes are the
 * contracts unit's (change notes CN-8 and CN-12), made stricter here for what this unit stores:
 * every stored outcome names its state at run time, a could-not-run outcome always says why, and
 * only a finding carries results (BR6.2, BR6.4, BR6.5). No field holds bill text (NFR17.1).
 */

/** The waves a check belongs to (entities.md CheckDefinitionInCode; Functional Design Q8 A). */
export const WAVES = ["launch", "guidance", "shadow"] as const;
/** The check families. */
export const FAMILIES = [
  "CAL",
  "DUP",
  "LOS",
  "RM",
  "RX",
  "CON",
  "IMP",
  "PKG",
  "DOC",
  "CLN",
] as const;

/** One check as this unit builds it; its state and numbers come from the snapshot (ADR-006). */
export const CheckDefinitionInCode = z.strictObject({
  checkId: z.enum(CHECK_CODES),
  family: z.enum(FAMILIES),
  wave: z.enum(WAVES),
  /** The documents, values and reference lists the check needs, as keys. */
  inputs: z
    .array(
      z
        .string()
        .min(1)
        .max(64)
        .regex(/^[a-z][a-z0-9-]*$/),
    )
    .min(1)
    .max(8),
  /** The check's own class, or `per-result` when the rules decide it per result. */
  suggestedClass: z.enum(["likely-error", "worth-asking", "explained", "per-result"]),
  confidence: z.enum(["high", "medium", "low", "per-result"]),
  /** The business rules the check enforces. */
  rules: z
    .array(z.string().regex(/^BR\d{1,2}\.\d{1,2}$/))
    .min(1)
    .max(8),
});
/** A check definition. */
export type CheckDefinitionInCode = z.output<typeof CheckDefinitionInCode>;

/**
 * A stored outcome (entities.md CheckOutcome): `stateAtRun` always set; `reasonNotRun` exactly
 * when it could not run; `results` non-empty exactly when it found something (BR6.4, BR6.5).
 */
export const CheckOutcomeRecord = CheckOutcome.extend({
  stateAtRun: z.enum(["live", "shadow"]),
  results: z.array(CheckResult).max(20_000),
}).superRefine((outcome, ctx) => {
  const notRun = outcome.outcome === "could-not-run";
  if (notRun !== (outcome.reasonNotRun !== undefined)) {
    ctx.addIssue({ code: "custom", message: "a reason exactly when it could not run (BR6.4)" });
  }
  if (!notRun && outcome.missingInput !== undefined) {
    ctx.addIssue({ code: "custom", message: "a missing input only when it could not run" });
  }
  if ((outcome.outcome === "finding") !== outcome.results.length > 0) {
    ctx.addIssue({ code: "custom", message: "results exactly when it found something" });
  }
});
/** A stored outcome. */
export type CheckOutcomeRecord = z.output<typeof CheckOutcomeRecord>;

/** The schema version of a stored check run. */
export const CHECK_RUN_SCHEMA_VERSION = 1;

/** One pass of the checks over the bill model with one snapshot (entities.md CheckRun). */
export const CheckRunRecord = z
  .strictObject({
    schemaVersion: z.literal(CHECK_RUN_SCHEMA_VERSION),
    kind: z.literal("check-run"),
    checkRunId: ids.CheckRunId,
    sessionId: ids.SessionId,
    runNumber: z.int().min(1).max(100_000),
    purpose: z.enum(["first-look", "full"]),
    ruleLibraryVersion: versionLabel,
    referenceDataVersions,
    /** SHA-256 over the canonical form of the values the checks read (BR6.11). */
    inputDigest: z.string().regex(/^[0-9a-f]{64}$/),
    startedAt: instant,
    completedAt: instant.optional(),
    outcomes: z.array(CheckOutcomeRecord).max(CHECK_CODES.length),
  })
  .superRefine((run, ctx) => {
    const order = run.outcomes.map((o) => o.checkId);
    const sorted = [...order].sort();
    if (order.some((id, i) => id !== sorted[i]) || new Set(order).size !== order.length) {
      ctx.addIssue({ code: "custom", message: "one outcome per check, sorted by check ID" });
    }
    for (const outcome of run.outcomes) {
      const keys = outcome.results.map((r) => r.resultKey);
      const ordered = [...keys].sort();
      if (keys.some((k, i) => k !== ordered[i]) || new Set(keys).size !== keys.length) {
        ctx.addIssue({ code: "custom", message: "results sorted by result key, each once" });
        return;
      }
    }
  });
/** A stored check run. */
export type CheckRunRecord = z.output<typeof CheckRunRecord>;

/** The labelled-bill file versions this unit reads (BR6.14; contracts BR4.1). */
export const LABELLED_BILL_VERSIONS = [1] as const;

const confirmedField = CaseRecord.shape.hospitalName
  .unwrap()
  .extend({ confirmed: z.literal(true) });
const labelledCase = CaseRecord.omit({
  caseId: true,
  sessionId: true,
  ruleLibraryVersion: true,
  referenceDataVersions: true,
  builtAt: true,
}).extend({
  hospitalName: confirmedField.optional(),
  hospitalCity: confirmedField.optional(),
  admissionDate: confirmedField.optional(),
  admissionTime: confirmedField.optional(),
  dischargeDate: confirmedField.optional(),
  dischargeTime: confirmedField.optional(),
  treatmentType: confirmedField.optional(),
  paymentMode: confirmedField.optional(),
  insurerOrTpa: confirmedField.optional(),
});

/** A labelled bill document with its lines (entities.md LabelledBill `billDocuments`). */
export const LabelledBillDocument = BillDocument.omit({ caseId: true }).extend({
  lines: z.array(BillLine.omit({ caseId: true, billDocumentId: true })).max(20_000),
});

/**
 * The input of `runChecksOnLabelled` (entities.md LabelledBill; accuracy-runner only): the
 * confirmed bill model in a portable form, with no session and no patient identifiers. Every
 * value is taken as confirmed when the checks run (BR6.14).
 */
export const LabelledBill = z.strictObject({
  schemaVersion: z.literal(1),
  testBillId: ids.TestBillId,
  case: labelledCase,
  billDocuments: z.array(LabelledBillDocument).min(1).max(1000),
  paymentReceipts: z.array(PaymentReceipt.omit({ caseId: true })).max(1000),
  clinicalSummary: ClinicalSummary.omit({ caseId: true }).optional(),
  packageTerms: PackageTerms.omit({ caseId: true }).optional(),
  implantEvidence: z.array(ImplantEvidence.omit({ caseId: true })).max(1000),
});
/** A labelled bill. */
export type LabelledBill = z.output<typeof LabelledBill>;

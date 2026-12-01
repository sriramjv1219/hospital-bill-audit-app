import "server-only";
import type { Result } from "@/contracts/types/errors";
import type { ApplyCaseConfirmationInput } from "@/contracts/types/interfaces/units";
import { fail, ok } from "@/contracts/server/errors/result";
import { anyGateFieldLow, applyCaseFields } from "@/units/bill-analysis/builder/reapply";
import type { BillAnalysisStore } from "@/units/bill-analysis/store/billAnalysisStore";
import type { BillModelRepository } from "@/units/bill-analysis/store/billModelRepository";

/** What the corrections are built with. */
export interface CorrectionDeps {
  readonly store: BillAnalysisStore;
  readonly repository: BillModelRepository;
  readonly now?: () => Date;
}

const isoSeconds = (date: Date) => date.toISOString().replace(/\.\d{3}Z$/, "Z");

/**
 * W3, confirming case details (functional-spec.md section 5; BR2.6, BR3.11). Each submitted field
 * is confirmed with confidence 1: source `read` when it equals what was read, else `family`. A
 * changed bill stage or payment mode is stored on the case and takes effect when case-processing
 * rebuilds the model and re-runs the checks (AC3.1.4). The submission is kept with the model and
 * merged with earlier ones, so a rebuild re-applies it (BR3.1). `detailsConfirmed` becomes true
 * once the family has submitted and no gate field is low and unconfirmed; a low admission or
 * discharge time never holds it (R-13). `NOT_FOUND` without a model; `SESSION_INVALID` once
 * deletion has started.
 */
export async function applyCaseConfirmation(
  deps: CorrectionDeps,
  input: ApplyCaseConfirmationInput,
): Promise<Result<void>> {
  const closed = await deps.store.isClosed(input.sessionId);
  if (!closed.ok) return closed;
  if (closed.value) return fail("SESSION_INVALID", "session deletion has started");
  const now = deps.now ?? (() => new Date());
  return deps.repository.change(input.sessionId, async (model) => {
    if (!model) return fail("NOT_FOUND", "the session has no case");
    const fields = { ...model.caseConfirmation?.fields, ...input.fields };
    const confirmed = applyCaseFields(model.case, input.fields);
    const caseRecord = {
      ...confirmed,
      ...(input.fields.billStage ? { billStage: input.fields.billStage } : {}),
      detailsConfirmed: !anyGateFieldLow(confirmed, model.settings),
    };
    return ok({
      model: {
        ...model,
        case: caseRecord,
        caseConfirmation: { fields, submittedAt: isoSeconds(now()) },
      },
      value: undefined,
    });
  });
}

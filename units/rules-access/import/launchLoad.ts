import "server-only";
import type { Result } from "@/contracts/types/errors";
import type { ChangeId, StaffId } from "@/contracts/types/ids";
import { newId } from "@/contracts/server/ids/newId";
import { CHECK_DECLARATIONS } from "@/contracts/server/declarations/checkDeclarations";
import { fail, ok, okVoid } from "@/contracts/server/errors/result";
import { log } from "@/contracts/server/log/logger";
import { GRIEVANCE_STEP_KEYS } from "@/contracts/server/vocabulary/vocabulary";
import { publishChange } from "@/units/rules-access/library/publish";
import { addDays, istDay } from "@/units/rules-access/library/time";
import {
  readImportFile,
  proposeImport,
  type BeforeSave,
  type ImportFailure,
} from "@/units/rules-access/import/launchImport";
import type { ItemEdit } from "@/units/rules-access/model/library";
import { RuleChange } from "@/units/rules-access/model/library";
import type { RulesAccessStore } from "@/units/rules-access/store/store";

/** The labelling categories at launch: the ADR-010 list, with no value threshold (BR6.6). */
export const LAUNCH_COMPLEX_CATEGORIES = [
  "ICU/HDU",
  "OT & Procedure",
  "Anaesthesia",
  "Implants & Devices",
  "Blood & Blood Products",
] as const;

/** What the launch load needs. */
export interface LaunchLoadInput {
  /** The import files (reference lists and catalogue), in the order to load them. */
  readonly files: readonly Uint8Array[];
  /** The staff member who proposes and approves: the builder (BR6.6). */
  readonly staffId: StaffId;
  readonly now: Date;
  /** Where the labelling settings and check rows come from, shown as their source. */
  readonly source: string;
  /**
   * Checks to store as `live`, each with a promotion record ID. Real launch data never passes this:
   * a check becomes live only through promotion (BR4.1, BR6.6). It exists so that SYNTHETIC test and
   * demo libraries can mirror bill-analysis's fixture states.
   */
  readonly liveChecks?: ReadonlyMap<string, string>;
}

/**
 * The launch library must hold a grievance timeline for each of the six ladder steps (change note
 * CN-21; findings-report R-26, BR13.1). Every file is read first; when all of them read cleanly and
 * a step is missing, the load is refused before anything is applied. A file that does not read is
 * left to the load itself, which stops at it exactly as before.
 */
async function checkLadderSteps(
  store: RulesAccessStore,
  files: readonly Uint8Array[],
): Promise<Result<void>> {
  const steps = new Set<string>();
  for (const bytes of files) {
    const plan = await readImportFile(store, bytes, { channel: "command" });
    if (!plan.ok) return okVoid();
    for (const edit of plan.value.edits) {
      if (edit.targetType !== "reference-item" || !edit.targetKey.startsWith(TIMELINE_PREFIX))
        continue;
      const value = (edit.after as { value?: { step?: unknown } } | undefined)?.value;
      if (typeof value?.step === "string") steps.add(value.step);
    }
  }
  const missing = GRIEVANCE_STEP_KEYS.filter((step) => !steps.has(step));
  if (missing.length === 0) return okVoid();
  log("library.import", { code: "VALIDATION_FAILED" });
  return fail(
    "VALIDATION_FAILED",
    `the launch library lacks a grievance timeline for: ${missing.join(", ")}`,
  );
}

const TIMELINE_PREFIX = "grievance-timeline/";

/** What the launch load did. */
export interface LaunchLoadReport {
  readonly changeIds: readonly ChangeId[];
  readonly libraryVersion: number;
}

/**
 * The data path of the builder's launch load (BR6.6; plan Step 9): each import file becomes one
 * change set that is proposed and then approved by the builder as a self-approval with the reason
 * "launch load"; then the labelling settings (an ordinary change) and a shadow row for every declared
 * check (the rows the declaration sync would add, BR4.2). Stops at the first refusal and applies
 * nothing after it.
 *
 * It checks no account itself. The launch load reaches it through `ChangeService.launchLoad`, which
 * checks the named account and passes `beforeSave`, so each change's access-log entry is written
 * before that change is saved (BR10.3, BR11.1, BR11.2). Only the sample loader for throwaway
 * databases calls it without them (`runSampleLoad`).
 */
export async function loadLaunchData(
  store: RulesAccessStore,
  input: LaunchLoadInput,
  beforeSave?: BeforeSave,
): Promise<Result<LaunchLoadReport> | ImportFailure> {
  const changeIds: ChangeId[] = [];
  let version = 0;
  const approve = async (changeId: ChangeId, kind: "import" | "edit" | "declaration-sync") => {
    const published = await publishChange(
      store,
      {
        changeId,
        approvedBy: input.staffId,
        selfApprovalReason: "launch load",
        now: input.now,
      },
      {
        allowLive: input.liveChecks !== undefined && kind === "declaration-sync",
        declarationSync: false,
      },
    );
    if (published.ok) version = published.value.number;
    return published;
  };

  const ladder = await checkLadderSteps(store, input.files);
  if (!ladder.ok) return ladder;

  for (const bytes of input.files) {
    const plan = await readImportFile(store, bytes, { channel: "command" });
    if (!plan.ok) return plan;
    const proposed = await proposeImport(store, {
      plan: plan.value,
      staffId: input.staffId,
      why: "launch load",
      source: input.source,
      now: input.now,
      ...(beforeSave ? { beforeSave } : {}),
    });
    if (!proposed.ok) return proposed;
    const approved = await approve(proposed.value.changeId, "import");
    if (!approved.ok) return approved;
    changeIds.push(proposed.value.changeId);
  }

  const today = istDay(input.now);
  const provenance = (reason: string) => ({
    source: `${reason} by launch load`,
    effectiveFrom: today,
    owner: input.staffId,
    reviewDate: addDays(today, 365),
  });
  const propose = async (
    kind: "edit" | "declaration-sync",
    edits: ItemEdit[],
    why: string,
  ): Promise<Result<ChangeId>> => {
    const change = RuleChange.safeParse({
      changeId: newId("ChangeId"),
      kind,
      status: "proposed",
      edits,
      why,
      source: input.source.slice(0, 500),
      proposedBy: input.staffId,
      proposedAt: input.now.toISOString(),
      selfApproved: false,
    });
    if (!change.success)
      return fail("VALIDATION_FAILED", "the launch change did not match its shape");
    if (beforeSave) {
      const logged = await beforeSave(change.data.changeId);
      if (!logged.ok) return logged;
    }
    const saved = await store.saveProposedChange(change.data);
    if (!saved.ok) return saved;
    return ok(change.data.changeId);
  };

  const labelling = await propose(
    "edit",
    [
      {
        targetType: "labelling-settings",
        targetKey: "settings",
        operation: "add",
        after: {
          complexCategories: [...LAUNCH_COMPLEX_CATEGORIES],
          medicalNecessityIsComplex: true,
          ...provenance("labelling settings"),
        },
      },
    ],
    "launch load",
  );
  if (!labelling.ok) return labelling;
  const labellingApproved = await approve(labelling.value, "edit");
  if (!labellingApproved.ok) return labellingApproved;
  changeIds.push(labelling.value);

  const checkEdits: ItemEdit[] = CHECK_DECLARATIONS.map((d) => {
    const promotion = input.liveChecks?.get(d.checkId);
    return {
      targetType: "check",
      targetKey: d.checkId,
      operation: "add",
      after: {
        state: promotion ? "live" : "shadow",
        thresholds: Object.fromEntries(d.thresholds.map((t) => [t.key, t.startingValue])),
        ...(promotion ? { promotionRecordId: promotion } : {}),
        ...provenance(promotion ? "synthetic sample promotion" : "declaration sync"),
      },
    };
  });
  const checks = await propose("declaration-sync", checkEdits, "declaration sync");
  if (!checks.ok) return checks;
  const checksApproved = await approve(checks.value, "declaration-sync");
  if (!checksApproved.ok) return checksApproved;
  changeIds.push(checks.value);

  log("library.sync", { changeKind: "declaration-sync", count: checkEdits.length });
  return ok({ changeIds, libraryVersion: version });
}

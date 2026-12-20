// Shared helpers for the rules-access unit tests. Synthetic data only: every owner, source and
// value below is invented for software tests.
import type { ChangeId, StaffId } from "@/contracts/types/ids";
import { newId } from "@/contracts/server/ids/newId";
import { createRulesAccess, type RulesAccessUnit } from "@/units/rules-access";
import { publishChange } from "@/units/rules-access/library/publish";
import { proposeImport } from "@/units/rules-access/import/launchImport";
import { InMemoryAccessStore } from "@/units/rules-access/store/memoryAccessStore";
import type { ItemEdit } from "@/units/rules-access/model/library";
import { RuleChange } from "@/units/rules-access/model/library";
import { ORDINARY_EDIT_RULES, type EditRules } from "@/units/rules-access/model/editValidation";
import { InMemoryRulesAccessStore } from "@/units/rules-access/store/memoryStore";
import type { RulesAccessStore } from "@/units/rules-access/store/store";

/** The fixed instant the tests treat as now: 11:30 IST on 2026-12-02. */
export const NOW = new Date("2026-12-02T06:00:00Z");
/** The builder, as proposer, approver and owner. */
export const BUILDER = "stf_SyntheticSetupOwner001" as StaffId;
/** A second staff member, for tests that need a different approver. */
export const FOUNDER = "stf_SyntheticFounderOwn002" as StaffId;

/** A clock the test can move. */
export function clock(start: Date = NOW) {
  let at = start.getTime();
  return {
    now: () => new Date(at),
    advance: (ms: number) => void (at += ms),
    set: (date: Date) => void (at = date.getTime()),
  };
}

/** Provenance for an edit, all four fields. */
export function provenance(overrides: Partial<Record<string, string>> = {}) {
  return {
    source: "SYNTHETIC - NOT REAL DATA",
    effectiveFrom: "2026-01-01",
    owner: BUILDER,
    reviewDate: "2027-01-01",
    ...overrides,
  };
}

/** An `add` edit of a reference item. */
export function refAdd(
  list: string,
  key: string,
  value: Record<string, unknown>,
  extra: Record<string, unknown> = {},
  prov: Partial<Record<string, string>> = {},
): ItemEdit {
  return {
    targetType: "reference-item",
    targetKey: `${list}/${key}`,
    operation: "add",
    after: { value, ...extra, ...provenance(prov) },
  };
}

/** A `replace` edit of a reference item, written against `before`. */
export function refReplace(
  list: string,
  key: string,
  before: number,
  value: Record<string, unknown>,
  extra: Record<string, unknown> = {},
  prov: Partial<Record<string, string>> = {},
): ItemEdit {
  return {
    targetType: "reference-item",
    targetKey: `${list}/${key}`,
    operation: "replace",
    beforeRevision: before,
    after: { value, ...extra, ...provenance(prov) },
  };
}

/** The labelling settings `add` edit. */
export function labellingAdd(): ItemEdit {
  return {
    targetType: "labelling-settings",
    targetKey: "settings",
    operation: "add",
    after: {
      complexCategories: ["ICU/HDU"],
      medicalNecessityIsComplex: true,
      ...provenance(),
    },
  };
}

/** Proposes `edits` as one change and approves it as a self-approval, returning the new version number. */
export async function applyEdits(
  store: RulesAccessStore,
  edits: ItemEdit[],
  options: {
    by?: StaffId;
    reason?: string;
    kind?: "edit" | "import" | "declaration-sync" | "promotion";
    rules?: EditRules;
    now?: Date;
  } = {},
) {
  const change = RuleChange.parse({
    changeId: newId("ChangeId"),
    kind: options.kind ?? "edit",
    status: "proposed",
    edits,
    why: "synthetic test change",
    source: "SYNTHETIC - NOT REAL DATA",
    proposedBy: BUILDER,
    proposedAt: (options.now ?? NOW).toISOString(),
    selfApproved: false,
  });
  const saved = await store.saveProposedChange(change);
  if (!saved.ok) throw new Error(`save failed: ${saved.error.code}`);
  const published = await publishChange(
    store,
    {
      changeId: change.changeId,
      approvedBy: options.by ?? BUILDER,
      selfApprovalReason: options.reason ?? "synthetic test",
      now: options.now ?? NOW,
    },
    options.rules ?? ORDINARY_EDIT_RULES,
  );
  return { changeId: change.changeId as ChangeId, published };
}

/** A fresh in-memory unit with a fixed clock; the store is returned for direct reads. */
export function freshUnit(now: () => Date = () => NOW) {
  const store = new InMemoryRulesAccessStore();
  const unit: RulesAccessUnit = createRulesAccess({ store, now });
  // The builder account the imports and the launch load run as (review R-01): active, ops and
  // domain admin, in the unit's in-memory access store.
  (unit.access.store as InMemoryAccessStore).seedAccount({
    staffId: BUILDER,
    displayName: "Synthetic Builder",
    roles: ["ops", "domain-admin"],
    issuer: "https://fake-provider.test",
    subject: "synthetic-fresh-unit-builder",
    active: true,
    createdAt: NOW.toISOString(),
  });
  return { store, unit };
}

export { proposeImport };

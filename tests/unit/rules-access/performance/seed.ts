// A synthetic library of a chosen size for the timing and memory tests (plan Step 11; NFR1.1, NFR14.2).
// Every name, code and price is invented ("SYNTHETIC - NOT REAL DATA").
import { newId } from "@/contracts/server/ids/newId";
import { CATEGORIES } from "@/contracts/server/vocabulary/vocabulary";
import { RuleChange, type NewRevision } from "@/units/rules-access/model/library";
import type { RulesAccessStore } from "@/units/rules-access/store/store";
import { BUILDER, NOW } from "../helpers";

const COMMON = {
  ended: false,
  source: "SYNTHETIC - NOT REAL DATA",
  effectiveFrom: "2026-01-01",
  owner: BUILDER,
  reviewDate: "2027-01-01",
} as const;

/** One catalogue revision of about 1 KB, as the entry cost estimate assumes. */
export function catalogueRow(i: number): NewRevision {
  return {
    itemType: "catalogue-entry",
    itemKey: `synthetic-entry-${String(i).padStart(6, "0")}`,
    revision: 1,
    value: {
      kind: "drug",
      standardName: `Synthetic medicine number ${i} tablet`,
      category: CATEGORIES[6],
      synonyms: Array.from({ length: 6 }, (_, k) => `Synthetic brand ${i}-${k} tab`),
      hospitalCodes: Array.from({ length: 4 }, (_, k) => ({
        hospital: `Synthetic Hospital ${k} (synthetic)`,
        code: `SYN${i}-${k}`,
      })),
      genericName: `syntheticol-${i}`,
      strength: "500 mg",
      dosageForm: "tablet",
      packSize: 10,
    },
    ...COMMON,
  };
}

/** One reference-item revision: a NPPA ceiling. */
export function ceilingRow(i: number): NewRevision {
  return {
    itemType: "reference-item",
    itemKey: `nppa-ceiling/synthetic-ceiling-${String(i).padStart(6, "0")}`,
    revision: 1,
    value: { value: { ceilingPaisePerUnit: 100 + (i % 500) }, unit: "tablet" },
    ...COMMON,
  };
}

/**
 * Writes `catalogue` entries and `references` reference items, plus the labelling settings, as
 * version 1 (written straight through the store's transaction, as one change).
 */
export async function seedLibrary(
  store: RulesAccessStore,
  size: { catalogue: number; references: number },
): Promise<void> {
  const change = RuleChange.parse({
    changeId: newId("ChangeId"),
    kind: "import",
    status: "proposed",
    edits: [
      {
        targetType: "labelling-settings",
        targetKey: "settings",
        operation: "add",
        after: { x: 1 },
      },
    ],
    why: "synthetic seed",
    source: "SYNTHETIC - NOT REAL DATA",
    proposedBy: BUILDER,
    proposedAt: NOW.toISOString(),
    selfApproved: false,
  });
  const saved = await store.saveProposedChange(change);
  if (!saved.ok) throw new Error("seed: save failed");
  const done = await store.withLibraryLock(async (tx) => {
    await tx.closeChange(change.changeId, {
      status: "approved",
      approvedBy: BUILDER,
      approvedAt: NOW.toISOString(),
      selfApproved: true,
      selfApprovalReason: "synthetic seed",
      libraryVersion: 1,
    });
    const version = await tx.insertVersion({
      number: 1,
      publishedAt: NOW.toISOString(),
      changeId: change.changeId,
      chainHash: "e".repeat(64),
    });
    if (!version.ok) return version;
    const rows: NewRevision[] = [
      {
        itemType: "labelling-settings",
        itemKey: "settings",
        revision: 1,
        value: { complexCategories: ["ICU/HDU"], medicalNecessityIsComplex: true },
        ...COMMON,
      },
    ];
    for (let i = 0; i < size.catalogue; i += 1) rows.push(catalogueRow(i));
    for (let i = 0; i < size.references; i += 1) rows.push(ceilingRow(i));
    return tx.insertRevisions(1, rows);
  });
  if (!done.ok) throw new Error(`seed failed: ${done.error.code}`);
}

/** Records one timing result: to the file named by RULES_ACCESS_PERF_RESULTS when set, and always to the console. */
export async function record(result: Record<string, unknown>): Promise<void> {
  const line = JSON.stringify({ at: new Date().toISOString(), ...result });
  console.info(`[rules-access perf] ${line}`);
  const file = process.env.RULES_ACCESS_PERF_RESULTS;
  if (file) {
    const { appendFile } = await import("node:fs/promises");
    await appendFile(file, `${line}\n`);
  }
}

/** The 95th percentile of a list of millisecond timings. */
export function p95(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.ceil(sorted.length * 0.95) - 1)];
}

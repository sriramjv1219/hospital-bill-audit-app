import { readFileSync } from "node:fs";
import path from "node:path";
import type { Result } from "@/contracts/types/errors";
import type { StaffId } from "@/contracts/types/ids";
import { newId } from "@/contracts/server/ids/newId";
import { CHECK_CODES, checkIdOf } from "@/units/bill-analysis/checks/checkIds";
import type { RulesAccessUnit } from "@/units/rules-access";
import type { ImportFailure } from "@/units/rules-access/import/launchImport";
import type { LaunchLoadReport } from "@/units/rules-access/import/launchLoad";
import { InMemoryAccessStore } from "@/units/rules-access/store/memoryAccessStore";

/*
 * SYNTHETIC - NOT REAL DATA. The sample launch files in this folder are invented values for
 * software tests and local demos (Q5 A). None is a real price, cap, list entry or timeline, and none
 * may be used for a real bill. Every file carries that sentence as its source.
 */

/** The folder of the sample files. */
export const SAMPLE_DIR = path.join(
  process.cwd(),
  "tests",
  "fixtures",
  "synthetic",
  "rules-access",
);

/**
 * The made-up procedure and diagnosis terms (CN-31; feedback-insights plan Step 14). Loaded only by
 * the tests that pass it in `files`, so the sample library itself is unchanged.
 */
export const CLINICAL_TERMS_FILE = "clinical-terms.json";

/** The sample files, in load order. */
export const SAMPLE_FILES = [
  "nppa-ceilings.json",
  "device-caps.json",
  "irdai-lists.json",
  "grievance-timelines.json",
  "reference-misc.json",
  "catalogue.json",
] as const;

/** The synthetic staff member the sample files name as owner; the loader proposes and approves as them. */
export const SAMPLE_STAFF_ID = "stf_SyntheticSetupOwner001" as StaffId;

/** The checks bill-analysis's fixture snapshot runs in shadow; every other check is live there. */
export const FIXTURE_SHADOW_CHECKS: ReadonlySet<string> = new Set(
  ["DUP-03", "DUP-04", "DUP-05", "PKG-02", "PKG-03", "CLN-01", "CON-03"].map((c) =>
    checkIdOf(c as (typeof CHECK_CODES)[number]),
  ),
);

/** Reads one sample file's bytes. */
export function sampleBytes(name: string): Uint8Array {
  return new Uint8Array(readFileSync(path.join(SAMPLE_DIR, name)));
}

/**
 * Loads the synthetic launch library into a rules-access unit through the same import and approval
 * path as real data. With `fixtureStates`, the checks take the states of bill-analysis's fixture
 * snapshot (live ones carry a made-up promotion ID): for tests and demos only, never for launch.
 */
/**
 * Makes sure the sample builder account exists, active, with ops and domain admin, when the unit's
 * access store is the in-memory one: the launch load now runs as a named account (review R-01). A
 * test that seeds its own builder account keeps it. A real store is never seeded here.
 */
async function ensureSampleBuilder(unit: RulesAccessUnit): Promise<void> {
  const store = unit.access.store;
  if (!(store instanceof InMemoryAccessStore)) return;
  const existing = await store.getAccount(SAMPLE_STAFF_ID);
  if (existing.ok && existing.value) return;
  store.seedAccount({
    staffId: SAMPLE_STAFF_ID,
    displayName: "Synthetic Setup Owner",
    roles: ["ops", "domain-admin"],
    issuer: "https://fake-provider.test",
    subject: "synthetic-sample-builder",
    active: true,
    createdAt: new Date(0).toISOString(),
  });
}

export async function loadSampleLibrary(
  unit: RulesAccessUnit,
  options: { fixtureStates?: boolean; now?: Date; files?: readonly string[] } = {},
): Promise<Result<LaunchLoadReport> | ImportFailure> {
  const liveChecks = options.fixtureStates
    ? new Map(
        CHECK_CODES.map((code) => checkIdOf(code))
          .filter((id) => !FIXTURE_SHADOW_CHECKS.has(id))
          .map((id) => [id, newId("PromotionId")] as const),
      )
    : undefined;
  await ensureSampleBuilder(unit);
  return unit.loadLaunchData({
    files: (options.files ?? SAMPLE_FILES).map(sampleBytes),
    staffId: SAMPLE_STAFF_ID,
    now: options.now ?? new Date(),
    source: "SYNTHETIC - NOT REAL DATA (sample launch load)",
    ...(liveChecks ? { liveChecks } : {}),
  });
}

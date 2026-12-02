import "server-only";
import type { StaffId } from "@/contracts/types/ids";
import { createRulesAccess, type RulesAccessUnit } from "@/units/rules-access";
import type { ImportFailure } from "@/units/rules-access/import/launchImport";
import type { LaunchLoadInput } from "@/units/rules-access/import/launchLoad";
import type { RulesAccessStore } from "@/units/rules-access/store/store";

/** What a builder command prints and how it ends; the scripts under `scripts/rules-access` print it. */
export interface CommandReport {
  readonly exitCode: 0 | 1;
  readonly lines: readonly string[];
}

/** The longest list of bad items a command prints. */
const PRINTED_PROBLEMS = 100;

function refusal(prefix: string, failure: ImportFailure): CommandReport {
  const lines = [`${prefix}: refused (${failure.error.code}): ${failure.error.reason}`];
  for (const p of (failure.problems ?? []).slice(0, PRINTED_PROBLEMS)) {
    lines.push(`  item ${p.position} (${p.key}) ${p.field}: ${p.reason}`);
  }
  return { exitCode: 1, lines };
}

/**
 * The builder's launch loader (plan Steps 9 and 12; BR6.6): refuses a library that already holds a
 * version, then loads the given files through the same import and approval path as the web. The
 * caller chooses the files (the SYNTHETIC samples for demos and tests, the real files before launch).
 */
export async function runLaunchLoad(
  store: RulesAccessStore,
  input: LaunchLoadInput,
  unit: RulesAccessUnit = createRulesAccess({ store }),
): Promise<CommandReport> {
  const latest = await store.latestVersion();
  if (!latest.ok) return { exitCode: 1, lines: [`load: store unavailable (${latest.error.code})`] };
  if (latest.value)
    return {
      exitCode: 1,
      lines: [
        "load: the library already holds a version; the launch load only starts an empty one",
      ],
    };
  const loaded = await unit.loadLaunchData(input);
  if (!loaded.ok) return refusal("load", loaded as ImportFailure);
  return {
    exitCode: 0,
    lines: [
      `load: library version ${loaded.value.libraryVersion} (${loaded.value.changeIds.length} changes)`,
    ],
  };
}

/** What the large-import command takes. */
export interface LargeImportInput {
  readonly bytes: Uint8Array;
  readonly staffId: StaffId;
  readonly why: string;
  readonly source: string;
}

/**
 * The builder's large import (plan Step 12; NFR7.7, NFR1.2): the same validation code as the web
 * route with the 100,000,000-byte limit of the command channel; stores one proposed change and
 * applies nothing.
 */
export async function runLargeImport(
  store: RulesAccessStore,
  input: LargeImportInput,
  unit: RulesAccessUnit = createRulesAccess({ store }),
): Promise<CommandReport> {
  const proposed = await unit.importFile(
    input.bytes,
    { channel: "command" },
    { staffId: input.staffId, why: input.why, source: input.source },
  );
  if (!proposed.ok) return refusal("large-import", proposed as ImportFailure);
  return {
    exitCode: 0,
    lines: [
      `large-import: proposed ${proposed.value.changeId} with ${proposed.value.plan.edits.length} edits`,
    ],
  };
}

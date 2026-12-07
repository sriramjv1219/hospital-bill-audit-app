import "server-only";
import type { ChangeId, StaffId } from "@/contracts/types/ids";
import { newSecretToken } from "@/contracts/server/ids/newId";
import { createRulesAccess, type RulesAccessUnit } from "@/units/rules-access";
import { InternalAccess } from "@/units/rules-access/auth/internalAccess";
import type { AccessStore } from "@/units/rules-access/store/accessStore";
import type { ImportFailure } from "@/units/rules-access/import/launchImport";
import { readBuildProfile, type ConfigEnv } from "@/contracts/server/config/runtimeConfig";
import { loadLaunchData, type LaunchLoadInput } from "@/units/rules-access/import/launchLoad";
import type { RulesAccessStore } from "@/units/rules-access/store/store";
import { z } from "zod";
import { fail, ok } from "@/contracts/server/errors/result";
import { ids } from "@/contracts/server/schemas/primitives";
import { AccessLogWriter } from "@/units/rules-access/accesslog/entries";
import { holdsRole } from "@/units/rules-access/auth/gate";
import { operation } from "@/units/rules-access/boundary";
import { RulesLibrary } from "@/units/rules-access/library/rulesLibrary";
import { encodeSnapshotFile } from "@/units/rules-access/library/snapshotFile";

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

/** Refuses a library that already holds a version: the launch load only starts an empty one. */
async function refuseNonEmpty(store: RulesAccessStore): Promise<CommandReport | undefined> {
  const latest = await store.latestVersion();
  if (!latest.ok) return { exitCode: 1, lines: [`load: store unavailable (${latest.error.code})`] };
  if (latest.value)
    return {
      exitCode: 1,
      lines: [
        "load: the library already holds a version; the launch load only starts an empty one",
      ],
    };
  return undefined;
}

function loadReport(loaded: {
  libraryVersion: number;
  changeIds: readonly string[];
}): CommandReport {
  return {
    exitCode: 0,
    lines: [`load: library version ${loaded.libraryVersion} (${loaded.changeIds.length} changes)`],
  };
}

/**
 * The builder's launch load (plan Steps 9 and 12; BR6.6; review R-01): refuses a library that
 * already holds a version, then loads the given files through the unit's command path. The named
 * account (`input.staffId`) must be active and hold ops and domain admin, and each change's
 * access-log entry, channel `command`, is written before that change is saved (BR10.3, BR11.1,
 * BR11.2). `unit` is a {@link commandUnit} over the same store.
 */
export async function runLaunchLoad(
  store: RulesAccessStore,
  input: LaunchLoadInput,
  unit: RulesAccessUnit,
): Promise<CommandReport> {
  const refused = await refuseNonEmpty(store);
  if (refused) return refused;
  const loaded = await unit.loadLaunchData(input);
  if (!loaded.ok) return refusal("load", loaded as ImportFailure);
  return loadReport(loaded.value);
}

/**
 * The SYNTHETIC sample loader, for throwaway local and test databases only (`load-sample`). It loads
 * the given files with no account check and writes **no access-log entry**, which is why it must never
 * be used for real launch data: use {@link runLaunchLoad}. The script refuses the launch profile.
 */
/**
 * Why the sample loader must not run here, or `undefined` when it may: it refuses the launch
 * profile, and a profile that cannot be read (review R-01).
 */
export function sampleLoadRefusal(env: ConfigEnv = process.env): CommandReport | undefined {
  const profile = readBuildProfile(env);
  if (profile.ok && profile.value !== "launch") return undefined;
  return {
    exitCode: 1,
    lines: [
      "load-sample: refused: the sample loader is for throwaway local and test databases, never the launch profile",
    ],
  };
}

export async function runSampleLoad(
  store: RulesAccessStore,
  input: LaunchLoadInput,
): Promise<CommandReport> {
  const refused = await refuseNonEmpty(store);
  if (refused) return refused;
  const loaded = await loadLaunchData(store, input);
  if (!loaded.ok) return refusal("load", loaded as ImportFailure);
  return loadReport(loaded.value);
}

/** What the large-import command takes. */
export interface LargeImportInput {
  readonly bytes: Uint8Array;
  readonly staffId: StaffId;
  readonly why: string;
  readonly source: string;
}

/**
 * The builder's large import (plan Step 12; NFR7.7, NFR1.2; review R-01): the same validation code
 * as the web route with the 100,000,000-byte limit of the command channel; stores one proposed change
 * and applies nothing. The named account must be an active domain admin, and the access-log entry,
 * channel `command`, is written before the proposal is stored (BR10.3, BR11.1, BR11.2). `unit` is a
 * {@link commandUnit}.
 */
export async function runLargeImport(
  unit: RulesAccessUnit,
  input: LargeImportInput,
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

/**
 * The unit a builder command uses (security-design section 2): the library store and the access
 * store, both through the set-up role's connection. Internal access has no provider, so nobody can
 * sign in through it; the commands act on the command channel, naming an active ops account, and each
 * writes its access-log entry with channel `command`.
 */
export function commandUnit(store: RulesAccessStore, access: AccessStore): RulesAccessUnit {
  return createRulesAccess({
    store,
    access: new InternalAccess({
      store: access,
      settings: {
        cookieKey: Buffer.from(newSecretToken(), "base64url"),
        signedOutPath: "/internal",
      },
    }),
  });
}

function failed(
  prefix: string,
  result: { error: { code: string; reason: string } },
): CommandReport {
  return {
    exitCode: 1,
    lines: [`${prefix}: refused (${result.error.code}): ${result.error.reason}`],
  };
}

/**
 * The builder's large approval (plan Step 23; performance design 3): approves a proposed change of
 * more than 2,000 edits, which the web refuses, through the same approval code, as the named ops or
 * domain-admin account on the command channel. A self-approval needs its reason (BR3.3).
 */
export async function runLargeApproval(
  unit: RulesAccessUnit,
  input: { staffId: StaffId; changeId: ChangeId; selfApprovalReason?: string },
): Promise<CommandReport> {
  const approved = await unit.changes.approve(
    { channel: "command", staffId: input.staffId },
    {
      changeId: input.changeId,
      ...(input.selfApprovalReason ? { selfApprovalReason: input.selfApprovalReason } : {}),
    },
  );
  if (!approved.ok) return failed("large-approval", approved);
  return {
    exitCode: 0,
    lines: [`large-approval: approved ${input.changeId} as ${approved.value.ruleLibraryVersion}`],
  };
}

/**
 * The builder's pause command (plan Step 24; BR4.5, BR4.6): switches a check to shadow or off at once,
 * with a typed reason, as the named ops account on the command channel. It can never make a check
 * live (BR4.1): `live` is refused with PROMOTION_REQUIRED.
 */
export async function runPause(
  unit: RulesAccessUnit,
  input: { staffId: StaffId; checkId: string; state: string; reason: string },
): Promise<CommandReport> {
  const switched = await unit.changes.switchState(
    { channel: "command", staffId: input.staffId },
    { checkId: input.checkId, state: input.state, reason: input.reason },
  );
  if (!switched.ok) return failed("pause", switched);
  return {
    exitCode: 0,
    lines: [
      `pause: ${input.checkId} is ${input.state} from ${switched.value.ruleLibraryVersion} (${switched.value.changeId})`,
    ],
  };
}

/**
 * The declaration sync as the builder's deployment step (plan Step 24; BR4.2, BR4.3; R-21): run
 * after a release that changes the declarations, as the named ops account. Its own approval and
 * version; a second run finds nothing to do.
 */
export async function runDeclarationSync(
  unit: RulesAccessUnit,
  input: { staffId: StaffId },
): Promise<CommandReport> {
  const synced = await unit.changes.sync({ channel: "command", staffId: input.staffId });
  if (!synced.ok) return failed("declaration-sync", synced);
  const { added, retired, revived, ruleLibraryVersion } = synced.value;
  return {
    exitCode: 0,
    lines: [
      ruleLibraryVersion
        ? `declaration-sync: ${added} added, ${retired} retired, ${revived} revived in ${ruleLibraryVersion}`
        : "declaration-sync: the stored checks already match the declarations; nothing published",
    ],
  };
}

/**
 * Why the snapshot export must not run here, or `undefined` when it may (accuracy-runner review
 * R-01): it refuses the launch profile and a profile that cannot be read, as the sample loader does.
 * The other builder commands (large import, large approval, pause, declaration sync) have no
 * profile guard; this one is added for the export only, because it hands out the whole snapshot.
 */
export function snapshotExportRefusal(env: ConfigEnv = process.env): CommandReport | undefined {
  const profile = readBuildProfile(env);
  if (profile.ok && profile.value !== "launch") return undefined;
  return {
    exitCode: 1,
    lines: [
      "snapshot-export: refused: the snapshot export is for throwaway local and test databases, never the launch profile",
    ],
  };
}

const SnapshotExportInput = z.strictObject({ staffId: ids.StaffId });

/**
 * The builder's snapshot export (accuracy-runner Q10 A and review R-01; contract-summary CN-18): the
 * rule-snapshot file of the latest library version, made on the builder's machine through the set-up
 * path. It is a set-up command like {@link runLargeImport} and {@link runPause}, not a C13
 * operation: it is on neither the `RulesAccess` interface nor the facade, so no code holding a
 * `RulesAccess` object can reach it. It
 *   1. refuses the launch profile and an unreadable one ({@link snapshotExportRefusal});
 *   2. checks its input with a strict schema;
 *   3. needs the named account to be active and hold ops (BR10.3), else `ROLE_DENIED`;
 *   4. writes the access-log entry first, action `export` and channel `command`, and exports nothing
 *      when it cannot be written (BR11.1, BR11.2);
 *   5. answers the same bytes as the web `exportSnapshotFile` for the same library version.
 * `store` and `access` are the set-up role's connections. The caller writes the bytes outside the
 * repository.
 */
export async function runSnapshotExport(
  store: RulesAccessStore,
  access: AccessStore,
  input: { staffId: StaffId },
  env: ConfigEnv = process.env,
): Promise<CommandReport & { readonly bytes?: Uint8Array }> {
  const refused = snapshotExportRefusal(env);
  if (refused) return refused;
  const exported = await operation(SnapshotExportInput, input, async (i) => {
    const account = await access.getAccount(i.staffId as StaffId);
    if (!account.ok) return account;
    if (!holdsRole(account.value, ["ops"])) return fail("ROLE_DENIED", "role");
    const pinned = await new RulesLibrary({ store }).pin();
    if (!pinned.ok) return pinned;
    const logged = await new AccessLogWriter(access).write({
      staffId: i.staffId as StaffId,
      action: "export",
      targetType: "rule-snapshot",
      targetId: pinned.value.snapshot.ruleLibraryVersion,
      outcome: "allowed",
      channel: "command",
    });
    if (!logged.ok) return logged;
    return ok(encodeSnapshotFile(pinned.value.snapshot));
  });
  if (!exported.ok) return failed("snapshot-export", exported);
  return {
    exitCode: 0,
    lines: [`snapshot-export: ${exported.value.length} bytes`],
    bytes: exported.value,
  };
}

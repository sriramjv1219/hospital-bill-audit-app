import "server-only";
import { z } from "zod";
import type { Failure, Result } from "@/contracts/types/errors";
import type { ChangeId, StaffId } from "@/contracts/types/ids";
import { fail, ok } from "@/contracts/server/errors/result";
import { log } from "@/contracts/server/log/logger";
import { newId } from "@/contracts/server/ids/newId";
import { ids } from "@/contracts/server/schemas/primitives";
import { itemRef, type ItemType } from "@/units/rules-access/model/common";
import { validateEdit } from "@/units/rules-access/model/editValidation";
import { RuleChange, type ItemEdit } from "@/units/rules-access/model/library";
import { REFERENCE_LISTS } from "@/contracts/server/vocabulary/vocabulary";
import type { RulesAccessStore } from "@/units/rules-access/store/store";

/*
 * W6: reading a data file (reference items or catalogue entries) and turning it into one change
 * set (BR6.1 to BR6.7). The file is read in one pass here; the bytes are dropped when this returns,
 * so no copy of an imported file is kept (BR6.7). Nothing is applied by import alone: the change
 * set is stored as a proposal that needs approval (BR6.1).
 */

/** The schema versions of an import file this reader knows (BR6.4; D-CD4). */
export const IMPORT_SCHEMA_VERSIONS: readonly number[] = [1];
/** Most items in a file, and most edits in a change set (BR6.5). */
export const MAX_IMPORT_ITEMS = 50_000;
/** Most bytes through the screen, and through the builder's command (performance design 3). */
export const MAX_WEB_IMPORT_BYTES = 4_000_000;
/** Most bytes through the builder's command. */
export const MAX_COMMAND_IMPORT_BYTES = 100_000_000;
/** The longest list of bad items a refusal carries (BR6.2). */
export const MAX_PROBLEMS = 100;

/** One bad item (BR6.2): its position in the file, its key and what is wrong. Never a value. */
export interface ImportProblem {
  readonly position: number;
  readonly key: string;
  readonly field: string;
  readonly reason: string;
}

/** The change set an import file became. */
export interface ImportPlan {
  readonly targetType: "reference-item" | "catalogue-entry";
  readonly edits: readonly ItemEdit[];
}

/** A refusal of a whole file with the list of bad items (BR6.2); a `Failure` with the list attached. */
export interface ImportFailure extends Failure {
  readonly problems: readonly ImportProblem[];
}

const Defaults = z.strictObject({
  source: z.string().min(1).max(500).optional(),
  owner: ids.StaffId.optional(),
});
const Header = z.strictObject({
  schemaVersion: z.literal(1),
  defaults: Defaults.optional(),
  targetType: z.enum(["reference-item", "catalogue-entry"]),
  items: z.array(z.unknown()),
});

const provenanceFields = {
  source: z.string().optional(),
  owner: z.string().optional(),
  effectiveFrom: z.string().optional(),
  reviewDate: z.string().optional(),
};
const ReferenceItemRow = z.strictObject({
  list: z.enum(REFERENCE_LISTS),
  // `itemId` rather than `key`: the generic secret scan reads any field named key as a possible secret.
  itemId: z.string(),
  value: z.record(z.string(), z.unknown()),
  unit: z.string().optional(),
  ...provenanceFields,
});
const CatalogueRow = z.looseObject({ catalogueEntryId: z.string(), ...provenanceFields });

function failure(
  code: Failure["error"]["code"],
  reason: string,
  problems: ImportProblem[],
): ImportFailure {
  return { ...fail(code, reason), problems };
}

/** The importing person or command, and the channel the file came by. */
export interface ImportContext {
  readonly channel: "web" | "command";
  /** True when an owner is an active staff account (BR1.2); Bolt 12 supplies the real check. */
  readonly isActiveOwner?: (owner: StaffId) => boolean;
}

/**
 * Reads an import file and builds its change set (W6 steps 2 to 5). Refuses the whole file, with up
 * to 100 bad items, when anything is wrong (BR6.2); fills `source` and `owner` from the file's
 * defaults and never a date (BR6.3). Each item becomes an `add` when the item has no revision, or
 * a `replace` written against the highest revision it has (BR1.9).
 */
export async function readImportFile(
  store: RulesAccessStore,
  bytes: Uint8Array,
  context: ImportContext,
): Promise<Result<ImportPlan> | ImportFailure> {
  const limit = context.channel === "web" ? MAX_WEB_IMPORT_BYTES : MAX_COMMAND_IMPORT_BYTES;
  if (bytes.byteLength === 0 || bytes.byteLength > limit)
    return failure("VALIDATION_FAILED", "the file is empty or over the size limit", []);
  let raw: unknown;
  try {
    raw = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  } catch {
    return failure("VALIDATION_FAILED", "the file is not readable JSON", []);
  }
  const version =
    typeof raw === "object" && raw !== null && !Array.isArray(raw)
      ? (raw as { schemaVersion?: unknown }).schemaVersion
      : undefined;
  if (typeof version !== "number" || !IMPORT_SCHEMA_VERSIONS.includes(version))
    return failure("SCHEMA_VERSION_UNKNOWN", "import file version not known to this reader", []);
  const header = Header.safeParse(raw);
  if (!header.success) {
    const unlisted = header.error.issues.some((i) => i.code === "unrecognized_keys");
    return unlisted
      ? failure("UNLISTED_FIELD", "the file holds a field the schema does not list", [])
      : failure("VALIDATION_FAILED", "the file did not match its schema", []);
  }
  const { targetType, items, defaults } = header.data;
  if (items.length === 0 || items.length > MAX_IMPORT_ITEMS)
    return failure("VALIDATION_FAILED", "a file holds 1 to 50,000 items", []);

  const problems: ImportProblem[] = [];
  const note = (position: number, key: string, field: string, reason: string) => {
    if (problems.length < MAX_PROBLEMS)
      problems.push({ position, key: key.slice(0, 80), field, reason });
  };
  let unlisted = false;
  let onlyProvenance = true;
  const afters: { key: string; after: Record<string, unknown> }[] = [];
  const seen = new Set<string>();

  items.forEach((item, position) => {
    if (problems.length >= MAX_PROBLEMS) return;
    const built = buildAfter(targetType, item, defaults);
    if (!built.ok) {
      note(position, built.key, built.field, built.reason);
      unlisted ||= built.unlisted === true;
      onlyProvenance &&= false;
      return;
    }
    if (seen.has(built.key)) {
      note(position, built.key, "key", "repeated in the file");
      onlyProvenance = false;
      return;
    }
    seen.add(built.key);
    afters.push({ key: built.key, after: built.after });
  });

  const refs = afters.map((a) => ({ itemType: targetType as ItemType, itemKey: a.key }));
  let highest: ReadonlyMap<string, number> = new Map();
  if (problems.length === 0) {
    const read = await store.highestRevisions(refs);
    if (!read.ok) return read;
    highest = read.value;
  }
  const edits: ItemEdit[] = [];
  if (problems.length === 0) {
    afters.forEach(({ key, after }, index) => {
      if (problems.length >= MAX_PROBLEMS) return;
      const top = highest.get(itemRef(targetType, key));
      const edit: ItemEdit =
        top === undefined
          ? { targetType, targetKey: key, operation: "add", after }
          : { targetType, targetKey: key, operation: "replace", beforeRevision: top, after };
      const checked = validateEdit(edit);
      for (const p of checked.problems) {
        note(index, key, p.field, p.reason);
        unlisted ||= p.unlisted === true;
        onlyProvenance &&= p.missingProvenance === true;
      }
      const owner = (after.owner as string | undefined) ?? "";
      if (
        checked.problems.length === 0 &&
        context.isActiveOwner &&
        !context.isActiveOwner(owner as StaffId)
      ) {
        note(index, key, "owner", "not an active staff account");
        onlyProvenance = false;
      }
      edits.push(edit);
    });
  }
  if (problems.length > 0) {
    const code = unlisted
      ? "UNLISTED_FIELD"
      : onlyProvenance
        ? "MISSING_PROVENANCE"
        : "VALIDATION_FAILED";
    log("library.import", { code });
    return failure(code, `the file was refused: ${problems.length} bad item(s) listed`, problems);
  }
  return ok({ targetType, edits });
}

type Built =
  | { ok: true; key: string; after: Record<string, unknown> }
  | { ok: false; key: string; field: string; reason: string; unlisted?: boolean };

function buildAfter(
  targetType: "reference-item" | "catalogue-entry",
  item: unknown,
  defaults: z.output<typeof Defaults> | undefined,
): Built {
  const base = (raw: Record<string, unknown>) => ({
    ...raw,
    source: raw.source ?? defaults?.source,
    owner: raw.owner ?? defaults?.owner,
  });
  if (targetType === "reference-item") {
    const parsed = ReferenceItemRow.safeParse(item);
    if (!parsed.success) {
      const unlisted = parsed.error.issues.some((i) => i.code === "unrecognized_keys");
      return {
        ok: false,
        key: "",
        field: "item",
        reason: unlisted ? "unlisted field" : "invalid item",
        unlisted,
      };
    }
    const { list, itemId, value, unit, ...rest } = parsed.data;
    const after = clean({ ...base(rest), value, ...(unit !== undefined ? { unit } : {}) });
    return { ok: true, key: `${list}/${itemId}`, after };
  }
  const parsed = CatalogueRow.safeParse(item);
  if (!parsed.success) return { ok: false, key: "", field: "item", reason: "invalid item" };
  const { catalogueEntryId, ...rest } = parsed.data as Record<string, unknown> & {
    catalogueEntryId: string;
  };
  return { ok: true, key: catalogueEntryId, after: clean(base(rest)) };
}

function clean(value: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(value).filter(([, v]) => v !== undefined));
}

/** What stores an import's change set as a proposal. */
export interface ProposeImportInput {
  readonly plan: ImportPlan;
  readonly staffId: StaffId;
  readonly why: string;
  readonly source: string;
  readonly now: Date;
  /**
   * Runs with the new change's ID just before the change is saved: the caller's access-log entry
   * (BR11.1). When it fails, nothing is saved (BR11.2).
   */
  readonly beforeSave?: BeforeSave;
}

/** The access-log step a caller runs before a change is saved (BR11.1, BR11.2). */
export type BeforeSave = (changeId: ChangeId) => Promise<Result<void>>;

/**
 * W6 step 5: stores the import's change set as a `proposed` change of kind `import` (BR6.1). It
 * changes nothing a snapshot reads until it is approved (BR2.1). It checks no account: callers reach
 * it through `ChangeService.importFile` or `ChangeService.launchLoad`, which do (BR10.3, BR11.1).
 */
export async function proposeImport(
  store: RulesAccessStore,
  input: ProposeImportInput,
): Promise<Result<{ changeId: ChangeId }>> {
  const change = RuleChange.safeParse({
    changeId: newId("ChangeId"),
    kind: "import",
    status: "proposed",
    edits: input.plan.edits,
    why: input.why,
    source: input.source,
    proposedBy: input.staffId,
    proposedAt: input.now.toISOString(),
    selfApproved: false,
  });
  if (!change.success) return fail("MISSING_PROVENANCE", "a change needs a reason and a source");
  if (input.beforeSave) {
    const logged = await input.beforeSave(change.data.changeId);
    if (!logged.ok) return logged;
  }
  const saved = await store.saveProposedChange(change.data);
  if (!saved.ok) return saved;
  log("library.import", {
    changeId: change.data.changeId,
    changeKind: "import",
    count: input.plan.edits.length,
  });
  return ok({ changeId: change.data.changeId });
}

import { hasText, t } from "@/text/catalogue";

/*
 * The check rows of `GET rules/checks` as the check pages draw them (internal-ui W5; code-generation
 * Step 20). The API answers each stored revision as `{ itemKey, revision, value, owner, reviewDate,
 * effectiveFrom, libraryVersion, ended, checkClass }`; anything not in that shape is left out rather
 * than guessed.
 */

/** One check as the pages show it. */
export interface CheckRow {
  readonly checkId: string;
  readonly code: string;
  readonly title: string;
  readonly family: string;
  readonly checkClass: string;
  readonly state: string;
  readonly revision: number;
  readonly libraryVersion: string;
  readonly owner: string;
  readonly reviewDate: string;
  readonly effectiveFrom: string;
  readonly ended: boolean;
}

/** The display code of a check ID: `chk_los-01` is `LOS-01`. */
export function checkCode(checkId: string): string {
  return checkId.startsWith("chk_") ? checkId.slice(4).toUpperCase() : checkId;
}

const text = (value: unknown): string => (typeof value === "string" ? value : "");

/** One API row as a check, or undefined when it is not a check row. */
export function toCheckRow(raw: unknown): CheckRow | undefined {
  if (typeof raw !== "object" || raw === null) return undefined;
  const r = raw as Record<string, unknown>;
  const value = (typeof r.value === "object" && r.value !== null ? r.value : {}) as Record<
    string,
    unknown
  >;
  const checkId = text(r.itemKey);
  if (!/^chk_[a-z0-9-]{1,59}$/.test(checkId)) return undefined;
  return {
    checkId,
    code: checkCode(checkId),
    title: text(value.name),
    family: text(value.family),
    checkClass: text(r.checkClass) || "no-class",
    state: text(value.state),
    revision: typeof r.revision === "number" ? r.revision : 0,
    libraryVersion: text(r.libraryVersion),
    owner: text(r.owner),
    reviewDate: text(r.reviewDate),
    effectiveFrom: text(r.effectiveFrom),
    ended: r.ended === true,
  };
}

/** The rows of a list answer that are checks still in the library. */
export function checkRowsOf(answer: unknown): CheckRow[] {
  const rows = (answer as { rows?: unknown })?.rows;
  if (!Array.isArray(rows)) return [];
  return rows.flatMap((r) => {
    const row = toCheckRow(r);
    return row && !row.ended ? [row] : [];
  });
}

/** A check class in words. */
export function classText(checkClass: string): string {
  const key = `internal.class.${checkClass}`;
  return hasText(key) ? t(key) : checkClass;
}

/** A state word in words, lower case for running text ("is now in shadow"). */
export function stateWord(state: string): string {
  const key = `internal.state.${state}`;
  return (hasText(key) ? t(key) : state).toLowerCase();
}

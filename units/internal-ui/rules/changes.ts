import { formatRupees } from "@/contracts/shared/format/money";

/*
 * The change rows of `GET rules/changes` and `GET rules/changes/{changeId}` as the change pages draw
 * them (internal-ui W7; CN-IU4; code-generation Step 24). Anything not in the API's shape is left
 * out rather than guessed.
 */

/** One change, as the list and the change page show it. */
export interface ChangeView {
  readonly changeId: string;
  readonly kind: string;
  readonly status: string;
  readonly why: string;
  readonly source: string;
  readonly proposedBy: string;
  readonly proposedAt: string;
  readonly selfApproved: boolean;
  readonly approvedBy?: string;
  readonly libraryVersion?: string;
  readonly editCount: number;
  readonly targets: readonly { readonly targetKey: string; readonly operation: string }[];
}

/** The value and provenance of one side of an edit. */
export interface EditSide {
  readonly value: unknown;
  readonly source: string;
  readonly effectiveFrom: string;
  readonly owner: string;
  readonly reviewDate: string;
}

/** One edit with what it replaces. */
export interface EditView {
  readonly position: number;
  readonly targetType: string;
  readonly targetKey: string;
  readonly operation: string;
  readonly before?: EditSide;
  readonly after?: EditSide;
  readonly endOn?: string;
}

const text = (value: unknown): string => (typeof value === "string" ? value : "");
const record = (value: unknown): Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};

/** One API change row as a change, or undefined. */
export function toChangeView(raw: unknown): ChangeView | undefined {
  const r = record(raw);
  const changeId = text(r.changeId);
  if (!/^chg_[A-Za-z0-9_-]{22}$/.test(changeId)) return undefined;
  const targets = Array.isArray(r.targets)
    ? r.targets.flatMap((tg) => {
        const g = record(tg);
        return typeof g.targetKey === "string"
          ? [{ targetKey: g.targetKey, operation: text(g.operation) }]
          : [];
      })
    : [];
  return {
    changeId,
    kind: text(r.kind),
    status: text(r.status),
    why: text(r.why),
    source: text(r.source),
    proposedBy: text(r.proposedBy),
    proposedAt: text(r.proposedAt),
    selfApproved: r.selfApproved === true,
    ...(typeof r.approvedBy === "string" ? { approvedBy: r.approvedBy } : {}),
    ...(typeof r.libraryVersion === "string" ? { libraryVersion: r.libraryVersion } : {}),
    editCount: typeof r.editCount === "number" ? r.editCount : 0,
    targets,
  };
}

/** The changes of a list answer. */
export function changeRowsOf(answer: unknown): ChangeView[] {
  const rows = record(answer).rows;
  return Array.isArray(rows) ? rows.flatMap((r) => toChangeView(r) ?? []) : [];
}

/** The proposed side of an edit: provenance beside `value` (reference) or beside the fields (flat). */
function afterSide(after: Record<string, unknown>): EditSide {
  const { source, effectiveFrom, owner, reviewDate, ...rest } = after;
  return {
    value: rest,
    source: text(source),
    effectiveFrom: text(effectiveFrom),
    owner: text(owner),
    reviewDate: text(reviewDate),
  };
}

/** One API edit as an edit, or undefined. */
export function toEditView(raw: unknown): EditView | undefined {
  const r = record(raw);
  if (typeof r.position !== "number" || typeof r.targetKey !== "string") return undefined;
  const targetType = text(r.targetType);
  const before = r.before !== undefined ? record(r.before) : undefined;
  const after = r.after !== undefined ? record(r.after) : undefined;
  return {
    position: r.position,
    targetType,
    targetKey: r.targetKey,
    operation: text(r.operation),
    ...(before
      ? {
          before: {
            value: before.value,
            source: text(before.source),
            effectiveFrom: text(before.effectiveFrom),
            owner: text(before.owner),
            reviewDate: text(before.reviewDate),
          },
        }
      : {}),
    ...(after ? { after: afterSide(after) } : {}),
    ...(typeof r.endOn === "string" ? { endOn: r.endOn } : {}),
  };
}

/** The change and edits of a change answer. */
export function changeDetailOf(answer: unknown): {
  readonly change?: ChangeView;
  readonly edits: EditView[];
  readonly next?: string;
} {
  const r = record(answer);
  const change = toChangeView(r.change);
  const edits = Array.isArray(r.edits) ? r.edits.flatMap((e) => toEditView(e) ?? []) : [];
  return {
    ...(change ? { change } : {}),
    edits,
    ...(typeof r.next === "string" && r.next !== "" ? { next: r.next } : {}),
  };
}

const MONEY_KEY = /paise/i;

/**
 * A value as one line of text: fields as `name: value`, nested values in braces, lists joined
 * with commas, and amounts in paise as rupees with lakh and crore grouping (W7 step 1).
 */
export function valueLine(value: unknown, keyName = ""): string {
  if (value === null || value === undefined) return "";
  if (typeof value === "number") {
    return (MONEY_KEY.test(keyName) || keyName === "complexValueThreshold") &&
      Number.isSafeInteger(value)
      ? formatRupees(value)
      : String(value);
  }
  if (typeof value === "string" || typeof value === "boolean") return String(value);
  if (Array.isArray(value)) return value.map((v) => valueLine(v, keyName)).join(", ");
  const entries = Object.entries(value as Record<string, unknown>);
  return entries
    .map(([k, v]) => {
      const inner = valueLine(v, k);
      return typeof v === "object" && v !== null && !Array.isArray(v)
        ? `${k}: {${inner}}`
        : `${k}: ${inner}`;
    })
    .join("; ");
}

/** What a change is missing for approval (W7 step 2): who, what, why or source. */
export function missingForApproval(change: ChangeView): ("who" | "what" | "why" | "source")[] {
  const missing: ("who" | "what" | "why" | "source")[] = [];
  if (change.proposedBy.trim() === "") missing.push("who");
  if (change.editCount < 1) missing.push("what");
  if (change.why.trim() === "") missing.push("why");
  if (change.source.trim() === "") missing.push("source");
  return missing;
}

/** The source as a link address, only for an https URL (W7 step 1). */
export function sourceLink(source: string): string | undefined {
  try {
    const url = new URL(source);
    return url.protocol === "https:" ? url.href : undefined;
  } catch {
    return undefined;
  }
}

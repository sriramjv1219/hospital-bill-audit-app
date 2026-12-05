import "server-only";
import { z } from "zod";
import { calendarDate, ids, instant } from "@/contracts/server/schemas/primitives";
import { ItemTypeSchema } from "@/units/rules-access/model/common";

/*
 * The stored shapes of the rule library (entities.md: CheckDefinition, ReferenceItem,
 * CatalogueEntry, LabellingSettings, RuleChange, ItemEdit, LibraryVersion). Strict zod shapes:
 * an unknown field at any depth is refused (NFR7.7; TS-7). Money is whole paise, days are ISO
 * calendar days, instants are UTC (NFR13.1).
 */

/** The label of a pinned snapshot: `<number>.<yyyy-mm-dd>` (BR5.2), for example `14.2026-04-01`. */
export const LibraryLabel = z.string().regex(/^[1-9][0-9]{0,8}\.\d{4}-\d{2}-\d{2}$/);

/** The five provenance fields every revision carries (BR1.1); `version` is the revision itself. */
export const Provenance = z
  .strictObject({
    source: z.string().min(1).max(500),
    effectiveFrom: calendarDate,
    owner: ids.StaffId,
    reviewDate: calendarDate,
  })
  .refine((p) => p.reviewDate >= p.effectiveFrom, {
    message: "reviewDate is before effectiveFrom (BR1.3)",
    path: ["reviewDate"],
  });
/** Provenance fields. */
export type Provenance = z.output<typeof Provenance>;

/** One stored, immutable revision of one library item (BR1.4). */
export const StoredRevision = z.strictObject({
  itemType: ItemTypeSchema,
  itemKey: z.string().min(1).max(200),
  revision: z.int().min(1),
  /** The item's value without its provenance (the shape depends on `itemType`). */
  value: z.record(z.string(), z.unknown()),
  ended: z.boolean(),
  source: z.string().min(1).max(500),
  effectiveFrom: calendarDate,
  owner: ids.StaffId,
  reviewDate: calendarDate,
  libraryVersion: z.int().min(1),
});
/** A stored revision. */
export type StoredRevision = z.output<typeof StoredRevision>;

/** A revision about to be written: the store assigns nothing but the library version. */
export type NewRevision = Omit<StoredRevision, "libraryVersion">;

/** One edit inside a change set (entities.md ItemEdit). */
export const ItemEdit = z.strictObject({
  targetType: ItemTypeSchema,
  targetKey: z.string().min(1).max(200),
  operation: z.enum(["add", "replace", "end"]),
  beforeRevision: z.int().min(1).optional(),
  after: z.record(z.string(), z.unknown()).optional(),
  endOn: calendarDate.optional(),
});
/** An edit. */
export type ItemEdit = z.output<typeof ItemEdit>;

/** How a change came about (entities.md RuleChange.kind). */
export const CHANGE_KINDS = [
  "edit",
  "state-switch",
  "promotion",
  "import",
  "declaration-sync",
] as const;
/** A change kind. */
export type ChangeKind = (typeof CHANGE_KINDS)[number];
/** The status of a change (entities.md RuleChange.status). */
export const CHANGE_STATUSES = ["proposed", "approved", "withdrawn", "stale"] as const;
/** A change status. */
export type ChangeStatus = (typeof CHANGE_STATUSES)[number];

/** One change set (entities.md RuleChange). */
export const RuleChange = z.strictObject({
  changeId: ids.ChangeId,
  kind: z.enum(CHANGE_KINDS),
  status: z.enum(CHANGE_STATUSES),
  edits: z.array(ItemEdit).min(1).max(50_000),
  why: z.string().min(1).max(1000),
  source: z.string().min(1).max(500),
  proposedBy: ids.StaffId,
  proposedAt: instant,
  approvedBy: ids.StaffId.optional(),
  approvedAt: instant.optional(),
  selfApproved: z.boolean(),
  selfApprovalReason: z.string().min(1).max(300).optional(),
  libraryVersion: z.int().min(1).optional(),
  closedReason: z.enum(["withdrawn", "item-changed-since", "invalid-since"]).optional(),
});
/** A stored change. */
export type RuleChange = z.output<typeof RuleChange>;

/** One published library version (entities.md LibraryVersion; reliability design 2 chain hash). */
export const LibraryVersion = z.strictObject({
  number: z.int().min(1),
  publishedAt: instant,
  changeId: ids.ChangeId,
  chainHash: z.string().regex(/^[0-9a-f]{64}$/),
});
/** A library version. */
export type LibraryVersion = z.output<typeof LibraryVersion>;

/** The most edits one approval may apply through the web; above it, the builder's command (performance design 3). */
export const MAX_WEB_EDITS = 2_000;

/**
 * The change state machine (functional-spec W3; BR2.6, BR2.7, BR3.2, BR3.5). A change is stored only
 * once it passed every proposal check (BR2.3), so a refused proposal is never stored and has no state.
 * Only `proposed` moves, and only once.
 */
export const CHANGE_TRANSITIONS: Readonly<Record<ChangeStatus, readonly ChangeStatus[]>> =
  Object.freeze({
    proposed: ["approved", "withdrawn", "stale"],
    approved: [],
    withdrawn: [],
    stale: [],
  });

/** Whether a change may move from `from` to `to` (BR2.7: a closed change never moves). */
export function canMoveChange(from: ChangeStatus, to: ChangeStatus): boolean {
  return CHANGE_TRANSITIONS[from].includes(to);
}

/** The states of a check (entities.md CheckDefinition.state), plus `retired` for an ended row (BR4.3). */
export const CHECK_STATES = ["live", "shadow", "off"] as const;
/** A check's state. */
export type CheckState = (typeof CHECK_STATES)[number];
/** Where a check stands: no stored row yet, one of its states, or retired. */
export type CheckStanding = "none" | CheckState | "retired";
/** How a check's state is changed (functional-spec section 5, state machine of a check). */
export type CheckRoute = "ordinary" | "switch-now" | "promotion" | "sync";

/**
 * The check state machine (functional-spec section 5; BR4.1 to BR4.7): a new check gets a shadow row
 * only from the declaration sync; shadow and off move freely by an ordinary change or switch now; live
 * is reached only from shadow through the promotion route; a live check may go down to shadow or off;
 * only the sync retires a check, and only the sync brings a retired one back (as shadow, when it is
 * declared again). Keeping a state is not a transition and is not listed.
 */
const CHECK_MOVES: readonly (readonly [CheckStanding, CheckStanding, readonly CheckRoute[]])[] = [
  ["none", "shadow", ["sync"]],
  ["shadow", "off", ["ordinary", "switch-now"]],
  ["off", "shadow", ["ordinary", "switch-now"]],
  ["shadow", "live", ["promotion"]],
  ["live", "shadow", ["ordinary", "switch-now"]],
  ["live", "off", ["ordinary", "switch-now"]],
  ["shadow", "retired", ["sync"]],
  ["off", "retired", ["sync"]],
  ["live", "retired", ["sync"]],
  ["retired", "shadow", ["sync"]],
];

/** Whether a check may move from `from` to `to` by `route` (BR4.1: never live but by promotion). */
export function canMoveCheck(from: CheckStanding, to: CheckStanding, route: CheckRoute): boolean {
  return CHECK_MOVES.some(([f, t, routes]) => f === from && t === to && routes.includes(route));
}

/**
 * The record of one promotion to live (BR4.7; NFR4.1, NFR7.5): the promotion record ID test-set-quality
 * made, the check, the change and version that set it live, the ops user who promoted, their session
 * and when that session last proved a second factor. Insert-only; one row per promotion record ID, so
 * a promotion record sets a check live at most once.
 */
export const PromotionRef = z.strictObject({
  promotionId: ids.PromotionId,
  checkId: ids.CheckId,
  changeId: ids.ChangeId,
  libraryVersion: z.int().min(1),
  staffId: ids.StaffId,
  staffSessionId: ids.StaffSessionId,
  /** The step-up marker: the session's last second factor, within the step-up window (NFR7.5). */
  steppedUpAt: instant,
  promotedAt: instant,
});
/** A promotion record reference. */
export type PromotionRef = z.output<typeof PromotionRef>;

/** A warning given with an accepted proposal (BR4.8; R-15): a threshold change on a live check. */
export const ChangeWarning = z.strictObject({
  code: z.literal("live-threshold-change"),
  checkId: ids.CheckId,
  promotionRecordId: ids.PromotionId,
});
/** A proposal warning. */
export type ChangeWarning = z.output<typeof ChangeWarning>;

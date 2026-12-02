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

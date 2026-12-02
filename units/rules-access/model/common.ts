import "server-only";
import { z } from "zod";
import { calendarDate } from "@/contracts/server/schemas/primitives";

/** The four kinds of library item (rules-access entities.md ItemEdit.targetType). */
export const ITEM_TYPES = [
  "check",
  "reference-item",
  "catalogue-entry",
  "labelling-settings",
] as const;
/** A library item kind. */
export type ItemType = (typeof ITEM_TYPES)[number];
/** Schema of {@link ItemType}. */
export const ItemTypeSchema = z.enum(ITEM_TYPES);

/** The one key of the labelling settings item (entities.md ItemEdit.targetKey). */
export const LABELLING_KEY = "settings";

/** An ISO calendar day, `yyyy-mm-dd` (an IST day wherever a label or a revision names one). */
export const Day = calendarDate;

/** The key a stored revision is grouped by in `list_name` columns: the list, or the item kind. */
export function listNameOf(itemType: ItemType, itemKey: string): string {
  if (itemType === "reference-item") return itemKey.split("/", 1)[0];
  if (itemType === "catalogue-entry") return "catalogue";
  if (itemType === "check") return "checks";
  return "labelling";
}

/** Splits a reference-item target key `list/key`; `undefined` when it has no list part. */
export function splitReferenceKey(targetKey: string): { list: string; key: string } | undefined {
  const index = targetKey.indexOf("/");
  if (index <= 0 || index === targetKey.length - 1) return undefined;
  return { list: targetKey.slice(0, index), key: targetKey.slice(index + 1) };
}

/** `type|key`, the map key used for per-item lookups. */
export function itemRef(itemType: ItemType, itemKey: string): string {
  return `${itemType}|${itemKey}`;
}

import "server-only";
import type { BillDocument, BillLine } from "@/units/bill-analysis/model/billModel";
import type { CheckContext, OutcomeBuilder } from "@/units/bill-analysis/checks/context";

/*
 * Shared preconditions of the checks (BR6.4): a check that needs a bill, an itemised bill or the
 * primary bill records "could not run" with the reason and what is missing, never a guess.
 */

/**
 * True when there is a checked bill to run on. Otherwise records `page-unreadable` when a page of
 * the session failed or was unreadable (S8), else `missing-document` naming the bill.
 */
export function requireBills(context: CheckContext, out: OutcomeBuilder): boolean {
  if (context.checkedDocs.length > 0) return true;
  if (context.anyUnreadablePage()) out.cannot("page-unreadable", "bill");
  else out.cannot("missing-document", "bill");
  return false;
}

/** The primary bill, or a could-not-run record naming it (BR3.4). */
export function requirePrimary(
  context: CheckContext,
  out: OutcomeBuilder,
): BillDocument | undefined {
  if (context.primary) return context.primary;
  if (context.anyUnreadablePage()) out.cannot("page-unreadable", "bill");
  else out.cannot("missing-document", "bill");
  return undefined;
}

/**
 * The charge lines of the checked itemised bills. When none is itemised (summary bills only),
 * records `missing-document` naming the itemised bill (DOC-01 asks for it) and returns nothing.
 */
export function itemisedCharges(context: CheckContext, out: OutcomeBuilder): BillLine[] {
  if (!requireBills(context, out)) return [];
  const lines = context.checkedCharges();
  if (lines.length === 0) out.cannot("missing-document", "itemised-bill");
  return lines;
}

/** Groups items by a key, keeping first-seen order (no pairwise comparison; BR8.1). */
export function groupBy<T>(items: readonly T[], key: (item: T) => string | undefined): T[][] {
  const groups = new Map<string, T[]>();
  for (const item of items) {
    const k = key(item);
    if (k === undefined) continue;
    const list = groups.get(k);
    if (list) list.push(item);
    else groups.set(k, [item]);
  }
  return [...groups.values()];
}

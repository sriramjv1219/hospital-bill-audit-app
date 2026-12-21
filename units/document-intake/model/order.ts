// Page order from printed page numbers (BR4.3, BR4.4; code-generation Step 41). Pure: no I/O.
import "@/units/document-intake/boundary";
import type { PageId } from "@/contracts/types/ids";
import type { IntakePage } from "@/units/document-intake/model/records";

/** One place of a document in the order given, as the order rule sees it. */
export type OrderedPage = Pick<IntakePage, "pageId" | "readState" | "printedPage">;

/** The order worked out for a document. */
export interface PageOrder {
  /** The pages in the order used. */
  readonly order: readonly PageId[];
  /** True when the order used differs from the order given (BR4.4). */
  readonly changed: boolean;
  /** The printed page numbers in the order used, for the out-of-order prompt (BR4.4). */
  readonly orderUsed: readonly number[];
}

/**
 * Works out a document's page order (BR4.3). When every read page carries a printed page number,
 * the read pages are sorted by it, a page whose number repeats an earlier one going straight
 * after it (the sort is stable, so the page given first stays first: bill-analysis decides
 * whether it is a copy, BR7.6). Unreadable and failed pages keep their given place; the read
 * pages fill the other places in sorted order. When any read page has no printed number, or no
 * page was read, the order given is kept. `pages` must be in the order given.
 */
export function pageOrder(pages: readonly OrderedPage[]): PageOrder {
  const readPlaces = pages.flatMap((p, i) => (p.readState === "read" ? [i] : []));
  const allNumbered =
    readPlaces.length > 0 && readPlaces.every((i) => pages[i].printedPage !== undefined);
  const result = [...pages];
  if (allNumbered) {
    const sorted = readPlaces
      .map((i) => pages[i])
      .map((page, rank) => ({ page, rank }))
      .sort((a, b) => a.page.printedPage! - b.page.printedPage! || a.rank - b.rank)
      .map((x) => x.page);
    readPlaces.forEach((place, k) => {
      result[place] = sorted[k];
    });
  }
  const changed = result.some((p, i) => p.pageId !== pages[i].pageId);
  return {
    order: result.map((p) => p.pageId),
    changed,
    orderUsed: result.flatMap((p) => (p.printedPage !== undefined ? [p.printedPage] : [])),
  };
}

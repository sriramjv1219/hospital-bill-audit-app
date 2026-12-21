import "server-only";
import type { DocumentId, FileId, PageId } from "@/contracts/types/ids";
import type { ReadLine, ReadValue } from "@/contracts/types/shapes";
import type { ConsistencyIssueRecord } from "@/units/bill-analysis/model/billModel";
import type { ExtractionRecord } from "@/units/bill-analysis/model/reading";
import type { AnalysisSettings } from "@/units/bill-analysis/model/settings";
import { parseAmount } from "@/units/bill-analysis/parse/amounts";
import { normaliseText } from "@/units/bill-analysis/parse/normalise";

/*
 * W2 steps 2 and 3: the read pages in order, and duplicate pages (BR1.6).
 */

/** A read page as the builder walks it. */
export interface PageInBuild {
  readonly record: ExtractionRecord;
  /** Intake order of the page's file: the order in which its first page was read. */
  readonly fileOrder: number;
  /** The printed page number ("Page 3 of 7"), else the page's number in its file. */
  readonly printedPage: number;
  /** The page's bill number, else its file's (the first one read on any page of the file). */
  readonly billNumber?: string;
  /**
   * The document-intake document the page's file is in, when `buildBillModel` was given
   * `documents` (CN-DI1): the pages of one document join one bill document.
   */
  readonly documentId?: DocumentId;
}

/** The text of a header field on a page that is not sealed. */
export function headerText(record: ExtractionRecord, field: string): ReadValue | undefined {
  for (const value of record.headerFields) {
    if (!("sealed" in value) && value.field === field && value.text.trim().length > 0) return value;
  }
  return undefined;
}

/** A bill number normalised for comparison: upper case, letters and digits only. */
export function normaliseBillNumber(text: string): string {
  return text
    .normalize("NFKC")
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, "");
}

/**
 * The read pages of a session in build order (W2 step 2): by file, in the order the files were
 * first read, then by page number. Pages that were not read (failed or unreadable) are left out.
 * `documentOf` gives each file's document-intake document, when known (CN-DI1).
 */
export function orderPages(
  records: readonly ExtractionRecord[],
  documentOf?: ReadonlyMap<FileId, DocumentId>,
): PageInBuild[] {
  const read = records.filter((r) => r.state === "read");
  const fileOrder = new Map<FileId, number>();
  const fileBillNumber = new Map<FileId, string>();
  const byReadOrder = [...read].sort((a, b) =>
    a.readAt === b.readAt ? a.pageNumber - b.pageNumber : a.readAt.localeCompare(b.readAt),
  );
  for (const record of byReadOrder) {
    if (!fileOrder.has(record.fileId)) fileOrder.set(record.fileId, fileOrder.size);
  }
  const byPage = [...read].sort(
    (a, b) => fileOrder.get(a.fileId)! - fileOrder.get(b.fileId)! || a.pageNumber - b.pageNumber,
  );
  for (const record of byPage) {
    const number = headerText(record, "billNumber");
    if (number && !fileBillNumber.has(record.fileId)) {
      fileBillNumber.set(record.fileId, number.text.trim());
    }
  }
  return byPage.map((record) => {
    const own = headerText(record, "billNumber")?.text.trim();
    const billNumber = own ?? fileBillNumber.get(record.fileId);
    const documentId = documentOf?.get(record.fileId);
    return {
      record,
      fileOrder: fileOrder.get(record.fileId)!,
      printedPage: record.pageOfPage?.current ?? record.pageNumber,
      ...(billNumber ? { billNumber } : {}),
      ...(documentId ? { documentId } : {}),
    };
  });
}

const cell = (row: ReadLine, ...fields: string[]) =>
  row.cells.find((c) => fields.includes(c.field))?.text ?? "";

/** A line row's identity for near-copy matching: normalised description and net amount. */
function rowSignature(row: ReadLine): string {
  const amountText = cell(row, "net", "amount", "gross");
  const amount = parseAmount(amountText, { signed: true });
  const amountKey = amount.kind === "value" ? String(amount.paise) : normaliseText(amountText);
  return `${normaliseText(cell(row, "description", "particulars", "item"))}|${amountKey}`;
}

/** The share of the shorter page's rows that match rows of the other page (as a multiset). */
function matchingShare(a: readonly ReadLine[], b: readonly ReadLine[]): number {
  const shorter = a.length <= b.length ? a : b;
  const longer = shorter === a ? b : a;
  if (shorter.length === 0) return 0;
  const counts = new Map<string, number>();
  for (const row of longer) {
    const key = rowSignature(row);
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  let matched = 0;
  for (const row of shorter) {
    const key = rowSignature(row);
    const left = counts.get(key) ?? 0;
    if (left > 0) {
      matched += 1;
      counts.set(key, left - 1);
    }
  }
  return matched / shorter.length;
}

/**
 * The key under which near copies are looked for: same type, bill (or document, else file) and
 * printed page. A page photographed twice is two photo files of one document, so the document
 * ID stands in for the file ID when it is known (CN-DI1; document-intake FD review R-03).
 */
function nearKey(page: PageInBuild): string {
  const bill = page.billNumber
    ? `bn:${normaliseBillNumber(page.billNumber)}`
    : page.documentId
      ? `doc:${page.documentId}`
      : `file:${page.record.fileId}`;
  return `${page.record.documentType}|${bill}|${page.printedPage}`;
}

/** A page left out as a copy, and the page kept in its place (CN-DI1 `duplicatePages`). */
export interface DuplicatePair {
  readonly copyPageId: PageId;
  readonly keptPageId: PageId;
}

/** The pages to build from, and one `duplicate-page` issue for each copy left out (BR1.6). */
export interface DuplicatePages {
  readonly kept: PageInBuild[];
  readonly issues: Omit<ConsistencyIssueRecord, "caseId">[];
  /** Each copy left out with the page kept (the page read first), in page order (CN-DI1). */
  readonly pairs: DuplicatePair[];
}

/**
 * Finds pages that are copies of one page (BR1.6; W2 step 3): an exact copy has the same page
 * fingerprint; a near copy has the same document type, bill number (or file) and printed page
 * number, and at least `nearDuplicatePageShare` of the shorter page's line rows match the other
 * on normalised description and amount. The page read first is kept (earliest read time, ties by
 * file order then page number); each copy gives a `duplicate-page` issue naming both files and
 * none of its lines is built, so a page photographed twice can never give a duplicate charge.
 * Copies are found through two lookup maps, never by comparing every pair of pages.
 */
export function findDuplicatePages(
  pages: readonly PageInBuild[],
  settings: AnalysisSettings,
): DuplicatePages {
  const byFirstRead = [...pages].sort(
    (a, b) =>
      a.record.readAt.localeCompare(b.record.readAt) ||
      a.fileOrder - b.fileOrder ||
      a.record.pageNumber - b.record.pageNumber,
  );
  const byFingerprint = new Map<string, PageInBuild>();
  const byNearKey = new Map<string, PageInBuild[]>();
  const copies = new Map<PageInBuild, PageInBuild>();
  for (const page of byFirstRead) {
    const fingerprint = page.record.pageFingerprint;
    const exact = fingerprint ? byFingerprint.get(fingerprint) : undefined;
    const key = nearKey(page);
    const near = exact
      ? undefined
      : (byNearKey.get(key) ?? []).find(
          (kept) =>
            matchingShare(kept.record.lineRows, page.record.lineRows) >=
            settings.nearDuplicatePageShare,
        );
    const original = exact ?? near;
    if (original) {
      copies.set(page, original);
      continue;
    }
    if (fingerprint) byFingerprint.set(fingerprint, page);
    byNearKey.set(key, [...(byNearKey.get(key) ?? []), page]);
  }
  const issues: DuplicatePages["issues"] = [];
  const pairs: DuplicatePair[] = [];
  for (const page of pages) {
    const original = copies.get(page);
    if (!original) continue;
    pairs.push({ copyPageId: page.record.pageId, keptPageId: original.record.pageId });
    const fileIds = [...new Set([original.record.fileId, page.record.fileId])];
    issues.push({
      issueId: `duplicate-page:${page.record.pageId}`,
      kind: "duplicate-page",
      fileIds,
      lineIds: [],
      fields: [],
      resolved: false,
    });
  }
  return { kept: pages.filter((page) => !copies.has(page)), issues, pairs };
}

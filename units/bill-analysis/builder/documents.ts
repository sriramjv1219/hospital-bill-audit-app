import "server-only";
import type { FileId } from "@/contracts/types/ids";
import type { BillRole } from "@/units/bill-analysis/model/billModel";
import { normaliseBillNumber, type PageInBuild } from "@/units/bill-analysis/builder/pages";

/*
 * W2 step 4: documents (BR3.3). Each bill file becomes part of one bill document; receipts, the
 * discharge summary, package documents and implant documents become their own supporting
 * records; anything else gives no bill content.
 */

/** Document types that are bills, with the role each gives (BR3.3). */
const BILL_TYPES: Readonly<Record<string, BillRole>> = {
  "final-bill": "primary-hospital",
  "interim-bill": "interim-hospital",
  "pharmacy-bill": "pharmacy",
  "summary-bill": "other-bill",
  "other-bill": "other-bill",
};

/** Document types that become supporting records (BR3.3). */
export const SUPPORTING_TYPES = [
  "payment-receipt",
  "discharge-summary",
  "package-letter",
  "estimate",
  "implant-invoice",
  "implant-sticker",
] as const;
/** A supporting document type. */
export type SupportingType = (typeof SUPPORTING_TYPES)[number];

/** The role a bill document type gives, or undefined when the type is not a bill (BR3.3). */
export function billRoleOf(documentType: string): BillRole | undefined {
  if (Object.hasOwn(BILL_TYPES, documentType)) return BILL_TYPES[documentType];
  return /-bill$/.test(documentType) ? "other-bill" : undefined;
}

/** One bill document being built: its pages in order. */
export interface DocumentGroup {
  /** Stable across rebuilds: the type and bill number, else the first file. */
  readonly documentKey: string;
  readonly documentType: string;
  readonly role: BillRole;
  readonly billNumber?: string;
  readonly fileIds: FileId[];
  readonly pages: PageInBuild[];
}

/** The pages of a supporting document type, in order. */
export interface SupportingPages {
  readonly documentType: SupportingType;
  readonly pages: PageInBuild[];
}

/** What step 4 gives: bill documents in intake order and the supporting pages by type. */
export interface Documents {
  readonly bills: DocumentGroup[];
  readonly supporting: Map<SupportingType, PageInBuild[]>;
}

/** How bill pages are keyed into documents (CN-DI1). */
export interface GroupOptions {
  /**
   * True when `buildBillModel` was given document-intake's `documents`: the pages of one
   * document-intake document with one type form one bill document whatever bill numbers they
   * print, and a bill number only merges such documents of the same type, never splits one
   * (document-intake FD review R-03). A page of a file that was not listed is keyed by its file.
   */
  readonly byDocument?: boolean;
}

/** A page's bill-document key when keyed by document (CN-DI1). */
function documentKeyOf(type: string, page: PageInBuild): string {
  return page.documentId ? `${type}|doc:${page.documentId}` : `${type}|file:${page.record.fileId}`;
}

/** Adds a page to a group, creating it when needed. */
function addPage(
  groups: Map<string, DocumentGroup>,
  key: string,
  type: string,
  role: BillRole,
  page: PageInBuild,
): void {
  const group = groups.get(key) ?? {
    documentKey: key,
    documentType: type,
    role,
    fileIds: [],
    pages: [],
  };
  if (!group.fileIds.includes(page.record.fileId)) group.fileIds.push(page.record.fileId);
  group.pages.push(page);
  groups.set(key, group);
}

/**
 * Merges document groups of one type that share a printed bill number into the first of them
 * (CN-DI1): a bill number only joins documents, never splits one. Each group's bill number is the
 * first one read on its pages, in build order.
 */
function mergeByBillNumber(groups: Map<string, DocumentGroup>): Map<string, DocumentGroup> {
  const merged = new Map<string, DocumentGroup>();
  const byNumber = new Map<string, DocumentGroup>();
  for (const group of groups.values()) {
    const numbers = [
      ...new Set(
        group.pages.flatMap((p) => (p.billNumber ? [normaliseBillNumber(p.billNumber)] : [])),
      ),
    ].filter((n) => n.length > 0);
    const first = group.pages.find((p) => p.billNumber)?.billNumber;
    const target = numbers
      .map((n) => byNumber.get(`${group.documentType}|${n}`))
      .find((g) => g !== undefined);
    if (target) {
      for (const fileId of group.fileIds) {
        if (!target.fileIds.includes(fileId)) target.fileIds.push(fileId);
      }
      target.pages.push(...group.pages);
      for (const n of numbers) byNumber.set(`${group.documentType}|${n}`, target);
      continue;
    }
    const own: DocumentGroup = { ...group, ...(first ? { billNumber: first } : {}) };
    merged.set(own.documentKey, own);
    for (const n of numbers) byNumber.set(`${group.documentType}|${n}`, own);
  }
  return merged;
}

/**
 * Assigns each read page to a bill document or a supporting record by its document type (BR3.3).
 * Bill files of one type that share a bill number join one document, as do the pages of one file
 * (document-intake's order); a file with no bill number read is its own document. With
 * `byDocument` (CN-DI1) the pages of one document-intake document join one bill document per
 * type, and a shared bill number merges such documents. Documents keep the order of their first
 * page.
 */
export function groupDocuments(
  pages: readonly PageInBuild[],
  options: GroupOptions = {},
): Documents {
  let groups = new Map<string, DocumentGroup>();
  const supporting = new Map<SupportingType, PageInBuild[]>();
  for (const page of pages) {
    const type = page.record.documentType;
    if ((SUPPORTING_TYPES as readonly string[]).includes(type)) {
      const list = supporting.get(type as SupportingType) ?? [];
      list.push(page);
      supporting.set(type as SupportingType, list);
      continue;
    }
    const role = billRoleOf(type);
    if (!role) continue; // not-a-hospital-document, investigation-report: no bill content
    if (options.byDocument) {
      addPage(groups, documentKeyOf(type, page), type, role, page);
      continue;
    }
    const key = page.billNumber
      ? `${type}|bn:${normaliseBillNumber(page.billNumber)}`
      : `${type}|file:${page.record.fileId}`;
    if (!groups.has(key) && page.billNumber) {
      groups.set(key, {
        documentKey: key,
        documentType: type,
        role,
        billNumber: page.billNumber,
        fileIds: [],
        pages: [],
      });
    }
    addPage(groups, key, type, role, page);
  }
  if (options.byDocument) groups = mergeByBillNumber(groups);
  for (const group of groups.values()) {
    // Printed page numbers order a document only when every page prints one; otherwise the
    // intake order (file, then page) stands, so two unnumbered files never interleave.
    const printed = group.pages.every((p) => p.record.pageOfPage?.current !== undefined);
    group.pages.sort(
      (a, b) =>
        (printed ? a.printedPage - b.printedPage : 0) ||
        a.fileOrder - b.fileOrder ||
        a.record.pageNumber - b.record.pageNumber,
    );
  }
  return { bills: [...groups.values()], supporting };
}

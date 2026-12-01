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

/**
 * Assigns each read page to a bill document or a supporting record by its document type (BR3.3).
 * Bill files of one type that share a bill number join one document, as do the pages of one file
 * (document-intake's order); a file with no bill number read is its own document. Documents keep
 * the order of their first page.
 */
export function groupDocuments(pages: readonly PageInBuild[]): Documents {
  const groups = new Map<string, DocumentGroup>();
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
    const key = page.billNumber
      ? `${type}|bn:${normaliseBillNumber(page.billNumber)}`
      : `${type}|file:${page.record.fileId}`;
    const group = groups.get(key) ?? {
      documentKey: key,
      documentType: type,
      role,
      ...(page.billNumber ? { billNumber: page.billNumber } : {}),
      fileIds: [],
      pages: [],
    };
    if (!group.fileIds.includes(page.record.fileId)) group.fileIds.push(page.record.fileId);
    group.pages.push(page);
    groups.set(key, group);
  }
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

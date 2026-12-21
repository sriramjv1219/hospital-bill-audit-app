// The document-type rules (BR6.1 to BR6.6; code-generation Step 27). Pure: no I/O. The title-word
// table itself (BR6.7) is in titleWords.ts. A type the family set is never changed by the system
// (BR6.4); every text matched here (the page-1 words of a PDF, a file name, a printed title) is
// used once and dropped by the caller, never kept (BR1.2).
import "@/units/document-intake/boundary";
import type { Failure } from "@/contracts/types/errors";
import type { FileId } from "@/contracts/types/ids";
import type { DocumentType } from "@/contracts/types/shapes";
import { fail } from "@/contracts/server/errors/result";
import type {
  DocumentKind,
  IntakeFile,
  IntakePage,
  TypeSource,
} from "@/units/document-intake/model/records";
import { matchTitleWords } from "@/units/document-intake/model/titleWords";

/** A type and how it was set. */
export interface TypeChoice {
  readonly documentType: DocumentType;
  readonly typeSource: TypeSource;
}

/** Where a family's type choice applies (BR6.4). */
export type TypeScope = "document" | "file";

/** True when the family set the file's type, so the system leaves it alone (BR6.4). */
export function familyTyped(file: Pick<IntakeFile, "typeSource" | "typeCorrectedByUser">): boolean {
  return file.typeCorrectedByUser || file.typeSource === "family";
}

/** The states in which a file's type can no longer be set (BR6.4: NOT_FOUND). */
const GONE_STATES: readonly IntakeFile["uploadState"][] = ["removed", "refused"];

/** True when the file is removed or refused. */
export function isGone(file: Pick<IntakeFile, "uploadState">): boolean {
  return GONE_STATES.includes(file.uploadState);
}

// ---------- BR6.2: the suggestion at completion ----------

/**
 * The type suggested when a file is cut (BR6.2): for a PDF the words at the top of page 1, else
 * the file-name match kept from announce, else nothing (the file stays `unclassified-bill`).
 * A file the family has already typed gets no suggestion.
 */
export function suggestType(
  file: Pick<IntakeFile, "format" | "typeSource" | "typeCorrectedByUser">,
  pageOneText: string,
  nameMatch: DocumentType | undefined,
): TypeChoice | undefined {
  if (familyTyped(file)) return undefined;
  if (file.format === "pdf") {
    const fromWords = matchTitleWords(pageOneText);
    if (fromWords) return { documentType: fromWords, typeSource: "pdf-words" };
  }
  if (nameMatch) return { documentType: nameMatch, typeSource: "file-name" };
  return undefined;
}

/**
 * The other photos of a photo's document that take its suggestion (BR6.2): those not removed,
 * not typed by the family, and whose type came from nothing or from a file name.
 */
export function suggestionSiblings(
  file: Pick<IntakeFile, "fileId" | "documentId" | "format">,
  documentFiles: readonly Pick<
    IntakeFile,
    "fileId" | "documentId" | "uploadState" | "typeSource" | "typeCorrectedByUser"
  >[],
): FileId[] {
  if (file.format === "pdf" || !file.documentId) return [];
  return documentFiles
    .filter(
      (f) =>
        f.fileId !== file.fileId &&
        f.documentId === file.documentId &&
        f.uploadState !== "removed" &&
        !familyTyped(f) &&
        (f.typeSource === "none" || f.typeSource === "file-name"),
    )
    .map((f) => f.fileId);
}

// ---------- BR6.4: the family's correction ----------

/** What a family correction changes on each file it applies to (BR6.4). */
export function familyPatch(documentType: DocumentType): {
  readonly documentType: DocumentType;
  readonly typeSource: "family";
  readonly typeCorrectedByUser: true;
  readonly notAHospitalDocument: false;
} {
  // A type the family chose answers the not-a-hospital-document question too (BR6.5).
  return {
    documentType,
    typeSource: "family",
    typeCorrectedByUser: true,
    notAHospitalDocument: false,
  };
}

/**
 * The files a family correction applies to (BR6.4). `scope` defaults to `document` for a photo
 * and `file` for a PDF or a file whose format is not known yet; `document` on a PDF is
 * VALIDATION_FAILED, because `file` is its only value. A removed or refused file is NOT_FOUND.
 * For scope `document`, every photo of the document that is neither removed nor refused.
 */
export function correctionTargets(
  file: Pick<IntakeFile, "fileId" | "documentId" | "format" | "uploadState">,
  scope: TypeScope | undefined,
  documentFiles: readonly Pick<IntakeFile, "fileId" | "documentId" | "uploadState">[],
): { readonly targets: FileId[] } | Failure {
  if (isGone(file)) return fail("NOT_FOUND", "no such file");
  const isPdf = file.format === "pdf";
  const effective: TypeScope = scope ?? (isPdf || !file.format ? "file" : "document");
  if (isPdf && effective === "document") {
    return fail("VALIDATION_FAILED", "a PDF's type is set for the file only");
  }
  if (effective === "file" || !file.documentId) return { targets: [file.fileId] };
  const targets = documentFiles
    .filter((f) => f.documentId === file.documentId && !isGone(f))
    .map((f) => f.fileId);
  return { targets: targets.includes(file.fileId) ? targets : [file.fileId, ...targets] };
}

// ---------- BR6.3: refinement from printed titles ----------

/** One file of a document, in position order, with the title printed on its page 1 if any. */
export interface TitledFile {
  readonly fileId: FileId;
  readonly typeSource: TypeSource;
  readonly typeCorrectedByUser: boolean;
  /** The printed title of page 1, as read; dropped by the caller after this call. */
  readonly printedTitle?: string;
}

/**
 * Refines types from printed titles once every page of a document has a result (BR6.3). A file
 * whose page-1 title matches the table, and whose type the family did not set, takes that type.
 * In a photo document, each photo without a matching title (and not typed by the family) takes
 * the type of the nearest titled photo before it in position, else of the first titled photo
 * after it. Every change has `typeSource` `printed-title`. A document with no matching title
 * changes nothing. `files` must be in position order.
 */
export function refineFromTitles(
  kind: DocumentKind,
  files: readonly TitledFile[],
): Map<FileId, TypeChoice> {
  return refineFromMatches(
    kind,
    files.map((f) => ({
      ...f,
      titleType: f.printedTitle ? matchTitleWords(f.printedTitle) : undefined,
    })),
  );
}

/** One file of a document, in position order, with the type its page-1 title matched, if any. */
export interface MatchedFile {
  readonly fileId: FileId;
  readonly typeSource: TypeSource;
  readonly typeCorrectedByUser: boolean;
  /** The table's match for the printed title; the title itself is never kept (BR1.2). */
  readonly titleType?: DocumentType;
}

/**
 * {@link refineFromTitles} from title matches already made: each page-1 title is matched when its
 * result arrives and only the match is kept until the document's refinement runs (BR6.3, BR1.2).
 */
export function refineFromMatches(
  kind: DocumentKind,
  files: readonly MatchedFile[],
): Map<FileId, TypeChoice> {
  const matched = files.map((f) => f.titleType);
  const changes = new Map<FileId, TypeChoice>();
  files.forEach((file, i) => {
    const own = matched[i];
    if (own && !familyTyped(file)) {
      changes.set(file.fileId, { documentType: own, typeSource: "printed-title" });
    }
  });
  if (kind !== "photos") return changes;
  files.forEach((file, i) => {
    if (matched[i] || familyTyped(file)) return;
    let source: DocumentType | undefined;
    for (let j = i - 1; j >= 0 && !source; j -= 1) source = matched[j];
    for (let j = i + 1; j < files.length && !source; j += 1) source = matched[j];
    if (source) changes.set(file.fileId, { documentType: source, typeSource: "printed-title" });
  });
  return changes;
}

// ---------- BR6.5: not a hospital document ----------

/**
 * True when a file should be flagged "This doesn't look like a hospital document" (BR6.5): it has
 * pages, every one was read (not unreadable, failed or waiting), none showed hospital content,
 * and the family did not set its type. The flag is for this file only.
 */
export function looksNotHospital(
  file: Pick<IntakeFile, "typeSource" | "typeCorrectedByUser">,
  pages: readonly Pick<IntakePage, "readState" | "contentFound">[],
): boolean {
  if (familyTyped(file) || pages.length === 0) return false;
  return pages.every((p) => p.readState === "read") && pages.every((p) => p.contentFound !== true);
}

// ---------- BR6.6: one confirm-type per document ----------

/**
 * True when a document asks the family to choose its type (BR6.6): any of its files that is not
 * removed or refused is still `unclassified-bill`, is not flagged not-a-hospital-document, and was
 * not typed by the family. One prompt per document, never one per photo.
 */
export function needsConfirmType(
  documentFiles: readonly Pick<
    IntakeFile,
    "uploadState" | "documentType" | "notAHospitalDocument" | "typeSource" | "typeCorrectedByUser"
  >[],
): boolean {
  return documentFiles.some(
    (f) =>
      !isGone(f) &&
      f.documentType === "unclassified-bill" &&
      !f.notAHospitalDocument &&
      !familyTyped(f),
  );
}

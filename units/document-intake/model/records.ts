// The records document-intake keeps (entities.md; code-generation Step 5). Exactly the fields of
// entities.md plus the working fields the NFR design added: `splitAttempt`, `chunkSize`,
// `chunkCount`, `chunkWriteStartedAt`, `replacementApplied`, `cleanupPending` (R-04) on a file, and `deletionStartedAt` on
// the checklist row. No file name, claimed media type, password, title or text is ever a field
// (BR1.2). Pure types: no I/O.
import "@/units/document-intake/boundary";
import type { REFUSAL_CODES, UPLOAD_STATES } from "@/contracts/server/schemas/operations";
import type { BillStage, DocumentType } from "@/contracts/types/shapes";
import type { ChecklistId, DocumentId, FileId, PageId, SessionId } from "@/contracts/types/ids";

/** A file's upload state (functional-spec.md section 6). */
export type UploadState = (typeof UPLOAD_STATES)[number];
/** The code a refused file carries (entities.md `refusalCode`). */
export type RefusalCode = (typeof REFUSAL_CODES)[number];
/** A file's format, from its own first bytes only (BR3.5). */
export type FileFormat = "pdf" | "jpeg" | "png" | "webp" | "heic";
/** How a file's type was set (BR6.2 to BR6.4). */
export type TypeSource = "none" | "pdf-words" | "file-name" | "printed-title" | "family";
/** A document's kind: a PDF alone, or the photos of one grouping key (BR4.1, BR4.2). */
export type DocumentKind = "pdf" | "photos";
/** A page's reading state (BR7.1). */
export type ReadState = "waiting" | "read" | "unreadable" | "failed";

/** Instants are kept as milliseconds since the epoch, UTC. */
export type Millis = number;

/** UploadedFile (entities.md) with the working fields of the NFR design. */
export interface IntakeFile {
  readonly fileId: FileId;
  readonly sessionId: SessionId;
  readonly groupingKey: string;
  readonly announceSeq: number;
  documentId?: DocumentId;
  readonly sizeBytes: number;
  readonly sha256: string;
  format?: FileFormat;
  receivedBytes: number;
  uploadState: UploadState;
  refusalCode?: RefusalCode;
  splitStartedAt?: Millis;
  passwordProtected: boolean;
  wrongPasswordCount: number;
  pageCount?: number;
  documentType: DocumentType;
  typeSource: TypeSource;
  typeCorrectedByUser: boolean;
  notAHospitalDocument: boolean;
  keptByFamily: boolean;
  readonly replacesPageId?: PageId;
  readonly announcedAt: Millis;
  lastWriteAt: Millis;
  betaReferenceCode?: string;
  originalDeletedAt?: Millis;
  /** Which cut this is, 1 to 5; a cut's writes are conditional on it (reliability-design section 3). */
  splitAttempt: number;
  /** The chunk size the file was announced with: 4,194,304 (BR3.1). */
  readonly chunkSize: number;
  /** How many chunk keys the file may have: ceil(sizeBytes / chunkSize) (key bounds). */
  readonly chunkCount: number;
  /** Set while a chunk is being written, so a second one is refused (BR3.2). */
  chunkWriteStartedAt?: Millis;
  /** Set once a replacement has taken the replaced page's place (BR7.4). */
  replacementApplied: boolean;
  /**
   * Set when a reverted cut's `a<n>/` keys could not be deleted: the sweep deletes them and lowers
   * `splitAttempt`, so a platform failure never uses up an attempt (R-04).
   */
  cleanupPending: boolean;
}

/** UploadedDocument (entities.md). */
export interface IntakeDocument {
  readonly documentId: DocumentId;
  readonly sessionId: SessionId;
  readonly groupingKey: string;
  readonly kind: DocumentKind;
  pageOrder?: readonly PageId[];
  orderChanged: boolean;
}

/** Page (entities.md). */
export interface IntakePage {
  readonly pageId: PageId;
  readonly fileId: FileId;
  readonly pageNumber: number;
  readState: ReadState;
  legibility?: number;
  printedPage?: number;
  printedTotal?: number;
  contentFound?: boolean;
  detectedOrder?: number;
  reuploadRequested: boolean;
  replacedByFileId?: FileId;
  reuploadSkipped: boolean;
  /**
   * The type the printed title on page 1 of a file matched in the title-word table, kept until the
   * document's refinement runs (BR6.3). Only the match is kept, never the title (BR1.2).
   */
  titleType?: DocumentType;
}

/** DocumentChecklist (entities.md) with `deletionStartedAt` (reliability-design section 5). */
export interface IntakeChecklist {
  readonly checklistId: ChecklistId;
  readonly sessionId: SessionId;
  billStage?: BillStage;
  billStageSetAt?: Millis;
  summaryBillFileIds: readonly FileId[];
  duplicatePages: readonly { readonly copyPageId: PageId; readonly keptPageId: PageId }[];
  lastBillModelAt?: Millis;
  /** Once set, every chunk, completion and deletion write is refused (BR1.1). */
  deletionStartedAt?: Millis;
  /**
   * Set when the external probe started the session through the probe route (migration 0004;
   * infrastructure-design review R-06): its calls are labelled `probe`.
   */
  probeSession?: boolean;
}

/** The exact field names an IntakeFile may hold; the model test checks nothing else is kept. */
export const INTAKE_FILE_FIELDS = [
  "fileId",
  "sessionId",
  "groupingKey",
  "announceSeq",
  "documentId",
  "sizeBytes",
  "sha256",
  "format",
  "receivedBytes",
  "uploadState",
  "refusalCode",
  "splitStartedAt",
  "passwordProtected",
  "wrongPasswordCount",
  "pageCount",
  "documentType",
  "typeSource",
  "typeCorrectedByUser",
  "notAHospitalDocument",
  "keptByFamily",
  "replacesPageId",
  "announcedAt",
  "lastWriteAt",
  "betaReferenceCode",
  "originalDeletedAt",
  "splitAttempt",
  "chunkSize",
  "chunkCount",
  "chunkWriteStartedAt",
  "replacementApplied",
  "cleanupPending",
] as const satisfies readonly (keyof IntakeFile)[];

/** The values a new file starts with at announce (functional-spec.md W2 step 6). */
export function newFileRecord(input: {
  readonly fileId: FileId;
  readonly sessionId: SessionId;
  readonly groupingKey: string;
  readonly announceSeq: number;
  readonly sizeBytes: number;
  readonly sha256: string;
  readonly chunkSize: number;
  readonly replacesPageId?: PageId;
  readonly now: Millis;
}): IntakeFile {
  const file: IntakeFile = {
    fileId: input.fileId,
    sessionId: input.sessionId,
    groupingKey: input.groupingKey,
    announceSeq: input.announceSeq,
    sizeBytes: input.sizeBytes,
    sha256: input.sha256,
    receivedBytes: 0,
    uploadState: "announced",
    passwordProtected: false,
    wrongPasswordCount: 0,
    documentType: "unclassified-bill",
    typeSource: "none",
    typeCorrectedByUser: false,
    notAHospitalDocument: false,
    keptByFamily: false,
    announcedAt: input.now,
    lastWriteAt: input.now,
    splitAttempt: 0,
    chunkSize: input.chunkSize,
    chunkCount: Math.ceil(input.sizeBytes / input.chunkSize),
    replacementApplied: false,
    cleanupPending: false,
  };
  if (input.replacesPageId) return { ...file, replacesPageId: input.replacesPageId };
  return file;
}

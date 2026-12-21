// `listFiles` (code-generation Step 17; BR3.9, CN-DI2): every file not removed, in announce
// order, without any name, so a reloaded screen shows what arrived and asks only for what did not.
import "@/units/document-intake/boundary";
import type { Result } from "@/contracts/types/errors";
import type { SessionId } from "@/contracts/types/ids";
import type { FileListing, ListedFile } from "@/contracts/types/interfaces/units";
import { ok } from "@/contracts/server/errors/result";
import { positionInDocument } from "@/units/document-intake/model/placement";
import type { IntakeDocument, IntakeFile, IntakePage } from "@/units/document-intake/model/records";
import { attemptsLeft } from "@/units/document-intake/model/passwords";
import type { IntakeDeps } from "@/units/document-intake/uploads/context";

export { PASSWORD_ATTEMPTS } from "@/units/document-intake/model/passwords";

/** One listed file, from its record and its session's documents and pages. */
export function listedFile(
  file: IntakeFile,
  files: readonly IntakeFile[],
  documents: readonly IntakeDocument[],
  pages: readonly IntakePage[],
): ListedFile {
  const document = documents.find((d) => d.documentId === file.documentId);
  let replacedPosition: number | undefined;
  if (file.replacesPageId) {
    const replaced = pages.find((p) => p.pageId === file.replacesPageId);
    const owner = replaced ? files.find((f) => f.fileId === replaced.fileId) : undefined;
    if (owner && document) replacedPosition = positionInDocument(owner, files, document.kind);
  }
  const position = document
    ? positionInDocument(file, files, document.kind, replacedPosition)
    : undefined;
  return {
    fileId: file.fileId,
    ...(file.documentId ? { documentId: file.documentId } : {}),
    ...(position !== undefined ? { position } : {}),
    uploadState: file.uploadState,
    ...(file.refusalCode ? { refusalCode: file.refusalCode } : {}),
    receivedBytes: file.receivedBytes,
    sizeBytes: file.sizeBytes,
    sha256: file.sha256,
    documentType: file.documentType,
    typeSource: file.typeSource,
    ...(file.pageCount !== undefined ? { pageCount: file.pageCount } : {}),
    passwordProtected: file.passwordProtected,
    ...(file.passwordProtected ? { attemptsLeft: attemptsLeft(file.wrongPasswordCount) } : {}),
  };
}

/** `listFiles`: a session with no records lists no files. */
export async function listFiles(
  deps: IntakeDeps,
  sessionId: SessionId,
): Promise<Result<FileListing>> {
  return deps.store.read(sessionId, async (reader) => {
    const files = await reader.files();
    const documents = await reader.documents();
    const pages = await reader.pages();
    const listed = files
      .filter((f) => f.uploadState !== "removed")
      .sort((a, b) => a.announceSeq - b.announceSeq)
      .map((f) => listedFile(f, files, documents, pages));
    return ok({ files: listed });
  });
}

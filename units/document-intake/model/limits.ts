// The session limits (BR2.1 to BR2.5; code-generation Step 5). Pure: no I/O.
import "@/units/document-intake/boundary";
import type { Failure } from "@/contracts/types/errors";
import { fail } from "@/contracts/server/errors/result";
import type { IntakeFile } from "@/units/document-intake/model/records";

/** At most 20 files counted per session (BR2.1). */
export const MAX_FILES = 20;
/** At most 25,000,000 bytes per file (BR2.2). */
export const MAX_FILE_BYTES = 25_000_000;
/** At most 60 pages counted per session (BR2.3). */
export const MAX_PAGES = 60;
/** The chunk size every file is announced with: 4 MiB (BR3.1). */
export const INTAKE_CHUNK_SIZE = 4_194_304;

/**
 * True when a file takes a place in the 20-file count: from announce until it is removed or
 * refused; a released file still counts; a replacement never counts (BR2.1, BR2.4).
 */
export function countsTowardFiles(
  file: Pick<IntakeFile, "uploadState" | "replacesPageId">,
): boolean {
  if (file.replacesPageId) return false;
  return file.uploadState !== "removed" && file.uploadState !== "refused";
}

/** The pages a file adds to the 60-page count: only once split, never for a replacement (BR2.3, BR2.4). */
export function pagesCounted(
  file: Pick<IntakeFile, "uploadState" | "replacesPageId" | "pageCount">,
): number {
  if (!countsTowardFiles(file)) return 0;
  return file.pageCount ?? 0;
}

/** LIMIT_FILES when the session already counts 20 files, before a new one is announced (BR2.1). */
export function checkFileLimit(
  files: readonly Pick<IntakeFile, "uploadState" | "replacesPageId">[],
): Failure | undefined {
  const counted = files.filter(countsTowardFiles).length;
  if (counted >= MAX_FILES)
    return fail("LIMIT_FILES", "session already counts 20 files", MAX_FILES);
  return undefined;
}

/** LIMIT_FILE_SIZE over 25,000,000 bytes, before any record exists (BR2.2). */
export function checkFileSize(sizeBytes: number): Failure | undefined {
  if (sizeBytes > MAX_FILE_BYTES) {
    return fail("LIMIT_FILE_SIZE", "file is over 25,000,000 bytes", MAX_FILE_BYTES);
  }
  return undefined;
}

/**
 * LIMIT_PAGES when the other files' counted pages plus this file's pages pass 60; exactly 60 is
 * accepted (BR2.3). `others` must not include the file being checked.
 */
export function checkPageLimit(
  others: readonly Pick<IntakeFile, "uploadState" | "replacesPageId" | "pageCount">[],
  thisFilePages: number,
): Failure | undefined {
  const counted = others.reduce((sum, file) => sum + pagesCounted(file), 0);
  if (counted + thisFilePages > MAX_PAGES) {
    return fail("LIMIT_PAGES", "session would pass 60 pages", MAX_PAGES);
  }
  return undefined;
}

/** The most pages the renderer is allowed to cut for this file: 60, or 1 for a replacement (BR2.4). */
export function maxPagesFor(file: Pick<IntakeFile, "replacesPageId">): number {
  return file.replacesPageId ? 1 : MAX_PAGES;
}

// The limits the upload screen can see before it sends anything (BR4.2; W5 step 3; performance
// design section 7). The server stays the judge: its LIMIT_FILES, LIMIT_FILE_SIZE and LIMIT_PAGES
// answers show the same texts. Nothing already added is lost by a refusal.
import type { TextKey } from "@/text/catalogue";
import { errorTextKey } from "@/units/family-ui/api/errors";

/** At most 20 counted files per check (document-intake limits). */
export const MAX_FILES = 20;
/** At most 25,000,000 bytes per file. */
export const MAX_FILE_BYTES = 25_000_000;
/** At most 60 pages per file. */
export const MAX_PAGES = 60;

/** The codes of a browser-side refusal (the C1 codes, so one text serves both sides). */
export type LimitCode = "LIMIT_FILES" | "LIMIT_FILE_SIZE" | "LIMIT_PAGES";

/** What the browser knows of a file before sending it. */
export interface ChosenFile {
  readonly size: number;
  /** Known for a photo (one page); unknown for a PDF until the server has read it. */
  readonly pages?: number;
}

/** The outcome for one chosen file: accepted, or refused with the limit named. */
export type LimitVerdict = { readonly ok: true } | { readonly ok: false; readonly code: LimitCode };

/**
 * Checks newly chosen files against the limits (BR4.2). `counted` is the number of rows that
 * already count toward the 20; `knowsAllFiles` is false after a reload, when the listing cannot
 * mark one-page replacements, so the file count is left to the server's LIMIT_FILES answer.
 * `replacement` files (a retaken page) are not counted, as the server does not count them.
 */
export function checkLimits(
  files: readonly ChosenFile[],
  counted: number,
  knowsAllFiles: boolean,
  replacement = false,
): LimitVerdict[] {
  let total = counted;
  return files.map((file) => {
    if (file.size > MAX_FILE_BYTES) return { ok: false, code: "LIMIT_FILE_SIZE" };
    if (file.pages !== undefined && file.pages > MAX_PAGES)
      return { ok: false, code: "LIMIT_PAGES" };
    if (!replacement) {
      if (knowsAllFiles && total >= MAX_FILES) return { ok: false, code: "LIMIT_FILES" };
      total += 1;
    }
    return { ok: true };
  });
}

/** The catalogue key of a limit or refusal code's row text (BR4.2, W6 step 4). */
export function refusalTextKey(code: string): TextKey {
  switch (code) {
    case "LIMIT_FILES":
      return "family.upload.error.limit-files";
    case "LIMIT_FILE_SIZE":
      return "family.upload.error.limit-file-size";
    case "LIMIT_PAGES":
      return "family.upload.error.limit-pages";
    case "UNSUPPORTED_FORMAT":
      return "family.upload.error.unsupported-format";
    case "FILE_DAMAGED":
      return "family.upload.error.file-damaged";
    case "ALREADY_UPLOADED":
      return "family.upload.error.already-uploaded";
    default:
      return errorTextKey(code);
  }
}

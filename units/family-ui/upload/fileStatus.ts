// The upload screen's file status (frontend-components M3; BR4.7, BR4.8; code-generation Step 24).
// One row per file the tab added or the server listed. A row holds no bytes: the engine keeps the
// chosen `File` only until it is sent, and the name only for this tab (never in a log).

/** The status of one row. `failed` is a hashing failure ("That file didn't upload…"). */
export type FileStatus =
  | { readonly kind: "queued" }
  | { readonly kind: "hashing" }
  | { readonly kind: "sending"; readonly percent: number }
  | { readonly kind: "paused" }
  | { readonly kind: "failed" }
  | { readonly kind: "unfinished" }
  | { readonly kind: "splitting" }
  | { readonly kind: "locked"; readonly attemptsLeft?: number }
  | { readonly kind: "done"; readonly pages: number; readonly type: string }
  | { readonly kind: "released"; readonly pages: number; readonly type: string }
  | { readonly kind: "refused"; readonly code: string };

/** One row of the upload list. `name` is held for this tab only and never sent in a log. */
export interface FileRowModel {
  readonly localKey: string;
  readonly fileId?: string;
  readonly name?: string;
  readonly sizeBytes: number;
  readonly mediaKind?: "photo" | "pdf";
  readonly groupingKey?: string;
  readonly status: FileStatus;
  /** True once `POST /uploads` was sent for this row (Infrastructure Design R-12, Step 45). */
  readonly announced?: boolean;
  /** The file's type as the server holds it, for "Change" (from `GET /uploads`). */
  readonly documentType?: string;
  /** The document the file joined, so a page prompt can name it (from `GET /uploads`). */
  readonly documentId?: string;
}

/** Every row but a refused one counts toward the 20 files (BR4.7; as document-intake counts). */
export function countsTowardLimit(status: FileStatus): boolean {
  return status.kind !== "refused" && status.kind !== "failed";
}

/** True while a row is still on its way: "Check my bill" waits for it (BR4.12). */
export function isUnsettled(status: FileStatus): boolean {
  return (
    status.kind === "queued" ||
    status.kind === "hashing" ||
    status.kind === "sending" ||
    status.kind === "paused" ||
    status.kind === "unfinished" ||
    status.kind === "locked"
  );
}

/** True for a file the server has received in full (`complete` or `released`). */
export function isReceived(status: FileStatus): boolean {
  return status.kind === "done" || status.kind === "released";
}

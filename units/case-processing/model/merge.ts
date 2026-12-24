// Merging run starts (BR2.3, BR2.9; functional-spec.md W2 step 3; code-generation Step 7). Pure.
// A held follow-up takes every later change into itself: its start becomes the earliest any change
// needs; for two reads the file lists join, and a read with no list (every page) absorbs any list;
// when the merged start is not read the list is dropped, because a rebuild uses every reading held.
import "@/units/case-processing/boundary";
import type { FileId } from "@/contracts/types/ids";
import { MAX_RUN_FILES, type RunStart } from "@/units/case-processing/model/records";
import { earlierStart } from "@/units/case-processing/model/steps";

/** The files of two read starts: the union in first-seen order; no list when either has none. */
function joinFiles(
  a: readonly FileId[] | undefined,
  b: readonly FileId[] | undefined,
): readonly FileId[] | undefined {
  if (a === undefined || b === undefined) return undefined;
  const joined: FileId[] = [];
  for (const fileId of [...a, ...b]) if (!joined.includes(fileId)) joined.push(fileId);
  // More files than a session can hold means every page: read them all.
  return joined.length > MAX_RUN_FILES ? undefined : joined;
}

/** The start that does what both starts need (BR2.3). */
export function mergeStarts(a: RunStart, b: RunStart): RunStart {
  const fromStep = earlierStart(a.fromStep, b.fromStep);
  if (fromStep !== "read") return { fromStep };
  // A read start with a later one keeps its own list; two reads join theirs.
  const files =
    a.fromStep === "read" && b.fromStep === "read"
      ? joinFiles(a.onlyFileIds, b.onlyFileIds)
      : a.fromStep === "read"
        ? a.onlyFileIds
        : b.onlyFileIds;
  return files === undefined ? { fromStep } : { fromStep, onlyFileIds: [...files] };
}

/** The start of a run asked for from `fromStep`, with the one file of `onlyFileId` for a read. */
export function startOf(fromStep: RunStart["fromStep"], onlyFileId?: FileId): RunStart {
  if (fromStep === "read" && onlyFileId !== undefined)
    return { fromStep, onlyFileIds: [onlyFileId] };
  return { fromStep };
}

// `checkChunk` (C8; session-privacy NFR Requirements R-12, security-design section 6; NFR7.9;
// session-privacy code-generation Step 18). The chunk route asks it before session-privacy's
// `lockAnswers`, so a chunk `appendChunk` would refuse never locks the family's answers. It runs
// `appendChunk`'s step-1 checks under the same session lock and in the same order (`chunkChecks`),
// then, for the chunk at offset 0, the format check on the chunk's first bytes and the read-only
// half of the file's placement. It stores no bytes and sets no write mark.
//
// One exception keeps today's behaviour: an unsupported format marks the file `refused` with
// `UNSUPPORTED_FORMAT` and deletes any keys an abandoned earlier write left, as `appendChunk` does.
// Every other refusal changes nothing.
import "@/units/document-intake/boundary";
import type { Result } from "@/contracts/types/errors";
import type { CheckChunkInput } from "@/contracts/types/interfaces/units";
import { fail, ok } from "@/contracts/server/errors/result";
import { detectFormat, FORMAT_PROBE_BYTES } from "@/units/document-intake/model/formats";
import type { IntakeFile } from "@/units/document-intake/model/records";
import {
  chunkChecks,
  placeable,
  refuseFormat,
  unsupportedFormat,
} from "@/units/document-intake/uploads/chunks";
import type { IntakeDeps } from "@/units/document-intake/uploads/context";

type Checked =
  { readonly kind: "passed" } | { readonly kind: "refused"; readonly file: IntakeFile };

/** `checkChunk` (C8): answers as `appendChunk` would, storing no bytes. */
export async function checkChunk(deps: IntakeDeps, input: CheckChunkInput): Promise<Result<void>> {
  const now = deps.clock.now();
  const checked = await deps.store.withSessionLock<Checked>(input.sessionId, {}, async (tx) => {
    const passed = await chunkChecks(
      tx,
      { fileId: input.fileId, offset: input.offset, size: input.size },
      now,
    );
    if (!passed.ok) return passed;
    const file = passed.value;
    if (input.offset !== 0) return ok({ kind: "passed" });
    const format = detectFormat(input.firstBytes.subarray(0, FORMAT_PROBE_BYTES));
    if (!format) {
      const refused = await refuseFormat(tx, file, now);
      return refused.ok ? ok({ kind: "refused", file: refused.value }) : refused;
    }
    if (!(await placeable(tx, file))) {
      return fail("VALIDATION_FAILED", "the replaced page is not in a document");
    }
    return ok({ kind: "passed" });
  });
  if (!checked.ok) return checked;
  if (checked.value.kind === "refused") return unsupportedFormat(deps, checked.value.file);
  return ok(undefined);
}

import "@/units/test-set-quality/boundary";
import type { Result } from "@/contracts/types/errors";
import type { ExportPartFile } from "@/contracts/types/interfaces/units";
import { fail, ok } from "@/contracts/server/errors/result";
import { log, logFault } from "@/contracts/server/log/logger";
import { ExportPartInput } from "@/contracts/server/schemas/operations";
import { exportKey } from "@/units/test-set-quality/files/keys";
import { collect, type ObjectStore } from "@/units/test-set-quality/files/objectStore";
import { EXPORT_PART_BYTES, partRange } from "@/units/test-set-quality/model/runs";
import { authorize, instantOf, OPS, parse, runOperation } from "@/units/test-set-quality/run";
import { checkExportAccess, type ExportDeps } from "@/units/test-set-quality/export/start";

/*
 * Serving one part of a ready archive (CN-TQ2; security-design section 6; infrastructure R-13 and
 * R-14; code-generation Step 50). Part 1 needs a second factor within 10 minutes and writes one
 * access-log entry (action `download`, target type `export`); parts 2 onwards are checked by
 * `checkAccess` with the same 10-minute window and write nothing. Each part is a ranged read of at
 * most 4 MiB of `exports/<exportId>/<readyGeneration>.tar`, under the web file credential.
 *
 * The part is recorded only through `onComplete`, which the route calls after the whole part was
 * sent and the response was not aborted (R-14): one statement adds it to `partsServed` and, with
 * the last one, sets `downloaded`. The web app deletes the file only when that statement answers
 * `downloaded`. An archive past its `expiresAt`, downloaded, withdrawn or of another account is
 * NOT_FOUND.
 */

/** What serving a part needs. */
export interface PartDeps extends ExportDeps {
  /** The web file credential's view: `exports/` read and delete. */
  readonly files: ObjectStore;
}

/** One part of a ready archive (CN-TQ2). */
export function readExportPart(deps: PartDeps, raw: unknown): Promise<Result<ExportPartFile>> {
  return runOperation(deps, "readExportPart", async () => {
    const input = parse(ExportPartInput, raw);
    if (!input.ok) return input;
    const i = input.value;
    const session = i.staffSessionId ? { staffSessionId: i.staffSessionId } : {};
    const access =
      i.part === 1
        ? await authorize(deps, {
            staffId: i.staffId,
            roles: OPS,
            action: "download",
            targetType: "export",
            targetId: i.exportId,
            stepUp: session,
          })
        : await checkExportAccess(deps, {
            staffId: i.staffId,
            ...session,
            action: "download",
            exportId: i.exportId,
            stepUp: true,
          });
    if (!access.ok) return access;
    const now = deps.clock.now();
    const found = await deps.store.transaction("app", async (tx) =>
      ok(await tx.archive(i.exportId)),
    );
    if (!found.ok) return found;
    const archive = found.value;
    if (
      !archive ||
      archive.createdBy !== i.staffId ||
      archive.state !== "ready" ||
      archive.readyGeneration === undefined ||
      archive.sizeBytes === undefined ||
      archive.partCount === undefined ||
      archive.expiresAt === undefined ||
      Date.parse(archive.expiresAt) <= now ||
      i.part > archive.partCount
    ) {
      return fail("NOT_FOUND", "no such export part");
    }
    const generation = archive.readyGeneration;
    const key = exportKey(archive.exportId, generation);
    const range = partRange(archive.sizeBytes, i.part);
    const stream = await deps.files.get(key, { start: range.start, end: range.end - 1 });
    if (!stream.ok) return stream;
    const bytes = await collect(stream.value, EXPORT_PART_BYTES);
    if (!bytes || bytes.byteLength !== range.end - range.start) {
      return fail("STORE_UNAVAILABLE", "the part could not be read whole");
    }
    const exportId = archive.exportId;
    const onComplete = async (): Promise<void> => {
      try {
        const recorded = await deps.store.transaction("app", async (tx) =>
          ok(await tx.recordPart(exportId, generation, i.part, instantOf(deps.clock))),
        );
        if (!recorded.ok || !recorded.value) return;
        if (recorded.value.state === "downloaded") {
          // Only the statement that set `downloaded` reaches here, so the file is deleted once.
          await deps.files.delete(key);
          log("test-set.export", { count: 1, testSetOutcome: "downloaded" });
        }
      } catch (error) {
        logFault("test-set.export", error, { testSetOperation: "readExportPart" });
      }
    };
    return ok({ bytes, part: i.part, partCount: archive.partCount, onComplete });
  });
}

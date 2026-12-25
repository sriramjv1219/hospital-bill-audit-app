import "server-only";
import type { Result } from "@/contracts/types/errors";
import { ok } from "@/contracts/server/errors/result";
import type { WorkerComposition } from "@/units/case-processing/worker/registrations";

/*
 * The separate case-processing worker's composition in the stand-in profiles (`test`, `skeleton`,
 * `reader-test`; case-processing code-generation Step 38; functional-spec.md W11). The worker never
 * imports another unit (TS-3), so it is handed the units its jobs call and every unit's scheduled
 * jobs from here: the contracts container's, as wired in this process. Each job keeps the
 * credentials its owner built it with; in these profiles the other units' stores are in memory, so
 * the worker process holds its own copy of them (synthetic data only). The `launch` composition, with
 * each unit's own store and credentials, is built once hosting is decided (OQ2).
 */
export async function standInWorkerComposition(): Promise<Result<WorkerComposition>> {
  const { getContainer } = await import("@/contracts/standins/container");
  const container = getContainer();
  return ok({
    units: container.processingUnits,
    scheduledJobs: async () => ok(container.scheduledJobs),
    close: async () => {
      container.shutdown();
    },
  });
}

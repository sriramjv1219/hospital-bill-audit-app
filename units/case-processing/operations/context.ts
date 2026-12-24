// What every C9 operation is given (code-generation Step 19): the store, the clock, the settings,
// the other units (only startJob from read uses one: document-intake's `pagesToProcess`), and a
// listener the in-app worker gives so it claims a job as soon as one is queued in its own process.
import "@/units/case-processing/boundary";
import type { ProcessingClock } from "@/units/case-processing/boundary";
import type { ProcessingSettings } from "@/contracts/server/config/processingConfig";
import type { IntakePort } from "@/units/case-processing/ports";
import type { ProcessingStore } from "@/units/case-processing/store/store";

/** The operations' dependencies. */
export interface OperationsContext {
  readonly store: ProcessingStore;
  readonly settings: ProcessingSettings;
  readonly clock: ProcessingClock;
  /** document-intake, for `pagesToProcess` before a run from read (BR2.2); absent until wired. */
  readonly intake?: Pick<IntakePort, "pagesToProcess">;
  /** Told after a write queued a job, so an in-process worker looks for work at once. */
  readonly onQueued?: () => void;
}

// The document-intake unit (U3): uploads, pages and the deletion of originals (C8, C6
// SessionDataOwner). Server only. `createDocumentIntake` builds the dev and E2E profile, which the
// contracts container wires as C8 since code-generation Step 50; the contracts stand-in
// (`contracts/standins/documentIntake.ts`) is importable only by its own tests until Step 64.
import "@/units/document-intake/boundary";
import {
  realSleep,
  systemClock,
  type IntakeClock,
  type Sleep,
} from "@/units/document-intake/boundary";
import { DEFAULT_PERMITS } from "@/units/document-intake/config";
import type { ByteStore } from "@/units/document-intake/files/byteStore";
import { InMemoryByteStore } from "@/units/document-intake/files/inMemoryByteStore";
import { IntakeRendererClient } from "@/units/document-intake/render/intakeClient";
import { InMemoryPermits, type RendererPermits } from "@/units/document-intake/render/permits";
import type { IntakeRendererTransport } from "@/units/document-intake/render/transport";
import {
  defaultIntakeChildOptions,
  IntakeChildProcessTransport,
} from "@/units/document-intake/render/transports/childProcess";
import { InMemoryIntakeStore } from "@/units/document-intake/store/inMemoryStore";
import type { IntakeStore } from "@/units/document-intake/store/store";
import { InMemoryArrivalLog, type ArrivalLog } from "@/units/document-intake/telemetry/burst";
import type { IntakeDeps } from "@/units/document-intake/uploads/context";
import { IntakeService } from "@/units/document-intake/uploads/service";

export {
  systemClock,
  realSleep,
  type IntakeClock,
  type Sleep,
} from "@/units/document-intake/boundary";
export {
  checkPermitRows,
  readIntakeConfig,
  type IntakeConfig,
  type IntakeEnv,
  type IntakeProcess,
} from "@/units/document-intake/config";
export {
  DEFAULT_INTAKE_WIRING,
  INTAKE_WIRINGS,
  readIntakeWiring,
  type IntakeWiring,
} from "@/units/document-intake/config";
export { IntakeService } from "@/units/document-intake/uploads/service";
export {
  checkRate,
  InMemoryRateCounter,
  RATE_LIMIT_PER_MINUTE,
  type RateCounter,
} from "@/units/document-intake/store/rateCount";

// ---------- The dev and E2E profile (code-generation Step 18; Q2, Q3) ----------
// The in-memory record store, the in-memory temporary file store, in-memory renderer permits and
// the child-process renderer, composed here, the unit's composition point. Synthetic data only.

/** A real-time sleep whose timer does not hold the process open. */
const unrefSleep: Sleep = (ms) =>
  new Promise((resolve) => {
    setTimeout(resolve, ms).unref();
  });

/** What a profile may replace (tests). */
export interface IntakeProfileOptions {
  readonly store?: IntakeStore;
  readonly bytes?: ByteStore;
  readonly permits?: RendererPermits;
  readonly transport?: IntakeRendererTransport;
  readonly arrivals?: ArrivalLog;
  readonly clock?: IntakeClock;
  readonly sleep?: Sleep;
  readonly permitCount?: number;
  readonly workingLimitMs?: number;
  readonly cutStopMs?: number;
}

/** The composed unit and the parts it was built from. */
export interface DocumentIntakeUnit {
  readonly service: IntakeService;
  readonly deps: IntakeDeps;
  readonly permits: RendererPermits;
}

/** Builds document-intake in the dev and E2E profile (in-memory stores, child-process renderer). */
export function createDocumentIntake(options: IntakeProfileOptions = {}): DocumentIntakeUnit {
  const clock = options.clock ?? systemClock;
  const sleep = options.sleep ?? realSleep;
  // The lock wait is real time on a timer that never keeps the process alive on its own.
  const store = options.store ?? new InMemoryIntakeStore({ sleep: unrefSleep });
  const bytes = options.bytes ?? new InMemoryByteStore();
  const permits =
    options.permits ?? new InMemoryPermits(clock, sleep, options.permitCount ?? DEFAULT_PERMITS);
  const transport =
    options.transport ?? new IntakeChildProcessTransport(defaultIntakeChildOptions());
  const client = new IntakeRendererClient({
    permits,
    transport,
    bytes,
    clock,
    sleep,
    ...(options.workingLimitMs !== undefined ? { workingLimitMs: options.workingLimitMs } : {}),
    ...(options.cutStopMs !== undefined ? { cutStopMs: options.cutStopMs } : {}),
  });
  const deps: IntakeDeps = {
    store,
    bytes,
    client,
    arrivals: options.arrivals ?? new InMemoryArrivalLog(clock),
    clock,
    sleep,
    permits,
  };
  return { service: new IntakeService(deps), deps, permits };
}

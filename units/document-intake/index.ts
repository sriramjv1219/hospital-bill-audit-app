// The document-intake unit (U3): uploads, pages and the deletion of originals (C8, C6
// SessionDataOwner). Server only. `createDocumentIntake` builds the dev and E2E profile, which the
// contracts container wires as C8 since code-generation Step 50, with the clean-up job, the beta
// wiring and the probe sessions of Group 4 (Steps 56 to 58).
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
import type { SessionLiveness } from "@/contracts/types/interfaces/c6";
import {
  BETA_OFF,
  HandoversUnderWay,
  type BetaWiring,
} from "@/units/document-intake/deletion/beta";
import { InMemoryExpirer, type IntakeExpirer } from "@/units/document-intake/jobs/expiry";
import { IntakeSweep } from "@/units/document-intake/jobs/sweep";
import { InMemoryIntakeStore } from "@/units/document-intake/store/inMemoryStore";
import { InMemoryRateCounter } from "@/units/document-intake/store/rateCount";
import type { IntakeStore, IntakeSweepStore } from "@/units/document-intake/store/store";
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
  intakeStartupChecks,
  probeTokenMatches,
  type IntakeDecisionOrigin,
  type IntakeStartupInput,
} from "@/units/document-intake/startup";
export { BETA_OFF, checkLaunchBeta, type BetaWiring } from "@/units/document-intake/deletion/beta";
export { IntakeSweep, SWEEP_JOB_NAME } from "@/units/document-intake/jobs/sweep";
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
  readonly store?: IntakeStore & IntakeSweepStore;
  readonly bytes?: ByteStore;
  readonly permits?: RendererPermits;
  readonly transport?: IntakeRendererTransport;
  readonly arrivals?: ArrivalLog;
  readonly clock?: IntakeClock;
  readonly sleep?: Sleep;
  readonly permitCount?: number;
  readonly workingLimitMs?: number;
  readonly cutStopMs?: number;
  /** The closed beta wiring (BR8.5); off when absent. */
  readonly beta?: BetaWiring;
  /** session-privacy's liveness for the clean-up job (CN-DI4); none leaves every session. */
  readonly liveness?: SessionLiveness;
  /** The upload routes' rate count; its rows go with the session and expire in the sweep. */
  readonly rateCounter?: InMemoryRateCounter;
  readonly expirer?: IntakeExpirer;
  /** The area's planned quota, for the 80% gauge. */
  readonly quotaBytes?: number;
}

/** The composed unit and the parts it was built from. */
export interface DocumentIntakeUnit {
  readonly service: IntakeService;
  readonly deps: IntakeDeps;
  readonly permits: RendererPermits;
  /** The upload routes' per-session rate count (LC-2), shared with the route boundary. */
  readonly rateCounter: InMemoryRateCounter;
  /** W16 `document-intake-sweep` (Step 57), registered on the job runner by its wiring. */
  readonly sweep: IntakeSweep;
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
  const arrivals = options.arrivals ?? new InMemoryArrivalLog(clock);
  const rateCounter = options.rateCounter ?? new InMemoryRateCounter(clock);
  const deps: IntakeDeps = {
    store,
    bytes,
    client,
    arrivals,
    clock,
    sleep,
    permits,
    beta: options.beta ?? BETA_OFF,
    handovers: new HandoversUnderWay(),
    rateCounter,
  };
  const service = new IntakeService(deps);
  const expiring = (p: object): p is { expire(before: number): number } =>
    typeof (p as { expire?: unknown }).expire === "function";
  const ticketing = (p: object): p is { expireTickets(before: number): number } =>
    typeof (p as { expireTickets?: unknown }).expireTickets === "function";
  const sweep = new IntakeSweep({
    ...deps,
    sweepStore: store,
    ...(options.liveness ? { liveness: options.liveness } : {}),
    expirer:
      options.expirer ??
      new InMemoryExpirer({
        rateCounter,
        ...(ticketing(permits) ? { permits } : {}),
        ...(expiring(arrivals) ? { arrivals } : {}),
      }),
    rendering: permits,
    ...(options.quotaBytes !== undefined ? { quotaBytes: options.quotaBytes } : {}),
    deleteSession: (sessionId) => service.deleteSessionData(sessionId),
  });
  return { service, deps, permits, rateCounter, sweep };
}

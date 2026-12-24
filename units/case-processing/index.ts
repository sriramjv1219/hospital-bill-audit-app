// The case-processing unit (U5): the coordinator of a family's check as background jobs, and the
// long-lived worker that runs them and every unit's scheduled jobs (unit-of-work.md U5; ADR-003).
// This is the unit's composition point. It imports only contracts and its own modules; other units
// arrive through the contracts interfaces, injected by the container or the worker entry point.
//
// Group 1 of the code-generation plan (Steps 1 to 18) builds the foundations behind this facade:
// the settings, the pure model, the store port with its in-memory and PostgreSQL stores, and the
// value checks the logger needs. The C9 operations (`startJob`, `retryJob`, `progress`,
// `isPreparing`, `cancel`, `registerScheduledJob`, `deleteSessionData`) join this facade in Group 2
// (Step 19), when it replaces the contracts stand-in in the container (Step 26); until then the
// stand-in keeps serving C9, so nothing here is wired into the app yet.
import "@/units/case-processing/boundary";
import { systemClock, type ProcessingClock } from "@/units/case-processing/boundary";
import type { BuildProfile } from "@/contracts/server/config/runtimeConfig";
import {
  defaultProcessingSettings,
  type ProcessingSettings,
} from "@/contracts/server/config/processingConfig";
import { entitiesOwnedBy } from "@/contracts/server/registry/sessionKeyed";
import { InMemoryProcessingStore } from "@/units/case-processing/store/inMemoryStore";
import type { ProcessingStore, WorkerRowsStore } from "@/units/case-processing/store/store";
import { registerCaseProcessingLogValues } from "@/units/case-processing/telemetry/logValues";

/** The registry entities this unit owns and deletes with a session (NFR8.2; BR9.1). */
export const CASE_PROCESSING_ENTITIES = [
  "ProcessingJob",
  "SessionProcessing",
  "ProcessingRateCount",
] as const;

/** What the unit is built with. */
export interface CaseProcessingDeps {
  readonly profile?: BuildProfile;
  /** The store; the in-memory store when absent (the test, skeleton and reader-test profiles, Q6 A). */
  readonly store?: ProcessingStore & WorkerRowsStore;
  /** The settings, already scaled; the profile's defaults when absent. */
  readonly settings?: ProcessingSettings;
  readonly clock?: ProcessingClock;
}

/** The unit as Group 1 builds it: its settings, its store and its registry entities. */
export interface CaseProcessingUnit {
  readonly settings: ProcessingSettings;
  readonly store: ProcessingStore & WorkerRowsStore;
  readonly clock: ProcessingClock;
  listSessionKeyedEntities(): readonly string[];
}

/** Builds the unit and registers its log value checks (CN-CP5). */
export function createCaseProcessing(deps: CaseProcessingDeps = {}): CaseProcessingUnit {
  registerCaseProcessingLogValues();
  const clock = deps.clock ?? systemClock;
  const settings = deps.settings ?? defaultProcessingSettings(deps.profile ?? "test");
  const store = deps.store ?? new InMemoryProcessingStore({ clock });
  return {
    settings,
    store,
    clock,
    listSessionKeyedEntities: () => [...CASE_PROCESSING_ENTITIES],
  };
}

/** True when the unit's entity list equals the registry's case-processing entries (BR9.1). */
export function entitiesMatchRegistry(): boolean {
  const registered = entitiesOwnedBy("case-processing");
  return (
    registered.length === CASE_PROCESSING_ENTITIES.length &&
    CASE_PROCESSING_ENTITIES.every((entity) => registered.includes(entity))
  );
}
